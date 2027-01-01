import type {
  ApprovalAction, ApprovalCard, ApprovalId, ApprovalKind, ApprovalRequest, ApprovalResponse, IpcErrorReason, MissionId, RunId, TaskId,
} from "../../contracts/src/index.ts";
import { currentRun } from "./access.ts";
import { all, change, CompanyError, denyUnless, digest, emit, execute, find, id, input, json, now, num, one, requireThat, str, write, type Ledger, type Row } from "./ledger.ts";
import { approvalQuery, cardRow, company, department, version } from "./records.ts";
import { action, shape, text } from "./validate.ts";

function card(l: Ledger, id: ApprovalId) {
  return cardRow(one(l, approvalQuery + " WHERE a.id=?", id));
}
function signature(l: Ledger, runId: RunId, kind: ApprovalKind, details: ApprovalAction) {
  const binding = one(l, "SELECT mission_epoch,target_rev,role_version_id FROM runs WHERE id=?", runId);
  return digest(json([runId, binding.mission_epoch, binding.target_rev, binding.role_version_id, kind, action(details)]));
}
function pathFor(l: Ledger, actor: ReturnType<typeof currentRun>, summary: string) {
  const { root, run, task } = actor;
  denyUnless(root, "Approval needs a project");
  const path = [root.title];
  const source = version(l, run.roleVersionId);
  if (task) {
    const dept = department(l, task.departmentId);
    path.push(dept.name);
    if (task.depth === 2) {
      const parent = one(l, `SELECT r.role_version_id FROM runs r WHERE r.id=? AND r.role_id=? AND
        (r.task_id=? OR (r.target_kind='chat' AND r.message_id=?))`,
      task.assignedByRunId, dept.headRoleId, task.parentTaskId, root.sourceMessageId);
      path.push(version(l, str(parent, "role_version_id")).title);
    }
  }
  const model = run.modelSnapshot;
  path.push(source.title, model.provider + " / " + model.model, summary);
  return path;
}

export function requireOutboundAllowed(rules: readonly string[]) {
  // Exact, standalone root constraints. Free-form text is never permission to send.
  const blocked = rules.some(rule =>
    /^(?:no_outbound|先不要外发|禁止外发|不得外发|不要外发)[。.!！]?$/i.test(rule.normalize("NFKC").trim()));
  denyUnless(!blocked, "Project forbids sending");
}

const outstanding = "(state='pending' OR (state='approved' AND kind!='question' AND consumed_at IS NULL))";
export function createApproval(l: Ledger, request: ApprovalRequest, options: { allowAuto?: boolean; sessionTrustNote?: string } = {}) {
  shape(request, ["runId", "kind", "action", "expiresAt"]);
  const { runId, kind, expiresAt } = request;
  const actor = currentRun(l, runId);
  const { root, task, run } = actor;
  denyUnless(root && run.target.kind !== "chat", "Only project work may request a decision");
  input(["tool", "computer", "outbound", "question", "org"].includes(kind));
  if (kind === "outbound") requireOutboundAllowed(root.hardConstraints);
  const time = now(l);
  input(Number.isSafeInteger(expiresAt) && expiresAt > time, "Expiry must be in the future");
  requireThat(!find(l, "SELECT id FROM approvals INDEXED BY one_pending_card WHERE run_id=? AND " + outstanding, runId), "Outstanding decision");
  const details = action(request.action);
  const path = pathFor(l, actor, details.summary);
  const approvalId = id<"approval">();
  change(l, `INSERT INTO approvals(id,kind,mission_id,task_id,run_id,department_id,origin_path_json,action,action_digest,
    mission_epoch,target_rev,rules_epoch,expires_at,state,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,'pending',?)`,
  approvalId, kind, root.id, task?.id ?? null, runId, task?.departmentId ?? null, json(path), details.summary,
  signature(l, runId, kind, details), root.epoch, run.targetRev, company(l).rulesEpoch, expiresAt, time);
  const fullRow = find(l, "SELECT enabled,rev FROM full_access_state WHERE singleton=1");
  const fullEnabled = !!fullRow && num(fullRow, "enabled") === 1;
  const egressParam = details.parameters.egress;
  const autoKind = kind === "tool" || kind === "computer" || kind === "org";
  const autoAllowed = options.allowAuto !== false && (egressParam === undefined || egressParam === "offline");
  if (!fullEnabled && kind === "tool" && autoAllowed && typeof options.sessionTrustNote === "string" &&
      options.sessionTrustNote.startsWith("auto:session_trust:")) {
    change(l, "UPDATE approvals SET state='approved',decision_note=? WHERE id=? AND state='pending' AND consumed_at IS NULL",
      options.sessionTrustNote, approvalId);
    emit(l, "approval", approvalId, 2, "approval.auto_approved", "项目信任已自动放行", root.id,
      { runId, kind, action: details.summary, source: "session_trust" });
    return card(l, approvalId);
  }
  if (fullEnabled && autoKind && autoAllowed) {
    const fullRev = num(fullRow, "rev");
    const policyRev = num(one(l, "SELECT rev FROM tool_policies WHERE singleton=1"), "rev");
    const instanceId = str(one(l, "SELECT instance FROM installation WHERE singleton=1"), "instance");
    const note = `auto:full_access:rev=${fullRev}:policy=${policyRev}:instance=${instanceId}`;
    change(l, "UPDATE approvals SET state='approved',decision_note=? WHERE id=? AND state='pending' AND consumed_at IS NULL",
      note, approvalId);
    emit(l, "approval", approvalId, 2, "approval.auto_approved", "完全权限已自动放行", root.id,
      { runId, kind, action: details.summary, fullAccessRev: fullRev, policyRev, instanceId, source: "full_access" });
    return card(l, approvalId);
  }
  change(l, "UPDATE runs SET state='waiting_approval' WHERE id=? AND state='running'", runId);
  emit(l, "approval", approvalId, 1, "approval.requested", "等你确认", root.id, { runId, kind });
  return card(l, approvalId);
}

