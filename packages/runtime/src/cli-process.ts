import { spawn, spawnSync, type ChildProcess, type ChildProcessWithoutNullStreams } from "node:child_process";
import { once } from "node:events";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { CliChannelKind } from "../../contracts/src/index.ts";
import { requiresLogin, rpcClient, type CliClient, type Launch } from "./cli-child.ts";
import { withCliEgress } from "./cli-egress.ts";
import { isAccountIneligibleSignal } from "./failover.ts";
import { accountIdentity, ensure, RuntimeError } from "./guard.ts";
import type { LoginArea, RuntimeFiles } from "./settings.ts";

export type Profile = Readonly<{ kind: CliChannelKind; scope: string; proxy: string | null }>;
export type ProcessSpec = Readonly<{ file: string; args: readonly string[]; env: Record<string, string>; cwd: string }>;
export const CLI_PROBE_TIMEOUT_MS = 35_000;
export const AGY_USAGE_INELIGIBLE = "account_ineligible";
const PROBE_STDERR_LIMIT = 8 * 1024;

function privateProfile(files: RuntimeFiles, profile: Profile, area: LoginArea, login: boolean): Launch {
  const { kind, scope } = profile;
  const { vendor, ...paths } = files.profile(kind, scope);
  const program = files.program(kind);
  ensure(isAbsolute(program.file), "unmanaged_program", "denied");
  const win = process.platform === "win32";
  const system = win ? [join(process.env.SystemRoot ?? "C:\\Windows", "System32")] : ["/usr/bin", "/bin"];
  // No shell profile, ambient proxy, credential source, NODE_OPTIONS or global tool installation.
  const env: Record<string, string> = {
    ...paths, LANG: "en_US.UTF-8", PATH: [dirname(program.file), ...system].join(delimiter),
    TEMP: area.tmp, TMP: area.tmp, TMPDIR: area.tmp, XDG_RUNTIME_DIR: area.tmp, NO_COLOR: "1",
    GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never",
    ...(login ? { TERM: "xterm-256color" } : { TERM: "dumb", CI: "1" }),
  };
  if (win) env.SystemRoot = process.env.SystemRoot ?? "C:\\Windows";
  if (kind === "antigravity") env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE = "1";
  if (kind === "codex") env.CODEX_HOME = vendor;
  if (kind === "muse") {
    env.MUSE_NO_AUTO_UPDATE = "1";
    if (!login) env.MUSE_LOGIN = "0";
  }
  if (kind === "claude-code") Object.assign(env, {
    CLAUDE_CONFIG_DIR: vendor, DISABLE_AUTOUPDATER: "1", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  });
  if (kind === "opencode") Object.assign(env, {
    OPENCODE_DISABLE_AUTOUPDATE: "1", OPENCODE_DISABLE_PROJECT_CONFIG: "1", OPENCODE_DISABLE_CLAUDE_CODE: "1",
    OPENCODE_DISABLE_EXTERNAL_SKILLS: "1", OPENCODE_DISABLE_DEFAULT_PLUGINS: "1",
    OPENCODE_CONFIG_CONTENT: JSON.stringify({ permission: { "*": "deny" }, autoupdate: false, share: "disabled", plugin: [] }),
  });
  return { program, env, vendor };
}

/** The caller provides only literal vendor flags. Wrap both probes and logins in the runtime's real egress policy. */
export async function withProfile<T>(files: RuntimeFiles, who: Profile, login: boolean, signal: AbortSignal,
  fn: (command: (flags: readonly string[]) => ProcessSpec, area: LoginArea) => Promise<T>) {
  signal.throwIfAborted();
  const area = files.managed.area(who.kind, who.scope);
  try {
    const launch = privateProfile(files, who, area, login);
    const io = { account: who, assertLive: () => signal.throwIfAborted(), timeoutMs: CLI_PROBE_TIMEOUT_MS };
    return await withCliEgress({ abortSignal: signal }, io, launch, null, async ({ program, env }) => {
      signal.throwIfAborted();
      return fn(flags => ({ file: program.file, args: [...program.args, ...flags], env, cwd: area.cwd }), area);
    });
  } finally { area.dispose(); }
}

const unix = process.platform !== "win32";
// A login that inherits a real terminal must stay in its foreground group for reads and tty control.
export function shouldDetach(terminal: boolean, isTTY: boolean | undefined) {
  return unix && !(terminal && isTTY);
}

