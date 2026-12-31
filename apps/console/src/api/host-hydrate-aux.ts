import type {
  ArtifactSummary, BusinessCommand, BusinessReply, CompanyEventEnvelope, ConsoleSnapshot,
  EvolutionView, MessageId, MessageResult, MissionId, MissionTree, PageSummary, RoleId,
  RuleBook, RunId, ToolPolicy, WorkerScene,
} from "@pios/contracts";
import { selectMessagesNeedingResult } from "./host-sync-coalescer.ts";
import type { CommandErrorContext } from "./ipc-errors.ts";
import {
  collectMissionLifecycleUpdates, collectMissionSelfHealSignals, type SelfHealSignal,
} from "./self-heal-format.ts";

export type CallBusinessFn = <C extends BusinessCommand>(
  command: C,
  context?: CommandErrorContext,
) => Promise<BusinessReply<C>>;

export type BusinessDispatchLane = "poll" | "throttled_read" | "vip_write";

const READ_ONLY_EXACT_KINDS: ReadonlySet<string> = new Set([
  "console.snapshot",
  "runtime.view",
  "cli.status",
  "tools.policy.get",
  "tools.capabilities",
  "host.driver.status",
  "scene.list",
  "rule.list",
  "evolution.list",
  "artifact.list",
  "mission.tree",
  "message.result",
  "events.after",
  "stream.after",
  "browser.frame",
  "desktop.view",
  "desktop.status",
  "desktop.runtime.status",
  "desktop.auto_start.get",
  "permissions.get",
  "memory.hindsight.status",
  "import.read_chunk",
  "workspace.dir.get",
  "voice.config.get",
  "voice.mode.status",
]);

const READ_ONLY_SUFFIXES: readonly string[] = [
  ".list",
  ".view",
  ".status",
  ".get",
  ".catalog",
  ".snapshot",
  ".tree",
  ".result",
  ".diff",
  ".search",
  ".capabilities",
  ".history",
  ".deliveries",
  ".effects",
  ".audit",
  ".preview",
];

/**
 * Classifies a business command into:
 * - `poll`: long-lived wait loops (must not occupy bounded read semaphore slots),
 * - `throttled_read`: snapshot/hydration/list/status reads (bounded by desktop <= 4 / remote <= 3),
 * - `vip_write`: user mutations & control commands (never starved behind background resync reads).
 */
export function classifyBusinessCommandLane(command: BusinessCommand): BusinessDispatchLane {
  if (command.kind === "stream.after" || command.kind === "events.after") {
    const waitMs = "waitMs" in command ? command.waitMs : undefined;
    return waitMs === 0 ? "throttled_read" : "poll";
  }
  if (command.kind === "ext.channels.weixin.qr_poll") {
    return "poll";
  }
  if (READ_ONLY_EXACT_KINDS.has(command.kind)) {
    return "throttled_read";
  }
  if (READ_ONLY_SUFFIXES.some(suffix => command.kind.endsWith(suffix))) {
    return "throttled_read";
  }
  return "vip_write";
}

export interface HostAuxiliaryState {
  toolPolicy: ToolPolicy | null;
  ruleBook: RuleBook | null;
  evolution: EvolutionView | null;
  workerScenes: readonly WorkerScene[];
  artifacts: readonly ArtifactSummary[];
  missionTrees: Record<string, MissionTree>;
  readonly completedTrees: Record<string, MissionTree>;
  readonly messageResults: Record<string, MessageResult>;
  readonly releasedSummaries: Record<string, PageSummary>;
  selfHealSignals: Readonly<Record<string, SelfHealSignal>>;
  selfHealHydrated: boolean;
  missionLifecycleUpdates: Readonly<Record<string, string>>;
}

