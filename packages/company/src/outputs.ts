import { decisionDraft } from "./head-decisions.ts";
import { needsModelReply } from "./inbox.ts";
import {
  MAX_MODEL_CALLS, type ArtifactId, type InboxMessage, type InTurnMessageReceipt, type MessageId, type MessageResult, type Mission, type MissionInput,
  type MissionSupplementReceipt, type ModelReceipt, type Run, type RunId, type RunOutput, type SegmentId,
} from "../../contracts/src/index.ts";
import { currentRun } from "./access.ts";
import { all, change, CompanyError, decode, emit, find, input, json, now, num, one, optional, requireThat, str, type Ledger, type Row } from "./ledger.ts";
import { message, messageRow, mission, runRow } from "./records.ts";
import { completeMission, completeMissionDirectlyByHead } from "./reviews.ts";
import { finishRun, succeed } from "./runs.ts";
import { openMission } from "./tasks.ts";
import { record } from "./validate.ts";

export const outputSchema = [
  `CREATE TABLE run_outputs (
    run_id TEXT PRIMARY KEY REFERENCES runs(id), message_id TEXT REFERENCES inbox_messages(id),
    mission_id TEXT REFERENCES missions(id), text TEXT NOT NULL,
    receipt_json TEXT NOT NULL CHECK(json_type(receipt_json)='object'), created_at INTEGER NOT NULL
  ) STRICT`,
  "CREATE INDEX outputs_message ON run_outputs(message_id)",
  "CREATE INDEX outputs_root ON run_outputs(mission_id)",
  "CREATE TRIGGER freeze_output BEFORE UPDATE ON run_outputs BEGIN SELECT RAISE(ABORT,'immutable output'); END",
  "CREATE TRIGGER keep_output BEFORE DELETE ON run_outputs BEGIN SELECT RAISE(ABORT,'immutable output'); END",
] as const;

export const MAX_HANDOFFS_PER_REV = 8;

export type Disposition = Readonly<
  | { type: "open"; project: MissionInput }
  | { type: "complete" | "complete_direct"; qaRequirement?: string | import("../../contracts/src/index.ts").QaCompletionRequirement; result: ArtifactId }
  | { type: "yield" }
  | { type: "await_decision"; decisionId: string; artifactId: ArtifactId; checkpoint: Readonly<Record<string, string>> }
  | {
      type: "handoff";
      artifactId?: ArtifactId;
      checkpoint: Readonly<Record<string, string>>;
      trigger?: "model" | "host_rotate";
      phase?: "checkpoint" | "rotating" | "resumed" | "compacted";
    }
  | { type: "finish"; result?: ArtifactId }
>;

function checkedReceipt(receipt: ModelReceipt) {
  const { accountId, failoverFrom } = receipt.route;
  const valid = (id: unknown) => typeof id === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/.test(id);
  input(accountId === undefined || valid(accountId));
  input(failoverFrom === undefined || (Array.isArray(failoverFrom) && failoverFrom.length < 16 &&
    failoverFrom.every(valid) && new Set(failoverFrom).size === failoverFrom.length && !failoverFrom.includes(accountId)));
  return receipt;
}

const supplementEvents = `SELECT e.* FROM events e JOIN inbox_messages m ON m.id=e.entity_id
  WHERE e.kind='mission.supplement' AND e.entity_type='message'`;

function supplementReceipt(row: Row): MissionSupplementReceipt {
  const { epoch, revision } = decode<Pick<MissionSupplementReceipt, "epoch" | "revision">>(row, "payload_json");
  return {
    messageId: str(row, "entity_id"), missionId: str(row, "mission_id"), cursor: num(row, "seq"),
    epoch, revision, text: str(row, "safe_summary"), createdAt: num(row, "created_at"),
  };
}

/** The receipt lives in the same immutable transaction as the inbox message; event payloads contain no user text. */
export function recordMissionSupplement(l: Ledger, msg: InboxMessage) {
  requireThat(msg.targetMissionId && msg.targetEpoch !== null && !msg.ephemeral, "Project supplement required");
  const root = mission(l, msg.targetMissionId);
  requireThat(root.controlState === "active" && root.epoch === msg.targetEpoch, "Project has changed");
  emit(l, "message", msg.id, 1, "mission.supplement", "已收到补充，已记入项目。", root.id,
    { epoch: root.epoch, revision: root.rev });
  return supplementReceipt(one(l, supplementEvents + " AND e.entity_id=?", msg.id));
}

