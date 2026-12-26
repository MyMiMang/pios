import { PROACTIVE_ACK_PREFIX, PROACTIVE_REMINDER_PREFIX, type DepartmentId, type MessageId, type MissionId,
  type ProactiveCreateInput, type ProactiveDecision, type ProactiveDeliveryView, type ProactiveEventKind,
  type ProactiveItemView, type ProactiveListFilter, type ProactivePolicyPatch, type ProactivePolicyView,
  type ProactiveRescheduleInput, type ProactiveStatus, type ProactiveTriggerSpec, type RoutineSchedule, type SegmentId,
} from "../../contracts/src/index.ts";
import { hasSegment, receive } from "./inbox.ts";
import { all, change, decode, execute, find, id, input, json, now, num, one, optional, requireThat, str, type Ledger, type Row } from "./ledger.ts";
import { cancelQueuedChatRun } from "./runs.ts";
import { company, department, message, mission } from "./records.ts";
import { key, shape, text } from "./validate.ts";

export const PROACTIVE_CLAIM_MS = 5 * 60_000;
const active = "status IN ('pending','snoozed')";
const claimable = `${active} AND (claim_until IS NULL OR claim_until<=?) AND (cooldown_until IS NULL OR cooldown_until<=?)`;
const events: readonly ProactiveEventKind[] = ["mission.completed", "task.failed", "mission.stalled"];
const statuses: readonly ProactiveStatus[] = ["pending", "fired", "snoozed", "silenced", "cancelled"];
const minMs = 60_000;

function integer(value: unknown, min: number, max: number, detail = "请输入有效数字") {
  input(typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max, detail);
  return value;
}
const instant = (value: unknown) => integer(value, 0, 8.64e15, "提醒时间无效");
const nullableNum = (r: Row, name: string) => r[name] === null ? null : num(r, name);
const optionalKey = (value: unknown) => value == null ? null : key(value);
const reasonText = (value: unknown) => text(value, 1024).trim();

function item(r: Row): ProactiveItemView {
  return { id: str(r, "id"), companyId: str(r, "company_id"), title: str(r, "title"), body: str(r, "body"),
    trigger: decode(r, "trigger_spec_json"), status: str(r, "status"), segmentId: str(r, "segment_id"),
    sourceMessageId: optional(r, "source_message_id"), nextFireAt: nullableNum(r, "next_fire_at"), firedAt: nullableNum(r, "fired_at"),
    attemptCount: num(r, "attempt_count"), cooldownUntil: nullableNum(r, "cooldown_until"), lastDecision: optional(r, "last_decision"),
    claimUntil: nullableNum(r, "claim_until"), lastDecisionReason: optional(r, "last_decision_reason"), deliveredMessageId: optional(r, "delivered_message_id"),
    dedupeKey: optional(r, "dedupe_key"), notifyChannelId: optional(r, "notify_channel_id"), rev: num(r, "rev"),
    createdAt: num(r, "created_at"), updatedAt: num(r, "updated_at") };
}

function schedule(spec: RoutineSchedule): RoutineSchedule {
  input(spec && typeof spec === "object", "请选择有效的重复时间");
  if (spec.kind === "interval") {
    shape(spec, ["kind", "everyMinutes"]);
    return { kind: spec.kind, everyMinutes: integer(spec.everyMinutes, 5, 10_080) };
  }
  input(spec.kind === "daily" || spec.kind === "weekly", "请选择按天或按周重复");
  shape(spec, spec.kind === "daily" ? ["kind", "hour", "minute"] : ["kind", "weekday", "hour", "minute"]);
  const clock = { hour: integer(spec.hour, 0, 23), minute: integer(spec.minute, 0, 59) };
  return spec.kind === "daily" ? { kind: "daily", ...clock } : { kind: "weekly", weekday: integer(spec.weekday, 0, 6), ...clock };
}

