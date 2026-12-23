import { setTimeout as delay } from "node:timers/promises";
import type { CliAccountQuota, CliChannelKind, ModelDefinition, UnifiedAccountQuota } from "../../contracts/src/index.ts";
import { quota as observation } from "./quota-cache.ts";
import { requiresLogin, type CliClient } from "./cli-child.ts";
import { cliModels, googleModels, openCodeModels } from "./cli-models.ts";
import { probeAuthList, probeRpc, probeText, runLogin, withProfile, type ProcessSpec, type Profile } from "./cli-process.ts";
import { parseAntigravityQuota, parseClaudeQuota, parseCodexQuota } from "./cli-quota.ts";
import { codexServerArgs, initializeCodex } from "./codex.ts";
import { accountIdentity, ensure, isObj, object, parse, RuntimeError, text, type Obj } from "./guard.ts";
import type { RuntimeFiles } from "./settings.ts";
import { terminalLogin, type TerminalAuth } from "./terminal-auth.ts";

const loginArgs: Record<CliChannelKind, readonly string[]> = {
  antigravity: ["acp", "--login"], codex: ["login"], "claude-code": ["auth", "login"], opencode: ["auth", "login"],
};
export async function login(files: RuntimeFiles, profile: Profile, signal: AbortSignal, fake?: TerminalAuth) {
  await withProfile(files, profile, true, signal, async (spec, area) => {
    const { kind } = profile;
    const cmd = spec(loginArgs[kind]);
    const run = () => terminalLogin(cmd, area.tmp, signal, true);
    const ok = kind === "antigravity" || kind === "opencode"
      ? await (fake ? fake({ kind, signal, run }) : terminalLogin(cmd, area.tmp, signal)) : await runLogin(cmd, signal);
    ensure(ok, "login_failed", "login_failed");
  });
}

type Result = Readonly<{
  loggedIn: boolean; models: readonly ModelDefinition[]; identity: string | null; quota: CliAccountQuota | null;
}>;
type ProbeResult = Result & Readonly<{ unifiedQuota: UnifiedAccountQuota; failure?: RuntimeError }>;
type Command = (flags: readonly string[]) => ProcessSpec;
const absent: Result = { loggedIn: false, models: [], identity: null, quota: null };
function identityFrom(data: Obj): string | null {
  return accountIdentity((isObj(data.account) ? data.account.email : undefined) ?? data.email);
}

function authInfo(data: Obj): boolean | undefined {
  if (data.authRequired === true || data.loginRequired === true || data.authenticated === false ||
      data.loggedIn === false || data.isLoggedIn === false || data.account === null) return false;
  if (data.loggedIn === true || data.authenticated === true || data.isLoggedIn === true) return true;
  const account = data.account;
  if (isObj(account)) {
    if (account.loggedIn === false || account.authenticated === false) return false;
    if (account.loggedIn === true || account.authenticated === true) return true;
    return ["email", "organization", "type", "subscriptionType", "tokenSource", "apiKeySource"].some(k =>
      typeof account[k] === "string" && account[k] && account[k] !== "none") || undefined;
  }
}

async function probeCodex(rpc: CliClient, signal: AbortSignal): Promise<Result> {
  await initializeCodex(rpc);
  const auth = object(await rpc.request("account/read", { refreshToken: false }));
  if (authInfo(auth) === false) return absent;
  ensure(authInfo(auth) === true, "unknown_auth_state", "probe_failed");
  const identity = identityFrom(auth);
  const rows: unknown[] = [], seen = new Set<string>();
  let cursor: string | null = null;
  for (let page = 0; page < 10; page++) {
    const result = object(await rpc.request("model/list", cursor ? { cursor } : {}));
    ensure(Array.isArray(result.data), "bad_catalog", "probe_failed");
    rows.push(...result.data);
    if (!result.nextCursor) {
      const stop = new AbortController();
      const rawQuota = await Promise.race([
        rpc.request("account/rateLimits/read", {}).catch((error: unknown) => {
          if (signal.aborted) throw error;
          return null;
        }),
        delay(3_000, null, { signal: AbortSignal.any([signal, stop.signal]) }).catch((error: unknown) => {
          if (signal.aborted) throw error;
          return null;
        }),
      ]).finally(() => stop.abort());
      return { loggedIn: true, models: cliModels("codex", rows), identity, quota: parseCodexQuota(rawQuota) };
    }
    cursor = text(result.nextCursor, 4096);
    ensure(!seen.has(cursor), "catalog_loop", "probe_failed");
    seen.add(cursor);
  }
  throw new RuntimeError("incomplete_catalog", "probe_failed");
}

async function probeClaude(command: Command, signal: AbortSignal): Promise<Result> {
  const args = ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
    "--tools", "", "--setting-sources", "", "--strict-mcp-config", "--no-session-persistence"];
  const info = await probeRpc(command(args), signal, async rpc => {
    rpc.write({ type: "control_request", request_id: "probe-1", request: { subtype: "initialize" } });
    for (;;) {
      const frame = await rpc.next();
      if (frame.type === "control_request") {
        rpc.write({ type: "control_response", response: { subtype: "error", request_id: frame.request_id, error: "Denied" } });
        continue;
      }
      if (frame.type !== "control_response") continue;
      const reply = object(frame.response);
      if (reply.request_id !== "probe-1") continue;
      if (requiresLogin(reply.error)) throw new RuntimeError("login_required", "login_required");
      ensure(reply.subtype === "success", "probe_failed", "probe_failed");
      const nested = isObj(reply.response) ? reply.response : undefined;
      const outer = authInfo(reply), inner = nested && authInfo(nested);
      const identity = (nested && identityFrom(nested)) ?? identityFrom(reply);
      const quota = (nested && parseClaudeQuota(nested)) ?? parseClaudeQuota(reply);
      return { models: nested?.models ?? reply.models, identity, quota,
        loggedIn: outer === false || inner === false ? false : inner ?? outer };
    }
  });
  // A model menu alone can be returned before sign-in.
  let known = info.loggedIn, identity = info.identity, quota = info.quota;
  if (known === undefined) {
    const status = parse(await probeText(command(["auth", "status", "--json"]), signal));
    known = authInfo(status);
    identity ??= identityFrom(status);
    quota ??= parseClaudeQuota(status);
  }
  if (known === false) return absent;
  ensure(known === true, "unknown_auth_state", "probe_failed");
  ensure(Array.isArray(info.models), "bad_catalog", "probe_failed");
  return { loggedIn: true, models: cliModels("claude-code", info.models), identity, quota };
}

