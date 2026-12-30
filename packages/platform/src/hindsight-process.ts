import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { join, dirname, delimiter } from "node:path";
import { PRODUCT_MANIFEST as product, type HindsightConfig } from "../../contracts/src/index.ts";
import { executable } from "./managed-install.ts";
import { stopGroup } from "./process-group.ts";
import { valid, type HindsightStore } from "./hindsight-store.ts";
import { indices } from "./hindsight-http.ts";

export type Env = Record<string, string>;
export function privateEnv(store: HindsightStore, config: HindsightConfig, proxy: string | null,
  china = config.mirror === "china"): Env {
  const dir = store.directory, home = dir("home"), tmp = dir("tmp"), win = process.platform === "win32";
  const sysRoot = process.env.SystemRoot ?? "C:\\Windows";
  const env: Env = {
    HOME: home, USERPROFILE: home, TMP: tmp, TEMP: tmp, TMPDIR: tmp, LANG: "en_US.UTF-8",
    PATH: win ? sysRoot + "\\System32" : "/usr/bin:/bin:/usr/sbin:/sbin", PYTHONNOUSERSITE: "1", PYTHONUTF8: "1",
    XDG_CONFIG_HOME: dir("xdg","config"), XDG_CACHE_HOME: dir("xdg","cache"), XDG_DATA_HOME: dir("xdg","data"),
    XDG_STATE_HOME: dir("xdg","state"), XDG_RUNTIME_DIR: dir("xdg","runtime"),
    UV_CACHE_DIR: dir("uv-cache"), UV_PYTHON_INSTALL_DIR: dir("python"), UV_TOOL_DIR: dir("uv-tools"),
    UV_PYTHON_PREFERENCE: "only-managed", UV_NO_CONFIG: "1", UV_PYTHON: "3.12", UV_LINK_MODE: "copy",
    UV_DEFAULT_INDEX: china ? indices[2] : indices[0], UV_EXCLUDE_NEWER: "2026-12-02T00:00:00Z",
    HF_HOME: dir("models","hf"), HF_ENDPOINT: china ? "https://hf-mirror.com" : "https://huggingface.co",
    HF_HUB_DISABLE_TELEMETRY: "1", HF_HUB_DISABLE_XET: "1", DO_NOT_TRACK: "1",
    PIOS_EMBEDDING: config.embeddingModel, PIOS_RERANKER: config.reranker,
    PIOS_ONNX: dir("models","onnx", ...config.embeddingModel.split("/")), PIOS_RANK: dir("models","flashrank"),
  };
  if (china) {
    env.UV_INDEX = indices[1];
    env.UV_PYTHON_INSTALL_MIRROR = "https://registry.npmmirror.com/-/binary/python-build-standalone";
  }
  if (win) Object.assign(env, { SystemRoot: sysRoot, WINDIR: sysRoot, SystemDrive: sysRoot.slice(0, 2),
    APPDATA: dir("home","roaming"), LOCALAPPDATA: dir("home","local") });
  if (process.platform === "darwin") Object.assign(env, {
    HINDSIGHT_API_EMBEDDINGS_LOCAL_FORCE_CPU: "1", HINDSIGHT_API_RERANKER_LOCAL_FORCE_CPU: "1",
  });
  if (proxy) Object.assign(env, { HTTP_PROXY: proxy, HTTPS_PROXY: proxy, http_proxy: proxy, https_proxy: proxy,
    NO_PROXY: "127.0.0.1,localhost", no_proxy: "127.0.0.1,localhost" });
  return env;
}

export function runArgs(project: string, ...command: string[]) {
  return ["run", "--directory", project, "--no-sync", "--offline", ...command];
}

/** The sole executable is the pinned binary. Never consult the parent interpreter, shell or PATH. */
export async function runUv(store: HindsightStore, binary: string, env: Env, args: string[], parent: AbortSignal,
  timeout: number, keep?: (child: ChildProcess) => void) {
  valid(store.test || process.env[product.envPrefix + "OFFLINE"] !== "1", "denied");
  const signal = AbortSignal.any([parent, AbortSignal.timeout(timeout)]);
  signal.throwIfAborted();
  let file = executable(store.writer, binary);
  env = { ...env, PATH: dirname(file) + delimiter + env.PATH };
  if (env.HTTPS_PROXY) {
    // Refuse an unenforceable policy. Subprocesses may reach loopback services, never another external route.
    const proxy = new URL(env.HTTPS_PROXY);
    valid(process.platform === "darwin" && /^[\d.]+$/.test(proxy.hostname), "proxy_unavailable");
    const policy = '(version 1)(allow default)(deny network-outbound)(allow network-outbound (remote tcp "localhost:*")' +
      '(remote tcp "' + proxy.hostname + ':' + (proxy.port || "80") + '"))';
    args = ["-p", policy, file, ...args];
    file = "/usr/bin/sandbox-exec";
  }
  const child = spawn(file, args, { cwd: store.directory("project"), env, shell: false, windowsHide: true,
    detached: process.platform !== "win32", stdio: "ignore" });
  const exit = once(child, "exit", { signal });
  let handed = false;
  try {
    const [code] = await exit;
    signal.throwIfAborted();
    valid(code === 0, env.HTTPS_PROXY ? "proxy_unavailable" : "unavailable");
    if (keep) { keep(child); handed = true; }
  } catch (error) {
    parent.throwIfAborted();
    if (signal.aborted) throw Error("request_timeout");
    throw error;
  } finally {
    if (!handed) await stopGroup(child, false);
  }
}

export function modelPath(store: HindsightStore, config: HindsightConfig) {
  return join(store.root, "models", "onnx", ...config.embeddingModel.split("/"));
}
