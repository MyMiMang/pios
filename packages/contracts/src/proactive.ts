import type { CompanyId, DepartmentId, MessageId, MissionId, SegmentId, UtcMillis } from "./organization.ts";
import type { RoutineSchedule } from "./phase3.ts";

export const PROACTIVE_REMINDER_PREFIX = "proactive-reminder-";
export const PROACTIVE_ACK_PREFIX = "proactive-ack-";

export type ProactiveEventKind = "mission.completed" | "task.failed" | "mission.stalled";
export type ProactiveConditionKind = "mission_idle";
export type ProactiveTriggerSpec = Readonly<
  | { kind: "once"; fireAt: UtcMillis }
  | { kind: "recurring"; schedule: RoutineSchedule }
  | { kind: "event"; eventKind: ProactiveEventKind; missionId?: MissionId | null; departmentId?: DepartmentId | null }
  | { kind: "condition"; conditionKind: ProactiveConditionKind; missionId?: MissionId | null; idleMinutes: number }
>;
export type ProactiveTriggerKind = ProactiveTriggerSpec["kind"];
export type ProactiveStatus = "pending" | "fired" | "snoozed" | "silenced" | "cancelled";
export type ProactiveDecision = "speak" | "silent" | "reschedule" | "deferred" | "merged";

export type ProactiveItemView = Readonly<{
  id: string;
  companyId: CompanyId;
  title: string;
  body: string;
  trigger: ProactiveTriggerSpec;
  status: ProactiveStatus;
  segmentId: SegmentId;
  sourceMessageId: MessageId | null;
  nextFireAt: UtcMillis | null;
  firedAt: UtcMillis | null;
  attemptCount: number;
  cooldownUntil: UtcMillis | null;
  claimUntil: UtcMillis | null;
  lastDecision: ProactiveDecision | null;
  lastDecisionReason: string | null;
  deliveredMessageId: MessageId | null;
  dedupeKey: string | null;
  notifyChannelId: string | null;
  rev: number;
  createdAt: UtcMillis;
  updatedAt: UtcMillis;
}>;
export type ProactiveDeliveryView = Readonly<{
  id: string; companyId: CompanyId; itemId: string; action: ProactiveDecision;
  reason: string; messageId: MessageId | null; createdAt: UtcMillis;
}>;
export type ProactivePolicyView = Readonly<{
  quietHoursEnabled: boolean;
  quietStartMinute: number;
  quietEndMinute: number;
  maxPerHour: number;
  maxPerDay: number;
  cooldownMinutes: number;
  rev: number;
  updatedAt: UtcMillis;
}>;
export type ProactivePolicyPatch = Partial<Omit<ProactivePolicyView, "rev" | "updatedAt">>;
export type ProactiveCreateInput = Readonly<{
  title: string;
  body: string;
  segmentId?: SegmentId;
  sourceMessageId?: MessageId | null;
  dedupeKey?: string | null;
  notifyChannelId?: string | null;
} & ({ trigger: ProactiveTriggerSpec; whenText?: never } | { trigger?: never; whenText: string })>;
export type ProactiveRescheduleInput = Readonly<{
  id: string; expectedRev?: number; reason?: string;
} & ({ fireAt: UtcMillis; whenText?: never } | { fireAt?: never; whenText: string })>;
export type ProactiveListFilter = Readonly<{ status?: ProactiveStatus; includeFinished?: boolean }>;

export type ProactiveCommand = Readonly<
  | ({ kind: "proactive.list" } & ProactiveListFilter)
  | ({ kind: "proactive.create" } & ProactiveCreateInput)
  | ({ kind: "proactive.reschedule" } & ProactiveRescheduleInput)
  | { kind: "proactive.cancel"; id: string; expectedRev?: number; reason?: string }
  | { kind: "proactive.policy.get" }
  | { kind: "proactive.policy.set"; expectedRev: number; patch: ProactivePolicyPatch }
  | { kind: "proactive.deliveries"; itemId?: string; limit?: number }
>;
export type ProactiveReplies = {
  "proactive.list": readonly ProactiveItemView[];
  "proactive.create": ProactiveItemView;
  "proactive.reschedule": ProactiveItemView;
  "proactive.cancel": ProactiveItemView;
  "proactive.policy.get": ProactivePolicyView;
  "proactive.policy.set": ProactivePolicyView;
  "proactive.deliveries": readonly ProactiveDeliveryView[];
};
