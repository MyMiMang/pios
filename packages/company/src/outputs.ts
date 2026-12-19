import type {
  ArtifactId, MessageId, MessageResult, MissionInput, ModelReceipt, RunId, RunOutput,
} from "../../contracts/src/index.ts";
import { currentRun } from "./access.ts";
import { all, change, decode, emit, find, input, json, now, num, optional, requireThat, str, type Ledger, type Row } from "./ledger.ts";
import { message, runRow } from "./records.ts";
import { completeMission } from "./reviews.ts";
import { finishRun, succeed } from "./runs.ts";
import { openMission } from "./tasks.ts";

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

export type Disposition = Readonly<
  | { type: "open"; project: MissionInput }
  | { type: "complete"; result: ArtifactId }
  | { type: "yield" }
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

/** Commit the user-visible response and the true domain transition together, never from a stale callback. */
export function settleModelRun(l: Ledger, runId: RunId, output: { text: string; receipt: ModelReceipt }, decision: Disposition) {
  const { run: r, task, root } = currentRun(l, runId);
  const messageId = r.target.kind === "chat" ? r.target.messageId : null;
  const receipt = checkedReceipt(output.receipt);
  input(typeof output.text === "string" && output.text.length <= 262144 && Number.isSafeInteger(receipt.calls) &&
    receipt.calls >= 1 && receipt.calls <= 32 && receipt.calls === receipt.observations.length);
  const { selected, sent, fast } = receipt.route;
  requireThat(selected.provider === r.modelSnapshot.provider && selected.model === r.modelSnapshot.model &&
    selected.thinking === r.modelSnapshot.thinking && selected.fast === r.modelSnapshot.fast &&
    fast.requested === selected.fast && sent.provider === selected.provider && (!fast.dispatched || fast.requested),
  "Mismatched runtime receipt");
  let missionId = r.missionId;
  switch (decision.type) {
    case "open":
      missionId = openMission(l, r.id, decision.project).id;
      break;
    case "complete":
      completeMission(l, r.id, decision.result);
      break;
    case "yield": {
      requireThat(root && (task?.depth === 1 || r.target.kind === "mission"), "Not a supervising attempt");
      const clause = task ? "parent_task_id=?" : "depth=1 AND mission_id=?";
      const escalated = find(l, `SELECT 1 FROM events WHERE mission_id=? AND entity_type='incident'
        AND kind='incident.escalated' AND json_extract(payload_json,'$.actorRunId')=?`, root.id, r.id);
      requireThat(escalated || find(l, "SELECT 1 FROM tasks WHERE " + clause + " AND state NOT IN ('review','passed','cancelled')",
        task?.id ?? root.id), "Cannot wait without work");
      // Do not hold a slot, a CLI process, or an account while children work.
      if (task) change(l, "UPDATE tasks SET state='queued' WHERE id=? AND rev=? AND state='running'", task.id, task.rev);
      succeed(l, r);
      emit(l, "run", runId, r.attempt, "run.delegated", "已交办，等下级回报", root.id);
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
  return { runId, messageId, missionId, ...output, createdAt: at };
}

export function outputRow(row: Row): RunOutput {
  return {
    runId: str(row, "run_id"), messageId: optional(row, "message_id"), missionId: optional(row, "mission_id"),
    text: str(row, "text"), receipt: checkedReceipt(decode(row, "receipt_json")), createdAt: num(row, "created_at"),
  };
}
export function getMessageResult(l: Ledger, id: MessageId): MessageResult {
  message(l, id);
  return {
    runs: all(l, "SELECT * FROM runs WHERE message_id=? ORDER BY attempt", id).map(runRow),
    outputs: all(l, "SELECT * FROM run_outputs WHERE message_id=? ORDER BY rowid", id).map(outputRow),
  };
}
