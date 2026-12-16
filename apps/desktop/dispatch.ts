import type { MissionTree, RunInput, Task, TaskId } from "../../packages/contracts/src/index.ts";

/** Decide only from durable edges. Intermediate messages and token deltas cannot wake another model. */
export function ready(tree: MissionTree): RunInput[] {
  const { root, tasks, runs, dependencies } = tree;
  if (root.controlState !== "active") return [];
  const current = runs.filter(r => r.missionEpoch === root.epoch);
  const busy = current.filter(r => ["queued", "running", "waiting_approval", "draining"].includes(r.state));
  if (busy.some(r => r.target.kind === "mission")) return [];
  const byId = new Map(tasks.map(t => [t.id, t]));
  const dependenciesReady = (id: TaskId) =>
    dependencies.every(d => d.dependent !== id || byId.get(d.prerequisite)?.state === "passed");
  const occupied = (id: TaskId) => busy.some(r => r.target.kind === "task" && r.target.taskId === id);
  const runnable = (item: Task) => ["queued", "returned", "failed"].includes(item.state) &&
    !occupied(item.id) && dependenciesReady(item.id);
  const all: RunInput[] = [];
  const queue = (t: Task) => all.push({ kind: "task", taskId: t.id, expectedEpoch: root.epoch, expectedRev: t.rev });
  const departments = tasks.filter(t => t.depth === 1);
  for (const head of departments) {
    if (!runnable(head)) continue;
    const children = tasks.filter(t => t.parentTaskId === head.id);
    const candidates = children.filter(runnable);
    if (candidates.length) {
      for (const worker of candidates) queue(worker);
      continue;
    }
    if (children.some(c => c.state === "running" || occupied(c.id))) continue;
    // An intermediate review may unblock the next dependency. Otherwise coalesce all child returns.
    if (children.every(c => c.state === "passed") || children.some(c => c.state === "review")) queue(head);
  }
  if (!all.length && !busy.length && (departments.every(t => t.state === "passed") ||
    departments.some(t => t.state === "review"))) {
    all.push({ kind: "mission", missionId: root.id, expectedEpoch: root.epoch, expectedRev: root.rev });
  }
  return all;
}
