import {
  defaultSystemLifecycleState, type SystemLifecyclePhase, type SystemLifecyclePolicy,
  type SystemLifecycleState, type UpdateHistoryRecord, type UpdateRecordOutcome,
} from "@pios/contracts";
import type { LiveSyncPhase } from "../state/live-sync-machine.ts";
import { isLocalIpcErrorCode, type ConsoleErrorCode } from "./ipc-errors.ts";

export const EXPECTED_RESTART_GRACE_MS = 45_000;
export const HARD_SECURITY_GATE_ERRORS: ReadonlySet<ConsoleErrorCode> = new Set<ConsoleErrorCode>([
  "identity_mismatch", "forbidden_port", "origin_denied", "unauthorized",
]);

const REASON_CODE_MAP: Readonly<Record<string, string>> = {
  probe_timeout: "新版启动后未在规定时间内通过健康自检", candidate_crashed: "新版启动过程中发生异常退出",
  unresolved_unknown_effects: "存在尚未确认结果的外部操作，已暂缓切换以保护现场", build_quarantined: "该版本此前未能通过启动自检，已自动隔离跳过",
  drain_timeout: "部分在途任务保存进度耗时较长，本次更新已自动顺延", drain_aborted: "本次更新已取消，继续保持当前版本平稳运行",
  update_aborted: "本次更新已取消，继续保持当前版本平稳运行", tool_bridge_unready: "新版工具连接未能在启动窗口内就绪",
  tool_bridge_failed: "新版工具连接自检未通过", ledger_incompatible: "新版与当前本地数据格式不兼容",
  schema_incompatible: "新版与当前本地数据格式不兼容", checkpoint_mismatch: "任务进度校验未通过，为保护现场已放弃切换",
  manifest_mismatch: "任务进度清单校验未通过，已放弃本次切换", identity_mismatch: "新版启动身份核验未通过",
  challenge_mismatch: "新版试运行核验未通过", lease_expired: "新版试运行确认超时",
  trial_timeout: "新版试运行自检超时", swap_failed: "应用文件替换未能完成",
  replace_failed: "应用文件替换未能完成", launch_failed: "新版应用未能正常拉起",
  spawn_failed: "新版应用未能正常拉起", commit_failed: "新版正式接管确认未完成",
  ipc_unhealthy: "本机服务通信未能在重启窗口内就绪", ipc_timeout: "本机服务通信响应超时",
  ipc_restarting: "本机服务正在切换重启中", checksum_mismatch: "安装包完整性校验未通过",
  integrity_mismatch: "安装包完整性校验未通过", integrity_error: "本地数据完整性校验未通过",
  unsupported_platform: "当前平台暂不支持自动替换应用", active_missions_running: "当前有在途任务，已按排空流程保存进度后切换",
  rollback_completed: "新版启动未通过自检，已自动退回上一版本", rolled_back: "新版启动未通过自检，已自动退回上一版本",
  autonomous_update: "安全自动更新", safe_autonomous: "安全自动更新", scheduled_update: "定时安全更新",
  self_update: "安全自动更新", manual_update: "手动发起更新", owner_requested: "按你的要求发起更新",
};

const LEADING_CODE_RE = /^([a-z][a-z0-9_-]{2,})\b/i;
const SNAKE_TOKEN_RE = /\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/gi;
const PATH_TOKEN_RE = /(?:[A-Za-z]:\\[^\s，。；、）】]+|\/(?:Users|Applications|Library|Volumes|var|tmp|private|opt|etc|home)\/[^\s，。；、）】]+)/g;
const CJK_RE = /[\u4e00-\u9fff]/;

export function formatLifecycleReasonToChinese(raw: string | null | undefined, kind: "failure" | "reason" = "failure"): string {
  const fallback = kind === "failure" ? "新版启动自检未通过，已自动保留上一稳定版本" : "安全自动更新";
  const text = (raw ?? "").trim();
  if (!text) return fallback;
  const lower = text.toLowerCase();
  if (REASON_CODE_MAP[lower]) return REASON_CODE_MAP[lower];
  const leading = LEADING_CODE_RE.exec(lower)?.[1];
  if (leading && REASON_CODE_MAP[leading]) return REASON_CODE_MAP[leading];
  for (const token of lower.match(SNAKE_TOKEN_RE) ?? []) if (REASON_CODE_MAP[token]) return REASON_CODE_MAP[token];
  if (CJK_RE.test(text)) {
    const cleaned = text.replace(PATH_TOKEN_RE, "").replace(SNAKE_TOKEN_RE, "").replace(/[（(]\s*[）)]/g, "").replace(/\s{2,}/g, " ").replace(/[：:；;，,\s]+$/, "").trim();
    return cleaned || fallback;
  }
  return fallback;
}

