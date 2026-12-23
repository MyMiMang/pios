import { type CompanyStore } from "../../packages/company/src/index.ts";
import type { LiveRuntimeView } from "../../packages/contracts/src/index.ts";
import { RuntimeError, type Obj, type Runtime, type ToolDefinition, type ToolReply } from "../../packages/runtime/src/index.ts";
import { schema } from "./chat-tools-format.ts";

const target = { channel: { type: "string" }, accountId: { type: "string" } };
const actions = ["clear_cooldown", "promote_account", "set_failover_order"] as const;

export const RUNTIME_OPS_DEFINITIONS: readonly ToolDefinition[] = Object.freeze([
  { name: "pi.runtime.status", description: "只读查看脱敏的全渠道运行时、账号额度、对话路由与能力配置。", inputSchema: schema({}) },
  { name: "pi.runtime.probe", description: "实测指定渠道或账号额度；省略目标则批量探测。标准模式须经确认。", inputSchema: schema(target) },
  { name: "pi.runtime.account_ops", description: "仅同渠道清冷却、将健康账号设为首选或调整轮换顺序；不得换渠道或模型。标准模式须经确认。",
    inputSchema: schema({ ...target, action: { type: "string", enum: actions }, order: { type: "array", items: { type: "string" } },
      autoFailover: { type: "boolean" } }, ["action", "channel"]) },
  { name: "pi.diagnostics.recent", description: "只读查看近期脱敏故障、异常和额度诊断。", inputSchema: schema({
    channel: { type: "string" }, kind: { type: "string" }, limit: { type: "integer", minimum: 1, maximum: 50 },
  }) },
]);
export const RUNTIME_OPS_NAMES: ReadonlySet<string> = new Set(RUNTIME_OPS_DEFINITIONS.map(def => def.name));

