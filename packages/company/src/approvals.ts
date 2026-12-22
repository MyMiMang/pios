import type {
  ApprovalAction, ApprovalCard, ApprovalId, ApprovalKind, ApprovalRequest, ApprovalResponse, MissionId, RunId,
} from "../../contracts/src/index.ts";
import { currentRun } from "./access.ts";
import { all, change, denyUnless, digest, emit, find, id, input, json, now, num, one, requireThat, str, write, type Ledger } from "./ledger.ts";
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
export function createApproval(l: Ledger, request: ApprovalRequest, options: { allowAuto?: boolean } = {}) {
  shape(request, ["runId", "kind", "action", "expiresAt"]);
  const { runId, kind, expiresAt } = request;
  const actor = currentRun(l, runId);
  const { root, task, run } = actor;
  denyUnless(root && run.target.kind !== "chat", "Only project work may request a decision");
  input(["tool", "computer", "outbound", "question", "org"].includes(kind));
  if (kind === "outbound") requireOutboundAllowed(root.hardConstraints);
  const time = now(l);
  input(Number.isSafeInteger(expiresAt) && expiresAt > time, "Expiry must be in the future");
  requireThat(!find(l, "SELECT id FROM approvals WHERE run_id=? AND " + outstanding, runId), "Outstanding decision");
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
  const reason = source === "tools" ? "工具设置已变，本次确认已作废"
    : source === "full_access" ? "完全权限已关闭，本次未用授权已作废" : "规矩版本已变，这张卡已失效";
  return all(l, approvalQuery + " WHERE a.consumed_at IS NULL AND " +
    "(a.state='pending' OR (a.state='approved' AND a.kind!='question'))" + filter).map(row => {
    const a = cardRow(row);
    change(l, "UPDATE approvals SET state='cancelled' WHERE id=? AND state=? AND consumed_at IS NULL", a.id, a.state);
    if (a.state === "pending")
      change(l, "UPDATE runs SET state='running' WHERE id=? AND state='waiting_approval'", a.runId);
    emit(l, "approval", a.id, a.state === "pending" ? 2 : 3, "approval.cancelled", reason, a.missionId, { runId: a.runId });
    return { ...a, state: "cancelled" as const };
  });
}

function closeCards(l: Ledger, state: "expired" | "cancelled", where: string, parameter: string | number) {
  for (const row of all(l, "SELECT id,run_id,state,mission_id FROM approvals WHERE " + outstanding + " AND " + where, parameter)) {
    const runId = str(row, "run_id");
    change(l, "UPDATE approvals SET state=? WHERE id=? AND " + outstanding, state, str(row, "id"));
    if (row.state === "pending" && state === "expired")
      change(l, "UPDATE runs SET state='running' WHERE id=? AND state='waiting_approval'", runId);
    emit(l, "approval", str(row, "id"), row.state === "pending" ? 2 : 3, "approval." + state,
      state === "expired" ? "确认已过期" : "确认已作废", str<MissionId>(row, "mission_id"), { runId });
  }
}
export function cancelRunCards(l: Ledger, runId: RunId) { closeCards(l, "cancelled", "run_id=?", runId); }
export function cancelRootCards(l: Ledger, root: string) { closeCards(l, "cancelled", "mission_id=?", root); }

/** Expirations must survive a rejected late click. Never commit a partial reply or start a timer. */
export function expireDue(l: Ledger) {
  const time = now(l);
  if (find(l, "SELECT id FROM approvals WHERE " + outstanding + " AND expires_at<=? LIMIT 1", time))
    write(l, () => closeCards(l, "expired", "expires_at<=?", time));
}

function confirmBinding(l: Ledger, a: ApprovalCard, state: "waiting_approval" | "running") {
  const actor = currentRun(l, a.runId, state);
  requireThat(actor.root?.id === a.missionId && actor.root.epoch === a.missionEpoch &&
    actor.run.targetRev === a.targetRev && company(l).rulesEpoch === a.rulesEpoch, "Approval was superseded");
}

export function respondApproval(l: Ledger, response: ApprovalResponse) {
  const a = card(l, response.id);
  const time = now(l);
  requireThat(a.state === "pending" && a.expiresAt > time && a.missionEpoch === response.expectedEpoch &&
    a.targetRev === response.targetRev && a.actionDigest === response.actionDigest, "Approval is stale or already answered");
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
