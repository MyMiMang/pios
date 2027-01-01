import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  ApprovalId, ArtifactId, CompanySetup, DepartmentId, MissionId, ModelPick, ModelRef,
  RoleId, RunId, RuntimeView, SegmentId, SettingsChange,
} from "@pios/contracts";
import { CHANNEL_CATALOG, deriveExecutiveModelCatalog, findCatalogModel, formatThinkingLabel } from "../api/catalog.ts";
import { bootstrapConsoleHost } from "../api/client.ts";
import { isConsoleApiError, parseRawInvokeError } from "../api/ipc-errors.ts";
import { saveBase64File } from "../api/native-bridge.ts";
import type { RemoteWebInfo } from "../api/remote-web-client.ts";
import { isLifecycleExpectingRestart, shouldSuppressStartupGateBlocked } from "../api/system-lifecycle-format.ts";
export { shouldSuppressStartupGateBlocked };
import type { TeamProvisionDraft } from "../api/team-templates.ts";
import type { ConsoleProjection, HostGateStatus, NavView, SettingsTab, ThemePref } from "../api/types.ts";
import { scrollToSettingsAnchor, type ActiveHostActionsByRun } from "../api/voice-control.ts";
import { makeClientId, readThemePref, resolveTheme, writeThemeToDom } from "./console-helpers.ts";
import { useCoordinationState } from "./useCoordinationState.ts";
import { useDemoActions } from "./useDemoActions.ts";
import { useDesktopActions } from "./useDesktopActions.ts";
import { useHeadDecisionActions } from "./useHeadDecisionActions.ts";
import { useHindsightActions } from "./useHindsightActions.ts";
import { useHostLiveSync, useSystemLifecycleGuard } from "./useHostLiveSync.ts";
import { useLearningActions } from "./useLearningActions.ts";
import { useModelWorkbenchActions } from "./useModelWorkbenchActions.ts";
import { useOptimisticChat } from "./useOptimisticChat.ts";
import { usePermissionsActions } from "./usePermissionsActions.ts";
import { usePhase3Actions } from "./usePhase3Actions.ts";
import { usePiSessionActions } from "./usePiSessionActions.ts";
import { usePiSettingsActions } from "./usePiSettingsActions.ts";
import { useResyncHandlers } from "./useResyncHandlers.ts";
import { useStageCards } from "./useStageCards.ts";
import { useToolsAdminActions } from "./useToolsAdminActions.ts";
import { useVoiceWakeAndHotkey } from "./useVoiceWakeAndHotkey.ts";

export type ActiveModal =
  | null
  | { readonly kind: "createDept"; readonly initialDraft?: TeamProvisionDraft }
  | { readonly kind: "editDept"; readonly departmentId: DepartmentId }
  | { readonly kind: "hire"; readonly departmentId: DepartmentId }
  | { readonly kind: "editRole"; readonly roleId: RoleId }
  | { readonly kind: "retireRole"; readonly roleId: RoleId }
  | { readonly kind: "archiveDept"; readonly departmentId: DepartmentId }
  | { readonly kind: "renameTopic"; readonly segmentId: SegmentId; readonly currentTitle: string }
  | { readonly kind: "deleteTopic"; readonly segmentId: SegmentId; readonly title: string }
  | { readonly kind: "revise"; readonly artifactId: ArtifactId }
  | { readonly kind: "cancelMission"; readonly missionId: MissionId; readonly expectedEpoch: number; readonly title: string }
  | { readonly kind: "pauseAll" };