/** Revoke only outstanding decisions. The host releases waiters with the returned cards after COMMIT. */
export function invalidatePolicyCards(l: Ledger, source: "tools" | "rules" | "full_access") {
  const filter = source === "tools"
    ? " AND EXISTS (SELECT 1 FROM tool_audit_log x WHERE x.approval_id=a.id AND x.outcome='waiting')"
    : source === "full_access"
      ? " AND (a.kind IN ('tool','computer','org') OR EXISTS (SELECT 1 FROM tool_audit_log x WHERE x.approval_id=a.id AND x.outcome='waiting'))"
      : "";
  const reason = source === "rules" ? "approval_binding_changed" : "approval_policy_changed";
  const at = now(l);
  return all(l, approvalQuery + ` WHERE ${outstandingAlias}` + filter).map(row => {
    const a = cardRow(row);
    closeCard(l, row, reason, at);
    if (a.state === "pending")
      change(l, "UPDATE runs SET state='running' WHERE id=? AND state='waiting_approval'", a.runId);
    return card(l, a.id);
  });
}

const closureText = {
  approval_expired: "这张审批卡已过期，请勿再操作。",
  approval_task_passed: "对应任务已通过验收，这张审批卡已自动关闭。",
  approval_task_cancelled: "对应任务已取消，这张审批卡已自动关闭。",
  approval_mission_ended: "所属项目已结束，这张审批卡已自动关闭。",
  approval_policy_changed: "本次审批的权限设置已变，这张审批卡已失效。",
  approval_action_ended: "原操作已中止，这张审批卡已关闭。",
  approval_run_ended: "这次执行已结束，这张审批卡已自动关闭。",
  approval_binding_changed: "任务、项目或规矩版本已变，这张审批卡已失效。",
} as const satisfies Partial<Record<IpcErrorReason, string>>;
type ClosureReason = keyof typeof closureText;
function closeCard(l: Ledger, row: Row, reasonCode: ClosureReason, closedAt: number, resumeWait = false) {
  const approvalId = str(row, "id");
  const runId = str(row, "run_id");
  const state = reasonCode === "approval_expired" ? "expired" : "cancelled";
  const reason = closureText[reasonCode];
  // decision_once seals the original note after approval. The audit event records the
  // invalidation reason for all cards, including already-approved, unconsumed grants.
  change(l, `UPDATE approvals SET state=?,decision_note=CASE WHEN state='pending' THEN ? ELSE decision_note END
    WHERE id=? AND ${outstanding}`, state, reason, approvalId);
  if (resumeWait && row.state === "pending") {
    // A historical card may outlive its run or cease to bind to the live attempt.
    execute(l, `UPDATE runs SET state='running' WHERE id=? AND state='waiting_approval'
      AND EXISTS (SELECT 1 ${approvalScope} WHERE a.id=? AND m.control_state='active'
        AND (t.id IS NULL OR t.state='running') AND NOT ${invalidBinding})
      AND NOT EXISTS (SELECT 1 FROM approvals WHERE run_id=? AND state='pending')`, runId, approvalId, runId);
  }
  emit(l, "approval", approvalId, row.state === "pending" ? 2 : 3, "approval." + state,
    reason, str<MissionId>(row, "mission_id"), { runId, by: "system", autoClosed: true, reasonCode, closedAt });
}
function closeCards(l: Ledger, where: string, parameter: string | number, reason: ClosureReason, at = now(l)) {
  for (const row of all(l, `SELECT id,run_id,state,mission_id FROM approvals INDEXED BY one_pending_card WHERE ${outstanding} AND ${where}`, parameter))
    closeCard(l, row, reason, at, reason === "approval_expired");
}
export function cancelRunCards(l: Ledger, runId: RunId, reason: "approval_run_ended" | "approval_action_ended") {
  closeCards(l, "run_id=?", runId, reason);
}
export function cancelRootCards(l: Ledger, root: MissionId, reason: "approval_mission_ended" | "approval_binding_changed") {
  closeCards(l, "mission_id=?", root, reason);
}
export function cancelTaskCards(l: Ledger, taskId: TaskId, reason: "approval_task_passed" | "approval_task_cancelled") {
  closeCards(l, "task_id=?", taskId, reason);
}

