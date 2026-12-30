import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { once } from "node:events";
import { delimiter, dirname, isAbsolute, win32 } from "node:path";
import { classifyCliError, MAX_CLI_DIAGNOSTIC } from "./failover.ts";
import { isUnsupportedFastError } from "./fast-overrides.ts";
import { ensure, isObj, parse, RuntimeError, type Obj } from "./guard.ts";
import { isApiContextOverflowText } from "./transport.ts";
import type { AdapterIO, ModelContext } from "./protocol.ts";
import { withCliEgress } from "./cli-egress.ts";
import { drainTransport, type McpAccess } from "./mcp.ts";

type Env = Record<string, string>;
export function windowsCliEnv(paths: Readonly<Record<string, string>>, baseEnv: NodeJS.ProcessEnv = process.env) {
  const candidate = baseEnv.SystemRoot;
  const root = candidate && /^[a-z]:\\[^:*?"<>|/;\x00-\x1f]+$/i.test(candidate) && !candidate.includes("..")
    ? candidate : "C:\\Windows";
  const systemDir = win32.join(root, "System32");
  const vars: Env = {
    SystemRoot: root, WINDIR: root, SystemDrive: root.slice(0, 2), OS: "Windows_NT",
    COMSPEC: win32.join(systemDir, "cmd.exe"), PATHEXT: ".COM;.EXE;.BAT;.CMD",
  };
  const home = paths.USERPROFILE;
  if (home && /^[a-z]:\\/i.test(home)) {
    vars.HOMEDRIVE = home.slice(0, 2);
    vars.HOMEPATH = home.slice(2);
  }
  for (const key of ["ProgramData", "ALLUSERSPROFILE", "ProgramFiles", "ProgramFiles(x86)", "CommonProgramFiles",
    "USERNAME", "USERDOMAIN", "COMPUTERNAME", "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE"]) {
    const value = baseEnv[key];
    if (value) vars[key] = value;
  }
  return { vars, systemDir };
}

export function privateLaunch(io: AdapterIO) {
  const { account, files, attempt } = io;
  const kind = account.channel.kind;
  const { vendor, ...paths } = files.profile(kind, account.entry.scope);
  const program = files.program(kind);
  ensure(isAbsolute(program.file), "unmanaged_program", "denied");
  const { tmp } = attempt;
  const win = process.platform === "win32" ? windowsCliEnv(paths) : null;
  const env: Env = {
    ...paths, ...win?.vars, PATH: [dirname(program.file), dirname(process.execPath), ...(win ? [win.systemDir] : [])].join(delimiter),
    LANG: "en_US.UTF-8", TMPDIR: tmp, TEMP: tmp, TMP: tmp, XDG_RUNTIME_DIR: tmp,
    NO_COLOR: "1", TERM: "dumb", CI: "1", GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never",
  };
  return { env, vendor, program };
}
export type Launch = ReturnType<typeof privateLaunch>;

async function* frames(child: ChildProcessWithoutNullStreams, acp: boolean) {
  const frame = (line: string) => {
    try { return parse(line); }
    catch (error) {
      if (acp && error instanceof RuntimeError && error.reason === "malformed_response")
        throw new RuntimeError("acp_invalid_payload", "unavailable");
      throw error;
    }
  };
  let buffer = "", total = 0;
  child.stdout.setEncoding("utf8");
  for await (const value of child.stdout) {
    ensure(typeof value === "string" && (total += value.length) <= 16_777_216, "cli_output_limit");
    buffer += value;
    for (;;) {
      const at = buffer.indexOf("\n");
      if (at < 0) break;
      const line = buffer.slice(0, at).trim();
      buffer = buffer.slice(at + 1);
      if (line) yield frame(line);
    }
    ensure(buffer.length < 2_097_152, "cli_frame_limit");
  }
  if (buffer.trim()) yield frame(buffer);
}

export function cliTimeoutMs(timeoutMs: number, thinking?: string | null): number {
  if (timeoutMs < 60_000) return timeoutMs;
  return thinking === "high" ? 240_000 : thinking === "xhigh" || thinking === "max" ? 420_000 : timeoutMs;
}

export function rpcClient(child: ChildProcessWithoutNullStreams, io: Pick<AdapterIO, "timeoutMs" | "toolWaitMs">,
  signal: AbortSignal, thinking?: string | null, acp = false) {
  const timeoutMs = cliTimeoutMs(io.timeoutMs, thinking);
  const input = frames(child, acp);
  let serial = 0;
  const write = (row: Obj) => {
    signal.throwIfAborted();
    ensure(!child.stdin.destroyed && child.stdin.writable, "cli_disconnected");
    child.stdin.write(JSON.stringify(row) + "\n");
  };
  async function next() {
    signal.throwIfAborted();
    let timer: NodeJS.Timeout | undefined;
    let stop = () => {};
    try {
      const closed = new Promise<never>((_, reject) => {
        stop = () => reject(new RuntimeError("cli_aborted", "unavailable"));
        signal.addEventListener("abort", stop, { once: true });
        // ACP and stream-json can be silent while their private HTTP bridge waits for the owner.
        // Only host-measured tool time can suspend this deadline, at most one decision window per read.
        const start = performance.now(), prior = io.toolWaitMs();
        const expire = () => {
          const credit = Math.min(300_000, io.toolWaitMs() - prior);
          const remaining = timeoutMs + credit - (performance.now() - start);
          if (remaining > 0) timer = setTimeout(expire, Math.ceil(remaining));
          else reject(new RuntimeError("cli_timeout", "unavailable"));
        };
        timer = setTimeout(expire, timeoutMs);
      });
      const row = await Promise.race([input.next(), closed]);
      ensure(!row.done, "cli_closed", "unavailable");
      signal.throwIfAborted();
      return row.value;
    } catch (error) {
      if ((child.exitCode !== null || child.signalCode !== null) &&
        error instanceof Error && "code" in error && error.code === "ERR_STREAM_PREMATURE_CLOSE") {
        throw new RuntimeError("cli_closed", "unavailable");
      }
      throw error;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
    }
  }
  const respond = (id: unknown, result: Obj) => write({ jsonrpc: "2.0", id, result });
  const deny = (id: unknown) => write({ jsonrpc: "2.0", id, error: { code: -32601, message: "Unavailable" } });
  async function request(method: string, params: Obj, onFrame?: (row: Obj) => Promise<void>) {
    const id = ++serial;
    write({ jsonrpc: "2.0", id, method, params });
    for (;;) {
      const row = await next();
      if (row.method === undefined && row.id === id) {
        const acpRequest = acp || method.startsWith("session/") || params.protocolVersion === 1;
        if (acp && ((row.error != null && (!isObj(row.error) || Object.hasOwn(row, "result"))) ||
          (row.jsonrpc !== undefined && row.jsonrpc !== "2.0"))) throw new RuntimeError("acp_invalid_payload", "unavailable");
        if (row.error && isCliContextTooLong(row.error)) throw new RuntimeError("context_too_long");
        if (row.error && isUnsupportedFastError(row.error)) throw new RuntimeError("unsupported_fast", "bad_request");
        if (row.error) {
          // Some ACP servers use -32000 for every provider error, not just authentication.
          const provider = classifyCliError(row.error, row);
          if (provider) throw provider;
          if (requiresLogin(row.error, acpRequest)) throw new RuntimeError("login_required", "login_required");
          throw new RuntimeError("cli_request_rejected", "unavailable");
        }
        ensure(row.result !== undefined, acp ? "acp_invalid_payload" : "cli_request_rejected", "unavailable");
        return row.result;
      }
      if (onFrame) await onFrame(row);
      else if (row.id != null) deny(row.id);
    }
  }
  return { next, write, respond, deny, request };
}
export type CliClient = ReturnType<typeof rpcClient>;

export function isCliContextTooLong(error: unknown, depth = 0): boolean {
  if (typeof error === "string") return isApiContextOverflowText(error) ||
    /\b(?:context[ _-]+(?:too[ _-]+long|length[ _-]+exceeded|window[ _-]+(?:is[ _-]+)?(?:full|exceeded))|contextWindowExceeded|(?:input|prompt)[ _-]+(?:is[ _-]+)?too[ _-]+long)\b/i.test(error.slice(0, 8192));
  if (depth >= 3 || !error || typeof error !== "object") return false;
  const row = error as Obj;
  if (Object.hasOwn(row, "contextWindowExceeded")) return true;
  const details = Array.isArray(error) ? error.slice(0, 16)
    : [row.code, row.reason, row.type, row.message, row.data, row.error, row.codexErrorInfo];
  return details.some(value => isCliContextTooLong(value, depth + 1));
}

/** Never pass through CLI diagnostics (they can contain account data or an authorization URL). */
export function requiresLogin(error: unknown, acp = false) {
  const detail = error && typeof error === "object" && "message" in error ? error.message : error;
  const code = error && typeof error === "object" && "code" in error ? error.code : null;
  return (acp && code === -32000) || code === 401 || code === "401" ||
    (typeof detail === "string" && /not[ _-]*(?:logged|signed)[ _-]*in|unauth(?:orized|enticated)|auth(?:entication)?[ _-]*required|(?:sign|log)[ _-]*in[ _-]*(?:required|first)|please[ _-]*(?:sign|log)[ _-]*in/i.test(detail));
}

/** One owned child per execution session, never a shared CLI hub. No shell, no ambient account environment. */
export async function runChild(ctx: ModelContext, io: AdapterIO, launch: Launch, args: string[],
  operate: (c: CliClient) => Promise<void>, access: McpAccess | null = null) {
  return withCliEgress(ctx, io, launch, access, isolated => childProcess(ctx, io, isolated, args, operate));
}

async function childProcess(ctx: ModelContext, io: AdapterIO, launch: Launch, args: readonly string[],
  operate: (c: CliClient) => Promise<void>) {
  io.assertLive();
  const { program, env } = launch;
  const child = spawn(program.file, [...program.args, ...args], {
    cwd: ctx.workspaceRoot, env, windowsHide: true, stdio: ["pipe", "pipe", "pipe"], shell: false,
    detached: process.platform !== "win32",
  });
  let didClose = false;
  const closed = new Promise<void>(resolve => child.once("close", () => { didClose = true; resolve(); }));
  const exited = () => child.exitCode !== null || child.signalCode !== null;
  const stop = (signal: NodeJS.Signals) => {
    if (!child.pid) return;
    try {
      // On POSIX the detached process group belongs to this launch even after its leader exits.
      if (process.platform !== "win32") process.kill(-child.pid, signal);
      else if (!exited()) child.kill(signal);
    } catch { /* Already gone. Never target an unrelated process. */ }
  };
  const destroyPipes = () => { child.stdin.destroy(); child.stdout.destroy(); child.stderr.destroy(); };
  let exitWatch: NodeJS.Timeout | undefined, force: NodeJS.Timeout | undefined;
  let exitDrain: Promise<void> | undefined, forced: Promise<void> | undefined;
  const terminate = () => forced ??= new Promise<void>(resolve => {
    stop("SIGTERM");
    force = setTimeout(() => { stop("SIGKILL"); destroyPipes(); resolve(); }, 300).unref();
  });
  child.once("exit", () => {
    if (forced || child.stdout.readableEnded) return;
    exitDrain = new Promise<void>(resolve => {
      const onEnd = () => { clearTimeout(exitWatch); resolve(); };
      child.stdout.once("end", onEnd);
      exitWatch = setTimeout(() => {
        child.stdout.removeListener("end", onEnd);
        void terminate().then(resolve);
      }, 300).unref();
    });
  });
  const stopLive = () => { if (child.pid && !didClose) void terminate(); };
  let diagnostic = "";
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
    diagnostic = (diagnostic + chunk).slice(-MAX_CLI_DIAGNOSTIC);
  }); // Classify only; raw diagnostics are never relayed.
  child.stdin.on("error", stopLive);
  ctx.abortSignal.addEventListener("abort", stopLive, { once: true });
  try {
    await once(child, "spawn");
    io.assertLive();
    const acp = ctx.modelRoute.transport === "antigravity" || ctx.modelRoute.transport === "opencode" || ctx.modelRoute.transport === "muse";
    await operate(rpcClient(child, io, ctx.abortSignal, ctx.modelRoute.sent.thinking, acp));
  } catch (err) {
    ctx.abortSignal.throwIfAborted();
    if (err instanceof RuntimeError) {
      if (err.reason === "cli_closed" || err.reason === "cli_timeout" || err.reason === "cli_request_rejected")
        throw classifyCliError(diagnostic) ?? err;
      throw err;
    }
    throw new RuntimeError("cli_failed", "unavailable");
  } finally {
    ctx.abortSignal.removeEventListener("abort", stopLive);
    child.stdin.end();
    stopLive();
    await drainTransport(closed.then(() => exitDrain ?? forced));
    clearTimeout(exitWatch);
    clearTimeout(force);
    if (!didClose) { stop("SIGKILL"); destroyPipes(); child.unref(); }
  }
}
