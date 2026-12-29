import type {
  ErrorCode, InstallProgress, LocalAsrModelId, LocalAsrModelInfo, LocalAsrStatusView,
  LocalKwsStatusView, LocalTtsModelId, LocalTtsModelInfo, LocalTtsStatusView,
} from "@pios/contracts";
import { demoNetworkFailureActive } from "./demo-flags.ts";
import { ConsoleApiError } from "./ipc-errors.ts";

interface DemoLocalAsrModelSpec {
  readonly id: LocalAsrModelId;
  readonly name: string;
  readonly description: string;
  readonly sizeMb: number;
}

export const DEMO_LOCAL_ASR_MODELS: readonly DemoLocalAsrModelSpec[] = [
  {
    id: "sensevoice-small",
    name: "SenseVoice Small",
    description: "中英粤多语 · 快准 · 推荐",
    sizeMb: 158,
  },
  {
    id: "paraformer-zh",
    name: "Paraformer 中文高精度",
    description: "专注中文普通话与专有名词",
    sizeMb: 218,
  },
];

export interface DemoLocalAsrController {
  readonly reset: () => void;
  readonly getStatus: () => LocalAsrStatusView;
  readonly isModelInstalled: (model: LocalAsrModelId) => boolean;
  readonly selectModel: (model: LocalAsrModelId) => void;
  readonly getLocalAsrStatus: () => Promise<LocalAsrStatusView>;
  readonly installLocalAsr: (
    model: LocalAsrModelId,
    opts?: { readonly proxyId?: string | null; readonly mirror?: string | null },
  ) => Promise<LocalAsrStatusView>;
  readonly cancelLocalAsr: () => Promise<LocalAsrStatusView>;
  readonly uninstallLocalAsr: (model?: LocalAsrModelId) => Promise<LocalAsrStatusView>;
}

export function createDemoLocalAsrHandlers(opts?: { readonly stepMs?: number }): DemoLocalAsrController {
  const stepMs = opts?.stepMs ?? 120;
  let runtimeInstalled = false;
  const installedModels = new Set<LocalAsrModelId>();
  let selectedModel: LocalAsrModelId | null = null;
  let installingModel: LocalAsrModelId | null = null;
  let progress: InstallProgress | null = null;
  let error: ErrorCode | null = null;
  const timers: ReturnType<typeof setTimeout>[] = [];

  const clearTimers = () => {
    while (timers.length > 0) {
      const t = timers.pop();
      if (t !== undefined) globalThis.clearTimeout(t);
    }
  };

  const schedule = (ms: number, fn: () => void) => {
    timers.push(globalThis.setTimeout(fn, ms));
  };

  const getStatus = (): LocalAsrStatusView => {
    const models: LocalAsrModelInfo[] = DEMO_LOCAL_ASR_MODELS.map(spec => ({
      ...spec,
      installed: installedModels.has(spec.id),
    }));
    const activeModel: LocalAsrModelId | null = runtimeInstalled
      ? (models.find(m => m.installed && m.id === selectedModel) ?? models.find(m => m.installed))?.id ?? null
      : null;
    const state: LocalAsrStatusView["state"] = installingModel
      ? "installing"
      : error && error !== "cancelled"
        ? "failed"
        : activeModel
          ? "ready"
          : "not_installed";
    return {
      supported: true,
      state,
      runtimeInstalled,
      activeModel,
      installingModel,
      progress: progress ? { ...progress } : null,
      error,
      models,
      ...(activeModel ? { model: activeModel } : {}),
    };
  };

  const reset = () => {
    clearTimers();
    runtimeInstalled = false;
    installedModels.clear();
    selectedModel = null;
    installingModel = null;
    progress = null;
    error = null;
  };

  return {
    reset,
    getStatus,
    isModelInstalled(model: LocalAsrModelId): boolean {
      return runtimeInstalled && installedModels.has(model);
    },
    selectModel(model: LocalAsrModelId): void {
      if (installedModels.has(model)) selectedModel = model;
    },
    async getLocalAsrStatus(): Promise<LocalAsrStatusView> {
      return getStatus();
    },
    async installLocalAsr(
      model: LocalAsrModelId,
      installOpts?: { readonly proxyId?: string | null; readonly mirror?: string | null },
    ): Promise<LocalAsrStatusView> {
      const spec = DEMO_LOCAL_ASR_MODELS.find(m => m.id === model);
      if (!spec) throw new ConsoleApiError("bad_request");
      if (installingModel !== null) throw new ConsoleApiError("busy");
      clearTimers();
      const totalBytes = spec.sizeMb * 1024 * 1024;
      installingModel = model;
      error = null;
      progress = { phase: "downloading", downloadedBytes: 0, totalBytes };

      if (demoNetworkFailureActive() && !installOpts?.proxyId && !installOpts?.mirror) {
        schedule(stepMs, () => {
          if (installingModel !== model) return;
          installingModel = null;
          progress = null;
          error = "transport_failed";
        });
        return getStatus();
      }

      schedule(stepMs, () => {
        if (installingModel !== model) return;
        progress = { phase: "downloading", downloadedBytes: Math.round(totalBytes * 0.58), totalBytes };
      });
      schedule(stepMs * 2, () => {
        if (installingModel !== model) return;
        progress = { phase: "verifying", downloadedBytes: totalBytes, totalBytes };
      });
      schedule(stepMs * 3, () => {
        if (installingModel !== model) return;
        progress = { phase: "extracting", downloadedBytes: totalBytes, totalBytes };
      });
      schedule(stepMs * 4, () => {
        if (installingModel !== model) return;
        runtimeInstalled = true;
        installedModels.add(model);
        selectedModel = model;
        installingModel = null;
        progress = null;
        error = null;
      });
      return getStatus();
    },
    async cancelLocalAsr(): Promise<LocalAsrStatusView> {
      clearTimers();
      if (installingModel !== null) {
        installingModel = null;
        progress = null;
        error = "cancelled";
      }
      return getStatus();
    },
    async uninstallLocalAsr(model?: LocalAsrModelId): Promise<LocalAsrStatusView> {
      if (installingModel !== null) throw new ConsoleApiError("busy");
      if (model) {
        if (!DEMO_LOCAL_ASR_MODELS.some(m => m.id === model)) throw new ConsoleApiError("bad_request");
        installedModels.delete(model);
        if (selectedModel === model) {
          selectedModel = [...installedModels][0] ?? null;
        }
        if (installedModels.size === 0) runtimeInstalled = false;
      } else {
        installedModels.clear();
        selectedModel = null;
        runtimeInstalled = false;
      }
      error = null;
      return getStatus();
    },
  };
}

