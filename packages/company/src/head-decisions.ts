import type { ArtifactId, HeadDecisionCommand, HeadDecisionRecord, MissionId, RunId, TaskId } from "../../contracts/src/index.ts";
import { exportArtifact, metadata } from "./artifacts.ts";
import { cancelMission } from "./control.ts";
import { all, CompanyError, decode, emit, find, input, num, requireThat, str, type Ledger } from "./ledger.ts";
import { department, mission, run, task, version } from "./records.ts";
import { text } from "./validate.ts";

type Response = Extract<HeadDecisionCommand, { kind: "head.decision.respond" }>;
type Proposal = Pick<HeadDecisionRecord, "id" | "kind" | "summary" | "question" | "options" | "proposedPlan" | "nextStep">;
type Resolution = Pick<HeadDecisionRecord, "outcome" | "selectedOptionId" | "ownerAnswer">;
const requested = "task.decision_requested", resolved = "task.decision_resolved";

export function decisionDraft(l: Ledger, artifactId: ArtifactId, runId: RunId, taskId: TaskId, decisionId: string) {
  const info = metadata(l, artifactId);
  requireThat(info.runId === runId && info.taskId === taskId && info.kind === "draft" && info.verificationLevel === "checked" &&
    info.mediaType === "application/json" && info.sizeBytes <= 128_000, "Invalid decision draft");
  const data: Proposal = JSON.parse(new TextDecoder().decode(exportArtifact(l, info.id)));
  requireThat(data.id === decisionId && Array.isArray(data.options), "Mismatched decision");
  return data;
}

// The immutable draft owns the question. Only a committed settlement makes it a decision.
// Answers are in the same transaction as cancellation. Public event readers strip the private fields.
export function listHeadDecisions(l: Ledger, scope?: MissionId): HeadDecisionRecord[] {
  const result: HeadDecisionRecord[] = [];
  const rows = all(l, `SELECT * FROM events WHERE kind IN (?,?) ${scope ? "AND mission_id=?" : ""} ORDER BY seq`,
    requested, resolved, ...(scope ? [scope] : []));
  const replies = new Map<string, Resolution & { resolvedAt: number }>();
  for (const row of rows) if (row.kind === resolved) {
    const data = decode<Resolution & { decisionId: string }>(row, "payload_json");
    replies.set(data.decisionId, { ...data, resolvedAt: num(row, "created_at") });
  }
  for (const row of rows) if (row.kind === requested) {
    const { decisionId, artifactId, epoch, runId } = decode<{ decisionId: string; artifactId: ArtifactId; epoch: number; runId: RunId }>(row, "payload_json");
    const t = task(l, str(row, "entity_id")), root = mission(l, t.missionId), r = run(l, runId);
    const { kind, summary, question, options, proposedPlan, nextStep } = decisionDraft(l, artifactId, runId, t.id, decisionId);
    const reply = replies.get(decisionId), targetRev = num(row, "entity_rev");
    const current = root.controlState === "active" && root.epoch === epoch && t.rev === targetRev && t.state === "queued" &&
      t.effectiveOwnerRoleId === r.roleId;
    const state = reply ? reply.outcome === "proceed" ? "answered" : "cancelled" : current ? "pending" : "cancelled";
    result.push({ id: decisionId, missionId: root.id, missionTitle: root.title, missionEpoch: epoch, taskId: t.id, targetRev,
      departmentId: t.departmentId, departmentName: department(l, t.departmentId).name, headRoleId: r.roleId,
      headTitle: version(l, r.roleVersionId).title, runId, artifactId, kind, summary, question, options, proposedPlan, nextStep,
      state, outcome: reply?.outcome ?? null, selectedOptionId: reply?.selectedOptionId ?? null, ownerAnswer: reply?.ownerAnswer ?? null,
      createdAt: num(row, "created_at"), resolvedAt: reply?.resolvedAt ?? null });
  }
  return result;
}

export function respondHeadDecision(l: Ledger, c: Response) {
  input(["proceed", "cancel_mission", "defer"].includes(c.action) && Number.isSafeInteger(c.targetRev) && Number.isSafeInteger(c.expectedEpoch));
  const entry = find(l, `SELECT mission_id FROM events WHERE kind=? AND json_extract(payload_json,'$.decisionId')=?`, requested, text(c.id, 100));
  const d = entry && listHeadDecisions(l, str<MissionId>(entry, "mission_id")).find(x => x.id === c.id);
  if (!d || d.state !== "pending" || d.missionEpoch !== c.expectedEpoch || d.targetRev !== c.targetRev) {
    const detail = "这张决策卡已处理或项目状态已变更，请刷新后查看最新进度。";
    throw new CompanyError("conflict", detail, { userDetail: detail });
  }
  if (c.action === "defer") return { decision: d };
  const answer = c.answer === undefined ? null : text(c.answer, 2000).trim();
  input(answer === null || !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(answer));
  input(c.optionId === undefined || d.options.some(o => o.id === c.optionId));
  input(c.action !== "proceed" || c.optionId || answer, "请选择方案或填写答复");
  const cancel = c.action === "cancel_mission";
  if (cancel) {
    requireThat(!find(l, "SELECT 1 FROM runs WHERE mission_id=? AND state='queued'", d.missionId), "项目仍有排队中的执行，请先停止");
    cancelMission(l, d.missionId, d.missionEpoch);
  }
  emit(l, "task", d.taskId, d.targetRev, resolved, cancel ? "老板已决定取消项目" : "老板已回复组长", d.missionId,
    { decisionId: d.id, outcome: c.action, selectedOptionId: c.optionId ?? null, ownerAnswer: answer });
  return { decision: listHeadDecisions(l, d.missionId).find(x => x.id === d.id)!, ...(cancel ? { missionCancelled: true } : {}) };
}