export function nextProactiveOccurrence(spec: RoutineSchedule, afterMs: number): number {
  if (spec.kind === "interval") return instant(afterMs + spec.everyMinutes * minMs);
  const date = new Date(afterMs);
  const step = spec.kind === "daily" ? 1 : 7;
  const skip = spec.kind === "daily" ? 0 : (spec.weekday - date.getDay() + 7) % 7;
  const occurrence = (days: number) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + days,
    spec.hour, spec.minute, 0, 0).getTime();
  const at = occurrence(skip);
  return instant(at > afterMs ? at : occurrence(skip + step));
}

function trigger(l: Ledger, spec: ProactiveTriggerSpec): ProactiveTriggerSpec {
  input(spec && typeof spec === "object", "请说清楚什么时候提醒");
  switch (spec.kind) {
    case "once":
      shape(spec, ["kind", "fireAt"]);
      return { kind: "once", fireAt: instant(spec.fireAt) };
    case "recurring":
      shape(spec, ["kind", "schedule"]);
      return { kind: "recurring", schedule: schedule(spec.schedule) };
    case "event": {
      shape(spec, ["kind", "eventKind", "missionId", "departmentId"]);
      input(events.includes(spec.eventKind), "不支持这种提醒条件");
      const missionId = spec.missionId == null ? null : mission(l, spec.missionId).id;
      const departmentId = spec.departmentId == null ? null : department(l, spec.departmentId).id;
      return { kind: "event", eventKind: spec.eventKind, missionId, departmentId };
    }
    case "condition":
      shape(spec, ["kind", "conditionKind", "missionId", "idleMinutes"]);
      input(spec.conditionKind === "mission_idle", "不支持这种提醒条件");
      return { kind: "condition", conditionKind: "mission_idle", missionId: spec.missionId == null ? null : mission(l, spec.missionId).id,
        idleMinutes: integer(spec.idleMinutes, 1, 525_600) };
    default: input(false, "不支持这种提醒时间");
  }
}

type ResolvedCreate = ProactiveCreateInput & { trigger: ProactiveTriggerSpec };
type ResolvedReschedule = ProactiveRescheduleInput & { fireAt: number };

export function createProactiveItem(l: Ledger, data: ResolvedCreate): ProactiveItemView {
  shape(data, ["title", "body", "trigger", "segmentId", "sourceMessageId", "dedupeKey", "notifyChannelId"]);
  const org = company(l);
  const title = text(data.title, 256).trim(), body = text(data.body).trim();
  const src = data.sourceMessageId == null ? null : message(l, data.sourceMessageId);
  const segment = data.segmentId ?? src?.segmentId ?? org.segmentId;
  const dedupe = optionalKey(data.dedupeKey), channel = optionalKey(data.notifyChannelId);
  const spec = trigger(l, data.trigger);
  requireThat(hasSegment(l, segment) && (!src || (!src.ephemeral && src.segmentId === segment)), "找不到提醒所属的原话题");
  // Source replays stay idempotent after completion; an explicit dedupe key distinguishes several reminders from one turn.
  const prior = (src && find(l, `SELECT * FROM proactive_items WHERE company_id=? AND source_message_id=?
    AND dedupe_key IS ? ORDER BY rowid LIMIT 1`, org.id, src.id, dedupe)) ||
    (dedupe && find(l, `SELECT * FROM proactive_items WHERE company_id=? AND dedupe_key=? AND ${active}`, org.id, dedupe));
  if (prior) return item(prior);
  const at = now(l), itemId = id<"proactive">();
  const next = spec.kind === "once" ? spec.fireAt : spec.kind === "recurring" ? nextProactiveOccurrence(spec.schedule, at) : null;
  change(l, `INSERT INTO proactive_items(id,company_id,title,body,trigger_kind,trigger_spec_json,status,segment_id,source_message_id,
    next_fire_at,dedupe_key,notify_channel_id,created_at,updated_at) VALUES(?,?,?,?,?,?,'pending',?,?,?,?,?,?,?)`,
  itemId, org.id, title, body, spec.kind, json(spec), segment, src?.id ?? null, next, dedupe, channel, at, at);
  return getProactiveItem(l, itemId);
}

