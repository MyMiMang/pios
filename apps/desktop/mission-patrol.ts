import type { CompanyStore } from "../../packages/company/src/index.ts";
import type { MissionId, MissionTree, Run, RunId, TaskId } from "../../packages/contracts/src/index.ts";
import type { RepoQueueService } from "./repo-queue.ts";
import { guarded, type createSelfHealController } from "./self-heal.ts";

export type MissionPatrolOptions = Readonly<{
  onRoutineTick?: (at: number) => void;
  patrolIntervalMs?: number;
  headTakeoverIdleMs?: number;
  headTakeoverCooldownMs?: number;
  brainEscalationIdleMs?: number;
  stalledHeadEscalationMs?: number;
  brainEscalationCooldownMs?: number;
  maxBrainEscalationsPerEpoch?: number;
  specialistCheckMs?: number;
  /** Advisory only; must not wake the executive or schedule the mission. */
  onLongRunningSpecialist?: (run: Run, elapsedMs: number) => void;
}>;

type PatrolHeal = Pick<ReturnType<typeof createSelfHealController>, "sweepGhostMissions" | "isMissionBackingOff">;
const occupied = (r: Run) => ["queued", "running", "waiting_approval", "draining"].includes(r.state);
const ms = (value: number | undefined, fallback: number) =>
  value !== undefined && Number.isSafeInteger(value) && value >= 0 ? value : fallback;

export function createMissionPatrol(store: CompanyStore, scheduleRoot: (id: MissionId) => void,
  heal: PatrolHeal, repoQueue?: Pick<RepoQueueService, "reconcile">, options: MissionPatrolOptions = {}) {
  const interval = ms(options.patrolIntervalMs, 30_000);
  const headIdle = ms(options.headTakeoverIdleMs, 45_000);
  const headCooldown = ms(options.headTakeoverCooldownMs, 120_000);
  const brainIdle = ms(options.brainEscalationIdleMs, 60_000);
  const stalled = ms(options.stalledHeadEscalationMs, 30 * 60_000);
  const brainCooldown = ms(options.brainEscalationCooldownMs, 15 * 60_000);
  const brainCap = Math.min(3, ms(options.maxBrainEscalationsPerEpoch, 3));
  const specialistCheck = ms(options.specialistCheckMs, 15 * 60_000);
  const specialistNotices = new Map<RunId, number>();
  let lastSweep = -Infinity;

  function observeSpecialists(tree: MissionTree, at: number, running: Set<RunId>) {
    if (!options.onLongRunningSpecialist || tree.root.controlState !== "active") return;
    const tasks = new Map(tree.tasks.filter(t => t.depth === 2).map(t => [t.id, t]));
    for (const run of tree.runs) {
      if (run.state !== "running" || run.target.kind !== "task" || run.missionEpoch !== tree.root.epoch ||
          tasks.get(run.target.taskId)?.rev !== run.targetRev) continue;
      running.add(run.id);
      const elapsed = at - run.createdAt;
      if (elapsed < specialistCheck || at - (specialistNotices.get(run.id) ?? -Infinity) < specialistCheck) continue;
      specialistNotices.set(run.id, at);
      try { options.onLongRunningSpecialist(run, elapsed); }
      catch { /* A failed advisory must not interrupt patrol or retry in a tight loop. */ }
    }
  }

  function inspect(tree: MissionTree, at: number) {
    const { root } = tree;
    const activity = store.getMissionPatrolActivity(root.id, root.epoch);
    const quiet = at - activity.lastActivityAt;
    const canEscalate = activity.brainEscalations.length < brainCap &&
      at - (activity.brainEscalations.at(-1) ?? -Infinity) >= brainCooldown;
    const latest = new Map<TaskId, Run>();
    for (const r of tree.runs) if (r.target.kind === "task" && r.missionEpoch === root.epoch) latest.set(r.target.taskId, r);
    const failedParents = new Set(tree.tasks.filter(t => t.depth === 2 && t.state === "failed").map(t => t.parentTaskId));
    const candidates = tree.tasks.filter(t => t.depth === 1 && !tree.pendingHeadDecisions?.some(d => d.taskId === t.id) && ["queued", "failed", "returned"].includes(t.state)).map(head => {
      const run = latest.get(head.id), current = run?.targetRev === head.rev ? run : undefined;
      const spent = !!current && (activity.exhaustedRunIds.has(current.id) ||
        (current.state === "failed" && store.isRunCircuitOpen(current.id)));
      const takeoverAt = activity.headTakeovers.get(head.id);
      const hasFailedChild = failedParents.has(head.id);
      const stuck = hasFailedChild && takeoverAt !== undefined && at - Math.max(activity.lastProgressAt, takeoverAt) >= stalled;
      return { head, spent, stuck, takeoverAt, hasFailedChild };
    });
    // Try every healthy department before involving the brain, even in a multi-department project.
    if (quiet >= headIdle) for (const { head, spent, stuck, takeoverAt, hasFailedChild } of candidates) {
      if (!hasFailedChild || spent || stuck || at - (takeoverAt ?? -Infinity) < headCooldown) continue;
      if (store.patrolWakeHead(head.id, "失败子任务长时间无人接管，请组长接手")) { scheduleRoot(root.id); return; }
    }
    if (!canEscalate) return;
    for (const { head, spent, stuck } of candidates) {
      if (!(quiet >= brainIdle && (head.state === "failed" || spent)) && !stuck) continue;
      if (store.patrolEscalateToExecutive(root.id, head.id, stuck ? "组长已接管但长期没有推进" : "组长失败或自愈耗尽，需要大脑接手")) {
        scheduleRoot(root.id);
        return;
      }
    }
  }

  function sweep(at: number, activeRunIds: readonly RunId[]) {
    if (!Number.isFinite(at) || at - lastSweep < interval) return;
    lastSweep = at;
    repoQueue?.reconcile();
    const woke = new Set(heal.sweepGhostMissions(at, activeRunIds));
    const live = new Set(activeRunIds), runningSpecialists = new Set<RunId>();
    for (const id of store.schedulingWork().missions) {
      const skipTakeover = woke.has(id) || heal.isMissionBackingOff(id);
      if (skipTakeover && !options.onLongRunningSpecialist) continue;
      const tree = store.getMissionTree(id);
      observeSpecialists(tree, at, runningSpecialists);
      if (skipTakeover || tree.root.controlState !== "active" || tree.runs.some(r => occupied(r) || live.has(r.id)) || guarded(tree)) continue;
      inspect(tree, at);
    }
    for (const id of specialistNotices.keys()) if (!runningSpecialists.has(id)) specialistNotices.delete(id);
    try { options.onRoutineTick?.(at); } catch { /* Routine checks must not interrupt mission patrol. */ }
  }

  return { sweep };
}
