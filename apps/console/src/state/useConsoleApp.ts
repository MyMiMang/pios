import { useCallback, useEffect, useRef, useState } from "react";
import type {
  ApprovalId, ArtifactId, CompanySetup, DepartmentId, MissionId, ModelPick, ModelRef,
  RoleId, RunId, RuntimeView, SettingsChange,
} from "@pios/contracts";
import { CHANNEL_CATALOG, deriveExecutiveModelCatalog, findCatalogModel, formatThinkingLabel } from "../api/catalog.ts";
import { bootstrapConsoleHost } from "../api/client.ts";
import { isConsoleApiError } from "../api/ipc-errors.ts";
import type {
  ConsoleProjection, HostGateStatus, NavView, SettingsTab, ThemePref,
} from "../api/types.ts";
import {
  makeClientId, readThemePref, resolveTheme, triggerBase64Download, writeThemeToDom,
} from "./console-helpers.ts";
import { useDemoActions } from "./useDemoActions.ts";
import { useHostLiveSync } from "./useHostLiveSync.ts";

export type ActiveModal =
  | null
  | { readonly kind: "hire"; readonly departmentId: DepartmentId }
  | { readonly kind: "swap"; readonly roleId: RoleId }
  | { readonly kind: "revise"; readonly artifactId: ArtifactId }
  | { readonly kind: "pauseAll" };

