import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { RuntimeError, type ToolDefinition } from "../../runtime/src/index.ts";
import { safeBashEnv } from "./pi-tools.ts";
import { wrapReadOnlyShell, guardBashCommand, guardTerminalInput, guardWorkspacePath, type WorkspaceOptions } from "./pi-tools-guard.ts";

export const PI_TERMINAL_TOOL_NAME = "pi.terminal";
const actions = ["start", "list", "read", "write", "stop"];
const properties = {
  action: { type: "string", enum: actions },
  command: { type: "string", minLength: 1, maxLength: 8192 },
  cwd: { type: "string" }, name: { type: "string", maxLength: 48 },
  terminalId: { type: "string", minLength: 1 },
  waitMs: { type: "integer", minimum: 0, maximum: 10000 },
  cursor: { type: "integer", minimum: 0 },
  maxBytes: { type: "integer", minimum: 256, maximum: 32768 },
  input: { type: "string", maxLength: 16384 },
  appendNewline: { type: "boolean" }, eof: { type: "boolean" },
};
export const PI_TERMINAL_TOOL_DEFINITION: ToolDefinition = {
  name: PI_TERMINAL_TOOL_NAME,
  description: "当前运行内的管道终端（非 PTY）。start 必填 command，可选 cwd/name；list 查看终端；read/write/stop 必填 terminalId。read 按字节 cursor 增量读取，maxBytes 默认 16384；write 发送 input，可 appendNewline 或 eof。start/read/write 的 waitMs 默认分别为 1500/0/500。stop 终止进程树。",
  inputSchema: { type: "object", properties, required: ["action"], additionalProperties: false },
};

type Args = Record<string, unknown>;
export function isTerminalReadOnlyAction(args: Args): boolean {
  return args.action === "list" || args.action === "read";
}

function validate(args: Args) {
  for (const [key, value] of Object.entries(args)) {
    if (!Object.hasOwn(properties, key)) throw new RuntimeError("invalid_terminal_argument");
    const rule = properties[key as keyof typeof properties];
    if (rule.type === "integer" ? typeof value !== "number" || !Number.isSafeInteger(value) : typeof value !== rule.type)
      throw new RuntimeError("invalid_terminal_argument");
    if (typeof value === "number" && (value < ("minimum" in rule ? rule.minimum : 0) ||
      ("maximum" in rule && value > rule.maximum))) throw new RuntimeError("invalid_terminal_range");
    if (typeof value === "string" && (value.includes("\0") || ("maxLength" in rule && value.length > rule.maxLength) ||
      ("minLength" in rule && value.length < rule.minLength))) throw new RuntimeError("invalid_terminal_text");
  }
  if (typeof args.action !== "string" || !actions.includes(args.action)) throw new RuntimeError("invalid_terminal_action");
  if (args.action === "start" && typeof args.command !== "string") throw new RuntimeError("invalid_command");
  if (!["start", "list"].includes(args.action) && typeof args.terminalId !== "string") throw new RuntimeError("invalid_terminal_id");
}

const capacity = 256 * 1024;
class OutputRing {
  private readonly bytes = Buffer.alloc(capacity);
  nextOffset = 0;
  lastReadCursor = 0;
  get baseOffset() { return Math.max(0, this.nextOffset - capacity); }
  append(data: Buffer) {
    this.nextOffset += data.length;
    const retained = data.subarray(-capacity);
    const start = (this.nextOffset - retained.length) % capacity;
    const copied = retained.copy(this.bytes, start);
    if (copied < retained.length) retained.copy(this.bytes, 0, copied);
  }
  private byte(offset: number) { return this.bytes[offset % capacity]!; }
  private continuation(offset: number) { return (this.byte(offset) & 0xc0) === 0x80; }
  // Don't publish an incomplete final code point until the next chunk arrives.
  readyEnd(exited: boolean) {
    if (exited || !this.nextOffset) return this.nextOffset;
    let pos = this.nextOffset - 1;
    while (pos > this.baseOffset && this.nextOffset - pos < 4 && this.continuation(pos)) pos--;
    const lead = this.byte(pos);
    const size = lead < 0xc2 || lead > 0xf4 ? 1 : lead < 0xe0 ? 2 : lead < 0xf0 ? 3 : 4;
    return pos + size > this.nextOffset ? pos : this.nextOffset;
  }
  read(requested: number, limit: number, exited: boolean) {
    const end = this.readyEnd(exited);
    let start = Math.min(end, Math.max(this.baseOffset, requested));
    while (start < end && this.continuation(start)) start++;
    let cursor = Math.min(end, start + limit);
    while (cursor > start && cursor < end && this.continuation(cursor)) cursor--;
    const output = Buffer.alloc(cursor - start), index = start % capacity;
    const copied = this.bytes.copy(output, 0, index, index + output.length);
    if (copied < output.length) this.bytes.copy(output, copied, 0, output.length - copied);
    this.lastReadCursor = Math.max(this.lastReadCursor, cursor);
    return { output: output.toString("utf8"), cursor, truncated: requested < start || cursor < end, droppedBytes: this.baseOffset };
  }
}

