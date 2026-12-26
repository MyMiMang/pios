import { createHash } from "node:crypto";
import { CompanyError } from "../../packages/company/src/index.ts";
import type { BusinessCommand, DepartmentId, InboxMessage, MissionId, IpcResult, ProactiveCommand, ProactivePolicyPatch,
  ProactiveStatus, ProactiveTriggerSpec } from "../../packages/contracts/src/index.ts";
import type { Obj, ToolDefinition } from "../../packages/runtime/src/index.ts";
import { redactTraceText } from "./tool-trace.ts";

const fields = {
  list: "status includeFinished", create: "title body whenText trigger notifyChannelId", reschedule: "id expectedRev fireAt whenText",
  cancel: "id expectedRev", policy_get: "", policy_set: "expectedRev patch", deliveries: "id limit",
} as const;
const labels = { list: "查看提醒", create: "创建提醒", reschedule: "改期提醒", cancel: "取消提醒",
  policy_get: "查看免打扰设置", policy_set: "修改提醒设置", deliveries: "查看提醒记录" };
const statuses: readonly ProactiveStatus[] = ["pending", "snoozed", "fired", "silenced", "cancelled"];
const s = { type: "string" }, i = { type: "integer" }, b = { type: "boolean" };
const enumText = (options: readonly string[]) => ({ type: "string", enum: options });
const object = (properties: Obj, required: string[] = []) => ({ type: "object", additionalProperties: false, properties, required });

export const REMINDER_MANAGE_DEFINITION: ToolDefinition = {
  name: "pi.reminder.manage",
  description: "管理提醒和免打扰，不写入长期记忆。list 查看；create 新建（中文 whenText 或 trigger）；reschedule 改期、cancel 取消（序号或描述先查 list）；policy_get、policy_set 查看/调整免打扰和频率；deliveries 查看发送、跳过和顺延记录。不主动加外部通知渠道。",
  inputSchema: object({ action: enumText(Object.keys(fields)), status: enumText(statuses), includeFinished: b, id: s, expectedRev: i,
    title: s, body: s, whenText: s, fireAt: i, notifyChannelId: s, limit: i,
    trigger: object({ kind: enumText(["once", "recurring", "event", "condition"]), fireAt: i, missionId: s, departmentId: s,
      schedule: object({ kind: enumText(["interval", "daily", "weekly"]), everyMinutes: i, hour: i, minute: i, weekday: i }, ["kind"]),
      eventKind: enumText(["mission.completed", "task.failed", "mission.stalled"]), conditionKind: enumText(["mission_idle"]), idleMinutes: i }, ["kind"]),
    patch: object({ quietHoursEnabled: b, quietStartMinute: i, quietEndMinute: i, maxPerHour: i, maxPerDay: i, cooldownMinutes: i }),
  }, ["action"]),
};

function invalid(): never { throw new CompanyError("bad_request", "提醒资料不完整或时间不清楚，请核对后再试"); }
function text(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) invalid();
  return value.trim();
}
function number(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) invalid();
  return value;
}
function flag(value: unknown): boolean {
  if (typeof value !== "boolean") invalid();
  return value;
}
function shape(value: unknown, allowed: string): Obj {
  if (!value || typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype ||
      Object.keys(value).some(key => !allowed.split(" ").includes(key))) invalid();
  return value as Obj;
}

function trigger(value: unknown): ProactiveTriggerSpec {
  switch ((value as { kind?: unknown } | null)?.kind) {
    case "once": return { kind: "once", fireAt: number(shape(value, "kind fireAt").fireAt) };
    case "recurring": {
      const raw = shape(value, "kind schedule").schedule;
      const kind = (raw as { kind?: unknown } | null)?.kind;
      if (kind === "interval") return { kind: "recurring", schedule: { kind, everyMinutes: number(shape(raw, "kind everyMinutes").everyMinutes) } };
      if (kind !== "daily" && kind !== "weekly") invalid();
      const a = shape(raw, kind === "daily" ? "kind hour minute" : "kind hour minute weekday");
      const time = { hour: number(a.hour), minute: number(a.minute) };
      return { kind: "recurring", schedule: kind === "daily" ? { kind, ...time } : { kind, ...time, weekday: number(a.weekday) } };
    }
    case "event": {
      const a = shape(value, "kind eventKind missionId departmentId"), kind = a.eventKind;
      if (kind !== "mission.completed" && kind !== "task.failed" && kind !== "mission.stalled") invalid();
      return { kind: "event", eventKind: kind, ...(a.missionId === undefined ? {} : { missionId: text(a.missionId) as MissionId }),
        ...(a.departmentId === undefined ? {} : { departmentId: text(a.departmentId) as DepartmentId }) };
    }
    case "condition": {
      const a = shape(value, "kind conditionKind missionId idleMinutes");
      if (a.conditionKind !== "mission_idle") invalid();
      return { kind: "condition", conditionKind: a.conditionKind, idleMinutes: number(a.idleMinutes),
        ...(a.missionId === undefined ? {} : { missionId: text(a.missionId) as MissionId }) };
    }
    default: return invalid();
  }
}


