import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { join, dirname, delimiter } from "node:path";
import { PRODUCT_MANIFEST as product, type HindsightConfig } from "../../contracts/src/index.ts";
import { executable } from "./managed-install.ts";
import { stopGroup } from "./process-group.ts";
import { valid, windowsSystemRoot, type HindsightStore } from "./hindsight-store.ts";
import { indices } from "./hindsight-http.ts";

export type Env = Record<string, string>;
export function windowsUvPath(sysRoot: string) {
  return [sysRoot + "\\System32", sysRoot, sysRoot + "\\System32\\Wbem", sysRoot + "\\System32\\WindowsPowerShell\\v1.0"].join(";");
}
export function privateEnv(store: HindsightStore, config: HindsightConfig, proxy: string | null,
  china = config.mirror === "china", indexUrl?: string): Env {
  const dir = store.directory, home = dir("home"), tmp = dir("tmp"), win = process.platform === "win32";
  const sysRoot = windowsSystemRoot();
  const mirror = indexUrl ?? indices[1];
  const env: Env = {
    HOME: home, USERPROFILE: home, TMP: tmp, TEMP: tmp, TMPDIR: tmp, LANG: "en_US.UTF-8",
    PATH: win ? windowsUvPath(sysRoot) : "/usr/bin:/bin:/usr/sbin:/sbin", PYTHONNOUSERSITE: "1", PYTHONUTF8: "1",
    XDG_CONFIG_HOME: dir("xdg","config"), XDG_CACHE_HOME: dir("xdg","cache"), XDG_DATA_HOME: dir("xdg","data"),
    XDG_STATE_HOME: dir("xdg","state"), XDG_RUNTIME_DIR: dir("xdg","runtime"),
    UV_CACHE_DIR: dir("uv-cache"), UV_PYTHON_INSTALL_DIR: dir("python"), UV_TOOL_DIR: dir("uv-tools"),
    UV_PYTHON_PREFERENCE: "only-managed", UV_NO_CONFIG: "1", UV_PYTHON: "3.12", UV_LINK_MODE: "copy",
    UV_DEFAULT_INDEX: china ? mirror : indices[0], UV_EXCLUDE_NEWER: "2026-12-02T00:00:00Z",
    HF_HOME: dir("models","hf"), HF_ENDPOINT: china ? "https://hf-mirror.com" : "https://huggingface.co",
    HF_HUB_DISABLE_TELEMETRY: "1", HF_HUB_DISABLE_XET: "1", DO_NOT_TRACK: "1",
    PIOS_EMBEDDING: config.embeddingModel, PIOS_RERANKER: config.reranker,
    PIOS_ONNX: dir("models","onnx", ...config.embeddingModel.split("/")), PIOS_RANK: dir("models","flashrank"),
  };
  if (china) {
    env.UV_INDEX = mirror;
    env.UV_PYTHON_INSTALL_MIRROR = "https://registry.npmmirror.com/-/binary/python-build-standalone";
  }
  if (win) Object.assign(env, windowsUvEnv(home, dir));
  if (process.platform === "darwin") Object.assign(env, {
    HINDSIGHT_API_EMBEDDINGS_LOCAL_FORCE_CPU: "1", HINDSIGHT_API_RERANKER_LOCAL_FORCE_CPU: "1",
  });
  if (proxy) Object.assign(env, { HTTP_PROXY: proxy, HTTPS_PROXY: proxy, http_proxy: proxy, https_proxy: proxy,
    NO_PROXY: "127.0.0.1,localhost", no_proxy: "127.0.0.1,localhost" });
  return env;
}

export function windowsUvEnv(home: string, dir: HindsightStore["directory"], base = process.env): Env {
  const root = windowsSystemRoot(base.SystemRoot ?? "");
  const env: Env = { SystemRoot: root, WINDIR: root, SystemDrive: root.slice(0, 2), OS: "Windows_NT",
    COMSPEC: root + "\\System32\\cmd.exe", PATHEXT: ".COM;.EXE;.BAT;.CMD",
    APPDATA: dir("home", "roaming"), LOCALAPPDATA: dir("home", "local") };
  if (/^[a-z]:\\/i.test(home)) Object.assign(env, { HOMEDRIVE: home.slice(0, 2), HOMEPATH: home.slice(2) });
  for (const key of ["ProgramData", "ALLUSERSPROFILE", "ProgramFiles", "ProgramFiles(x86)", "CommonProgramFiles",
    "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE"]) {
    const value = base[key];
    if (value) env[key] = value;
  }
  return env;
}

export type HindsightUvStage = "sync" | "models" | "daemon";
export class HindsightCommandError extends Error {
  readonly userDetail: string;
  constructor(code: string, userDetail: string) { super(code); this.userDetail = userDetail; }
}

