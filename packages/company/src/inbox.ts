import type { MessageInput, SegmentId } from "../../contracts/src/index.ts";
import { change, denyUnless, digest, emit, find, id, input, json, now, one, requireThat, type Ledger } from "./ledger.ts";
import { company, department, message, messageRow, mission, role } from "./records.ts";
import { key, list, shape, text } from "./validate.ts";

export function turnPage(l: Ledger) {
  const org = company(l);
  const next = id<"segment">();
  change(l, "UPDATE company SET segment_id=? WHERE segment_id=?", next, org.segmentId);
  emit(l, "company", org.id, org.orgRev, "segment.opened", "已翻篇", null, { segmentId: next });
  return next;
}

export function selectSegment(l: Ledger, segmentId: SegmentId) {
  const target = key(segmentId) as SegmentId;
  const org = company(l);
  if (org.segmentId === target) return target;
  change(l, "UPDATE company SET segment_id=? WHERE segment_id=?", target, org.segmentId);
  emit(l, "company", org.id, org.orgRev, "segment.selected", "已切换话题", null, { segmentId: target });
  return target;
}

export function hasSegment(l: Ledger, segmentId: SegmentId): boolean {
  const target = key(segmentId) as SegmentId;
  const org = company(l);
  if (org.segmentId === target) return true;
  return Boolean(find(l, "SELECT 1 FROM inbox_messages WHERE segment_id=? LIMIT 1", target));
}

export function hasRunningInSegment(l: Ledger, segmentId: SegmentId): boolean {
  const target = key(segmentId) as SegmentId;
  return Boolean(find(l, `SELECT 1 FROM runs r
    LEFT JOIN inbox_messages m ON m.id=r.message_id
    LEFT JOIN missions ms ON ms.id=r.mission_id
    LEFT JOIN inbox_messages mm ON mm.id=ms.source_message_id
    WHERE (m.segment_id=? OR mm.segment_id=?) AND r.state IN ('queued','running','waiting_approval','draining')
    LIMIT 1`, target, target));
}

export function submitMessage(l: Ledger, data: MessageInput) {
  return receive(l, data).message;
}

export function receive(l: Ledger, data: MessageInput, intent?: "revision") {
  shape(data, ["clientId", "content", "ephemeral", "replyToId", "targetMissionId", "targetRoleId", "segmentId",
    "expectedEpoch", "expectedProfileRev", "attachments", "importedFiles"]);
  const clientId = text(data.clientId, 160);
  const content = text(data.content, 200_000);
  input(data.ephemeral === undefined || typeof data.ephemeral === "boolean");
  const ephemeral = data.ephemeral ?? false;
  const attachments = list(data.attachments ?? []);
  for (const value of attachments) key(value);
  input(new Set(attachments).size === attachments.length);
  const refs = list(data.importedFiles === undefined ? [] : data.importedFiles, 0, 200).map(item => {
    shape(item, ["id", "name", "mediaType", "sizeBytes", "sha256"]);
    const { id, name, mediaType, sizeBytes, sha256 } = item;
    input(/^[a-f0-9]{32}$/.test(key(id)) && /^[a-f0-9]{64}$/.test(key(sha256)));
    input(Number.isSafeInteger(sizeBytes) && sizeBytes >= 0 && sizeBytes <= 4_194_304);
    return { id, name: text(name, 255), mediaType: text(mediaType, 160), sizeBytes, sha256 };
  });
  input(new Set(refs.map(ref => ref.id)).size === refs.length, "Duplicate import");
  if (data.replyToId !== undefined) key(data.replyToId);
  if (data.targetMissionId !== undefined) key(data.targetMissionId);
  if (data.targetRoleId !== undefined) key(data.targetRoleId);
  if (data.segmentId !== undefined) key(data.segmentId);
  if (data.expectedEpoch !== undefined) input(data.targetMissionId && Number.isSafeInteger(data.expectedEpoch));
  if (data.expectedProfileRev !== undefined) input(Number.isSafeInteger(data.expectedProfileRev));
  // Hash the requested values, not the current defaults. Retrying after a page/model switch is safe.
  const requestHash = digest(json([content, ephemeral, data.replyToId ?? null, data.targetMissionId ?? null,
    data.segmentId ?? null, data.expectedEpoch ?? null, data.expectedProfileRev ?? null, attachments,
    ...(intent ? [intent] : []), ...(refs.length ? [refs] : []),
    ...(data.targetRoleId !== undefined ? [data.targetRoleId] : [])]));
  const previous = find(l, "SELECT * FROM inbox_messages WHERE client_id=?", clientId);
  if (previous) {
    requireThat(previous.request_hash === requestHash, "Client id already used for another message");
    return { message: messageRow(previous), created: false };
  }
  const org = company(l);
  const executive = role(l, org.executiveRoleId);
  let speaker = executive;
  if (data.targetRoleId !== undefined) {
    const chosen = role(l, data.targetRoleId);
    denyUnless(chosen.companyId === org.id, "Role belongs to another company");
    requireThat(chosen.status === "active", "Target role is not active");
    if (chosen.departmentId !== null) {
      requireThat(department(l, chosen.departmentId).lifecycle === "active", "Target department is not active");
    }
    if (chosen.kind !== "executive") denyUnless(!data.targetMissionId, "Direct role chat cannot attach to a mission");
    speaker = chosen;
  }
  requireThat(data.segmentId === undefined || org.segmentId === data.segmentId, "Segment changed");
  requireThat(data.expectedProfileRev === undefined || data.expectedProfileRev === speaker.rev, "Executive changed");
  denyUnless(!ephemeral || (!data.replyToId && !data.targetMissionId), "Temporary turns are independent");
  if (data.replyToId) {
    const prior = message(l, data.replyToId);
    denyUnless(!prior.ephemeral && prior.segmentId === org.segmentId, "Invalid reply anchor");
    if (data.targetMissionId) {
      const from = prior.targetMissionId ?? find(l, "SELECT id FROM missions WHERE source_message_id=?", prior.id)?.id;
      denyUnless(!from || from === data.targetMissionId, "Reply and target refer to different projects");
    }
  }
  for (const artifact of attachments) one(l, "SELECT id FROM artifacts WHERE id=?", artifact);
  const target = data.targetMissionId ? mission(l, data.targetMissionId) : null;
  requireThat(!target || target.controlState === "active", "Project not accepting input");
  requireThat(data.expectedEpoch === undefined || target?.epoch === data.expectedEpoch, "Project has changed");
  const messageId = id<"message">();
  change(l, `INSERT INTO inbox_messages(id,client_id,request_hash,segment_id,ephemeral,reply_to_id,target_mission_id,target_epoch,
    executive_role_version_id,executive_model_snapshot_json,content,attachments_json,created_at,imported_files_json)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, messageId, clientId, requestHash, org.segmentId, Number(ephemeral),
  data.replyToId ?? null, target?.id ?? null, target?.epoch ?? null, speaker.profileHead, json(speaker.profile.modelRoute),
  content, json(attachments), now(l), json(refs));
  emit(l, "message", messageId, 1, "message.accepted", "已收件", target?.id ?? null, { segmentId: org.segmentId, ephemeral });
  return { message: message(l, messageId), created: true };
}