function policyPatch(value: unknown): ProactivePolicyPatch {
  const keys = ["quietStartMinute", "quietEndMinute", "maxPerHour", "maxPerDay", "cooldownMinutes"] as const;
  const a = shape(value, `quietHoursEnabled ${keys.join(" ")}`);
  if (!Object.keys(a).length) invalid();
  const patch: { -readonly [K in keyof ProactivePolicyPatch]: ProactivePolicyPatch[K] } = {};
  if (a.quietHoursEnabled !== undefined) patch.quietHoursEnabled = flag(a.quietHoursEnabled);
  for (const key of keys) if (a[key] !== undefined) patch[key] = number(a[key]);
  return patch;
}

function command(action: keyof typeof fields, a: Obj, source: InboxMessage): ProactiveCommand {
  const rev = () => a.expectedRev === undefined ? {} : { expectedRev: number(a.expectedRev) };
  switch (action) {
    case "list": {
      const status = statuses.find(status => status === a.status);
      if (a.status !== undefined && !status) invalid();
      return { kind: "proactive.list", ...(status ? { status } : {}),
        ...(a.includeFinished === undefined ? {} : { includeFinished: flag(a.includeFinished) }) };
    }
    case "create": {
      if ((a.whenText === undefined) === (a.trigger === undefined)) invalid();
      const when = a.whenText === undefined ? { trigger: trigger(a.trigger) } : { whenText: text(a.whenText) };
      const title = text(a.title), body = text(a.body);
      const notify = a.notifyChannelId === undefined ? {} : { notifyChannelId: text(a.notifyChannelId) };
      const dedupeKey = createHash("sha256").update(JSON.stringify([source.id, title, body, when, notify])).digest("hex");
      return { kind: "proactive.create", title, body, sourceMessageId: source.id, segmentId: source.segmentId, dedupeKey, ...notify, ...when };
    }
    case "reschedule": {
      if ((a.fireAt === undefined) === (a.whenText === undefined)) invalid();
      const when = a.fireAt === undefined ? { whenText: text(a.whenText) } : { fireAt: number(a.fireAt) };
      return { kind: "proactive.reschedule", id: text(a.id), ...rev(), ...when };
    }
    case "cancel": return { kind: "proactive.cancel", id: text(a.id), ...rev() };
    case "policy_get": return { kind: "proactive.policy.get" };
    case "policy_set": return { kind: "proactive.policy.set", expectedRev: number(a.expectedRev), patch: policyPatch(a.patch) };
    case "deliveries": return { kind: "proactive.deliveries", ...(a.id === undefined ? {} : { itemId: text(a.id) }),
      ...(a.limit === undefined ? {} : { limit: number(a.limit) }) };
  }
}

const timeLabel = (at: number | undefined) => at === undefined || !Number.isFinite(new Date(at).getTime())
  ? "时间未指定" : new Date(at).toLocaleString("zh-CN");

export function planReminder(args: Obj, source: InboxMessage,
  execute: (input: BusinessCommand, signal: AbortSignal) => Promise<IpcResult<unknown>>, signal: AbortSignal) {
  const action = args?.action;
  if (typeof action !== "string" || !Object.hasOwn(fields, action)) invalid();
  const name = action as keyof typeof fields;
  const input = command(name, shape(args, `action ${fields[name]}`), source);
  // Keep the existing bound management approval for writes; show what would change.
  const parameters: Record<string, string> = { action: labels[name] };
  if (input.kind === "proactive.create") {
    parameters["提醒"] = redactTraceText(input.title).slice(0, 120);
    if (input.whenText) parameters["时间"] = redactTraceText(input.whenText).slice(0, 120);
    else if (input.trigger?.kind === "once") parameters["时间"] = timeLabel(input.trigger.fireAt);
    if (input.notifyChannelId) parameters["外部通知渠道"] = input.notifyChannelId;
  } else if (input.kind === "proactive.reschedule") {
    parameters["时间"] = input.whenText ? redactTraceText(input.whenText).slice(0, 120) : timeLabel(input.fireAt);
  } else if (input.kind === "proactive.policy.set") {
    const keys = { quietHoursEnabled: "免打扰", quietStartMinute: "静默开始", quietEndMinute: "静默结束",
      maxPerHour: "每小时最多", maxPerDay: "每天最多", cooldownMinutes: "同一提醒最短间隔（分钟）" } as const;
    for (const key of Object.keys(keys) as (keyof typeof keys)[]) {
      const value = input.patch[key];
      if (value === undefined) continue;
      parameters[keys[key]] = typeof value === "boolean" ? value ? "开启" : "关闭" :
        key === "quietStartMinute" || key === "quietEndMinute" ? `${Math.floor(value / 60)}:${String(value % 60).padStart(2, "0")}` : String(value);
    }
  }
  return { write: name !== "list" && name !== "policy_get" && name !== "deliveries", parameters, summary: labels[name],
    forceConfirm: input.kind === "proactive.create" && input.notifyChannelId !== undefined,
    async execute() {
      const result = await execute(input, signal);
      if (result.ok) return result.value;
      return { ok: false, reason: result.code === "conflict" || result.code === "not_found"
        ? "这条提醒或设置可能已改动，请先查看最新情况" : result.code === "bad_request"
          ? "提醒资料或时间有误，请核对后再试" : "这次未完成，提醒没有确认更新" };
    } };
}
