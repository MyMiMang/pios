import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { existsSync, lstatSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, win32 } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { PRODUCT_MANIFEST as product } from "../../contracts/src/index.ts";
import { runLogin, type ProcessSpec } from "./cli-process.ts";
import { ensure, RuntimeError } from "./guard.ts";

/**
 * A fresh terminal receives an opaque, one-use launcher, never a command supplied by IPC.
 * The helper owns the child, not the terminal's foreground group. No authentication text is captured.
 * Tests can replace the display step with a call to the very same isolated executable.
 */
export type TerminalAuth = (request: {
  kind: "antigravity" | "opencode" | "muse"; signal: AbortSignal; run(): Promise<boolean>;
}) => Promise<boolean>;

const helper = fileURLToPath(import.meta.url);
const digest = (s: string) => createHash("sha256").update(s).digest("hex");
const quote = (s: string) => "'" + s.replaceAll("'", "'\\''") + "'";
const write = (path: string, data: string, mode = 0o600) => writeFileSync(path, data, { flag: "wx", mode });
/** A detached process with ignored stdio has no usable login prompt. Start a new console
 * without inheriting a profile. The fixed command never interpolates paths or CLI arguments. */
export function windowsAuthLauncher(root: string, home: string, folder: string, node: string, args: readonly string[]) {
  ensure(/^[a-z]:\\[^.]+$/i.test(root) && [home, folder, node].every(path => win32.isAbsolute(path)));
  ensure([root, home, folder, node, ...args].every(value => !/["\r\n\0]/.test(value) && !value.endsWith("\\")));
  const system = win32.join(root, "System32");
  const key = product.envPrefix + "AUTH_";
  const command = "$ErrorActionPreference='Stop'; Start-Process -WindowStyle Normal -FilePath $env:" + key +
    "NODE -ArgumentList $env:" + key + "ARGS -WorkingDirectory $env:TEMP";
  const env = { SystemRoot: root, WINDIR: root, HOME: home, USERPROFILE: home, PATH: system,
    TMP: folder, TEMP: folder, TMPDIR: folder,
    [key + "NODE"]: node, [key + "ARGS"]: args.map(arg => '"' + arg + '"').join(" ") };
  return { file: win32.join(system, "WindowsPowerShell", "v1.0", "powershell.exe"),
    flags: ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", command], env };
}

function launchTerminal(folder: string, pin: string, spec: ProcessSpec, headless: boolean) {
  const env = { HOME: spec.env.HOME, PATH: "/usr/bin:/bin", TMPDIR: folder,
    ...(spec.env.SystemRoot ? { SystemRoot: spec.env.SystemRoot } : {}) };
  const args = [helper, "--terminal-auth", folder, pin];
  // Headless logins have no terminal and can use a private group for descendant cleanup.
  if (headless) return spawn(process.execPath, args, { cwd: folder, env, stdio: "ignore", windowsHide: true });
  if (process.platform === "win32") {
    const start = windowsAuthLauncher(spec.env.SystemRoot!, spec.env.HOME!, folder, process.execPath, args);
    return spawn(start.file, start.flags, { cwd: folder, env: start.env, stdio: "ignore", windowsHide: true, shell: false });
  }
  const launcher = join(folder, "login.command");
  const script = "#!/bin/sh\nexec /usr/bin/env -i " +
    [process.execPath, ...args].map(quote).join(" ") + "\n";
  write(launcher, script, 0o700);
  if (process.platform === "darwin") return spawn("/usr/bin/open", ["-a", "Terminal", launcher],
    { cwd: folder, env, stdio: "ignore", shell: false });
  const terminal = ["/usr/bin/x-terminal-emulator", "/usr/bin/xterm"].find(p => existsSync(p));
  ensure(terminal && process.env.DISPLAY, "terminal_unavailable", "unavailable");
  return spawn(terminal, ["-e", launcher], {
    cwd: folder, env: { ...env, DISPLAY: process.env.DISPLAY }, stdio: "ignore", shell: false,
  });
}

export async function terminalLogin(spec: ProcessSpec, tmp: string, signal: AbortSignal, headless = false) {
  ensure(headless === (process.env[product.envPrefix + "OFFLINE"] === "1"), "terminal_disabled", "denied");
  signal.throwIfAborted();
  const pending = join(tmp, "pending"), result = join(tmp, "result");
  const value = JSON.stringify({ spec, parent: process.pid, expires: Date.now() + 60_000 });
  write(pending, value);
  const terminal = launchTerminal(tmp, digest(value), spec, headless);
  terminal.unref();
  let failed = false;
  terminal.once("exit", code => { failed = code !== 0; });
  await once(terminal, "spawn");
  const start = performance.now();
  try {
    for (;;) {
      signal.throwIfAborted();
      if (existsSync(result)) {
        const st = lstatSync(result);
        ensure(st.isFile() && st.nlink === 1 && st.size === 1, "invalid_login_result", "login_failed");
        return readFileSync(result, "utf8") === "0";
      }
      ensure(!failed && (!existsSync(pending) || performance.now() - start < 60_000), "terminal_failed", "login_failed");
      await delay(65, undefined, { signal });
    }
  } finally {
    // Claim via rename and cancellation via unlink compete on one directory entry. Never kill a PID read from disk.
    try { unlinkSync(pending); } catch {
      if (!existsSync(result)) {
        write(join(tmp, "stop"), "");
        const end = performance.now() + 3_000;
        while (!existsSync(result) && performance.now() < end) await delay(30);
      }
    }
  }
}

async function terminalMain() {
  const [, , flag, folder, pin] = process.argv;
  ensure(flag === "--terminal-auth" && folder && isAbsolute(folder) && /^\.auth-[0-9a-f]{32}$/.test(basename(folder)));
  ensure(pin && /^[0-9a-f]{64}$/.test(pin));
  const claimed = join(folder, "claimed");
  renameSync(join(folder, "pending"), claimed);
  const stop = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  let exit = "1";
  try {
    const info = lstatSync(claimed);
    ensure(info.isFile() && info.nlink === 1 && info.size < 131_072 && (!process.getuid || process.getuid() === info.uid));
    const payload = readFileSync(claimed, "utf8");
    ensure(digest(payload) === pin);
    unlinkSync(claimed);
    const { spec, parent, expires } = JSON.parse(payload) as { spec: ProcessSpec; parent: number; expires: number };
    ensure(Number.isSafeInteger(parent) && parent > 1 && expires > Date.now());
    ensure(dirname(spec.cwd) === folder && spec.env.TMPDIR === folder && isAbsolute(spec.file));
    const check = () => {
      if (!existsSync(folder) || existsSync(join(folder, "stop"))) stop.abort();
      try { process.kill(parent, 0); } catch { stop.abort(); }
    };
    check();
    timer = setInterval(check, 60);
    for (const name of ["SIGHUP", "SIGINT", "SIGTERM"] as const) process.on(name, () => stop.abort());
    if (await runLogin(spec, stop.signal, true)) exit = "0";
  } finally {
    clearInterval(timer);
    write(join(folder, "exit"), exit);
    renameSync(join(folder, "exit"), join(folder, "result"));
  }
  if (exit !== "0") throw new RuntimeError("login_failed", "login_failed");
}

if (import.meta.main) void terminalMain().catch(() => { process.exitCode = 1; });