/** Expirations must survive a rejected late click. Never commit a partial reply or start a timer. */
export function expireDue(l: Ledger) {
  const time = now(l);
  if (find(l, `SELECT 1 FROM approvals INDEXED BY one_pending_card WHERE ${outstanding} AND expires_at<=? LIMIT 1`, time))
    write(l, () => closeCards(l, "expires_at<=?", time, "approval_expired", time));
}

const outstandingAlias = "(a.state='pending' OR (a.state='approved' AND a.kind!='question' AND a.consumed_at IS NULL))";
const approvalJoins = `JOIN runs r ON r.id=a.run_id JOIN missions m ON m.id=a.mission_id
  LEFT JOIN tasks t ON t.id=a.task_id`;
const approvalScope = `FROM approvals a ${approvalJoins}`;
const staleApprovalFrom = `FROM approvals a INDEXED BY one_pending_card ${approvalJoins}`;
const invalidBinding = `(a.mission_epoch!=m.epoch OR a.mission_epoch IS NOT r.mission_epoch OR
  a.target_rev!=r.target_rev OR a.target_rev!=CASE WHEN a.task_id IS NULL THEN m.rev ELSE t.rev END OR
  a.rules_epoch!=(SELECT rules_epoch FROM company WHERE singleton=1))`;
const staleApproval = `(${invalidBinding} OR r.state IN ('succeeded','failed','cancelled','paused') OR
  t.state IN ('passed','cancelled') OR m.control_state IN ('completed','cancelled'))`;
const staleApprovalScope = `${staleApprovalFrom} WHERE ${outstandingAlias} AND ${staleApproval}`;
const closureReason = `CASE
  WHEN t.state='passed' THEN 'approval_task_passed'
  WHEN m.control_state IN ('completed','cancelled') THEN 'approval_mission_ended'
  WHEN t.state='cancelled' THEN 'approval_task_cancelled'
  WHEN r.state IN ('succeeded','failed','cancelled','paused') THEN 'approval_run_ended'
  WHEN ${invalidBinding} THEN 'approval_binding_changed' END`;

export function hasStaleApprovals(l: Ledger) {
  return !!find(l, `SELECT 1 ${staleApprovalScope} LIMIT 1`);
}
export function reconcileStaleApprovals(l: Ledger) {
  const at = now(l);
  for (const row of all(l, `SELECT a.id,a.run_id,a.state,a.mission_id,${closureReason} AS reason ${staleApprovalScope}`))
    closeCard(l, row, str<ClosureReason>(row, "reason"), at);
}