export function supplementReceiptsInSegment(l: Ledger, segmentId: InboxMessage["segmentId"]) {
  return all(l, supplementEvents + ` AND m.id IN
    (SELECT id FROM inbox_messages WHERE segment_id=? ORDER BY rowid DESC LIMIT 100) ORDER BY e.seq`, segmentId)
    .map(supplementReceipt);
}

const supplementScope = ` AND e.mission_id=? AND m.target_mission_id=e.mission_id AND m.target_epoch=?
  AND json_extract(e.payload_json,'$.revision')=?`;
const supplementReads = `SELECT r.target_id, MAX(json_extract(e.payload_json,'$.through')) AS through
  FROM events e JOIN runs r ON r.id=e.entity_id
  WHERE e.kind='mission.supplement_consumed' AND e.entity_type='run' AND e.mission_id=?
    AND r.mission_epoch=? AND r.state='succeeded'`;

export function missionSupplementState(l: Ledger, root: Mission) {
  const latest = find(l, supplementEvents + supplementScope + " ORDER BY e.seq DESC LIMIT 1", root.id, root.epoch, root.rev);
  if (!latest) return undefined;
  const consumedByTarget: Record<string, number> = {};
  for (const row of all(l, supplementReads + ` AND (r.target_kind='mission' AND r.target_rev=? OR
    r.target_kind='task' AND EXISTS (SELECT 1 FROM tasks t WHERE t.id=r.task_id AND t.depth=1
      AND t.rev=r.target_rev)) GROUP BY r.target_id`, root.id, root.epoch, root.rev)) {
    consumedByTarget[str(row, "target_id")] = num(row, "through");
  }
  return { latestCursor: num(latest, "seq"), consumedByTarget };
}

export function missionSupplementsForRun(l: Ledger, runId: RunId) {
  const { run: r, root, task } = currentRun(l, runId);
  if (!root || !(r.target.kind === "mission" || task?.depth === 1)) return { entries: [], through: null };
  const targetId = task?.id ?? root.id;
  const previous = find(l, supplementReads + " AND r.target_id=? AND r.target_rev=? GROUP BY r.target_id",
    root.id, root.epoch, targetId, r.targetRev);
  const rows = all(l, `SELECT m.*, c.lane, e.seq AS cursor FROM events e JOIN inbox_messages m ON m.id=e.entity_id
    LEFT JOIN chat_lanes c ON c.message_id=m.id
    WHERE e.kind='mission.supplement' AND e.entity_type='message'` + supplementScope + " AND e.seq>? ORDER BY e.seq LIMIT 20",
  root.id, root.epoch, root.rev, previous ? num(previous, "through") : 0);
  const entries = rows.map(row => ({ cursor: num(row, "cursor"), message: messageRow(row) }));
  return { entries, through: entries.at(-1)?.cursor ?? null };
}

function recordSupplementRead(l: Ledger, r: Run, root: Mission, through: number) {
  emit(l, "run", r.id, r.attempt, "mission.supplement_consumed", "本轮已收到项目补充", root.id, { through });
}

