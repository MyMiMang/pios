import type { ErrorCode, IpcErrorReason } from "@pios/contracts";
import type { CommandErrorContext } from "./ipc-errors.ts";

const MAX_IPC_ERROR_DETAIL_LEN = 240;

const REASON_MESSAGES: Readonly<Record<IpcErrorReason, string>> = {
  task_already_passed: "该任务已通过验收，此卡片已自动关闭；未切换模型、未重跑任务。",
  task_superseded: "该任务已由其他路径交付完成并自动取消，此卡片已自动关闭；未切换模型、未重跑任务。",
  task_already_cancelled: "该任务已取消，此卡片已自动关闭；未切换模型、未重跑任务。",
  mission_completed: "所属项目已完成交付，此卡片已自动关闭；未切换模型、未重跑任务。",
  mission_cancelled: "所属项目已取消，此卡片已自动关闭；未切换模型、未重跑任务。",
  mission_paused: "所属项目当前已暂停，请先恢复项目后再决定是否重试；未切换模型、未重跑任务。",
  task_in_review: "该任务已提交待验收，无需重试；未切换模型、未重跑任务。",
  task_already_running: "该任务当前已在执行中，无需重复启动；未切换模型、未重跑任务。",
  task_already_queued: "该任务已排队等待执行，无需重复操作；未切换模型、未重跑任务。",
  incident_already_resolved: "这张异常工单已关闭，不需要再操作。",
  approval_already_settled: "这张审批卡已处理，不需要再操作。",
  approval_expired: "这张审批卡已过期，此卡片已自动关闭，请勿再操作。",
  approval_task_passed: "对应任务已通过验收，这张审批卡已自动关闭。",
  approval_task_cancelled: "对应任务已取消，这张审批卡已自动关闭。",
  approval_mission_ended: "所属项目已结束，这张审批卡已自动关闭。",
  approval_run_ended: "这次执行已结束，这张审批卡已自动关闭。",
  approval_action_ended: "原操作已中止，这张审批卡已关闭。",
  approval_binding_changed: "任务、项目或规矩版本已变，这张审批卡已失效，已为你同步最新状态。",
  approval_policy_changed: "本次审批的权限设置已变，这张审批卡已失效。",
  owner_reconciliation_required: "该任务还有未核查结果的外部操作，请先完成核查后再重试；未切换模型、未重跑任务。",
  role_inactive: "负责此任务的角色已停用，请先安排新的负责人；未切换模型、未重跑任务。",
  department_inactive: "此任务所属的部门已停用，请先调整任务归属；未切换模型、未重跑任务。",
};

const RESOLVE_CONTEXT_OVERRIDES: Partial<Readonly<Record<IpcErrorReason, string>>> = {
  task_already_passed: "对应任务已通过验收，此异常工单已自动关闭，不需要再操作。",
  task_superseded: "对应任务已由其他路径交付完成并自动取消，此异常工单已自动关闭，不需要再操作。",
  task_already_cancelled: "对应任务已取消，此异常工单已自动关闭，不需要再操作。",
  mission_completed: "所属项目已完成交付，此异常工单已自动关闭，不需要再操作。",
  mission_cancelled: "所属项目已取消，此异常工单已自动关闭，不需要再操作。",
  owner_reconciliation_required: "这次执行还有未核查结果的外部操作，请先完成核查再关闭工单。",
};

export const KNOWN_IPC_ERROR_REASONS: ReadonlySet<string> = new Set<IpcErrorReason>(
  Object.keys(REASON_MESSAGES) as IpcErrorReason[],
);

export function isKnownIpcErrorReason(value: unknown): value is IpcErrorReason {
  return typeof value === "string" && KNOWN_IPC_ERROR_REASONS.has(value);
}

export function sanitizeIpcErrorDetail(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const normalized = value
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!normalized) return undefined;
  if (normalized.length > MAX_IPC_ERROR_DETAIL_LEN) {
    return `${normalized.slice(0, MAX_IPC_ERROR_DETAIL_LEN - 1)}…`;
  }
  return normalized;
}

export function formatIpcErrorReason(
  reason: IpcErrorReason,
  context: CommandErrorContext = "general",
): string {
  if (context === "owner_resolve") {
    const override = RESOLVE_CONTEXT_OVERRIDES[reason];
    if (override) return override;
  }
  return REASON_MESSAGES[reason];
}

function formatRuntimeBusyDetail(
  detail: string,
  context: CommandErrorContext,
): string | null {
  const isSettingsSave = context === "channel_update" || context === "runtime_settings";
  switch (detail) {
    case "switch_pending":
      return isSettingsSave
        ? "另一项设置保存或账号切换正在提交中，暂时未能写入这次修改。请稍等 1–2 秒后再重试保存。"
        : "另一项配置保存或账号切换正在提交中，本次操作暂未发出。请稍等 1–2 秒后重试。";
    case "account_switching":
      return isSettingsSave
        ? "该渠道正在切换账号，暂时未能保存这次修改。请稍等 1–2 秒待切换完成后再重试保存。"
        : "该渠道正在切换账号，本次请求暂未发出。请稍等 1–2 秒后重试。";
    case "cli_busy":
      return isSettingsSave
        ? "该官方工具正在执行安装、登录或状态检测，暂时未能保存这次修改。请等当前安装或登录完成后再重试保存。"
        : "该官方工具正在执行安装、登录或状态检测，暂时无法执行这项操作。请等当前操作完成后再试，或先点取消。";
    case "channel_busy":
      if (context === "channel_remove") {
        return "这个渠道当前还有进行中的对话或任务请求，无法直接删除。请等它们结束或中止后再试，或先到「模型与分流」切换默认模型。";
      }
      return isSettingsSave
        ? "另一项渠道变更或账号切换正在提交中，暂时未能写入这次修改。请稍等 1–2 秒后再重试保存。"
        : "当前模型渠道正在切换账号或调整渠道配置，暂时无法响应。请稍等 1–2 秒后重试。";
    default:
      return null;
  }
}