export function createHostAuxiliaryHydrator(deps: {
  readonly callBusiness: CallBusinessFn;
  readonly isInitialized: () => boolean;
}) {
  const state: HostAuxiliaryState = {
    toolPolicy: null,
    ruleBook: null,
    evolution: null,
    workerScenes: [],
    artifacts: [],
    missionTrees: {},
    completedTrees: {},
    messageResults: {},
    releasedSummaries: {},
    selfHealSignals: {},
    selfHealHydrated: false,
    missionLifecycleUpdates: {},
  };

  async function fetchScenes(): Promise<void> {
    try {
      const list = await deps.callBusiness({ kind: "scene.list" }, "browser_control");
      state.workerScenes = list.scenes;
      state.toolPolicy = list.policy;
      for (const sc of list.scenes) {
        if (sc.browser?.state === "takeover_requested" || sc.browser?.state === "human_control") {
          delete state.releasedSummaries[sc.roleId];
        }
      }
    } catch {
      // Preserve last observed scenes if scene polling transiently fails.
    }
  }

  async function fetchMissionTrees(snapshot: ConsoleSnapshot): Promise<void> {
    const nextTrees: Record<string, MissionTree> = {};
    await Promise.allSettled(
      snapshot.missions.map(async m => {
        nextTrees[m.id] = await deps.callBusiness({ kind: "mission.tree", missionId: m.id });
        delete state.completedTrees[m.id];
      }),
    );
    state.missionTrees = nextTrees;
  }

  async function hydrateAuxiliary(snapshot: ConsoleSnapshot, full = false): Promise<void> {
    if (!deps.isInitialized()) return;

    const repliedIds = new Set(
      snapshot.replies.map(r => r.messageId).filter((x): x is MessageId => x !== null),
    );
    const liveMsgIds = new Set(
      snapshot.running
        .filter(r => r.target.kind === "chat")
        .map(r => (r.target.kind === "chat" ? r.target.messageId : null))
        .filter((x): x is MessageId => x !== null),
    );
    const unreplied = selectMessagesNeedingResult(
      snapshot.messages,
      repliedIds,
      liveMsgIds,
      state.messageResults,
      full,
    );

    const replaySelfHeal = (!state.selfHealHydrated || full) && snapshot.missions.length > 0
      ? deps.callBusiness({ kind: "events.after", cursor: Math.max(0, snapshot.cursor - 120), waitMs: 0 })
        .then(page => {
          state.selfHealSignals = collectMissionSelfHealSignals(page.events, full ? {} : state.selfHealSignals);
          state.missionLifecycleUpdates = collectMissionLifecycleUpdates(
            page.events,
            full ? {} : state.missionLifecycleUpdates,
          );
          state.selfHealHydrated = true;
        })
        .catch(() => { /* ignore if replay cursor unavailable */ })
      : Promise.resolve();

    // All calls pass through the transport's bounded read gate, capping live IPC concurrency.
    await Promise.allSettled([
      fetchMissionTrees(snapshot),
      replaySelfHeal,
      deps.callBusiness({ kind: "artifact.list" })
        .then(list => { state.artifacts = list; })
        .catch(() => { state.artifacts = snapshot.recent; }),
      deps.callBusiness({ kind: "rule.list" }, "learning_rule").then(v => { state.ruleBook = v; }),
      deps.callBusiness({ kind: "evolution.list" }, "learning_evolution").then(v => { state.evolution = v; }),
      fetchScenes(),
      ...unreplied.map(msg =>
        deps.callBusiness({ kind: "message.result", messageId: msg.id }).then(res => {
          state.messageResults[msg.id] = res;
        }),
      ),
    ]);

    const completedRevById = new Map<MissionId, number>();
    const deliverableMissions = new Set<MissionId>();
    for (const art of snapshot.recent) deliverableMissions.add(art.missionId);
    for (const art of state.artifacts) {
      if (art.kind === "deliverable") deliverableMissions.add(art.missionId);
    }
    for (const m of snapshot.completedMissions ?? []) {
      deliverableMissions.add(m.id);
      completedRevById.set(m.id, m.rev);
    }
    for (const ev of state.evolution?.evidence ?? []) {
      if (ev.missionId) deliverableMissions.add(ev.missionId);
    }
    const pendingCompletedIds = [...deliverableMissions].filter(mId => {
      if (state.missionTrees[mId]) return false;
      if (full) return true;
      const cached = state.completedTrees[mId];
      if (!cached) return true;
      const latestRev = completedRevById.get(mId);
      return latestRev !== undefined && cached.root.rev !== latestRev;
    });
    if (pendingCompletedIds.length > 0) {
      await Promise.allSettled(
        pendingCompletedIds.map(mId =>
          deps.callBusiness({ kind: "mission.tree", missionId: mId }).then(tree => {
            state.completedTrees[mId] = tree;
          }),
        ),
      );
    }
  }

  function recordEventsPage(events: readonly CompanyEventEnvelope[]): void {
    if (events.length === 0) return;
    state.selfHealSignals = collectMissionSelfHealSignals(events, state.selfHealSignals);
    state.missionLifecycleUpdates = collectMissionLifecycleUpdates(events, state.missionLifecycleUpdates);
    state.selfHealHydrated = true;
  }

  function recordMissionTree(missionId: MissionId, tree: MissionTree): void {
    if (tree.root.controlState === "completed" || tree.root.controlState === "cancelled") {
      state.completedTrees[missionId] = tree;
      delete state.missionTrees[missionId];
    } else {
      state.missionTrees = { ...state.missionTrees, [missionId]: tree };
      delete state.completedTrees[missionId];
    }
  }

  function resetOnUninitialized(): void {
    state.ruleBook = null;
    state.evolution = null;
    state.workerScenes = [];
    state.artifacts = [];
    state.missionTrees = {};
    state.selfHealSignals = {};
    state.missionLifecycleUpdates = {};
    state.selfHealHydrated = false;
  }

  function findRoleIdForRun(snapshot: ConsoleSnapshot, runId: RunId): RoleId | null {
    const sc = state.workerScenes.find(s => s.runId === runId);
    if (sc) return sc.roleId;
    const run = snapshot.running.find(r => r.id === runId);
    return run?.roleId ?? null;
  }

  return {
    state,
    fetchScenes,
    fetchMissionTrees,
    hydrateAuxiliary,
    recordEventsPage,
    recordMissionTree,
    resetOnUninitialized,
    findRoleIdForRun,
  };
}
