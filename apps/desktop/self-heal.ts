import { CompanyError, type CompanyStore } from "../../packages/company/src/index.ts";
import type { CompanyEventEnvelope, ContextBudgetSnapshot, IncidentRecord, MissionId, MissionTree, Run, RunId, Task, TaskId } from "../../packages/contracts/src/index.ts";
import { assertCleanSyntax, assertNamesAllowed, partitionNonGitScopes, type ScopeConflict } from "../../packages/platform/src/index.ts";

import { buildHandoffNudge, resolveContinuationContext } from "./context-handoff.ts";
import { blockedTaskIds, isTransientFailure, ready } from "./dispatch.ts";
import type { WorktreeWip } from "./worker-worktree.ts";

export type FailureTier = "L0" | "L1" | "L2" | "L3";
const automatic = new Set(["missing_delivery", "tool_spin", "tool_error_loop", "read_only_spin", "stalled", "context_too_long"]);
const soft = new Set([...automatic, "run_failed", "circuit_open", "timeout", "conflict"]);
const actionable = new Set(["blocker_scope_request", "blocker_dependency", "unmerged_worktrees", "context_budget_exceeded",
  "run_budget_exceeded", "turn_limit", "duplicate_or_excess_call", "response_too_large"]);
const branchContinuation = new Set(["context_too_long", "run_budget_exceeded", "stalled"]);

export function classifyFailureTier(failureKey?: string | null, detail?: Readonly<Record<string, unknown>>): FailureTier {
  if (detail?.allAccountsExhausted === true || detail?.requiresModelSwitch === true || detail?.requiresOwner === true) return "L3";
  // Typed upstream protocol faults use the same bounded L0 path as transport failures.
  // Bare invalid_payload remains a hard failure: persisted keys carry no error provenance.
  if (failureKey && isTransientFailure(failureKey)) return "L0";
  if (failureKey && soft.has(failureKey)) return "L1";
  if (failureKey && actionable.has(failureKey)) return "L2";
  return "L3"; // Unrecognized failures never become retryable by default.
}

export const isRecoverableClosureFailure = (key?: string | null) => key != null && (soft.has(key) || isTransientFailure(key));
const retryCap = (max: number) => Number.isFinite(max) ? Math.max(0, Math.min(2, Math.trunc(max))) : 2;
const occupied = (r: Run) => ["queued", "running", "waiting_approval", "draining"].includes(r.state);
const lastClosure = (tree: MissionTree) => tree.runs.findLast(r => r.target.kind === "mission" &&
  r.targetRev === tree.root.rev && r.missionEpoch === tree.root.epoch);
const currentTaskRun = (tree: MissionTree, t: Task) => tree.runs.findLast(r => r.target.kind === "task" &&
  r.target.taskId === t.id && r.targetRev === t.rev && r.missionEpoch === tree.root.epoch);
const blockedIncident = (i: IncidentRecord) => i.state !== "resolved" && (
  i.kind === "unknown_effects" || i.kind === "policy_violation" || i.escalatedTo === "owner" ||
  classifyFailureTier(i.failureKey ?? i.kind, i.detail) === "L3");
export const guarded = (tree: MissionTree) => tree.unresolvedEffects.length > 0 || tree.approvals.some(a => a.state === "pending") ||
  tree.incidents.some(blockedIncident);

function passedCoverage(children: readonly Task[], ids: readonly string[]) {
  const passed = children.filter(t => t.state === "passed");
  const coverage = new Set(passed.flatMap(t => t.criteriaIds));
  return !children.length || (passed.length > 0 && children.every(t => t.state === "passed" || t.state === "cancelled") &&
    ids.every(id => coverage.has(id)));
}

