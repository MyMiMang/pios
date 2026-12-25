import type { HindsightConfig, HindsightPatch, HindsightStatus } from "@pios/contracts";
import { demoNetworkFailureActive } from "./demo-flags.ts";
import { validRemoteKey } from "./hindsight-format.ts";
import { isSafeServiceAddress } from "./tools-admin-format.ts";
import { ConsoleApiError } from "./ipc-errors.ts";
import type { HindsightTransport } from "./types.ts";

const EMBED_TOTAL = 468_000_000;

function initialConfig(): HindsightConfig {
  return {
    enabled: false, mode: "local", mirror: "auto", proxyId: null,
    embeddingModel: "intfloat/multilingual-e5-small", reranker: "ms-marco-MultiBERT-L-12",
    llmModel: null, remoteUrl: null, hasRemoteKey: false,
  };
}

function initialStatus(): HindsightStatus {
  return {
    version: "1.3.0", state: "off", installed: false, uvInstalled: false, envInstalled: false,
    embeddingReady: false, rerankerReady: false, operation: null, detail: "尚未开启",
    progress: null, pendingSync: 0, syncedCount: 0, lastError: null, lastErrorDetail: null,
    config: initialConfig(),
  };
}

/**
 * Demo twin of the semantic memory engine. Installs take a few seconds and can be cancelled;
 * with `?demoNet=fail` an install through the default route times out until a mirror or proxy is chosen.
 */
