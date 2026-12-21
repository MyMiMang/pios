import { join } from "node:path";
import { openCompanyWithWriter } from "../../packages/company/src/index.ts";
import { acquireWriter, createDesktopLifecycle, runtimeFiles, toolFiles, startIpc, type CuaFixture,
  type DesktopCli, type DesktopLifecycle, type DesktopLifecycleFixture, type Fixture, type MirrorFixtures } from "../../packages/platform/src/index.ts";
import { createCdpBrowserEngine, createManagedDesktopEngine, createManagedHostControl, createToolKit,
  type ToolEngines } from "../../packages/tools/src/index.ts";
import {
  createPiDirectPerform, createPiMcpHub, createPiPromptsStore, createPiSessionStore, createPiSkillsAdapter,
  createPiWorkspaceConfig,
} from "../../packages/pi-adapter/src/index.ts";
import type { SemanticAdapter } from "../../packages/learning/src/index.ts";
import { createManagedHindsight, type ManagedHindsight } from "./hindsight.ts";
import type { HindsightFixture } from "../../packages/platform/src/hindsight-install.ts";
import { createAppRestartService, type AppRestartService } from "./app-restart.ts";
import { createAsyncWork, readOnlyWork } from "./async-work.ts";
import { createChatApprovals } from "./chat-approvals.ts";
import { createAssistantVaultService } from "./assistant-vault.ts";
import { createChatTools } from "./chat-tools.ts";
import { createCoordinationTools } from "./coordination-tools.ts";
import { createExtChannelsService } from "./ext-channels.ts";
import { createLearning } from "./learning.ts";
import { createMissionWorkspaces } from "./mission-workspaces.ts";
import { PRODUCT_MANIFEST as product, type MissionId, type RunId } from "../../packages/contracts/src/index.ts";
import { createRuntime, validateArguments, type TerminalAuth } from "../../packages/runtime/src/index.ts";
import { companyCommands } from "./commands.ts";
import { createCompanyOrchestrator } from "./orchestrator.ts";
import { createRoutines, type RoutinesService } from "./routines.ts";
import { createVoiceService } from "./voice.ts";
import { createWorkerWorktrees } from "./worker-worktree.ts";

const MCP_BLOCKED_TEXT = /(?:~|\/|\$HOME)(?:\/|\\)?\.(?:ssh|aws|gnupg|pi|agents)|library\/keychains|\/etc\/shadow|\bid_(?:rsa|ed25519|ecdsa)\b|\.env(?:\.[a-z0-9_-]+)?/i;

function hasBlockedMcpArg(value: unknown, depth = 0): boolean {
  if (depth > 12) return true;
  if (typeof value === "string") return MCP_BLOCKED_TEXT.test(value);
  if (Array.isArray(value)) return value.some(v => hasBlockedMcpArg(v, depth + 1));
  if (value && typeof value === "object") return Object.values(value).some(v => hasBlockedMcpArg(v, depth + 1));
  return false;
}

