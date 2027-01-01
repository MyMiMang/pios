import { chatRoutes } from "./chat-routes.ts";
import { ATTACHMENT_MAX_COUNT, ATTACHMENT_MAX_FILE_BYTES, PROACTIVE_ACK_PREFIX, PROACTIVE_REMINDER_PREFIX, type InboxMessage, type MessageId, type MessageInput, type SegmentId } from "../../contracts/src/index.ts";
import { change, denyUnless, digest, emit, find, id, input, json, now, one, requireThat, str, type Ledger } from "./ledger.ts";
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

export const missionReceiptPrefix = "mission-receipt-";
export const brainEscalatePrefix = "brain-escalate-";
const brainSupplementPrefix = "brain-supplement-";
const receiptUuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** Walk trusted internal escalation/supplement reply chains back to the verbatim owner source message. */
export function resolveOwnerSourceMessage(l: Ledger, messageId: MessageId): InboxMessage {
  let current = message(l, messageId);
  const seen = new Set<string>([current.id]);
  while (current.chatLane === "brain" && current.replyToId &&
    (current.clientId.startsWith(brainEscalatePrefix) || current.clientId.startsWith(brainSupplementPrefix)) &&
    !seen.has(current.replyToId)) {
    seen.add(current.replyToId);
    const parent = message(l, current.replyToId);
    current = parent;
    if ((parent.chatLane ?? "front") === "front") break;
  }
  return current;
}

// Keep restart and pending-chat scans aligned with the deterministic reply path (alias: m).
export const needsModelReply = `m.client_id NOT LIKE '${PROACTIVE_REMINDER_PREFIX}%'
  AND m.client_id NOT LIKE '${PROACTIVE_ACK_PREFIX}%'
  AND NOT EXISTS (SELECT 1 FROM inbox_messages a WHERE a.client_id='${PROACTIVE_ACK_PREFIX}' || m.id)
  AND NOT EXISTS (SELECT 1 FROM inbox_messages a WHERE a.client_id='brain-escalate-auto-' || m.id)`;

export const voiceClientPrefix = "voice-mode:";
export const isVoiceClient = (id: string) => id.toLowerCase().startsWith(voiceClientPrefix);

