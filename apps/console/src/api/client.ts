import type {
  ApiDiscoveryInput, ApprovalId, ArtifactId, ArtifactSummary, BrowserLiveFrame, BrowserSessionView,
  BrowserTarget, BusinessCommand, BusinessReply, ChannelTestResult, CliChannelKind, CliStatus,
  CompanyCommand, CompanySetup, ConsoleSnapshot, DepartmentId, DiscoveryResult, EventPage,
  EvolutionView, Identity, InboxMessage, MessageId, MessageInput, MessageResult, MissionId,
  MissionTree, ModelPick, ModelRef, PageSummary, RoleId, RuleBook, RunId, RuntimeQuotaRefreshResult,
  RuntimeView, SettingsChange, StreamPage, ToolPolicy, ToolSwitches, WorkerScene,
} from "@pios/contracts";
import { connect } from "../handshake.ts";
import { createFastMessageSubmitter } from "./client-optimistic.ts";
import { createHostCoordination } from "./coordination-client.ts";
import { createHostHeadDecisions } from "./host-head-decisions.ts";
import { emptyHostSnapshot, projectHostSnapshot } from "./host-projection.ts";
import { createHostHindsight } from "./host-hindsight.ts";
import { createHostLearning } from "./host-learning.ts";
import { createHostPermissions } from "./host-permissions.ts";
import { createHostPhase3 } from "./host-phase3.ts";
import { createHostPiExtras } from "./host-pi-extras.ts";
import { createHostRemote } from "./host-remote.ts";
import { createSyncCoalescer, selectMessagesNeedingResult, type SyncOptions } from "./host-sync-coalescer.ts";
import { createHostToolsAdmin } from "./host-tools-admin.ts";
import { ConsoleApiError, parseIpcEnvelope, type CommandErrorContext } from "./ipc-errors.ts";
import { bootstrapRemoteWebHost, type RemoteWebInfo } from "./remote-web-client.ts";
import { collectMissionLifecycleUpdates, collectMissionSelfHealSignals, type SelfHealSignal } from "./self-heal-format.ts";
import { createHostStageCards } from "./stage-cards-client.ts";
import type {
  ChannelUpdateChange, ConsoleProjection, ConsoleTransport, GrowthLearning, HireInput, HostGateStatus,
  TakeoverState,
} from "./types.ts";

type HostCommandInvoke = (command: string, args?: Readonly<Record<string, unknown>>) => Promise<unknown>;

interface TauriInternalsWindow extends Window {
  __TAURI_INTERNALS__?: { readonly invoke?: HostCommandInvoke };
}

function resolveHostInvoke(): HostCommandInvoke | undefined {
  const w = window as TauriInternalsWindow;
  const coreInvoke = w.__TAURI__?.core?.invoke as HostCommandInvoke | undefined;
  if (typeof coreInvoke === "function") return coreInvoke;
  const internalInvoke = w.__TAURI_INTERNALS__?.invoke;
  if (typeof internalInvoke === "function") return internalInvoke;
  return undefined;
}

