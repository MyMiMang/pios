import type { CompanyEventEnvelope, IncidentId, IncidentRecord, MissionId, Run, RunId, Task, TaskId } from "../../contracts/src/index.ts";
import { currentRun } from "./access.ts";
import { pauseMission, resumeMission } from "./control.ts";
import { closeIncident, getIncident, isOwnerBlockedIncident, isOwnerFailure, isSoftFailure, isSoftIncident } from "./incidents.ts";
import { all, change, denyUnless, emit, num, one, requireThat, str, type Ledger } from "./ledger.ts";
import { department, mission, role, task } from "./records.ts";
import { inspectPassedChildren, isRunCircuitOpen } from "./runs.ts";
import { recordedSupersededTaskIds } from "./superseded.ts";
import { cancelTaskQueue } from "./supervision.ts";
import { text } from "./validate.ts";
import { getMissionTree } from "./views.ts";

const defaultRetries = 2;
const cap = (value: number) => Number.isFinite(value) ? Math.max(0, Math.min(defaultRetries, Math.trunc(value))) : defaultRetries;
const inFlight = (r: Run) => r.state === "running" || r.state === "waiting_approval" || r.state === "draining";
const occupied = (r: Run) => inFlight(r) || r.state === "queued";
const taskRuns = (runs: readonly Run[], id: TaskId) => runs.filter(r => r.target.kind === "task" && r.target.taskId === id);
const closureRuns = (runs: readonly Run[]) => runs.filter(r => r.target.kind === "mission");
const noteText = (note?: string) => note === undefined ? null : text(note);

export function authorizeHeadMission(l: Ledger, actorRunId: RunId, missionId?: MissionId) {
  const actor = currentRun(l, actorRunId);
  const { owner } = actor;
  denyUnless(owner.kind === "head" && owner.status === "active" && owner.departmentId !== null, "Active department head required");
  if (actor.run.target.kind === "task") {
    denyUnless(actor.task?.depth === 1 && actor.root, "Department task required");
    denyUnless(missionId === undefined || missionId === actor.root.id, "Cross-project access denied");
    missionId = actor.root.id;
  } else denyUnless(actor.run.target.kind === "chat" && missionId, "Mission outside department head scope");
  const owned = all(l, "SELECT id FROM tasks WHERE mission_id=? AND department_id=? AND depth=1 AND state!='cancelled' ORDER BY rowid",
    missionId, owner.departmentId).map(row => task(l, str(row, "id"))).filter(t => t.effectiveOwnerRoleId === owner.id);
  const headTask = actor.task ?? (owned.length === 1 ? owned[0] : undefined);
  denyUnless(headTask, "Mission outside department head scope");
  const tree = getMissionTree(l, missionId);
  const heads = tree.tasks.filter(t => t.depth === 1 && t.state !== "cancelled");
  const isSingleDepartment = heads.length <= 1 && heads.every(t => t.departmentId === owner.departmentId);
  const subtasks = tree.tasks.filter(t => t.depth === 2 && t.parentTaskId === headTask.id && t.departmentId === owner.departmentId);
  const ids = new Set([headTask.id, ...subtasks.map(t => t.id)]);
  const runs = tree.runs.filter(r => r.target.kind === "task" && ids.has(r.target.taskId));
  const finalRuns = closureRuns(tree.runs);
  const visible = new Set([...runs, ...finalRuns].map(r => r.id));
  return { tree, headTask, subtasks, ids, runs, finalRuns, visible, isSingleDepartment,
    audit: { by: "head", actorRoleId: owner.id, actorRunId } };
}

export function countSelfHealEvents(l: Ledger, missionId: MissionId, targetKind: "task" | "mission", targetId: TaskId | MissionId,
  epoch: number, rev: number) {
  return num(one(l, `SELECT COUNT(*) n FROM events WHERE mission_id=? AND entity_type=? AND entity_id=? AND entity_rev=?
    AND kind=? AND json_extract(payload_json,'$.epoch')=? AND json_extract(payload_json,'$.rev')=?`,
  missionId, targetKind, targetId, rev, targetKind === "task" ? "run.self_heal_scheduled" : "mission.closure_retried", epoch, rev), "n");
}

