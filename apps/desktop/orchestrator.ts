import { resolveQaRunPolicy } from "./qa-target.ts";
import { evaluateFrontAutoEscalation } from "./front-lane-gate.ts";
import { createReleaseBridge } from "./release-manager.ts";
import type { HostOverlayCoordinator } from "./host-overlay-coordinator.ts";
import { isVoiceClient } from "../../packages/company/src/inbox.ts";
import { createVoiceMode } from "./voice-mode.ts";
import { checkVoiceRoute, executeVoiceRun, voiceDescendantTool, voiceNativeHooks } from "./voice-mode-orchestrator.ts";
import type { NativeMacHostBackend } from "./host-native-backend.ts";
import type { VoiceService } from "./voice.ts";
import { parseProactiveChatIntent } from "./proactive-nlp.ts";
import { emitMissionCompletionReceipt, isMissionCompletionReceipt, recoverPendingCompletionReceipts } from "./mission-completion-receipt.ts";
import { CompanyError, type CompanyStore } from "../../packages/company/src/index.ts";
import {
  type ApprovalCard, type ApprovalId, type AsyncTaskView, type LearningCommand, type BrowserTarget,
  type FullAccessState, type MessageId, type RevisionRequest, type SegmentId, type ToolCapabilities,
  type ToolPolicy, type ToolSwitches, type ApprovalResponse, type MessageInput, type MissionId, type Run,
  type DrainHandle, type RunControlResult, type RunId, RUN_LIMITS, isCliKind,
} from "../../packages/contracts/src/index.ts";
import { allowedTools, RuntimeError, type Runtime } from "../../packages/runtime/src/index.ts";
import { enabled, ToolError, type ToolKit } from "../../packages/tools/src/index.ts";
import type { ActiveSessionControl, PiPromptsStore, PiSessionStore, PiSkillsAdapter, PiWorkspaceConfig } from "../../packages/pi-adapter/src/index.ts";
import { createLearning } from "./learning.ts";
import { isAsyncFollowup, submitAsyncFollowup } from "./async-followup.ts";
import { captureChatMemory, captureMissionMemory, deferMemory, distillExperienceFromEvidence } from "./auto-memory.ts";
import { createBrainSupplements, isBrainSupplement } from "./brain-supplement.ts";
import { briefing } from "./brief.ts";
import { cliProjectThreadKey, directProjectThreadKey } from "./prompt-layout.ts";
import { failureContextOptions, resolveContinuationContext } from "./context-handoff.ts";
import type { AssistantVaultService } from "./assistant-vault.ts";
import type { ChatApprovals } from "./chat-approvals.ts";
import type { ChatToolsService } from "./chat-tools.ts";
import { chatHistoryKey, createTurnHandoff, recallCandidateLimit, recallMemoryCandidates } from "./context-memory.ts";
import { publishMissionProgress } from "./coordination-commands.ts";
import { attemptFailover, auditedProjectTool } from "./dispatch.ts";
import { checkAttempt, createGateway, type ActiveAttempt } from "./gateway.ts";
import { createProjectMemoryTools, createRunMemorySearch } from "./memory-tools.ts";
import { createMissionPatrol, type MissionPatrolOptions } from "./mission-patrol.ts";
import type { MissionWorkspacesService } from "./mission-workspaces.ts";
import type { RepoQueueService } from "./repo-queue.ts";
import { createOrchestratorSelfHeal, type SelfHealOptions } from "./self-heal.ts";
import { createRunControl, validateMessageImports } from "./run-control.ts";
import { createStream } from "./stream.ts";
import { createChatSettledRegistry, type PublicChatSettledEvent } from "./public-projection.ts";
import { createSupervisor, WATCHDOG } from "./supervisor.ts";
import { definitions, installedTools, type HostTool } from "./tool-definitions.ts";
import { traceToolInvoke } from "./tool-trace.ts";
import { RUNTIME_OPS_NAMES } from "./runtime-ops-tools.ts";
import type { WorkerWorktreesService } from "./worker-worktree.ts";
export type ChatSettledEvent = Readonly<{ messageId: MessageId; status: "ok" | "error"; text: string | null; error: string | null }>;
export type AnyChatSettledEvent = PublicChatSettledEvent;
export type PiOrchestratorServices = Readonly<{
  prompts?: PiPromptsStore; sessions?: PiSessionStore; workspace?: PiWorkspaceConfig; writerRoot?: string;
  chatTools?: ChatToolsService; approvals?: ChatApprovals; worktrees?: WorkerWorktreesService;
  missionWorkspaces?: MissionWorkspacesService; vault?: AssistantVaultService; nativeBackend?: NativeMacHostBackend; hostOverlay?: HostOverlayCoordinator;
  voice?: VoiceService; selfHeal?: SelfHealOptions; repoQueue?: RepoQueueService; patrol?: MissionPatrolOptions;
}>;
export function createCompanyOrchestrator(store: CompanyStore, runtime: Runtime, extra: readonly HostTool[] = [],
  kit?: ToolKit, learning = createLearning(store), piSkills?: PiSkillsAdapter, piServices: PiOrchestratorServices = {}) {
  if (extra.some(t => /^(host|desktop|browser|workspace|sandbox|mcp)\./.test(t.name)))
    throw new ToolError("denied", "reserved_tool_namespace");
  installedTools(extra);
  const active = new Map<string, ActiveAttempt>(), controls = new Map<RunId, ActiveSessionControl>();
  const userAborted = new Set<RunId>();
  const settled = createChatSettledRegistry();
  const waiters = new Map<ApprovalId, (card: ApprovalCard) => void>();
  const invalidate = (card: ApprovalCard) => waiters.get(card.id)?.(card);
  const memorySearch = createRunMemorySearch(store, learning);
  const projectMemory = createProjectMemoryTools(store, learning, invalidate);
  const queue = new Set<RunId>(), barriers = new Set<Promise<void>>(), idle = new Set<() => void>();
  const events = createStream(store.bootId);
  const stopWatchingRuntime = runtime.onChange(events.runtimeChanged), stopWatchingCli = runtime.cli.onChange(events.cliChanged);
  const stopWatchingDriver = kit?.driverManager?.onChange(events.driverChanged);
  let drainBarrier: ((data: MessageInput) => void) | null = null;
  let scheduled = false, closing = false, fault: unknown;
  const { repoQueue, worktrees } = piServices;
  const progress = (id: MissionId) => publishMissionProgress(store, id, events.workProgress, worktrees);
  const enqueueReceipt = (id: RunId) => { queue.add(id); wake(); };
  const warnReceipt = () => process.emitWarning("结项回执未能发出，未入账的回执将在下次启动时重试。");
  function cleanupTerminalWorktrees(id: MissionId) {
    const state = worktrees && store.getMission(id).controlState;
    if (state === "completed" || state === "cancelled") worktrees?.cleanupMission(id, { keepBranches: state === "cancelled" });
  }
  const released = (id: MissionId) => { if (!closing) repoQueue?.onMissionReleased(id); };
  const selfHeal = createOrchestratorSelfHeal(store, scheduleRoot, worktrees, piServices.selfHeal);
  const patrol = createMissionPatrol(store, scheduleRoot, selfHeal, repoQueue, {
    ...piServices.patrol, onLongRunningSpecialist: piServices.patrol?.onLongRunningSpecialist ?? ((r, elapsedMs) => {
      if (!r.missionId || r.target.kind !== "task") return;
      const notice = "已连续执行较长时间，请尽快阶段收拢并交稿或上报阻塞。";
      const control = controls.get(r.id);
      if (control) void control.followUp(notice).catch(() => {});
      else store.recordSelfHealEvent(r.missionId, "task", r.target.taskId, r.targetRev, "task.progress_check", notice, { runId: r.id, elapsedMs, by: "system" });
    }),
  });
  const supervisor = createSupervisor(store, pauseMission, scheduleRoot, {
    chatApprovalPending: id => piServices.approvals?.waiting(id) ?? false, onRunFailed: selfHeal.handleL1Failure, onSweep: patrol.sweep,
    onDrainForced: r => { if (r.missionId) { released(r.missionId); progress(r.missionId); } },
  });
  const runControl = createRunControl(store, runtime, kit?.imports, {
    active: findActive, control: id => controls.get(id), abort: abortRun, closing: () => closing, queue, wake, canReadAttachments: id => attachmentReaders.has(id),
  });
  const attachmentReaders = new Set<RunId>(), lastControl = new Map<RunId, ActiveSessionControl>();
  const brainSupplements = createBrainSupplements(store, {
    *runs() { for (const { run } of active.values()) if (!userAborted.has(run.id)) yield run.id; yield* queue; },
    control: id => controls.get(id), abort: abortRun, closing: () => closing,
    submit(data, redirectQueued) {
      const { message, queued } = store.acceptBrainSupplement(data, redirectQueued);
      if (redirectQueued) queue.delete(redirectQueued);
      if (queued) { queue.add(queued.id); wake(); }
      return message;
    },
  });
  function applyPaused(missionId: MissionId, draining: readonly DrainHandle[]) {
    piServices.approvals?.trustStore.revokeMission(missionId); selfHeal.cancelForMission(missionId);
    for (const handle of draining) {
      const live = active.get(handle.execSessionId);
      if (live && live.run.id === handle.id && live.run.missionEpoch === handle.missionEpoch &&
        live.run.targetRev === handle.targetRev && live.run.workspace === handle.workspace) {
        supervisor.heartbeat(live.run, "draining");
        live.controller.abort();
      }
    }
    for (const id of queue) if (store.getRun(id).missionId === missionId) queue.delete(id);
    wake();
    released(missionId); progress(missionId);
  }
  function afterCancellation(id: MissionId) {
    piServices.approvals?.trustStore.revokeMission(id); selfHeal.cancelForMission(id); cleanupTerminalWorktrees(id); released(id); progress(id);
  }
  function pauseMission(id: MissionId, epoch: number) { const result = store.pauseMission(id, epoch); applyPaused(id, result.draining); return result; }
  function scheduleRoot(id: MissionId) {
    if (closing || drainBarrier || store.getMission(id).controlState !== "active") return;
    const unmerged = selfHeal.unmergedForMission(id);
    const changed = store.reconcileSupersededTasks(id, unmerged);
    if (changed.length) progress(id);
    const tree = store.getMissionTree(id);
    if (tree.root.controlState !== "active") return;
    const requests = supervisor.requests(tree, selfHeal.readyOptions(tree, unmerged), selfHeal.isBackingOff);
    // The M2 per-attempt breaker also applies; bound the number of successful delegation cycles.
    if (tree.runs.filter(r => r.missionEpoch === tree.root.epoch).length + requests.length > 128) {
      pauseMission(id, tree.root.epoch);
      return;
    }
    try {
      for (const request of requests) queue.add(store.queueRun(request).id);
    } catch (error) {
      pauseMission(id, tree.root.epoch);
      if (!(error instanceof CompanyError)) throw error;
    }
    wake();
  }
  function onMissionOpened(id: MissionId, by?: string) { repoQueue?.onMissionOpened(id, by); scheduleRoot(id); return store.getMission(id); }
  function onMissionResumed(id: MissionId) { repoQueue?.removeFromQueue(id); scheduleRoot(id); progress(id); }
  function resumeMission(id: MissionId, epoch: number) {
    if (repoQueue?.prepareResume(id, epoch) === "queued") { progress(id); return store.getMission(id); }
    const root = store.resumeMission(id, epoch); onMissionResumed(id); return root;
  }
  function restoreMission(id: MissionId, epoch: number, note?: string) {
    store.restoreMission(id, epoch, note); const root = onMissionOpened(id, "owner"); progress(id); return root;
  }
  function onHeadResumed(id: MissionId, wasQueued: boolean) {
    if (wasQueued) onMissionResumed(id);
    else { onMissionOpened(id, "head"); progress(id); }
  }
  function tryProactiveChat(data: MessageInput) {
    if (typeof data.clientId !== "string" || typeof data.content !== "string" || data.ephemeral || data.targetMissionId ||
      data.targetRoleId || data.chatLane === "brain" || data.attachments?.length || data.importedFiles?.length ||
      /^(?:peer-inbound-|routine-|restart_resume_|brain-|async-followup-|mission-receipt-|proactive-)/u.test(data.clientId)) return null;
    const intent = parseProactiveChatIntent(data.content, Date.now());
    if (!intent) return null;
    if (intent.kind === "create_once") return store.acceptProactiveChat(data, {
      kind: "create", title: intent.title, body: intent.body, trigger: { kind: "once", fireAt: intent.fireAt },
    }, intent.confirmText).message;
    const segment = data.segmentId ?? store.getCompany().segmentId;
    if (intent.kind === "create_event") {
      const projects = intent.currentMission ? store.getConsoleSnapshot().missions.filter(root =>
        root.controlState === "active" && store.getMessage(root.sourceMessageId).segmentId === segment) : [];
      if (intent.currentMission && projects.length !== 1) return null;
      const scope = projects[0] ? { missionId: projects[0].id } : {};
      const trigger = "eventKind" in intent ? { kind: "event" as const, eventKind: intent.eventKind, ...scope }
        : { kind: "condition" as const, conditionKind: intent.conditionKind, idleMinutes: intent.idleMinutes, ...scope };
      return store.acceptProactiveChat(data, { kind: "create", title: intent.title, body: intent.body, trigger }, intent.confirmText).message;
    }
    const matches = store.listProactiveItems().filter(row => row.segmentId === segment &&
      (!intent.targetQuery || row.title.normalize("NFKC") === intent.targetQuery || row.body.normalize("NFKC") === intent.targetQuery));
    const target = matches[0];
    if (!target || matches.length !== 1) return null;
    const selection = { id: target.id, expectedRev: target.rev };
    return intent.kind === "cancel"
      ? store.acceptProactiveChat(data, { kind: "cancel", ...selection }, `已取消提醒：${target.title}。`).message
      : store.acceptProactiveChat(data, { kind: "reschedule", ...selection, fireAt: intent.fireAt },
        `改好了，${intent.formattedTime} 提醒你：${target.title}。`).message;
  }
  function submitMessage(data: MessageInput) {
    if (closing) throw new RuntimeError("closing", "unavailable");
    const validated = validateMessageImports(data, kit?.imports);
    const proactive = !drainBarrier && tryProactiveChat(validated);
    if (proactive) return proactive;
    const snapshot = evaluateFrontAutoEscalation(store, validated, piServices.missionWorkspaces, worktrees);
    const accepted = snapshot ? store.acceptBrainEscalation(validated, snapshot) : store.acceptMessage(validated);
    const { queued } = accepted, supplement = "supplement" in accepted ? accepted.supplement : null;
    // SQLite owns admission. Keep the run visible to idle tracking even while pump is fenced.
    if (queued) { queue.add(queued.id); wake(); }
    if (supplement) { scheduleRoot(supplement.missionId); progress(supplement.missionId); }
    if (drainBarrier && (queued || supplement)) {
      try { drainBarrier(validated); }
      catch { process.emitWarning("发布队列副本写入失败，消息已入库，恢复时按持久队列调度。"); }
    }
    return "source" in accepted ? accepted.source! : accepted.message;
  }
  function submitBrainEscalation(data: MessageInput) {
    if (closing) throw new RuntimeError("closing", "unavailable");
    const { message, queued } = store.acceptBrainEscalation(validateMessageImports(data, kit?.imports));
    if (queued) { queue.add(queued.id); wake(); }
    return message;
  }
  function wakeAfterAsyncWork(task: AsyncTaskView) {
    if (closing) return null;
    const accepted = submitAsyncFollowup(store, task);
    if (accepted?.queued) { queue.add(accepted.queued.id); wake(); }
    return accepted?.message ?? null;
  }
  function requestRevision(input: RevisionRequest) {
    if (closing) throw new RuntimeError("closing", "unavailable");
    const { message, queued } = store.requestRevision(input);
    if (queued) { queue.add(queued.id); wake(); }
    return message;
  }
  function scenes() {
    const snapshot = store.scenes();
    return { ...snapshot, scenes: snapshot.scenes.map(s => ({
      ...s, screenshotIndex: s.browser && s.browser.state !== "agent_active" ? null : kit?.screenshot(s.runId) ?? null,
    })) };
  }
  function withUnavailable(state: FullAccessState, caps?: ToolCapabilities): FullAccessState {
    if (!state.enabled || !caps) return state;
    const covers = ["builtinBrowser", "assistantDesktop", "hostControl"] as const;
    const unavailable = covers.filter(cover => !caps[cover].available &&
      !(cover === "assistantDesktop" && ["desktop_ready", "desktop_unchecked"].includes(caps[cover].reason ?? "")));
    return Object.freeze({ ...state, unavailable: Object.freeze(unavailable) });
  }
  async function reconcilePolicy(policy: ToolPolicy, invalidated: readonly ApprovalCard[]) {
    piServices.approvals?.trustStore.reset();
    for (const card of invalidated) waiters.get(card.id)?.(card);
    const affected = new Map<MissionId, number>();
    for (const s of store.scenes().scenes) {
      if (s.state === "draining") continue;
      if ((s.lastTool?.outcome === "started" && !enabled(s.lastTool.toolName, policy)) ||
        (!policy.builtinBrowser && s.browser && s.browser.state !== "closed") ||
        (!policy.assistantDesktop && kit?.hasDesktop(s.runId))) affected.set(s.missionId, s.missionEpoch);
    }
    for (const [id, epoch] of affected) pauseMission(id, epoch);
    await piServices.chatTools?.reconcilePolicy(policy);
    if (!policy.hostControl) await kit?.driverManager?.stop();
  }
  async function setToolsPolicy(rev: number, patch: Partial<ToolSwitches>) {
    const { policy, invalidated } = store.setToolsPolicy(rev, patch);
    await reconcilePolicy(policy, invalidated);
    return policy;
  }
  const getFullAccess = (desktopStatus?: () => ToolCapabilities["assistantDesktop"]) => withUnavailable(store.fullAccessState(), kit?.capabilities(desktopStatus));
  async function setFullAccess(expectedRev: number, nextEnabled: boolean, desktopStatus?: () => ToolCapabilities["assistantDesktop"]): Promise<FullAccessState> {
    const { state, policy, invalidated } = store.setFullAccess(expectedRev, nextEnabled);
    if (nextEnabled) piServices.approvals?.autoApprovePending();
    await reconcilePolicy(policy, invalidated);
    events.permissionsChanged();
    return withUnavailable(state, kit?.capabilities(desktopStatus));
  }
  function controlled(target: BrowserTarget) {
    if (!kit) throw new ToolError("unavailable", "browser_unavailable");
    const r = store.getRun(target.runId);
    if (r.missionId !== target.missionId || r.missionEpoch !== target.expectedEpoch ||
      !["running", "waiting_approval"].includes(r.state) || !active.has(r.execSessionId) ||
      store.getMission(target.missionId).epoch !== target.expectedEpoch)
      throw new ToolError("conflict", "wrong_browser");
    return kit;
  }
  function browserFrame(target: BrowserTarget) {
    if (!kit) return null;
    const r = store.getRun(target.runId);
    if (r.missionId !== target.missionId || r.missionEpoch !== target.expectedEpoch)
      throw new ToolError("conflict", "wrong_browser");
    if (!["running", "waiting_approval"].includes(r.state) || !active.has(r.execSessionId)) return null;
    if (store.getMission(target.missionId).epoch !== target.expectedEpoch) return null;
    return kit.browserFrame(target);
  }
  function respondApproval(response: ApprovalResponse) {
    const card = store.respondApproval(response);
    const waiter = waiters.get(card.id);
    if (waiter) waiter(card);
    else if (!findActive(card.runId) && store.requeueReleaseRuns([card.runId])) { queue.add(card.runId); wake(); }
    return card;
  }
  async function execute(live: ActiveAttempt) {
    const { run: r } = live, chat = r.target.kind === "chat" ? store.getMessage(r.target.messageId) : null;
    let role = { ...store.getRoleVersion(r.roleVersionId), modelRoute: r.modelSnapshot };
    const frameSegment = chat?.segmentId, chatLane = chat?.chatLane, handoff = createTurnHandoff(events);
    if (chatLane === "brain") brainSupplements.started(r.id);
    events.publish(r, "started", "", role.title, frameSegment, chatLane);
    let failover: ReturnType<typeof attemptFailover> | undefined, session: ReturnType<Runtime["createRunSession"]> | undefined;
    try {
      supervisor.heartbeat(r, "booting");
      if (chat && isVoiceClient(chat.clientId)) {
        if (!voiceMode || !piServices.chatTools || !voiceMode.queued(r)) throw new RuntimeError("voice_run_unbound", "denied");
        await executeVoiceRun(store, runtime, live, voiceMode, piServices.chatTools, events, piServices.voice?.getControlModel() ?? null, piServices.nativeBackend, piServices.hostOverlay); return; }
      if (r.missionId && !chat) store.markRecoveryTracking(r.id);
      const caps = runtime.capabilities(r.modelSnapshot);
      const ephemeral = !!chat?.ephemeral;
      if (!caps.supportsTools && (!chat || store.revisionSource(chat.id)))
        throw new RuntimeError("role_requires_tools", "denied");
      const followup = !!chat && isAsyncFollowup(chat);
      const completionReceipt = !!chat && isMissionCompletionReceipt(chat);
      const oneShot = ephemeral || followup || completionReceipt || !caps.supportsTools, chatTools = piServices.chatTools;
      const projectOperator = r.target.kind === "task" && role.kind !== "executive";
      const roleTools = chatTools?.specialistHostTools ?? [];
      const tools = installedTools(oneShot ? [] : [...extra, ...(kit?.catalog() ?? []),
        ...(projectOperator ? roleTools : []), ...(!chat ? projectMemory : [])]);
      if (r.target.kind === "task" && role.kind === "specialist") {
        const scope = store.getTask(r.target.taskId).spec.toolCaps;
        if (scope) role = { ...role, toolCaps: role.toolCaps.filter(name => scope.includes(name)) };
      } else if (projectOperator && store.fullAccessState().enabled) role = { ...role, toolCaps: [...new Set([...role.toolCaps, ...tools.keys()])] };
      const hasAttachments = Boolean(chat?.importedFiles?.length) || (!ephemeral && !!chat &&
        store.listSegmentMessages(chat.segmentId, 100).some(m => !m.ephemeral && Boolean(m.importedFiles?.length)));
      const clientId = chat?.clientId ?? (r.missionId ? store.getMessage(store.getMission(r.missionId).sourceMessageId).clientId : undefined);
      const chatDefs = !oneShot && chatTools && (chat || r.target.kind === "mission" || (r.target.kind === "task" && role.kind === "head"))
        ? chatTools.chatDefinitionsFor(store.toolsPolicy(), { hasAttachments, roleKind: role.kind, clientId,
          ...(chatLane !== undefined ? { chatLane } : {}), targetKind: r.target.kind }) : [];
      const restricted = r.missionId && isVoiceClient(store.getMessage(store.getMission(r.missionId).sourceMessageId).clientId);
      const qa = resolveQaRunPolicy(store, r, role, piServices.missionWorkspaces, piServices.writerRoot), names = oneShot ? [] : allowedTools(role, r.target, [...tools.keys(), ...chatDefs.map(d => d.name), ...(projectOperator ? ["task.handoff"] : [])], qa)
        .filter(n => !(clientId?.startsWith("peer-inbound-") && ["pi.peer.ask", "pi.memory_remember", "pi.memory_forget"].includes(n)))
        .filter(n => (!restricted || voiceDescendantTool(n)) && (n !== "mission.open" || role.kind !== "executive" || !chat || chatLane !== "front"));
      if (names.includes("pi.attachment.read")) attachmentReaders.add(r.id);
      const specs = [...definitions(names.filter(n => !chatDefs.some(d => d.name === n)), tools), ...chatDefs.filter(d => names.includes(d.name))];
      let currentProxy: string | null = null;
      if (!qa.qaVerification && projectOperator && role.kind === "specialist") piServices.worktrees?.prepareForRun(r, role, selfHeal.prerequisiteIdsFor(r));
      const staffToolNames = [...new Set([...tools.keys(), ...roleTools.map(t => t.name)])], supplements = !chat && role.kind !== "specialist" ? store.missionSupplementsForRun(r.id) : null;
      const continuation = resolveContinuationContext(store, r, piServices.worktrees), gateway = createGateway(store, runtime, live, waiters, specs, tools, piSkills, chatTools,
        () => currentProxy, phase => supervisor.toolHeartbeat(r, phase), piServices.worktrees, piServices.missionWorkspaces, scheduleRoot, () => session?.budget(),
        () => session?.settledToolConclusions() ?? [], piServices.approvals?.trustStore, qa.readonlySandboxVerified(names));
      const brief = briefing(store, r, role, names, runtime, staffToolNames, kit, learning, piSkills, {
        ...(piServices.prompts ? { piPrompts: piServices.prompts } : {}),
        ...(piServices.sessions ? { piSessions: piServices.sessions } : {}),
        ...(piServices.worktrees ? { worktrees: piServices.worktrees } : {}),
        ...(piServices.workspace ? { workspace: piServices.workspace } : {}),
        ...(piServices.missionWorkspaces ? { missionWorkspaces: piServices.missionWorkspaces } : {}),
        ...(piServices.vault ? { vault: piServices.vault } : {}),
        tools: specs, supportsImageInput: caps.supportsImageInput, supplements: supplements?.entries ?? [],
        continuation, retryBriefAddon: continuation ? null : selfHeal.buildRetryBriefAddon(r),
        recallCandidates: continuation || followup || completionReceipt ? [] : await recallMemoryCandidates(memorySearch, r, chat, live.controller.signal, store, recallCandidateLimit),
        ...(chat && chatLane !== "brain" && role.kind === "executive" && !oneShot ? { activeBrainTask: brainSupplements.summary(chat.segmentId) } : {}),
      });
      const cli = isCliKind(runtime.view().channels.find(c => c.id === r.modelSnapshot.provider)?.kind);
      const threadKey = ephemeral || followup ? null : chat ? chatHistoryKey(role, chat)
        : cli ? cliProjectThreadKey(r) : directProjectThreadKey(r);
      const binding = { qaVerification: qa.qaVerification, qaShellSandboxAvailable: qa.qaShellSandboxAvailable, readOnlyRoots: qa.readOnlyRoots,
        run: r, companyId: store.getCompany().id, role, tools: names, oneShot, ephemeral, threadKey, freshSession: brief.freshSession === true,
        handoffSupported: !chat && !oneShot && names.includes("task.handoff"), shouldInvalidateCliSession: gateway.isHandoffSettled,
        abortSignal: live.controller.signal, assertLive: () => checkAttempt(store, r),
      };
      const retry = failover = attemptFailover(runtime, r, names.length > 0);
      let managedReminder = false;
      for (;;) {
        session = retry.session(binding);
        live.diagnostics = session.diagnostics;
        const route = session.context.modelRoute;
        currentProxy = session.fixedEgress();
        if (kit && projectOperator) {
          try { kit.attach(session.context, currentProxy); }
          catch (error) { session.abort(); throw error; }
        }
        try {
          supervisor.notify(r);
          supervisor.heartbeat(r, "thinking");
          await session.execute({
            ...(kit && projectOperator ? { async drain() {
              try { await kit.finish(r.id); }
              catch (error) {
                live.pending.add("tool.cleanup:" + r.execSessionId);
                throw error;
              }
            } } : {}),
            ...retry.continuation(brief, specs, handoff.text("")), tools: specs,
            ...(!chat && !oneShot ? { beforeAccept: state => selfHeal.beforeAccept(r, gateway, !continuation && supplements?.through != null, state), onHostHandoff: state => gateway.adoptHostHandoff(state), maxClosureNudges: 2 } : {}),
            invoke: (ctx, name, args) => retry.invoke(name, args, () => supervisor.duringTool(r, live.controller.signal,
              () => traceToolInvoke(handoff, r, role.title, frameSegment, name,
                name === "pi.brain.supplement" ? { mode: args.mode === "redirect" ? "redirect" : "append" } : (name === "task.handoff" || name === "task.request_decision" || RUNTIME_OPS_NAMES.has(name)) ? {} : args,
                () => auditedProjectTool(store, r, name, () => {
                  managedReminder ||= name === "pi.reminder.manage" && args.action !== "list" && args.action !== "deliveries" && args.action !== "policy_get";
                  return gateway.invoke(ctx, name, args);
                }), chatLane), name)),
            hasBackupAccount: () => retry.hasBackupAccount(route), onRetryBoundary: retry.markRetryBoundary,
            onTransportRetry: retry.recordRetry, onActivity: () => supervisor.activity(r),
            onDelta(text) {
              retry.recordDelta(text);
              if (text) supervisor.heartbeat(r, "streaming");
              events.publish(r, "delta", text, role.title, frameSegment, chatLane);
            },
            accept(result) {
              checkAttempt(store, r);
              const decision = gateway.conclude(!continuation && supplements?.through != null);
              if (chat && !result.text.trim() && decision.type === "finish") throw new RuntimeError("empty_response");
              const output = store.settleModelRun(r.id, { ...result, supplementThrough: (continuation || decision.type === "handoff") ? null : supplements?.through ?? null }, decision);
              if (decision.type === "open" && output.missionId) {
                piServices.missionWorkspaces?.bindForMission(output.missionId, decision.project.title, gateway.requestedWorkspaceDir(), store.fullAccessState().enabled);
                onMissionOpened(output.missionId);
              }
              if (chat && result.text.trim() && !ephemeral && !followup && !completionReceipt && !managedReminder && !isBrainSupplement(chat))
                deferMemory(() => closing, () => captureChatMemory(store, chat, role, invalidate));
              if ((decision.type === "complete" || decision.type === "complete_direct") && r.missionId && store.getMission(r.missionId).controlState === "completed") {
                const missionId = r.missionId;
                try { emitMissionCompletionReceipt(store, missionId, enqueueReceipt, piServices.missionWorkspaces); } catch { warnReceipt(); }
                cleanupTerminalWorktrees(missionId); released(missionId);
                deferMemory(() => closing, () => captureMissionMemory(store, missionId, decision.result, result.text, invalidate));
              }
              if (chat && !ephemeral && !followup && piServices.sessions) {
                const cwd = piServices.workspace?.resolvedDir();
                const isDirectRole = role.kind !== "executive";
                piServices.sessions.recordTurn(threadKey as SegmentId, chat.content, handoff.text(result.text), {
                  appendJsonl: true, ...(result.toolConclusions?.length ? { toolConclusions: result.toolConclusions } : {}),
                  assistantLabel: chatLane === "brain" ? "派司总控大脑" : isDirectRole ? role.title : "派司",
                  indexEntry: !isDirectRole && chatLane !== "brain",
                  ...(cwd ? { cwd } : {}),
                });
              }
              if (output.missionId && decision.type !== "open") scheduleRoot(output.missionId);
            },
          });
        } catch (error) {
          lastControl.delete(r.id); // A failover session must not claim earlier input.
          const safe = !closing && !live.controller.signal.aborted && !live.pending.size && store.getRun(r.id).state === "running";
          if (await retry.retry(error, route, safe, live.controller.signal)) continue;
          throw safe ? retry.failure(error) : error;
        }
        break;
      }
    } catch (error) {
      const state = store.getRun(r.id).state;
      if (state === "succeeded") throw error;
      if (!closing && !(drainBarrier && live.controller.signal.aborted)) {
        const cancelled = userAborted.delete(r.id);
        if (!cancelled && !(chat && isVoiceClient(chat.clientId)) && !live.pending.size && state === "running" && !live.controller.signal.aborted &&
          (failover ?? attemptFailover(runtime, r, !chat)).settleCapacityFailure(store, role.title, error)) scheduleRoot(r.missionId!);
        else supervisor.fail(r, { error, cancelled, live, ...failureContextOptions(store, r, error, session?.diagnostics(), piServices.worktrees) });
      }
    } finally {
      userAborted.delete(r.id);
      const boundWorktree = worktrees?.forRun(r.id);
      worktrees?.releaseRun(r.id, store.getRun(r.id).state === "succeeded");
      if (boundWorktree) cleanupTerminalWorktrees(boundWorktree.missionId);
      await piServices.chatTools?.finishRun(r.id).catch(() => {});
      if (store.getRun(r.id).state === "draining") released(store.markRunDrained(r.id, [...live.pending]).id);
      supervisor.settle(r); if (chat && isVoiceClient(chat.clientId)) voiceMode?.settled(r, "user_stopped");
      events.publish(r, "settled", "", role.title, frameSegment, chatLane);
      settled.notify(store, r, chat);
      if (chatLane === "brain" && chat) brainSupplements.flush(r, chat);
    }
  }
  function registerSessionControl(runId: RunId, control: ActiveSessionControl) {
    controls.set(runId, control);
    lastControl.set(runId, control);
    return () => { if (controls.get(runId) === control) controls.delete(runId); };
  }
  function findActive(runId?: RunId): ActiveAttempt | undefined {
    const entries = [...active.values()];
    if (runId !== undefined) return entries.find(a => a.run.id === runId);
    return entries.find(({ run }) => ownerLane(run) === "front") ?? entries.find(({ run }) => ownerLane(run) !== "brain");
  }
  const activeRun = (runId: RunId): Run | undefined => findActive(runId)?.run;
  function abortRun(runId?: RunId): RunControlResult {
    const target = findActive(runId);
    if (!target) return Object.freeze({ ok: true, runId: null, action: "idle" });
    userAborted.add(target.run.id);
    void controls.get(target.run.id)?.abort();
    target.controller.abort();
    return Object.freeze({ ok: true, runId: target.run.id, action: "aborted" });
  }
  function dispatch(r: Run) {
    const live: ActiveAttempt = {
      run: r, controller: new AbortController(), pending: new Set(), ended: Promise.resolve(),
    };
    active.set(r.execSessionId, live);
    live.ended = execute(live).finally(async () => {
      try { await runControl.onRunSettled(r, store.getRun(r.id).state, lastControl.get(r.id)); }
      finally { lastControl.delete(r.id); attachmentReaders.delete(r.id); active.delete(r.execSessionId); wake(); }
    }).catch(error => { fault = error; });
  }
  function ownerLane(r: Run, chat = r.target.kind === "chat" ? store.getMessage(r.target.messageId) : null) {
    return chat && store.getRoleVersion(r.roleVersionId).kind === "executive" ? chat.chatLane ?? "front" : null;
  }
  function pump() {
    scheduled = false;
    try {
      if (!closing && !drainBarrier) for (const id of queue) {
        if (active.size >= RUN_LIMITS.concurrent) break;
        const r = store.getRun(id);
        if (r.state !== "queued") { queue.delete(id); continue; }
        if (r.target.kind === "chat" && isVoiceClient(store.getMessage(r.target.messageId).clientId) && !voiceMode?.queued(r)) {
          store.cancelQueuedVoice(r.id, r.attempt, r.target.messageId); queue.delete(id); continue; }
        if (runControl.hasPendingPredecessor(id)) continue;
        // A provider switch seals only that provider’s admission, not its inbox.
        const barrier = runtime.switchBarrier(r.modelSnapshot.provider);
        if (barrier) {
          if (!barriers.has(barrier)) {
            barriers.add(barrier);
            void barrier.then(() => { barriers.delete(barrier); wake(); });
          }
          continue;
        }
        const chat = r.target.kind === "chat" ? store.getMessage(r.target.messageId) : null;
        // Reserve the last slot for the executive front lane, even when brain or project work fills the pool.
        if (active.size >= RUN_LIMITS.concurrent - 1 && ownerLane(r, chat) !== "front") continue;
        if (chat?.replyToId && store.getMessageResult(chat.replyToId).runs.some(prior =>
          active.has(prior.execSessionId) || ["running", "waiting_approval", "queued", "draining"].includes(prior.state))) continue;
        try {
          const running = store.dispatchRun(id);
          queue.delete(id);
          dispatch(running);
        } catch (error) {
          if (error instanceof CompanyError && error.code === "busy" && active.size) break;
          queue.delete(id);
          throw error;
        }
      }
    } catch (error) { fault = error; }
    if (!active.size && !scheduled && (!queue.size || fault)) {
      for (const done of idle) done();
      idle.clear();
    }
  }
  function wake() {
    if (scheduled) return;
    scheduled = true;
    setImmediate(pump);
  }
  function sweepWatchdog(at = Date.now(), fromTimer = false) {
    if (closing || drainBarrier) return;
    supervisor.sweep(at, active, id => { queue.add(id); wake(); }, { fromTimer });
  }
  const watchdog = setInterval(() => { try { sweepWatchdog(Date.now(), true); } catch (error) { fault = error; wake(); } }, WATCHDOG.pollMs);
  watchdog.unref();
  async function whenIdle() {
    if (scheduled || active.size || queue.size) await new Promise<void>(resolve => idle.add(resolve));
    if (fault) throw fault;
  }
  async function close() {
    closing = true; voiceMode?.close(); selfHeal.dispose(); clearInterval(watchdog);
    stopWatchingRuntime(); stopWatchingCli(); stopWatchingDriver?.(); const attempts = [...active.values()];
    queue.clear(); brainSupplements.clear(); userAborted.clear(); settled.clear();
    for (const control of controls.values()) void control.abort();
    for (const live of attempts) live.controller.abort();
    const drained = await Promise.allSettled([runtime.close(), kit?.driverManager?.close(),
      piServices.chatTools?.close(), ...attempts.map(l => l.ended)]);
    runControl.clear();
    store.interruptForShutdown(attempts.map(l => ({ runId: l.run.id, pending: [...l.pending] })));
    for (const result of drained) if (result.status === "rejected") throw result.reason;
    await whenIdle();
  }
  const voiceMode = piServices.voice && createVoiceMode(store, piServices.voice, {
    emit: events.voiceMode, busy: () => Boolean(findActive()) || [...queue].some(id => ownerLane(store.getRun(id)) === "front") ||
      (piServices.approvals?.list().some(c => c.state === "pending") ?? false),
    enqueue: enqueueReceipt, cancel: b => store.cancelQueuedVoice(b.runId, b.attempt, b.messageId),
    abort: b => { if (activeRun(b.runId)?.attempt === b.attempt) abortRun(b.runId); },
    checkRoute: text => checkVoiceRoute(text, runtime, () => store.chatRoutes(), piServices.voice?.getControlModel() ?? null, store.getCompany().allowedModels),
    ...voiceNativeHooks(piServices.nativeBackend, piServices.hostOverlay),
  });
  recoverPendingCompletionReceipts(store, enqueueReceipt, piServices.missionWorkspaces, warnReceipt);
  repoQueue?.reconcile(); runControl.recover();
  const recovered = store.schedulingWork(); for (const id of recovered.queued) queue.add(id);
  for (const id of recovered.missions) scheduleRoot(id); if (queue.size) wake();
  void whenIdle().then(() => deferMemory(() => closing, () => distillExperienceFromEvidence(store, invalidate))).catch(() => {});
  const bridge = createReleaseBridge(store, active, id => worktrees?.worktreePathForRun(id) ?? null, {
    setBarrier: fn => { drainBarrier = fn; }, publish: events.lifecycle,
    resumeAfterRelease() {
      const work = store.schedulingWork();
      for (const id of work.queued) queue.add(id);
      for (const id of work.missions) scheduleRoot(id);
      wake();
    },
  });
  return Object.freeze({
    releaseBridge: () => bridge, runHeartbeat: supervisor.toolHeartbeat, submitMessage, submitBrainEscalation, wakeAfterAsyncWork, requestRevision, pauseMission, resumeMission, restoreMission,
    headDecisionChanged: events.headDecisionChanged, afterCancellation,
    cancelMission: (id: MissionId, epoch: number) => { const root = store.cancelMission(id, epoch); afterCancellation(id); return root; },
    recentToolTraces: events.recentToolTraces, publishProgress: progress, scheduleMission: scheduleRoot, onMissionOpened, applyPaused,
    onMissionResumed, onHeadResumed, respondApproval, whenIdle, close, sweepWatchdog, registerSessionControl, activeRun, abortRun,
    steerRun: runControl.steerRun, followUpRun: runControl.followUpRun,
    onChatSettled: settled.onChatSettled, onAnyChatSettled: settled.onAnyChatSettled, supplementBrain: brainSupplements.supplementBrain, learn: (command: LearningCommand, signal?: AbortSignal) => learning.execute(command, invalidate, signal),
    reflectEvolution: learning.reflect, evolutionEffects: learning.effects, scenes, setToolsPolicy, getFullAccess, setFullAccess,
    takeover: (target: BrowserTarget) => controlled(target).takeover(target), release: (target: BrowserTarget) => controlled(target).release(target),
    voiceAsrChanged: events.voiceAsrChanged, voiceTtsChanged: events.voiceTtsChanged, voiceKwsChanged: events.voiceKwsChanged,
    voiceMode, browserFrame, hostAction: (run: Run, callId: string, phase: "started" | "ended") => {
      events.hostAction(run, callId, phase);
      if (phase === "started") voiceMode?.project(run, { phase: "acting", callId });
    }, streamAfter: events.after, onFrame: events.onFrame, workProgress: events.workProgress, stageCard: events.stageCard,
    hindsightChanged: events.hindsightChanged, desktopChanged: events.desktopChanged, chatApproval: (...args: Parameters<typeof events.chatApproval>) => {
      events.chatApproval(...args); const [card, attempt] = args, run = activeRun(card.runId);
      if (run?.attempt === attempt && card.state === "pending") voiceMode?.project(run, { approvalId: card.id });
    },
  });
}
export type CompanyOrchestrator = ReturnType<typeof createCompanyOrchestrator>;