/** The only production composition root. No raw company handle or model credential crosses the pipe. */
export async function startHost(fixture?: Fixture, engines: ToolEngines = {}, semantic?: SemanticAdapter,
  cliFixtures?: { mirrors?: MirrorFixtures; terminal?: TerminalAuth }, driverFixture?: CuaFixture,
  hindsightFixture?: HindsightFixture, desktopCli?: DesktopCli | DesktopLifecycleFixture) {
  if ((cliFixtures || driverFixture || hindsightFixture || desktopCli !== undefined) &&
    (!fixture || process.env[product.envPrefix + "OFFLINE"] !== "1")) throw Error("Not a fixture");
  const writer = acquireWriter(fixture);
  const store = openCompanyWithWriter(writer);
  let memory: ManagedHindsight | undefined;
  let stopExpiry: (() => void) | undefined;
  let lifecycle: DesktopLifecycle | undefined;
  let controller: ReturnType<typeof createCompanyOrchestrator> | undefined;
  let routinesService: RoutinesService | undefined;
  let appRestartService: AppRestartService | undefined;
  try {
    // null explicitly disables discovery; only a production writer can select the real CLI.
    const desktop = lifecycle = createDesktopLifecycle(writer, fixture ? desktopCli ?? null : undefined);
    // A fixture without an explicit driver must never start a real browser during an offline test.
    const drivers = !fixture && !engines.browser ? { ...engines, browser: createCdpBrowserEngine() } : engines;
    const withDesktop = drivers.desktop ? drivers : { ...drivers, desktop: createManagedDesktopEngine(desktop) };
    const managed = engines.host ? undefined :
      createManagedHostControl(writer, () => store.toolsPolicy().hostControl, driverFixture);
    const resolvedEngines: ToolEngines = managed ? { ...withDesktop, host: managed.driver } : withDesktop;
    const kit = createToolKit(toolFiles(writer), store, resolvedEngines, managed?.driverManager);

    const piSkills = createPiSkillsAdapter(writer, kit.skills);
    const piSessions = createPiSessionStore(writer);
    const piWorkspace = createPiWorkspaceConfig(writer);
    const missionWorkspaces = createMissionWorkspaces(writer.root, piWorkspace);
    const workerWorktrees = createWorkerWorktrees(writer.root, piWorkspace, missionWorkspaces);
    const assistantVault = createAssistantVaultService(writer);
    const piMcp = createPiMcpHub(writer);
    const piPrompts = createPiPromptsStore(writer);

    const resolveSpecialistDir = (ctx: { runId?: RunId | null; missionId?: MissionId | null; workspaceRoot: string }): string =>
      (ctx.runId ? workerWorktrees.worktreePathForRun(ctx.runId) : null) ??
      missionWorkspaces.dirForMission(ctx.missionId) ??
      (store.fullAccessState().enabled ? piWorkspace.resolvedDir() : ctx.workspaceRoot);

    const approvals = createChatApprovals(store, (card, attempt, messageId) => {
      controller?.chatApproval(card, attempt, messageId);
    });

    const runtime = createRuntime(store.instanceId, runtimeFiles(writer, cliFixtures?.mirrors), undefined, cliFixtures?.terminal, {
      directPerform: createPiDirectPerform({
        getSkills: () => piSkills.promptSkills(),
        getPrompts: () => piPrompts.promptTemplates(),
        getWorkspaceDir: ctx => ctx.role?.kind === "specialist" && ctx.target?.kind === "task"
          ? resolveSpecialistDir(ctx)
          : piWorkspace.resolvedDir(),
        getAgentsFiles: ctx => {
          const roleTitle = ctx.role?.title ?? "";
          if (ctx.role?.kind === "specialist" && ctx.target?.kind === "task") {
            const dir = resolveSpecialistDir(ctx);
            return dir !== ctx.workspaceRoot
              ? [...piWorkspace.readAgentsFiles(dir), ...(roleTitle ? piWorkspace.readRoleAgentFiles(roleTitle, dir) : [])]
              : [];
          }
          return [...piWorkspace.readAgentsFiles(), ...(roleTitle ? piWorkspace.readRoleAgentFiles(roleTitle) : [])];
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
          try { validateArguments(args, 0, "third_party"); }
          catch { return { allow: false, reason: "forged_identity" }; }
          if (hasBlockedMcpArg(args)) return { allow: false, reason: "protected_path" };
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

    const hindsight = memory = createManagedHindsight(writer, store, runtime, hindsightFixture);
    const learning = createLearning(store, semantic ?? hindsight.adapter, { writer, kit });
    stopExpiry = learning.observeExpiry();
    const appRestart = appRestartService = createAppRestartService(writer, store, {
      sessions: piSessions,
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
    );
    const coordination = createCoordinationTools(store, asyncWork, missionWorkspaces, {
      resolveWorkspaceRoot: () => piWorkspace.resolvedDir(),
      submitMessage: input => {
        if (!controller) throw new Error("Host not ready");
        return controller.submitMessage(input);
      },
      scheduleMission: id => {
        if (!controller) throw new Error("Host not ready");
        controller.scheduleMission(id);
      },
    });
    const chatTools = createChatTools(writer.root, store, piWorkspace, approvals, learning, resolvedEngines, kit.imports,
      provider => runtime.view().channels.find(c => c.id === provider)?.kind,
      ctx => resolveSpecialistDir(ctx), assistantVault, appRestart,
      () => controller ? {
        pauseMission: controller.pauseMission,
        resumeMission: controller.resumeMission,
        cancelMission: controller.cancelMission,
        respondApproval: controller.respondApproval,
        scheduleMission: controller.scheduleMission,
      } : undefined, missionWorkspaces, workerWorktrees, coordination);

    const orchestrator = controller = createCompanyOrchestrator(store, runtime, [], kit, learning, piSkills, {
      prompts: piPrompts, sessions: piSessions, workspace: piWorkspace, chatTools, approvals, worktrees: workerWorktrees,
      missionWorkspaces, vault: assistantVault,
    });
    const voice = createVoiceService(writer, runtime);
    const extChannels = createExtChannelsService(writer, runtime);
    const routines = routinesService = createRoutines(writer, store, input => orchestrator.submitMessage(input), {
      notifyChannel: (channelId, text, signal) => extChannels.send(channelId, text, signal),
      onChatSettled: orchestrator.onChatSettled,
    });
    hindsight.onChange(orchestrator.hindsightChanged);
    desktop.onChange(orchestrator.desktopChanged);
    const handle = companyCommands(store, runtime, orchestrator, kit, hindsight, desktop, {
      skills: piSkills, sessions: piSessions, workspace: piWorkspace, mcp: piMcp, prompts: piPrompts, approvals,
      routines, voice, extChannels, vault: assistantVault, asyncWork,
    });
    const pending = new Set<Promise<unknown>>();
    let closing = false, release: Promise<void> | undefined;
    let drained: Promise<PromiseSettledResult<unknown>[]> | undefined;
    const service = await startIpc(store.instanceId, store.bootId, async (command, signal) => {
      if (closing) return { ok: false, code: "unavailable" };
      const job = handle(command, signal);
      pending.add(job);
      try { return await job; } finally { pending.delete(job); }
    });
    if (!semantic) setImmediate(hindsight.boot);
    appRestart.scheduleStartupResume();
    async function drain() {
      closing = true;
      desktop.seal();
      stopExpiry?.();
      appRestart.close();
      routines.close();
      voice.stop();
      approvals.clearAll();
      const results = await Promise.allSettled([service.close(), asyncWork.close(), hindsight.close(), orchestrator.close()]);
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
    return { bootstrap: service.bootstrap, close: () => release ??= close() };
  } catch (error) {
    lifecycle?.seal();
    stopExpiry?.();
    appRestartService?.close();
    routinesService?.close();
    try {
      await Promise.allSettled([controller?.close(), memory?.close()]);
      await lifecycle?.close();
    } finally { store.close(); }
    throw error;
  }
}
