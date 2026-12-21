import type {
  ChatLane, ApprovalCard, ArtifactId, ArtifactSummary, Company, Department, DepartmentId, InboxMessage, MessageId, Mission, MissionId,
  Role, RoleId, RoleVersion, RoleView, Run, RunId, RunTarget, Task, TaskId, VersionId,
} from "../../contracts/src/index.ts";
import { decode, num, one, optional, requireThat, str, type Ledger, type Row } from "./ledger.ts";

export function company(l: Ledger): Company {
  const r = one(l, "SELECT * FROM company");
  return {
    id: str(r, "id"), ownerPrincipal: str(r, "owner_principal"), executiveRoleId: str(r, "executive_role_id"),
    orgRev: num(r, "org_rev"), rulesEpoch: num(r, "rules_epoch"), allowedModels: decode(r, "allowed_models_json"),
    segmentId: str(r, "segment_id"),
  };
}
export function departmentRow(r: Row): Department {
  return {
    id: str(r, "id"), companyId: str(r, "company_id"), name: str(r, "name"), charter: str(r, "charter"),
    headRoleId: str(r, "head_role_id"), kind: str(r, "kind"), missionId: optional(r, "mission_id"),
    lifecycle: str(r, "lifecycle"), rev: num(r, "rev"),
  };
}
export function department(l: Ledger, id: DepartmentId) {
  return departmentRow(one(l, "SELECT * FROM departments WHERE id=?", id));
}
export function versionRow(r: Row): RoleVersion {
  return {
    id: str(r, "id"), roleId: str(r, "role_id"), kind: str(r, "kind"), parentId: optional(r, "parent_id"),
    version: num(r, "version"), title: str(r, "title"), responsibilities: decode(r, "responsibilities_json"),
    persona: str(r, "persona"), modelRoute: decode(r, "model_route_json"), skillRefs: decode(r, "skill_refs_json"),
    toolCaps: decode(r, "tool_caps_json"), workspaceTemplate: str(r, "workspace_template"),
    hireReason: str(r, "hire_reason"), authoredBy: str(r, "authored_by"), createdAt: num(r, "created_at"),
  };
}
export function version(l: Ledger, id: VersionId) {
  return versionRow(one(l, "SELECT * FROM role_versions WHERE id=?", id));
}
export function roleRow(r: Row): Role {
  const fields = {
    id: str<RoleId>(r, "id"), companyId: str<Company["id"]>(r, "company_id"), profileHead: str<VersionId>(r, "profile_head"),
    rev: num(r, "rev"), status: str<Role["status"]>(r, "status"),
  };
  const kind = str<Role["kind"]>(r, "kind");
  return kind === "executive" ? { ...fields, kind, departmentId: null } : { ...fields, kind, departmentId: str(r, "department_id") };
}
export function role(l: Ledger, id: RoleId): RoleView {
  const r = roleRow(one(l, "SELECT * FROM roles WHERE id=?", id));
  return { ...r, profile: version(l, r.profileHead) };
}
export function messageRow(r: Row): InboxMessage {
  return {
    id: str(r, "id"), clientId: str(r, "client_id"), content: str(r, "content"), requestHash: str(r, "request_hash"),
    segmentId: str(r, "segment_id"), ephemeral: Boolean(num(r, "ephemeral")), replyToId: optional(r, "reply_to_id"),
    targetMissionId: optional(r, "target_mission_id"), targetEpoch: r.target_epoch === null ? null : num(r, "target_epoch"),
    executiveRoleVersionId: str(r, "executive_role_version_id"), executiveModelSnapshot: decode(r, "executive_model_snapshot_json"),
    attachments: decode(r, "attachments_json"), createdAt: num(r, "created_at"),
    ...(r.lane ? { chatLane: str<ChatLane>(r, "lane") } : {}),
    importedFiles: decode(r, "imported_files_json"),
  };
}
export function message(l: Ledger, id: MessageId) { return messageRow(one(l, "SELECT m.*,c.lane FROM inbox_messages m LEFT JOIN chat_lanes c ON c.message_id=m.id WHERE m.id=?", id)); }
export function missionRow(r: Row): Mission {
  return {
    id: str(r, "id"), depth: 0, companyId: str(r, "company_id"), executiveRoleId: str(r, "executive_role_id"),
    sourceMessageId: str(r, "source_message_id"), title: str(r, "title"), goal: str(r, "goal"),
    hardConstraints: decode(r, "hard_constraints_json"), acceptance: decode(r, "acceptance_json"),
    controlState: str(r, "control_state"), epoch: num(r, "epoch"), rev: num(r, "rev"),
    resultArtifactId: optional(r, "result_artifact_id"),
  };
}
export function mission(l: Ledger, id: MissionId) { return missionRow(one(l, "SELECT * FROM missions WHERE id=?", id)); }
export function activeMission(l: Ledger, id: MissionId, epoch: number) {
  const root = mission(l, id);
  requireThat(root.controlState === "active" && root.epoch === epoch, "Mission is closed or generation changed");
  return root;
}
export const effectiveOwnerSql = "COALESCE(a.role_id,t.owner_role_id)";
export const taskAssignmentJoin = "LEFT JOIN task_reassignments a ON a.task_id=t.id";
export const taskQuery = `SELECT t.*, a.role_id AS reassigned_role_id, a.assigned_by_run_id AS reassigned_by_run_id,
  a.note AS reassignment_note, a.updated_at AS reassignment_at FROM tasks t ${taskAssignmentJoin}`;

