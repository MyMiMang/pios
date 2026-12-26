import { PRODUCT_MANIFEST as product, type Usage } from "../../contracts/src/index.ts";
import { cliSessionKey } from "./cli-session-pool.ts";
import { classifyQuotaSignal } from "./failover.ts";
import { isCliContextTooLong, privateLaunch, requiresLogin, runChild, type CliClient } from "./cli-child.ts";
import { modelMetadata } from "./discovery.ts";
import { isUnsupportedFastError } from "./fast-overrides.ts";
import { RuntimeError, count, ensure, isObj, object, text, type Obj } from "./guard.ts";
import type { Perform, ModelContext } from "./protocol.ts";

const sensitiveErrRe = /(?:\/(?:Users|home|var|etc|private)\/|[A-Za-z]:\\|Bearer\s|sk-[\w-]{8,}|AIza[\w-]{16,}|ya29\.|eyJ[\w-]+\.|-----BEGIN|password|secret|token=)/i;
function safeCodexToolError(error: unknown) {
  const raw = error instanceof Error ? error.message.replace(/[\r\n\p{Cc}]+/gu, " ").trim() : "";
  if (!raw || sensitiveErrRe.test(raw)) return "tool_failed";
  return raw.slice(0, 240);
}

/** Validate the selected profile's live catalog before starting any thread or paid turn. */
async function confirmModel(client: CliClient, ctx: ModelContext, image: boolean, userFastOverride: boolean) {
  const pick = ctx.modelRoute.sent;
  let cursor: string | null = null;
  for (let page = 0; page < 10; page++) {
    const response = object(await client.request("model/list", cursor ? { cursor } : {}));
    ensure(Array.isArray(response.data), "invalid_catalog");
    const entry = response.data.filter(isObj).find(m => m.hidden !== true && m.id === pick.model);
    if (entry) {
      const observed = modelMetadata(entry);
      if (pick.thinking) ensure(observed.exactThinkingLevels?.includes(pick.thinking), "stale_thinking", "stale_version");
      if (pick.fast) {
        ensure(entry.supportsFast !== false, "unsupported_fast", "stale_version");
        if (!userFastOverride) ensure(observed.supportsFast !== false, "unsupported_fast", "stale_version");
      }
      if (image) ensure(observed.supportsImageInput, "images_unavailable");
      return;
    }
    if (!response.nextCursor) break;
    cursor = text(response.nextCursor, 4096);
  }
  ensure(false, "model_unavailable", "stale_version");
}

/** Both discovery and execution start an independent server with native actions disabled. */
export function codexServerArgs() {
  return ["app-server", "-c", "features.shell_tool=false", "-c", "features.apply_patch_freeform=false",
    "-c", "features.multi_agent=false", "-c", 'web_search="disabled"', "-c", "mcp_servers={}",
    "-c", 'cli_auth_credentials_store="file"'];
}

export async function initializeCodex(client: CliClient) {
  await client.request("initialize", {
    clientInfo: { name: product.productId, title: product.productName, version: product.buildId },
    capabilities: { experimentalApi: true },
  });
  client.write({ jsonrpc: "2.0", method: "initialized", params: {} });
}

