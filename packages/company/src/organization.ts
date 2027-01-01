import type {
  Company, CompanySetup, Department, DepartmentId, DepartmentView, MissionId, ModelPick, ModelRef, Role, RoleId,
  RoleProfile, RoleVersion, RoleView, RunId, VersionId,
} from "../../contracts/src/index.ts";
import { currentRun, executiveChat, headTask } from "./access.ts";
import { all, change, denyUnless, emit, execute, find, id, json, now, requireThat, type Ledger } from "./ledger.ts";
import { company, department, message, role } from "./records.ts";
import { allowed, model, modelPool, profile, shape, text } from "./validate.ts";
import { getDepartmentViews } from "./views.ts";

function insertVersion(
  l: Ledger, profileId: VersionId, roleId: RoleId, kind: Role["kind"], previous: RoleVersion | null,
  data: RoleProfile, authoredBy: RoleVersion["authoredBy"],
) {
  change(l, `INSERT INTO role_versions(id,role_id,kind,parent_id,version,title,responsibilities_json,persona,
    model_route_json,skill_refs_json,tool_caps_json,workspace_template,hire_reason,authored_by,created_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  profileId, roleId, kind, previous?.id ?? null, (previous?.version ?? 0) + 1, data.title, json(data.responsibilities),
  data.persona, json(data.modelRoute), json(data.skillRefs), json(data.toolCaps), data.workspaceTemplate,
  data.hireReason, authoredBy, now(l));
}

function appoint(
  l: Ledger, person: RoleId, kind: Role["kind"], deptId: DepartmentId | null, source: RoleProfile,
  author: RoleVersion["authoredBy"], root: MissionId | null,
) {
  const org = company(l);
  const data = profile(org, source);
  const profileId = id<"version">();
  change(l, `INSERT INTO roles(id,company_id,department_id,kind,profile_head,status,rev) VALUES(?,?,?,?,?,'active',1)`,
    person, org.id, deptId, kind, profileId);
  insertVersion(l, profileId, person, kind, null, data, author);
  emit(l, "role", person, 1, "role.appointed", "岗位已任命", root, { departmentId: deptId, kind, profileId });
}

export function initializeCompany(l: Ledger, setup: CompanySetup): Company {
  requireThat(!find(l, "SELECT 1 FROM company"), "Already initialized");
  shape(setup, ["executive", "allowedModels"]);
  const companyId = id<"company">(), gm = id<"role">(), owner = id<"owner">();
  const models = modelPool(setup.allowedModels);
  change(l, `INSERT INTO company(id,singleton,owner_principal,executive_role_id,segment_id,allowed_models_json,org_rev,rules_epoch)
    VALUES(?,1,?,?,?,?,1,1)`, companyId, owner, gm, id<"segment">(), json(models));
  emit(l, "company", companyId, 1, "company.initialized", "公司已创建");
  appoint(l, gm, "executive", null, setup.executive, owner, null);
  return company(l);
}

function bump(l: Ledger, deptId: DepartmentId | null) {
  change(l, "UPDATE company SET org_rev=org_rev+1");
  if (deptId) change(l, "UPDATE departments SET rev=rev+1 WHERE id=? AND lifecycle='active'", deptId);
}

function publish(
  l: Ledger, target: RoleView, expectedRev: number, data: RoleProfile,
  author: RoleVersion["authoredBy"], root: MissionId | null,
) {
  requireThat(target.status === "active" && target.rev === expectedRev, "Role has changed");
  const next = id<"version">();
  insertVersion(l, next, target.id, target.kind, target.profile, data, author);
  change(l, "UPDATE roles SET profile_head=?,rev=rev+1 WHERE id=? AND rev=? AND status='active'", next, target.id, expectedRev);
  bump(l, target.departmentId);
  emit(l, "role", target.id, target.rev + 1, "role.version_published", "岗位配置已更新", root, { profileId: next });
  return role(l, target.id);
}

export function publishRoleModelRoute(
  l: Ledger, target: RoleView, selection: ModelPick,
  author: RoleVersion["authoredBy"], root: MissionId | null,
) {
  const org = company(l);
  requireThat(target.status === "active", "Role is not active");
  if (target.departmentId) requireThat(department(l, target.departmentId).lifecycle === "active", "Inactive department");
  const data: RoleProfile = { ...target.profile, modelRoute: model(org.allowedModels, selection) };
  return publish(l, target, target.rev, data, author, root);
}

export function configureExecutive(l: Ledger, selection: ModelPick, expectedRev: number) {
  const org = company(l);
  const gm = role(l, org.executiveRoleId);
  const data = { ...gm.profile, modelRoute: model(org.allowedModels, selection) };
  return publish(l, gm, expectedRev, data, org.ownerPrincipal, null);
}

export function setAllowedModels(l: Ledger, models: readonly ModelRef[], expectedRulesEpoch: number, chatRunId?: RunId) {
  const org = company(l);
  const pool = modelPool(models);
  allowed(pool, role(l, org.executiveRoleId).profile.modelRoute);
  if (chatRunId !== undefined) {
    const { run, owner } = currentRun(l, chatRunId);
    denyUnless(owner.id === org.executiveRoleId && run.target.kind === "chat" && !message(l, run.target.messageId).ephemeral);
    allowed(pool, run.modelSnapshot); // The requesting chat must still be able to finish on its pinned route.
  }
  // Only the authenticated management chat can remain running; all other work retains the original gate.
  requireThat(!find(l, "SELECT 1 FROM runs WHERE state IN ('queued','running','waiting_approval','draining') AND (? IS NULL OR id<>?) LIMIT 1",
    chatRunId ?? null, chatRunId ?? null),
    "Pause or finish active work before changing policy");
  requireThat(org.rulesEpoch === expectedRulesEpoch, "Policy changed");
  change(l, "UPDATE company SET allowed_models_json=?,rules_epoch=rules_epoch+1 WHERE rules_epoch=?", json(pool), expectedRulesEpoch);
  emit(l, "company", org.id, expectedRulesEpoch + 1, "company.models_changed", "可用模型已更新");
  return company(l);
}

type Formation = { name: string; charter: string; kind: Department["kind"]; head: RoleProfile };

function establish(l: Ledger, root: MissionId | null, definition: Formation) {
  shape(definition, ["name", "charter", "kind", "head"]);
  const { name, charter, kind, head } = definition;
  denyUnless(kind === "project" || kind === "standing");
  const org = company(l);
  const dept = id<"department">(), lead = id<"role">();
  change(l, `INSERT INTO departments(id,company_id,name,charter,head_role_id,kind,mission_id,lifecycle,rev)
    VALUES(?,?,?,?,?,?,?,'active',1)`, dept, org.id, text(name, 120), text(charter), lead, kind, kind === "project" ? root : null);
  const author = root === null ? org.ownerPrincipal : org.executiveRoleId;
  emit(l, "department", dept, 1, "department.formed", "部门已建立", root, { headRoleId: lead, author });
  appoint(l, lead, "head", dept, head, author, root);
  bump(l, null);
  return department(l, dept);
}

export function formDepartment(l: Ledger, root: MissionId, definition: Formation) {
  denyUnless(root, "Mission required");
  return establish(l, root, definition);
}

/** Internal to the validated head-task transaction; an appointment without work never commits. */
export function hire(l: Ledger, head: RoleId, dept: DepartmentId, root: MissionId, data: RoleProfile) {
  const worker = id<"role">();
  appoint(l, worker, "specialist", dept, data, head, root);
  bump(l, dept);
  return worker;
}

export function publishRoleVersion(l: Ledger, actorId: RunId, roleId: RoleId, expectedRev: number, data: RoleProfile) {
  const actor = currentRun(l, actorId);
  const target = role(l, roleId);
  denyUnless(actor.root && target.departmentId, "Project and subordinate role required");
  if (target.kind === "head") {
    denyUnless(actor.run.target.kind === "mission" && find(l,
      "SELECT 1 FROM tasks WHERE mission_id=? AND department_id=?", actor.root.id, target.departmentId));
  } else {
    denyUnless(actor.owner.kind === "head" && actor.owner.departmentId === target.departmentId && target.kind === "specialist");
  }
  return publish(l, target, expectedRev, profile(company(l), data), actor.owner.id, actor.root.id);
}

export function retireRole(l: Ledger, actorId: RunId, roleId: RoleId, expectedRev: number) {
  const { parent, root } = headTask(l, actorId);
  const target = role(l, roleId);
  denyUnless(target.kind === "specialist" && target.departmentId === parent.departmentId);
  return retire(l, target, expectedRev, parent.effectiveOwnerRoleId, root.id);
}

function retire(l: Ledger, target: RoleView, expectedRev: number, author: RoleVersion["authoredBy"], root: MissionId | null) {
  denyUnless(target.kind === "specialist");
  const roleId = target.id;
  requireThat(target.status === "active" && target.rev === expectedRev &&
    department(l, target.departmentId).lifecycle === "active", "Role changed");
  requireThat(!find(l, `SELECT 1 FROM tasks t LEFT JOIN task_reassignments a ON a.task_id=t.id
    WHERE COALESCE(a.role_id,t.owner_role_id)=? AND t.state NOT IN ('passed','cancelled')`, roleId) &&
    !find(l, `SELECT 1 FROM runs WHERE role_id=? AND
      (state IN ('queued','running','waiting_approval','draining') OR pending_unknown_effects_json!='[]')`, roleId),
  "Role still occupied");
  change(l, "UPDATE roles SET status='retired',rev=rev+1 WHERE id=? AND rev=? AND status='active'", roleId, expectedRev);
  bump(l, target.departmentId);
  emit(l, "role", roleId, expectedRev + 1, "role.retired", "聘任已结束", root, { author });
  return role(l, roleId);
}

export function archiveDepartment(l: Ledger, actorId: RunId, deptId: DepartmentId, expectedRev: number) {
  executiveChat(l, actorId);
  return archive(l, deptId, expectedRev, company(l).executiveRoleId);
}

function archive(l: Ledger, deptId: DepartmentId, expectedRev: number, author: RoleVersion["authoredBy"]) {
  const dept = department(l, deptId);
  requireThat(dept.lifecycle === "active" && dept.rev === expectedRev, "Department changed");
  const referenced = all(l, `SELECT m.id,m.title FROM missions m WHERE m.control_state IN ('active','pausing','paused')
    AND (EXISTS (SELECT 1 FROM qa_receipt q WHERE q.mission_id=m.id AND q.department_id=?)
      OR instr(m.goal,?) OR instr(m.hard_constraints_json,?) OR instr(m.acceptance_json,?))`, deptId, deptId, deptId, deptId);
  requireThat(!referenced.length, `Department referenced by: ${referenced.map(m => `${m.id} ${m.title}`).join("; ")}`);
  const unfinished = find(l, `SELECT 1 FROM tasks t JOIN missions m ON m.id=t.mission_id
    WHERE t.department_id=? AND (t.state NOT IN ('passed','cancelled') OR m.control_state NOT IN ('completed','cancelled'))`, deptId);
  const pending = find(l, `SELECT 1 FROM approvals WHERE department_id=? AND
    (state='pending' OR (state='approved' AND kind!='question' AND consumed_at IS NULL))`, deptId);
  const live = find(l, `SELECT 1 FROM runs r JOIN roles p ON p.id=r.role_id WHERE p.department_id=?
    AND (r.state IN ('queued','running','waiting_approval','draining') OR r.pending_unknown_effects_json!='[]')`, deptId);
  requireThat(!unfinished && !pending && !live, "Department still in use");
  change(l, "UPDATE departments SET lifecycle='archived',rev=rev+1 WHERE id=? AND rev=?", deptId, expectedRev);
  const retired = execute(l, "UPDATE roles SET status='retired',rev=rev+1 WHERE department_id=? AND status='active'", deptId);
  bump(l, null);
  emit(l, "department", deptId, expectedRev + 1, "department.archived", "部门已归档", dept.missionId, { retired, author });
  return department(l, deptId);
}

// Owner-only entry points. No actor or run identifier is accepted from an IPC caller.
function view(l: Ledger, deptId: DepartmentId) {
  const result = getDepartmentViews(l, deptId)[0];
  requireThat(result, "Missing department", "integrity_error");
  return result;
}
export function ownerCreateDepartment(l: Ledger, name: string, charter: string, head: RoleProfile) {
  const result = establish(l, null, { name, charter, head, kind: "standing" });
  return view(l, result.id);
}
export function ownerUpdateDepartment(
  l: Ledger, deptId: DepartmentId, expectedRev: number, name: string, charter: string,
): DepartmentView {
  const dept = department(l, deptId);
  requireThat(dept.lifecycle === "active" && dept.rev === expectedRev, "Department changed");
  const cleanName = text(name, 120);
  const cleanCharter = text(charter);
  change(l, "UPDATE departments SET name=?,charter=?,rev=rev+1 WHERE id=? AND rev=? AND lifecycle='active'",
    cleanName, cleanCharter, deptId, expectedRev);
  bump(l, null);
  emit(l, "department", deptId, expectedRev + 1, "department.updated", "部门信息已更新", dept.missionId,
    { name: cleanName, author: company(l).ownerPrincipal });
  return view(l, deptId);
}
export function ownerHireRole(l: Ledger, deptId: DepartmentId, expectedDepartmentRev: number, data: RoleProfile) {
  const dept = department(l, deptId);
  requireThat(dept.lifecycle === "active" && dept.rev === expectedDepartmentRev, "Department changed");
  const worker = id<"role">();
  appoint(l, worker, "specialist", deptId, data, company(l).ownerPrincipal, dept.missionId);
  bump(l, deptId);
  return role(l, worker);
}
export function ownerUpdateRole(l: Ledger, roleId: RoleId, expectedRev: number, data: RoleProfile) {
  const org = company(l), target = role(l, roleId);
  denyUnless(target.kind !== "executive", "Use executive.configure");
  const dept = department(l, target.departmentId);
  requireThat(dept.lifecycle === "active", "Inactive department");
  return publish(l, target, expectedRev, profile(org, data), org.ownerPrincipal, dept.missionId);
}
export function ownerRetireRole(l: Ledger, roleId: RoleId, expectedRev: number) {
  return retire(l, role(l, roleId), expectedRev, company(l).ownerPrincipal, null);
}
export function ownerArchiveDepartment(l: Ledger, deptId: DepartmentId, expectedRev: number) {
  archive(l, deptId, expectedRev, company(l).ownerPrincipal);
  return view(l, deptId);
}