/** Commit the user-visible response and the true domain transition together, never from a stale callback. */
export function settleModelRun(l: Ledger, runId: RunId,
  output: { text: string; receipt: ModelReceipt; supplementThrough?: number | null }, decision: Disposition) {
  const { run: r, task, root, owner } = currentRun(l, runId);
  let messageId = r.target.kind === "chat" ? r.target.messageId : null;
  const receipt = checkedReceipt(output.receipt);
  input(typeof output.text === "string" && output.text.length <= 262144 && Number.isSafeInteger(receipt.calls) &&
    receipt.calls >= 1 && receipt.calls <= MAX_MODEL_CALLS && receipt.calls === receipt.observations.length);
  const { selected, sent, fast } = receipt.route;
  requireThat(selected.provider === r.modelSnapshot.provider && selected.model === r.modelSnapshot.model &&
    selected.thinking === r.modelSnapshot.thinking && selected.fast === r.modelSnapshot.fast &&
    fast.requested === selected.fast && sent.provider === selected.provider && (!fast.dispatched || fast.requested),
  "Mismatched runtime receipt");
  const supplementThrough = decision.type === "handoff" ? null : output.supplementThrough;
  if (supplementThrough != null) {
    input(Number.isSafeInteger(supplementThrough) && supplementThrough > 0);
    requireThat(root && (r.target.kind === "mission" || task?.depth === 1) &&
      find(l, supplementEvents + supplementScope + " AND e.seq=?", root.id, root.epoch, root.rev, supplementThrough),
    "Invalid project supplement cursor");
    recordSupplementRead(l, r, root, supplementThrough);
  }
  let missionId = r.missionId;
  switch (decision.type) {
    case "open":
      missionId = openMission(l, r.id, decision.project).id;
      break;
    case "complete":
    case "complete_direct": {
      const head = decision.type === "complete_direct" && owner.kind === "head" && task?.depth === 1 ? task : null;
      requireThat(root && (decision.type === "complete_direct" ? head : r.target.kind === "mission"), "Not a project completion attempt");
      const pending = missionSupplementState(l, root);
      const read = Math.max(pending?.consumedByTarget[head?.id ?? root.id] ?? 0, supplementThrough ?? 0);
      if (pending && pending.latestCursor > read) {
        if (head) change(l, "UPDATE tasks SET state='queued' WHERE id=? AND rev=? AND state='running'", head.id, head.rev);
        succeed(l, r);
        emit(l, "run", r.id, r.attempt, "mission.review_deferred", "验收期间收到补充，等待重新验收", root.id);
      } else {
        const complete = head ? completeMissionDirectlyByHead : completeMission;
        messageId = complete(l, r.id, decision.result, decision.qaRequirement).sourceMessageId;
      }
      break;
    }
    case "yield": {
      requireThat(root && (task?.depth === 1 || r.target.kind === "mission"), "Not a supervising attempt");
      const clause = task ? "parent_task_id=?" : "depth=1 AND mission_id=?";
      const escalated = find(l, `SELECT 1 FROM events WHERE mission_id=? AND entity_type='incident'
        AND kind='incident.escalated' AND json_extract(payload_json,'$.actorRunId')=?`, root.id, r.id);
      requireThat(supplementThrough != null || escalated || find(l, "SELECT 1 FROM tasks WHERE " + clause + " AND state NOT IN ('passed','cancelled')",
        task?.id ?? root.id), "Cannot wait without work");
      // Do not hold a slot, a CLI process, or an account while children work.
      if (task) change(l, "UPDATE tasks SET state='queued' WHERE id=? AND rev=? AND state='running'", task.id, task.rev);
      succeed(l, r);
      emit(l, "run", runId, r.attempt, "run.delegated", "已交办，等下级回报", root.id);
      break;
    }
    case "await_decision": {
      requireThat(root && task?.depth === 1 && owner.kind === "head" && r.target.kind === "task", "Head task required");
      requireThat(!find(l, `SELECT 1 FROM tasks WHERE parent_task_id=? AND state NOT IN ('passed','cancelled')`, task.id) &&
        !find(l, `SELECT 1 FROM runs WHERE mission_id=? AND pending_unknown_effects_json!='[]'`, root.id), "先收口子任务并核实未知副作用");
      const { decisionId, artifactId } = decision;
      const draft = decisionDraft(l, artifactId, r.id, task.id, decisionId);
      const checkpoint = record({ ...decision.checkpoint, kind: "owner_decision", decisionId, artifactId,
        summary: draft.summary, nextStep: draft.nextStep });
      change(l, "UPDATE runs SET checkpoint_json=? WHERE id=? AND state='running'", json(checkpoint), r.id);
      change(l, "UPDATE tasks SET state='queued' WHERE id=? AND rev=? AND state='running'", task.id, task.rev);
      succeed(l, r);
      emit(l, "task", task.id, task.rev, "task.decision_requested", "组长等待老板拍板", root.id,
        { epoch: root.epoch, runId: r.id, decisionId, artifactId });
      break;
    }
    case "handoff": {
      requireThat(root && task && r.target.kind === "task" && (owner.kind === "head" || owner.kind === "specialist"),
        "Not an active task attempt");
      const { artifactId, trigger, phase } = decision;
      input(trigger === undefined || trigger === "model" || trigger === "host_rotate", "Invalid handoff trigger");
      input(phase === undefined || phase === "checkpoint" || phase === "rotating" || phase === "resumed" || phase === "compacted",
        "Invalid handoff phase");
      const handoffs = num(one(l, `SELECT COUNT(*) AS n FROM events WHERE kind='task.handoff' AND mission_id=?
        AND entity_type='task' AND entity_id=? AND entity_rev=? AND json_extract(payload_json,'$.epoch')=?`,
      root.id, task.id, task.rev, root.epoch), "n");
      if (handoffs >= MAX_HANDOFFS_PER_REV) throw new CompanyError("circuit_open", "Handoff limit reached");
      if (artifactId !== undefined) requireThat(find(l, `SELECT 1 FROM artifacts
        WHERE id=? AND run_id=? AND task_id=? AND mission_id=? AND kind='draft'`, artifactId, r.id, task.id, root.id),
      "Handoff draft is not from this attempt");
      const checkpoint = record(decision.checkpoint);
      if (checkpoint.kind === "host_handoff" && checkpoint.frameHash) {
        const previousHostHandoff = find(l, `SELECT checkpoint_json FROM runs
          WHERE mission_id=? AND target_kind='task' AND target_id=? AND target_rev=? AND mission_epoch=?
            AND state='succeeded' AND id!=? AND json_extract(checkpoint_json,'$.kind')='host_handoff'
          ORDER BY attempt DESC LIMIT 1`,
        root.id, task.id, task.rev, root.epoch, r.id);
        if (previousHostHandoff) {
          const prevCp = decode<Readonly<Record<string, string>>>(previousHostHandoff, "checkpoint_json");
          if (prevCp.frameHash === checkpoint.frameHash) {
            throw new CompanyError("circuit_open", "Zero-progress host handoff loop detected");
          }
        }
      }
      change(l, "UPDATE runs SET checkpoint_json=? WHERE id=? AND state='running'", json(checkpoint), r.id);
      change(l, "UPDATE tasks SET state='queued' WHERE id=? AND rev=? AND state='running'", task.id, task.rev);
      succeed(l, r);
      emit(l, "task", task.id, task.rev, "task.handoff", "本次执行已保存交接，等待续跑", root.id, {
        epoch: root.epoch,
        runId: r.id,
        artifactId: artifactId ?? null,
        ...(trigger !== undefined ? { trigger } : {}),
        ...(phase !== undefined ? { phase } : {}),
      });
      break;
    }
    case "finish":
      requireThat(r.target.kind !== "mission", "Executive must decide or delegate");
      finishRun(l, runId, decision.result);
      break;
    default: throw new Error("Unknown disposition");
  }
  const at = now(l);
  change(l, "INSERT INTO run_outputs VALUES(?,?,?,?,?,?)", runId, messageId, missionId, output.text, json(receipt), at);
  emit(l, "run", runId, r.attempt, "run.output", "已收到模型回执", missionId, { messageId, calls: receipt.calls });
  return { runId, messageId, missionId, text: output.text, receipt, createdAt: at };
}