export function createHostTransport(
  invokeRaw: HostCommandInvoke,
  options?: { readonly now?: () => number; readonly lowFreqTtlMs?: number },
): ConsoleTransport {
  let runtimeView: RuntimeView | null = null;
  let cliStatus: CliStatus | null = null;
  let toolPolicy: ToolPolicy | null = null;
  let ruleBook: RuleBook | null = null;
  let evolution: EvolutionView | null = null;
  let workerScenes: readonly WorkerScene[] = [];
  let initialized = false;
  let snapshot: ConsoleSnapshot = emptyHostSnapshot();
  let artifacts: readonly ArtifactSummary[] = [];
  let missionTrees: Record<string, MissionTree> = {};
  const completedTrees: Record<string, MissionTree> = {};
  const messageResults: Record<string, MessageResult> = {};
  const releasedSummaries: Record<string, PageSummary> = {};
  let selfHealSignals: Readonly<Record<string, SelfHealSignal>> = {};
  let selfHealHydrated = false;
  let missionLifecycleUpdates: Readonly<Record<string, string>> = {};

  function buildProjection(): ConsoleProjection {
    return projectHostSnapshot({
      initialized,
      snapshot,
      runtimeView,
      cliStatus,
      toolPolicy,
      toolCapabilities: toolsAdmin.state.toolCapabilities,
      hostDriverStatus: toolsAdmin.state.hostDriverStatus,
      importedFiles: toolsAdmin.state.importedFiles,
      skills: toolsAdmin.state.skills,
      skillCatalog: toolsAdmin.state.skillCatalog,
      mcpExtensions: toolsAdmin.state.mcpExtensions,
      ruleBook,
      evolution,
      workerScenes,
      releasedSummaries,
      artifacts,
      missionTrees,
      completedTrees,
      messageResults,
      selfHealSignals, missionLifecycleUpdates,
    });
  }

  async function callBusiness<C extends BusinessCommand>(
    command: C,
    context: CommandErrorContext = "general",
  ): Promise<BusinessReply<C>> {
    let raw: unknown;
    try { raw = await invokeRaw("company_command", { command }); }
    catch (err) { if (err instanceof ConsoleApiError) throw err; throw new ConsoleApiError("transport_error", context); }
    const envelope = parseIpcEnvelope<BusinessReply<C>>(raw);
    if (!envelope) {
      throw new ConsoleApiError("identity_mismatch", context);
    }
    if (!envelope.ok) {
      throw new ConsoleApiError(envelope.code, context, envelope.reason, envelope.detail);
    }
    return envelope.value;
  }

  async function fetchScenes(): Promise<void> {
    try {
      const list = await callBusiness({ kind: "scene.list" }, "browser_control");
      workerScenes = list.scenes;
      toolPolicy = list.policy;
      for (const sc of list.scenes) {
        if (sc.browser?.state === "takeover_requested" || sc.browser?.state === "human_control") {
          delete releasedSummaries[sc.roleId];
        }
      }
    } catch {
      // Preserve last observed scenes if scene polling transiently fails.
    }
  }

  async function fetchMissionTrees(): Promise<void> {
    const nextTrees: Record<string, MissionTree> = {};
    await Promise.allSettled(
      snapshot.missions.map(async m => {
        nextTrees[m.id] = await callBusiness({ kind: "mission.tree", missionId: m.id });
        delete completedTrees[m.id];
      }),
    );
    missionTrees = nextTrees;
  }

  async function hydrateAuxiliary(full = false): Promise<void> {
    if (!initialized) return;

    const repliedIds = new Set(snapshot.replies.map(r => r.messageId).filter((x): x is MessageId => x !== null));
    const liveMsgIds = new Set(
      snapshot.running
        .filter(r => r.target.kind === "chat")
        .map(r => (r.target.kind === "chat" ? r.target.messageId : null))
        .filter((x): x is MessageId => x !== null),
    );
    const unreplied = selectMessagesNeedingResult(snapshot.messages, repliedIds, liveMsgIds, messageResults, full);

    // Wave A: run all independent auxiliary lookups concurrently instead of serially.
    const replaySelfHeal = (!selfHealHydrated || full) && snapshot.missions.length > 0
      ? callBusiness({ kind: "events.after", cursor: Math.max(0, snapshot.cursor - 120), waitMs: 0 })
        .then(page => {
          selfHealSignals = collectMissionSelfHealSignals(page.events, full ? {} : selfHealSignals);
          missionLifecycleUpdates = collectMissionLifecycleUpdates(page.events, full ? {} : missionLifecycleUpdates);
          selfHealHydrated = true;
        })
        .catch(() => { /* ignore if replay cursor unavailable */ })
      : Promise.resolve();
    await Promise.allSettled([
      fetchMissionTrees(),
      replaySelfHeal,
      callBusiness({ kind: "artifact.list" })
        .then(list => { artifacts = list; })
        .catch(() => { artifacts = snapshot.recent; }),
      callBusiness({ kind: "rule.list" }, "learning_rule").then(v => { ruleBook = v; }),
      callBusiness({ kind: "evolution.list" }, "learning_evolution").then(v => { evolution = v; }),
      fetchScenes(),
      ...unreplied.map(msg =>
        callBusiness({ kind: "message.result", messageId: msg.id }).then(res => { messageResults[msg.id] = res; }),
      ),
    ]);

    // Wave B: concurrently hydrate missing (or changed/full-forced) completed mission trees.
    const completedRevById = new Map<MissionId, number>();
    const deliverableMissions = new Set<MissionId>();
    for (const art of snapshot.recent) deliverableMissions.add(art.missionId);
    for (const art of artifacts) {
      if (art.kind === "deliverable") deliverableMissions.add(art.missionId);
    }
    for (const m of snapshot.completedMissions ?? []) {
      deliverableMissions.add(m.id);
      completedRevById.set(m.id, m.rev);
    }
    for (const ev of evolution?.evidence ?? []) {
      if (ev.missionId) deliverableMissions.add(ev.missionId);
    }
    const pendingCompletedIds = [...deliverableMissions].filter(mId => {
      if (missionTrees[mId]) return false;
      if (full) return true;
      const cached = completedTrees[mId];
      if (!cached) return true;
      const latestRev = completedRevById.get(mId);
      return latestRev !== undefined && cached.root.rev !== latestRev;
    });
    if (pendingCompletedIds.length > 0) {
      await Promise.allSettled(
        pendingCompletedIds.map(mId =>
          callBusiness({ kind: "mission.tree", missionId: mId }).then(tree => { completedTrees[mId] = tree; }),
        ),
      );
    }
  }

  async function executeSync(opts: { readonly full: boolean }): Promise<ConsoleProjection> {
    const [rtRes, , , , snapRes] = await Promise.allSettled([
      callBusiness({ kind: "runtime.view" }, "runtime_settings").then(v => { runtimeView = v; }),
      callBusiness({ kind: "cli.status" }, "cli_manage").then(v => { cliStatus = v; }),
      callBusiness({ kind: "tools.policy.get" }, "tools_policy").then(v => { toolPolicy = v; }),
      toolsAdmin.hydrateAlways(opts.full),
      callBusiness({ kind: "console.snapshot" }, "onboarding"),
    ]);
    if (rtRes.status === "rejected") throw rtRes.reason;
    if (snapRes.status === "rejected") {
      const err = snapRes.reason;
      if (err instanceof ConsoleApiError && err.code === "not_found") {
        initialized = false;
        snapshot = emptyHostSnapshot();
        ruleBook = null;
        evolution = null;
        workerScenes = [];
        artifacts = [];
        missionTrees = {};
        selfHealSignals = {}; missionLifecycleUpdates = {};
        selfHealHydrated = false;
        return buildProjection();
      }
      throw err;
    }
    snapshot = snapRes.value;
    initialized = true;
    await hydrateAuxiliary(opts.full);
    return buildProjection();
  }

  const syncCoalescer = createSyncCoalescer(executeSync);
  const syncAll = (opts?: SyncOptions): Promise<ConsoleProjection> => syncCoalescer.run(opts);

  const toolsAdmin = createHostToolsAdmin({
    callBusiness,
    syncAll,
    buildProjection,
    isInitialized: () => initialized,
    ...(options?.now ? { now: options.now } : {}),
    ...(options?.lowFreqTtlMs !== undefined ? { lowFreqTtlMs: options.lowFreqTtlMs } : {}),
  });

  function findRoleIdForRun(runId: RunId): RoleId | null {
    const sc = workerScenes.find(s => s.runId === runId);
    if (sc) return sc.roleId;
    const run = snapshot.running.find(r => r.id === runId);
    return run?.roleId ?? null;
  }

  return {
    mode: "host",
    desktop: {
      execute: command => callBusiness(command),
      view: () => callBusiness({ kind: "desktop.view" }),
      listFiles: () => callBusiness({ kind: "desktop.files.list" }),
      pushFile: (name, dataBase64) => callBusiness({ kind: "desktop.files.push", name, dataBase64 }),
      pullFile: name => callBusiness({ kind: "desktop.files.pull", name }),
      removeFile: name => callBusiness({ kind: "desktop.files.remove", name }),
      getAutoStart: () => callBusiness({ kind: "desktop.autostart.get" }),
      setAutoStart: enabled => callBusiness({ kind: "desktop.autostart.set", enabled }),
    },
    hindsight: createHostHindsight(callBusiness),
    permissions: createHostPermissions(callBusiness),
    pi: createHostPiExtras({
      callBusiness,
      syncAll,
      buildProjection,
      isInitialized: () => initialized,
      refreshSkills: toolsAdmin.refreshSkills,
    }),
    phase3: createHostPhase3({ callBusiness, syncAll, isInitialized: () => initialized }),
    coordination: createHostCoordination(callBusiness),
    stageCards: createHostStageCards(callBusiness),
    remote: createHostRemote(callBusiness),
    headDecisions: createHostHeadDecisions({ callBusiness, syncAll, buildProjection }),
    async load(opts?: SyncOptions) {
      return syncAll(opts);
    },
    async forceFullSync() {
      toolsAdmin.invalidateLowFreq();
      return syncAll({ full: true });
    },
    invalidateToolsCache() {
      toolsAdmin.invalidateLowFreq();
    },
    async refreshRuntimeView() {
      const [rtRes] = await Promise.allSettled([
        callBusiness({ kind: "runtime.view" }, "runtime_settings").then(v => { runtimeView = v; }),
        callBusiness({ kind: "cli.status" }, "cli_manage").then(v => { cliStatus = v; }),
      ]);
      if (rtRes.status === "rejected") throw rtRes.reason;
      return buildProjection();
    },
    async refreshScenes() {
      if (!initialized) return buildProjection();
      await Promise.allSettled([fetchScenes(), fetchMissionTrees()]);
      return buildProjection();
    },
    async initializeCompany(setup: CompanySetup) {
      await callBusiness({ kind: "company.initialize", setup }, "onboarding");
      return syncAll();
    },
    async changeSettings(change: SettingsChange) {
      runtimeView = await callBusiness(
        change,
        change.kind === "channel.remove" ? "channel_remove" : change.kind === "channel.update" ? "channel_update" : "runtime_settings",
      );
      try {
        cliStatus = await callBusiness({ kind: "cli.status" }, "cli_manage");
      } catch {
        // Keep prior cliStatus if unavailable.
      }
      if (initialized) return syncAll();
      return buildProjection();
    },
    async updateChannel(change: ChannelUpdateChange) {
      runtimeView = await callBusiness(change, "channel_update");
      return initialized ? syncAll() : buildProjection();
    },
    async clearAccountCooldown(channel: string, accountId?: string) {
      runtimeView = await callBusiness(
        { kind: "account.cooldown.clear", channel, ...(accountId !== undefined ? { accountId } : {}) },
        "runtime_settings",
      );
      return buildProjection();
    },
    async discoverChannelModels(input: ApiDiscoveryInput): Promise<DiscoveryResult> {
      return callBusiness({ kind: "channel.models.discover", ...input }, "api_discovery");
    },
    async testChannel(input: ApiDiscoveryInput & { readonly modelId?: string }): Promise<ChannelTestResult> {
      return callBusiness({ kind: "channel.test", ...input }, "api_test");
    },
    async removeChannel(channelId: string, expectedRevision: number) {
      runtimeView = await callBusiness({ kind: "channel.remove", channelId, expectedRevision }, "channel_remove");
      try { cliStatus = await callBusiness({ kind: "cli.status" }, "cli_manage"); } catch { /* keep prior */ }
      return initialized ? syncAll() : buildProjection();
    },
    async getCliStatus(): Promise<CliStatus> {
      cliStatus = await callBusiness({ kind: "cli.status" }, "cli_manage");
      return cliStatus;
    },
    async installCli(channelKind: CliChannelKind, proxyId?: string | null): Promise<CliStatus> {
      cliStatus = await callBusiness(
        { kind: "cli.install", channelKind, ...(proxyId !== undefined ? { proxyId } : {}) },
        "cli_manage",
      );
      return cliStatus;
    },
    async cancelCli(channelKind: CliChannelKind, accountId?: string): Promise<CliStatus> {
      cliStatus = await callBusiness(
        { kind: "cli.cancel", channelKind, ...(accountId ? { accountId } : {}) },
        "cli_manage",
      );
      return cliStatus;
    },
    async startCliLogin(channel: string, accountId: string): Promise<CliStatus> {
      cliStatus = await callBusiness({ kind: "cli.login.start", channel, accountId }, "cli_manage");
      return cliStatus;
    },
    async cancelCliLogin(channel: string, accountId: string): Promise<CliStatus> {
      cliStatus = await callBusiness({ kind: "cli.login.cancel", channel, accountId }, "cli_manage");
      return cliStatus;
    },
    async probeCli(channel: string, accountId: string, syncChannel?: boolean) {
      const res = await callBusiness(
        { kind: "cli.probe", channel, accountId, ...(syncChannel !== undefined ? { syncChannel } : {}) },
        "cli_manage",
      );
      cliStatus = res.status;
      runtimeView = res.runtimeView;
      return { status: res.status, projection: initialized ? await syncAll() : buildProjection() };
    },
    async refreshRuntimeQuota(
      channel?: string,
      accountId?: string,
    ): Promise<RuntimeQuotaRefreshResult & { readonly projection: ConsoleProjection }> {
      const res = await callBusiness(
        {
          kind: "runtime.quota.refresh",
          ...(channel ? { channel } : {}),
          ...(accountId ? { accountId } : {}),
        },
        "cli_manage",
      );
      runtimeView = res.runtimeView;
      cliStatus = res.cliStatus;
      return { ...res, projection: buildProjection() };
    },
    async logoutCli(channel: string, accountId: string): Promise<CliStatus> {
      cliStatus = await callBusiness({ kind: "cli.logout", channel, accountId }, "cli_manage");
      try { runtimeView = await callBusiness({ kind: "runtime.view" }, "runtime_settings"); } catch { /* keep prior */ }
      return cliStatus;
    },
    async setToolPolicy(expectedRev: number, patch: Partial<ToolSwitches>) {
      toolPolicy = await callBusiness({ kind: "tools.policy.set", expectedRev, patch }, "tools_policy");
      toolsAdmin.invalidateLowFreq();
      if (initialized) return syncAll();
      return buildProjection();
    },
    ...toolsAdmin.methods,
    async updateAllowedModels(models: readonly ModelRef[], expectedRulesEpoch: number) {
      await callBusiness({ kind: "company.models", models, expectedRulesEpoch }, "company_models");
      return syncAll();
    },
    async submitMessage(message: MessageInput) {
      const ctx: CommandErrorContext = message.targetMissionId ? "message_submit_mission" : "general";
      const receipt: InboxMessage = await callBusiness({ kind: "message.submit", message }, ctx);
      const projection = await syncAll();
      return { projection, receipt };
    },
    submitMessageFast: createFastMessageSubmitter({
      submitBusiness: (message, ctx) => callBusiness({ kind: "message.submit", message }, ctx),
      getSnapshot: () => snapshot, setSnapshot: next => { snapshot = next; },
      buildProjection, triggerBackgroundSync: () => syncAll(),
    }),
    async dispatch(command: CompanyCommand) {
      const ctx: CommandErrorContext = command.kind === "decision.respond"
        ? "approval"
        : command.kind === "company.models"
          ? "company_models"
          : "general";
      await callBusiness(command, ctx);
      return syncAll();
    },
    async missionTree(missionId: MissionId) {
      const tree = await callBusiness({ kind: "mission.tree", missionId });
      if (tree.root.controlState === "completed" || tree.root.controlState === "cancelled") {
        completedTrees[missionId] = tree;
        delete missionTrees[missionId];
      } else {
        missionTrees = { ...missionTrees, [missionId]: tree };
        delete completedTrees[missionId];
      }
      return tree;
    },
    approvalAuditPage: cursor => callBusiness({ kind: "events.after", cursor, limit: 500, waitMs: 0 }),
    async eventsAfter(cursor: number, waitMs?: number): Promise<EventPage> {
      const page = await callBusiness({
        kind: "events.after",
        cursor,
        ...(waitMs !== undefined ? { waitMs } : {}),
      });
      if (page.events.length > 0) {
        selfHealSignals = collectMissionSelfHealSignals(page.events, selfHealSignals);
        missionLifecycleUpdates = collectMissionLifecycleUpdates(page.events, missionLifecycleUpdates);
        selfHealHydrated = true;
      }
      return page;
    },
    async streamAfter(cursor: number, bootId?: string, waitMs?: number): Promise<StreamPage> {
      return callBusiness({
        kind: "stream.after",
        cursor,
        ...(bootId ? { bootId } : {}),
        ...(waitMs !== undefined ? { waitMs } : {}),
      });
    },
    async messageResult(messageId: MessageId): Promise<MessageResult> {
      const res = await callBusiness({ kind: "message.result", messageId });
      messageResults[messageId] = res;
      return res;
    },
    async listArtifacts(missionId?: MissionId) {
      const list = await callBusiness({
        kind: "artifact.list",
        ...(missionId ? { missionId } : {}),
      });
      if (!missionId) artifacts = list;
      return list;
    },
    async acceptArtifact(id: ArtifactId, note: string) {
      await callBusiness({ kind: "artifact.accept", id, note }, "artifact");
      return syncAll();
    },
    async exportArtifact(id: ArtifactId) {
      return callBusiness({ kind: "artifact.export", id }, "artifact");
    },
    async requestArtifactRevision(id: ArtifactId, clientId: string, instruction: string) {
      const receipt = await callBusiness(
        { kind: "artifact.revise.request", id, clientId, instruction },
        "artifact_revise",
      );
      const projection = await syncAll();
      return { projection, receipt };
    },
    async takeoverBrowser(runId: RunId, missionId: MissionId, expectedEpoch: number) {
      const roleId = findRoleIdForRun(runId);
      const session: BrowserSessionView = await callBusiness(
        { kind: "browser.takeover", runId, missionId, expectedEpoch },
        "browser_control",
      );
      if (session.state === "human_control" && roleId) {
        delete releasedSummaries[roleId];
      }
      const projection = await syncAll();
      return { projection, session };
    },
    async releaseBrowser(runId: RunId, missionId: MissionId, expectedEpoch: number) {
      const roleId = findRoleIdForRun(runId);
      const summary: PageSummary = await callBusiness(
        { kind: "browser.release", runId, missionId, expectedEpoch },
        "browser_release",
      );
      if (roleId) {
        releasedSummaries[roleId] = summary;
      }
      const projection = await syncAll();
      return { projection, summary };
    },
    async getBrowserFrame(target: BrowserTarget): Promise<BrowserLiveFrame | null> {
      return callBusiness(
        { kind: "browser.frame", runId: target.runId, missionId: target.missionId, expectedEpoch: target.expectedEpoch },
        "browser_control",
      );
    },
    async confirmEffects(missionId: MissionId, runId: RunId, expectedEpoch: number, note: string) {
      await callBusiness({ kind: "effects.confirm", missionId, runId, expectedEpoch, note });
      return syncAll();
    },
    async cancelMission(missionId: MissionId, expectedEpoch: number) {
      await callBusiness({ kind: "mission.cancel", missionId, expectedEpoch });
      return syncAll();
    },
    async restoreMission(missionId: MissionId, expectedEpoch: number, note?: string) {
      await callBusiness({ kind: "mission.restore", missionId, expectedEpoch, ...(note ? { note } : {}) });
      selfHealHydrated = false;
      return syncAll();
    },
    ...createHostLearning({
      callBusiness,
      syncAll,
      setRuleBook: next => { ruleBook = next; },
    }),
    async hireSpecialist(_input: HireInput) { return { projection: buildProjection(), newRoleId: snapshot.executive.id }; },
    async swapRoleModel(_roleId: RoleId, _model: ModelPick) { return buildProjection(); },
    async setTakeover(_roleId: RoleId, _next: TakeoverState) { return buildProjection(); },
    async updateBrowserScene(_roleId: RoleId) { return buildProjection(); },
    async reviseFile(artifactId: ArtifactId) { return { projection: buildProjection(), newArtifactId: artifactId }; },
    async setLearningStatus(_id: string, _status: GrowthLearning["status"]) { return buildProjection(); },
    async testLearning(_id: string) { return buildProjection(); },
    async addRule(_text: string) { return buildProjection(); },
    async toggleRule(_id: string) { return buildProjection(); },
    async deleteRule(_id: string) { return buildProjection(); },
    async toggleSetting(_key) { return buildProjection(); },
    async switchAgyAccount(_accountId: string) { return buildProjection(); },
    async pauseAll() {
      for (const m of snapshot.missions) {
        if (m.controlState === "active") {
          await callBusiness({ kind: "mission.pause", missionId: m.id, expectedEpoch: m.epoch });
        }
      }
      return syncAll();
    },
    async resumeAll() {
      for (const m of snapshot.missions) {
        if (m.controlState === "paused" && !snapshot.missionQueue?.[m.id]) {
          await callBusiness({ kind: "mission.resume", missionId: m.id, expectedEpoch: m.epoch });
        }
      }
      return syncAll();
    },
  };
}

export function isDevDemoRequested(): boolean {
  if (!import.meta.env.DEV) return false;
  try {
    return new URLSearchParams(window.location.search).get("demo") === "1";
  } catch {
    return false;
  }
}

export async function bootstrapConsoleHost(opts?: { readonly onRemoteUnauthorized?: (info: RemoteWebInfo) => void }): Promise<HostGateStatus> {
  if (import.meta.env.DEV && isDevDemoRequested()) {
    const mod = await import("./demo-transport.ts");
    const scenario = new URLSearchParams(window.location.search).get("scenario");
    const initial = scenario === "onboarding" ? "onboarding" : scenario === "empty" ? "empty" : "default";
    return { state: "ready", identity: null, transport: mod.createDemoTransport(initial) };
  }
  const invoke = resolveHostInvoke();
  if (!invoke) return bootstrapRemoteWebHost(createHostTransport, opts?.onRemoteUnauthorized);
  try {
    const identity: Identity = await connect(((cmd: "verify_sidecar") => invoke(cmd)) as Parameters<typeof connect>[0]);
    return { state: "ready", identity, transport: createHostTransport(invoke) };
  } catch {
    return { state: "blocked" };
  }
}

export type { ApprovalId, DepartmentId };