function itemRecord(l: Ledger, itemId: string) {
  return one(l, "SELECT * FROM proactive_items WHERE company_id=? AND id=?", company(l).id, key(itemId));
}
export function getProactiveItem(l: Ledger, itemId: string): ProactiveItemView {
  return item(itemRecord(l, itemId));
}
export function listProactiveItems(l: Ledger, filter: ProactiveListFilter = {}): readonly ProactiveItemView[] {
  shape(filter, ["status", "includeFinished"]);
  input(filter.status === undefined || statuses.includes(filter.status), "无法按这个状态筛选");
  input(filter.includeFinished === undefined || typeof filter.includeFinished === "boolean", "筛选选项无效");
  return all(l, `SELECT * FROM proactive_items WHERE company_id=? AND
    ${filter.status !== undefined ? "status=?" : filter.includeFinished ? "1" : active}
    ORDER BY next_fire_at IS NULL,next_fire_at,rowid`, company(l).id, ...(filter.status === undefined ? [] : [filter.status])).map(item);
}
export function listDueProactiveItems(l: Ledger, nowMs: number): readonly ProactiveItemView[] {
  const at = instant(nowMs);
  return all(l, `SELECT * FROM proactive_items WHERE company_id=? AND ${claimable} AND next_fire_at<=?
    ORDER BY next_fire_at,rowid`, company(l).id, at, at, at).map(item);
}

type EventScope = Readonly<{ missionId?: MissionId | null; departmentId?: DepartmentId | null }>;
export function listMatchingEventProactiveItems(l: Ledger, eventKind: ProactiveEventKind, filter: EventScope = {}): readonly ProactiveItemView[] {
  input(events.includes(eventKind), "不支持这种提醒条件");
  shape(filter, ["missionId", "departmentId"]);
  const at = now(l);
  return all(l, `SELECT * FROM proactive_items WHERE company_id=? AND trigger_kind='event' AND ${claimable} AND next_fire_at IS NULL
    AND json_extract(trigger_spec_json,'$.eventKind')=?
    AND (json_extract(trigger_spec_json,'$.missionId') IS NULL OR json_extract(trigger_spec_json,'$.missionId')=?)
    AND (json_extract(trigger_spec_json,'$.departmentId') IS NULL OR json_extract(trigger_spec_json,'$.departmentId')=?)
    ORDER BY rowid`, company(l).id, at, at, eventKind, optionalKey(filter.missionId), optionalKey(filter.departmentId)).map(item);
}
export function listActiveConditionProactiveItems(l: Ledger): readonly ProactiveItemView[] {
  const at = now(l);
  return all(l, `SELECT * FROM proactive_items WHERE company_id=? AND trigger_kind='condition' AND ${claimable}
    AND next_fire_at IS NULL ORDER BY rowid`, company(l).id, at, at).map(item);
}

/** A durable lease blocks concurrent callers without losing an interrupted attempt. Event callers must supply a matched event. */
export function claimProactiveItem(l: Ledger, itemId: string, expectedRev: number, nowMs: number): ProactiveItemView | null {
  const at = instant(nowMs);
  const claimed = execute(l, `UPDATE proactive_items SET claim_until=?,next_fire_at=COALESCE(next_fire_at,?),attempt_count=attempt_count+1,rev=rev+1,updated_at=?
    WHERE company_id=? AND id=? AND rev=? AND ${claimable}
      AND (next_fire_at<=? OR (next_fire_at IS NULL AND trigger_kind IN ('event','condition')))`,
  instant(at + PROACTIVE_CLAIM_MS), at, at, company(l).id, key(itemId), integer(expectedRev, 1, Number.MAX_SAFE_INTEGER), at, at, at);
  return claimed === 1 ? getProactiveItem(l, itemId) : null;
}

