import type {
  DepartmentAssignment, DepartmentId, MessageId, Mission, MissionInput, RoleId, RunId, StaffingAssignment, Task, TaskId, TaskInput,
} from "../../contracts/src/index.ts";
import { currentRun, executiveChat, executiveMission, headTask } from "./access.ts";
import { change, denyUnless, emit, find, id, input, json, requireThat, type Ledger } from "./ledger.ts";
import { formDepartment, hire } from "./organization.ts";
import { company, department, mission, role, run, task } from "./records.ts";
import { revisionSource } from "./revisions.ts";
import { succeed } from "./runs.ts";
import { allowed, key, list, shape, strings, text } from "./validate.ts";

/** Clients cannot supply a depth, parent, department or mutable copy of the project's instructions. */
function assign(
  l: Ledger, by: RunId, root: Mission, deptId: DepartmentId, ownerId: RoleId, parent: Task | null, spec: TaskInput,
): Task {
  shape(spec, ["title", "instructions", "criteriaIds", "hardConstraints"]);
  const owner = role(l, ownerId);
  denyUnless(owner.departmentId === deptId && owner.status === "active" &&
    (parent ? parent.depth === 1 && owner.kind === "specialist" : owner.kind === "head"), "Invalid delegation");
  allowed(company(l).allowedModels, owner.profile.modelRoute);
  if (spec.hardConstraints !== undefined)
    denyUnless(json(strings(spec.hardConstraints)) === json(root.hardConstraints), "Cannot override project constraints");
  const scope = new Set(parent?.criteriaIds ?? root.acceptance.map(c => c.id));
  const criteria = strings(spec.criteriaIds, 1, key);
  denyUnless(criteria.every(c => scope.has(c)), "Unknown or out-of-scope criterion");
  const data = { title: text(spec.title, 200), instructions: text(spec.instructions, 32_768), hardConstraints: root.hardConstraints };
  const taskId = id<"task">();
  change(l, `INSERT INTO tasks(id,mission_id,parent_task_id,depth,department_id,owner_role_id,assigned_by_run_id,
    spec_json,criteria_ids_json,state,rev) VALUES(?,?,?,?,?,?,?,?,?,'queued',1)`,
  taskId, root.id, parent?.id ?? null, parent ? 2 : 1, deptId, ownerId, by, json(data), json(criteria));
  emit(l, "task", taskId, 1, "task.assigned", "任务已分派", root.id, { ownerId, by, parentId: parent?.id ?? null });
  return task(l, taskId);
}

function delegate(l: Ledger, runId: RunId, root: Mission, assignment: DepartmentAssignment) {
  shape(assignment, ["department", "task"]);
  const def = assignment.department;
  input(def && typeof def === "object");
  if ("reuse" in def) shape(def, ["reuse"]);
  const dept = "reuse" in def ? department(l, def.reuse) : formDepartment(l, root.id, def);
  denyUnless(dept.lifecycle === "active" && (dept.kind === "standing" || dept.missionId === root.id),
    "Cannot use an archived or unrelated department");
  return assign(l, runId, root, dept.id, dept.headRoleId, null, assignment.task);
}

export function openMission(l: Ledger, chatId: RunId, data: MissionInput) {
  return createMission(l, chatId, executiveChat(l, chatId), data);
}

export function createMission(l: Ledger, chatId: RunId, source: MessageId, data: MissionInput) {
  shape(data, ["title", "goal", "hardConstraints", "acceptance", "assignments"]);
  const criteria = list(data.acceptance, 1).map(c => {
    shape(c, ["id", "requirement", "check"]);
    return { id: key(c.id), requirement: text(c.requirement), check: text(c.check) };
  });
  input(new Set(criteria.map(c => c.id)).size === criteria.length, "Duplicate criterion");
  const org = company(l);
  const original = revisionSource(l, source);
  const constraints = strings(data.hardConstraints);
  if (original) {
    input(data.assignments?.length, "A revision must have an assigned department");
    for (const rule of original.hardConstraints) if (!constraints.includes(rule)) constraints.push(rule);
  }
  const rootId = id<"mission">();
  change(l, `INSERT INTO missions(id,company_id,executive_role_id,source_message_id,depth,title,goal,
    hard_constraints_json,acceptance_json,control_state,epoch,rev) VALUES(?,?,?,?,0,?,?,?,?,'active',1,1)`,
  rootId, org.id, org.executiveRoleId, source, text(data.title, 200), text(data.goal, 32_768),
  json(strings(constraints)), json(criteria));
  emit(l, "mission", rootId, 1, "mission.opened", "项目已建立", rootId, { source });
  const root = mission(l, rootId);
  for (const assignment of list(data.assignments ?? [])) delegate(l, chatId, root, assignment);
  // The original receipt predates this transaction. Project, appointments and disposition commit together.
  succeed(l, run(l, chatId));
  return root;
}

export function assignDepartment(l: Ledger, gmId: RunId, assignment: DepartmentAssignment) {
  return delegate(l, gmId, executiveMission(l, gmId), assignment);
}

export function staffAndAssign(l: Ledger, headId: RunId, assignments: readonly StaffingAssignment[]) {
  const { root, parent, head } = headTask(l, headId);
  return list(assignments, 1).map(a => {
    shape(a, ["task", "hire", "roleId"]);
    input(("hire" in a) !== ("roleId" in a), "Select exactly one appointment");
    const ownerId = a.hire ? hire(l, head.id, parent.departmentId, root.id, a.hire) : a.roleId;
    input(ownerId);
    return assign(l, headId, root, parent.departmentId, ownerId, parent, a.task);
  });
}

/** Edges point from required task to waiting task. SQLite guards cycles including implicit child → parent waits. */
export function addDependency(l: Ledger, actorId: RunId, prerequisite: TaskId, dependent: TaskId) {
  const actor = currentRun(l, actorId);
  const first = task(l, prerequisite), next = task(l, dependent);
  denyUnless(actor.root && actor.root.id === first.missionId && first.missionId === next.missionId, "Cross-project edge");
  denyUnless(actor.run.target.kind === "mission" || (actor.task?.depth === 1 &&
    actor.task.id === first.parentTaskId && actor.task.id === next.parentTaskId), "Outside delegation scope");
  requireThat(prerequisite !== dependent && next.state === "queued" &&
    !find(l, "SELECT 1 FROM runs WHERE task_id=?", next.id), "Only unstarted targets may gain prerequisites");
  requireThat(!find(l, "SELECT 1 FROM task_deps WHERE prerequisite=? AND dependent=?", first.id, next.id), "Duplicate edge");
  try {
    change(l, "INSERT INTO task_deps(mission_id,prerequisite,dependent) VALUES(?,?,?)", first.missionId, prerequisite, dependent);
  } catch (error) {
    if (error instanceof Error && error.message.includes("dependency cycle")) requireThat(false, "Dependency cycle");
    throw error;
  }
  change(l, "UPDATE tasks SET rev=rev+1 WHERE id=? AND rev=?", next.id, next.rev);
  emit(l, "task", dependent, next.rev + 1, "task.dependency_added", "已设定先后顺序", next.missionId, { prerequisite });
  return task(l, dependent);
}