/** A failed closure is ready only after a durable retry grant for that attempt. */
export function canRetryClosureForRev(store: CompanyStore, tree: MissionTree, maxRetriesPerRev = 2) {
  const { root } = tree, last = lastClosure(tree);
  if (root.controlState !== "active" || guarded(tree) || tree.runs.some(r => r.target.kind === "mission" && occupied(r)) ||
      !passedCoverage(tree.tasks.filter(t => t.depth === 1), root.acceptance.map(c => c.id))) return false;
  if (last?.state !== "failed") return true;
  if (!isRecoverableClosureFailure(last.failureKey) || store.isRunCircuitOpen(last.id)) return false;
  const count = store.countSelfHealEvents(root.id, "mission", root.id, root.epoch, root.rev);
  if (!count || count > retryCap(maxRetriesPerRev)) return false;
  return missionEvents(store, root.id, tree.cursor).some(e => e.kind === "mission.closure_retried" &&
    e.payload.epoch === root.epoch && e.payload.rev === root.rev && e.payload.runId === last.id);
}

const dependenciesPassed = (tree: MissionTree, taskId: TaskId) => tree.dependencies.filter(d => d.dependent === taskId)
  .every(d => tree.tasks.some(t => t.id === d.prerequisite && t.state === "passed"));

/** A head can yield without claiming delivery while a direct child is making durable progress. */
export function canYieldForRunningChildren(tree: MissionTree, run: Run) {
  if (run.target.kind !== "task" || tree.root.controlState !== "active" || tree.unresolvedEffects.length) return false;
  const { taskId } = run.target;
  if (!tree.tasks.some(t => t.id === taskId && t.depth === 1 && t.rev === run.targetRev) || run.missionEpoch !== tree.root.epoch) return false;
  return tree.tasks.some(t => t.parentTaskId === taskId && ["running", "queued", "returned"].includes(t.state) &&
    (tree.runs.some(r => r.target.kind === "task" && r.target.taskId === t.id && occupied(r) &&
      r.missionEpoch === tree.root.epoch && r.targetRev === t.rev) ||
      (t.state !== "running" && dependenciesPassed(tree, t.id))));
}

export function buildClosureNudge(store: CompanyStore, run: Run, options?: {
  unmergedWorktrees?: readonly { taskId: TaskId; branch: string }[];
}): string | null {
  if (!run.missionId || run.target.kind === "chat" || store.getRun(run.id).state !== "running") return null;
  const tree = store.getMissionTree(run.missionId);
  if (tree.root.controlState !== "active" || tree.unresolvedEffects.length) return null;
  const targetId = run.target.kind === "task" ? run.target.taskId : null;
  const task = tree.tasks.find(t => t.id === targetId);
  if (task?.depth === 1 && canYieldForRunningChildren(tree, run)) return null;
  if (task?.depth === 2) return "尚未正式交稿。请调用 artifact.submit 提交 kind=deliverable 的真实成品；仅写总结或保存草稿不算交付。";
  const merge = options?.unmergedWorktrees?.filter(w => !task || tree.tasks.some(t => t.id === w.taskId && t.parentTaskId === task.id));
  const action = run.target.kind === "mission" ? "总控大脑：请调用 mission.complete" : "组长：请调用 task.report";
  if (merge?.length) return `${action} 前先核验并合入分支；不要绕过门禁：\n${merge.slice(0, 24).map(w =>
    `${w.taskId}: ${JSON.stringify(w.branch.slice(0, 240))}`).join("\n")}`;
  const ready = run.target.kind === "mission" ? store.preflightMissionCompletion(run.id, null) : store.preflightTaskReport(run.id, null);
  if (!ready.ok && ready.reason === "children_not_ready") return `${action} 前先处理本轮验收前置：${ready.error}。不得虚报交付。`;
  const ids = !ready.ok && "availableResultArtifactIds" in ready ? ready.availableResultArtifactIds : [];
  return `${action}，result 必须是已验收正式成品的 artifactId。${ids.length ? `可用 ID：${ids.join("、")}` :
    "没有可用 ID；请先提交正式成品并完成必要验收，不能用总结正文代替。"}`;
}

function missionEvents(store: CompanyStore, id: MissionId, through: number) {
  const events: CompanyEventEnvelope[] = [];
  let cursor = 0;
  while (cursor < through) {
    const page = store.getEventsAfter(cursor, 500);
    events.push(...page.events.filter(e => e.seq <= through && e.missionId === id));
    if (!page.hasMore || page.nextCursor <= cursor) break;
    cursor = page.nextCursor;
  }
  return events;
}