export function useConsoleApp() {
  const [gate, setGate] = useState<HostGateStatus>({ state: "checking" });
  const [data, setData] = useState<ConsoleProjection | null>(null);
  const [view, setView] = useState<NavView>("chat");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("models");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [exampleMenuOpen, setExampleMenuOpen] = useState(false);
  const [selectedRoleId, setSelectedRoleId] = useState<RoleId | null>(null);
  const [selectedArtifactId, setSelectedArtifactId] = useState<ArtifactId | null>(null);
  const [fileShowDiff, setFileShowDiff] = useState(true);
  const [mobileDetailOpen, setMobileDetailOpen] = useState(false);
  const [replyMissionId, setReplyMissionId] = useState<MissionId | null>(null);
  const [modal, setModal] = useState<ActiveModal>(null);
  const [themePref, setThemePref] = useState<ThemePref>(() => readThemePref());
  const [resolvedTheme, setResolvedTheme] = useState<"light" | "dark">(() => resolveTheme(readThemePref()));
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  const toastTimerRef = useRef<number | null>(null);
  const pendingDraftRef = useRef<{ readonly key: string; readonly clientId: string } | null>(null);

  const showToast = useCallback((msg: string) => {
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    setToastMsg(msg);
    toastTimerRef.current = window.setTimeout(() => {
      setToastMsg(null);
      toastTimerRef.current = null;
    }, 3200);
  }, []);

  const dismissToast = useCallback(() => {
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = null;
    setToastMsg(null);
  }, []);

  const setTheme = useCallback((pref: ThemePref, silent = false) => {
    const next = writeThemeToDom(pref);
    setThemePref(pref);
    setResolvedTheme(next);
    if (!silent) showToast(pref === "system" ? "外观已改为跟随系统" : (next === "dark" ? "已切换到深色外观" : "已切换到浅色外观"));
  }, [showToast]);

  const toggleLightDark = useCallback(() => {
    setTheme(resolvedTheme === "dark" ? "light" : "dark");
  }, [resolvedTheme, setTheme]);

  useEffect(() => {
    if (!window.matchMedia) return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => {
      if (readThemePref() === "system") setResolvedTheme(writeThemeToDom("system"));
    };
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  const syncSelectionDefaults = useCallback((proj: ConsoleProjection) => {
    const firstSp = proj.snapshot.departments.flatMap(d => d.specialists)[0];
    setSelectedRoleId(prev => (prev && proj.scenes[prev] ? prev : (firstSp ? firstSp.id : null)));
    const firstArt = proj.artifacts[0] ?? proj.snapshot.recent[0];
    setSelectedArtifactId(prev =>
      prev && proj.artifacts.some(a => a.id === prev) ? prev : (firstArt ? firstArt.id : null),
    );
  }, []);

  const transport = gate.state === "ready" ? gate.transport : null;
  const identity = gate.state === "ready" ? gate.identity : null;

  const refreshProjection = useCallback(async (): Promise<number> => {
    if (!transport) return 0;
    const proj = await transport.load();
    setData(proj);
    syncSelectionDefaults(proj);
    return proj.snapshot.cursor;
  }, [transport, syncSelectionDefaults]);

  const handleApiError = useCallback(async (err: unknown) => {
    if (isConsoleApiError(err)) {
      showToast(err.userMessage);
      if (err.needsRefresh && transport) {
        try {
          const fresh = await transport.load();
          setData(fresh);
          syncSelectionDefaults(fresh);
        } catch {
          // Ignore follow-up refresh error.
        }
      }
      return;
    }
    showToast("操作未能完成，请稍后重试。");
  }, [transport, showToast, syncSelectionDefaults]);

  const verifyHost = useCallback(async () => {
    setGate({ state: "checking" });
    const status = await bootstrapConsoleHost();
    setGate(status);
    if (status.state === "ready") {
      try {
        const proj = await status.transport.load();
        setData(proj);
        syncSelectionDefaults(proj);
      } catch (err) {
        setGate({ state: "blocked" });
        if (isConsoleApiError(err)) showToast(err.userMessage);
      }
    }
  }, [syncSelectionDefaults, showToast]);

  useEffect(() => {
    void verifyHost();
  }, [verifyHost]);

  const activeStreams = useHostLiveSync({
    transport,
    identity,
    initialized: Boolean(data?.initialized),
    initialCursor: data?.snapshot.cursor ?? 0,
    onReconcile: refreshProjection,
  });

  const executiveChannels = data?.runtimeView
    ? deriveExecutiveModelCatalog(data.runtimeView, data.snapshot.company.allowedModels)
    : CHANNEL_CATALOG;

  const initializeCompany = useCallback(async (setup: CompanySetup): Promise<boolean> => {
    if (!transport?.initializeCompany) return false;
    try {
      const next = await transport.initializeCompany(setup);
      setData(next);
      syncSelectionDefaults(next);
      showToast("你的 PiOS 公司已经开启，直接和总经理说话吧");
      return true;
    } catch (err) {
      await handleApiError(err);
      return false;
    }
  }, [transport, syncSelectionDefaults, showToast, handleApiError]);

  const changeRuntimeSettings = useCallback(async (
    change: SettingsChange,
    successMsg?: string,
  ): Promise<RuntimeView | null> => {
    if (!transport?.changeSettings) return null;
    try {
      const next = await transport.changeSettings(change);
      setData(next);
      if (successMsg) showToast(successMsg);
      return next.runtimeView;
    } catch (err) {
      await handleApiError(err);
      return null;
    }
  }, [transport, showToast, handleApiError]);

  const updateAllowedModels = useCallback(async (models: readonly ModelRef[]): Promise<boolean> => {
    if (!transport?.updateAllowedModels || !data) return false;
    try {
      const next = await transport.updateAllowedModels(models, data.snapshot.company.rulesEpoch);
      setData(next);
      showToast("公司允许使用的模型范围已更新");
      return true;
    } catch (err) {
      await handleApiError(err);
      return false;
    }
  }, [transport, data, showToast, handleApiError]);

  const configureExecutive = useCallback(async (selection: ModelPick) => {
    if (!transport || !data) return;
    try {
      const next = await transport.dispatch({
        kind: "executive.configure",
        expectedRev: data.snapshot.executive.rev,
        selection,
      });
      setData(next);
      const { model } = findCatalogModel(executiveChannels, selection.provider, selection.model);
      const label = selection.thinking
        ? `${model.shortName}（${formatThinkingLabel(selection.thinking)}思考）`
        : model.shortName;
      showToast(`总经理已换为「${label}」，只对后面的新对话生效`);
    } catch (err) {
      await handleApiError(err);
    }
  }, [transport, data, executiveChannels, showToast, handleApiError]);

  const submitChat = useCallback(async (content: string, files: readonly string[]): Promise<boolean> => {
    if (!transport || !data) return false;
    const trimmed = content.trim();
    if (!trimmed) return false;
    const targetMission = replyMissionId
      ? data.snapshot.missions.find(m => m.id === replyMissionId) ?? null
      : null;

    const draftKey = JSON.stringify([trimmed, targetMission?.id ?? null, targetMission?.epoch ?? null, files]);
    const clientId = pendingDraftRef.current?.key === draftKey
      ? pendingDraftRef.current.clientId
      : makeClientId();
    pendingDraftRef.current = { key: draftKey, clientId };

    const attachments = files.length > 0 ? (files as unknown as readonly ArtifactId[]) : undefined;
    const msgInput = {
      clientId,
      content: trimmed,
      ...(targetMission ? { targetMissionId: targetMission.id, expectedEpoch: targetMission.epoch } : {}),
      ...(attachments ? { attachments } : {}),
    };

    try {
      const next = transport.submitMessage
        ? (await transport.submitMessage(msgInput)).projection
        : await transport.dispatch({ kind: "message.submit", message: msgInput });
      pendingDraftRef.current = null;
      setData(next);
      syncSelectionDefaults(next);
      if (targetMission) {
        setReplyMissionId(null);
        showToast("已把补充要求转给对应负责人");
      } else if (transport.mode === "demo" && /^(以后|从现在起|定条规矩|记住)/.test(trimmed)) {
        showToast("新规矩已马上生效");
      }
      return true;
    } catch (err) {
      if (isConsoleApiError(err) && err.code === "busy") {
        pendingDraftRef.current = null;
        setReplyMissionId(null);
      }
      await handleApiError(err);
      return false;
    }
  }, [transport, data, replyMissionId, syncSelectionDefaults, showToast, handleApiError]);

  const turnTopic = useCallback(async () => {
    if (!transport) return;
    try {
      setData(await transport.dispatch({ kind: "segment.turn" }));
      setReplyMissionId(null);
      showToast("已翻篇，下面开始新话题");
    } catch (err) {
      await handleApiError(err);
    }
  }, [transport, showToast, handleApiError]);

  const pauseMission = useCallback(async (missionId: MissionId) => {
    if (!transport || !data) return;
    const mission = data.snapshot.missions.find(m => m.id === missionId);
    if (!mission) return;
    try {
      const next = await transport.dispatch({ kind: "mission.pause", missionId, expectedEpoch: mission.epoch });
      setData(next);
      syncSelectionDefaults(next);
      const updated = next.snapshot.missions.find(m => m.id === missionId);
      showToast(updated?.controlState === "pausing" ? `正在安全停下「${mission.title}」…` : `已暂停「${mission.title}」`);
    } catch (err) {
      await handleApiError(err);
    }
  }, [transport, data, syncSelectionDefaults, showToast, handleApiError]);

  const resumeMission = useCallback(async (missionId: MissionId) => {
    if (!transport || !data) return;
    const mission = data.snapshot.missions.find(m => m.id === missionId);
    if (!mission) return;
    try {
      setData(await transport.dispatch({ kind: "mission.resume", missionId, expectedEpoch: mission.epoch }));
      showToast(`已恢复「${mission.title}」`);
    } catch (err) {
      await handleApiError(err);
    }
  }, [transport, data, showToast, handleApiError]);

  const cancelMission = useCallback(async (missionId: MissionId) => {
    if (!transport?.cancelMission || !data) return;
    const mission = data.snapshot.missions.find(m => m.id === missionId);
    if (!mission) return;
    try {
      const next = await transport.cancelMission(missionId, mission.epoch);
      setData(next);
      syncSelectionDefaults(next);
      showToast(`已取消「${mission.title}」`);
    } catch (err) {
      await handleApiError(err);
    }
  }, [transport, data, syncSelectionDefaults, showToast, handleApiError]);

  const confirmEffects = useCallback(async (missionId: MissionId, runId: RunId, expectedEpoch: number, note: string) => {
    if (!transport?.confirmEffects || !note.trim()) return;
    try {
      setData(await transport.confirmEffects(missionId, runId, expectedEpoch, note.trim()));
      showToast("已记下你的核实结果，现在可以决定继续做或取消这件事");
    } catch (err) {
      await handleApiError(err);
    }
  }, [transport, showToast, handleApiError]);

  const respondApproval = useCallback(async (approvalId: ApprovalId, approve: boolean, answer?: string) => {
    if (!transport || !data) return;
    const card = data.approvals.find(w => w.id === approvalId);
    if (!card) return;
    try {
      const isQuestionAnswer = card.kind === "question" && approve;
      if (isQuestionAnswer && !answer?.trim()) {
        showToast("请先输入你的回答再发送");
        return;
      }
      const next = await transport.dispatch({
        kind: "decision.respond",
        response: isQuestionAnswer
          ? {
              id: approvalId, expectedEpoch: card.missionEpoch, targetRev: card.targetRev,
              actionDigest: card.actionDigest, decision: "answer", answer: answer!.trim(),
            }
          : {
              id: approvalId, expectedEpoch: card.missionEpoch, targetRev: card.targetRev,
              actionDigest: card.actionDigest, decision: approve ? "approve" : "reject",
            },
      });
      setData(next);
      showToast(isQuestionAnswer ? "已把你的回答转给团队" : (approve ? "已允许这一次" : "已按你的意思拒绝"));
    } catch (err) {
      await handleApiError(err);
    }
  }, [transport, data, showToast, handleApiError]);

  const acceptArtifact = useCallback(async (id: ArtifactId, note: string) => {
    if (!transport?.acceptArtifact) return;
    try {
      setData(await transport.acceptArtifact(id, note.trim() || "老板已确认验收"));
      showToast("已记下你的验收确认");
    } catch (err) {
      await handleApiError(err);
    }
  }, [transport, showToast, handleApiError]);

  const exportArtifact = useCallback(async (id: ArtifactId, title: string, mediaType: string) => {
    if (!transport) return;
    if (transport.mode === "demo" || !transport.exportArtifact) {
      showToast(`已导出 ${title} 到本地下载文件夹`);
      return;
    }
    try {
      const file = await transport.exportArtifact(id);
      triggerBase64Download(title, mediaType, file.data);
      showToast(`已导出 ${title}`);
    } catch (err) {
      await handleApiError(err);
    }
  }, [transport, showToast, handleApiError]);

  const pauseAll = useCallback(async () => {
    if (!transport) return;
    try {
      setData(await transport.pauseAll());
      setModal(null);
      showToast("已发出全部暂停指令");
    } catch (err) {
      await handleApiError(err);
    }
  }, [transport, showToast, handleApiError]);

  const resumeAll = useCallback(async () => {
    if (!transport) return;
    try {
      setData(await transport.resumeAll());
      showToast("已恢复全部工作");
    } catch (err) {
      await handleApiError(err);
    }
  }, [transport, showToast, handleApiError]);

  const demoActions = useDemoActions({
    transport, data, executiveChannels, setData, setSelectedRoleId, setSelectedArtifactId,
    setFileShowDiff, setModal, setExampleMenuOpen, setReplyMissionId, setView,
    syncSelectionDefaults, showToast,
  });

  return {
    gate, data, activeStreams, executiveChannels,
    view, setView, settingsOpen, setSettingsOpen, settingsTab, setSettingsTab,
    drawerOpen, setDrawerOpen, exampleMenuOpen, setExampleMenuOpen,
    selectedRoleId, setSelectedRoleId, selectedArtifactId, setSelectedArtifactId,
    fileShowDiff, setFileShowDiff, mobileDetailOpen, setMobileDetailOpen,
    replyMissionId, setReplyMissionId, modal, setModal,
    themePref, resolvedTheme, setTheme, toggleLightDark,
    toastMsg, showToast, dismissToast, verifyHost, refreshProjection,
    initializeCompany, changeRuntimeSettings, updateAllowedModels,
    configureExecutive, submitChat, turnTopic, pauseMission, resumeMission, cancelMission, confirmEffects,
    respondApproval, acceptArtifact, exportArtifact, pauseAll, resumeAll,
    ...demoActions,
  };
}