type ProactiveMessage = Readonly<{
  clientId: string; segmentId: SegmentId; content: string; intent: "proactive_reminder" | "proactive_ack"; replyToId?: MessageId;
}>;
export function deliverProactiveMessage(l: Ledger, data: ProactiveMessage) {
  shape(data, ["clientId", "segmentId", "content", "intent", "replyToId"]);
  input(data.intent === "proactive_reminder" || data.intent === "proactive_ack", "不是有效的提醒消息");
  if (data.intent === "proactive_ack")
    input(data.replyToId && data.clientId === PROACTIVE_ACK_PREFIX + data.replyToId, "确认消息需要关联原话");
  const prefix = data.intent === "proactive_ack" ? PROACTIVE_ACK_PREFIX : PROACTIVE_REMINDER_PREFIX;
  input(typeof data.clientId === "string" && data.clientId.startsWith(prefix), "不是有效的提醒消息");
  const prior = find(l, "SELECT id FROM inbox_messages WHERE client_id=?", data.clientId);
  if (prior) {
    const existing = message(l, str<MessageId>(prior, "id"));
    requireThat(existing.segmentId === data.segmentId && existing.replyToId === (data.replyToId ?? null), "提醒消息已经关联另一段对话");
    return existing;
  }
  const { intent, ...payload } = data;
  const accepted = receive(l, { ...payload, chatLane: "front" }, intent);
  if (data.intent === "proactive_ack" && accepted.created) {
    const queued = find(l, "SELECT id FROM runs WHERE message_id=? AND state='queued'", data.replyToId ?? null);
    if (queued) cancelQueuedChatRun(l, str(queued, "id"), "已直接确认提醒，不再另行回复");
  }
  return accepted.message;
}

function audit(l: Ledger, target: ProactiveItemView, action: ProactiveDecision, reason: string, at: number, messageId: MessageId | null) {
  change(l, "INSERT INTO proactive_deliveries VALUES(?,?,?,?,?,?,?)",
    id(), target.companyId, target.id, action, reason, messageId, at);
}

type SettleBase = Readonly<{ id: string; expectedRev: number; reason: string; nowMs?: number }>;
type Speak = SettleBase & Readonly<{ content: string; merged?: readonly SettleBase[] }>;
type Postpone = SettleBase & Readonly<{ fireAt: number }>;

function settle(l: Ledger, request: SettleBase, action: ProactiveDecision, content?: string, nextAt?: number): ProactiveItemView {
  const target = getProactiveItem(l, request.id), at = instant(request.nowMs ?? now(l));
  const lease = target.claimUntil;
  requireThat(target.rev === request.expectedRev && lease !== null && at < lease &&
    (target.status === "pending" || target.status === "snoozed"), "提醒已改动或本次处理已过期，请刷新后再试");
  const reason = reasonText(request.reason);
  let next: number | null = null;
  let status: ProactiveStatus = action === "speak" ? "fired" : "silenced";
  if (nextAt !== undefined) {
    next = instant(nextAt);
    input(next > at, "请把提醒改到之后的时间");
    status = "snoozed";
  } else if (target.trigger.kind === "recurring") {
    next = nextProactiveOccurrence(target.trigger.schedule, at);
    status = "pending";
  }
  const delivered = action === "speak" ? deliverProactiveMessage(l, {
    clientId: `${PROACTIVE_REMINDER_PREFIX}${target.id}-${target.attemptCount}`, segmentId: target.segmentId,
    intent: "proactive_reminder", content: text(content),
  }).id : null;
  const cooldown = action === "speak" || action === "merged"
    ? instant(at + getProactivePolicy(l).cooldownMinutes * minMs) : target.cooldownUntil;
  change(l, `UPDATE proactive_items SET status=?,next_fire_at=?,fired_at=?,last_decision=?,last_decision_reason=?,
    delivered_message_id=?,cooldown_until=?,claim_until=NULL,rev=rev+1,updated_at=? WHERE id=? AND rev=?`,
  status, next, action === "speak" ? at : target.firedAt, action, reason, delivered ?? target.deliveredMessageId, cooldown, at, target.id, target.rev);
  audit(l, target, action, reason, at, delivered);
  return getProactiveItem(l, target.id);
}
export function settleProactiveSpeak(l: Ledger, request: Speak) {
  // A crash must not leave a sibling pending after it has already appeared in a combined message.
  const nowMs = request.nowMs ?? now(l);
  const target = settle(l, { ...request, nowMs }, "speak", request.content);
  for (const sibling of request.merged ?? []) {
    const row = getProactiveItem(l, sibling.id);
    requireThat(row.segmentId === target.segmentId && row.notifyChannelId === target.notifyChannelId,
      "只能合并同一话题和通知渠道的提醒");
    settleProactiveMerged(l, { ...sibling, nowMs });
  }
  return target;
}
export const settleProactiveSilent = (l: Ledger, request: SettleBase) => settle(l, request, "silent");
export const settleProactiveReschedule = (l: Ledger, request: Postpone) => settle(l, request, "reschedule", undefined, instant(request.fireAt));
export const settleProactiveDeferred = (l: Ledger, request: Postpone) => settle(l, request, "deferred", undefined, instant(request.fireAt));
export const settleProactiveMerged = (l: Ledger, request: SettleBase) => settle(l, request, "merged");

