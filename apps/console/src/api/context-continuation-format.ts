import type { MissionId, Run } from "@pios/contracts";

export type RunFailureScope = "chat" | "task";
export type ContextContinuationPhase =
  | "checkpoint" | "rotating" | "resumed" | "compacted" | "handoff" | "scheduled";

export interface ContextContinuationEventLike {
  readonly kind: string;
  readonly missionId?: MissionId | string | null;
  readonly entityId?: string | null;
  readonly at?: number;
  readonly createdAt?: number;
  readonly payload?: unknown;
}

export interface ContextContinuationSignal {
  readonly kind: "self_healing";
  readonly eventKind: string;
  readonly phase: ContextContinuationPhase;
  readonly summary: string;
  readonly at?: number;
}

export type ContinuationRunLike = Pick<
  Run,
  "id" | "target" | "targetRev" | "missionId" | "roleId" | "attempt" | "state" | "checkpoint" | "failureKey"
> & { readonly createdAt?: number };

export interface RunContinuationNotice {
  readonly continuationText: string;
  readonly suppressFailureCard: true;
  readonly reason: "handoff_checkpoint" | "superseded_by_next_attempt" | "continuation_event";
}

const CHAT_SESSION_INTERRUPTED =
  "本次模型会话未能正常完成（执行中途异常中断）。请先确认上一条请求是否已结束再重试；若连续出现，可点「翻篇」开启新话题，或从输入框下方切换其他模型。";

const TASK_CONTEXT_FAILURES: Readonly<Record<string, string>> = {
  context_budget_exceeded:
    "该后台任务的上下文历史、任务简报或附带资料超出当前渠道容量上限，系统已停止原地空转并优先尝试自动整理交棒；若仍未恢复，请拆分更小步骤或精简附带文件后再重试。",
  context_too_long:
    "该任务本轮累积的上下文或单件资料已触及模型容量上限，系统已停止继续堆叠并优先安排干净会话交棒；若自动续接未恢复，请拆小任务范围或精简输入附件后再重试。",
  request_too_large:
    "该任务单次提交的简报或附带文件体积超出模型渠道允许上限，已自动停下避免原地空转，请精简附件体积或拆分任务后再重试。",
  turn_failed:
    "该任务执行中途异常中断（模型会话未能正常完成），系统已停止原地空转；请检查任务上下文并重试，或切换其他模型渠道继续推进。",
  adapter_failed:
    "该任务对应的模型会话在执行中途异常中断，系统已停下避免继续空转；可重试当前任务，或切换其他稳定模型渠道后再继续。",
  inactive_session:
    "该任务关联的模型会话已失效中断，系统已停止原地空转；请重新发起干净会话重试，或交由组长拆分续接。",
  session_already_used:
    "该任务关联的模型会话状态已过期冲突，系统已停下避免重复写入；请使用新的干净会话重试该任务。",
};

const CHAT_CONTEXT_FAILURES: Readonly<Record<string, string>> = {
  context_too_long:
    "当前对话和附件内容超过了模型上下文上限，请点「翻篇」开启新话题，或减少附带文件后再试。",
  context_budget_exceeded:
    "当前对话历史与附件超出该渠道的最大容量限制，请点「翻篇」开新话题或减少大附件后重试。",
  request_too_large:
    "本次发送的对话或附件体积超出了模型渠道允许的上限，请点「翻篇」开新话题或精简附件后再试。",
  turn_failed: CHAT_SESSION_INTERRUPTED,
  adapter_failed: CHAT_SESSION_INTERRUPTED,
  inactive_session: CHAT_SESSION_INTERRUPTED,
  session_already_used: CHAT_SESSION_INTERRUPTED,
};

const SHARED_PHASE_SUMMARY: Readonly<Record<string, string>> = {
  checkpoint: "已保存阶段检查点，准备干净交棒",
  resumed: "已自动整理上下文，正在干净会话中续接推进",
  compacted: "已自动整理并压缩上下文，继续推进当前任务",
};

const CONTEXT_OVERFLOW_KEYS: ReadonlySet<string> = new Set([
  "context_too_long", "context_budget_exceeded", "request_too_large",
]);
const CONTINUATION_SUCCESSOR_STATES: ReadonlySet<Run["state"]> = new Set([
  "queued", "running", "waiting_approval", "draining", "succeeded",
]);
const CONTINUATION_SUMMARY_RE = /^(?:已保存阶段检查点|已自动整理|已触发自动整理|上下文接近上限|上下文已自动整理|上下文触顶，已自动整理)/u;
const BARE_CODE_OR_PATH_RE = /^(?:[a-z][a-z0-9]*(?:[._-][a-z0-9]+)+|\/[^\s]+|~\/[^\s]+|[A-Za-z]:\\[^\s]+)$/;
const SENSITIVE_HINT_RE = /(?:Bearer\s+\S+|(?:sk|pk|ghp|gho|ghu|xox|eyJ|AIza)[-_A-Za-z0-9]{8,}|(?:token|secret|password|apikey|api_key)\s*[=:]\s*\S+)/i;