type Terminal = {
  terminalId: string; name?: string; commandSummary: string; startedAt: number; endedAt: number | null;
  exitCode: number | null; signal: NodeJS.Signals | null;
  child: ChildProcessWithoutNullStreams; ring: OutputRing; listeners: Set<() => void>;
  closed: Promise<void>; stopping?: Promise<void>; partial: string;
  cwd: string; temp: string; options: WorkspaceOptions | undefined;
};
type Run = Map<string, Terminal>;
const windows = process.platform === "win32";
let activeTotal = 0;
function activeCount(run: Run) { return [...run.values()].filter(t => t.endedAt === null).length; }
function summary(command: string) {
  const executable = /^\s*([a-z0-9_.-]+)(?:\s|$)/i.exec(command)?.[1];
  return executable && /^(?:node|npm|npx|python3?|sh|bash|zsh|cmd|powershell|git|ls|echo|printf|cat|sleep|cargo|go)$/i.test(executable)
    ? `${executable} …` : "…";
}
function notify(t: Terminal) { for (const wake of t.listeners) wake(); }
function waitForOutput(t: Terminal, cursor: number, ms: number, signal: AbortSignal) {
  if (!ms || signal.aborted || t.endedAt !== null || t.ring.readyEnd(false) > cursor) return;
  return new Promise<void>(resolve => {
    const timer = setTimeout(done, ms).unref();
    function wake() { if (t.endedAt !== null || t.ring.readyEnd(false) > cursor) done(); }
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      t.listeners.delete(wake);
      resolve();
    }
    t.listeners.add(wake);
    signal.addEventListener("abort", done, { once: true });
  });
}