async function probeAcp(command: Command, native: boolean, signal: AbortSignal): Promise<Result> {
  const listing = native ? await probeText(command(["models"]), signal).catch((error: unknown) => {
    if (signal.aborted || !(error instanceof RuntimeError) || error.reason !== "probe_failed") throw error;
    return "";
  }) : "";
  const spec = command(["acp"]);
  const created = await probeRpc(spec, signal, async rpc => {
    const init = object(await rpc.request("initialize", { protocolVersion: 1, clientCapabilities: {} }));
    ensure(init.protocolVersion === 1, "protocol_mismatch", "probe_failed");
    if (authInfo(init) === false) return null;
    const session = object(await rpc.request("session/new", { cwd: spec.cwd, mcpServers: [] }));
    if (authInfo(session) === false) return null;
    text(session.sessionId);
    return { session, authenticated: authInfo(session) ?? authInfo(init) };
  });
  if (!created) return absent;
  if (native) {
    const found = googleModels(listing);
    const status = await probeText(command(["login", "--status"]), signal).catch((error: unknown) => {
      if (signal.aborted) throw error;
      return "";
    });
    if (requiresLogin(status) || /not (?:logged|signed) in/i.test(status)) return absent;
    const usageSignal = AbortSignal.any([signal, AbortSignal.timeout(8_000)]);
    const usage = await probeText(command(["usage", "--json"]), usageSignal).catch((error: unknown) => {
      if (signal.aborted || (error instanceof RuntimeError && error.code === "login_required")) throw error;
      if (usageSignal.aborted) throw new RuntimeError("request_timeout", "request_timeout");
      return "";
    });
    if (requiresLogin(usage)) return absent;
    const meta = isObj(created.session._meta) ? created.session._meta : null;
    const agyMeta = meta && isObj(meta.antigravity) ? meta.antigravity : null;
    const tierName = agyMeta && isObj(agyMeta.tier) ? agyMeta.tier.name : undefined;
    const match = /Signed in as\s+([^\s()]+)/i.exec(status);
    return { loggedIn: true, identity: accountIdentity(match?.[1]), quota: parseAntigravityQuota(usage, tierName),
      models: found.length ? found : googleModels(openCodeModels(created.session).map(m => m.id).join("\n")) };
  }
  // OpenCode can start with only a public catalog and no authorized provider.
  const auth = created.authenticated
    ? await probeAuthList(command(["auth", "list"]), signal).catch((error: unknown) => {
      if (signal.aborted) throw error;
      return { loggedIn: true, identity: null };
    })
    : await probeAuthList(command(["auth", "list"]), signal);
  if (!created.authenticated && !auth.loggedIn) return absent;
  return { loggedIn: true, models: openCodeModels(created.session), identity: auth.identity, quota: null };
}

/** Probe allows metadata and authentication requests only. It never creates a model turn. */
export async function probe(files: RuntimeFiles, who: Profile, parent: AbortSignal): Promise<ProbeResult> {
  const signal = AbortSignal.any([parent, AbortSignal.timeout(15_000)]);
  try {
    const result = await withProfile(files, who, false, signal, async command => {
      switch (who.kind) {
        case "codex": return probeRpc(command(codexServerArgs()), signal, rpc => probeCodex(rpc, signal));
        case "claude-code": return probeClaude(command, signal);
        case "antigravity": return probeAcp(command, true, signal);
        case "opencode": return probeAcp(command, false, signal);
      }
    });
    if (!result.loggedIn) return { ...result, unifiedQuota: observation("logged_out", "账号尚未登录") };
    if (who.kind === "opencode") return { ...result, unifiedQuota: observation("unsupported", "OpenCode CLI 暂未提供官方额度查询接口") };
    if (!result.quota) return { ...result, unifiedQuota: observation("probe_failed", "CLI 未返回可解析的额度窗口") };
    const exhausted = result.quota.groups.some(g => g.buckets.some(b => b.remainingPercent === 0));
    return { ...result, unifiedQuota: { ...observation(exhausted ? "exhausted" : "available", exhausted ? "CLI 额度窗口已耗尽" : null), ...result.quota } };
  } catch (error) {
    parent.throwIfAborted();
    if (error instanceof RuntimeError && error.code === "login_required") return { ...absent, unifiedQuota: observation("logged_out", "账号尚未登录") };
    const failure = signal.aborted ? new RuntimeError("request_timeout", "request_timeout") :
      error instanceof RuntimeError ? error : error instanceof Error && error.message === "integrity_error"
        ? new RuntimeError("integrity_error", "integrity_error") : new RuntimeError("probe_failed", "probe_failed");
    return { ...absent, failure, unifiedQuota: observation("probe_failed", failure.code === "request_timeout" ? "CLI 额度探测超时" : "CLI 额度探测失败") };
  }
}