export function resolveSpecificIpcErrorMessage(
  reason?: IpcErrorReason,
  detail?: string,
  context: CommandErrorContext = "general",
): string | null {
  const safeDetail = sanitizeIpcErrorDetail(detail);
  if (safeDetail) {
    const busyMsg = formatRuntimeBusyDetail(safeDetail, context);
    if (busyMsg) return busyMsg;
    if (/[\u4e00-\u9fff]/.test(safeDetail)) return safeDetail;
  }
  if (isKnownIpcErrorReason(reason)) {
    return formatIpcErrorReason(reason, context);
  }
  return null;
}

export function runControlFallbackErrorText(
  code: ErrorCode | "transport_error",
): string {
  switch (code) {
    case "ipc_busy":
      return "本机服务正忙，消息未发出，请稍候片刻再试。";
    case "ipc_restarting":
      return "本机服务正在启动或恢复，稍后将自动重连，请稍候再试。";
    case "ipc_timeout":
      return "本机服务响应超时，原操作已保留，请稍后重试。";
    case "transport_error":
    case "unavailable":
      return "暂时连不上本机服务，消息未发出，请确认服务正常后重试。";
    case "transport_failed":
      return "外网或所选模型渠道连接失败，消息未发出，请检查网络和固定代理设置后重试。";
    case "request_timeout":
      return "外网或所选模型渠道连接超时，消息未发出，请检查网络或代理设置后重试。";
    case "proxy_unavailable":
      return "固定代理连不上，消息未发出，请检查代理服务是否在线。";
    case "rate_limited":
    case "quota_exhausted":
      return "当前模型渠道请求受限或额度不足，消息未发出，请稍后重试或切换模型。";
    case "denied":
    case "unauthorized":
    case "origin_denied":
      return "当前安全规则不允许这次插话/排队，请等回复结束后再发。";
    case "conflict":
      return "回复状态刚有变化，已同步最新进度，请核对后重试。";
    case "not_found":
      return "对应回复已结束，请直接按普通消息发送。";
    case "bad_request":
      return "消息内容或附件未通过检查，请确认后重试。";
    case "busy":
      return "当前正在切换状态，请稍等片刻后重试。";
    default:
      return "消息暂时未能送达，请稍后重试。";
  }
}

export function shouldRefreshForIpcErrorReason(reason?: IpcErrorReason): boolean {
  return isKnownIpcErrorReason(reason);
}

export function ownerActionFallbackErrorText(
  code: ErrorCode | "transport_error",
  context: "owner_retry" | "owner_resolve" | "head_decision",
): string | null {
  if (context === "head_decision") {
    switch (code) {
      case "conflict":
      case "stale_version":
        return "这张决策卡已处理或项目状态已变更，已为你同步最新进度。";
      case "not_found":
        return "找不到这张组长决策卡，可能已被处理或已关闭。";
      case "bad_request":
        return "请先选择一个候选方案，或填写你的拍板回复后再提交。";
      case "denied":
        return "当前权限或项目状态暂不允许执行此拍板操作，请刷新后核对。";
      case "paused":
        return "所属项目当前已暂停，请先恢复项目后再拍板。";
      default:
        return null;
    }
  }
  if (context === "owner_retry") {
    switch (code) {
      case "conflict":
        return "这条异常升级卡已失效或任务状态已变化，已为你同步最新进度；未切换模型、未重跑任务。";
      case "paused":
        return "所属项目当前已暂停，请先恢复项目后再决定是否重试；未切换模型、未重跑任务。";
      case "denied":
        return "当前安全规则或待核查外部操作阻止了这次重试，请先核查后再操作；未切换模型、未重跑任务。";
      case "not_found":
        return "找不到这条任务记录，可能已被清理或更新；未切换模型、未重跑任务。";
      default:
        return null;
    }
  }
  switch (code) {
    case "conflict":
      return "这张异常工单已关闭或状态已变化，已为你同步最新记录，不需要再操作。";
    case "denied":
      return "这次执行还有未核查结果的外部操作，请先完成核查后再关闭工单。";
    case "not_found":
      return "找不到这张异常工单，可能已被处理或移除。";
    default:
      return null;
  }
}

export function voiceFallbackErrorText(
  code: ErrorCode | "transport_error",
): string | null {
  switch (code) {
    case "unauthorized":
      return "云端语音认证未通过，请核对对应语音控制台的 API 密钥、APP ID 及服务开通状态。";
    case "provider_rejected":
      return "云端语音服务拒绝了本次请求，请检查接口地址、模型/音色名、APP ID 与服务开通状态。";
    case "proxy_unavailable":
      return "指定的固定代理暂时连不上，请检查代理服务或在语音设置中改选不设代理。";
    case "request_timeout":
      return "云端语音请求超时，请检查网络或代理设置后重试。";
    case "transport_failed":
      return "暂时连不上云端语音服务，请检查网络或代理设置后再试。";
    case "rate_limited":
    case "quota_exhausted":
      return "当前云端语音服务请求受限或额度不足，请检查余额或稍后再试。";
    default:
      return null;
  }
}
