import type { Run, RunId } from "../../contracts/src/index.ts";
import { denyUnless, requireThat, type Ledger } from "./ledger.ts";
import { activeMission, company, department, message, role, run, task } from "./records.ts";
import { allowed } from "./validate.ts";

/** Call on *every* callback, inside the transaction, never use a role id supplied by an adapter. */
export function currentRun(l: Ledger, runId: RunId, state: Run["state"] = "running") {
  const r = run(l, runId);
  requireThat(r.state === state, "This attempt is not live");
  const root = r.missionId && r.missionEpoch !== null ? activeMission(l, r.missionId, r.missionEpoch) : null;
  const owner = role(l, r.roleId);
  requireThat(owner.status === "active", "Retired role");
  allowed(company(l).allowedModels, r.modelSnapshot);
  const target = r.target;
  if (target.kind === "task") {
    const t = task(l, target.taskId);
    requireThat(root?.id === t.missionId && t.rev === r.targetRev && t.effectiveOwnerRoleId === r.roleId &&
      t.departmentId === owner.departmentId && department(l, t.departmentId).lifecycle === "active", "Stale task attempt");
    if (state !== "queued") requireThat(t.state === "running", "Task no longer running");
    return { run: r, owner, root, task: t };
  }
  if (target.kind === "mission") {
    denyUnless(owner.kind === "executive");
    requireThat(root?.id === target.missionId && root.rev === r.targetRev, "Stale project attempt");
  } else {
    if (owner.departmentId !== null) requireThat(department(l, owner.departmentId).lifecycle === "active", "Department archived");
    const msg = message(l, target.messageId);
    requireThat(msg.executiveRoleVersionId === r.roleVersionId && msg.targetEpoch === r.missionEpoch &&
      msg.targetMissionId === r.missionId, "Stale message attempt");
  }
  return { run: r, owner, root, task: null };
}

export function executiveChat(l: Ledger, runId: RunId) {
  const actor = currentRun(l, runId);
  const target = actor.run.target;
  denyUnless(actor.owner.kind === "executive" && target.kind === "chat" && !actor.root &&
    !message(l, target.messageId).ephemeral, "Independent permanent turn required");
  return target.messageId;
}

export function executiveMission(l: Ledger, runId: RunId) {
  const actor = currentRun(l, runId);
  denyUnless(actor.run.target.kind === "mission" && actor.root && actor.owner.kind === "executive", "Executive project run required");
  return actor.root;
}

export function headTask(l: Ledger, runId: RunId) {
  const actor = currentRun(l, runId);
  denyUnless(actor.owner.kind === "head" && actor.task?.depth === 1 && actor.root, "Department head run required");
  return { root: actor.root, parent: actor.task, head: actor.owner };
}
