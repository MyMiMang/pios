import { detectUnknownToolSignal, possibleToolBanner } from "./bridge-lease.ts";
import { cliSessionKey } from "./cli-session-pool.ts";
import { PRODUCT_MANIFEST as product, type ChannelDefinition, type Usage } from "../../contracts/src/index.ts";
import { isCliContextTooLong, runChild, type CliClient, type Launch } from "./cli-child.ts";
import { classifyInlineCliError, classifyCliError, couldBeCliError, MAX_CLI_DIAGNOSTIC } from "./failover.ts";
import { RuntimeError, count, ensure, isObj, type Obj } from "./guard.ts";
import { withBridge, type McpAccess } from "./mcp.ts";
import type { AdapterIO, ModelContext } from "./protocol.ts";

function acpResult(value: unknown, nullable = false): Obj {
  if (nullable && value === null) return {};
  ensure(isObj(value), "acp_invalid_payload", "unavailable");
  return value;
}

function acpText(value: unknown): string {
  ensure(typeof value === "string" && value.length > 0 && value.length <= 262144 && !value.includes("\0"),
    "acp_invalid_payload", "unavailable");
  return value;
}

function options(input: unknown) { return Array.isArray(input) ? input.filter(isObj) : []; }
const isModelOption = (o: Obj) => o.category === "model" || o.id === "model";
function values(option: Obj) {
  return options(option.options).flatMap(row => row.value !== undefined ? [row.value] : options(row.options).map(o => o.value));
}

async function select(client: CliClient, created: Obj, sessionId: string, ctx: ModelContext, channel: ChannelDefinition) {
  const { model, thinking } = ctx.modelRoute.sent;
  const isAntigravity = ctx.modelRoute.transport === "antigravity";
  let choices = options(created.configOptions);
  async function set(o: Obj, value: string) {
    ensure(values(o).includes(value), "unsupported_option", "stale_version");
    if (o.currentValue === value) return;
    const configId = acpText(o.id);
    const res = acpResult(await client.request("session/set_config_option", { sessionId, configId, value }), true);
    ensure(res.sessionId == null || res.sessionId === sessionId, "wrong_acp_session", "denied");
    const refreshed = options(res.configOptions);
    const echoed = refreshed.find(k => k.id === o.id)?.currentValue;
    if (echoed != null) ensure(echoed === value, "option_not_applied", "stale_version");
    if (refreshed.length) choices = refreshed;
  }
  let usedFamilyId = false;
  const modelOption = choices.find(isModelOption);
  if (modelOption) {
    const allowed = values(modelOption);
    if (allowed.includes(model)) await set(modelOption, model);
    else if (isAntigravity && thinking) {
      const def = channel.models.find(m => m.platform === process.platform &&
        m.family && Object.hasOwn(m.family.variants, thinking) && m.family.variants[thinking] === model);
      ensure(def && allowed.includes(def.id), "unsupported_option", "stale_version");
      usedFamilyId = true;
      await set(modelOption, def.id);
    } else throw new RuntimeError("unsupported_option", "stale_version");
  } else {
    const models = acpResult(created.models);
    ensure(options(models.availableModels).some(m => m.modelId === model), "model_unavailable", "unavailable");
    if (models.currentModelId !== model) {
      const res = acpResult(await client.request("session/set_model", { sessionId, modelId: model }), true);
      ensure(res.sessionId == null || res.sessionId === sessionId, "wrong_acp_session", "denied");
      ensure(res.modelId == null || res.modelId === model, "option_not_applied", "stale_version");
    }
  }
  const effort = choices.find(o => o.category === "thought_level" || o.id === "effort" || o.id === "thought_level" || o.id === "reasoning_effort");
  // A confirmed full variant id carries its own level; a split family id requires an explicit thought_level option.
  if (thinking && (usedFamilyId || effort || !isAntigravity)) {
    ensure(effort, "stale_thinking", "stale_version");
    await set(effort, thinking);
  }
}

