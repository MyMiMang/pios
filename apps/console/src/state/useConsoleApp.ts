import { useCallback, useEffect, useRef, useState } from "react";
import type {
  ApprovalId, ArtifactId, CompanyEventEnvelope, CompanySetup, DepartmentId, MissionId, ModelPick,
  ModelRef, RoleId, RunId, RuntimeView, SettingsChange, ToolSwitches,
} from "@pios/contracts";
import { CHANNEL_CATALOG, deriveExecutiveModelCatalog, findCatalogModel, formatThinkingLabel } from "../api/catalog.ts";
import { bootstrapConsoleHost } from "../api/client.ts";
import { isConsoleApiError } from "../api/ipc-errors.ts";
import { formatToolSwitchName } from "../api/tools-format.ts";
import type {
  ConsoleProjection, HostGateStatus, NavView, SettingsTab, ThemePref,
} from "../api/types.ts";
import {
  makeClientId, readThemePref, resolveTheme, triggerBase64Download, writeThemeToDom,
} from "./console-helpers.ts";
import { useDemoActions } from "./useDemoActions.ts";
import { isLearningTriggerEvent, useHostLiveSync } from "./useHostLiveSync.ts";
import { useLearningActions } from "./useLearningActions.ts";
import { useModelWorkbenchActions } from "./useModelWorkbenchActions.ts";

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
  const [policySavingKey, setPolicySavingKey] = useState<keyof ToolSwitches | null>(null);
  const [browserBusyRunId, setBrowserBusyRunId] = useState<RunId | null>(null);
  const [browserReleaseNotice, setBrowserReleaseNotice] = useState<{
    readonly roleId: RoleId;
    readonly text: string;
  } | null>(null);
  const [revisingBusy, setRevisingBusy] = useState(false);
  const [memorySyncSeq, setMemorySyncSeq] = useState(0);

  const toastTimerRef = useRef<number | null>(null);
  const pendingDraftRef = useRef<{ readonly key: string; readonly clientId: string } | null>(null);
  const pendingReviseRef = useRef<{ readonly key: string; readonly clientId: string } | null>(null);

  const showToast = useCallback((msg: string) => {
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    setToastMsg(msg);
    toastTimerRef.current = window.setTimeout(() => {
      setToastMsg(null);
      toastTimerRef.current = null;
    }, 3600);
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
    const allSpecs = proj.snapshot.departments.flatMap(d => d.specialists);
    const awaitingSp = allSpecs.find(sp => proj.scenes[sp.id]?.awaitingTakeover);
    const firstSp = awaitingSp ?? allSpecs[0];
    setSelectedRoleId(prev => (prev && proj.scenes[prev] ? prev : (firstSp ? firstSp.id : null)));
    const firstArt = proj.artifacts[0] ?? proj.snapshot.recent[0];
    setSelectedArtifactId(prev =>
      prev && proj.artifacts.some(a => a.id === prev) ? prev : (firstArt ? firstArt.id : null),
    );
  }, []);

  const transport = gate.state === "ready" ? gate.transport : null;
  const identity = gate.state === "ready" ? gate.identity : null;

  const refreshProjection = useCallback(async (events?: readonly CompanyEventEnvelope[]): Promise<number> => {
    if (!transport) return 0;
    const proj = await transport.load();
    setData(proj);
    syncSelectionDefaults(proj);
    if (events?.some(isLearningTriggerEvent)) {
      setMemorySyncSeq(n => n + 1);
    }
    return proj.snapshot.cursor;
  }, [transport, syncSelectionDefaults]);

  const refreshScenes = useCallback(async () => {
    if (!transport) return;
    try {
      const proj = transport.refreshScenes ? await transport.refreshScenes() : await transport.load();
      setData(proj);
      syncSelectionDefaults(proj);
    } catch {
      // Keep current view if transient scene refresh fails.
    }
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

  const cliChangedHandlerRef = useRef<() => Promise<void>>(async () => {});

  const activeStreams = useHostLiveSync({
    transport,
    identity,
    initialized: Boolean(data?.initialized),
    initialCursor: data?.snapshot.cursor ?? 0,
    onReconcile: refreshProjection,
    onCliChanged: () => cliChangedHandlerRef.current(),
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
      syncSelectionDefaults(next);
      showToast(isQuestionAnswer ? "已把你的回答转给团队" : (approve ? "已允许这一次" : "已按你的意思拒绝"));
    } catch (err) {
      await handleApiError(err);
    }
  }, [transport, data, syncSelectionDefaults, showToast, handleApiError]);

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

  const toggleToolPolicySwitch = useCallback(async (key: keyof ToolSwitches) => {
    if (!transport || !data) return;
    if (transport.mode === "demo" || !transport.setToolPolicy) {
      await demoActions.toggleSetting(key);
      return;
    }
    const policy = data.toolPolicy;
    if (!policy) {
      await refreshProjection();
      showToast("正在同步工具设置，请稍后再试");
      return;
    }
    const nextVal = !policy[key];
    setPolicySavingKey(key);
    try {
      const next = await transport.setToolPolicy(policy.rev, { [key]: nextVal });
      setData(next);
      syncSelectionDefaults(next);
      const label = formatToolSwitchName(key);
      showToast(nextVal ? `已开启「${label}」` : `已关闭「${label}」，相关任务与确认已同步更新`);
    } catch (err) {
      await handleApiError(err);
    } finally {
      setPolicySavingKey(null);
    }
  }, [transport, data, demoActions, refreshProjection, syncSelectionDefaults, showToast, handleApiError]);

  const takeoverHostBrowser = useCallback(async (roleId: RoleId) => {
    if (!transport?.takeoverBrowser || !data) return;
    const worker = data.scenes[roleId]?.liveWorker;
    if (!worker) {
      await refreshScenes();
      return;
    }
    setBrowserBusyRunId(worker.runId);
    setBrowserReleaseNotice(prev => (prev?.roleId === roleId ? null : prev));
    try {
      const res = await transport.takeoverBrowser(worker.runId, worker.missionId, worker.missionEpoch);
      setData(res.projection);
      syncSelectionDefaults(res.projection);
      if (res.session.state === "human_control") {
        showToast("现在由你亲自操作独立网页，完成后点「交回给它继续」");
      } else {
        showToast("已同步独立浏览器最新状态");
      }
    } catch (err) {
      await handleApiError(err);
    } finally {
      setBrowserBusyRunId(null);
    }
  }, [transport, data, refreshScenes, syncSelectionDefaults, showToast, handleApiError]);

  const releaseHostBrowser = useCallback(async (roleId: RoleId) => {
    if (!transport?.releaseBrowser || !data) return;
    const worker = data.scenes[roleId]?.liveWorker;
    if (!worker) {
      await refreshScenes();
      return;
    }
    setBrowserBusyRunId(worker.runId);
    try {
      const res = await transport.releaseBrowser(worker.runId, worker.missionId, worker.missionEpoch);
      setBrowserReleaseNotice(null);
      setData(res.projection);
      syncSelectionDefaults(res.projection);
      showToast("已交回给员工继续推进，并收到最新页面摘要");
    } catch (err) {
      if (isConsoleApiError(err) && err.code === "conflict") {
        setBrowserReleaseNotice({
          roleId,
          text: "页面上的验证或登录还没完成，完成后再点交回。",
        });
      }
      await handleApiError(err);
    } finally {
      setBrowserBusyRunId(null);
    }
  }, [transport, data, refreshScenes, syncSelectionDefaults, showToast, handleApiError]);

  const requestRevision = useCallback(async (artifactId: ArtifactId, instructions: string): Promise<boolean> => {
    if (!transport) return false;
    if (transport.mode === "demo" || !transport.requestArtifactRevision) {
      await demoActions.reviseFile(artifactId, instructions);
      return true;
    }
    const trimmed = instructions.trim();
    if (!trimmed) {
      showToast("请先写明想怎么修改这份文件");
      return false;
    }
    const draftKey = JSON.stringify([artifactId, trimmed]);
    const clientId = pendingReviseRef.current?.key === draftKey
      ? pendingReviseRef.current.clientId
      : makeClientId();
    pendingReviseRef.current = { key: draftKey, clientId };

    setRevisingBusy(true);
    try {
      const res = await transport.requestArtifactRevision(artifactId, clientId, trimmed);
      pendingReviseRef.current = null;
      setData(res.projection);
      syncSelectionDefaults(res.projection);
      setModal(null);
      setMobileDetailOpen(false);
      setView("chat");
      showToast("已交给总经理另开项目安排部门按新要求改一版，原版仍完整保留随时可导出");
      return true;
    } catch (err) {
      if (isConsoleApiError(err) && (err.code === "conflict" || err.code === "bad_request")) {
        pendingReviseRef.current = null;
      }
      await handleApiError(err);
      return false;
    } finally {
      setRevisingBusy(false);
    }
  }, [transport, demoActions, syncSelectionDefaults, showToast, handleApiError]);

  const bumpMemorySync = useCallback(() => {
    setMemorySyncSeq(n => n + 1);
  }, []);

  const learning = useLearningActions({
    transport, data, setData, syncSelectionDefaults, showToast, handleApiError, bumpMemorySync,
  });

  const modelWorkbench = useModelWorkbenchActions({
    transport, data, setData, changeRuntimeSettings, updateAllowedModels, showToast, handleApiError,
  });
  cliChangedHandlerRef.current = modelWorkbench.handleCliChanged;

  return {
    gate, data, activeStreams, executiveChannels, memorySyncSeq, learning, modelWorkbench,
    view, setView, settingsOpen, setSettingsOpen, settingsTab, setSettingsTab,
    drawerOpen, setDrawerOpen, exampleMenuOpen, setExampleMenuOpen,
    selectedRoleId, setSelectedRoleId, selectedArtifactId, setSelectedArtifactId,
    fileShowDiff, setFileShowDiff, mobileDetailOpen, setMobileDetailOpen,
    replyMissionId, setReplyMissionId, modal, setModal,
    themePref, resolvedTheme, setTheme, toggleLightDark,
    toastMsg, showToast, dismissToast, verifyHost, refreshProjection, refreshScenes,
    policySavingKey, browserBusyRunId, browserReleaseNotice, revisingBusy,
    initializeCompany, changeRuntimeSettings, updateAllowedModels,
    configureExecutive, submitChat, turnTopic, pauseMission, resumeMission, cancelMission, confirmEffects,
    respondApproval, acceptArtifact, exportArtifact, pauseAll, resumeAll,
    toggleToolPolicySwitch, takeoverHostBrowser, releaseHostBrowser, requestRevision,
    ...demoActions,
  };
}