export function useConsoleApp() {
  const [gate, setGate] = useState<HostGateStatus>({ state: "checking" });
  const [data, setData] = useState<ConsoleProjection | null>(null);
  const [view, setView] = useState<NavView>("chat");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("general");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [exampleMenuOpen, setExampleMenuOpen] = useState(false);
  const [selectedRoleId, setSelectedRoleId] = useState<RoleId | null>(null);
  const [selectedArtifactId, setSelectedArtifactId] = useState<ArtifactId | null>(null);
  const [filesTab, setFilesTab] = useState<"artifacts" | "imports">("artifacts");
  const [selectedImportId, setSelectedImportId] = useState<string | null>(null);
  const [fileShowDiff, setFileShowDiff] = useState(false);
  const [mobileDetailOpen, setMobileDetailOpen] = useState(false);
  const [replyMissionId, setReplyMissionId] = useState<MissionId | null>(null);
  const [modal, setModal] = useState<ActiveModal>(null);
  const [themePref, setThemePref] = useState<ThemePref>(() => readThemePref());
  const [resolvedTheme, setResolvedTheme] = useState<"light" | "dark">(() => resolveTheme(readThemePref()));
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [revisingBusy, setRevisingBusy] = useState(false);
  const [memorySyncSeq, setMemorySyncSeq] = useState(0);
  const [activeHostActions, setActiveHostActions] = useState<ActiveHostActionsByRun>({});

  const toastTimerRef = useRef<number | null>(null);
  const pendingReviseRef = useRef<{ readonly key: string; readonly clientId: string } | null>(null);

  const showToast = useCallback((msg: string) => {
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    setToastMsg(msg);
    toastTimerRef.current = window.setTimeout(() => { setToastMsg(null); toastTimerRef.current = null; }, 3600);
  }, []);

  const dismissToast = useCallback(() => {
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = null;
    setToastMsg(null);
  }, []);

  const setTheme = useCallback((pref: ThemePref) => { setThemePref(pref); setResolvedTheme(writeThemeToDom(pref)); }, []);
  const toggleLightDark = useCallback(() => setTheme(resolvedTheme === "dark" ? "light" : "dark"), [resolvedTheme, setTheme]);

  useEffect(() => {
    if (!window.matchMedia) return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => { if (readThemePref() === "system") setResolvedTheme(writeThemeToDom("system")); };
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  const syncSelectionDefaults = useCallback((proj: ConsoleProjection) => {
    const activeDepts = proj.snapshot.departments.filter(d => d.lifecycle !== "archived");
    const allRoles = proj.snapshot.departments.flatMap(d => [d.head, ...d.specialists]);
    const activeSpecs = activeDepts.flatMap(d => d.specialists.filter(s => s.status === "active"));
    const awaitingSp = activeSpecs.find(sp => proj.scenes[sp.id]?.awaitingTakeover);
    const defaultRole = awaitingSp ?? activeSpecs[0] ?? activeDepts[0]?.head ?? allRoles[0] ?? null;
    setSelectedRoleId(prev => (prev && allRoles.some(r => r.id === prev) ? prev : (defaultRole?.id ?? null)));
    const firstArt = proj.artifacts[0] ?? proj.snapshot.recent[0];
    setSelectedArtifactId(prev => (prev && proj.artifacts.some(a => a.id === prev) ? prev : (firstArt ? firstArt.id : null)));
    const firstImp = proj.importedFiles[0];
    setSelectedImportId(prev => (prev && proj.importedFiles.some(f => f.id === prev) ? prev : (firstImp ? firstImp.id : null)));
  }, []);

  const transport = gate.state === "ready" ? gate.transport : null;
  const identity = gate.state === "ready" ? gate.identity : null;

  const resync = useResyncHandlers({ transport, setData, syncSelectionDefaults, setMemorySyncSeq, showToast });
  const { refreshProjection, refreshScenes, handleApiError } = resync;
  const hasDataRef = useRef(false); hasDataRef.current = Boolean(data);
  const verifySeqRef = useRef(0);
  const lifecycle = useSystemLifecycleGuard({ transport, machine: resync.liveSyncMachine, showToast, startupRecovering: gate.state === "checking" && Boolean(gate.recoveringRestart) });

  const handleRemoteAuthLost = useCallback((info: RemoteWebInfo) => {
    verifySeqRef.current += 1; setData(null); setSettingsOpen(false);
    setGate({
      state: "remote_pair",
      remoteInfo: { ...info, authenticated: false, deviceName: null },
      reason: "当前远程会话已退出或已失效，请重新输入配对码连接。",
    });
  }, []);

  const verifyHost = useCallback(async (manual = true) => {
    const seq = ++verifySeqRef.current;
    if (manual) lifecycle.resetStartupRetry(true);
    if (!hasDataRef.current) setGate({ state: "checking" });
    const deferIfRestarting = (code: Parameters<typeof lifecycle.handleStartupFailure>[0], retryMs?: number): boolean => {
      if (!lifecycle.handleStartupFailure(code, retryMs, hasDataRef.current, () => void verifyHostRef.current(false))) return false;
      if (!hasDataRef.current) setGate({ state: "checking", recoveringRestart: true });
      return true;
    };
    const status = await bootstrapConsoleHost({ onRemoteUnauthorized: handleRemoteAuthLost });
    if (seq !== verifySeqRef.current) return;
    if (status.state === "blocked" && deferIfRestarting(status.errorCode, status.retryAfterMs)) return;
    setGate(status);
    if (status.state === "ready") {
      try {
        const proj = await status.transport.load();
        if (seq !== verifySeqRef.current) return;
        lifecycle.resetStartupRetry(false); setData(proj); syncSelectionDefaults(proj); void lifecycle.refreshLifecycle(status.transport);
      } catch (err) {
        if (seq !== verifySeqRef.current) return;
        if (status.remoteSession && isConsoleApiError(err) && err.code === "unauthorized") return;
        const errCode = isConsoleApiError(err) ? err.code : parseRawInvokeError(err).code;
        if (deferIfRestarting(errCode, isConsoleApiError(err) ? err.retryAfterMs : undefined)) return;
        setGate({ state: "blocked", errorCode: errCode });
        if (isConsoleApiError(err)) showToast(err.userMessage);
      }
    }
  }, [handleRemoteAuthLost, syncSelectionDefaults, showToast, lifecycle.handleStartupFailure, lifecycle.refreshLifecycle, lifecycle.resetStartupRetry]);
  const verifyHostRef = useRef(verifyHost); verifyHostRef.current = verifyHost;
  useEffect(() => { void verifyHostRef.current(false); return () => { verifySeqRef.current += 1; }; }, []);
  useEffect(() => { if (settingsOpen && settingsTab === "about") void lifecycle.refreshLifecycle(); }, [settingsOpen, settingsTab, lifecycle.refreshLifecycle]);

  const missionSignature = useMemo(
    () => (data?.snapshot.missions ?? []).map(m => `${m.id}:${m.controlState}:${m.epoch}`).join("|"),
    [data?.snapshot.missions],
  );
  const coordination = useCoordinationState({
    transport, initialized: Boolean(data?.initialized), segmentId: data?.snapshot.company.segmentId ?? null,
    missionSignature, showToast, handleApiError, onRefreshProjection: async () => { await refreshProjection(); },
  });
  const permissions = usePermissionsActions({
    transport: data?.initialized ? transport : null, identity, showToast,
    onApplied: async isCurrent => { if (transport?.mode === "host") await refreshProjection(undefined, isCurrent); },
  });
  const desktop = useDesktopActions(data?.initialized ? transport : null, identity, permissions.refresh);
  const stageCards = useStageCards(transport, Boolean(data?.initialized), data?.snapshot.company.segmentId ?? null);

  const activeStreams = useHostLiveSync({
    transport, identity, initialized: Boolean(data?.initialized), initialCursor: data?.snapshot.cursor ?? 0,
    hasActiveMissions: Boolean(data?.snapshot.missions.some(m => m.controlState === "active" || m.controlState === "pausing")),
    machine: resync.liveSyncMachine, onReconcile: refreshProjection,
    onIncrementalRecover: resync.handleIncrementalRecover, onFullResync: resync.handleFullResync,
    onRefreshHeartbeats: refreshScenes, onCliChanged: resync.onCliChanged, onDriverChanged: resync.onDriverChanged,
    onRuntimeChanged: resync.onRuntimeChanged, onHindsightChanged: resync.onHindsightChanged,
    onVoiceAsrChanged: resync.onVoiceAsrChanged, onVoiceTtsChanged: resync.onVoiceTtsChanged,
    onVoiceKwsChanged: resync.onVoiceKwsChanged, onDesktopChanged: desktop.handleChanged,
    onPermissionsChanged: permissions.handleChanged, onChatApproval: resync.onChatApproval,
    onToolTrace: coordination.handleToolTrace, onWorkProgress: coordination.handleWorkProgress,
    onStageCard: stageCards.handleStageCardFrame, onHostActionsChange: setActiveHostActions,
    onSystemLifecycle: lifecycle.applyLifecycle, onSystemLifecycleRefresh: lifecycle.refreshLifecycle,
  });

  const currentSegmentId = data?.snapshot.company.segmentId ?? null;
  useEffect(() => {
    setActiveHostActions(prev => (Object.keys(prev).length === 0 ? prev : {}));
  }, [currentSegmentId]);

  const executiveChannels = data?.runtimeView
    ? deriveExecutiveModelCatalog(data.runtimeView, data.snapshot.company.allowedModels)
    : CHANNEL_CATALOG;

  const initializeCompany = useCallback(async (setup: CompanySetup): Promise<boolean> => {
    if (!transport?.initializeCompany) return false;
    try {
      const next = await transport.initializeCompany(setup);
      setData(next); syncSelectionDefaults(next); showToast("派司已准备就绪，直接聊天吧");
      return true;
    } catch (err) { await handleApiError(err); return false; }
  }, [transport, syncSelectionDefaults, showToast, handleApiError]);

  const changeRuntimeSettings = useCallback(async (
    change: SettingsChange, successMsg?: string,
  ): Promise<RuntimeView | null> => {
    if (!transport?.changeSettings) return null;
    try {
      const next = await transport.changeSettings(change);
      setData(next); if (successMsg) showToast(successMsg);
      return next.runtimeView;
    } catch (err) { await handleApiError(err); return null; }
  }, [transport, showToast, handleApiError]);

  const updateAllowedModels = useCallback(async (models: readonly ModelRef[]): Promise<boolean> => {
    if (!transport?.updateAllowedModels || !data) return false;
    try {
      setData(await transport.updateAllowedModels(models, data.snapshot.company.rulesEpoch));
      showToast("已启用模型范围已更新");
      return true;
    } catch (err) { await handleApiError(err); return false; }
  }, [transport, data, showToast, handleApiError]);

  const configureExecutive = useCallback(async (selection: ModelPick) => {
    if (!transport || !data) return;
    try {
      setData(await transport.dispatch({ kind: "executive.configure", expectedRev: data.snapshot.executive.rev, selection }));
      const { model } = findCatalogModel(executiveChannels, selection.provider, selection.model);
      const label = selection.thinking ? `${model.shortName}（${formatThinkingLabel(selection.thinking)}思考）` : model.shortName;
      showToast(`派司已换为「${label}」，只对后面的新对话生效`);
    } catch (err) { await handleApiError(err); }
  }, [transport, data, executiveChannels, showToast, handleApiError]);

  const isRestartingLifecycle = isLifecycleExpectingRestart(lifecycle.effectiveLifecycle);
  const optimisticChat = useOptimisticChat({ transport, data, replyMissionId, setReplyMissionId, setData, syncSelectionDefaults, showToast, onRefreshSegments: resync.onRefreshSegments, liveSyncMachine: resync.liveSyncMachine, isRestarting: isRestartingLifecycle });
  const submitChat = optimisticChat.submitChat;

  const turnTopic = useCallback(async () => {
    if (!transport) return;
    try {
      setData(await transport.dispatch({ kind: "segment.turn" }));
      setReplyMissionId(null); optimisticChat.clearPendingRetry();
      void resync.onRefreshSegments();
      showToast("已翻篇，下面开始新话题");
    } catch (err) { await handleApiError(err); }
  }, [transport, optimisticChat.clearPendingRetry, resync.onRefreshSegments, showToast, handleApiError]);

  const pauseMission = useCallback(async (missionId: MissionId) => {
    const mission = data?.snapshot.missions.find(m => m.id === missionId);
    if (!transport || !mission) return;
    try {
      const next = await transport.dispatch({ kind: "mission.pause", missionId, expectedEpoch: mission.epoch });
      setData(next); syncSelectionDefaults(next);
      const updated = next.snapshot.missions.find(m => m.id === missionId);
      showToast(updated?.controlState === "pausing" ? `正在安全停下「${mission.title}」…` : `已暂停「${mission.title}」`);
    } catch (err) { await handleApiError(err); }
  }, [transport, data, syncSelectionDefaults, showToast, handleApiError]);

  const resumeMission = useCallback(async (missionId: MissionId) => {
    const mission = data?.snapshot.missions.find(m => m.id === missionId);
    if (!transport || !mission) return;
    try {
      const next = await transport.dispatch({ kind: "mission.resume", missionId, expectedEpoch: mission.epoch });
      setData(next);
      const queued = next.snapshot.missionQueue?.[missionId];
      showToast(queued
        ? `同仓有项目执行中，「${mission.title}」已排在第 ${queued.position} 位，前单完成后会自动接力`
        : `已恢复「${mission.title}」`);
    } catch (err) { await handleApiError(err); }
  }, [transport, data, showToast, handleApiError]);

  const requestCancelMission = useCallback((missionId: MissionId) => {
    const mission = data?.snapshot.missions.find(m => m.id === missionId);
    if (mission?.controlState !== "paused") return;
    setModal({ kind: "cancelMission", missionId, expectedEpoch: mission.epoch, title: mission.title });
  }, [data]);

  const cancelMission = useCallback(async (missionId: MissionId) => {
    const mission = data?.snapshot.missions.find(m => m.id === missionId);
    if (modal?.kind !== "cancelMission" || modal.missionId !== missionId || !transport?.cancelMission) return;
    if (mission?.epoch !== modal.expectedEpoch) { setModal(null); showToast("项目状态已变化，请重新确认取消"); return; }
    setModal(null);
    try {
      const next = await transport.cancelMission(missionId, modal.expectedEpoch);
      setData(next); syncSelectionDefaults(next);
      showToast(`已取消整个项目「${mission.title}」，可在项目列表中申请恢复`);
    } catch (err) { await handleApiError(err); }
  }, [transport, data, modal, syncSelectionDefaults, showToast, handleApiError]);

  const restoreMission = useCallback(async (missionId: MissionId, note?: string) => {
    const mission = data?.snapshot.missions.find(m => m.id === missionId)
      ?? data?.snapshot.completedMissions?.find(m => m.id === missionId)
      ?? data?.completedMissionTrees?.[missionId]?.root;
    if (!transport?.restoreMission || mission?.controlState !== "cancelled") return;
    if (data?.unresolvedEffects.some(u => u.missionId === missionId)) { showToast("请先核实未确认的外部操作结果"); return; }
    try {
      const next = await transport.restoreMission(missionId, mission.epoch, note);
      setData(next); syncSelectionDefaults(next);
      const queued = next.snapshot.missionQueue?.[missionId];
      showToast(queued
        ? `已恢复「${mission.title}」，同仓有项目在前，已排在第 ${queued.position} 位等待自动接力`
        : `已恢复项目「${mission.title}」，系统正在重新衔接推进`);
    } catch (err) { await handleApiError(err); }
  }, [transport, data, syncSelectionDefaults, showToast, handleApiError]);

  const confirmEffects = useCallback(async (missionId: MissionId, runId: RunId, expectedEpoch: number, note: string) => {
    if (!transport?.confirmEffects || !note.trim()) return;
    try {
      setData(await transport.confirmEffects(missionId, runId, expectedEpoch, note.trim()));
      showToast("已记下你的核实结果，现在可以决定继续做或取消这件事");
    } catch (err) { await handleApiError(err); }
  }, [transport, showToast, handleApiError]);

  const respondApproval = useCallback(async (approvalId: ApprovalId, approve: boolean, answer?: string, trustScope?: "once" | "mission") => {
    const card = data?.approvals.find(w => w.id === approvalId);
    if (!transport || !card) return;
    try {
      const isQuestionAnswer = card.kind === "question" && approve;
      if (isQuestionAnswer && !answer?.trim()) { showToast("请先输入你的回答再发送"); return; }
      const useMissionTrust = approve && !isQuestionAnswer && trustScope === "mission";
      const next = await transport.dispatch({
        kind: "decision.respond",
        response: isQuestionAnswer
          ? { id: approvalId, expectedEpoch: card.missionEpoch, targetRev: card.targetRev, actionDigest: card.actionDigest, decision: "answer", answer: answer!.trim() }
          : { id: approvalId, expectedEpoch: card.missionEpoch, targetRev: card.targetRev, actionDigest: card.actionDigest, decision: approve ? "approve" : "reject" },
        ...(useMissionTrust ? { trustScope: "mission" as const } : {}),
      });
      setData(next); syncSelectionDefaults(next); void resync.onApprovalGrants();
      showToast(isQuestionAnswer ? "已把你的回答转给团队" : (useMissionTrust ? "已允许，本项目内同类安全操作将自动放行（随时可收回）" : (approve ? "已允许这一次" : "已按你的意思拒绝")));
    } catch (err) { await handleApiError(err); }
  }, [transport, data, syncSelectionDefaults, resync.onApprovalGrants, showToast, handleApiError]);

  const acceptArtifact = useCallback(async (id: ArtifactId, note: string) => {
    if (!transport?.acceptArtifact) return;
    try { setData(await transport.acceptArtifact(id, note.trim() || "已确认验收")); showToast("已记下你的验收确认"); }
    catch (err) { await handleApiError(err); }
  }, [transport, showToast, handleApiError]);

  const exportArtifact = useCallback(async (id: ArtifactId, title: string, mediaType: string) => {
    if (!transport) return;
    if (transport.mode === "demo" || !transport.exportArtifact) { showToast(`已导出 ${title} 到本地下载文件夹`); return; }
    try {
      const file = await transport.exportArtifact(id);
      const res = await saveBase64File(title, mediaType, file.data);
      if (res.saved) showToast(res.path ? `已导出到 ${res.path}` : `已导出 ${title}`);
      else if (!res.cancelled) showToast(`导出 ${title} 失败，请稍后重试`);
    } catch (err) { await handleApiError(err); }
  }, [transport, showToast, handleApiError]);

  const pauseAll = useCallback(async () => {
    if (!transport) return;
    try { setData(await transport.pauseAll()); setModal(null); showToast("已发出全部暂停指令"); }
    catch (err) { await handleApiError(err); }
  }, [transport, showToast, handleApiError]);

  const resumeAll = useCallback(async () => {
    if (!transport) return;
    try {
      const next = await transport.resumeAll();
      setData(next);
      showToast(Object.keys(next.snapshot.missionQueue ?? {}).length > 0
        ? "已恢复工作，同仓其余项目已自动按序排队接力"
        : "已恢复全部工作");
    } catch (err) { await handleApiError(err); }
  }, [transport, showToast, handleApiError]);

  const demoActions = useDemoActions({
    transport, data, executiveChannels, setData, setSelectedRoleId, setSelectedArtifactId,
    setFileShowDiff, setModal, setExampleMenuOpen, setReplyMissionId, setView, syncSelectionDefaults, showToast,
  });

  const requestRevision = useCallback(async (artifactId: ArtifactId, instructions: string): Promise<boolean> => {
    if (!transport) return false;
    if (transport.mode === "demo" || !transport.requestArtifactRevision) { await demoActions.reviseFile(artifactId, instructions); return true; }
    const trimmed = instructions.trim();
    if (!trimmed) { showToast("请先写明想怎么修改这份文件"); return false; }
    const draftKey = JSON.stringify([artifactId, trimmed]);
    const clientId = pendingReviseRef.current?.key === draftKey ? pendingReviseRef.current.clientId : makeClientId();
    pendingReviseRef.current = { key: draftKey, clientId };
    setRevisingBusy(true);
    try {
      const res = await transport.requestArtifactRevision(artifactId, clientId, trimmed);
      pendingReviseRef.current = null;
      setData(res.projection); syncSelectionDefaults(res.projection); setModal(null); setMobileDetailOpen(false);
      showToast("已交给派司安排小组按新要求改一版，原版仍完整保留随时可导出");
      return true;
    } catch (err) {
      if (isConsoleApiError(err) && (err.code === "conflict" || err.code === "bad_request")) pendingReviseRef.current = null;
      await handleApiError(err);
      return false;
    } finally { setRevisingBusy(false); }
  }, [transport, demoActions, syncSelectionDefaults, showToast, handleApiError]);

  const bumpMemorySync = useCallback(() => setMemorySyncSeq(n => n + 1), []);
  const learning = useLearningActions({ transport, data, setData, syncSelectionDefaults, showToast, handleApiError, bumpMemorySync });
  const modelWorkbench = useModelWorkbenchActions({ transport, data, setData, changeRuntimeSettings, updateAllowedModels, showToast, handleApiError });
  const toolsAdmin = useToolsAdminActions({
    transport, data, setData, syncSelectionDefaults, refreshProjection, refreshScenes,
    toggleDemoSetting: demoActions.toggleSetting, showToast, handleApiError,
    onSelectRoleAfterChange: setSelectedRoleId, onSelectImportAfterAdd: setSelectedImportId,
  });
  const hindsight = useHindsightActions({ transport, showToast });
  const clearReplyMission = useCallback(() => setReplyMissionId(null), []);
  const pendingApprovalsCount = data?.approvals.filter(a => a.state === "pending").length ?? 0;
  const piSession = usePiSessionActions({
    transport, initialized: Boolean(data?.initialized), pendingApprovalsCount, setData, syncSelectionDefaults,
    onSegmentChanged: clearReplyMission, showToast, handleApiError,
  });
  const piSettings = usePiSettingsActions({ transport, initialized: Boolean(data?.initialized), setData, showToast, handleApiError });
  const phase3 = usePhase3Actions({ transport, initialized: Boolean(data?.initialized), data, activeStreams, setData, syncSelectionDefaults, showToast, handleApiError, liveSyncMachine: resync.liveSyncMachine, isRestarting: isRestartingLifecycle });
  const headDecisions = useHeadDecisionActions({ transport, setData, syncSelectionDefaults, showToast, handleApiError });

  resync.targetsRef.current = {
    refreshPermissions: permissions.handleChanged, refreshDesktop: desktop.handleChanged,
    refreshChatApprovals: piSession.refreshChatApprovals, refreshApprovalGrants: piSession.refreshApprovalGrants,
    refreshSegments: piSession.refreshSegments, refreshToolTraces: coordination.refreshToolTraces,
    refreshWorkProgress: coordination.refreshWorkProgress, refreshChatRoutes: coordination.refreshChatRoutes,
    refreshDiagnoses: coordination.refreshDiagnoses, refreshWorktrees: () => coordination.refreshWorktrees(),
    refreshStageCards: stageCards.refreshCards, refreshCli: modelWorkbench.handleCliChanged,
    refreshDriver: async () => { transport?.invalidateToolsCache?.(); await toolsAdmin.handleDriverChanged(); },
    refreshRuntime: modelWorkbench.handleRuntimeChanged, refreshHindsight: hindsight.handleChanged,
    refreshWorkspaceDir: piSettings.refreshWorkspaceDir, refreshDepartmentWorkspaces: piSettings.refreshDepartmentWorkspaces,
    refreshRoutines: phase3.refreshRoutines, refreshExtChannels: phase3.refreshExtChannels,
    refreshVoiceConfig: phase3.refreshVoiceConfig, refreshLocalAsrStatus: () => phase3.refreshLocalAsrStatus(),
    refreshLocalTtsStatus: phase3.refreshLocalTtsStatus, refreshLocalKwsStatus: phase3.refreshLocalKwsStatus,
  };

  useVoiceWakeAndHotkey({
    voiceConfig: phase3.voiceConfig, localKwsStatus: phase3.localKwsStatus, isSpeaking: phase3.speakingId !== null,
    onPrepareChatView: () => { setSettingsOpen(false); setView("chat"); },
    onOpenVoiceSettings: () => { setSettingsTab("general"); setSettingsOpen(true); setDrawerOpen(false); scrollToSettingsAnchor("#settings-voice-card"); },
    onShowToast: showToast,
  });

  const openImportInFiles = useCallback((importId: string) => {
    setFilesTab("imports"); setSelectedImportId(importId); setView("files"); setMobileDetailOpen(true);
  }, []);

  return {
    gate, data, activeStreams, activeHostActions, coordination, stageCards, toolTraces: coordination.toolTraces, executiveChannels, memorySyncSeq, learning, modelWorkbench, toolsAdmin, hindsight, permissions, desktop, piSession, piSettings, phase3,
    systemLifecycle: lifecycle.rawLifecycle, effectiveSystemLifecycle: lifecycle.effectiveLifecycle,
    dismissedRollbackKey: lifecycle.dismissedRollbackKey, dismissRollbackBanner: lifecycle.dismissRollback,
    view, setView, settingsOpen, setSettingsOpen, settingsTab, setSettingsTab,
    drawerOpen, setDrawerOpen, exampleMenuOpen, setExampleMenuOpen,
    selectedRoleId, setSelectedRoleId, selectedArtifactId, setSelectedArtifactId,
    filesTab, setFilesTab, selectedImportId, setSelectedImportId, openImportInFiles,
    fileShowDiff, setFileShowDiff, mobileDetailOpen, setMobileDetailOpen,
    replyMissionId, setReplyMissionId, modal, setModal,
    themePref, resolvedTheme, setTheme, toggleLightDark,
    toastMsg, showToast, dismissToast, verifyHost, refreshProjection, refreshScenes,
    policySavingKey: toolsAdmin.policySavingKey, browserBusyRunId: toolsAdmin.browserBusyRunId,
    browserReleaseNotice: toolsAdmin.browserReleaseNotice, revisingBusy,
    initializeCompany, changeRuntimeSettings, updateAllowedModels,
    configureExecutive, submitChat, optimisticChat, turnTopic, pauseMission, resumeMission, requestCancelMission, cancelMission, restoreMission, confirmEffects,
    respondApproval, headDecisionBusyId: headDecisions.busyId, respondHeadDecision: headDecisions.respond, acceptArtifact, exportArtifact, pauseAll, resumeAll,
    toggleToolPolicySwitch: toolsAdmin.toggleToolPolicySwitch,
    takeoverHostBrowser: toolsAdmin.takeoverHostBrowser,
    releaseHostBrowser: toolsAdmin.releaseHostBrowser,
    requestRevision, ...demoActions,
  };
}
