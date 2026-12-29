import { useCallback, useEffect, useRef, useState } from "react";
import type {
  LocalAsrModelId, LocalAsrStatusView, LocalKwsStatusView, LocalTtsModelId, LocalTtsStatusView,
  VoiceConfigPatch, VoiceConfigView,
} from "@pios/contracts";
import type { Phase3Transport } from "../api/phase3-types.ts";
import type { ActionResult } from "./usePiSettingsActions.ts";

export interface UseLocalAsrActionsParams {
  readonly p3: Phase3Transport | null;
  readonly voiceConfig: VoiceConfigView | null;
  readonly saveVoiceConfig: (patch: VoiceConfigPatch, toastText?: string) => Promise<ActionResult<VoiceConfigView>>;
  readonly refreshVoiceConfig: () => Promise<VoiceConfigView | null>;
  readonly showToast: (msg: string) => void;
  readonly handleApiError: (err: unknown) => Promise<void>;
}

export function shouldAutoEnableLocalAsr(
  pendingModel: LocalAsrModelId | null,
  status: LocalAsrStatusView | null,
): "enable" | "clear" | "wait" {
  if (!pendingModel || !status || status.state === "installing") return "wait";
  const ready = status.runtimeInstalled && status.models.some(m => m.id === pendingModel && m.installed);
  if (ready) return "enable";
  if (status.state === "failed" || status.error === "cancelled") return "clear";
  return "wait";
}

export function shouldAutoEnableLocalTts(
  pendingModel: LocalTtsModelId | null,
  status: LocalTtsStatusView | null,
): "enable" | "clear" | "wait" {
  if (!pendingModel || !status || status.state === "installing") return "wait";
  const ready = status.runtimeInstalled && status.models.some(m => m.id === pendingModel && m.installed);
  if (ready) return "enable";
  if (status.state === "failed" || status.error === "cancelled") return "clear";
  return "wait";
}