export const codex: Perform = async (ctx, _signal, io) => {
  const launch = privateLaunch(io);
  launch.env.CODEX_HOME = launch.vendor;
  const { model, thinking, fast } = ctx.modelRoute.sent;
  await runChild(ctx, io, launch, codexServerArgs(), async client => {
    await initializeCodex(client);
    const userFastOverride = io.account.channel.fastOverrides?.[model] === true;
    await confirmModel(client, ctx, io.images.length > 0, userFastOverride);
    const tools = io.tools.map(t => ({ type: "function", ...t }));
    const cacheKey = cliSessionKey(ctx, io);
    const prior = cacheKey ? io.cliSession?.get(cacheKey) : undefined;
    const params = {
      cwd: ctx.workspaceRoot, approvalPolicy: "never", sandbox: "read-only",
      model, baseInstructions: io.system, ...(tools.length ? { dynamicTools: tools } : {}),
    };
    let resumed: Obj | undefined;
    if (prior && cacheKey) {
      try {
        const reply = object(await client.request("thread/resume", { ...params, threadId: prior }));
        ensure(object(reply.thread).id === prior, "wrong_thread", "denied");
        if (reply.model != null) ensure(reply.model === model, "unexpected_model", "stale_version");
        resumed = reply;
      } catch (error) {
        ctx.abortSignal.throwIfAborted();
        if (error instanceof RuntimeError && error.reason === "context_too_long") throw error;
        io.assertLive();
        io.cliSession?.delete(cacheKey);
      }
    }
    const created = resumed ?? object(await client.request("thread/start", { ...params, ephemeral: ctx.oneShot }));
    const threadId = text(object(created.thread).id);
    if (created.model != null) ensure(created.model === model, "unexpected_model", "stale_version");
    const input: Obj[] = [{ type: "text", text: resumed ? io.resumePrompt ?? io.prompt : io.prompt, text_elements: [] }];
    for (const image of io.images) input.push({ type: "image", url: "data:" + image.mediaType + ";base64," + image.base64 });
    let done = false, seenText = false, nudged = false, turnId: string | undefined;
    let counts: Usage | undefined, contextCounts: Usage | undefined;
    const handle = async (row: Obj) => {
      const p = object(row.params ?? {});
      if (p.threadId !== undefined && p.threadId !== threadId) {
        if (row.id != null) client.deny(row.id);
        return;
      }
      if (turnId && p.turnId != null) ensure(p.turnId === turnId, "wrong_turn");
      if (row.id != null) {
        if (row.method === "item/tool/call" && p.threadId === threadId && !ctx.oneShot) {
          if (io.terminal()) {
            client.respond(row.id, { success: true, contentItems: [{ type: "inputText", text: '{"skipped":true,"reason":"turn_completed"}' }] });
            return;
          }
          try {
            const reply = await io.tool(text(p.callId), text(p.tool), object(p.arguments ?? {}));
            client.respond(row.id, { success: true, contentItems: [{ type: "inputText", text: JSON.stringify(reply.value) }] });
          } catch (error) {
            if (ctx.abortSignal.aborted || (error instanceof RuntimeError && error.reason === "context_too_long")) throw error;
            try { io.assertLive(); } catch { throw error; }
            client.respond(row.id, { success: false, contentItems: [{ type: "inputText", text: safeCodexToolError(error) }] });
          }
        } else if (row.method === "item/commandExecution/requestApproval" || row.method === "item/fileChange/requestApproval")
          client.respond(row.id, { decision: "decline" });
        else client.deny(row.id);
        return;
      }
      if (p.threadId !== threadId || (io.terminal() && row.method !== "thread/tokenUsage/updated" &&
          row.method !== "turn/completed")) return;
      if (row.method === "item/agentMessage/delta" && typeof p.delta === "string") {
        io.delta(p.delta);
        seenText = true;
      }
      if (row.method === "item/completed" && isObj(p.item) && p.item.type === "agentMessage" && !seenText &&
        typeof p.item.text === "string") io.delta(p.item.text);
      if (row.method === "thread/tokenUsage/updated" && isObj(p.tokenUsage)) {
        // A resumed thread's lifetime total can include earlier PiOS runs.
        const use = resumed || nudged ? p.tokenUsage.last ?? p.tokenUsage.total : p.tokenUsage.total ?? p.tokenUsage.last;
        const decode = (value: unknown): Usage | undefined => {
          if (!isObj(value)) return;
          const cachedInputTokens = count(value.cachedInputTokens ?? value.cached_input_tokens ?? value.cacheReadTokens);
          return { inputTokens: count(value.inputTokens), outputTokens: count(value.outputTokens),
            ...(cachedInputTokens === null ? {} : { cachedInputTokens }) };
        };
        counts = decode(use) ?? counts;
        const latest = decode(p.tokenUsage.last);
        if (latest) { contextCounts = latest; io.liveUsage?.(latest); }
      }
      if (row.method === "turn/completed") {
        const turn = object(p.turn);
        ensure(!turnId || turn.id === turnId, "turn_failed", "unavailable");
        if (turn.status !== "completed") {
          if (isCliContextTooLong(turn)) throw new RuntimeError("context_too_long", "bad_request");
          if (fast && isUnsupportedFastError(turn.error ?? turn)) throw new RuntimeError("unsupported_fast", "bad_request");
          if (requiresLogin(turn.error)) throw new RuntimeError("login_required", "login_required");
          throw classifyQuotaSignal(turn.error) ?? new RuntimeError("turn_failed", "unavailable");
        }
        io.observed(turn.model ?? created.model, turn.serviceTier ?? turn.service_tier, counts,
          contextCounts ?? { inputTokens: null, outputTokens: null });
        done = true;
      }
    };
    let currentInput = input;
    for (;;) {
      done = false; seenText = false; counts = contextCounts = undefined; turnId = undefined;
      const early: Obj[] = [];
      io.dispatched(fast);
      const turn = object(await client.request("turn/start", {
        threadId, model, input: currentInput, summary: "auto", ...(thinking ? { effort: thinking } : {}),
        ...(fast ? { serviceTierForTurn: "priority" } : {}),
      }, async row => {
        // Updates may precede turn/start's response. Never grant a callback on an unbound turn.
        if (row.id != null) client.deny(row.id);
        else { ensure(early.length < 512, "too_many_early_events"); early.push(row); }
      }));
      turnId = text(object(turn.turn).id);
      for (const row of early) { if (done) break; await handle(row); }
      while (!done) await handle(await client.next());
      const nudge = io.terminal() ? null : await io.beforeFinish?.();
      if (!nudge) break;
      nudged = true;
      currentInput = [{ type: "text", text: nudge, text_elements: [] }];
    }
    if (cacheKey) io.cliSession?.set(cacheKey, threadId);
  });
};