export function getHeadMissionOverview(l: Ledger, actorRunId: RunId, missionId?: MissionId) {
  const scope = authorizeHeadMission(l, actorRunId, missionId);
  const { tree, finalRuns, visible } = scope;
  const { root } = tree;
  const last = finalRuns.at(-1);
  const superseded = new Set(recordedSupersededTaskIds(l, root.id));
  return { mission: root, isSingleDepartment: scope.isSingleDepartment, headTask: scope.headTask,
    subtasks: scope.subtasks.map(t => {
      const r = taskRuns(scope.runs, t.id).at(-1);
      return { id: t.id, title: t.spec.title, state: t.state, superseded: superseded.has(t.id), rev: t.rev, ownerRoleId: t.effectiveOwnerRoleId,
        ownerTitle: role(l, t.effectiveOwnerRoleId).profile.title, criteriaIds: t.criteriaIds, resultArtifactId: t.resultArtifactId,
        reviewNote: t.reviewNote, lastRun: r ? { id: r.id, state: r.state, attempt: r.attempt,
          failureKey: r.failureKey, consecutiveFailures: r.consecutiveFailures } : null };
    }),
    incidents: tree.incidents.filter(i => visible.has(i.runId)), heartbeats: tree.heartbeats.filter(h => visible.has(h.runId)),
    closure: { lastRunId: last?.id ?? null, state: last?.state ?? null, failureKey: last?.failureKey ?? null,
      attempt: last?.attempt ?? null, retries: countSelfHealEvents(l, root.id, "mission", root.id, root.epoch, root.rev),
      maxRetriesPerRev: defaultRetries },
    pendingApprovals: tree.approvals.filter(a => a.state === "pending" && visible.has(a.runId))
      .map(({ id, runId, taskId, kind, expiresAt }) => ({ id, runId, taskId, kind, expiresAt })),
    unresolvedEffectsCount: tree.unresolvedEffects.filter(e => visible.has(e.runId)).reduce((n, e) => n + e.effects.length, 0),
  };
}

export function headResolveIncident(l: Ledger, actorRunId: RunId, incidentId: IncidentId, note?: string, missionId?: MissionId) {
  const { tree, visible, audit } = authorizeHeadMission(l, actorRunId, missionId);
  const item = getIncident(l, incidentId);
  denyUnless(item?.missionId === tree.root.id && visible.has(item.runId), "Incident outside department task scope");
  denyUnless(isSoftIncident(l, item), "Owner reconciliation required");
  requireThat(item.state !== "resolved", "Incident already resolved");
  return closeIncident(l, item, noteText(note), audit);
}

function closeSoft(l: Ledger, incidents: readonly IncidentRecord[], note: string | null, audit: Record<string, string>) {
  for (const item of incidents) if (item.state !== "resolved" && isSoftIncident(l, item)) closeIncident(l, item, note, audit);
}

function guardRisk(l: Ledger, runs: readonly Run[], incidents: readonly IncidentRecord[]) {
  denyUnless(!runs.some(r => r.pendingUnknownEffects.length) && !incidents.some(i => i.state !== "resolved" && isOwnerBlockedIncident(l, i)),
    "Owner reconciliation required");
}

function requeue(l: Ledger, t: Task, rev: number, note: string | null) {
  change(l, "UPDATE tasks SET state='queued',rev=?,review_note=?,result_artifact_id=NULL WHERE id=? AND rev=? AND state=?",
    rev, note, t.id, t.rev, t.state);
}

export function headRetryTask(l: Ledger, actorRunId: RunId, taskId: TaskId, note?: string, missionId?: MissionId) {
  const scope = authorizeHeadMission(l, actorRunId, missionId);
  const t = scope.subtasks.find(t => t.id === taskId);
  denyUnless(t, "Task outside department task scope");
  const runs = taskRuns(scope.runs, t.id), incidents = scope.tree.incidents.filter(i => i.taskId === t.id);
  requireThat(scope.tree.root.controlState === "active" && (t.state === "failed" || t.state === "returned") && !runs.some(inFlight),
    "Task cannot be retried");
  guardRisk(l, runs, incidents);
  denyUnless(!isOwnerFailure(runs.at(-1)?.failureKey) && role(l, t.effectiveOwnerRoleId).status === "active" &&
    department(l, t.departmentId).lifecycle === "active", "Task needs owner intervention or active staff");
  const reason = noteText(note);
  cancelTaskQueue(l, t.id);
  requeue(l, t, t.rev + 1, reason);
  closeSoft(l, incidents, reason, scope.audit);
  emit(l, "task", t.id, t.rev + 1, "task.retried", "组长重试子任务", t.missionId, scope.audit);
  return task(l, t.id);
}

