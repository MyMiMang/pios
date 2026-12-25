import type { Usage } from "../../contracts/src/index.ts";
import { classifyQuotaSignal } from "./failover.ts";
import { isCliContextTooLong, privateLaunch, requiresLogin, runChild } from "./cli-child.ts";
import { cliSessionKey } from "./cli-session-pool.ts";
import { count, RuntimeError, isObj } from "./guard.ts";
import { withBridge } from "./mcp.ts";
import type { Perform } from "./protocol.ts";

function decodeUsage(value: unknown): Usage {
  const usage = isObj(value) ? value : {};
  const cachedInputTokens = count(usage.cache_read_input_tokens);
  const cacheWriteTokens = count(usage.cache_creation_input_tokens);
  return { inputTokens: count(usage.input_tokens), outputTokens: count(usage.output_tokens),
    ...(cachedInputTokens == null ? {} : { cachedInputTokens }), ...(cacheWriteTokens == null ? {} : { cacheWriteTokens }) };
}

export const claudeCode: Perform = async (ctx, signal, io) => {
  const launch = privateLaunch(io);
  launch.env.CLAUDE_CONFIG_DIR = launch.vendor;
  launch.env.DISABLE_AUTOUPDATER = "1";
  launch.env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = "1";
  const { model, thinking } = ctx.modelRoute.sent;
  const cacheKey = cliSessionKey(ctx, io);
  const prior = cacheKey ? io.cliSession?.get(cacheKey) : undefined;
  let progressed = false, dispatched = false;
  const bridgeIO = { ...io, tool: (...args: Parameters<typeof io.tool>) => {
    progressed = true;
    return io.tool(...args);
  } };
  await withBridge(bridgeIO, async (access, activate) => {
    const servers = access ? { pios: { type: "http", url: access.url, headers: { Authorization: access.authorization } } } : {};
    const config = io.attempt.config("mcp.json", JSON.stringify({ mcpServers: servers }));
    const system = io.attempt.config("system.txt", io.system);
    const args = ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
      "--include-partial-messages", "--tools", "", "--setting-sources", "", "--strict-mcp-config", "--mcp-config", config,
      "--system-prompt-file", system, ...(!cacheKey ? ["--no-session-persistence"] : []), "--model", model,
      ...(thinking ? ["--effort", thinking] : []),
      ...(access ? ["--allowedTools", ...io.tools.map(t => "mcp__pios__" + t.name)] : [])];
    let id: string | undefined;
    const turn = (resume?: string) => runChild(ctx, io, launch, resume ? [...args, "--resume", resume] : args, async client => {
      activate();
      if (!dispatched) { io.dispatched(false); dispatched = true; }
      client.write({ type: "user", message: { role: "user", content: [
        { type: "text", text: resume ? io.resumePrompt ?? io.prompt : io.prompt },
        ...io.images.map(i => ({ type: "image", source: { type: "base64", media_type: i.mediaType, data: i.base64 } })),
      ] } });
      let streamed = false, reported: unknown, latest: Usage | undefined;
      for (;;) {
        const row = await client.next();
        if (io.terminal() && row.type !== "result" && row.type !== "control_request") continue;
        if (row.type === "control_request") {
          client.write({ type: "control_response", response: { subtype: "error", request_id: row.request_id, error: "Denied" } });
        } else if (row.type === "stream_event" && isObj(row.event) && row.event.type === "content_block_delta" &&
          isObj(row.event.delta) && row.event.delta.type === "text_delta" && typeof row.event.delta.text === "string") {
          if (row.event.delta.text) progressed = true;
          io.delta(row.event.delta.text);
          streamed = true;
        } else if (row.type === "assistant" && isObj(row.message)) {
          reported = row.message.model;
          const counts = decodeUsage(row.message.usage);
          if (counts.inputTokens !== null) { latest = counts; io.liveUsage?.(counts); }
          if (Array.isArray(row.message.content) && row.message.content.some((block: unknown) =>
            isObj(block) && (block.type === "tool_use" || (block.type === "text" && !!block.text)))) progressed = true;
        } else if (row.type === "result") {
          if (row.is_error || row.subtype !== "success") {
            const details = [row.error, row.result, row.errors];
            if (isCliContextTooLong(details)) throw new RuntimeError("context_too_long", "bad_request");
            if (details.some(value => requiresLogin(value))) throw new RuntimeError("login_required", "login_required");
            throw classifyQuotaSignal(details, row) ??
              new RuntimeError("claude_failed", "unavailable");
          }
          progressed = true;
          if (!streamed && !io.terminal() && typeof row.result === "string") io.delta(row.result);
          const counts = decodeUsage(row.usage);
          // `result.usage` is turn-wide billing. Prefer the latest assistant message for occupancy.
          io.observed(reported, null, counts, latest ?? counts);
          if (typeof row.session_id === "string" && row.session_id) id = row.session_id;
          const nudge = io.terminal() ? null : await io.beforeFinish?.();
          if (!nudge) return;
          io.dispatched(false);
          streamed = false;
          reported = latest = undefined;
          client.write({ type: "user", message: { role: "user", content: [{ type: "text", text: nudge }] } });
        }
      }
    }, access);
    try { await turn(prior); }
    catch (error) {
      if (!prior || !cacheKey) throw error;
      if (signal.aborted || ctx.abortSignal.aborted) throw error;
      io.cliSession?.delete(cacheKey);
      if (progressed || (error instanceof RuntimeError && (error.reason === "context_too_long" || ["denied", "login_required", "proxy_unavailable",
        "quota_exhausted", "rate_limited", "cancelled"].includes(error.code)))) throw error;
      io.assertLive();
      await turn();
    }
    if (cacheKey && id) io.cliSession?.set(cacheKey, id);
  });
};
