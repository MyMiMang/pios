import { classifyQuotaSignal } from "./failover.ts";
import { privateLaunch, requiresLogin, runChild } from "./cli-child.ts";
import { count, RuntimeError, isObj } from "./guard.ts";
import { withBridge } from "./mcp.ts";
import type { Perform } from "./protocol.ts";

export const claudeCode: Perform = async (ctx, _signal, io) => {
  const launch = privateLaunch(io);
  launch.env.CLAUDE_CONFIG_DIR = launch.vendor;
  launch.env.DISABLE_AUTOUPDATER = "1";
  launch.env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = "1";
  const { model, thinking } = ctx.modelRoute.sent;
  await withBridge(io, async (access, activate) => {
    const servers = access ? { pios: { type: "http", url: access.url, headers: { Authorization: access.authorization } } } : {};
    const config = io.attempt.config("mcp.json", JSON.stringify({ mcpServers: servers }));
    const system = io.attempt.config("system.txt", io.system);
    const args = ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
      "--include-partial-messages", "--tools", "", "--setting-sources", "", "--strict-mcp-config", "--mcp-config", config,
      "--system-prompt-file", system, "--no-session-persistence", "--model", model,
      ...(thinking ? ["--effort", thinking] : []),
      ...(access ? ["--allowedTools", ...io.tools.map(t => "mcp__pios__" + t.name)] : [])];
    await runChild(ctx, io, launch, args, async client => {
      activate();
      io.dispatched(false);
      client.write({ type: "user", message: { role: "user", content: [
        { type: "text", text: io.prompt },
        ...io.images.map(i => ({ type: "image", source: { type: "base64", media_type: i.mediaType, data: i.base64 } })),
      ] } });
      let streamed = false, reported: unknown;
      for (;;) {
        const row = await client.next();
        if (io.terminal() && row.type !== "result" && row.type !== "control_request") continue;
        if (row.type === "control_request") {
          client.write({ type: "control_response", response: { subtype: "error", request_id: row.request_id, error: "Denied" } });
        } else if (row.type === "stream_event" && isObj(row.event) && row.event.type === "content_block_delta" &&
          isObj(row.event.delta) && row.event.delta.type === "text_delta" && typeof row.event.delta.text === "string") {
          io.delta(row.event.delta.text);
          streamed = true;
        } else if (row.type === "assistant" && isObj(row.message)) reported = row.message.model;
        else if (row.type === "result") {
          if (row.is_error || row.subtype !== "success") {
            const details = [row.error, row.result, row.errors];
            if (details.some(value => requiresLogin(value))) throw new RuntimeError("login_required", "login_required");
            throw classifyQuotaSignal(details, row) ??
              new RuntimeError("claude_failed", "unavailable");
          }
          if (!streamed && !io.terminal() && typeof row.result === "string") io.delta(row.result);
          const usage = isObj(row.usage) ? row.usage : {};
          io.observed(reported, null, { inputTokens: count(usage.input_tokens), outputTokens: count(usage.output_tokens) });
          return;
        }
      }
    }, access);
  });
};