function hasRunnableWork(store: CompanyStore, tree: MissionTree, unmergedTaskIds: readonly TaskId[]) {
  return ready(tree, new Set(store.pendingIncidentIds(tree.root.id)), {
    unmergedTaskIds: new Set(unmergedTaskIds), blockedTaskIds: blockedTaskIds(store, tree),
    canRetryClosure: canRetryClosureForRev(store, tree),
  }).length > 0;
}

type RetryWorktrees = {
  inspectTaskReadOnly?(id: TaskId, maxDiffBytes?: number): { branch: string } | null | undefined;
  forTask?(id: TaskId): { branch: string } | null | undefined;
  inspectWorktreeWip?(id: TaskId): WorktreeWip | null;
};
type HealOptions = {
  backoffMs?: readonly number[]; maxRetriesPerRev?: number; ghostIdleMs?: number; ghostCooldownMs?: number;
  onEvent?: (kind: string, detail: Record<string, unknown>) => void;
  /** Stage 2 supplies its authoritative branch check; failure to inspect must throw. */
  unmergedWorktreeTaskIds?: (id: MissionId) => readonly TaskId[];
  worktrees?: RetryWorktrees;
};
export function createSelfHealController(store: CompanyStore, scheduleRoot: (id: MissionId) => void, options: HealOptions = {}) {
  const timers = new Map<RunId, { missionId: MissionId; timer: ReturnType<typeof setTimeout> }>();
  const max = retryCap(options.maxRetriesPerRev ?? 2);
  let disposed = false;

  function exhaust(tree: MissionTree, run: Run, failureKey: string, tier: "L0" | "L1") {
    if (missionEvents(store, tree.root.id, tree.cursor).some(e => e.kind === "run.self_heal_exhausted" && e.entityId === run.id)) return;
    const { target } = run;
    const escalateTo = target.kind === "task" && tree.tasks.find(t => t.id === target.taskId)?.depth === 2 ? "head" : "executive";
    const detail = { by: "system", runId: run.id, epoch: run.missionEpoch, rev: run.targetRev, failureKey, escalateTo, tier };
    if (!store.escalateSelfHealExhausted(run.id, escalateTo, tier)) return;
    scheduleRoot(tree.root.id);
    options.onEvent?.("run.self_heal_exhausted", detail);
  }

  function handleL1Failure(run: Run, failureKey: string, detail?: Readonly<Record<string, unknown>>): boolean {
    const tier = classifyFailureTier(failureKey, detail);
    if (disposed || !run.missionId || run.target.kind === "chat" ||
        !(tier === "L0" || (tier === "L1" && automatic.has(failureKey))) || timers.has(run.id)) return false;
    const missionId = run.missionId, target = run.target;
    const current = () => {
      const fresh = store.getMissionTree(missionId), latest = store.getRun(run.id);
      if (fresh.root.controlState !== "active" || latest.state !== "failed" || latest.failureKey !== failureKey ||
          latest.missionEpoch !== fresh.root.epoch || guarded(fresh)) return null;
      if (target.kind === "mission") {
        if (lastClosure(fresh)?.id !== run.id || fresh.runs.some(r => r.target.kind === "mission" && occupied(r)) ||
            !passedCoverage(fresh.tasks.filter(t => t.depth === 1), fresh.root.acceptance.map(c => c.id)) ||
            options.unmergedWorktreeTaskIds?.(missionId).length) return null;
      } else {
        const task = fresh.tasks.find(t => t.id === target.taskId);
        if (!task || task.state !== "failed" || currentTaskRun(fresh, task)?.id !== run.id) return null;
      }
      return fresh;
    };
    const tree = current();
    if (!tree) return false;
    const id = target.kind === "task" ? target.taskId : missionId;
    const count = store.countSelfHealEvents(missionId, target.kind, id, tree.root.epoch, run.targetRev);
    const limit = failureKey === "context_too_long" ? Math.min(1, max) : max;
    if (count >= limit || store.isRunCircuitOpen(run.id)) { exhaust(tree, run, failureKey, tier); return false; }
    const delay = options.backoffMs?.[count] ?? (count === 0 ? 3_000 : 10_000);
    const timer = setTimeout(() => {
      timers.delete(run.id);
      try {
        if (disposed || !current()) return;
        const reason = failureKey === "context_too_long" ? "上次上下文已满；从已保存的交接或现场继续，不重放旧对话。"
          : `自动续跑：上次执行失败（${failureKey}）`;
        if (target.kind === "task") store.systemSelfHealRequeueTask(target.taskId, run.id, failureKey, reason, limit);
        else store.systemSelfHealClosureRetry(missionId, run.id, failureKey, reason, limit, options.unmergedWorktreeTaskIds?.(missionId));
        scheduleRoot(missionId);
      } catch (error) {
        if (error instanceof CompanyError && error.code === "circuit_open") exhaust(store.getMissionTree(missionId), run, failureKey, tier);
        else if (!(error instanceof CompanyError && ["denied", "conflict"].includes(error.code)))
          options.onEvent?.("self_heal.error", { missionId, runId: run.id });
      }
    }, Number.isFinite(delay) ? Math.max(0, delay) : 10_000);
    timer.unref();
    timers.set(run.id, { missionId, timer });
    return true;
  }

  function buildRetryBriefAddon(run: Run): string | null {
    if (!run.missionId || run.target.kind === "chat") return null;
    const tree = store.getMissionTree(run.missionId), target = run.target;
    const targetId = target.kind === "task" ? target.taskId : run.missionId;
    const prev = tree.runs.findLast(r => r.attempt < run.attempt && r.missionEpoch === run.missionEpoch && r.targetRev === run.targetRev &&
      (target.kind === "mission" ? r.target.kind === "mission" : r.target.kind === "task" && r.target.taskId === target.taskId));
    if (!prev || !missionEvents(store, run.missionId, tree.cursor).some(e =>
      (e.kind === "run.self_heal_scheduled" || e.kind === "mission.closure_retried") && e.payload.targetId === targetId &&
      e.payload.by === "system" && e.payload.epoch === run.missionEpoch && e.payload.rev === run.targetRev && e.payload.runId === prev.id)) return null;
    const scene = prev.checkpoint?.toolConclusions
      ? `上次中断前工具现场（含未收尾操作，续跑前请先核实状态，严禁盲目重放副作用）：\n${prev.checkpoint.toolConclusions}` : "";
    const resumeInstruction = "禁止重读 HANDOFF、ARCHITECTURE、CODE_MAP 等大文档或重扫全仓，直接按 nextStep 推进。";
    const saved = resolveContinuationContext(store, run, options.worktrees, tree);
    if (saved) {
      const branch = target.kind === "task" ? options.worktrees?.forTask?.(target.taskId)?.branch : null;
      return `自动续跑（${prev.failureKey ?? "handoff"}）：干净会话续接，从 nextStep 继续，不要重做。仍需拆分时调用 task.report_blocker。${resumeInstruction}` +
        `${scene ? `\n${scene}\n` : ""}${branch ? `沿用分支 ${branch}。` : ""}worktree 只读快照与交接状态：${JSON.stringify(saved)}`;
    }
    const parent = target.kind === "mission" ? null : target.taskId;
    const passed = tree.tasks.filter(t => t.parentTaskId === parent && t.state === "passed").slice(0, 24);
    const drafts = tree.artifacts.filter(a => a.runId === prev.id && a.kind === "draft").slice(0, 24);
    const continuation: string[] = [];
    if (target.kind === "task" && prev.failureKey && branchContinuation.has(prev.failureKey) && tree.tasks.some(t => t.id === target.taskId && t.depth === 2)) {
      let branch: string | undefined;
      try { branch = (options.worktrees?.forTask?.(target.taskId) ?? options.worktrees?.inspectTaskReadOnly?.(target.taskId))?.branch; }
      catch { /* workspace preparation keeps its own checks; a hint is optional */ }
      continuation.push("系统已保存现场并开启干净会话续接。请先核查已有改动，不要重做已完成部分；若剩余工作量仍大，请立即调用 task.report_blocker 请组长拆小。",
        ...(branch ? [`当前 worktree 分支：${JSON.stringify(branch.slice(0, 240))}`] : []));
      try {
        const wip = options.worktrees?.inspectWorktreeWip?.(target.taskId);
        if (wip) continuation.push(`worktree 只读快照：基线之后 ${wip.aheadCommits} 个提交；未提交路径（最多 20 条）：${
          JSON.stringify(wip.dirtyFiles.slice(0, 20).map(path => path.slice(0, 240)))}`);
      } catch { /* A failed WIP observation must not block the retry. */ }
    }
    return ["自动续跑：请基于已有进展继续，不要重放副作用。", resumeInstruction, `上次死因：${prev.failureKey ?? "未知"}`, ...(scene ? [scene] : []), ...continuation,
      `已通过子任务：${passed.map(t => `${t.spec.title} (${t.id})`).join("、") || "无"}`,
      `已有草稿 ID：${drafts.map(a => a.id).join("、") || "无"}`,
      `检查点（仅供参考）：${prev.checkpoint ? JSON.stringify(prev.checkpoint, (key, value: unknown) => key === "toolConclusions" ? undefined : value).slice(0, 2_000) : "无"}`,
      `任务备注：${tree.tasks.find(t => t.id === parent)?.reviewNote ?? "无"}`].join("\n");
  }

  function isMissionBackingOff(id: MissionId) {
    for (const timer of timers.values()) if (timer.missionId === id) return true;
    return false;
  }

  function sweepGhostMissions(nowMs: number, activeRuns: Iterable<RunId>, hasPendingTimer?: (id: MissionId) => boolean,
    checkReady?: (id: MissionId) => boolean) {
    const woke: MissionId[] = [];
    if (disposed || !Number.isFinite(nowMs)) return woke;
    const live = new Set(activeRuns);
    for (const id of store.schedulingWork().missions) {
      if (hasPendingTimer?.(id) || isMissionBackingOff(id)) continue;
      const unmerged = options.unmergedWorktreeTaskIds?.(id) ?? [];
      const before = store.getMissionTree(id);
      const cancelled = store.reconcileSupersededTasks(id, unmerged);
      const tree = cancelled.length ? store.getMissionTree(id) : before;
      if (tree.root.controlState !== "active" || guarded(tree) || tree.runs.some(r => occupied(r) || live.has(r.id))) continue;
      const history = missionEvents(store, id, before.cursor);
      const at = history.findLast(e => e.kind !== "mission.ghost_wakeup")?.createdAt ?? nowMs;
      const wake = history.findLast(e => e.kind === "mission.ghost_wakeup")?.createdAt ?? -Infinity;
      if (nowMs - at < (options.ghostIdleMs ?? 60_000) || nowMs - wake < (options.ghostCooldownMs ?? 120_000)) continue;
      const runnable = hasRunnableWork(store, tree, unmerged);
      if (runnable) {
        if (checkReady && !checkReady(id)) continue;
      } else {
        const last = lastClosure(tree);
        if (!(last?.state === "failed" && last.failureKey && handleL1Failure(last, last.failureKey))) continue;
      }
      const detail = { by: "system", epoch: tree.root.epoch, rev: tree.root.rev };
      store.recordSelfHealEvent(id, "mission", id, tree.root.rev, "mission.ghost_wakeup", "巡检发现项目静默，重新唤醒调度", detail);
      if (runnable) scheduleRoot(id);
      options.onEvent?.("mission.ghost_wakeup", { missionId: id, ...detail });
      woke.push(id);
    }
    return woke;
  }

  function cancelForMission(missionId: MissionId) {
    for (const [id, entry] of timers) if (entry.missionId === missionId) { clearTimeout(entry.timer); timers.delete(id); }
  }
  function dispose() {
    disposed = true;
    for (const entry of timers.values()) clearTimeout(entry.timer);
    timers.clear();
  }
  return { handleL1Failure, buildRetryBriefAddon, sweepGhostMissions, cancelForMission, dispose,
    isBackingOff: (id: RunId) => timers.has(id), isMissionBackingOff };
}