export function taskRow(r: Row): Task {
  const reassigned = optional<RoleId>(r, "reassigned_role_id");
  const common = {
    id: str<TaskId>(r, "id"), missionId: str<MissionId>(r, "mission_id"), departmentId: str<DepartmentId>(r, "department_id"),
    ownerRoleId: str<RoleId>(r, "owner_role_id"), assignedByRunId: str<RunId>(r, "assigned_by_run_id"),
    effectiveOwnerRoleId: reassigned ?? str<RoleId>(r, "owner_role_id"),
    ...(reassigned ? { reassignment: { roleId: reassigned, assignedByRunId: str<RunId>(r, "reassigned_by_run_id"),
      note: optional(r, "reassignment_note"), updatedAt: num(r, "reassignment_at") } } : {}),
    spec: decode<Task["spec"]>(r, "spec_json"),
    criteriaIds: decode<Task["criteriaIds"]>(r, "criteria_ids_json"), rev: num(r, "rev"),
    state: str<Task["state"]>(r, "state"), resultArtifactId: optional<ArtifactId>(r, "result_artifact_id"),
    reviewNote: optional(r, "review_note"),
  };
  return r.depth === 1 ? { ...common, depth: 1, parentTaskId: null } :
    { ...common, depth: 2, parentTaskId: str(r, "parent_task_id") };
}
export function task(l: Ledger, id: TaskId) { return taskRow(one(l, taskQuery + " WHERE t.id=?", id)); }
function target(r: Row): RunTarget {
  if (r.target_kind === "task") return { kind: "task", taskId: str(r, "target_id") };
  if (r.target_kind === "mission") return { kind: "mission", missionId: str(r, "target_id") };
  return { kind: "chat", messageId: str(r, "target_id") };
}
export function runRow(r: Row): Run {
  return {
    id: str(r, "id"), target: target(r), targetRev: num(r, "target_rev"), missionId: optional(r, "mission_id"),
    missionEpoch: r.mission_epoch === null ? null : num(r, "mission_epoch"), roleId: str(r, "role_id"),
    roleVersionId: str(r, "role_version_id"), attempt: num(r, "attempt"), execSessionId: str(r, "exec_session_id"),
    workspace: str(r, "workspace_id"), modelSnapshot: decode(r, "model_snapshot_json"), state: str(r, "state"),
    checkpoint: r.checkpoint_json === null ? null : decode(r, "checkpoint_json"),
    reconciliation: r.reconciliation_json === null ? null : decode(r, "reconciliation_json"),
    pendingUnknownEffects: decode(r, "pending_unknown_effects_json"), failureKey: optional(r, "failure_key"),
    consecutiveFailures: num(r, "consecutive_failures"), createdAt: num(r, "created_at"),
  };
}
export function run(l: Ledger, id: RunId) { return runRow(one(l, "SELECT * FROM runs WHERE id=?", id)); }
export const approvalQuery = `SELECT a.*,r.role_id,r.role_version_id,r.model_snapshot_json
  FROM approvals a JOIN runs r ON r.id=a.run_id`;
export function cardRow(r: Row): ApprovalCard {
  return {
    id: str(r, "id"), kind: str(r, "kind"), missionId: str(r, "mission_id"), taskId: optional(r, "task_id"),
    runId: str(r, "run_id"), requester: str(r, "role_id"), roleVersionId: str(r, "role_version_id"),
    departmentId: optional(r, "department_id"), originPath: decode(r, "origin_path_json"), model: decode(r, "model_snapshot_json"),
    action: str(r, "action"), actionDigest: str(r, "action_digest"), missionEpoch: num(r, "mission_epoch"),
    targetRev: num(r, "target_rev"), rulesEpoch: num(r, "rules_epoch"), state: str(r, "state"),
    expiresAt: num(r, "expires_at"), decisionNote: optional(r, "decision_note"),
    consumedAt: r.consumed_at === null ? null : num(r, "consumed_at"),
  };
}
export function artifactRow(r: Row): ArtifactSummary {
  return {
    id: str(r, "id"), missionId: str(r, "mission_id"), taskId: optional(r, "task_id"), runId: str(r, "run_id"),
    logicalId: str(r, "logical_id"), version: num(r, "version"), parentArtifactId: optional(r, "parent_artifact_id"),
    title: str(r, "title"), kind: str(r, "kind"), mediaType: str(r, "media_type"),
    contentHash: str(r, "content_hash"), sizeBytes: num(r, "size_bytes"), checks: decode(r, "checks_json"),
    verificationLevel: str(r, "verification_level"), createdAt: num(r, "created_at"),
  };
}