export const DEMO_LOCAL_TTS_MODELS: readonly Readonly<{
  id: LocalTtsModelId; name: string; description: string; sizeMb: number;
}>[] = [
  { id: "melo-zh-en", name: "MeloTTS 中英", description: "极速推荐 · 离线中英自然合成", sizeMb: 159 },
  { id: "kokoro-zh-v1_1", name: "Kokoro v1.1 多音色", description: "多款男女中文精品音色", sizeMb: 140 },
];

export interface DemoLocalTtsController {
  readonly reset: () => void;
  readonly getStatus: () => LocalTtsStatusView;
  readonly isModelInstalled: (model: LocalTtsModelId) => boolean;
  readonly selectModel: (model: LocalTtsModelId) => void;
  readonly getLocalTtsStatus: () => Promise<LocalTtsStatusView>;
  readonly installLocalTts: (
    model: LocalTtsModelId,
    opts?: { readonly proxyId?: string | null; readonly mirror?: string | null },
  ) => Promise<LocalTtsStatusView>;
  readonly cancelLocalTts: () => Promise<LocalTtsStatusView>;
  readonly uninstallLocalTts: (model?: LocalTtsModelId) => Promise<LocalTtsStatusView>;
}

export function createDemoLocalTtsHandlers(opts?: { readonly stepMs?: number }): DemoLocalTtsController {
  const stepMs = opts?.stepMs ?? 120;
  let runtimeInstalled = false;
  const installedModels = new Set<LocalTtsModelId>();
  let selectedModel: LocalTtsModelId | null = null;
  let installingModel: LocalTtsModelId | null = null;
  let progress: InstallProgress | null = null;
  let error: ErrorCode | null = null;
  const timers: ReturnType<typeof setTimeout>[] = [];
  const clearTimers = () => { while (timers.length > 0) { const t = timers.pop(); if (t !== undefined) globalThis.clearTimeout(t); } };
  const schedule = (ms: number, fn: () => void) => { timers.push(globalThis.setTimeout(fn, ms)); };

  const getStatus = (): LocalTtsStatusView => {
    const models: LocalTtsModelInfo[] = DEMO_LOCAL_TTS_MODELS.map(spec => ({ ...spec, installed: installedModels.has(spec.id) }));
    const activeModel: LocalTtsModelId | null = runtimeInstalled
      ? (models.find(m => m.installed && m.id === selectedModel) ?? models.find(m => m.installed))?.id ?? null
      : null;
    const state: LocalTtsStatusView["state"] = installingModel ? "installing" : error && error !== "cancelled" ? "failed" : activeModel ? "ready" : "not_installed";
    return { supported: true, state, runtimeInstalled, activeModel, installingModel, progress: progress ? { ...progress } : null, error, models };
  };

  return {
    reset() { clearTimers(); runtimeInstalled = false; installedModels.clear(); selectedModel = null; installingModel = null; progress = null; error = null; },
    getStatus,
    isModelInstalled: model => runtimeInstalled && installedModels.has(model),
    selectModel(model) { if (installedModels.has(model)) selectedModel = model; },
    getLocalTtsStatus: async () => getStatus(),
    async installLocalTts(model, installOpts) {
      const spec = DEMO_LOCAL_TTS_MODELS.find(m => m.id === model);
      if (!spec) throw new ConsoleApiError("bad_request");
      if (installingModel !== null) throw new ConsoleApiError("busy");
      clearTimers();
      const totalBytes = spec.sizeMb * 1024 * 1024;
      installingModel = model; error = null;
      progress = { phase: "downloading", downloadedBytes: 0, totalBytes };
      if (demoNetworkFailureActive() && !installOpts?.proxyId && !installOpts?.mirror) {
        schedule(stepMs, () => { if (installingModel !== model) return; installingModel = null; progress = null; error = "transport_failed"; });
        return getStatus();
      }
      schedule(stepMs, () => { if (installingModel === model) progress = { phase: "downloading", downloadedBytes: Math.round(totalBytes * 0.6), totalBytes }; });
      schedule(stepMs * 2, () => { if (installingModel === model) progress = { phase: "verifying", downloadedBytes: totalBytes, totalBytes }; });
      schedule(stepMs * 3, () => { if (installingModel === model) progress = { phase: "extracting", downloadedBytes: totalBytes, totalBytes }; });
      schedule(stepMs * 4, () => {
        if (installingModel !== model) return;
        runtimeInstalled = true; installedModels.add(model); selectedModel = model; installingModel = null; progress = null; error = null;
      });
      return getStatus();
    },
    async cancelLocalTts() {
      clearTimers();
      if (installingModel !== null) { installingModel = null; progress = null; error = "cancelled"; }
      return getStatus();
    },
    async uninstallLocalTts(model) {
      if (installingModel !== null) throw new ConsoleApiError("busy");
      if (model) {
        if (!DEMO_LOCAL_TTS_MODELS.some(m => m.id === model)) throw new ConsoleApiError("bad_request");
        installedModels.delete(model);
        if (selectedModel === model) selectedModel = [...installedModels][0] ?? null;
        if (installedModels.size === 0) runtimeInstalled = false;
      } else {
        installedModels.clear(); selectedModel = null; runtimeInstalled = false;
      }
      error = null;
      return getStatus();
    },
  };
}