export function useLocalAsrActions({
  p3,
  voiceConfig,
  saveVoiceConfig,
  refreshVoiceConfig,
  showToast,
  handleApiError,
}: UseLocalAsrActionsParams) {
  const [localAsrStatus, setLocalAsrStatus] = useState<LocalAsrStatusView | null>(() => voiceConfig?.localAsrStatus ?? null);
  const [localAsrBusy, setLocalAsrBusy] = useState<string | null>(null);
  const [localTtsStatus, setLocalTtsStatus] = useState<LocalTtsStatusView | null>(() => voiceConfig?.localTtsStatus ?? null);
  const [localTtsBusy, setLocalTtsBusy] = useState<string | null>(null);
  const [localKwsStatus, setLocalKwsStatus] = useState<LocalKwsStatusView | null>(() => voiceConfig?.localKwsStatus ?? null);
  const [localKwsBusy, setLocalKwsBusy] = useState<string | null>(null);

  const pendingAsrEnableRef = useRef<LocalAsrModelId | null>(null);
  const pendingTtsEnableRef = useRef<LocalTtsModelId | null>(null);
  const pendingKwsToastRef = useRef(false);

  const applyAsrStatus = useCallback((next: LocalAsrStatusView | null) => {
    if (!next) return;
    setLocalAsrStatus(next);
    const pending = pendingAsrEnableRef.current;
    const verdict = shouldAutoEnableLocalAsr(pending, next);
    if (verdict === "enable" && pending) {
      pendingAsrEnableRef.current = null;
      void saveVoiceConfig({ enabled: true, sttMode: "local_onnx", localAsrModel: pending }, "本地高精度语音模型已下载并启用");
    } else if (verdict === "clear") {
      pendingAsrEnableRef.current = null;
    }
  }, [saveVoiceConfig]);

  const applyTtsStatus = useCallback((next: LocalTtsStatusView | null) => {
    if (!next) return;
    setLocalTtsStatus(next);
    const pending = pendingTtsEnableRef.current;
    const verdict = shouldAutoEnableLocalTts(pending, next);
    if (verdict === "enable" && pending) {
      pendingTtsEnableRef.current = null;
      void saveVoiceConfig({ enabled: true, ttsMode: "local_onnx", localTtsModel: pending }, "本地离线神经语音已下载并启用");
    } else if (verdict === "clear") {
      pendingTtsEnableRef.current = null;
    }
  }, [saveVoiceConfig]);

  const applyKwsStatus = useCallback((next: LocalKwsStatusView | null) => {
    if (!next) return;
    setLocalKwsStatus(next);
    if (pendingKwsToastRef.current && next.state !== "installing") {
      pendingKwsToastRef.current = false;
      if (next.state === "ready") showToast("离线唤醒词模型已下载就绪，可随时开启语音唤醒");
    }
  }, [showToast]);

  useEffect(() => { if (voiceConfig?.localAsrStatus) applyAsrStatus(voiceConfig.localAsrStatus); }, [voiceConfig?.localAsrStatus, applyAsrStatus]);
  useEffect(() => { if (voiceConfig?.localTtsStatus) applyTtsStatus(voiceConfig.localTtsStatus); }, [voiceConfig?.localTtsStatus, applyTtsStatus]);
  useEffect(() => { if (voiceConfig?.localKwsStatus) applyKwsStatus(voiceConfig.localKwsStatus); }, [voiceConfig?.localKwsStatus, applyKwsStatus]);

  const refreshLocalAsrStatus = useCallback(async (): Promise<LocalAsrStatusView | null> => {
    if (!p3?.getLocalAsrStatus) return null;
    try { const next = await p3.getLocalAsrStatus(); applyAsrStatus(next); return next; } catch { return null; }
  }, [p3, applyAsrStatus]);

  const refreshLocalTtsStatus = useCallback(async (): Promise<LocalTtsStatusView | null> => {
    if (!p3?.getLocalTtsStatus) return null;
    try { const next = await p3.getLocalTtsStatus(); applyTtsStatus(next); return next; } catch { return null; }
  }, [p3, applyTtsStatus]);

  const refreshLocalKwsStatus = useCallback(async (): Promise<LocalKwsStatusView | null> => {
    if (!p3?.getLocalKwsStatus) return null;
    try { const next = await p3.getLocalKwsStatus(); applyKwsStatus(next); return next; } catch { return null; }
  }, [p3, applyKwsStatus]);

  const anyInstalling = localAsrStatus?.state === "installing"
    || localTtsStatus?.state === "installing"
    || localKwsStatus?.state === "installing";
  useEffect(() => {
    if (!p3 || !anyInstalling || typeof window === "undefined") return;
    const timer = window.setInterval(() => {
      if (localAsrStatus?.state === "installing") void refreshLocalAsrStatus();
      if (localTtsStatus?.state === "installing") void refreshLocalTtsStatus();
      if (localKwsStatus?.state === "installing") void refreshLocalKwsStatus();
    }, 500);
    return () => { window.clearInterval(timer); };
  }, [
    p3, anyInstalling, localAsrStatus?.state, localTtsStatus?.state, localKwsStatus?.state,
    refreshLocalAsrStatus, refreshLocalTtsStatus, refreshLocalKwsStatus,
  ]);

  const installLocalAsr = useCallback(async (
    model: LocalAsrModelId,
    opts?: { readonly proxyId?: string | null; readonly mirror?: string | null; readonly autoEnable?: boolean },
  ): Promise<LocalAsrStatusView | null> => {
    if (!p3?.installLocalAsr) { showToast("当前环境暂不支持下载本地语音模型。"); return null; }
    pendingAsrEnableRef.current = opts?.autoEnable ? model : null;
    setLocalAsrBusy(`install:${model}`);
    try {
      const next = await p3.installLocalAsr(model, {
        ...(opts?.proxyId !== undefined ? { proxyId: opts.proxyId } : {}),
        ...(opts?.mirror !== undefined ? { mirror: opts.mirror } : {}),
      });
      applyAsrStatus(next);
      return next;
    } catch (err) { pendingAsrEnableRef.current = null; await handleApiError(err); return null; }
    finally { setLocalAsrBusy(null); }
  }, [p3, showToast, handleApiError, applyAsrStatus]);

  const cancelLocalAsr = useCallback(async (): Promise<LocalAsrStatusView | null> => {
    if (!p3?.cancelLocalAsr) return null;
    pendingAsrEnableRef.current = null;
    setLocalAsrBusy("cancel");
    try { const next = await p3.cancelLocalAsr(); setLocalAsrStatus(next); showToast("已取消本地语音模型下载"); return next; }
    catch (err) { await handleApiError(err); return null; }
    finally { setLocalAsrBusy(null); }
  }, [p3, showToast, handleApiError]);

  const uninstallLocalAsr = useCallback(async (model?: LocalAsrModelId): Promise<LocalAsrStatusView | null> => {
    if (!p3?.uninstallLocalAsr) return null;
    if (!model || pendingAsrEnableRef.current === model) pendingAsrEnableRef.current = null;
    setLocalAsrBusy(model ? `uninstall:${model}` : "uninstall:all");
    try { const next = await p3.uninstallLocalAsr(model); setLocalAsrStatus(next); void refreshVoiceConfig(); showToast("已卸载本地语音模型"); return next; }
    catch (err) { await handleApiError(err); return null; }
    finally { setLocalAsrBusy(null); }
  }, [p3, refreshVoiceConfig, showToast, handleApiError]);

  const selectLocalAsrModel = useCallback(async (model: LocalAsrModelId): Promise<boolean> => {
    const res = await saveVoiceConfig({ enabled: true, sttMode: "local_onnx", localAsrModel: model }, "已切换当前本地高精度语音模型");
    return res.ok;
  }, [saveVoiceConfig]);

  const installLocalTts = useCallback(async (
    model: LocalTtsModelId,
    opts?: { readonly proxyId?: string | null; readonly mirror?: string | null; readonly autoEnable?: boolean },
  ): Promise<LocalTtsStatusView | null> => {
    if (!p3?.installLocalTts) { showToast("当前环境暂不支持下载本地神经语音模型。"); return null; }
    pendingTtsEnableRef.current = opts?.autoEnable ? model : null;
    setLocalTtsBusy(`install:${model}`);
    try {
      const next = await p3.installLocalTts(model, {
        ...(opts?.proxyId !== undefined ? { proxyId: opts.proxyId } : {}),
        ...(opts?.mirror !== undefined ? { mirror: opts.mirror } : {}),
      });
      applyTtsStatus(next);
      return next;
    } catch (err) { pendingTtsEnableRef.current = null; await handleApiError(err); return null; }
    finally { setLocalTtsBusy(null); }
  }, [p3, showToast, handleApiError, applyTtsStatus]);

  const cancelLocalTts = useCallback(async (): Promise<LocalTtsStatusView | null> => {
    if (!p3?.cancelLocalTts) return null;
    pendingTtsEnableRef.current = null;
    setLocalTtsBusy("cancel");
    try { const next = await p3.cancelLocalTts(); setLocalTtsStatus(next); showToast("已取消本地语音合成模型下载"); return next; }
    catch (err) { await handleApiError(err); return null; }
    finally { setLocalTtsBusy(null); }
  }, [p3, showToast, handleApiError]);

  const uninstallLocalTts = useCallback(async (model?: LocalTtsModelId): Promise<LocalTtsStatusView | null> => {
    if (!p3?.uninstallLocalTts) return null;
    if (!model || pendingTtsEnableRef.current === model) pendingTtsEnableRef.current = null;
    setLocalTtsBusy(model ? `uninstall:${model}` : "uninstall:all");
    try { const next = await p3.uninstallLocalTts(model); setLocalTtsStatus(next); void refreshVoiceConfig(); showToast("已卸载本地离线语音合成模型"); return next; }
    catch (err) { await handleApiError(err); return null; }
    finally { setLocalTtsBusy(null); }
  }, [p3, refreshVoiceConfig, showToast, handleApiError]);

  const selectLocalTtsModel = useCallback(async (model: LocalTtsModelId): Promise<boolean> => {
    const res = await saveVoiceConfig({ enabled: true, ttsMode: "local_onnx", localTtsModel: model }, "已切换当前本地离线语音模型");
    return res.ok;
  }, [saveVoiceConfig]);

  const installLocalKws = useCallback(async (
    opts?: { readonly proxyId?: string | null; readonly mirror?: string | null },
  ): Promise<LocalKwsStatusView | null> => {
    if (!p3?.installLocalKws) { showToast("当前环境暂不支持下载离线唤醒词模型。"); return null; }
    pendingKwsToastRef.current = true;
    setLocalKwsBusy("install");
    try {
      const next = await p3.installLocalKws({
        ...(opts?.proxyId !== undefined ? { proxyId: opts.proxyId } : {}),
        ...(opts?.mirror !== undefined ? { mirror: opts.mirror } : {}),
      });
      applyKwsStatus(next);
      return next;
    } catch (err) { pendingKwsToastRef.current = false; await handleApiError(err); return null; }
    finally { setLocalKwsBusy(null); }
  }, [p3, showToast, handleApiError, applyKwsStatus]);

  const cancelLocalKws = useCallback(async (): Promise<LocalKwsStatusView | null> => {
    if (!p3?.cancelLocalKws) return null;
    pendingKwsToastRef.current = false;
    setLocalKwsBusy("cancel");
    try { const next = await p3.cancelLocalKws(); setLocalKwsStatus(next); showToast("已取消离线唤醒词模型下载"); return next; }
    catch (err) { await handleApiError(err); return null; }
    finally { setLocalKwsBusy(null); }
  }, [p3, showToast, handleApiError]);

  const uninstallLocalKws = useCallback(async (): Promise<LocalKwsStatusView | null> => {
    if (!p3?.uninstallLocalKws) return null;
    pendingKwsToastRef.current = false;
    setLocalKwsBusy("uninstall");
    try { const next = await p3.uninstallLocalKws(); setLocalKwsStatus(next); void refreshVoiceConfig(); showToast("已卸载离线唤醒词模型"); return next; }
    catch (err) { await handleApiError(err); return null; }
    finally { setLocalKwsBusy(null); }
  }, [p3, refreshVoiceConfig, showToast, handleApiError]);

  return {
    localAsrStatus, localAsrBusy, refreshLocalAsrStatus, installLocalAsr, cancelLocalAsr, uninstallLocalAsr, selectLocalAsrModel,
    localTtsStatus, localTtsBusy, refreshLocalTtsStatus, installLocalTts, cancelLocalTts, uninstallLocalTts, selectLocalTtsModel,
    localKwsStatus, localKwsBusy, refreshLocalKwsStatus, installLocalKws, cancelLocalKws, uninstallLocalKws,
  };
}
