import type { MissionId } from "../../contracts/src/index.ts";
import { brainEscalatePrefix, missionReceiptPrefix, receive, resolveOwnerSourceMessage } from "./inbox.ts";
import { all, emit, find, num, one, requireThat, str, type Ledger } from "./ledger.ts";
import { company, message, mission } from "./records.ts";
import { queueRun } from "./runs.ts";

type BundleStatus = "fresh" | "stale" | "missing" | "not_applicable";
type ReceiptInput = Readonly<{
  missionId: MissionId;
  content: string;
  pushedToOriginMain: boolean;
  bundleStatus: BundleStatus;
  missingCount: number;
  needsOwnerAction: boolean;
}>;

const markedCompletion = `e.kind='mission.completed' AND e.entity_type='mission' AND e.entity_id=e.mission_id
  AND json_extract(e.payload_json,'$.receiptPending')=1`;

export function missionCompletionReceiptContext(l: Ledger, missionId: MissionId) {
  const root = mission(l, missionId);
  const source = message(l, root.sourceMessageId);
  const row = find(l, `SELECT json_extract(e.payload_json,'$.by') AS path, o.text AS conclusion
    FROM events e LEFT JOIN run_outputs o ON o.run_id=json_extract(e.payload_json,'$.runId')
    WHERE e.mission_id=? AND e.entity_rev=? AND ${markedCompletion} ORDER BY e.seq DESC LIMIT 1`, missionId, root.rev);
  const opened = find(l, `SELECT created_at FROM events WHERE mission_id=? AND kind='mission.opened' ORDER BY seq LIMIT 1`, missionId);
  return {
    source, openedAt: opened ? num(opened, "created_at") : source.createdAt,
    completionPath: row ? row.path === "head" ? "head" as const : "executive" as const : null,
    conclusion: typeof row?.conclusion === "string" ? row.conclusion : "",
  };
}

export function acceptMissionCompletionReceipt(l: Ledger, input: ReceiptInput) {
  const root = mission(l, input.missionId);
  requireThat(root.controlState === "completed" && root.resultArtifactId !== null, "Project not completed");
  const source = message(l, root.sourceMessageId);
  if (source.ephemeral) return { skipped: "ephemeral" as const, message: null, queued: null, created: false as const };
  const clientId = missionReceiptPrefix + root.id;
  const existing = find(l, "SELECT id FROM inbox_messages WHERE client_id=?", clientId);
  if (existing) return { created: false as const, message: message(l, str(existing, "id")), queued: null };
  const { completionPath } = missionCompletionReceiptContext(l, root.id);
  requireThat(completionPath, "No pending project completion receipt");
  const ownerSource = resolveOwnerSourceMessage(l, source.id);
  const replyToSource = !ownerSource.ephemeral && ownerSource.segmentId === source.segmentId &&
    !ownerSource.clientId.startsWith(brainEscalatePrefix) && (ownerSource.chatLane ?? "front") === "front" &&
    str(one(l, "SELECT role_id FROM role_versions WHERE id=?", ownerSource.executiveRoleVersionId), "role_id") === company(l).executiveRoleId;
  const { message: receipt, created } = receive(l, {
    clientId, content: input.content, chatLane: "front", segmentId: source.segmentId,
    ...(replyToSource ? { replyToId: ownerSource.id } : {}),
  }, "mission_receipt");
  const { pushedToOriginMain, bundleStatus, missingCount, needsOwnerAction } = input;
  emit(l, "mission", root.id, root.rev, "mission.completion_receipt", "已发出结项回执", root.id, {
    messageId: receipt.id, resultArtifactId: root.resultArtifactId, completionPath,
    pushedToOriginMain, bundleStatus, missingCount, needsOwnerAction,
  });
  const queued = queueRun(l, { kind: "chat", messageId: receipt.id });
  return { created, message: receipt, queued };
}

export function pendingMissionCompletionReceipts(l: Ledger): MissionId[] {
  return all(l, `SELECT m.id FROM missions m JOIN inbox_messages source ON source.id=m.source_message_id
    WHERE m.control_state='completed' AND m.result_artifact_id IS NOT NULL AND source.ephemeral=0
      AND EXISTS (SELECT 1 FROM events e WHERE e.mission_id=m.id AND e.entity_rev=m.rev AND ${markedCompletion})
      AND NOT EXISTS (SELECT 1 FROM inbox_messages r WHERE r.client_id=? || m.id)
    ORDER BY m.rowid`, missionReceiptPrefix).map(row => str<MissionId>(row, "id"));
}
