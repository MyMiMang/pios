import { createReleaseManager } from "./release-manager.ts";
import type { CommandHandler, Writer } from "../../packages/platform/src/index.ts";
import { createHostOverlayCoordinator } from "./host-overlay-coordinator.ts";
import { mirrorHeadDecisions } from "./head-decisions.ts";
import { createRemoteGateway, type RemoteGateway } from "./remote-gateway.ts";
import { createPeerTools } from "./peer-tools.ts";
import { join } from "node:path";
import { openCompanyWithWriter } from "../../packages/company/src/index.ts";
import { acquireWriter, createDesktopLifecycle, runtimeFiles, toolFiles, startIpc, createHostNativeClient, createHostWitness, routeInternalCommands, type CuaFixture,
  type DesktopCli, type DesktopLifecycle, type DesktopLifecycleFixture, type Fixture, type MirrorFixtures } from "../../packages/platform/src/index.ts";
import { createCdpBrowserEngine, createManagedDesktopEngine, createManagedHostControl, createToolKit,
  type ToolEngines } from "../../packages/tools/src/index.ts";
import {
  createPiDirectPerform, createPiMcpHub, createPiPromptsStore, createPiSessionStore, createPiSkillsAdapter,
  createPiWorkspaceConfig,
} from "../../packages/pi-adapter/src/index.ts";
import { createRoutineHealthGuard } from "./health-policy.ts";
import { learningPolicy, type SemanticAdapter } from "../../packages/learning/src/index.ts";
import { createManagedHindsight, type ManagedHindsight } from "./hindsight.ts";
import type { HindsightFixture } from "../../packages/platform/src/hindsight-install.ts";
import { createAppRestartService, type AppRestartService } from "./app-restart.ts";
import { createAsyncWork, readOnlyWork } from "./async-work.ts";
import { createApprovalTrustStore } from "./approval-trust.ts";
import { createChatApprovals } from "./chat-approvals.ts";
import { createAssistantVaultService } from "./assistant-vault.ts";
import { createHostActionGuard, createHostWitnessBridge } from "./host-witness-bridge.ts";
import { createNativeMacHostBackend } from "./host-native-backend.ts";
import { createChatTools } from "./chat-tools.ts";
import { createRuntimeOps } from "./runtime-ops-tools.ts";
import { createCoordinationTools } from "./coordination-tools.ts";
import { createExtChannelsService, type ExtChannelsService } from "./ext-channels.ts";
import { createDockerHelper, type DockerHelper } from "./docker-helper.ts";
import { createDesktopPrefs } from "./desktop-prefs.ts";
import { createLearning } from "./learning.ts";
import { createArchivedDepartmentPurgeObserver } from "./archived-department-purge.ts";
import { createRoleAvatars } from "./role-avatars.ts";
import { createMissionWorkspaces } from "./mission-workspaces.ts";
import { createRepoQueue } from "./repo-queue.ts";
import { mcpArgumentDenial } from "./mcp-bridge-tools.ts";
import { createProactiveEngine, type ProactiveEngine } from "./proactive-engine.ts";
import { PRODUCT_MANIFEST as product, type MissionId, type RoleId, type RunId } from "../../packages/contracts/src/index.ts";
import { createDirectDialogCache, createRuntime, type RuntimeOptions, type TerminalAuth } from "../../packages/runtime/src/index.ts";
import { companyCommands } from "./commands.ts";
import { requireTools } from "./gateway.ts";
import { createCompanyOrchestrator } from "./orchestrator.ts";
import { startOwnerSocket } from "./owner-socket.ts";
import { createRoutines, type RoutinesService } from "./routines.ts";
import { createOrgManagement } from "./org-manage-tools.ts";
import { createSelfManagement } from "./self-manage-tools.ts";
import { createStageCards } from "./stage-cards.ts";
import { createStageSandbox } from "./stage-sandbox.ts";
import { createLocalAsrService, type LocalAsrService } from "./local-asr.ts";
import { createLocalTtsService, type LocalTtsService } from "./local-tts.ts";
import { createLocalKwsService, type LocalKwsService } from "./local-kws.ts";
import { createVoiceService } from "./voice.ts";
import { createWorkerWorktrees } from "./worker-worktree.ts";