function mcp(access: McpAccess) {
  const { url, authorization } = access;
  const headers = [{ name: "Authorization", value: authorization }];
  return { type: "http", name: product.productId, url, headers };
}

const MAX_CACHED_TOOL_CALLS = 256;
const MAX_RECOVERY_TURNS = 2;
const BUILTIN_CLI_TOOLS = new Set([
  "run_command", "read_file", "write_file", "edit_file", "search_web",
  "invoke_subagent", "define_subagent", "manage_subagents", "send_message",
  "run_workflow", "manage_task", "schedule", "swarm", "ask_question",
  "update_steps", "list_resources", "read_resource",
  "grep_search", "find_by_name", "list_dir", "view_file",
  "replace_file_content", "multi_replace_file_content", "write_to_file",
  "command_status", "send_command_input",
]);

function hasAntigravityMeta(init: Obj): boolean {
  const caps = isObj(init.agentCapabilities) ? init.agentCapabilities : null;
  const meta = caps && isObj(caps._meta) ? caps._meta : null;
  return Boolean(meta && isObj(meta.antigravity));
}

function supportsAppendSystemPrompt(init: Obj): boolean {
  const caps = isObj(init.agentCapabilities) ? init.agentCapabilities : null;
  const meta = caps && isObj(caps._meta) ? caps._meta : null;
  const agy = meta && isObj(meta.antigravity) ? meta.antigravity : null;
  const sp = agy && isObj(agy.systemPrompt) ? agy.systemPrompt : null;
  return sp?.append === true;
}

function nativeToolRoutingRule(tools: readonly { name: string }[]): string {
  const prefix = `mcp_${product.productId}_`;
  const names = tools.map(t => `${prefix}${t.name}`).join(", ");
  const rawNames = tools.map(t => t.name).join(", ");
  return [
    `【宿主 MCP 工具路由规则】当前会话已挂载宿主 MCP 服务「${product.productId}」，优先直接调用 ${prefix}* 工具（本次可用：${names}）。`,
    `如当前环境通过 call_mcp_tool 延迟暴露「${product.productId}」工具，仅允许对 ServerName="${product.productId}" 且 ToolName 在本次白名单（${rawNames}）内的工具调用 call_mcp_tool。`,
    "严禁调用任何 CLI 自带内置工具（如 run_command、read_file、write_file、edit_file、search_web、invoke_subagent、run_workflow、manage_task、schedule、swarm）；调用自带内置工具会被宿主拒绝并中断本轮。",
  ].join("\n");
}

function buildRecoveryPrompt(tools: readonly { name: string }[], rejectedName: string): string {
  const prefix = `mcp_${product.productId}_`;
  const names = tools.map(t => `${prefix}${t.name}`).join(", ");
  const rawNames = tools.map(t => t.name).join(", ");
  const label = rejectedName || "CLI 内置工具";
  return tools.length > 0
    ? `刚才调用的工具（${label}）已被宿主拒绝。请严禁再调用任何 CLI 自带内置工具（run_command/read_file/write_file/edit_file 等），优先改用已挂载的 ${prefix}* 工具（${names}），或在延迟加载模式下仅对 ServerName="${product.productId}" 且 ToolName 在白名单（${rawNames}）内调用 call_mcp_tool 继续完成请求，或直接用简体中文回复。`
    : `刚才调用的工具（${label}）已被宿主拒绝。当前轮次无可用工具，请不要再调用任何工具，直接用简体中文回答用户的请求。`;
}