function editable(l: Ledger, itemId: string, expectedRev?: number) {
  const target = getProactiveItem(l, itemId);
  requireThat(expectedRev === undefined || target.rev === expectedRev, "提醒已经改动，请刷新后再试");
  return target;
}
export function rescheduleProactiveItem(l: Ledger, request: ResolvedReschedule): ProactiveItemView {
  shape(request, ["id", "expectedRev", "fireAt", "reason"]);
  const at = now(l), next = instant(request.fireAt), target = editable(l, request.id, request.expectedRev);
  input(next > at, "请把提醒改到之后的时间");
  requireThat(target.status === "pending" || target.status === "snoozed", "这条提醒已经结束，不能再改期");
  const spec = target.trigger.kind === "once" ? { kind: "once", fireAt: next } : target.trigger;
  const reason = reasonText(request.reason ?? "按你的要求改期");
  change(l, `UPDATE proactive_items SET status='snoozed',trigger_spec_json=?,next_fire_at=?,claim_until=NULL,cooldown_until=NULL,
    last_decision='reschedule',last_decision_reason=?,rev=rev+1,updated_at=? WHERE id=? AND rev=?`,
  json(spec), next, reason, at, target.id, target.rev);
  audit(l, target, "reschedule", reason, at, null);
  return getProactiveItem(l, target.id);
}
export function cancelProactiveItem(l: Ledger, itemId: string, expectedRev?: number, reason?: string): ProactiveItemView {
  const target = editable(l, itemId, expectedRev);
  if (target.status === "cancelled") return target;
  requireThat(target.status === "pending" || target.status === "snoozed", "这条提醒已经结束，不用取消");
  change(l, `UPDATE proactive_items SET status='cancelled',next_fire_at=NULL,claim_until=NULL,cooldown_until=NULL,
    last_decision_reason=?,rev=rev+1,updated_at=? WHERE id=? AND rev=?`, reasonText(reason ?? "按你的要求取消"), now(l), target.id, target.rev);
  return getProactiveItem(l, target.id);
}

