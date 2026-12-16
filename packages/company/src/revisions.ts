import type { MessageId, RevisionRequest } from "../../contracts/src/index.ts";
import { exportArtifact } from "./artifacts.ts";
import { receive } from "./inbox.ts";
import { emit, find, one, requireThat, type Ledger } from "./ledger.ts";
import { artifactRow, message, mission, task } from "./records.ts";
import { queueRun } from "./runs.ts";
import { key, shape, text } from "./validate.ts";

/** A distinct, durable intent. A regular message with the same attachment is NOT a revision. */
export function requestRevision(l: Ledger, input: RevisionRequest) {
  shape(input, ["clientId", "id", "instruction"]);
  const original = artifactRow(one(l, "SELECT * FROM artifacts WHERE id=?", key(input.id)));
  const root = mission(l, original.missionId);
  requireThat(root.controlState === "completed" && root.resultArtifactId === original.id &&
    original.kind === "deliverable" && original.verificationLevel !== "unverified", "Not a final delivery");
  const receipt = receive(l, {
    clientId: input.clientId, content: text(input.instruction, 32_768), attachments: [original.id],
  }, "revision");
  if (!receipt.created) return { message: receipt.message, queued: null };
  exportArtifact(l, original.id); // integrity check is in the accepting transaction; failure rolls back the receipt
  const queued = queueRun(l, { kind: "chat", messageId: receipt.message.id });
  emit(l, "message", receipt.message.id, 1, "artifact.revision_requested", "已收下续改要求", root.id,
    { sourceId: original.id, version: original.version });
  return { message: receipt.message, queued };
}

export function revisionSource(l: Ledger, id: MessageId) {
  if (!find(l, "SELECT 1 FROM events WHERE entity_type='message' AND entity_id=? AND kind='artifact.revision_requested'", id))
    return null;
  const [source] = message(l, id).attachments;
  requireThat(source, "Original delivery is missing", "integrity_error");
  const original = artifactRow(one(l, "SELECT * FROM artifacts WHERE id=?", source));
  const root = mission(l, original.missionId);
  return { id: original.id, title: original.title, version: original.version, contentHash: original.contentHash,
    mediaType: original.mediaType, sizeBytes: original.sizeBytes, hardConstraints: root.hardConstraints,
    departmentId: original.taskId ? task(l, original.taskId).departmentId : null };
}