function group(child: ChildProcess, detached: boolean, signal: NodeJS.Signals | 0) {
  const pid = child.pid;
  if (!pid) return false;
  try {
    // A detached leader may already be gone while its descendants still own a callback listener.
    if (unix && detached) return process.kill(-pid, signal);
    if (child.exitCode !== null || child.signalCode !== null) return false;
    if (signal === 0) return true;
    if (unix) return child.kill(signal); // Never signal the helper's shared foreground group.
    const tool = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe");
    const r = spawnSync(tool, ["/pid", String(pid), "/T", "/F"], { shell: false, windowsHide: true,
      env: { SystemRoot: process.env.SystemRoot ?? "C:\\Windows" }, stdio: "ignore", timeout: 3000 });
    if (r.status !== 0) child.kill("SIGKILL");
    return true;
  } catch { return false; }
}

async function stopTree(child: ChildProcess, detached: boolean) {
  if (!group(child, detached, "SIGTERM")) return;
  const deadline = performance.now() + 500;
  while (group(child, detached, 0) && performance.now() < deadline) await delay(15);
  if (group(child, detached, 0)) group(child, detached, "SIGKILL");
}

async function manage<T>(child: ChildProcess, detached: boolean, signal: AbortSignal,
  fn: (exit: Promise<number | null>) => Promise<T>) {
  const closed = new Promise<void>(resolve => child.once("close", () => resolve()));
  const exit = new Promise<number | null>(resolve => child.once("exit", resolve));
  let stopping: Promise<void> | undefined;
  const terminate = () => { stopping ??= stopTree(child, detached); };
  signal.addEventListener("abort", terminate, { once: true });
  try {
    await once(child, "spawn");
    signal.throwIfAborted();
    const output = await fn(exit);
    signal.throwIfAborted();
    return output;
  } finally {
    signal.removeEventListener("abort", terminate);
    child.stdin?.end();
    if (!signal.aborted && child.exitCode == null) {
      const timer = new AbortController();
      try { await Promise.race([closed, delay(75, undefined, { signal: timer.signal })]); }
      finally { timer.abort(); }
    }
    terminate();
    await stopping;
    child.stdout?.destroy();
    child.stderr?.destroy();
    await closed;
  }
}

function pipe(spec: ProcessSpec, signal: AbortSignal) {
  signal.throwIfAborted();
  const detached = unix;
  const child = spawn(spec.file, spec.args, { cwd: spec.cwd, env: spec.env, stdio: "pipe",
    detached, windowsHide: true, shell: false });
  child.stdin.on("error", () => {}); // EOF race; never report child text.
  return { child, detached };
}

export async function runLogin(spec: ProcessSpec, signal: AbortSignal, terminal = false) {
  signal.throwIfAborted();
  const detached = shouldDetach(terminal, terminal && process.stdin.isTTY);
  const child = spawn(spec.file, spec.args, { cwd: spec.cwd, env: spec.env, stdio: terminal ? "inherit" : "ignore",
    detached, windowsHide: !terminal, shell: false });
  return manage(child, detached, signal, async exit => (await exit) === 0);
}

async function probeProcess<T>(spec: ProcessSpec, signal: AbortSignal,
  run: (child: ChildProcessWithoutNullStreams, exit: Promise<number | null>) => Promise<T>, detectUsageEligibility = false) {
  const { child, detached } = pipe(spec, signal);
  const stderr = Buffer.alloc(PROBE_STDERR_LIMIT);
  let bytes = 0;
  // Keep draining after the limit, but classify only the bounded prefix and never return it.
  child.stderr.on("data", (part: Buffer) => { bytes += part.copy(stderr, bytes); });
  try { return await manage(child, detached, signal, exit => run(child, exit)); }
  catch (error) {
    signal.throwIfAborted();
    const diagnostic = stderr.toString("utf8", 0, bytes);
    if (detectUsageEligibility && isAccountIneligibleSignal(diagnostic)) throw new RuntimeError(AGY_USAGE_INELIGIBLE, "probe_failed");
    if (requiresLogin(diagnostic) || (error instanceof RuntimeError && error.code === "login_required"))
      throw new RuntimeError("login_required", "login_required");
    throw error;
  }
}

export function probeText(spec: ProcessSpec, signal: AbortSignal, detectUsageEligibility = false) {
  return probeProcess(spec, signal, async (child, exit) => {
    child.stdin.end();
    let bytes = 0;
    const parts: Buffer[] = [];
    for await (const part of child.stdout) {
      ensure(Buffer.isBuffer(part) && (bytes += part.length) <= 4_194_304, "cli_output_limit");
      parts.push(part);
    }
    const value = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(parts));
    if ((await exit) !== 0) {
      if (detectUsageEligibility && isAccountIneligibleSignal(value)) throw new RuntimeError(AGY_USAGE_INELIGIBLE, "probe_failed");
      if (requiresLogin(value) || /"(?:loggedIn|authenticated|isLoggedIn)"\s*:\s*false/.test(value)) throw new RuntimeError("login_required", "login_required");
      throw new RuntimeError("probe_failed", "probe_failed");
    }
    return value;
  }, detectUsageEligibility);
}