export type SelfHealOptions = Readonly<{
  backoffMs?: readonly number[]; maxRetriesPerRev?: number; ghostIdleMs?: number; ghostCooldownMs?: number;
}>;

export function createOrchestratorSelfHeal(store: CompanyStore, scheduleRoot: (id: MissionId) => void,
  worktrees?: RetryWorktrees & { unmergedTaskIds(id: MissionId): readonly TaskId[] }, options?: SelfHealOptions) {
  const unmergedForMission = (id: MissionId): readonly TaskId[] => worktrees?.unmergedTaskIds(id) ?? [];
  return {
    ...createSelfHealController(store, scheduleRoot, { ...options, ...(worktrees ? { worktrees } : {}), unmergedWorktreeTaskIds: unmergedForMission }),
    unmergedForMission,
    readyOptions: (tree: MissionTree) => ({ unmergedTaskIds: new Set(unmergedForMission(tree.root.id)), blockedTaskIds: blockedTaskIds(store, tree),
      canRetryClosure: canRetryClosureForRev(store, tree, options?.maxRetriesPerRev) }),
    prerequisiteIdsFor(run: Run): readonly TaskId[] {
      const { target, missionId } = run;
      return target.kind === "task" && missionId ? store.getMissionTree(missionId).dependencies
        .filter(d => d.dependent === target.taskId).map(d => d.prerequisite) : [];
    },
    beforeAccept(run: Run, gateway: { wouldMissDelivery(hasSupplement?: boolean): boolean;
      pendingUnmerged(): readonly { taskId: TaskId; branch: string }[] }, hasSupplement: boolean, state?: { terminal: boolean; budget: ContextBudgetSnapshot; handoffRequired: boolean }) {
      if (state?.terminal) return null;
      if (state?.handoffRequired) return { nudge: buildHandoffNudge(state.budget) };
      if (!gateway.wouldMissDelivery(hasSupplement)) return null;
      const nudge = buildClosureNudge(store, run, { unmergedWorktrees: gateway.pendingUnmerged() });
      return nudge ? { nudge } : null;
    },
  };
}