export function createDemoHindsight(): { readonly api: HindsightTransport; readonly reset: () => void } {
  let status = initialStatus();
  const timers: number[] = [];

  const clearTimers = () => { while (timers.length) window.clearTimeout(timers.pop()); };
  const set = (patch: Partial<HindsightStatus>): HindsightStatus => { status = { ...status, ...patch }; return status; };
  const later = (ms: number, fn: () => void) => { timers.push(window.setTimeout(fn, ms)); };
  const requireIdle = () => { if (status.operation) throw new ConsoleApiError("busy", "hindsight"); };

  /** What the engine looks like at rest for the current settings. */
  function settle(): HindsightStatus {
    const c = status.config;
    if (!c.enabled) {
      return set({ state: "off", operation: null, progress: null, detail: "尚未开启", lastError: null, lastErrorDetail: null });
    }
    if (c.mode === "remote") {
      const ready = status.state === "ready" && Boolean(c.remoteUrl);
      return set({
        state: ready ? "ready" : "down", operation: null, progress: null,
        detail: ready ? "已连接远程服务" : (c.remoteUrl ? "已保存，尚未连接" : "还没有填写远程服务地址"),
      });
    }
    if (!status.installed) {
      return set({ state: "not_installed", operation: null, progress: null, detail: "尚未安装，点「一键安装」才会开始下载" });
    }
    return set({ state: status.state === "ready" ? "ready" : "down", operation: null, progress: null, detail: status.state === "ready" ? "运行正常" : "已停止" });
  }

  function becomeReady(extra: Partial<HindsightStatus> = {}) {
    set({
      state: "ready", operation: null, progress: null, detail: "运行正常",
      lastError: null, lastErrorDetail: null, syncedCount: 128, pendingSync: 3, ...extra,
    });
    later(2200, () => { if (status.state === "ready") set({ syncedCount: 131, pendingSync: 0 }); });
  }

  const api: HindsightTransport = {
    async status() { return status; },
    async configure(patch: HindsightPatch) {
      requireIdle();
      const { remoteKey, ...rest } = patch;
      const current = status.config;
      const address = rest.remoteUrl === undefined ? current.remoteUrl : rest.remoteUrl;
      if ((address !== null && !isSafeServiceAddress(address, "memory"))
        || (remoteKey && (!validRemoteKey(remoteKey) || !address))) {
        throw new ConsoleApiError("bad_request", "hindsight");
      }
      if (current.hasRemoteKey && current.remoteUrl !== address && remoteKey === undefined) {
        throw new ConsoleApiError("conflict", "hindsight");
      }
      if (rest.proxyId && rest.proxyId !== "sg-node" && rest.proxyId !== "jp-node") {
        throw new ConsoleApiError("proxy_unavailable", "hindsight");
      }
      const config: HindsightConfig = {
        ...status.config, ...rest,
        hasRemoteKey: remoteKey === undefined ? current.hasRemoteKey : remoteKey !== "",
      };
      set({ config, lastError: null, lastErrorDetail: null });
      return settle();
    },
    async install() {
      requireIdle();
      if (!status.config.enabled || status.config.mode !== "local") throw new ConsoleApiError("conflict", "hindsight");
      clearTimers();
      set({
        state: "installing", operation: "install", lastError: null, lastErrorDetail: null,
        detail: "正在准备运行环境", progress: { phase: "downloading", downloadedBytes: 0, totalBytes: null },
      });
      const c = status.config;
      if (demoNetworkFailureActive() && !c.proxyId && c.mirror !== "china") {
        later(1300, () => set({
          state: "error", operation: null, progress: null, detail: "安装没有完成",
          lastError: "transport_failed",
          lastErrorDetail: "连接官方下载站超时，网络可能不稳定。换成国内镜像，或配一个固定代理后再试一次。",
        }));
        return status;
      }
      later(900, () => set({ detail: "正在下载语义理解模型", progress: { phase: "downloading", downloadedBytes: 152_000_000, totalBytes: EMBED_TOTAL } }));
      later(1900, () => set({ progress: { phase: "downloading", downloadedBytes: 371_000_000, totalBytes: EMBED_TOTAL } }));
      later(2700, () => set({ detail: "正在核对下载内容", progress: { phase: "verifying", downloadedBytes: EMBED_TOTAL, totalBytes: EMBED_TOTAL } }));
      later(3400, () => set({
        installed: true, uvInstalled: true, envInstalled: true, embeddingReady: true,
        rerankerReady: status.config.reranker !== "off",
        state: "starting", operation: "start", detail: "正在启动", progress: null,
      }));
      later(4600, () => becomeReady());
      return status;
    },
    async cancel() {
      if (status.operation !== "install") throw new ConsoleApiError("conflict", "hindsight");
      clearTimers();
      set({ lastError: "cancelled", lastErrorDetail: null });
      settle();
      return set({ lastError: "cancelled" });
    },
    async start() {
      requireIdle();
      if (!status.config.enabled || (status.config.mode === "remote" ? !status.config.remoteUrl : !status.installed)) {
        throw new ConsoleApiError("conflict", "hindsight");
      }
      set({ state: "starting", operation: "start", detail: "正在启动", lastError: null, lastErrorDetail: null });
      later(1400, () => becomeReady({ syncedCount: status.syncedCount || 128, pendingSync: 0 }));
      return status;
    },
    async stop() {
      requireIdle();
      clearTimers();
      set({ state: "down", operation: null, detail: "已停止" });
      return status;
    },
    async rebuild() {
      requireIdle();
      if (status.state !== "ready") throw new ConsoleApiError("conflict", "hindsight");
      const total = status.syncedCount + status.pendingSync;
      set({ operation: "rebuild", detail: "正在重新整理索引", syncedCount: 0, pendingSync: total });
      later(2400, () => set({ operation: null, detail: "运行正常", syncedCount: total, pendingSync: 0 }));
      return status;
    },
    async consolidate() {
      requireIdle();
      if (status.state !== "ready") throw new ConsoleApiError("conflict", "hindsight");
      set({ detail: "已触发 2 个记忆库的深度整理" });
      later(1800, () => {
        if (status.state === "ready" && status.operation === null) set({ detail: "运行正常" });
      });
      return status;
    },
  };

  return { api, reset: () => { clearTimers(); status = initialStatus(); } };
}
