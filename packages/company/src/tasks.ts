import type {
  DepartmentAssignment, DepartmentId, MessageId, Mission, MissionInput, RoleId, RunId, StaffingAssignment, Task, TaskId, TaskInput,
  TeamDispatchInput,
} from "../../contracts/src/index.ts";
import { currentRun, executiveChat, executiveMission, headTask } from "./access.ts";
import { all, change, denyUnless, emit, find, id, input, json, one, requireThat, str, type Ledger } from "./ledger.ts";
import { formDepartment, hire } from "./organization.ts";
import { company, department, message, mission, role, run, task, taskQuery, taskRow } from "./records.ts";
import { revisionSource } from "./revisions.ts";
import { succeed } from "./runs.ts";
import { allowed, key, list, shape, strings, text } from "./validate.ts";

/** Clients cannot supply a depth, parent, department or mutable copy of the project's instructions. */
function assign(
  l: Ledger, by: RunId, root: Mission, deptId: DepartmentId, ownerId: RoleId, parent: Task | null, spec: TaskInput, toolCaps?: readonly string[],
): Task {
  shape(spec, ["title", "instructions", "criteriaIds", "hardConstraints", "qaVerification"]);
  const owner = role(l, ownerId);
  if (spec.qaVerification !== undefined) denyUnless(spec.qaVerification === true && parent &&
    ![...owner.profile.toolCaps, ...toolCaps ?? []].some(n => ["pi.write", "pi.edit", "pi.patch", "workspace.write"].includes(n)), "Read-only QA specialist required");
  denyUnless(owner.departmentId === deptId && owner.status === "active" &&
    (parent ? parent.depth === 1 && owner.kind === "specialist" : owner.kind === "head"), "Invalid delegation");
  allowed(company(l).allowedModels, owner.profile.modelRoute);
  if (spec.hardConstraints !== undefined)
    denyUnless(json(strings(spec.hardConstraints)) === json(root.hardConstraints), "Cannot override project constraints");
  const scope = new Set(parent?.criteriaIds ?? root.acceptance.map(c => c.id));
  const criteria = strings(spec.criteriaIds, 1, key);
  denyUnless(criteria.every(c => scope.has(c)), "Unknown or out-of-scope criterion");
  const data = { title: text(spec.title, 200), instructions: text(spec.instructions, 32_768), hardConstraints: root.hardConstraints,
    ...(spec.qaVerification ? { qaVerification: true } : {}), ...(toolCaps === undefined ? {} : { toolCaps }) };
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

export function createMission(l: Ledger, chatId: RunId, source: MessageId, data: MissionInput, settleChat = true) {
  const root = insertMission(l, source, data);
  for (const assignment of list(data.assignments ?? [])) delegate(l, chatId, root, assignment);
  // Tool-based standing dispatch leaves the original chat open to send its acknowledgement.
  if (settleChat) succeed(l, run(l, chatId));
  return root;
}

function insertMission(l: Ledger, source: MessageId, data: MissionInput) {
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
  return mission(l, rootId);
}

export function dispatchTeam(l: Ledger, runId: RunId, data: TeamDispatchInput, bindWorkspace: (root: Mission) => void) {
  const actor = currentRun(l, runId);
  const { owner, run: r } = actor;
  denyUnless(owner.kind === "head" && !actor.root && r.target.kind === "chat", "Independent head chat required");
  const source = r.target.messageId;
  denyUnless(!message(l, source).ephemeral, "Permanent turn required");
  const dept = department(l, owner.departmentId);
  denyUnless(dept.kind === "standing" && dept.lifecycle === "active" && dept.headRoleId === owner.id,
    "Requires an active standing team led by this role");
  const existing = find(l, "SELECT id FROM missions WHERE source_message_id=?", source);
  if (existing) {
    const root = mission(l, str(existing, "id"));
    const parent = task(l, str(one(l, "SELECT id FROM tasks WHERE mission_id=? AND depth=1 AND owner_role_id=?", root.id, owner.id), "id"));
    return { root, parent, subtasks: all(l, taskQuery + " WHERE t.parent_task_id=? ORDER BY t.rowid", parent.id).map(taskRow), created: false };
  }
  shape(data, ["title", "goal", "hardConstraints", "acceptance", "subtasks"]);
  const { subtasks, ...plan } = data;
  const root = insertMission(l, source, plan);
  const parent = assign(l, runId, root, dept.id, owner.id, null, {
    title: data.title, instructions: data.goal, criteriaIds: root.acceptance.map(c => c.id),
  });
  const named = new Map<string, Task>();
  for (const spec of list(subtasks, 1, 30)) {
    shape(spec, ["key", "roleId", "title", "instructions", "criteriaIds", "dependsOn", "toolCaps", "qaVerification"]);
    const label = key(spec.key);
    input(!named.has(label), "Duplicate subtask key");
    const assignee = role(l, key(spec.roleId) as RoleId);
    denyUnless(assignee.departmentId === dept.id && assignee.kind === "specialist" && assignee.status === "active", "Not an active member of this team");
    const caps = spec.toolCaps === undefined ? undefined : strings(spec.toolCaps, 0, key);
    denyUnless(!caps || caps.every(cap => assignee.profile.toolCaps.includes(cap)), "Subtask cannot grant additional tools");
    named.set(label, assign(l, runId, root, dept.id, assignee.id, parent,
      { title: spec.title, instructions: spec.instructions, criteriaIds: spec.criteriaIds, ...(spec.qaVerification !== undefined ? { qaVerification: spec.qaVerification } : {}) }, caps));
  }
  const covered = new Set([...named.values()].flatMap(t => t.criteriaIds));
  input(parent.criteriaIds.every(c => covered.has(c)), "Subtasks must cover all acceptance criteria");
  for (const spec of subtasks) for (const before of strings(spec.dependsOn ?? [], 0, key)) {
    const prerequisite = named.get(before), dependent = named.get(spec.key);
    input(prerequisite && dependent && prerequisite.id !== dependent.id, "Invalid subtask dependency");
    insertDependency(l, prerequisite, dependent);
  }
  emit(l, "task", parent.id, parent.rev, "task.queued_for_children", "已交办，等下级回报", root.id);
  bindWorkspace(root); // Binding failure rolls back the project and every task before any wakeup.
  emit(l, "mission", root.id, root.rev, "mission.workspace_ready", "项目目录已就绪", root.id);
  return { root, parent, subtasks: [...named.values()].map(item => task(l, item.id)), created: true };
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
  return insertDependency(l, first, next);
}

function insertDependency(l: Ledger, first: Task, next: Task) {
  requireThat(first.id !== next.id && next.state === "queued" &&
    !find(l, "SELECT 1 FROM runs WHERE task_id=?", next.id), "Only unstarted targets may gain prerequisites");
  requireThat(!find(l, "SELECT 1 FROM task_deps WHERE prerequisite=? AND dependent=?", first.id, next.id), "Duplicate edge");
  try {
    change(l, "INSERT INTO task_deps(mission_id,prerequisite,dependent) VALUES(?,?,?)", first.missionId, first.id, next.id);
  } catch (error) {
    if (error instanceof Error && error.message.includes("dependency cycle")) requireThat(false, "Dependency cycle");
    throw error;
  }
  const current = task(l, next.id);
  change(l, "UPDATE tasks SET rev=rev+1 WHERE id=? AND rev=?", current.id, current.rev);
  emit(l, "task", current.id, current.rev + 1, "task.dependency_added", "已设定先后顺序", next.missionId, { prerequisite: first.id });
  return task(l, current.id);
}