function signalGroup(pid: number, sig: NodeJS.Signals | 0) {
  try { process.kill(-pid, sig); return true; } catch { return false; }
}
async function terminate(t: Terminal) {
  const child = t.child, pid = child.pid;
  if (pid && windows) {
    const ok = await new Promise<boolean>(resolve => {
      const killer = spawn("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
      killer.once("error", () => resolve(false));
      killer.once("close", code => resolve(code === 0));
    });
    if (!ok) child.kill("SIGKILL");
  } else if (pid && signalGroup(pid, "SIGTERM")) {
    // The leader can exit before a TERM-resistant descendant closes its pipes.
    const deadline = Date.now() + 800;
    while (signalGroup(pid, 0)) {
      const left = deadline - Date.now();
      if (left <= 0) { signalGroup(pid, "SIGKILL"); break; }
      const tick = delay(Math.min(25, left), undefined, { ref: false });
      if (t.endedAt === null) await Promise.race([t.closed, tick]);
      else await tick;
    }
  } else if (pid) child.kill("SIGKILL");
  await t.closed;
}
function stop(t: Terminal): Promise<void> {
  if (t.stopping) return t.stopping;
  if (t.endedAt !== null) return t.closed;
  return t.stopping = terminate(t);
}

function start(run: Run, command: string, name: string | undefined, cwd: string, temp: string,
  signal: AbortSignal, options?: WorkspaceOptions): Terminal {
  if (activeCount(run) >= 4 || activeTotal >= 16) throw new RuntimeError("terminal_limit", "conflict");
  if (run.size >= 8) {
    const oldest = [...run.values()].find(t => t.endedAt !== null);
    if (!oldest) throw new RuntimeError("terminal_limit", "conflict");
    run.delete(oldest.terminalId);
  }
  const shell = windows ? process.env.COMSPEC ?? "cmd.exe" : "/bin/sh";
  const argv = windows ? ["/d", "/s", "/c", command] : ["-c", command];
  const launched = wrapReadOnlyShell(shell, argv, options?.readOnlyRoots ?? [], temp);
  const child = spawn(launched.file, [...launched.args], {
    cwd, env: safeBashEnv(cwd, temp, options?.fullAccess === true), detached: !windows,
    stdio: ["pipe", "pipe", "pipe"], windowsHide: true,
  });
  const closed = Promise.withResolvers<void>();
  const t: Terminal = {
    terminalId: randomUUID(), ...(name !== undefined ? { name } : {}), commandSummary: summary(command),
    startedAt: Date.now(), endedAt: null, exitCode: null, signal: null, child, cwd, temp, options,
    ring: new OutputRing(), listeners: new Set(), closed: closed.promise, partial: "",
  };
  run.set(t.terminalId, t);
  activeTotal++;
  const onAbort = () => { void stop(t); };
  signal.addEventListener("abort", onAbort, { once: true });
  for (const pipe of [child.stdout, child.stderr]) {
    pipe.on("data", (chunk: Buffer) => { t.ring.append(chunk); notify(t); });
    pipe.on("error", onAbort);
  }
  child.stdin.on("error", () => child.stdin.destroy());
  child.on("error", () => { if (child.pid) onAbort(); });
  child.once("exit", () => {
    if (!windows && child.pid && !t.stopping && signalGroup(child.pid, 0)) void stop(t);
  });
  child.once("close", (code, sig) => {
    t.exitCode = code; t.signal = sig; t.endedAt = Date.now();
    activeTotal--;
    signal.removeEventListener("abort", onAbort);
    closed.resolve();
    notify(t);
  });
  return t;
}

function writeInput(t: Terminal, args: Args) {
  const stdin = t.child.stdin;
  if (t.endedAt !== null || t.stopping || !stdin.writable || stdin.writableEnded || stdin.destroyed)
    throw new RuntimeError("terminal_stdin_closed", "conflict");
  const input = (typeof args.input === "string" ? args.input : "") + (args.appendNewline ? "\n" : "");
  if (input) {
    const joined = t.partial + input;
    const partial = joined.slice(joined.lastIndexOf("\n") + 1);
    if (partial.length > 16384) throw new RuntimeError("terminal_input_too_long");
    guardTerminalInput(joined, t.cwd, t.temp, t.options);
    if (stdin.writableNeedDrain) throw new RuntimeError("terminal_stdin_busy", "conflict");
    stdin.write(input);
    t.partial = partial;
  }
  if (args.eof) stdin.end();
}

export function createPiTerminalPool() {
  const runs = new Map<string, Run>();
  let closing: Promise<void> | undefined;
  const finishing = new Map<string, Promise<void>>();
  async function finishRun(runId: string): Promise<void> {
    const pending = finishing.get(runId);
    if (pending) return pending;
    const run = runs.get(runId);
    if (!run) return;
    const cleanup = Promise.all([...run.values()].map(stop)).then(() => {
      runs.delete(runId); finishing.delete(runId);
    });
    finishing.set(runId, cleanup);
    return cleanup;
  }
  function close(): Promise<void> {
    return closing ??= Promise.all([...runs.keys()].map(finishRun)).then(() => undefined);
  }
  async function execute(runId: string, boundRoot: string, args: Args, signal: AbortSignal,
    isolatedTmp: string, options?: WorkspaceOptions): Promise<Args> {
    if (closing || finishing.has(runId)) throw new RuntimeError("terminal_pool_closed", "conflict");
    signal.throwIfAborted();
    validate(args);
    const run = runs.get(runId) ?? new Map<string, Terminal>();
    const action = args.action;
    if (action === "list") {
      const terminals = [...run.values()].map(t => ({
        terminalId: t.terminalId, name: t.name ?? null, commandSummary: t.commandSummary,
        state: t.endedAt === null ? "running" : "exited", exitCode: t.exitCode, startedAt: t.startedAt, endedAt: t.endedAt,
        unreadBytes: t.ring.nextOffset - Math.max(t.ring.baseOffset, t.ring.lastReadCursor), totalBytes: t.ring.nextOffset,
      }));
      return { ok: true, terminals };
    }
    let t: Terminal;
    if (action === "start" && typeof args.command === "string") {
      const cwd = guardWorkspacePath(boundRoot, typeof args.cwd === "string" ? args.cwd : ".", true, false, options);
      guardBashCommand(args.command, cwd, isolatedTmp, options);
      t = start(run, args.command, typeof args.name === "string" ? args.name : undefined, cwd, isolatedTmp, signal, options);
      runs.set(runId, run);
    } else {
      const existing = typeof args.terminalId === "string" && run.get(args.terminalId);
      if (!existing) throw new RuntimeError("terminal_not_found", "not_found");
      t = existing;
      if (action === "write") writeInput(t, args);
      if (action === "stop") await stop(t);
    }
    const cursor = action === "read" && typeof args.cursor === "number" ? args.cursor : t.ring.lastReadCursor;
    const wait = typeof args.waitMs === "number" ? args.waitMs : action === "start" ? 1500 : action === "write" ? 500 : 0;
    if (action !== "stop") await waitForOutput(t, cursor, wait, signal);
    signal.throwIfAborted();
    const limit = action === "read" && typeof args.maxBytes === "number" ? args.maxBytes : 16384;
    const exited = t.endedAt !== null;
    return {
      ok: true, terminalId: t.terminalId, ...(t.name !== undefined ? { name: t.name } : {}),
      state: exited ? "exited" : "running", exitCode: t.exitCode, signal: t.signal,
      ...t.ring.read(cursor, limit, exited), activeCount: activeCount(run),
    };
  }
  return { execute, finishRun, close };
}
export type PiTerminalPool = ReturnType<typeof createPiTerminalPool>;