export function getProactivePolicy(l: Ledger): ProactivePolicyView {
  const r = one(l, "SELECT * FROM proactive_policy WHERE singleton=1");
  return { quietHoursEnabled: num(r, "quiet_hours_enabled") === 1, quietStartMinute: num(r, "quiet_start_minute"),
    quietEndMinute: num(r, "quiet_end_minute"), maxPerHour: num(r, "max_per_hour"), maxPerDay: num(r, "max_per_day"),
    cooldownMinutes: num(r, "cooldown_minutes"), rev: num(r, "rev"), updatedAt: num(r, "updated_at") };
}
export function setProactivePolicy(l: Ledger, expectedRev: number, patch: ProactivePolicyPatch): ProactivePolicyView {
  shape(patch, ["quietHoursEnabled", "quietStartMinute", "quietEndMinute", "maxPerHour", "maxPerDay", "cooldownMinutes"]);
  const current = getProactivePolicy(l);
  requireThat(current.rev === expectedRev, "提醒设置已经改动，请刷新后再试");
  const p = { ...current, ...patch };
  input(typeof p.quietHoursEnabled === "boolean", "请打开或关闭免打扰");
  change(l, `UPDATE proactive_policy SET quiet_hours_enabled=?,quiet_start_minute=?,quiet_end_minute=?,max_per_hour=?,
    max_per_day=?,cooldown_minutes=?,rev=rev+1,updated_at=? WHERE singleton=1 AND rev=?`, Number(p.quietHoursEnabled),
  integer(p.quietStartMinute, 0, 1439), integer(p.quietEndMinute, 0, 1439), integer(p.maxPerHour, 1, 50),
  integer(p.maxPerDay, 1, 200), integer(p.cooldownMinutes, 1, 1440), now(l), current.rev);
  return getProactivePolicy(l);
}
export function countProactiveSpeaksSince(l: Ledger, sinceMs: number): number {
  return num(one(l, `SELECT COUNT(*) AS n FROM proactive_deliveries WHERE company_id=? AND action='speak' AND created_at>=?`,
    company(l).id, instant(sinceMs)), "n");
}
export function listProactiveDeliveries(l: Ledger, filter: Readonly<{ itemId?: string; limit?: number }> = {}): readonly ProactiveDeliveryView[] {
  shape(filter, ["itemId", "limit"]);
  return all(l, `SELECT * FROM proactive_deliveries WHERE company_id=? ${filter.itemId === undefined ? "" : "AND item_id=?"}
    ORDER BY created_at DESC,rowid DESC LIMIT ?`, company(l).id, ...(filter.itemId === undefined ? [] : [key(filter.itemId)]),
  integer(filter.limit ?? 50, 1, 500)).map(r => ({ id: str(r, "id"), companyId: str(r, "company_id"), itemId: str(r, "item_id"),
    action: str(r, "action"), reason: str(r, "reason"), messageId: optional(r, "message_id"), createdAt: num(r, "created_at") }));
}

export function listIdleActiveMissions(l: Ledger, nowMs: number, idleMinutes: number, missionId?: MissionId) {
  const cutoff = instant(nowMs) - integer(idleMinutes, 1, 525_600) * minMs;
  return all(l, `WITH active_missions AS (
    SELECT m.id,m.title,m.rev,m.epoch,MAX(src.created_at, COALESCE((SELECT MAX(e.created_at) FROM events e WHERE e.mission_id=m.id
      AND e.kind NOT IN ('mission.ghost_wakeup','mission.head_takeover','mission.brain_escalation','incident.updated','incident.escalated')),0),
      COALESCE((SELECT MAX(h.last_heartbeat_at) FROM run_heartbeats h WHERE h.mission_id=m.id),0)) AS last_activity_at
    FROM missions m JOIN inbox_messages src ON src.id=m.source_message_id WHERE m.company_id=? AND m.control_state='active'
    ${missionId === undefined ? "" : "AND m.id=?"})
    SELECT * FROM active_missions WHERE last_activity_at<=? ORDER BY last_activity_at,id`,
  company(l).id, ...(missionId === undefined ? [] : [key(missionId)]), cutoff).map(r => ({ id: str<MissionId>(r, "id"),
    title: str(r, "title"), rev: num(r, "rev"), epoch: num(r, "epoch"), lastActivityAt: num(r, "last_activity_at") }));
}