function closedApprovalError(l: Ledger, a: ApprovalCard) {
  let reason: ClosureReason | null = a.state === "expired" ? "approval_expired" : null;
  if (a.state === "cancelled") {
    const binding = one(l, `SELECT ${closureReason} AS reason ${approvalScope} WHERE a.id=?`, a.id);
    const current = binding.reason === null ? null : str<ClosureReason>(binding, "reason");
    if (current === "approval_task_passed" || current === "approval_task_cancelled" || current === "approval_mission_ended") {
      reason = current;
    } else {
      const audit = find(l, `SELECT json_extract(payload_json,'$.reasonCode') AS reason FROM events
        WHERE mission_id=? AND entity_type='approval' AND entity_id=? AND kind='approval.cancelled' ORDER BY seq DESC LIMIT 1`,
        a.missionId, a.id);
      const recorded = audit?.reason;
      // Old cancellation events may predate the reason code. Never display raw notes.
      reason = typeof recorded === "string" && Object.hasOwn(closureText, recorded) ? recorded as ClosureReason : current;
    }
  }
  return new CompanyError("conflict", "Approval is closed", reason
    ? { reason, userDetail: closureText[reason] }
    : { reason: "approval_already_settled", userDetail: "这张审批卡已处理，不需要再操作。" });
}

function confirmBinding(l: Ledger, a: ApprovalCard, state: "waiting_approval" | "running") {
  const actor = currentRun(l, a.runId, state);
  requireThat(actor.root?.id === a.missionId && actor.root.epoch === a.missionEpoch &&
    actor.run.targetRev === a.targetRev && company(l).rulesEpoch === a.rulesEpoch, "Approval was superseded");
}

export function respondApproval(l: Ledger, response: ApprovalResponse) {
  const a = card(l, response.id);
  const time = now(l);
  if (a.state !== "pending") throw closedApprovalError(l, a);
  if (a.expiresAt <= time) throw new CompanyError("conflict", "Approval expired",
    { reason: "approval_expired", userDetail: closureText.approval_expired });
  if (a.missionEpoch !== response.expectedEpoch || a.targetRev !== response.targetRev || a.actionDigest !== response.actionDigest)
    throw new CompanyError("conflict", "Approval version mismatch",
      { reason: "approval_binding_changed", userDetail: "审批信息和当前卡片不一致，请刷新后重新确认。" });
  confirmBinding(l, a, "waiting_approval");
  const answer = response.decision === "answer";
  shape(response, ["id", "decision", "targetRev", "expectedEpoch", "actionDigest", answer ? "answer" : "note"]);
  input(["answer", "approve", "reject"].includes(response.decision));
  denyUnless(response.decision === "reject" || (a.kind === "question") === answer, "Answer and authorization are distinct");
  const note = answer ? text(response.answer) : response.note === undefined ? null : text(response.note);
  const state = response.decision === "reject" ? "rejected" : "approved";
  change(l, `UPDATE approvals SET state=?,decision_note=? WHERE id=? AND state='pending' AND expires_at>?
    AND mission_epoch=? AND target_rev=? AND action_digest=? AND rules_epoch=?`, state, note,
  a.id, time, response.expectedEpoch, response.targetRev, response.actionDigest, a.rulesEpoch);
  change(l, "UPDATE runs SET state='running' WHERE id=? AND state='waiting_approval'", a.runId);
  emit(l, "approval", a.id, 2, answer ? "question.answered" : "approval." + state, "已收到决定", a.missionId, { runId: a.runId });
  return card(l, a.id);
}

/** A card response is not itself a reusable permission. The eventual gateway must redeem this exact action once. */
export function consumeApproval(l: Ledger, id: ApprovalId, runId: RunId, kind: ApprovalKind, details: ApprovalAction) {
  const approved = card(l, id);
  const time = now(l);
  requireThat(approved.kind !== "question" && approved.kind === kind && approved.runId === runId &&
    approved.state === "approved" && approved.consumedAt === null && approved.expiresAt > time, "No matching permission");
  confirmBinding(l, approved, "running");
  change(l, `UPDATE approvals SET consumed_at=? WHERE id=? AND run_id=? AND kind=? AND kind!='question'
    AND action_digest=? AND state='approved' AND consumed_at IS NULL AND expires_at>?`,
  time, id, runId, kind, signature(l, runId, kind, details), time);
  emit(l, "approval", id, 3, "approval.consumed", "本次授权已使用", approved.missionId, { runId });
  return card(l, id);
}
