import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { PRODUCT_MANIFEST as product, validPort, type ErrorCode } from "../../contracts/src/index.ts";
import { desktopBinary } from "./containers.ts";
import { windowsSystemRoot } from "./hindsight-store.ts";
import release from "./desktop-releases.json" with { type: "json" };

export class DesktopError extends Error {
  readonly code: ErrorCode;
  constructor(code: ErrorCode, message = String(code)) { super(message); this.code = code; }
}
export function requireDesktop(ok: unknown, code: ErrorCode = "identity_mismatch"): asserts ok {
  if (!ok) throw new DesktopError(code);
}
export function desktopIdentity(instance: string) {
  const hash = createHash("sha256").update(product.desktopPrefix + instance).digest("hex");
  const name = product.desktopPrefix + hash.slice(0, 32);
  return { name, volume: name + "-home", label: "com.pios.instance", hash };
}
export function desktopImage(arch: string = process.arch) {
  const platform = arch === "x64" ? "amd64" : arch;
  requireDesktop(platform === "amd64" || platform === "arm64", "unsupported_platform");
  const digest = release.digests[platform];
  return { platform, digest, ref: release.repository + "@" + digest };
}
export function randomKey() { return randomBytes(32).toString("hex"); }
export async function freeDesktopPort(exclude?: number): Promise<number> {
  for (let i = 0; i < 10; i++) {
    const server = createServer(socket => socket.destroy());
    await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, product.host, resolve));
    const addr = server.address();
    await new Promise<void>(resolve => server.close(() => resolve()));
    if (addr && typeof addr !== "string" && addr.port > 1023 && addr.port !== exclude && validPort(addr.port)) return addr.port;
  }
  throw new DesktopError("forbidden_port");
}
export type CallOptions = {
  signal?: AbortSignal; timeout?: number; stdin?: string | Buffer; maxOutputBytes?: number; line?: (line: string) => void;
};
export type DesktopCli = (args: string[], options?: CallOptions) => Promise<string>;

// Only local engine sockets. No user context, registry logins, plugins or inherited proxy settings.
function localSocket() {
  if (process.platform === "win32") return "npipe:////./pipe/docker_engine";
  const paths = ["/var/run/docker.sock", join(homedir(), ".docker/run/docker.sock"),
    join(homedir(), ".orbstack/run/docker.sock"), "/run/user/" + process.getuid?.() + "/podman/podman.sock"];
  return "unix://" + (paths.find(p => { try { return statSync(p).isSocket(); } catch { return false; } }) ?? paths[0]);
}
function failure(text: string): ErrorCode {
  if (/permission denied|unauthorized|access denied|x509:|certificate|forbidden/i.test(text)) return "denied";
  if (/digest mismatch|invalid checksum/i.test(text)) return "integrity_mismatch";
  if (/context deadline|timeout|timed out/i.test(text)) return "request_timeout";
  if (/unexpected eof|connection reset|broken pipe|connection refused|temporary failure|tls handshake|network is unreachable/i.test(text)) return "transport_failed";
  if (/no such (image|object|volume|container)|volume not found|image not known/i.test(text)) return "not_found";
  return "unavailable";
}
export function createDesktopCli(directory: string, binary = desktopBinary(), fixtureSocket?: string): DesktopCli {
  const socket = fixtureSocket ?? localSocket();
  const env: NodeJS.ProcessEnv = { HOME: directory, USERPROFILE: directory, DOCKER_CONFIG: directory,
    DOCKER_HOST: socket, LANG: "C", TMPDIR: directory, TEMP: directory, TMP: directory };
  if (process.platform === "win32") {
    const root = windowsSystemRoot();
    env.SystemRoot = root;
    env.WINDIR = root;
  }
  return (args, opts = {}) => new Promise((resolve, reject) => {
    requireDesktop(binary, "unavailable");
    requireDesktop(!opts.signal?.aborted, "cancelled");
    const child = spawn(binary, args, { env, cwd: directory, shell: false, windowsHide: true, stdio: "pipe" });
    let out = "", err = "", stopped: ErrorCode | undefined;
    function stop(code: ErrorCode) { stopped ??= code; child.kill("SIGKILL"); }
    const abort = () => stop("cancelled");
    const timer = setTimeout(() => stop("request_timeout"), opts.timeout ?? 15_000);
    opts.signal?.addEventListener("abort", abort, { once: true });
    const maxOut = opts.maxOutputBytes ?? 1024 * 1024;
    child.stdout.setEncoding("utf8").on("data", (part: string) => {
      out += part;
      if (opts.line) {
        const rows = out.split(/[\r\n]/); out = rows.pop() ?? "";
        for (const row of rows) if (row) opts.line(row);
      }
      if (out.length > maxOut) stop("unavailable");
    });
    child.stderr.setEncoding("utf8").on("data", (part: string) => { err = (err + part).slice(-8192); });
    child.stdin.on("error", () => {});
    child.stdin.end(opts.stdin);
    child.on("error", () => { stopped ??= "unavailable"; });
    child.on("close", code => {
      clearTimeout(timer); opts.signal?.removeEventListener("abort", abort);
      if (stopped || code !== 0) reject(new DesktopError(stopped ?? failure(err)));
      else { if (out && opts.line) opts.line(out); resolve(out.trim()); }
    });
  });
}