type InlineScopeResult = { approved: true; grantedPath: string } | { approved: false;
  reason: "invalid_path" | "protected_path" | "forbidden_by_task" | "scope_conflict"; detail: string; conflicts?: readonly ScopeConflict[] };
const protectedPart = /^(?:\.(?:git|agents)$|\.env|id_rsa|credentials|secrets|runtime-v1\.json$)|\.(?:pem|key)$|\.sqlite/i;
const migrationDir = "packages/company/src";
const foldPath = (p: string) => p.normalize("NFKC").toLowerCase();
const under = (path: string, parent: string) => path === parent || path.startsWith(parent + "/");

function normalizeScope(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > 260 || /[\p{Cc}\p{Cf}%]/u.test(raw)) return null;
  const path = raw.trim().normalize("NFKC").replaceAll("\\", "/");
  if (path.startsWith("/") || /[*?{}\[\]]/.test(path)) return null;
  const normalized = path.split("/").filter(p => p && p !== ".").join("/");
  if (!normalized || normalized.startsWith("~") || /^[a-zA-Z]:/.test(normalized)) return null;
  try { assertCleanSyntax(normalized, true); } catch { return null; }
  return normalized;
}

/** Parse explicit declarations only. Wildcard components reserve their containing directory. */
function declaredPaths(text: string): string[] {
  const paths: string[] = [];
  for (const token of text.matchAll(/`([^`]+)`|「([^」]+)」|["“]([^"”]+)["”]|[\w.@~*?{}\[\]/\\-]+/gu)) {
    const raw = (token[1] ?? token[2] ?? token[3] ?? token[0]).trim();
    if (!raw || !/[./*?{}\[\]\\]/.test(raw) && !token[1] && !token[2] && !token[3]) continue;
    const parts = raw.normalize("NFKC").replaceAll("\\", "/").split("/");
    const wildcard = parts.findIndex(p => /[*?{}\[\]]/.test(p));
    const path = wildcard >= 0 ? normalizeScope(parts.slice(0, wildcard).join("/")) ?? "" : normalizeScope(raw);
    if (path !== null) paths.push(foldPath(path));
  }
  return paths;
}

const prohibiting = /(?:禁改|禁止修改|严禁修改|禁止触碰|不得修改|do not modify)/i;
const declaring = /(?:允许(?:的)?(?:写入|修改|创建)|写入(?:边界|范围)|write(?:[- ](?:scope|boundary))|writable(?: paths)?)/i;

/** Lexical preflight only: the eventual writer still requires the existing real-path and tool checks. */
export function evaluateInlineScopeRequest(input: { tree: MissionTree; task: Task; requestedPath: string; reason: string;
  autoApprovedScopes?: Readonly<Record<string, readonly string[]>> }): InlineScopeResult {
  const { tree } = input;
  const task = tree.tasks.find(t => t.id === input.task.id && t.missionId === tree.root.id);
  const grantedPath = normalizeScope(input.requestedPath);
  if (!task || !grantedPath || !input.reason.trim() || input.reason.length > 500 || /\p{Cc}/u.test(input.reason))
    return { approved: false, reason: "invalid_path", detail: "任务、路径或请求理由无效" };
  const key = foldPath(grantedPath);
  try { assertNamesAllowed(grantedPath); } catch { return { approved: false, reason: "protected_path", detail: grantedPath }; }
  if (key.split("/").some(part => protectedPart.test(part)) || under(migrationDir, key) ||
      /^packages\/company\/src\/(?:migrations\.ts|schema-v[^/]*\.ts)(?:\/|$)/.test(key))
    return { approved: false, reason: "protected_path", detail: grantedPath };
  const sources = (t: Task) => [t.spec.instructions, ...t.spec.hardConstraints].flatMap(s => s.split(/[\n；;]/));
  const forbidden = [...sources(task), ...tree.root.hardConstraints.flatMap(s => s.split(/[\n；;]/))]
    .filter(s => prohibiting.test(s)).flatMap(declaredPaths);
  const intersects = (path: string) => path === "" || under(key, path) || under(path, key);
  if (forbidden.some(intersects)) return { approved: false, reason: "forbidden_by_task", detail: grantedPath };

  const otherScopes = tree.tasks.filter(t => t.id !== task.id && t.state !== "passed" && t.state !== "cancelled").map(t => {
    const recorded = [...(input.autoApprovedScopes?.[t.id] ?? []),
      ...[...(t.reviewNote ?? "").matchAll(/补充范围「([^」]+)」/g)].map(m => m[1]),
      ...tree.incidents.filter(i => i.taskId === t.id && i.state !== "resolved" && i.detail.blockerKind === "scope_request")
        .map(i => i.detail.requestedPath)];
    const paths = [...sources(t).filter(s => declaring.test(s) && !prohibiting.test(s)).flatMap(declaredPaths),
      ...recorded.flatMap(raw => { const path = normalizeScope(raw); return path ? [foldPath(path)] : []; })];
    return { taskId: t.id, paths: [...new Set(paths)] };
  });
  const all = partitionNonGitScopes([{ taskId: task.id, paths: [key] }, ...otherScopes.filter(t => !t.paths.includes(""))]);
  const conflicts = (all.ok ? [] : all.conflicts).filter(c => c.aTaskId === task.id || c.bTaskId === task.id);
  for (const t of otherScopes.filter(t => t.paths.includes(""))) conflicts.push({ aTaskId: task.id, bTaskId: t.taskId, pathA: key, pathB: "*" });
  if (conflicts.length) return { approved: false, reason: "scope_conflict", detail: "与项目内其他任务的写入范围重叠", conflicts };
  return { approved: true, grantedPath };
}