export function matchesWhitelistedTool(candidate: string, allowed: ReadonlySet<string>): boolean {
  const trimmed = candidate.trim();
  if (!trimmed) return false;
  if (allowed.has(trimmed)) return true;
  const p = product.productId;
  for (const prefix of [`mcp__${p}__`, `mcp_${p}_`, `${p}__`, `${p}_`, `${p}:`, `${p}/`]) {
    if (!trimmed.startsWith(prefix)) continue;
    const rest = trimmed.slice(prefix.length).trim();
    if (!rest) continue;
    if (allowed.has(rest)) return true;
    const firstToken = /^([A-Za-z0-9_.-]+)(?:$|[\s([{:;,])/.exec(rest)?.[1];
    if (firstToken && allowed.has(firstToken)) return true;
  }
  return false;
}

function matchesWhitelistedToolTitle(title: string, allowed: ReadonlySet<string>): boolean {
  if (matchesWhitelistedTool(title, allowed)) return true;
  const p = product.productId;
  const tokenRe = new RegExp(`(?:^|[\\s:(\\[/])(?:mcp__${p}__|mcp_${p}_|${p}[:/])([A-Za-z0-9_.-]+)(?=$|[\\s)\\]},;:])`, "g");
  for (const match of title.matchAll(tokenRe)) {
    if (match[1] && allowed.has(match[1])) return true;
  }
  return false;
}

function cacheToolCall(cachedCalls: Map<string, Obj>, update: Obj): void {
  const callId = typeof update.toolCallId === "string" ? update.toolCallId.trim() : "";
  if (!callId) return;
  const prev = cachedCalls.get(callId);
  const merged: Obj = prev ? { ...prev, ...update } : { ...update };
  if (isObj(prev?._meta) && isObj(update._meta)) merged._meta = { ...prev._meta, ...update._meta };
  if (!prev && cachedCalls.size >= MAX_CACHED_TOOL_CALLS) {
    const oldest = cachedCalls.keys().next().value;
    if (oldest !== undefined) cachedCalls.delete(oldest);
  }
  cachedCalls.set(callId, merged);
}

function collectStructuredMeta(src: Obj | null): { names: string[]; servers: string[]; kind: string; rawCommandLine: boolean } {
  const names: string[] = [];
  const servers: string[] = [];
  if (!src) return { names, servers, kind: "", rawCommandLine: false };
  const kind = typeof src.kind === "string" ? src.kind.trim().toLowerCase() : "";
  const rawCommandLine = (isObj(src.rawInput) && typeof src.rawInput.CommandLine === "string") ||
    (isObj(src.args) && typeof src.args.CommandLine === "string");
  const meta = isObj(src._meta) ? src._meta : null;
  const agyMeta = meta && isObj(meta.antigravity) ? meta.antigravity : null;
  const claudeMeta = meta && isObj(meta.claudeCode) ? meta.claudeCode : null;
  for (const value of [
    src.toolName, src.name,
    meta?.toolName, meta?.mcpToolName, meta?.tool,
    agyMeta?.toolName, agyMeta?.mcpToolName, agyMeta?.tool,
    claudeMeta?.toolName,
  ]) {
    if (typeof value === "string" && value.trim()) names.push(value.trim());
  }
  for (const srv of [meta?.serverName, agyMeta?.serverName, claudeMeta?.serverName]) {
    if (typeof srv === "string" && srv.trim()) servers.push(srv.trim());
  }
  return { names, servers, kind, rawCommandLine };
}

function isWhitelistedMcpPermission(params: Obj, allowed: ReadonlySet<string>, cachedCalls: ReadonlyMap<string, Obj>): boolean {
  if (!allowed.size || !isObj(params.toolCall)) return false;
  const tc = params.toolCall;
  const callId = typeof tc.toolCallId === "string" ? tc.toolCallId.trim() : "";
  const cached = callId ? cachedCalls.get(callId) ?? null : null;
  const cur = collectStructuredMeta(tc);
  const prev = collectStructuredMeta(cached);
  const structured = [...cur.names, ...prev.names];
  // Antigravity 1.6 lazy MCP wrapper: call_mcp_tool arrives with kind="execute" and ServerName/ToolName in rawInput/args.
  if (structured.some(name => name.toLowerCase() === "call_mcp_tool")) {
    if (structured.some(name => BUILTIN_CLI_TOOLS.has(name.toLowerCase())) || cur.rawCommandLine || prev.rawCommandLine) {
      return false;
    }
    const curInputs = [tc.rawInput, tc.args].filter(isObj);
    const targets = curInputs.length > 0 ? curInputs : [cached?.rawInput, cached?.args].filter(isObj);
    if (!targets.length) return false;
    return targets.every(input => {
      const server = input.ServerName ?? input.serverName;
      const tool = input.ToolName ?? input.toolName;
      return typeof server === "string" && server.trim() === product.productId &&
        typeof tool === "string" && (allowed.has(tool.trim()) || matchesWhitelistedTool(tool, allowed));
    });
  }
  // Hard safety line: never allow shell execution or CLI built-in tools even if text mentions mcp_pios_*.
  if (cur.kind === "execute" || prev.kind === "execute") return false;
  if (structured.length) {
    if (structured.some(name => BUILTIN_CLI_TOOLS.has(name.toLowerCase()))) return false;
    const isPiosServer = [...cur.servers, ...prev.servers].includes(product.productId);
    return structured.some(name =>
      matchesWhitelistedTool(name, allowed) || (isPiosServer && allowed.has(name)),
    );
  }
  if (cur.rawCommandLine || prev.rawCommandLine) return false;
  const title = typeof tc.title === "string" && tc.title.trim()
    ? tc.title
    : (typeof cached?.title === "string" ? cached.title : "");
  return Boolean(title) && matchesWhitelistedToolTitle(title, allowed);
}

function rejectedToolLabel(params: Obj, cachedCalls: ReadonlyMap<string, Obj>): string {
  const tc = isObj(params.toolCall) ? params.toolCall : null;
  const callId = tc && typeof tc.toolCallId === "string" ? tc.toolCallId.trim() : "";
  const cached = callId ? cachedCalls.get(callId) ?? null : null;
  const cur = collectStructuredMeta(tc);
  const prev = collectStructuredMeta(cached);
  const candidate = cur.names[0] ?? prev.names[0] ??
    (typeof tc?.title === "string" && tc.title.trim() ? tc.title : "") ??
    (typeof cached?.title === "string" ? cached.title : "");
  const clean = candidate.replace(/[\r\n\p{Cc}]+/gu, " ").trim().slice(0, 64);
  return clean || "CLI 内置工具";
}

function permissionDecision(params: Obj, allowed: ReadonlySet<string>, cachedCalls: ReadonlyMap<string, Obj>) {
  const choices = options(params.options);
  const pick = (target: string) => {
    const match = choices.find(o => o.kind === target || o.optionId === target);
    return match && typeof match.optionId === "string" && match.optionId ? match.optionId : null;
  };
  if (isWhitelistedMcpPermission(params, allowed, cachedCalls)) {
    const allow = pick("allow_once");
    if (allow) return { allowed: true as const, outcome: { outcome: "selected", optionId: allow } };
  }
  const reject = pick("reject_once");
  if (reject) return { allowed: false as const, outcome: { outcome: "selected", optionId: reject } };
  return { allowed: false as const, outcome: { outcome: "cancelled" } };
}

function usageCounts(u: Obj, prior?: Usage): Usage {
  const cachedInputTokens = count(u.cachedInputTokens ?? u.cachedReadTokens ?? u.cacheReadInputTokens ?? u.cached_tokens) ?? prior?.cachedInputTokens;
  const cacheWriteTokens = count(u.cacheWriteTokens ?? u.cachedWriteTokens ?? u.cacheCreationInputTokens) ?? prior?.cacheWriteTokens;
  // A thoughts-only frame must not add to an already combined output count.
  const output = count(u.outputTokens);
  const totalOutput = output === null ? null : output + (count(u.thoughtTokens) ?? 0);
  const outputTokens = totalOutput !== null && Number.isSafeInteger(totalOutput) ? totalOutput : output ?? prior?.outputTokens ?? null;
  return { inputTokens: count(u.inputTokens) ?? prior?.inputTokens ?? null, outputTokens,
    ...(cachedInputTokens == null ? {} : { cachedInputTokens }), ...(cacheWriteTokens == null ? {} : { cacheWriteTokens }) };
}

const RECOVER_EARLY_RESUME = new Set(["cli_closed", "acp_incomplete", "cli_request_rejected", "cli_failed", "acp_invalid_payload", "acp_bridge_unmounted", "acp_unknown_tool"]);
const INVALIDATE_SESSION = new Set(["context_too_long", "cli_timeout", "cli_closed", "cli_aborted", "cli_failed", "acp_incomplete", "wrong_acp_session", "option_not_applied", "acp_invalid_payload", "acp_bridge_unmounted", "acp_unknown_tool"]);

export async function runAcp(ctx: ModelContext, io: AdapterIO, launch: Launch, args: string[], native: boolean) {
  const noTools = ctx.oneShot && io.tools.length === 0;
  const cacheKey = cliSessionKey(ctx, io);
  const prior = cacheKey ? io.cliSession?.get(cacheKey) : undefined;
  let resumed = false, progressed = false, dispatched = false, prompting = false;
  const bridgeIO = { ...io, tool: (...call: Parameters<typeof io.tool>) => {
    progressed = true;
    return io.tool(...call);
  } };
  const turn = (previous?: string) => withBridge(bridgeIO, async (access, activate, lease) => {
    const allowedTools = new Set(io.tools.map(t => t.name));
    const requireMount = async (timeoutMs: number) => {
      if (!native || !access) return;
      await lease.waitForListed(timeoutMs, ctx.abortSignal);
      ctx.abortSignal.throwIfAborted();
      if (!lease.isListed()) {
        lease.invalidate("unmounted");
        throw new RuntimeError("acp_bridge_unmounted", "unavailable");
      }
    };
    const inspect = (value: unknown) => {
      if (native && access && detectUnknownToolSignal(value, allowedTools)) {
        lease.invalidate("unknown_tool");
        throw new RuntimeError("acp_unknown_tool", "unavailable");
      }
    };
    await runChild(ctx, io, launch, args, async client => {
      const init = acpResult(await client.request("initialize", { protocolVersion: 1, clientCapabilities: {} }));
      ensure(Number.isSafeInteger(init.protocolVersion), "acp_invalid_payload", "unavailable");
      ensure(init.protocolVersion === 1, "bad_acp_version");
      if (access && native) {
        const caps = init.agentCapabilities;
        ensure(caps == null || isObj(caps), "acp_invalid_payload", "unavailable");
        ensure(caps && isObj(caps.mcpCapabilities) && caps.mcpCapabilities.http === true, "acp_bridge_unavailable", "denied");
      }
      const systemText = noTools ? `${io.system}\n本轮只返回推理结果；没有可用工具，不要调用内置工具或 MCP。`
        : native && io.tools.length > 0 ? `${io.system}\n\n${nativeToolRoutingRule(io.tools)}` : io.system;
      const antigravity = native && ctx.modelRoute.transport === "antigravity";
      const appendSystem = antigravity && supportsAppendSystemPrompt(init);
      const agyMeta: Obj = {};
      if (appendSystem) agyMeta.systemPrompt = { append: systemText };
      if (antigravity && access && hasAntigravityMeta(init)) agyMeta.eagerMcpServers = [product.productId];
      const params = { cwd: ctx.workspaceRoot, mcpServers: access ? [mcp(access)] : [],
        ...(Object.keys(agyMeta).length > 0 ? { _meta: { antigravity: agyMeta } } : {}) };
      resumed = false;
      if (previous && cacheKey) {
        if (isObj(init.agentCapabilities) && init.agentCapabilities.loadSession === true) {
          try {
            // Null is an acknowledgement, not evidence that the model/options match.
            const loaded = acpResult(await client.request("session/load", { ...params, sessionId: previous }), true);
            ensure(loaded.sessionId == null || loaded.sessionId === previous, "wrong_acp_session", "denied");
            await requireMount(2_500);
            if (loaded.models != null || options(loaded.configOptions).some(isModelOption)) {
              await select(client, loaded, previous, ctx, io.account.channel);
              resumed = true;
            }
          } catch (error) {
            ctx.abortSignal.throwIfAborted();
            if (error instanceof RuntimeError && ["context_too_long", "quota_exhausted", "account_ineligible",
              "login_required", "rate_limited", "wrong_acp_session", "option_not_applied", "acp_invalid_payload", "acp_bridge_unmounted", "acp_unknown_tool"].includes(error.reason)) throw error;
            io.assertLive();
          }
        }
        if (!resumed) io.cliSession?.delete(cacheKey);
      }
      let sessionId: string;
      if (resumed && previous) sessionId = previous;
      else {
        const created = acpResult(await client.request("session/new", params));
        sessionId = acpText(created.sessionId);
        await requireMount(4_000);
        await select(client, created, sessionId, ctx, io.account.channel);
      }
      const initialPrompt: Obj[] = [{
        type: "text",
        text: resumed ? io.resumePrompt ?? io.prompt : (appendSystem || !native ? io.prompt : systemText + "\n" + io.prompt),
      }];
      for (const img of io.images) initialPrompt.push({ type: "image", data: img.base64, mimeType: img.mediaType });
      let counts: Usage | undefined;
      activate();
      if (!dispatched) { io.dispatched(false); dispatched = true; }
      prompting = true;
      const cachedCalls = new Map<string, Obj>();
      let currentPrompt: Obj[] = initialPrompt;
      let final: Obj = {};
      for (;;) {
        for (let attempt = 0; attempt <= MAX_RECOVERY_TURNS; attempt++) {
          let emittedText = false, flushedText = false, pendingBanner = "";
          let rejectedBuiltin = false;
          let lastRejectedName = "";
          const emitText = (value: string) => {
            if (value.trim().length > 0) emittedText = true;
            if (value) progressed = true;
            io.delta(value);
          };
          const flush = () => {
            flushedText = true;
            emitText(pendingBanner);
            pendingBanner = "";
          };
          final = acpResult(await client.request("session/prompt", { sessionId, prompt: currentPrompt }, async row => {
            if (row.id != null) {
              const p = row.params;
              if (noTools && ((row.method === "session/request_permission" && isObj(p) && isObj(p.toolCall)) ||
                  (typeof row.method === "string" && /^(?:fs|terminal)\//u.test(row.method)))) {
                client.deny(row.id);
                throw new RuntimeError("tool_denied", "denied");
              }
              if (row.method === "session/request_permission" && isObj(p) && p.sessionId === sessionId && !io.terminal()) {
                io.activity?.();
                const decision = permissionDecision(p, allowedTools, cachedCalls);
                if (!decision.allowed && isObj(p.toolCall)) {
                  rejectedBuiltin = true;
                  lastRejectedName = rejectedToolLabel(p, cachedCalls);
                }
                client.respond(row.id, { outcome: decision.outcome });
              } else client.deny(row.id); // no fs, terminal, login or arbitrary callbacks
              return;
            }
            if (row.method !== "session/update") return;
            const p = row.params;
            if (!isObj(p) || p.sessionId !== sessionId || !isObj(p.update)) return;
            const u = p.update;
            if (io.terminal() && u.sessionUpdate !== "usage_update") return;
            io.activity?.();
            if (u.sessionUpdate === "tool_call" || u.sessionUpdate === "tool_call_update") {
              if (noTools) throw new RuntimeError("tool_denied", "denied");
              cacheToolCall(cachedCalls, u);
              if (u.sessionUpdate === "tool_call_update" && u.status !== "completed") {
                inspect(typeof u.toolCallId === "string" ? cachedCalls.get(u.toolCallId.trim()) ?? u : u);
              }
            }
            if (u.sessionUpdate === "agent_message_chunk" && isObj(u.content) &&
              u.content.type === "text" && typeof u.content.text === "string") {
              if (flushedText) emitText(u.content.text);
              else {
                pendingBanner += u.content.text;
                const diagnostic = possibleToolBanner(pendingBanner);
                if (diagnostic) inspect(pendingBanner);
                if (!diagnostic && !couldBeCliError(pendingBanner)) flush();
                else if (pendingBanner.length >= MAX_CLI_DIAGNOSTIC) {
                  const error = classifyInlineCliError(pendingBanner);
                  if (error) throw error;
                  flush();
                }
              }
            }
            if (u.sessionUpdate === "usage_update") {
              counts = usageCounts(u, counts);
              io.liveUsage?.(counts);
            }
          }));
          ensure(final.sessionId == null || final.sessionId === sessionId, "wrong_acp_session", "denied");
          inspect([final.error, final.stopReason, final.message]);
          if (!flushedText && pendingBanner) inspect(pendingBanner);
          const reported = classifyCliError(final.error ?? final.stopReason, final) ??
            (typeof final.message === "string" ? classifyInlineCliError(final.message) : null);
          if (reported) throw reported;
          if (isCliContextTooLong(final.error) || isCliContextTooLong(final.stopReason)) throw new RuntimeError("context_too_long");
          acpText(final.stopReason);
          if (!flushedText && pendingBanner && !io.terminal()) {
            if (isCliContextTooLong(pendingBanner)) throw new RuntimeError("context_too_long");
            const error = classifyInlineCliError(pendingBanner);
            if (error) {
              if (cacheKey) io.cliSession?.delete(cacheKey);
              throw error;
            }
            if (final.stopReason === "end_turn") flush();
          }
          const shouldRecover = native && attempt < MAX_RECOVERY_TURNS && rejectedBuiltin &&
            !io.terminal() && !ctx.abortSignal.aborted &&
            (final.stopReason === "cancelled" || (!emittedText && final.stopReason === "end_turn"));
          if (!shouldRecover) break;
          currentPrompt = [{ type: "text", text: buildRecoveryPrompt(io.tools, lastRejectedName) }];
        }
        if (final.stopReason !== "end_turn")
          throw new RuntimeError("acp_incomplete", "unavailable");
        prompting = false;
        if (isObj(final.usage)) counts = usageCounts(final.usage, counts);
        io.observed(final.modelId, null, counts);
        if (cacheKey) io.cliSession?.set(cacheKey, sessionId);
        const nudge = io.terminal() ? null : await io.beforeFinish?.();
        if (!nudge) break;
        io.dispatched(false);
        counts = undefined;
        prompting = true;
        currentPrompt = [{ type: "text", text: nudge }];
      }
    }, access);
  });
  const runTurn = async (previous?: string, cold = false): Promise<void> => {
    try { await turn(previous); }
    catch (error) {
      const reason = error instanceof RuntimeError ? error.reason : null;
      const recover = resumed && prompting && reason !== null && RECOVER_EARLY_RESUME.has(reason);
      if (cacheKey && (recover || ctx.abortSignal.aborted || (reason !== null && INVALIDATE_SESSION.has(reason)))) {
        // The real leased store rejects after cancellation; lease.release(false) removes its entry.
        try { io.cliSession?.delete(cacheKey); }
        catch (cacheError) { if (!ctx.abortSignal.aborted) throw cacheError; }
      }
      const retry = reason === "acp_unknown_tool" || (previous && reason === "acp_bridge_unmounted") || (recover && cacheKey);
      if (retry && !cold && !progressed && !io.terminal() && !ctx.abortSignal.aborted) {
        io.assertLive();
        return runTurn(undefined, true);
      }
      if (reason === "acp_unknown_tool") throw new RuntimeError("acp_bridge_unmounted", "unavailable");
      throw error;
    }
  };
  await runTurn(prior);
}