export interface DemoLocalKwsController {
  readonly reset: () => void;
  readonly getStatus: () => LocalKwsStatusView;
  readonly getLocalKwsStatus: () => Promise<LocalKwsStatusView>;
  readonly installLocalKws: (opts?: { readonly proxyId?: string | null; readonly mirror?: string | null }) => Promise<LocalKwsStatusView>;
  readonly cancelLocalKws: () => Promise<LocalKwsStatusView>;
  readonly uninstallLocalKws: () => Promise<LocalKwsStatusView>;
}

export function createDemoLocalKwsHandlers(opts?: { readonly stepMs?: number }): DemoLocalKwsController {
  const stepMs = opts?.stepMs ?? 120;
  const sizeMb = 31;
  let runtimeInstalled = false;
  let installed = false;
  let installing = false;
  let progress: InstallProgress | null = null;
  let error: ErrorCode | null = null;
  const timers: ReturnType<typeof setTimeout>[] = [];
  const clearTimers = () => { while (timers.length > 0) { const t = timers.pop(); if (t !== undefined) globalThis.clearTimeout(t); } };
  const schedule = (ms: number, fn: () => void) => { timers.push(globalThis.setTimeout(fn, ms)); };

  const getStatus = (): LocalKwsStatusView => {
    const state: LocalKwsStatusView["state"] = installing ? "installing" : error && error !== "cancelled" ? "failed" : installed && runtimeInstalled ? "ready" : "not_installed";
    return { supported: true, state, runtimeInstalled, installed, sizeMb, progress: progress ? { ...progress } : null, error };
  };

  return {
    reset() { clearTimers(); runtimeInstalled = false; installed = false; installing = false; progress = null; error = null; },
    getStatus,
    getLocalKwsStatus: async () => getStatus(),
    async installLocalKws(installOpts) {
      if (installing) throw new ConsoleApiError("busy");
      clearTimers();
      const totalBytes = sizeMb * 1024 * 1024;
      installing = true; error = null;
      progress = { phase: "downloading", downloadedBytes: 0, totalBytes };
      if (demoNetworkFailureActive() && !installOpts?.proxyId && !installOpts?.mirror) {
        schedule(stepMs, () => { if (!installing) return; installing = false; progress = null; error = "transport_failed"; });
        return getStatus();
      }
      schedule(stepMs, () => { if (installing) progress = { phase: "downloading", downloadedBytes: Math.round(totalBytes * 0.6), totalBytes }; });
      schedule(stepMs * 2, () => { if (installing) progress = { phase: "verifying", downloadedBytes: totalBytes, totalBytes }; });
      schedule(stepMs * 3, () => {
        if (!installing) return;
        runtimeInstalled = true; installed = true; installing = false; progress = null; error = null;
      });
      return getStatus();
    },
    async cancelLocalKws() {
      clearTimers();
      if (installing) { installing = false; progress = null; error = "cancelled"; }
      return getStatus();
    },
    async uninstallLocalKws() {
      if (installing) throw new ConsoleApiError("busy");
      installed = false; runtimeInstalled = false; error = null;
      return getStatus();
    },
  };
}