type Target = Readonly<{ channel?: string; accountId?: string }>;
// Drop the entire field on a credential marker so quoted, multiline and opaque values cannot survive it.
const secretPattern = /(?:(?<![\p{L}\p{N}])sk[-_]|AIza|ya29\.|eyJ[A-Za-z0-9_-]|\bbearer\s|\bbasic\s+[A-Za-z0-9+/=]+|\b(?:set[-_ ]?cookie|cookie|password|passwd|authorization|credentials?)["']?\s*[:=：]|\b(?:api[ _-]?key|(?:oauth|access|id|refresh|auth|session)[ _-]?token|token|client[ _-]?secret|secret)["']?\s*[:=：]|-----BEGIN [^-\n]*PRIVATE KEY|密码["']?\s*[:：=]|\b(?:gh[pousr]_|github_pat_|xox[baprs]-|AKIA[A-Z0-9]{16}))/iu;
function safeText(text: string): string {
  const normalized = text.normalize("NFKC");
  let decoded = normalized.replaceAll(/\p{Cf}/gu, "");
  for (let i = 0; i < 3; i++) decoded = decoded.replace(/%([\da-f]{2})/gi, (_, h: string) => String.fromCharCode(Number.parseInt(h, 16)));
  if (secretPattern.test(decoded) || /:\/\/[^/\s?#]*@|(?:^|\s)[^/\s:@?#]+:[^/\s@?#]+@/u.test(decoded)) return "[已脱敏]";
  // Error URLs can contain arbitrary query/path tokens; retain only noncredential URL context.
  return normalized.replace(/[a-z][a-z\d+.-]*:\/\/[^\s<>"'`]+/gi, url => safeProxy(url) ?? "[已脱敏]");
}
function safeProxy(raw: string): string | null {
  try {
    const u = new URL(raw);
    if (!["http:", "https:", "socks:", "socks4:", "socks4a:", "socks5:", "socks5h:"].includes(u.protocol) ||
        !u.host || secretPattern.test(u.host)) return null;
    return `${u.protocol}//${u.host}`;
  } catch { return null; }
}
function contextText(s: string | null | undefined) { return s == null ? null : safeText(s); }
function identityText(value: string | null | undefined) {
  return contextText(value)?.replace(/[\w.+-]+@[\w.-]+/g, "[已隐藏邮箱]") ?? null;
}
function accountStatus(a: LiveRuntimeView["accounts"][number]) {
  const q = a.quota;
  return { id: safeText(a.id), alias: safeText(a.id), identity: identityText(a.identity), active: a.active,
    priority: a.priority, configured: a.configured, health: a.health, cooldownUntil: a.cooldownUntil,
    cooldownReason: a.cooldownReason, quota: { state: q.state, reason: contextText(q.reason), source: q.source,
      tier: contextText(q.tier), fetchedAt: q.fetchedAt, groups: q.groups.map(g => ({ name: safeText(g.name), buckets: g.buckets.map(b => ({
        id: safeText(b.id), window: b.window, label: safeText(b.label), remainingPercent: b.remainingPercent,
        remaining: b.remaining, limit: b.limit, resetAt: contextText(b.resetAt),
      })) })), balance: q.balance && { currency: safeText(q.balance.currency), amount: q.balance.amount,
        granted: q.balance.granted, toppedUp: q.balance.toppedUp, label: contextText(q.balance.label) },
    } };
}
function channelsStatus(view: LiveRuntimeView, filter: Target = {}) {
  return view.channels.filter(c => filter.channel === undefined || c.id === filter.channel).map(c => ({
    id: safeText(c.id), kind: c.kind, name: safeText(c.title ?? c.id), autoFailover: view.failover[c.id] ?? true,
    modelsCount: c.models.length, accounts: view.accounts.filter(a => a.channel === c.id &&
      (filter.accountId === undefined || filter.accountId === a.id)).map(accountStatus),
  }));
}

function fail(reason: string, code?: "not_found" | "denied" | "conflict"): never { throw new RuntimeError(reason, code); }
function fields(args: Obj, allowed: readonly string[]) {
  if (Object.keys(args).some(k => !allowed.includes(k))) fail("runtime_ops_unexpected_field");
}
function identifier(value: unknown): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/.test(value) || safeText(value) !== value)
    fail("runtime_ops_invalid_identifier");
  return value;
}
function optionalId(value: unknown) { return value === undefined ? undefined : identifier(value); }
function validateTarget(view: LiveRuntimeView, { channel, accountId }: Target) {
  if (channel !== undefined && !view.channels.some(c => c.id === channel)) fail("unknown_channel", "not_found");
  if (accountId !== undefined && !view.accounts.some(a => a.id === accountId && (channel === undefined || a.channel === channel)))
    fail("unknown_account_in_channel", "not_found");
}
function parseOperation(args: Obj) {
  // Exact, flat allowlist: attempts to pass any destination/model override are rejected before approval.
  if (["model", "targetModel", "targetChannel", "switchModel", "provider"].some(k => Object.hasOwn(args, k)))
    fail("cross_channel_or_model_switch_forbidden", "denied");
  const { action } = args;
  switch (action) {
    case "clear_cooldown":
      fields(args, ["action", "channel", "accountId"]);
      return { action, channel: identifier(args.channel), accountId: optionalId(args.accountId) } as const;
    case "promote_account":
      fields(args, ["action", "channel", "accountId"]);
      return { action, channel: identifier(args.channel), accountId: identifier(args.accountId) } as const;
    case "set_failover_order": {
      fields(args, ["action", "channel", "order", "autoFailover"]);
      const { order, autoFailover } = args;
      if (order !== undefined && (!Array.isArray(order) || order.length > 512)) fail("invalid_account_order");
      if ((autoFailover !== undefined && typeof autoFailover !== "boolean") || (order === undefined && autoFailover === undefined))
        fail("invalid_failover_settings");
      return { action, channel: identifier(args.channel), order: order === undefined ? undefined : Array.from(order, identifier), autoFailover } as const;
    }
    default: return fail("unsupported_same_channel_action", "denied");
  }
}
function validateOperation(view: LiveRuntimeView, op: ReturnType<typeof parseOperation>) {
  validateTarget(view, { channel: op.channel });
  const accounts = view.accounts.filter(a => a.channel === op.channel);
  if (op.action === "set_failover_order") {
    if (op.order && (accounts.length !== op.order.length || new Set(op.order).size !== op.order.length ||
      op.order.some(id => !accounts.some(a => a.id === id)))) fail("invalid_same_channel_account_order");
    return null;
  }
  const a = accounts.find(a => a.id === op.accountId);
  if (op.accountId !== undefined && !a) fail("unknown_account_in_channel", "not_found");
  if (op.action === "promote_account" && (!a?.configured || a.health !== "healthy")) fail("account_is_not_configured_and_healthy", "denied");
  return a;
}

type Gate = (summary: string, parameters: Readonly<Record<string, string>>) => Promise<boolean>;
const ownerDenied = () => ({ value: { ok: false, denied: true, reason: "owner_denied" } });
export type RuntimeOpsService = ReturnType<typeof createRuntimeOps>;
export function createRuntimeOps(runtime: Pick<Runtime, "view" | "refreshQuota" | "change" | "promoteAccount" | "clearCooldown">,
  store: ReadStore & Pick<CompanyStore, "fullAccessState">,
  stats: () => Readonly<{ mcp: Obj; skills: Obj; routines: Obj }>) {
  async function invoke(tool: string, args: Obj, signal: AbortSignal, gate: Gate, assertLive?: () => void): Promise<ToolReply> {
    signal.throwIfAborted();
    const view = runtime.view();
    const fullAccess = store.fullAccessState().enabled;
    async function requireApproval(summary: string, parameters: Readonly<Record<string, string>>) {
      if (!fullAccess && !await gate(summary, { ...parameters, revision: String(view.revision) })) return false;
      signal.throwIfAborted();
      assertLive?.();
      if (fullAccess && !store.fullAccessState().enabled) fail("permission_mode_changed_retry", "conflict");
      if (runtime.view().revision !== view.revision) fail("runtime_settings_changed_retry", "conflict");
      return true;
    }
    if (tool === "pi.runtime.status") {
      fields(args, []);
      return { value: runtimeStatus(view, store, fullAccess, stats()) };
    }
    if (tool === "pi.diagnostics.recent") return { value: recentDiagnostics(view, store, args) };
    if (tool === "pi.runtime.probe") {
      fields(args, ["channel", "accountId"]);
      const channel = optionalId(args.channel), accountId = optionalId(args.accountId);
      const filter = { ...(channel === undefined ? {} : { channel }), ...(accountId === undefined ? {} : { accountId }) };
      validateTarget(view, filter);
      if (!await requireApproval("实测额度", filter)) return ownerDenied();
      validateTarget(runtime.view(), filter);
      const { runtimeView, refreshedCount, failedCount } = await runtime.refreshQuota(channel, accountId, signal);
      signal.throwIfAborted();
      return { value: { refreshedCount, failedCount, channels: channelsStatus(runtimeView, filter) } };
    }
    if (tool !== "pi.runtime.account_ops") return fail("unknown_runtime_tool", "not_found");
    const op = parseOperation(args);
    validateOperation(view, op);
    const parameters: Record<string, string> = { action: op.action, channel: op.channel };
    if (op.action === "set_failover_order") {
      if (op.autoFailover !== undefined) parameters.autoFailover = String(op.autoFailover);
      if (op.order !== undefined) {
        const order = op.order.join(" → ");
        // Approval cards limit field size. Never ask the owner to approve a truncated order.
        if (!fullAccess && order.length > 240) fail("account_order_too_long_for_approval");
        parameters.order = order;
      }
    } else if (op.accountId !== undefined) parameters.accountId = op.accountId;
    if (!await requireApproval("同渠道账号运维", parameters)) return ownerDenied();
    const before = runtime.view();
    if (before.revision !== view.revision) fail("runtime_settings_changed_retry", "conflict");
    const account = validateOperation(before, op);
    switch (op.action) {
      case "clear_cooldown": runtime.clearCooldown(op.channel, op.accountId); break;
      case "promote_account": {
        if (!account) return fail("unknown_account_in_channel", "not_found");
        runtime.promoteAccount(op.channel, account.profileRef, account.generation, true);
        if (!runtime.view().accounts.some(a => a.channel === op.channel && a.id === account.id && a.active))
          fail("preferred_account_not_changed", "conflict");
        break;
      }
      case "set_failover_order": await runtime.change({ kind: "channel.failover.set", expectedRevision: before.revision,
        channel: op.channel, autoFailover: op.autoFailover ?? before.failover[op.channel] ?? true,
        ...(op.order === undefined ? {} : { order: op.order }) }); break;
    }
    return { value: { ok: true, action: op.action, channels: channelsStatus(runtime.view(), { channel: op.channel }) } };
  }
  return Object.freeze({ invoke });
}

type ReadStore = Pick<CompanyStore, "toolsPolicy" | "chatRoutes" | "getCompany" | "listIncidents" | "listDiagnoses" | "getRun" | "getEventsAfter">;

function runtimeStatus(view: LiveRuntimeView, store: ReadStore, fullAccess: boolean,
  stats: Readonly<{ mcp: Obj; skills: Obj; routines: Obj }>) {
  const { builtinBrowser, assistantDesktop, hostControl } = store.toolsPolicy();
  const { allowedModels } = store.getCompany();
  return {
    permissionMode: { fullAccess }, tools: { builtinBrowser, assistantDesktop, hostControl },
    channels: channelsStatus(view), chatRoutes: redact(store.chatRoutes()),
    allowedModels: { count: allowedModels.length, items: redact(allowedModels) },
    proxies: view.proxies.map(({ id, url }) => ({ id: safeText(id), url: safeProxy(url) })),
    mcp: redact(stats.mcp), skills: redact(stats.skills), routines: redact(stats.routines),
  };
}

// Recursively redact values AND drop credential-bearing keys. Whitelist the surrounding projections.
function redact(value: unknown, depth = 0): unknown {
  if (depth > 12) return "[已脱敏]";
  if (typeof value === "string") return safeText(value);
  if (Array.isArray(value)) return value.map(v => redact(v, depth + 1));
  if (value !== null && typeof value === "object") return Object.fromEntries(Object.entries(value).flatMap(([key, child]) => {
    const folded = key.normalize("NFKC").replaceAll(/[^\p{L}\p{N}]/gu, "").toLowerCase();
    if (safeText(key) !== key || /(?:apikey|token|cookie|authorization|password|passwd|密码|secret|credential|privatekey)/u.test(folded)) return [];
    return [[key, redact(child, depth + 1)]];
  }));
  return value;
}

function recentDiagnostics(view: LiveRuntimeView, store: ReadStore, args: Obj) {
  fields(args, ["channel", "kind", "limit"]);
  const channel = optionalId(args.channel), kind = optionalId(args.kind);
  const requested = args.limit ?? 20;
  if (typeof requested !== "number" || !Number.isSafeInteger(requested) || requested < 1 || requested > 50)
    return fail("invalid_diagnostic_limit");
  validateTarget(view, { ...(channel === undefined ? {} : { channel }) });
  const records: { kind: string; source: string; channel: string | null; at: number | null; detail: unknown }[] = [];
  const cursor = store.getEventsAfter(0, 1).watermark;
  for (const e of store.getEventsAfter(Math.max(0, cursor - 500), 500).events) {
    if (e.kind !== "run.failed") continue;
    const run = store.getRun(e.entityId as Parameters<CompanyStore["getRun"]>[0]);
    records.push({ kind: "run_failed", source: "run", channel: run.modelSnapshot.provider, at: e.createdAt,
      detail: { runId: run.id, failureKey: run.failureKey, streak: e.payload.streak } });
  }
  for (const d of store.listDiagnoses(200)) {
    const run = store.getRun(d.runId);
    records.push({ kind: d.signal, source: "diagnostic", channel: run.modelSnapshot.provider, at: d.createdAt,
      detail: { id: d.id, runId: d.runId, category: d.category, summary: d.summary, proposal: d.proposal } });
  }
  for (const i of store.listIncidents()) {
    const run = store.getRun(i.runId);
    records.push({ kind: i.kind, source: "incident", channel: run.modelSnapshot.provider, at: i.updatedAt,
      detail: { id: i.id, runId: i.runId, state: i.state, severity: i.severity, failureKey: i.failureKey,
        detail: i.detail, resolutionNote: i.resolutionNote } });
  }
  for (const a of view.accounts) {
    if (a.cooldownReason && a.cooldownUntil !== null) records.push({ kind: "cooldown", source: "account", channel: a.channel,
      at: a.quota.fetchedAt, detail: { accountId: a.id, until: a.cooldownUntil, reason: a.cooldownReason } });
    if (a.quota.state === "probe_failed") records.push({ kind: "probe_failed", source: "account", channel: a.channel,
      at: a.quota.fetchedAt, detail: { accountId: a.id, state: a.quota.state, reason: a.quota.reason, source: a.quota.source } });
  }
  const items = records.filter(r => (channel === undefined || channel === r.channel) &&
    (kind === undefined || kind === r.kind || kind === r.source)).sort((a, b) => (b.at ?? -1) - (a.at ?? -1));
  return redact({ items: items.slice(0, requested), count: Math.min(items.length, requested), limit: requested });
}