export function receive(l: Ledger, data: MessageInput, intent?: "revision" | "async_followup" | "brain_escalation" | "brain_supplement" | "mission_receipt" | "run_control" | "proactive_reminder" | "proactive_ack" | "voice_mode" | Readonly<{ standing: unknown }>) {
  shape(data, ["clientId", "content", "ephemeral", "replyToId", "targetMissionId", "targetRoleId", "segmentId",
    "expectedEpoch", "expectedProfileRev", "chatLane", "attachments", "importedFiles"]);
  const clientId = text(data.clientId, 160);
  const auto = intent === "brain_escalation" && clientId.startsWith("brain-escalate-auto-");
  const content = text(data.content, auto ? 216_384 : 200_000);
  denyUnless(isVoiceClient(clientId) === (intent === "voice_mode"), "这个对话编号仅供内部语音操控使用");
  if (intent === "voice_mode") input(clientId.startsWith(voiceClientPrefix) &&
    receiptUuid.test(clientId.slice(voiceClientPrefix.length)) && data.segmentId === company(l).segmentId &&
    data.chatLane === "front" && !data.ephemeral && !data.targetRoleId && !data.targetMissionId &&
    !data.replyToId && !data.attachments?.length && !data.importedFiles?.length);
  const runControl = intent === "run_control";
  if (runControl) input(data.segmentId && hasSegment(l, data.segmentId) &&
    !/^(async-followup-|brain-supplement-|brain-escalate-|standing-route-)/.test(clientId), "Invalid run-control message");
  const receipt = intent === "mission_receipt";
  const escalation = intent === "brain_escalation";
  const proactive = intent === "proactive_reminder" || intent === "proactive_ack";
  const reserved = /^(?:proactive-reminder-|proactive-ack-)/i.test(clientId);
  denyUnless(proactive || !reserved, "这个对话编号仅供内部使用");
  const internal = receipt || escalation || intent === "async_followup" || intent === "brain_supplement" || proactive;
  if (proactive) {
    const prefix = intent === "proactive_ack" ? PROACTIVE_ACK_PREFIX : PROACTIVE_REMINDER_PREFIX;
    // A reminder can be created from settings before the topic has its first message.
    const segmentExists = data.segmentId && (hasSegment(l, data.segmentId) ||
      find(l, "SELECT 1 FROM proactive_items WHERE company_id=? AND segment_id=? LIMIT 1", company(l).id, data.segmentId));
    input(clientId.startsWith(prefix) && clientId.length > prefix.length && segmentExists &&
      data.chatLane === "front" && !data.ephemeral && !data.targetRoleId && !data.targetMissionId, "只能在原话题发送提醒");
  } else if (receipt) {
    input(clientId.startsWith(missionReceiptPrefix) && receiptUuid.test(clientId.slice(missionReceiptPrefix.length)) &&
      data.segmentId && hasSegment(l, data.segmentId) && data.chatLane === "front" && !data.ephemeral && !data.targetRoleId && !data.targetMissionId);
  } else if (escalation) {
    input(data.segmentId && hasSegment(l, data.segmentId) && clientId.startsWith(brainEscalatePrefix) &&
      (auto ? clientId === `brain-escalate-auto-${data.replyToId}` : /^[0-9a-f-]{36}$/.test(clientId.slice(brainEscalatePrefix.length))) &&
      data.chatLane === "brain" &&
      !data.ephemeral && !data.targetRoleId && !data.targetMissionId && Boolean(data.replyToId));
  } else if (internal) {
    const [prefix, lane] = intent === "brain_supplement" ? [brainSupplementPrefix, "brain"] : ["async-followup-", "front"];
    input(data.segmentId && hasSegment(l, data.segmentId) && clientId.startsWith(prefix) &&
      /^[0-9a-f-]{36}$/.test(clientId.slice(prefix.length)) && data.chatLane === lane && !data.ephemeral && !data.targetRoleId && !data.targetMissionId);
  } else input(!clientId.startsWith(missionReceiptPrefix) && !/^(async-followup-|brain-supplement-|brain-escalate-)/.test(clientId), "Reserved background message id");
  input(data.ephemeral === undefined || typeof data.ephemeral === "boolean");
  const ephemeral = data.ephemeral ?? false;
  const attachments = list(data.attachments ?? []);
  for (const value of attachments) key(value);
  input(new Set(attachments).size === attachments.length);
  const refs = list(data.importedFiles === undefined ? [] : data.importedFiles, 0, ATTACHMENT_MAX_COUNT).map(item => {
    shape(item, ["id", "name", "mediaType", "sizeBytes", "sha256"]);
    const { id, name, mediaType, sizeBytes, sha256 } = item;
    input(/^[a-f0-9]{32}$/.test(key(id)) && /^[a-f0-9]{64}$/.test(key(sha256)));
    input(Number.isSafeInteger(sizeBytes) && sizeBytes >= 0 && sizeBytes <= ATTACHMENT_MAX_FILE_BYTES);
    return { id, name: text(name, 255), mediaType: text(mediaType, 160), sizeBytes, sha256 };
  });
  input(new Set(refs.map(ref => ref.id)).size === refs.length, "Duplicate import");
  input(data.chatLane === undefined || ((data.chatLane === "front" || data.chatLane === "brain") && data.targetRoleId === undefined));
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
    ...(data.targetRoleId !== undefined ? [data.targetRoleId] : []), ...(data.chatLane ? [data.chatLane] : [])]));
  const previous = find(l, "SELECT * FROM inbox_messages WHERE client_id=?", clientId);
  if (previous) {
    requireThat(previous.request_hash === requestHash, "Client id already used for another message");
    return { message: message(l, messageRow(previous).id), created: false };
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
  // Trusted internal messages stay in the captured segment without switching the UI.
  const segment = internal || runControl ? data.segmentId! : org.segmentId;
  requireThat(data.segmentId === undefined || segment === data.segmentId, "Segment changed");
  requireThat(data.expectedProfileRev === undefined || data.expectedProfileRev === speaker.rev, "Executive changed");
  denyUnless(!ephemeral || (!data.replyToId && !data.targetMissionId), "Temporary turns are independent");
  if (data.replyToId) {
    const prior = message(l, data.replyToId);
    denyUnless(!prior.ephemeral && prior.segmentId === segment, "Invalid reply anchor");
    const sameRole = role(l, speaker.id).id ===
      str(one(l, "SELECT role_id FROM role_versions WHERE id=?", prior.executiveRoleVersionId), "role_id");
    if (escalation) {
      denyUnless((prior.chatLane ?? "front") === "front" && sameRole, "Wrong reply target");
    } else if (data.chatLane || prior.chatLane || speaker.kind !== "executive")
      denyUnless((data.chatLane ?? "front") === (prior.chatLane ?? "front") && sameRole, "Wrong reply target");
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
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, messageId, clientId, requestHash, segment, Number(ephemeral),
  data.replyToId ?? null, target?.id ?? null, target?.epoch ?? null, speaker.profileHead, json(!target && speaker.kind === "executive" && intent !== "revision"
    ? chatRoutes(l).effective[data.chatLane ?? "front"] : speaker.profile.modelRoute),
  content, json(attachments), now(l), json(refs));
  if (data.chatLane) change(l, "INSERT INTO chat_lanes VALUES(?,?)", messageId, data.chatLane);
  emit(l, "message", messageId, 1, "message.accepted", "已收件", target?.id ?? null, { segmentId: segment, ephemeral });
  return { message: message(l, messageId), created: true };
}