export function formatLifecycleTimestamp(ts: number): string {
  if (!Number.isFinite(ts) || ts <= 0) return "刚刚";
  const d = new Date(ts), p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function formatBuildLabel(build: string | null | undefined): string {
  const clean = (build ?? "").trim().replace(PATH_TOKEN_RE, "").trim();
  if (!clean) return "当前版本";
  return /^v?\d+\.\d+/i.test(clean) ? (clean.startsWith("v") ? clean : `v${clean}`) : clean;
}

export interface SystemLifecycleRollbackDetails {
  readonly time: string; readonly versionSummary: string; readonly reasonText: string;
  readonly resumedText: string; readonly quarantineNote: string | null;
}
export interface SystemLifecycleBannerModel {
  readonly phase: Exclude<SystemLifecyclePhase, "idle" | "recovered">; readonly tone: "info" | "warn";
  readonly message: string; readonly expandable: boolean; readonly dismissible: boolean;
  readonly dismissKey: string; readonly details: SystemLifecycleRollbackDetails | null;
}

export function formatSystemLifecycleBanner(state: SystemLifecycleState | null | undefined): SystemLifecycleBannerModel | null {
  if (!state || state.phase === "idle" || state.phase === "recovered") return null;
  const dismissKey = state.txId ?? state.lastUpdate?.txId ?? `${state.phase}:${state.updatedAt}`;
  if (state.phase === "draining") {
    const total = Math.max(0, state.inFlightMissions), sealed = Math.max(0, state.sealedCheckpoints);
    const message = total > 0 ? `正在为更新保存进行中任务的进度（已封存 ${Math.min(sealed, total)}/${total} 项），完成后自动重启`
      : sealed > 0 ? `正在整理已封存的 ${sealed} 项任务进度，准备切换新版` : "正在保存各在途项目进度，准备切换到新版";
    return { phase: "draining", tone: "info", message, expandable: false, dismissible: false, dismissKey, details: null };
  }
  if (state.phase === "restarting") {
    const count = Math.max(0, state.sealedCheckpoints, state.inFlightMissions);
    const message = count > 0 ? `正在切换到新版并重启，请稍候片刻（进行中的 ${count} 项任务会自动续跑）` : "正在切换到新版并重启，请稍候片刻（正在跑的任务会自动续跑）";
    return { phase: "restarting", tone: "info", message, expandable: false, dismissible: false, dismissKey, details: null };
  }
  if (state.phase === "recovering") {
    const resumed = Math.max(0, state.resumedMissions), total = Math.max(0, state.inFlightMissions);
    const message = total > 0 && resumed > 0 ? `正在恢复重启前进行中的任务（已续跑 ${Math.min(resumed, total)}/${total} 项）`
      : resumed > 0 ? `正在恢复重启前进行中的任务（已续跑 ${resumed} 项）` : "正在恢复重启前进行中的任务，请稍候片刻";
    return { phase: "recovering", tone: "info", message, expandable: false, dismissible: false, dismissKey, details: null };
  }
  const last = state.lastUpdate, resumedCount = Math.max(0, state.resumedMissions, last?.resumedMissions ?? 0);
  return {
    phase: "rolled_back", tone: "warn", message: "新版启动未通过自检，已自动退回上一版本继续运行", expandable: true, dismissible: true, dismissKey,
    details: {
      time: formatLifecycleTimestamp(last?.finishedAt || state.updatedAt),
      versionSummary: last ? `尝试更新 ${formatBuildLabel(last.oldBuild)} → ${formatBuildLabel(last.newBuild)}，已退回 ${formatBuildLabel(last.oldBuild)}` : "已保持上一稳定版本继续运行",
      reasonText: formatLifecycleReasonToChinese(last?.failureReason ?? state.reason ?? state.detail, "failure"),
      resumedText: resumedCount > 0 ? `已自动恢复 ${resumedCount} 项进行中任务` : "重启前无中断任务，工作台可正常使用",
      quarantineNote: (last?.quarantinedFingerprint || state.policy.quarantinedBuilds.length > 0) ? "该异常版本已自动隔离，不会反复重试切换" : null,
    },
  };
}

export interface FormattedUpdateHistoryItem {
  readonly txId: string; readonly outcome: UpdateRecordOutcome; readonly outcomeLabel: string; readonly outcomeTone: "ok" | "warn" | "neutral";
  readonly timeText: string; readonly versionText: string; readonly resumedText: string; readonly reasonText: string; readonly quarantined: boolean;
}
const OUTCOME_META: Readonly<Record<UpdateRecordOutcome, { readonly label: string; readonly tone: "ok" | "warn" | "neutral" }>> = {
  committed: { label: "已完成", tone: "ok" }, rolled_back: { label: "已自动回退", tone: "warn" },
  deferred: { label: "已顺延", tone: "neutral" }, aborted: { label: "已取消", tone: "neutral" },
};

export function formatUpdateHistoryItem(record: UpdateHistoryRecord): FormattedUpdateHistoryItem {
  const meta = OUTCOME_META[record.outcome], oldLabel = formatBuildLabel(record.oldBuild), newLabel = formatBuildLabel(record.newBuild);
  return {
    txId: record.txId, outcome: record.outcome, outcomeLabel: meta.label, outcomeTone: meta.tone,
    timeText: formatLifecycleTimestamp(record.finishedAt || record.startedAt),
    versionText: oldLabel === newLabel ? newLabel : `${oldLabel} → ${newLabel}`,
    resumedText: record.resumedMissions > 0 ? `自动续跑 ${record.resumedMissions} 项任务` : "无在途中断任务",
    reasonText: formatLifecycleReasonToChinese(record.outcome === "committed" ? record.reason : (record.failureReason ?? record.reason), record.outcome === "rolled_back" ? "failure" : "reason"),
    quarantined: Boolean(record.quarantinedFingerprint),
  };
}

export interface LifecyclePolicySummaryView {
  readonly badgeText: string; readonly badgeTone: "ok" | "neutral"; readonly summaryText: string; readonly quarantineCount: number;
}
export function formatLifecyclePolicySummary(policy: SystemLifecyclePolicy | null | undefined): LifecyclePolicySummaryView {
  const summaryText = "更新前自动排空保存各项目进度，新版自检不通过时自动退回上一版本，重启后自动续跑未完成任务";
  if (!policy) return { badgeText: "安全保护就绪 · 失败自动回滚", badgeTone: "ok", summaryText, quarantineCount: 0 };
  return policy.supported
    ? { badgeText: policy.rollbackProtected ? "已启用 · 失败自动回滚" : "已启用", badgeTone: "ok", summaryText, quarantineCount: policy.quarantinedBuilds.length }
    : { badgeText: "当前平台未开启自动换包", badgeTone: "neutral", summaryText: `${summaryText}（当前运行环境暂未接入自动换包通道）`, quarantineCount: policy.quarantinedBuilds.length };
}

export function resolveRecoveredToast(state: SystemLifecycleState | null | undefined, lastShownKey: string | null): { readonly key: string; readonly message: string } | null {
  if (!state || state.phase !== "recovered") return null;
  const key = state.txId ? `tx:${state.txId}` : state.lastUpdate?.txId ? `tx:${state.lastUpdate.txId}` : `ts:${state.updatedAt}`;
  if (key === lastShownKey) return null;
  const resumed = Math.max(0, state.resumedMissions, state.lastUpdate?.resumedMissions ?? 0);
  return { key, message: resumed > 0 ? `已完成更新，之前的 ${resumed} 项任务已自动续跑` : "已完成更新，工作台已平稳恢复" };
}

export const isRestartPhase = (phase: SystemLifecyclePhase | null | undefined): boolean => phase === "draining" || phase === "restarting" || phase === "recovering";
export const isLifecycleExpectingRestart = (lifecycle: SystemLifecycleState | null | undefined): boolean => Boolean(lifecycle && (lifecycle.expectedRestart || isRestartPhase(lifecycle.phase)));

export interface StartupGateGuardInput {
  readonly errorCode?: ConsoleErrorCode | null | undefined; readonly hasLoadedWorkbench: boolean;
  readonly lifecycle?: SystemLifecycleState | null | undefined; readonly liveSyncPhase?: LiveSyncPhase | null | undefined;
  readonly graceWindowUntilMs?: number | null | undefined; readonly nowMs?: number | undefined;
}
export function shouldSuppressStartupGateBlocked(input: StartupGateGuardInput): boolean {
  const code = input.errorCode ?? null;
  if (code !== null && (HARD_SECURITY_GATE_ERRORS.has(code) || !isLocalIpcErrorCode(code))) return false;
  const now = input.nowMs ?? Date.now();
  if (typeof input.graceWindowUntilMs === "number" && Number.isFinite(input.graceWindowUntilMs)) return now < input.graceWindowUntilMs;
  return code === "ipc_restarting" || input.liveSyncPhase === "restarting" || isLifecycleExpectingRestart(input.lifecycle);
}

export function deriveEffectiveSystemLifecycle(opts: {
  readonly lifecycle: SystemLifecycleState | null; readonly liveSyncPhase: LiveSyncPhase;
  readonly inGraceWindow: boolean; readonly startupRecovering?: boolean; readonly nowMs?: number;
}): SystemLifecycleState | null {
  const { lifecycle, liveSyncPhase, inGraceWindow, startupRecovering = false } = opts;
  const now = opts.nowMs ?? Date.now(), disconnected = liveSyncPhase !== "connected";
  if (lifecycle) {
    if (lifecycle.phase === "draining" && (liveSyncPhase === "restarting" || (disconnected && inGraceWindow))) return { ...lifecycle, phase: "restarting", expectedRestart: true };
    if (lifecycle.phase !== "idle") return lifecycle;
    if (liveSyncPhase === "restarting" || ((disconnected || startupRecovering) && (inGraceWindow || lifecycle.expectedRestart))) return { ...lifecycle, phase: "restarting", expectedRestart: true, updatedAt: now };
    return lifecycle;
  }
  return (liveSyncPhase === "restarting" || ((disconnected || startupRecovering) && inGraceWindow)) ? { ...defaultSystemLifecycleState(true, now), phase: "restarting", expectedRestart: true } : null;
}
