import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { isAbsolute } from "node:path";
import { PRODUCT_MANIFEST as product, validPort } from "../../contracts/src/index.ts";
import { guard, ToolError } from "./core.ts";

export type SandboxLaunch = Readonly<{
  name: string; work: string; tmp: string; writable: boolean; command: "node" | "node-check"; proxy: string | null;
}>;
export type IsolatedProgram = Readonly<{ file: string; args: readonly string[] }>;
/** Trusted host implementations supply the OS boundary, not merely a PATH or environment override. */
export interface SandboxRunner {
  offline(input: SandboxLaunch): IsolatedProgram;
  proxyOnly?(input: SandboxLaunch & { proxy: string }): IsolatedProgram;
}
const quote = (s: string) => {
  guard(isAbsolute(s) && !/[\u0000-\u001f"\\*?]/.test(s), "unsafe_mount");
  return '"' + s + '"';
};

/** Default-deny Seatbelt profile PLUS Node permissions. Fixed runtime, input on stdin, no shell or fork. */
function darwin(launch: SandboxLaunch): IsolatedProgram {
  guard(process.platform === "darwin" && existsSync("/usr/bin/sandbox-exec"), "sandbox_unavailable", "unavailable");
  const { work, tmp, writable, proxy } = launch;
  const bin = process.execPath;
  const libs = (process.report.getReport() as { sharedObjects?: string[] }).sharedObjects ?? [];
  const profile = [
    "(version 1)", "(deny default)", "(allow sysctl-read)",
    "(allow process-exec (literal " + quote(bin) + "))",
    '(allow file-read-metadata (subpath "/opt/homebrew") (subpath "/usr/local") (subpath "/usr")' +
      ' (subpath "/System") (subpath "/private/var/db"))', '(allow file-read* (literal "/"))',
    '(allow file-read* file-map-executable (subpath "/System/Library") (subpath "/usr/lib") (subpath "/private/var/db/dyld")',
    ' (literal "/dev/null") (literal "/dev/urandom") (literal "/dev/random") (literal "/dev/zero")',
    " (literal " + quote(bin) + ")",
    ...libs.filter(x => x.endsWith(".dylib") && !x.startsWith("/System/") && !x.startsWith("/usr/lib/"))
      .map(lib => " (literal " + quote(lib) + ")"),
    " (subpath " + quote(work) + ") (subpath " + quote(tmp) + "))",
    "(allow file-write* (subpath " + quote(tmp) + ")" + (writable ? " (subpath " + quote(work) + ")" : "") + ")",
    "(deny file-write-create (vnode-type SYMLINK))",
  ];
  if (proxy) {
    const p = new URL(proxy);
    const port = Number(p.port || 80);
    guard(p.hostname === product.host && validPort(port) && p.protocol === "http:" && !p.username && !p.password &&
      p.pathname === "/" && !p.search && !p.hash, "unsupported_fixed_egress");
    profile.push('(allow network-outbound (remote tcp "localhost:' + port + '"))');
  }
  return { file: "/usr/bin/sandbox-exec", args: ["-p", profile.join("\n"), bin, "--openssl-config=/dev/null", "--permission", "--no-addons",
    "--disable-proto=throw", "--max-old-space-size=128", "--allow-fs-read=" + work, "--allow-fs-read=" + tmp,
    "--allow-fs-write=" + tmp, ...(writable ? ["--allow-fs-write=" + work] : []),
    ...(proxy ? ["--use-env-proxy"] : []), ...(launch.command === "node-check" ? ["--check"] : []),
    "--input-type=commonjs", "-"] };
}

export function nativeSandbox(): SandboxRunner | undefined {
  return process.platform === "darwin" && existsSync("/usr/bin/sandbox-exec") ? {
    offline(launch) { guard(!launch.proxy, "unexpected_network"); return darwin(launch); },
    proxyOnly: darwin,
  } : undefined;
}

const maxBytes = 1_048_576;
/** Kill only the group born here. The leader exiting does NOT imply its children exited. */
export async function supervise(program: IsolatedProgram, launch: SandboxLaunch, code: string, timeoutMs: number,
  signal: AbortSignal): Promise<Readonly<{ stdout: string; stderr: string; exitCode: number }>> {
  signal.throwIfAborted();
  guard(isAbsolute(program.file) && process.platform !== "win32", "process_group_unavailable", "unavailable");
  const env: Record<string, string> = {
    TMPDIR: launch.tmp, TEMP: launch.tmp, TMP: launch.tmp, LANG: "C",
    [product.envPrefix + "SANDBOX_NAME"]: launch.name,
  };
  if (launch.proxy) env.HTTP_PROXY = env.HTTPS_PROXY = launch.proxy;
  return new Promise((resolve, reject) => {
    const child = spawn(program.file, program.args, {
      cwd: launch.work, env, detached: true, windowsHide: true, shell: false, stdio: "pipe",
    });
    const group = child.pid;
    let settled = false, closed = false, status: number | null = null, stopping: ToolError | undefined;
    let escalation: NodeJS.Timeout | undefined;
    const stdout: Buffer[] = [], stderr: Buffer[] = [];
    let size = 0;
    function kill(sig: NodeJS.Signals | 0) {
      if (!group || group <= 1) return false;
      try { process.kill(-group, sig); return true; }
      catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if (code === "ESRCH") return false;
        // Darwin can report EPERM between SIGKILL and the last orphan being reaped.
        // Signal zero is only a probe: unknown is still present, never a successful stop.
        if (sig !== 0) stopping = new ToolError("unavailable", "sandbox_stop_failed");
        return true;
      }
    }
    const timer = setTimeout(() => stop("sandbox_timeout"), timeoutMs);
    const abort = () => stop("sandbox_aborted");
    function finish() {
      if (!closed || settled || escalation) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      if (stopping || status === null) reject(stopping ?? new ToolError("unavailable", "sandbox_interrupted"));
      else {
        const decode = (chunks: Buffer[]) => new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
        try { resolve({ stdout: decode(stdout), stderr: decode(stderr), exitCode: status }); }
        catch { reject(new ToolError("unavailable", "sandbox_output_encoding")); }
      }
    }
    function verifyExit(deadline: number) {
      escalation = undefined;
      if (!kill(0) && closed) return finish();
      if (performance.now() >= deadline) {
        // A missing exit notification or an inherited open pipe must not stall the entire company.
        // This is NOT an acknowledgement: keep the private tmp and the unconfirmed ticket.
        stopping = new ToolError("unavailable", "sandbox_stop_unconfirmed");
        child.stdin.destroy();
        child.stdout.destroy();
        child.stderr.destroy();
        child.unref();
        closed = true;
        return finish();
      }
      escalation = setTimeout(() => verifyExit(deadline), 15);
    }
    function stop(reason: string) {
      if (settled || stopping) return;
      stopping = new ToolError("unavailable", reason);
      if (kill("SIGTERM")) {
        escalation = setTimeout(() => {
          kill("SIGKILL");
          verifyExit(performance.now() + 1000);
        }, 500);
      } else if (!closed) verifyExit(performance.now() + 1000);
      finish();
    }
    function collect(into: Buffer[], value: Buffer) {
      if (stopping) return;
      size += value.length;
      if (size > maxBytes) stop("sandbox_output_limit");
      else into.push(value);
    }
    child.stdout.on("data", (v: Buffer) => collect(stdout, v));
    child.stderr.on("data", (v: Buffer) => collect(stderr, v));
    child.stdout.on("error", () => stop("sandbox_pipe"));
    child.stderr.on("error", () => stop("sandbox_pipe"));
    child.stdin.on("error", () => stop("sandbox_input"));
    child.on("error", () => stop("sandbox_start_failed"));
    child.once("exit", () => {
      // Do not leave descendants running even when the leader returned 0 or closed its pipes.
      if (!stopping && kill(0)) stop("sandbox_left_children");
    });
    child.once("close", (exitCode) => {
      status = exitCode;
      closed = true;
      if (escalation && !kill(0)) { clearTimeout(escalation); escalation = undefined; }
      finish();
    });
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    else child.stdin.end(code);
  });
}