export function describeUvFailure(stage: HindsightUvStage, code: number | null, stderr: string,
  options?: { timeout?: boolean; unsupportedProxy?: boolean }): string {
  if (options?.unsupportedProxy) return "当前系统的本地语义引擎暂不支持绑定固定代理，请改为「不设代理」并使用「国内镜像」或「自动选择」";
  if (options?.timeout) return stage === "models" ? "下载本地语义模型超时，请检查网络或切换镜像源后重试" :
    stage === "sync" ? "安装隔离 Python 环境超时，请检查网络或切换镜像源后重试" : "语义引擎响应超时，请稍后重试";
  const prefix = { sync: "安装隔离 Python 环境失败", models: "下载本地向量模型失败", daemon: "本地语义服务执行失败" }[stage];
  if (/\b429\b|too many requests/i.test(stderr)) return prefix + "：下载源请求过于频繁（429），请稍后重试或切换镜像源";
  if (/\b403\b|forbidden|非常用软件/i.test(stderr)) return prefix + "：镜像源拒绝访问（403），请切换镜像源后重试";
  if (/exclude-newer|no solution found|unsatisfiable/i.test(stderr)) return prefix + "：当前镜像源索引元数据不完整，请切换镜像源后重试";
  if (/connecttimeout|connectionerror|remoteprotocolerror|readerror|localentrynotfounderror|maxretryerror|remotedisconnected|chunkedencodingerror|eof occurred in violation of protocol/i.test(stderr))
    return prefix + "：网络连接异常，无法拉取所需文件";
  if (/certificate|tls|ssl|handshake|unknown issuer|self-signed/i.test(stderr)) return prefix + "：HTTPS 证书校验失败，请检查系统时间或网络设置";
  if (/no space left|enospc|not enough space|disk full|0x70/i.test(stderr)) return prefix + "：磁盘空间不足，请清理磁盘后重试";
  if (/access is denied|permission denied|ebusy|sharing violation|used by another process/i.test(stderr))
    return prefix + "：文件被系统或安全软件占用，请稍后重试";
  if (/dns|failed to resolve|connection refused|connection reset|timed out|failed to fetch|connecterror|proxyerror|readtimeout|temporary failure in name resolution|network is unreachable|unexpected eof/i.test(stderr))
    return prefix + "：网络连接异常，无法拉取所需文件";
  return code !== null ? `${prefix}（退出码 ${code}）` : prefix + "，请稍后重试";
}

export function runArgs(project: string, ...command: string[]) {
  return ["run", "--directory", project, "--no-sync", "--offline", ...command];
}

/** The sole executable is the pinned binary. Never consult the parent interpreter, shell or PATH. */
export async function runUv(store: HindsightStore, binary: string, env: Env, args: string[], parent: AbortSignal,
  timeout: number, keep?: (child: ChildProcess) => void, stage: HindsightUvStage = "daemon") {
  valid(store.test || process.env[product.envPrefix + "OFFLINE"] !== "1", "denied");
  const signal = AbortSignal.any([parent, AbortSignal.timeout(timeout)]);
  signal.throwIfAborted();
  let file = executable(store.writer, binary);
  env = { ...env, PATH: dirname(file) + delimiter + env.PATH };
  if (env.HTTPS_PROXY) {
    // Refuse an unenforceable policy. Subprocesses may reach loopback services, never another external route.
    const proxy = new URL(env.HTTPS_PROXY);
    if (process.platform !== "darwin" || !/^[\d.]+$/.test(proxy.hostname))
      throw new HindsightCommandError("proxy_unavailable", describeUvFailure(stage, null, "", { unsupportedProxy: true }));
    const policy = '(version 1)(allow default)(deny network-outbound)(allow network-outbound (remote tcp "localhost:*")' +
      '(remote tcp "' + proxy.hostname + ':' + (proxy.port || "80") + '"))';
    args = ["-p", policy, file, ...args];
    file = "/usr/bin/sandbox-exec";
  }
  const child = spawn(file, args, { cwd: store.directory("project"), env, shell: false, windowsHide: true,
    detached: process.platform !== "win32", stdio: keep ? "ignore" : ["ignore", "ignore", "pipe"] });
  const pipe = child.stderr;
  let tail = Buffer.alloc(0);
  const drained = pipe && new Promise<void>(resolve => {
    pipe.once("error", () => resolve()).once("end", () => resolve()).once("close", () => resolve());
    pipe.on("data", (chunk: Buffer) => {
      tail = Buffer.concat([tail.subarray(Math.max(0, tail.length + chunk.length - 8192)), chunk.subarray(-8192)]);
    });
  });
  const exit = once(child, "exit", { signal });
  let handed = false;
  try {
    const [code] = await exit;
    if (drained) {
      // A descendant may still hold stderr after uv exits.
      const timer = setTimeout(() => pipe?.destroy(), 150);
      try { await drained; } finally { clearTimeout(timer); }
    }
    signal.throwIfAborted();
    if (code !== 0) throw new HindsightCommandError(env.HTTPS_PROXY ? "proxy_unavailable" : "unavailable",
      describeUvFailure(stage, code, new TextDecoder("utf-8", { fatal: false }).decode(tail)));
    if (keep) { keep(child); handed = true; }
  } catch (error) {
    parent.throwIfAborted();
    if (signal.aborted) throw new HindsightCommandError("request_timeout", describeUvFailure(stage, null, "", { timeout: true }));
    throw error;
  } finally {
    pipe?.destroy();
    if (!handed) await stopGroup(child, false);
  }
}

export function modelPath(store: HindsightStore, config: HindsightConfig) {
  return join(store.root, "models", "onnx", ...config.embeddingModel.split("/"));
}
