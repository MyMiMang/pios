import { PRODUCT_MANIFEST as product, type ChannelDefinition, type Usage } from "../../contracts/src/index.ts";
import { runChild, type CliClient, type Launch } from "./cli-child.ts";
import { classifyQuotaSignal } from "./failover.ts";
import { RuntimeError, count, ensure, isObj, object, text, type Obj } from "./guard.ts";
import { withBridge, type McpAccess } from "./mcp.ts";
import type { AdapterIO, ModelContext } from "./protocol.ts";

function options(input: unknown) { return Array.isArray(input) ? input.filter(isObj) : []; }
function values(option: Obj) {
  return options(option.options).flatMap(row => row.value !== undefined ? [row.value] : options(row.options).map(o => o.value));
}

async function select(client: CliClient, created: Obj, sessionId: string, ctx: ModelContext, channel: ChannelDefinition) {
  const { model, thinking } = ctx.modelRoute.sent;
  const native = ctx.modelRoute.transport === "antigravity";
  let choices = options(created.configOptions);
  async function set(o: Obj, value: string) {
    ensure(values(o).includes(value), "unsupported_option", "stale_version");
    if (o.currentValue === value) return;
    const res = object(await client.request("session/set_config_option", { sessionId, configId: text(o.id), value }));
    const refreshed = options(res.configOptions);
    const echoed = refreshed.find(k => k.id === o.id)?.currentValue;
    if (echoed != null) ensure(echoed === value, "option_not_applied", "stale_version");
    if (refreshed.length) choices = refreshed;
  }
  let usedFamilyId = false;
  const modelOption = choices.find(o => o.category === "model" || o.id === "model");
  if (modelOption) {
    const allowed = values(modelOption);
    if (allowed.includes(model)) await set(modelOption, model);
    else if (native && thinking) {
      const def = channel.models.find(m => m.platform === process.platform &&
        m.family && Object.hasOwn(m.family.variants, thinking) && m.family.variants[thinking] === model);
      ensure(def && allowed.includes(def.id), "unsupported_option", "stale_version");
      usedFamilyId = true;
      await set(modelOption, def.id);
    } else throw new RuntimeError("unsupported_option", "stale_version");
  } else {
    const models = object(created.models);
    ensure(options(models.availableModels).some(m => m.modelId === model), "model_unavailable", "unavailable");
    if (models.currentModelId !== model) await client.request("session/set_model", { sessionId, modelId: model });
  }
  const effort = choices.find(o => o.category === "thought_level" || o.id === "effort" || o.id === "thought_level");
  // A confirmed full variant id carries its own level; a split family id requires an explicit thought_level option.
  if (thinking && (usedFamilyId || effort || !native)) {
    ensure(effort, "stale_thinking", "stale_version");
    await set(effort, thinking);
  }
}

function mcp(access: McpAccess) {
  const { url, authorization } = access;
  const headers = [{ name: "Authorization", value: authorization }];
  return { type: "http", name: product.productId, url, headers };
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

function isWhitelistedMcpPermission(params: Obj, allowed: ReadonlySet<string>) {
  if (!allowed.size || !isObj(params.toolCall)) return false;
  const tc = params.toolCall;
  const meta = isObj(tc._meta) ? tc._meta : null;
  const nestedMeta = meta && isObj(meta.claudeCode) ? meta.claudeCode : null;
  const structured: string[] = [];
  for (const value of [tc.toolName, tc.name, meta?.toolName, meta?.mcpToolName, meta?.tool, nestedMeta?.toolName]) {
    if (typeof value === "string" && value.trim()) structured.push(value);
  }
  if (structured.length) {
    const server = typeof meta?.serverName === "string" ? meta.serverName.trim() : "";
    return structured.some(name =>
      matchesWhitelistedTool(name, allowed) || (server === product.productId && allowed.has(name.trim())),
    );
  }
  return typeof tc.title === "string" && matchesWhitelistedTool(tc.title, allowed);
}

function permissionOutcome(params: Obj, allowed: ReadonlySet<string>) {
  const choices = options(params.options);
  const pick = (target: string) => {
    const match = choices.find(o => o.kind === target || o.optionId === target);
    return match && typeof match.optionId === "string" && match.optionId ? match.optionId : null;
  };
  if (isWhitelistedMcpPermission(params, allowed)) {
    const allow = pick("allow_once");
    if (allow) return { outcome: "selected", optionId: allow };
  }
  const reject = pick("reject_once");
  if (reject) return { outcome: "selected", optionId: reject };
  return { outcome: "cancelled" };
}

export async function runAcp(ctx: ModelContext, io: AdapterIO, launch: Launch, args: string[], native: boolean) {
  await withBridge(io, async (access, activate) => {
    await runChild(ctx, io, launch, args, async client => {
      const init = object(await client.request("initialize", { protocolVersion: 1, clientCapabilities: {} }));
      ensure(init.protocolVersion === 1, "bad_acp_version");
      if (access && native) {
        const caps = object(init.agentCapabilities);
        ensure(isObj(caps.mcpCapabilities) && caps.mcpCapabilities.http === true, "acp_bridge_unavailable", "denied");
      }
      const created = object(await client.request("session/new", {
        cwd: ctx.workspaceRoot, mcpServers: access ? [mcp(access)] : [],
      }));
      const sessionId = text(created.sessionId);
      await select(client, created, sessionId, ctx, io.account.channel);
      const prompt: Obj[] = [{ type: "text", text: native ? io.system + "\n" + io.prompt : io.prompt }];
      for (const img of io.images) prompt.push({ type: "image", data: img.base64, mimeType: img.mediaType });
      let counts: Usage | undefined;
      activate();
      io.dispatched(false);
      const allowedTools = new Set(io.tools.map(t => t.name));
      const final = object(await client.request("session/prompt", { sessionId, prompt }, async row => {
        const p = object(row.params ?? {});
        if (row.id != null) {
          if (row.method === "session/request_permission")
            client.respond(row.id, { outcome: permissionOutcome(p, allowedTools) });
          else client.deny(row.id); // no fs, terminal, login or arbitrary callbacks
          return;
        }
        if (row.method !== "session/update" || p.sessionId !== sessionId || io.terminal()) return;
        const u = object(p.update);
        if (u.sessionUpdate === "agent_message_chunk" && isObj(u.content) &&
          u.content.type === "text" && typeof u.content.text === "string") io.delta(u.content.text);
        if (u.sessionUpdate === "usage_update")
          counts = { inputTokens: count(u.inputTokens), outputTokens: count(u.outputTokens) };
      }));
      if (final.stopReason !== "end_turn")
        throw classifyQuotaSignal(final.error) ?? new RuntimeError("acp_incomplete", "unavailable");
      if (isObj(final.usage))
        counts = { inputTokens: count(final.usage.inputTokens), outputTokens: count(final.usage.outputTokens) };
      io.observed(final.modelId, null, counts);
    }, access);
  });
}