function asRecord(value: unknown): Readonly<Record<string, unknown>> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Readonly<Record<string, unknown>>) : null;
}
function readStr(payload: Readonly<Record<string, unknown>> | null, key: string): string | null {
  const val = payload?.[key];
  return typeof val === "string" && val.trim().length > 0 ? val.trim() : null;
}
function readNum(payload: Readonly<Record<string, unknown>> | null, key: string): number | null {
  const val = payload?.[key];
  return typeof val === "number" && Number.isFinite(val) ? val : null;
}
function readEventTime(event: ContextContinuationEventLike): number | undefined {
  if (typeof event.at === "number" && Number.isFinite(event.at)) return event.at;
  return typeof event.createdAt === "number" && Number.isFinite(event.createdAt) ? event.createdAt : undefined;
}
function readEventMissionId(event: ContextContinuationEventLike): string | null {
  return typeof event.missionId === "string" && event.missionId.trim().length > 0
    ? event.missionId.trim()
    : readStr(asRecord(event.payload), "missionId");
}
function parsePhase(raw: string | null): "checkpoint" | "rotating" | "resumed" | "compacted" | null {
  return raw === "checkpoint" || raw === "rotating" || raw === "resumed" || raw === "compacted" ? raw : null;
}
function cleanNextStepHint(raw: string | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  if (!cleaned || BARE_CODE_OR_PATH_RE.test(cleaned) || SENSITIVE_HINT_RE.test(cleaned)) return null;
  return cleaned.length > 48 ? `${cleaned.slice(0, 47)}…` : cleaned;
}
function withNextStep(base: string, nextStep: string | null): string {
  return nextStep ? `${base.replace(/。+$/, "")}（下一步：${nextStep}）。` : base;
}

export function formatContextFailureByScope(
  code: string | null | undefined,
  scope: RunFailureScope,
): string | null {
  const key = code?.trim() || null;
  if (!key) return null;
  return (scope === "chat" ? CHAT_CONTEXT_FAILURES[key] : TASK_CONTEXT_FAILURES[key]) ?? null;
}

export function isContextContinuationSummary(text: string): boolean {
  return CONTINUATION_SUMMARY_RE.test(text.trim());
}

export function classifyContextContinuationEvent(
  event: ContextContinuationEventLike,
): ContextContinuationSignal | null {
  const payload = asRecord(event.payload);
  const phase = parsePhase(readStr(payload, "phase"));
  const trigger = readStr(payload, "trigger");
  const at = readEventTime(event);

  if (event.kind === "task.handoff") {
    const summary = phase === "rotating"
      ? "上下文接近上限，正在干净会话中自动交棒续接"
      : ((phase ? SHARED_PHASE_SUMMARY[phase] : null)
        ?? (trigger === "host_rotate"
          ? "已触发自动整理上下文，正在干净会话中交棒续接"
          : "已保存阶段检查点，正在干净会话中交棒续接"));
    return { kind: "self_healing", eventKind: event.kind, phase: phase ?? "handoff", summary, ...(at !== undefined ? { at } : {}) };
  }

  if (event.kind === "context.continuation") {
    const summary = phase === "rotating"
      ? "上下文已自动整理，正在切换至干净会话交棒续接"
      : ((phase ? SHARED_PHASE_SUMMARY[phase] : null)
        ?? (trigger === "host_rotate"
          ? "上下文接近上限，系统已自动整理并切换至干净会话续接"
          : "已自动整理上下文，正在干净会话中续接推进"));
    return { kind: "self_healing", eventKind: event.kind, phase: phase ?? "resumed", summary, ...(at !== undefined ? { at } : {}) };
  }

  if (event.kind === "run.self_heal_scheduled") {
    const failureKey = readStr(payload, "failureKey") ?? readStr(payload, "reason");
    if (failureKey !== "context_too_long" && failureKey !== "context_budget_exceeded") return null;
    const attempt = readNum(payload, "attempt");
    const summary = attempt !== null && attempt > 0
      ? `上下文触顶，已自动整理并安排干净会话续接（第 ${attempt} 轮）`
      : "上下文触顶，已自动整理并在干净会话中续接推进";
    return { kind: "self_healing", eventKind: event.kind, phase: "scheduled", summary, ...(at !== undefined ? { at } : {}) };
  }

  return null;
}

function isSameTaskRevision(a: ContinuationRunLike, b: ContinuationRunLike): boolean {
  if (a.id === b.id || a.targetRev !== b.targetRev) return false;
  if (a.target.kind === "task" && b.target.kind === "task") return a.target.taskId === b.target.taskId;
  if (a.target.kind === "mission" && b.target.kind === "mission") return a.target.missionId === b.target.missionId;
  return false;
}