export function headReopenReviewTask(l: Ledger, actorRunId: RunId, reason: string, missionId?: MissionId) {
  const { tree, headTask: t, runs, finalRuns, audit } = authorizeHeadMission(l, actorRunId, missionId);
  guardRisk(l, tree.runs, tree.incidents);
  requireThat(tree.root.controlState === "active" && t.state === "review" && !finalRuns.some(occupied) && !runs.some(inFlight),
    "Department delivery cannot be reopened");
  cancelTaskQueue(l, t.id);
  requeue(l, t, t.rev + 1, text(reason));
  emit(l, "task", t.id, t.rev + 1, "task.reopened", "组长撤回交付返工", t.missionId, { ...audit, previousArtifactId: t.resultArtifactId });
  return task(l, t.id);
}

export function headPauseMission(l: Ledger, actorRunId: RunId, missionId?: MissionId) {
  const { tree, isSingleDepartment, audit } = authorizeHeadMission(l, actorRunId, missionId);
  denyUnless(isSingleDepartment, "Multi-department projects require department rescheduling");
  denyUnless(!tree.unresolvedEffects.length, "Owner reconciliation required");
  return pauseMission(l, tree.root.id, tree.root.epoch, audit);
}

export function headResumeMission(l: Ledger, actorRunId: RunId, missionId?: MissionId) {
  const { tree, isSingleDepartment, audit } = authorizeHeadMission(l, actorRunId, missionId);
  denyUnless(isSingleDepartment, "Multi-department projects require department rescheduling");
  guardRisk(l, tree.runs, tree.incidents);
  return resumeMission(l, tree.root.id, tree.root.epoch, audit);
}

export function headRescheduleDepartment(l: Ledger, actorRunId: RunId, note?: string, missionId?: MissionId) {
  const { tree, headTask: t, subtasks, runs, ids, audit } = authorizeHeadMission(l, actorRunId, missionId);
  requireThat(tree.root.controlState === "active", "Mission is not active");
  denyUnless(!runs.some(r => r.pendingUnknownEffects.length), "Owner reconciliation required");
  const reason = noteText(note), affected = new Set<TaskId>();
  for (const j of [t, ...subtasks]) {
    const stale = taskRuns(runs, j.id).filter(r => r.state === "queued" && (r.targetRev !== j.rev || r.missionEpoch !== tree.root.epoch ||
      r.roleId !== j.effectiveOwnerRoleId || !["queued", "failed", "returned"].includes(j.state)));
    if (stale.length) { cancelTaskQueue(l, j.id, new Set(stale.map(r => r.id))); affected.add(j.id); }
  }
  const incidents = tree.incidents.filter(i => i.taskId && ids.has(i.taskId));
  const latest = taskRuns(runs, t.id).at(-1);
  if (t.state === "failed" && !taskRuns(runs, t.id).some(inFlight) && !isOwnerFailure(latest?.failureKey) &&
      !incidents.some(i => i.state !== "resolved" && isOwnerBlockedIncident(l, i))) {
    cancelTaskQueue(l, t.id);
    requeue(l, t, t.rev + 1, reason);
    closeSoft(l, incidents.filter(i => i.taskId === t.id), reason, audit);
    affected.add(t.id);
  }
  emit(l, "department", t.departmentId, tree.root.rev, "department.rescheduled", "组长重排本部门任务", tree.root.id,
    { ...audit, departmentId: t.departmentId, count: affected.size, reason });
  return { missionId: tree.root.id, departmentId: t.departmentId, headTask: task(l, t.id), affectedTaskIds: [...affected] };
}

function retryClosure(l: Ledger, tree: ReturnType<typeof getMissionTree>, reason: string | null, max: number,
  audit: Record<string, string>, unmerged: readonly TaskId[], expected?: { runId: RunId; failureKey: string }) {
  const { root } = tree;
  requireThat(root.controlState === "active" && inspectPassedChildren(l, root).ok && !unmerged.length, "Mission evidence or merge prerequisites incomplete");
  guardRisk(l, tree.runs, tree.incidents);
  requireThat(!tree.approvals.some(a => a.state === "pending"), "Owner approval pending", "denied");
  const runs = closureRuns(tree.runs), last = runs.at(-1);
  requireThat(!runs.some(occupied), "Closure attempt already in flight");
  const current = last?.missionEpoch === root.epoch && last.targetRev === root.rev ? last : undefined;
  if (expected) requireThat(current?.id === expected.runId && current.state === "failed" && current.failureKey === expected.failureKey,
    "Stale closure failure");
  if (current?.state === "failed") denyUnless(isSoftFailure(current.failureKey), "Closure failure needs owner intervention");
  const count = countSelfHealEvents(l, root.id, "mission", root.id, root.epoch, root.rev) + 1;
  requireThat(count <= cap(max) && !(current && isRunCircuitOpen(l, current.id)), "Closure retry fuse open", "circuit_open");
  const runIds = new Set(runs.map(r => r.id));
  closeSoft(l, tree.incidents.filter(i => runIds.has(i.runId)), reason, audit);
  emit(l, "mission", root.id, root.rev, "mission.closure_retried", "请求续跑项目终审", root.id,
    { ...audit, targetKind: "mission", targetId: root.id, epoch: root.epoch, rev: root.rev, count, reason,
      runId: current?.id ?? null, failureKey: current?.failureKey ?? null });
  return { missionId: root.id, count, maxRetriesPerRev: cap(max) };
}