const ANSI_ESCAPE = /\x1b(?:\[[0-9;?]*[A-Za-z]|\][^\x07]*(?:\x07|\x1b\\))/g;
const EMAIL_RE = /\b([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/;
const AUTH_METHOD_WORDS = new Set([
  "oauth", "api", "apikey", "api-key", "token", "wellknown", "well-known", "env",
  "authenticated", "active", "logged", "in", "credential", "credentials", "default", "key",
]);
const HEADER_LINE = /^(?:credentials?|environment|providers?|auth|accounts?|method|status|source)\b/i;

/** Parse OpenCode `auth list` output cleanly: strips ANSI, never leaks tokens/paths, validates via accountIdentity. */
export function parseOpenCodeAuthOutput(raw: string): Readonly<{ loggedIn: boolean; identity: string | null }> {
  const clean = raw.replace(ANSI_ESCAPE, "");
  const loggedIn = /(?:^|\s)[1-9]\d*\s+credentials?\s*$/im.test(clean);
  if (!loggedIn) return Object.freeze({ loggedIn: false, identity: null });
  const providers: string[] = [];
  for (const rawLine of clean.split(/\r?\n/)) {
    const line = rawLine.replace(/^[\s┌┐└┘├┤│─●○◆◇•*+-]+/, "").trim();
    if (!line || /^\d+\s+credentials?\b/i.test(line) || HEADER_LINE.test(line)) continue;
    if (/[\\/~]|auth\.json|https?:\/\//i.test(line)) continue;
    const email = EMAIL_RE.exec(line)?.[1];
    if (email) {
      const checked = accountIdentity(email);
      if (checked) return Object.freeze({ loggedIn: true, identity: checked });
    }
    const tokens = line.replace(/[()[\],:;]+/g, " ").split(/\s+/).filter(Boolean);
    for (const tok of tokens) {
      if (AUTH_METHOD_WORDS.has(tok.toLowerCase())) continue;
      // Reject long opaque hex/base64-like strings that could be tokens.
      if (tok.length > 32 || /^[A-Za-z0-9+/=_-]{24,}$/.test(tok)) continue;
      if (!/^[A-Za-z][A-Za-z0-9._-]{1,31}$/.test(tok)) continue;
      const checked = accountIdentity(tok);
      if (checked && !providers.includes(checked)) {
        providers.push(checked);
        break;
      }
    }
    if (providers.length >= 3) break;
  }
  const identity = providers.length ? accountIdentity(providers.join(",")) : null;
  return Object.freeze({ loggedIn: true, identity });
}

/** OpenCode prints its terminal UI to stderr on some releases. Verify positive count and safely extract
 * provider/account identity without exposing tokens or file paths. */
export function probeAuthList(spec: ProcessSpec, signal: AbortSignal) {
  const { child, detached } = pipe(spec, signal);
  async function collect(stream: NodeJS.ReadableStream) {
    let length = 0;
    const parts: Buffer[] = [];
    for await (const part of stream) {
      ensure(Buffer.isBuffer(part) && (length += part.length) < 262_144, "cli_output_limit");
      parts.push(part);
    }
    return Buffer.concat(parts).toString("utf8");
  }
  return manage(child, detached, signal, async exit => {
    child.stdin.end();
    const [out, err, code] = await Promise.all([collect(child.stdout), collect(child.stderr), exit]);
    ensure(code === 0, "auth_list_failed", "probe_failed");
    const parsedOut = parseOpenCodeAuthOutput(out);
    const parsedErr = parseOpenCodeAuthOutput(err);
    const loggedIn = parsedOut.loggedIn || parsedErr.loggedIn;
    const identity = parsedOut.identity ?? parsedErr.identity;
    return Object.freeze({ loggedIn, identity: loggedIn ? identity : null });
  });
}

export function probeRpc<T>(spec: ProcessSpec, signal: AbortSignal, fn: (rpc: CliClient) => Promise<T>) {
  return probeProcess(spec, signal, child =>
    fn(rpcClient(child, { timeoutMs: CLI_PROBE_TIMEOUT_MS, toolWaitMs: () => 0 }, signal)));
}