export function outputRow(row: Row): RunOutput {
  return {
    runId: str(row, "run_id"), messageId: optional(row, "message_id"), missionId: optional(row, "mission_id"),
    text: str(row, "text"), receipt: checkedReceipt(decode(row, "receipt_json")), createdAt: num(row, "created_at"),
  };
}
type InTurnInfo = Pick<InTurnMessageReceipt, "runId" | "parentMessageId" | "mode">;

export function recordInTurnMessageEvent(l: Ledger, msg: InboxMessage, info: InTurnInfo) {
  emit(l, "message", msg.id, 1, "message.in_turn", "已收到对话补充", msg.targetMissionId,
    { runId: info.runId, parentMessageId: info.parentMessageId, mode: info.mode });
}

export function inTurnReceiptsInSegment(l: Ledger, segmentId: SegmentId): InTurnMessageReceipt[] {
  return all(l, `SELECT m.id, m.created_at, e.payload_json FROM
    (SELECT id, client_id, created_at FROM inbox_messages WHERE segment_id=? ORDER BY rowid DESC LIMIT 100) m
    JOIN events e ON e.entity_id=m.id AND e.entity_type='message' AND e.kind='message.in_turn'
    WHERE ${needsModelReply}
      AND NOT EXISTS (SELECT 1 FROM runs r WHERE r.message_id=m.id AND r.state!='cancelled')
      AND NOT EXISTS (SELECT 1 FROM run_outputs o WHERE o.message_id=m.id)
    ORDER BY e.seq`, segmentId).map(row => ({ messageId: str<MessageId>(row, "id"),
    createdAt: num(row, "created_at"), ...decode<InTurnInfo>(row, "payload_json") }));
}

export function getMessageResult(l: Ledger, id: MessageId): MessageResult {
  message(l, id);
  const ack = find(l, supplementEvents + " AND e.entity_id=?", id);
  return {
    ...(ack ? { supplementReceipt: supplementReceipt(ack) } : {}),
    runs: all(l, "SELECT * FROM runs WHERE message_id=? ORDER BY attempt", id).map(runRow),
    outputs: all(l, "SELECT * FROM run_outputs WHERE message_id=? ORDER BY rowid", id).map(outputRow),
  };
}