/** The only production composition root. No raw company handle or model credential crosses the pipe. */
export async function startHost(fixture?: Fixture, engines: ToolEngines = {}, semantic?: SemanticAdapter,
  cliFixtures?: { mirrors?: MirrorFixtures; terminal?: TerminalAuth } & Pick<RuntimeOptions, "probeTimeouts">, driverFixture?: CuaFixture,
  hindsightFixture?: HindsightFixture, desktopCli?: DesktopCli | DesktopLifecycleFixture, internal?: { nativeWitness: true; requestExit?: () => void;
    trial?: { writer: Writer; bundle: string; ipc: Awaited<ReturnType<typeof startIpc>>; bind(handler: CommandHandler): void } }, consoleDist?: string) {
  if ((consoleDist !== undefined || cliFixtures || driverFixture || hindsightFixture || desktopCli !== undefined) &&
    (!fixture || process.env[product.envPrefix + "OFFLINE"] !== "1")) throw Error("Not a fixture");
  const writer = internal?.trial?.writer ?? acquireWriter(fixture);
  const opened = openCompanyWithWriter(writer);
  const store = internal?.trial ? Object.freeze({ ...opened, bootId: internal.trial.ipc.bootstrap.identity.bootId }) : opened;
  let gateway: RemoteGateway | undefined;
  let memory: ManagedHindsight | undefined;
  let asrService: LocalAsrService | undefined;
  let ttsService: LocalTtsService | undefined;
  let kwsService: LocalKwsService | undefined;
  let stopDecisions: (() => void) | undefined;
  let stopExpiry: (() => void) | undefined;
  let stopArchivedPurge: (() => void) | undefined;
  let dockerService: DockerHelper | undefined;
  let lifecycle: DesktopLifecycle | undefined;
  let controller: ReturnType<typeof createCompanyOrchestrator> | undefined;
  let routinesService: RoutinesService | undefined;
  let extChannelsService: ExtChannelsService | undefined;
  let proactive: ProactiveEngine | undefined;
  let ipc: Awaited<ReturnType<typeof startIpc>> | undefined;
  let ownerSocket: Awaited<ReturnType<typeof startOwnerSocket>> | undefined;
  let appRestartService: AppRestartService | undefined;
  const stageSandbox = createStageSandbox(), dialogCache = createDirectDialogCache();
  const bridge = createHostWitnessBridge();
  const witness = createHostWitness({ probe: bridge.probe });
  const nativeClient = createHostNativeClient();
  const nativeBackend = engines.host ? undefined : createNativeMacHostBackend({ client: nativeClient });
  const hostOverlay = nativeBackend ? createHostOverlayCoordinator(nativeBackend) : undefined;
  const legacyFixture = !!(fixture && (engines.host || driverFixture) && !internal && process.env[product.envPrefix + "OFFLINE"] === "1");
  const guard = createHostActionGuard(witness, bridge.signal);
  try {
    const releaseManager = createReleaseManager({ root: writer.root, store, offline: !!fixture,
      bridge: () => controller!.releaseBridge(), ...(internal?.trial ? { bundle: internal.trial.bundle } : {}),
      ...(internal?.requestExit ? { requestExit: internal.requestExit } : {}) });
    const recovery = releaseManager.startupRecover();
    const stageCards = createStageCards(writer.root, store, (card, meta) => controller?.stageCard(card, meta), stageSandbox.revoke);
    // null explicitly disables discovery; only a production writer can select the real CLI.
    const desktop = lifecycle = createDesktopLifecycle(writer, fixture ? desktopCli ?? null : undefined);
    // A fixture without an explicit driver must never start a real browser during an offline test.
    const drivers = !fixture && !engines.browser ? { ...engines, browser: createCdpBrowserEngine() } : engines;
    const withDesktop = drivers.desktop ? drivers : { ...drivers, desktop: createManagedDesktopEngine(desktop) };
    const managed = engines.host ? undefined :
      createManagedHostControl(writer, () => store.toolsPolicy().hostControl, driverFixture);
    const resolvedEngines: ToolEngines = managed ? { ...withDesktop, host: managed.driver } : withDesktop;
    // Legacy project host.* tools do not accept native evidence: no production bypass.
    const kit = createToolKit(toolFiles(writer), store, resolvedEngines, managed?.driverManager, {
      legacyHostTools: legacyFixture,
      nativeHostAvailable: () => Boolean(nativeBackend?.available?.()),
    });

    const piSkills = createPiSkillsAdapter(writer, kit.skills);
    const piSessions = createPiSessionStore(writer);
    const piWorkspace = createPiWorkspaceConfig(writer);
    const missionWorkspaces = createMissionWorkspaces(writer.root, piWorkspace);
    const repoQueue = createRepoQueue(writer.root, store, missionWorkspaces,
      id => controller?.scheduleMission(id), id => controller?.publishProgress(id));
    const desktopPrefs = createDesktopPrefs(writer.root);
    const workerWorktrees = createWorkerWorktrees(writer.root, piWorkspace, missionWorkspaces, id => store.getRole(id).departmentId);
    const assistantVault = createAssistantVaultService(writer);
    const piMcp = createPiMcpHub(writer);
    const piPrompts = createPiPromptsStore(writer);

    const departmentDirForRole = (roleId?: RoleId | null): string | null => {
      if (!roleId) return null;
      try {
        return missionWorkspaces.dirForDepartment(store.getRole(roleId).departmentId);
      } catch {
        return null;
      }
    };
    const resolveRoleDir = (ctx: {
      runId?: RunId | null; missionId?: MissionId | null; roleId?: RoleId | null; role?: { roleId?: RoleId } | null;
    }): string =>
      (ctx.runId ? workerWorktrees.worktreePathForRun(ctx.runId) : null) ??
      missionWorkspaces.dirForMission(ctx.missionId) ??
      departmentDirForRole(ctx.roleId ?? ctx.role?.roleId) ??
      piWorkspace.resolvedDir();
    const resolveSpecialistDir = (ctx: {
      runId?: RunId | null; missionId?: MissionId | null; roleId?: RoleId | null;
      role?: { roleId?: RoleId; kind?: string } | null; workspaceRoot: string;
    }): string =>
      (ctx.runId ? workerWorktrees.worktreePathForRun(ctx.runId) : null) ??
      missionWorkspaces.dirForMission(ctx.missionId) ??
      departmentDirForRole(ctx.roleId ?? ctx.role?.roleId) ??
      (ctx.role?.kind === "head" || store.fullAccessState().enabled ? piWorkspace.resolvedDir() : ctx.workspaceRoot);

    const approvals = createChatApprovals(store, (card, attempt, messageId) => {
      controller?.chatApproval(card, attempt, messageId);
      extChannelsService?.notifyChatApproval(card, messageId);
    }, (run, phase) => controller?.runHeartbeat(run, phase), createApprovalTrustStore());

    const runtime = createRuntime(store.instanceId, runtimeFiles(writer, cliFixtures?.mirrors), undefined, cliFixtures?.terminal, {
      ...(cliFixtures?.probeTimeouts === undefined ? {} : { probeTimeouts: cliFixtures.probeTimeouts }),
      directPerform: createPiDirectPerform({
        dialogCache,
        getSkills: () => piSkills.promptSkills(),
        getPrompts: () => piPrompts.promptTemplates(),
        getWorkspaceDir: ctx => ctx.role?.kind === "specialist" && ctx.target?.kind === "task"
          ? resolveSpecialistDir(ctx)
          : resolveRoleDir(ctx),
        getAgentsFiles: ctx => {
          const roleTitle = ctx.role?.title ?? "";
          if (ctx.role?.kind === "specialist" && ctx.target?.kind === "task") {
            const dir = resolveSpecialistDir(ctx);
            return dir !== ctx.workspaceRoot
              ? [...piWorkspace.readAgentsFiles(dir), ...(roleTitle ? piWorkspace.readRoleAgentFiles(roleTitle, dir) : [])]
              : [];
          }
          const dir = resolveRoleDir(ctx);
          return [...piWorkspace.readAgentsFiles(dir), ...(roleTitle ? piWorkspace.readRoleAgentFiles(roleTitle, dir) : [])];
        },
        getSessionTarget: ctx => {
          if (ctx.oneShot || ctx.role?.kind !== "executive" || ctx.target?.kind !== "chat") return null;
          const msg = store.getMessage(ctx.target.messageId);
          if (msg.ephemeral) return null;
          const key = msg.chatLane === "brain" ? `brain-${msg.segmentId}` as typeof msg.segmentId : msg.segmentId;
          return piSessions.sessionTarget(key);
        },
        getMcpConfig: () => piMcp.loadPiMcpConfig(),
        mcpLogPath: piMcp.logPath,
        onMcpToolCall: async (ctx, toolName, args, signal) => {
          const blocked = mcpArgumentDenial(args, { fullAccess: store.fullAccessState().enabled, writerRoot: writer.root });
          if (blocked) return { allow: false, reason: blocked };
          const liveRun = ctx.runId ? controller?.activeRun(ctx.runId) : undefined;
          if (!liveRun) return { allow: false, reason: "run_not_active" };
          const params: Record<string, string> = {};
          for (const [k, v] of Object.entries(args)) {
            if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") params[k] = String(v).slice(0, 120);
          }
          const decision = await approvals.gate({
            run: liveRun, tool: toolName, summary: `调用 MCP 工具 ${toolName}`, parameters: params, signal,
          });
          return decision.approved ? { allow: true } : { allow: false, reason: "owner_denied" };
        },
        onSessionReady: (ctx, control) => {
          if (!ctx.runId || !controller) return () => {};
          return controller.registerSessionControl(ctx.runId, control);
        },
      }),
    });

    const hindsight = memory = createManagedHindsight(writer, store, runtime, hindsightFixture, dialogCache.clear);
    const learning = createLearning(store, semantic ?? hindsight.adapter, { writer, kit, runtime });
    stopExpiry = learning.observeExpiry();
    const appRestart = appRestartService = createAppRestartService(writer, store, {
      sessions: piSessions, releaseManager,
      submitMessage: input => {
        if (!controller) throw new Error("Host not ready");
        return controller.submitMessage(input);
      },
      onChatSettled: (messageId, listener) => controller ? controller.onChatSettled(messageId, listener) : () => {},
      ...(fixture ? { offlineFixture: true } : {}),
    });
    const asyncWork = createAsyncWork(
      readOnlyWork(kit, resolvedEngines.browser, join(writer.root, "pi-tmp"), () => store.toolsPolicy().builtinBrowser),
      task => controller?.workProgress({ kind: "async", task }, task.segmentId, { messageId: task.messageId }),
      task => controller?.wakeAfterAsyncWork(task),
    );
    const coordination = createCoordinationTools(store, asyncWork, missionWorkspaces, {
      supplementBrain: (segmentId, supplement, mode) => {
        if (!controller) throw new Error("Host not ready");
        return controller.supplementBrain(segmentId, supplement, mode);
      },
      resolveWorkspaceRoot: () => piWorkspace.resolvedDir(),
      requireStaffModel: pick => requireTools(runtime, pick),
      submitMessage: input => {
        if (!controller) throw new Error("Host not ready");
        return controller.submitMessage(input);
      },
      submitBrainEscalation: input => {
        if (!controller) throw new Error("Host not ready");
        return controller.submitBrainEscalation(input);
      },
      scheduleMission: id => {
        if (!controller) throw new Error("Host not ready");
        controller.scheduleMission(id);
      },
      onMissionOpened: id => {
        if (!controller) throw new Error("Host not ready");
        return controller.onMissionOpened(id);
      },
    });
    const runtimeOps = createRuntimeOps(runtime, store, () => {
      const mcp = piMcp.list(), skills = piSkills.catalog(), routines = routinesService?.list() ?? [];
      return { mcp: { count: mcp.length, enabled: mcp.filter(item => item.enabled).length },
        skills: { count: skills.skills.length }, routines: { count: routines.length, enabled: routines.filter(item => item.enabled).length } };
    });
    let handle: ReturnType<typeof companyCommands> | undefined;
    const selfManage = createSelfManagement({ store, runtime, approvals, mcp: piMcp,
      org: createOrgManagement({ store, runtime, missionWorkspaces, skills: kit.skills }),
      routines: () => {
        if (!routinesService) throw new Error("Host not ready");
        return routinesService;
      },
      execute: (command, signal) => handle?.(command, signal) ?? Promise.resolve({ ok: false, code: "unavailable" }),
    });
    const dockerHelper = dockerService = createDockerHelper({ writer, runtime });
    const remoteGateway: RemoteGateway = gateway = createRemoteGateway({ writer, store, runtime, approvals,
      dispatchCommand: (cmd, signal) => {
        if (cmd && typeof cmd === "object" && "kind" in cmd && typeof cmd.kind === "string" && cmd.kind.startsWith("desktop.runtime."))
          return Promise.resolve({ ok: false, code: "denied" });
        return dispatchCommand(cmd, signal);
      },
      orchestrator: () => { if (!controller) throw Error("Host not ready"); return controller; },
      ...(consoleDist ? { consoleDist } : {}),
    });
    const chatTools = createChatTools(writer.root, store, piWorkspace, approvals, learning, resolvedEngines, kit.imports,
      provider => runtime.view().channels.find(c => c.id === provider)?.kind,
      ctx => resolveSpecialistDir(ctx), assistantVault, appRestart,
      () => controller ? {
        pauseMission: controller.pauseMission,
        resumeMission: controller.resumeMission,
        cancelMission: controller.cancelMission,
        restoreMission: controller.restoreMission,
        respondApproval: controller.respondApproval,
        scheduleMission: controller.scheduleMission,
        applyHeadPaused: controller.applyPaused,
        assertHeadResume: repoQueue.assertQueuedCanResume,
        onHeadResumed: controller.onHeadResumed,
      } : undefined, missionWorkspaces, workerWorktrees, coordination, piMcp, runtimeOps, repoQueue, stageCards, selfManage, legacyFixture ? undefined : {
        guard, onFrame: (run, callId, phase) => controller?.hostAction(run, callId, phase),
      }, legacyFixture, nativeBackend, { ...(hostOverlay ? { hostOverlay } : {}), peerTools: createPeerTools(store, approvals, remoteGateway) });

    const localAsr = asrService = createLocalAsrService(writer, runtime);
    const localTts = ttsService = createLocalTtsService(writer, runtime, localAsr.installer);
    const localKws = kwsService = createLocalKwsService(writer, runtime, localAsr.installer);
    const voice = createVoiceService(writer, runtime, {
      localAsr, localTts, localKws,
      allowedModels: () => store.getCompany().allowedModels,
      chatRoutes: () => store.chatRoutes(),
    });
    const routineHealth = createRoutineHealthGuard({ store, hindsight, local: store.learning(learningPolicy),
      onFileDefect(defect, clientId) {
        if (!controller) throw Error("controller_unavailable");
        const message = controller.submitMessage({ clientId, chatLane: "brain",
          content: `系统巡检确认新缺陷（${defect.fp}）。请安排现有维护组按仓库排队处理，不抢占。核查语义引擎重启配额耗尽和本地降级。` });
        const unsubscribe = controller.onChatSettled(message.id, () => {
          unsubscribe(); routineHealth.link(defect.fp, message.id, store);
        });
      },
    });
    const orchestrator = controller = createCompanyOrchestrator(store, runtime, [], kit, learning, piSkills, {
      patrol: { onRoutineTick: routineHealth.tick },
      prompts: piPrompts, sessions: piSessions, workspace: piWorkspace, writerRoot: writer.root, chatTools, approvals, worktrees: workerWorktrees,
      missionWorkspaces, vault: assistantVault, repoQueue, voice, ...(hostOverlay ? { hostOverlay } : {}), ...(nativeBackend ? { nativeBackend } : {}),
    });
    if (releaseManager.getStatus().txId) orchestrator.releaseBridge().publish(releaseManager.getStatus());
    localAsr.onChange(orchestrator.voiceAsrChanged);
    localTts.onChange(orchestrator.voiceTtsChanged);
    localKws.onChange(orchestrator.voiceKwsChanged);
    const extChannels = extChannelsService = createExtChannelsService(writer, runtime, {
      store,
      orchestrator,
      approvals,
      voice,
    });
    const proactiveEngine = proactive = createProactiveEngine({ store, runtime, notifyChannel: extChannels.send });
    const routines = routinesService = createRoutines(writer, store, input => orchestrator.submitMessage(input), {
      notifyChannel: (channelId, text, signal) => extChannels.send(channelId, text, signal),
      onChatSettled: orchestrator.onChatSettled,
    });
    hindsight.onChange(orchestrator.hindsightChanged);
    desktop.onChange(orchestrator.desktopChanged);
    stopDecisions = mirrorHeadDecisions(writer, store, orchestrator.headDecisionChanged);
    const commandHandler = handle = companyCommands(store, runtime, orchestrator, kit, hindsight, desktop, {
      lifecycleStatus: releaseManager.getStatus, roleAvatars: createRoleAvatars(writer.root), remoteGateway, dockerHelper, skills: piSkills, sessions: piSessions, workspace: piWorkspace, missionWorkspaces, desktopPrefs,
      mcp: piMcp, prompts: piPrompts, approvals, routines, proactiveEngine, voice, localAsr, localTts, localKws,
      ...(orchestrator.voiceMode ? { voiceMode: orchestrator.voiceMode } : {}), extChannels, vault: assistantVault, asyncWork,
      worktrees: workerWorktrees, repoQueue, stageCards, stageSandbox, dialogCache,
    });
    const pending = new Set<Promise<unknown>>();
    let closing = false, release: Promise<void> | undefined;
    let drained: Promise<PromiseSettledResult<unknown>[]> | undefined;
    async function dispatchCommand(command: unknown, signal: AbortSignal): ReturnType<typeof commandHandler> {
      if (closing || signal.aborted) return { ok: false, code: "unavailable" };
      const job = commandHandler(command, signal);
      pending.add(job);
      try { return await job; } finally { pending.delete(job); }
    }
    const bindNativeBridge = internal?.nativeWitness
      ? (boot: Parameters<typeof bridge.bind>[0], port: number) => {
        const witnessBound = bridge.bind(boot, port);
        if (witnessBound !== "bound") return witnessBound;
        const nativeBound = nativeClient.bind(boot, port);
        if (nativeBound !== "bound") {
          bridge.close();
          return nativeBound;
        }
        return "bound" as const;
      }
      : undefined;
    const router = routeInternalCommands(dispatchCommand, bindNativeBridge);
    const service = ipc = internal?.trial?.ipc ?? await startIpc(store.instanceId, store.bootId, router);
    const localControl = ownerSocket = await startOwnerSocket(writer, dispatchCommand, undefined, { bootId: store.bootId });
    await remoteGateway.start();
    void proactiveEngine.start();
    extChannels.start();
    stopArchivedPurge = createArchivedDepartmentPurgeObserver(store, {
      onPurged: id => { missionWorkspaces.clearDepartmentWorkspace(id); },
    }).start();
    if (!semantic) setImmediate(hindsight.boot);
    if (!fixture && process.env[product.envPrefix + "OFFLINE"] !== "1" && store.toolsPolicy().assistantDesktop && desktopPrefs.get().enabled) {
      setImmediate(() => { void desktop.execute({ kind: "desktop.start" }).catch(() => {}); });
    }
    setImmediate(() => { if (!closing) orchestrator.sweepWatchdog(); });
    appRestart.scheduleStartupResume();
    async function drain() {
      closing = true;
      bridge.close();
      nativeClient.close();
      dialogCache.clear();
      desktop.seal();
      stopExpiry?.(); stopDecisions?.();
      stopArchivedPurge?.();
      appRestart.close();
      routines.close();
      voice.stop();
      approvals.clearAll();
      const results = await Promise.allSettled([dockerHelper.close(), remoteGateway.close(), service.close(), localControl.close(), asyncWork.close(), hindsight.close(),
        localTts.close(), localKws.close(), localAsr.close(), extChannels.close(),
        orchestrator.close(), proactiveEngine.close(), stageSandbox.close()]);
      await Promise.allSettled([...pending]);
      return results;
    }
    async function close() {
      const results = await (drained ??= drain());
      // A failed desktop release needs the same live writer to recheck ownership on retry.
      try { await desktop.close(); } catch (error) { release = undefined; throw error; }
      try {
        await managed?.driverManager.close();
        for (const result of results) if (result.status === "rejected") throw result.reason;
      } finally { store.close(); }
    }
    internal?.trial?.bind(router);
    return { recovery, bootstrap: service.bootstrap, close: () => release ??= close() };
  } catch (error) {
    bridge.close();
    nativeClient.close();
    dialogCache.clear();
    lifecycle?.seal();
    stopExpiry?.(); stopDecisions?.();
    stopArchivedPurge?.();
    appRestartService?.close();
    routinesService?.close();
    try {
      await Promise.allSettled([dockerService?.close(), gateway?.close(), ipc?.close(), ownerSocket?.close(), ttsService?.close(), kwsService?.close(),
        asrService?.close(), extChannelsService?.close(), controller?.close(), memory?.close(), proactive?.close(), stageSandbox.close()]);
      await lifecycle?.close();
    } finally { store.close(); }
    throw error;
  }
}