function findContinuationSuccessor(
  run: ContinuationRunLike,
  siblingRuns: readonly ContinuationRunLike[],
): ContinuationRunLike | null {
  let best: ContinuationRunLike | null = null;
  for (const cand of siblingRuns) {
    if (!isSameTaskRevision(run, cand) || cand.attempt <= run.attempt || !CONTINUATION_SUCCESSOR_STATES.has(cand.state)) continue;
    if (!best || cand.attempt > best.attempt) best = cand;
  }
  return best;
}

function matchContinuationEventForRun(
  event: ContextContinuationEventLike,
  run: ContinuationRunLike,
  siblingRuns: readonly ContinuationRunLike[],
  requireExplicitRunMatch: boolean,
): boolean {
  const payload = asRecord(event.payload);
  const evRunId = readStr(payload, "runId") ?? readStr(payload, "sourceRunId") ?? readStr(payload, "fromRunId");
  const evTaskId = readStr(payload, "taskId");
  const evEntityId = typeof event.entityId === "string" && event.entityId.trim() ? event.entityId.trim() : null;
  const evMissionId = readEventMissionId(event);

  if (evRunId) {
    if (evRunId === run.id) return true;
    if (requireExplicitRunMatch) return false;
    return siblingRuns.some(s => isSameTaskRevision(run, s) && s.attempt >= run.attempt && s.id === evRunId);
  }
  if (evEntityId && evEntityId === run.id) return true;
  if (requireExplicitRunMatch) return false;

  if (run.target.kind === "task") {
    if (evTaskId) return evTaskId === run.target.taskId;
    if (evEntityId && evEntityId === run.target.taskId) return true;
  }
  if (evTaskId && run.target.kind !== "task") return false;
  if (evMissionId && run.missionId && evMissionId === run.missionId) {
    const evAt = readEventTime(event);
    return evAt === undefined || run.createdAt === undefined || evAt >= run.createdAt;
  }
  return false;
}

export function resolveRunContinuationNotice(
  run: ContinuationRunLike,
  siblingRuns: readonly ContinuationRunLike[] = [],
  recentEvents?: readonly ContextContinuationEventLike[],
): RunContinuationNotice | null {
  if (run.state === "cancelled" || run.failureKey === "cancelled") return null;

  const cpKind = run.checkpoint?.kind?.trim() || null;
  const cpTrigger = run.checkpoint?.trigger?.trim() || null;
  const isHandoffCp = cpKind === "handoff" || cpKind === "host_handoff";
  const failureKey = run.failureKey?.trim() || null;
  const isContextFailure = Boolean(failureKey && CONTEXT_OVERFLOW_KEYS.has(failureKey));
  const isContextCandidate = isContextFailure || cpKind === "context_overflow";
  const nextAttempt = findContinuationSuccessor(run, siblingRuns);
  const nextStep = cleanNextStepHint(run.checkpoint?.nextStep);

  if (isHandoffCp) {
    if (run.state === "failed" && failureKey !== null && !isContextFailure && !nextAttempt) return null;
    const base = nextAttempt
      ? (nextAttempt.state === "succeeded"
        ? `已保存阶段检查点并干净交棒，第 ${nextAttempt.attempt} 轮已完成续接。`
        : `已保存阶段检查点并干净交棒，正在第 ${nextAttempt.attempt} 轮干净会话中续接推进。`)
      : (cpKind === "host_handoff" || cpTrigger === "host_rotate"
        ? "上下文接近上限，系统已保存阶段检查点，准备干净交棒续接。"
        : "已保存阶段检查点，准备在干净会话中交棒续接。");
    return { continuationText: withNextStep(base, nextStep), suppressFailureCard: true, reason: "handoff_checkpoint" };
  }

  if (isContextCandidate && nextAttempt) {
    const base = nextAttempt.state === "succeeded"
      ? `本轮上下文已自动整理，第 ${nextAttempt.attempt} 轮已完成干净会话续接。`
      : `本轮上下文已自动整理，已由第 ${nextAttempt.attempt} 轮在干净会话中接力续接。`;
    return { continuationText: withNextStep(base, nextStep), suppressFailureCard: true, reason: "superseded_by_next_attempt" };
  }

  if (recentEvents && recentEvents.length > 0 && (isContextCandidate || run.state !== "failed")) {
    const requireExplicitRunMatch = !isContextCandidate;
    for (let i = recentEvents.length - 1; i >= 0; i -= 1) {
      const ev = recentEvents[i]!;
      const signal = classifyContextContinuationEvent(ev);
      if (signal && matchContinuationEventForRun(ev, run, siblingRuns, requireExplicitRunMatch)) {
        return { continuationText: signal.summary, suppressFailureCard: true, reason: "continuation_event" };
      }
    }
  }

  return null;
}
