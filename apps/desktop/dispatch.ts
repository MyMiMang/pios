import type { IncidentId, IncidentRecord, MissionTree, Run, RunInput, Task, TaskId } from "../../packages/contracts/src/index.ts";

export function incidentInbox(tree: MissionTree, r: Run): IncidentRecord[] {
  const target = r.target;
  if (target.kind === "chat") return [];
  return tree.incidents.filter(i => i.state !== "resolved" && i.escalatedTo !== "owner" && i.supervisorRoleId === r.roleId &&
    (target.kind === "mission" || tree.tasks.some(t => t.id === i.taskId && t.parentTaskId === target.taskId)));
}

function covered(children: readonly Task[], criteria: readonly string[]) {
  if (!children.length) return true;
  if (!children.every(c => c.state === "passed" || c.state === "cancelled")) return false;
  const passed = children.filter(c => c.state === "passed");
  const ids = new Set(passed.flatMap(c => c.criteriaIds));
  return passed.length > 0 && criteria.every(id => ids.has(id));
}

/** Work wakeups use durable edges; supervision also consumes each newly routed incident once. */
export function ready(tree: MissionTree, pending: ReadonlySet<IncidentId>): RunInput[] {
  const { root, tasks, runs, dependencies } = tree;
  if (root.controlState !== "active") return [];
  const current = runs.filter(r => r.missionEpoch === root.epoch);
  const busy = current.filter(r => ["queued", "running", "waiting_approval", "draining"].includes(r.state));
  const byId = new Map(tasks.map(t => [t.id, t]));
  const outstanding = tree.incidents.filter(i => pending.has(i.id));
  const dependenciesReady = (id: TaskId) =>
    dependencies.every(d => d.dependent !== id || byId.get(d.prerequisite)?.state === "passed");
  const occupied = (id: TaskId) => busy.some(r => r.target.kind === "task" && r.target.taskId === id);
  const executiveBusy = busy.some(r => r.target.kind === "mission");
  const hasSupplement = (id: TaskId) => tree.supplements !== undefined &&
    (tree.supplements.consumedByTarget[id] ?? 0) < tree.supplements.latestCursor;
  const runnable = (item: Task) => (item.state === "queued" || item.state === "returned") &&
    !occupied(item.id) && dependenciesReady(item.id);
  const all: RunInput[] = [];
  const queue = (t: Task) => all.push({ kind: "task", taskId: t.id, expectedEpoch: root.epoch, expectedRev: t.rev });
  const departments = tasks.filter(t => t.depth === 1);
  for (const head of departments) {
    if (!["queued", "returned", "failed", "running"].includes(head.state) || !dependenciesReady(head.id)) continue;
    const children = tasks.filter(t => t.parentTaskId === head.id);
    const exception = outstanding.some(i => i.supervisorRoleId === head.effectiveOwnerRoleId &&
      i.taskId !== null && byId.get(i.taskId)?.parentTaskId === head.id);
    // Supplements wake idle supervisors, never a specialist or a head who has already handed in work.
    // Keep normal child edges running and do not interrupt an executive already in final review.
    const wakeHead = runnable(head) && (exception || (!executiveBusy && hasSupplement(head.id)));
    if (wakeHead) queue(head);
    if (occupied(head.id) || head.state === "running") continue;
    const candidates = children.filter(runnable);
    for (const worker of candidates) queue(worker);
    if (wakeHead || exception || !runnable(head) || candidates.length || children.some(c => c.state === "running" || occupied(c.id))) continue;
    const freshRev = !current.some(r => r.target.kind === "task" && r.target.taskId === head.id && r.targetRev === head.rev);
    if (covered(children, head.criteriaIds) || children.some(c => c.state === "review") || freshRev) queue(head);
  }
  const executiveIncident = outstanding.some(i => i.supervisorRoleId === root.executiveRoleId);
  const lastExecutive = current.findLast(r => r.target.kind === "mission");
  const unresolvedOwner = tree.incidents.some(i => i.state !== "resolved" && i.escalatedTo === "owner");
  const normalReview = !all.length && !busy.length && lastExecutive?.state !== "failed" && !unresolvedOwner &&
    (covered(departments, root.acceptance.map(c => c.id)) || departments.some(t => t.state === "review"));
  // An executive who already failed is not woken again in this epoch; new routes must go to the owner.
  if (lastExecutive?.state !== "failed" && !executiveBusy && (executiveIncident || normalReview)) {
    all.push({ kind: "mission", missionId: root.id, expectedEpoch: root.epoch, expectedRev: root.rev });
  }
  return all;
}