export function headRequestClosureRetry(l: Ledger, actorRunId: RunId, note?: string, missionId?: MissionId,
  options?: { unmergedWorktreeTaskIds?: readonly TaskId[]; maxRetriesPerRev?: number }) {
  const { tree, audit } = authorizeHeadMission(l, actorRunId, missionId);
  return retryClosure(l, tree, noteText(note), options?.maxRetriesPerRev ?? defaultRetries, audit, options?.unmergedWorktreeTaskIds ?? []);
}

export function systemSelfHealClosureRetry(l: Ledger, missionId: MissionId, runId: RunId, failureKey: string, reason: string,
  maxRetriesPerRev = defaultRetries, unmergedWorktreeTaskIds: readonly TaskId[] = []) {
  return retryClosure(l, getMissionTree(l, missionId), text(reason), maxRetriesPerRev, { by: "system" }, unmergedWorktreeTaskIds,
    { runId, failureKey });
}

export function systemSelfHealRequeueTask(l: Ledger, taskId: TaskId, runId: RunId, failureKey: string, reason: string,
  maxRetriesPerRev = defaultRetries) {
  const t = task(l, taskId), tree = getMissionTree(l, t.missionId), { root } = tree;
  const runs = taskRuns(tree.runs, taskId), last = runs.at(-1);
  requireThat(root.controlState === "active" && t.state === "failed" && last?.id === runId && last.state === "failed" &&
    last.targetRev === t.rev && last.missionEpoch === root.epoch && last.failureKey === failureKey && !runs.some(occupied), "Stale task failure");
  const incidents = tree.incidents.filter(i => i.taskId === taskId);
  guardRisk(l, runs, incidents);
  denyUnless(isSoftFailure(failureKey) && role(l, t.effectiveOwnerRoleId).status === "active" &&
    department(l, t.departmentId).lifecycle === "active", "Task needs owner intervention or active staff");
  const count = countSelfHealEvents(l, root.id, "task", t.id, root.epoch, t.rev) + 1;
  requireThat(count <= cap(maxRetriesPerRev) && !isRunCircuitOpen(l, runId), "Self-heal retry fuse open", "circuit_open");
  const note = text(reason);
  requeue(l, t, t.rev, note);
  closeSoft(l, incidents, note, { by: "system" });
  emit(l, "task", t.id, t.rev, "run.self_heal_scheduled", "系统自动重排任务", root.id,
    { by: "system", targetKind: "task", targetId: t.id, epoch: root.epoch, rev: t.rev, count, failureKey, reason: note, runId });
  return task(l, taskId);
}

export function recordAutoScopeApproval(l: Ledger, runId: RunId, requestedPath: string, grantedPath: string, reason: string) {
  const { task: t } = currentRun(l, runId);
  denyUnless(t, "Task run required");
  emit(l, "task", t.id, t.rev, "scope.auto_approved", "系统批准无冲突写入范围", t.missionId,
    { runId, requestedPath: text(requestedPath), grantedPath: text(grantedPath), reason: text(reason) });
}

export function listAutoApprovedScopes(l: Ledger, missionId: MissionId): Record<TaskId, string[]> {
  const scopes = new Map<TaskId, Set<string>>();
  for (const row of all(l, "SELECT entity_id, json_extract(payload_json,'$.grantedPath') path FROM events WHERE mission_id=? AND entity_type='task' AND kind='scope.auto_approved' ORDER BY seq", missionId)) {
    const id = str<TaskId>(row, "entity_id"), paths = scopes.get(id) ?? new Set<string>();
    paths.add(str(row, "path")); scopes.set(id, paths);
  }
  return Object.fromEntries([...scopes].map(([key, paths]) => [key, [...paths]]));
}

export function recordSelfHealEvent(l: Ledger, missionId: MissionId, entityType: CompanyEventEnvelope["entityType"], entityId: string,
  entityRev: number, kind: "run.self_heal_exhausted" | "mission.ghost_wakeup", summary: string, payload: CompanyEventEnvelope["payload"]) {
  mission(l, missionId);
  emit(l, entityType, entityId, entityRev, kind, text(summary), missionId, payload);
}
