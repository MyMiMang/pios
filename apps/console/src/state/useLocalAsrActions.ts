import { useCallback, useEffect, useRef, useState } from "react";
import type { LocalAsrModelId, LocalAsrStatusView, VoiceConfigPatch, VoiceConfigView } from "@pios/contracts";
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
  if (!pendingModel || !status) return "wait";
  if (status.state === "installing") return "wait";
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
  const [localAsrStatus, setLocalAsrStatus] = useState<LocalAsrStatusView | null>(
    () => voiceConfig?.localAsrStatus ?? null,
  );
  const [localAsrBusy, setLocalAsrBusy] = useState<string | null>(null);
  const pendingAutoEnableRef = useRef<LocalAsrModelId | null>(null);

  const applyStatusAndCheckAutoEnable = useCallback((next: LocalAsrStatusView | null) => {
    if (!next) return;
    setLocalAsrStatus(next);
    const pending = pendingAutoEnableRef.current;
    const verdict = shouldAutoEnableLocalAsr(pending, next);
    if (verdict === "enable" && pending) {
      pendingAutoEnableRef.current = null;
      void saveVoiceConfig(
        { enabled: true, sttMode: "local_onnx", localAsrModel: pending },
        "本地高精度语音模型已下载并启用",
      );
    } else if (verdict === "clear") {
      pendingAutoEnableRef.current = null;
    }
  }, [saveVoiceConfig]);

  useEffect(() => {
    if (voiceConfig?.localAsrStatus) {
      applyStatusAndCheckAutoEnable(voiceConfig.localAsrStatus);
    }
  }, [voiceConfig?.localAsrStatus, applyStatusAndCheckAutoEnable]);

  const refreshLocalAsrStatus = useCallback(async (): Promise<LocalAsrStatusView | null> => {
    if (!p3?.getLocalAsrStatus) return null;
    try {
      const next = await p3.getLocalAsrStatus();
      applyStatusAndCheckAutoEnable(next);
      return next;
    } catch {
      return null;
    }
  }, [p3, applyStatusAndCheckAutoEnable]);

  // Fallback progress polling while an installation is active (also powers demo mode without stream.after).
  const isInstalling = localAsrStatus?.state === "installing";
  useEffect(() => {
    if (!p3?.getLocalAsrStatus || !isInstalling || typeof window === "undefined") return;
    const timer = window.setInterval(() => {
      void refreshLocalAsrStatus();
    }, 500);
    return () => { window.clearInterval(timer); };
  }, [p3, isInstalling, refreshLocalAsrStatus]);

  const installLocalAsr = useCallback(async (
    model: LocalAsrModelId,
    opts?: { readonly proxyId?: string | null; readonly mirror?: string | null; readonly autoEnable?: boolean },
  ): Promise<LocalAsrStatusView | null> => {
    if (!p3?.installLocalAsr) {
      showToast("当前环境暂不支持下载本地语音模型。");
      return null;
    }
    pendingAutoEnableRef.current = opts?.autoEnable ? model : null;
    setLocalAsrBusy(`install:${model}`);
    try {
      const next = await p3.installLocalAsr(model, {
        ...(opts?.proxyId !== undefined ? { proxyId: opts.proxyId } : {}),
        ...(opts?.mirror !== undefined ? { mirror: opts.mirror } : {}),
      });
      applyStatusAndCheckAutoEnable(next);
      return next;
    } catch (err) {
      pendingAutoEnableRef.current = null;
      await handleApiError(err);
      return null;
    } finally {
      setLocalAsrBusy(null);
    }
  }, [p3, showToast, handleApiError, applyStatusAndCheckAutoEnable]);

  const cancelLocalAsr = useCallback(async (): Promise<LocalAsrStatusView | null> => {
    if (!p3?.cancelLocalAsr) return null;
    pendingAutoEnableRef.current = null;
    setLocalAsrBusy("cancel");
    try {
      const next = await p3.cancelLocalAsr();
      setLocalAsrStatus(next);
      showToast("已取消本地语音模型下载");
      return next;
    } catch (err) {
      await handleApiError(err);
      return null;
    } finally {
      setLocalAsrBusy(null);
    }
  }, [p3, showToast, handleApiError]);

  const uninstallLocalAsr = useCallback(async (model?: LocalAsrModelId): Promise<LocalAsrStatusView | null> => {
    if (!p3?.uninstallLocalAsr) return null;
    if (!model || pendingAutoEnableRef.current === model) pendingAutoEnableRef.current = null;
    setLocalAsrBusy(model ? `uninstall:${model}` : "uninstall:all");
    try {
      const next = await p3.uninstallLocalAsr(model);
      setLocalAsrStatus(next);
      void refreshVoiceConfig();
      showToast("已卸载本地语音模型");
      return next;
    } catch (err) {
      await handleApiError(err);
      return null;
    } finally {
      setLocalAsrBusy(null);
    }
  }, [p3, refreshVoiceConfig, showToast, handleApiError]);

  const selectLocalAsrModel = useCallback(async (model: LocalAsrModelId): Promise<boolean> => {
    const res = await saveVoiceConfig(
      { enabled: true, sttMode: "local_onnx", localAsrModel: model },
      "已切换当前本地高精度语音模型",
    );
    return res.ok;
  }, [saveVoiceConfig]);

  return {
    localAsrStatus,
    localAsrBusy,
    refreshLocalAsrStatus,
    installLocalAsr,
    cancelLocalAsr,
    uninstallLocalAsr,
    selectLocalAsrModel,
  };
}
