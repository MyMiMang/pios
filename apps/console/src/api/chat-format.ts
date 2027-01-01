import { classifyAttachmentMediaType } from "@pios/contracts";
import type {
  ConsoleSnapshot, InboxMessage, PiSkillView, PromptTemplateView, RoleId, Run,
} from "@pios/contracts";
import { formatContextFailureByScope, type RunFailureScope } from "./context-continuation-format.ts";

export type { RunFailureScope };

const AUDIO_MIME_EXT: Readonly<Record<string, string>> = {
  "audio/mp4": "audio/mp4",
  "audio/x-m4a": "audio/x-m4a",
  "audio/m4a": "audio/m4a",
  "audio/webm": "audio/webm",
  "audio/ogg": "audio/ogg",
  "audio/wav": "audio/wav",
  "audio/x-wav": "audio/wav",
  "audio/mpeg": "audio/mpeg",
  "audio/mp3": "audio/mpeg",
  "audio/aac": "audio/aac",
  "audio/flac": "audio/flac",
};

const IMAGE_MIME_TO_EXT: Readonly<Record<string, string>> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/tiff": "tiff",
  "image/heic": "heic",
  "image/heif": "heif",
  "image/bmp": "bmp",
  "image/avif": "avif",
};

export function normalizeAudioMime(raw: string): string {
  const base = raw.split(";")[0]?.trim().toLowerCase() ?? "";
  return AUDIO_MIME_EXT[base] ?? "audio/webm";
}

export function isCancelledRun(run: Pick<Run, "state" | "failureKey"> | null | undefined): boolean {
  return Boolean(run && (run.state === "cancelled" || run.failureKey === "cancelled"));
}

export function formatRunFailureText(
  failureKey: string | null | undefined,
  scope: RunFailureScope = "task",
): string {
  const key = failureKey?.trim() || null;
  const contextScoped = formatContextFailureByScope(key, scope);
  if (contextScoped !== null) return contextScoped;
  if (scope === "chat") {
    switch (key) {
      case "stalled":
        return "本次回复长时间没有响应（或期间电脑休眠中断），已自动停下，请重试一次。";
      case "read_only_spin":
        return "本次处理反复翻看文件未推进结果，已自动停下，请补充方向或重试。";
      case "tool_spin":
        return "本次处理陷入重复操作未产生进展，已自动停下，请换种说法或拆分任务再试。";
      case "tool_error_loop":
        return "本次连续多次工具执行均失败，已自动停下，请检查条件或重试。";
      case "run_budget_exceeded":
        return "本次单轮处理持续已超过 20 分钟仍未结束，已自动停下避免继续空耗，请拆小任务后再继续。";
      case "approval_timeout":
        return "等待确认时间过长，本次操作已自动取消，请重新发起。";
      case "circuit_open":
        return "连续多次遇到相同故障，已自动停下避免重复尝试，请换个模型或检查渠道状态。";
      default:
        break;
    }
  }
  switch (key) {
    case "cancelled":
      return "这条回复已中途停下。";
    case "empty_response":
      return "模型渠道返回了空白回复，请重试一次；若多次出现，建议换一个模型或渠道。";
    case "quota_exhausted":
      return "当前账号或渠道额度已用完，请前往「设置 › 模型与连接」补充备用账号或切换模型后再试。";
    case "rate_limited":
      return "当前模型渠道触发了频率限制，请稍等片刻再试，或前往「设置 › 模型与连接」切换渠道。";
    case "login_required":
      return "当前模型工具尚未登录或授权已过期，请前往「设置 › 模型与连接」重新登录后再试。";
    case "unauthorized":
      return "当前模型渠道认证未通过（密钥无效或无权访问），请前往「设置 › 模型与连接」核对配置。";
    case "unsupported_option":
      return "当前所选模型不支持本次思考深度或响应加速选项，请点左下角调整选项后再发送。";
    case "stale_thinking":
      return "思考模式配置刚刚变更，请重新确认左下角的模型与思考深度后再发送。";
    case "model_unavailable":
      return "当前所选模型暂不可用或未在渠道中开放，请点左下角切换其他已启用模型后再试。";
    case "unknown_channel":
    case "channel_unavailable":
      return "当前所选模型对应的渠道暂时找不到（可能刚被移除、重命名或正在同步配置）。请稍等几秒再发一次；若仍失败，请从输入框下方重新选择模型，或前往「设置 › 模型与连接」确认渠道状态。";
    case "wrong_channel":
    case "wrong_provider":
    case "immutable_channel":
    case "invalid_channel":
      return "当前模型与渠道配置不匹配（渠道信息可能刚调整过），请点左下角重新选择模型，或前往「设置 › 模型与连接」核对渠道配置后再试。";
    case "unknown_account":
    case "unknown_account_in_channel":
      return "当前渠道绑定的账号已不存在或刚被移除，请前往「设置 › 模型与连接」重新选择或添加账号后再试。";
    case "account_unavailable":
      return "当前模型渠道下暂时没有可用账号（可能尚未配置、未登录或均在冷却中），请前往「设置 › 模型与连接」检查账号状态、补充备用账号，或点左下角切换其他模型后再试。";
    case "account_switching":
      return "当前模型渠道正在切换账号或同步登录状态，本次请求未能启动。请稍等 1–2 秒后重试；若持续无法恢复，请前往「设置 › 模型与连接」查看该渠道账号状态。";
    case "switch_pending":
      return "另一项模型配置保存或账号切换正在提交中，本次请求暂未发出。请稍等 1–2 秒后重试一次。";
    case "channel_busy":
      return "当前模型渠道正在切换账号或调整渠道配置，本次请求未能启动。请稍等 1–2 秒后重试；如需更换模型，也可直接从输入框下方切换。";
    case "cli_busy":
      return "该官方模型工具正在执行安装、登录或状态检测，暂时无法响应对话。请等当前操作完成后再试，或前往「设置 › 模型与连接」查看进度或取消。";
    case "stale_settings":
    case "stale_account":
    case "stale_cli":
    case "runtime_settings_changed_retry":
    case "permission_mode_changed_retry":
      return "模型渠道或账号设置刚刚有变动，本次启动未能对齐最新配置。请再发一次；若仍失败，请从输入框下方重新确认模型后再试。";
    case "unknown_model":
    case "invalid_model":
    case "unexpected_model":
      return "当前指定的模型在渠道目录中找不到或已下线，请点左下角重新选择已启用的模型，或前往「设置 › 模型与连接」刷新模型列表后再试。";
    case "tools_unavailable":
      return "当前所选模型或渠道不支持调用工具，无法完成本次需要操作工具的请求，请点左下角切换到支持工具的模型后再试。";
    case "cancellation_unavailable":
      return "当前所选模型渠道不支持安全中断能力，暂时无法用于本次执行，请点左下角切换其他可用模型或渠道后再试。";
    case "unsupported_fast":
      return "当前模型未启用响应加速，或上游服务拒绝了加速参数（service_tier / priority）。请关闭左下角「⚡ 响应加速」后重试，或在「设置 › 模型与连接」核对该模型的加速声明。";
    case "unsupported_level":
    case "option_not_applied":
    case "variant_conflict":
    case "missing_variant":
    case "missing_variants":
      return "当前所选模型不支持本次选择的思考深度或加速档位（配置可能刚刷新），请点左下角重新确认模型与思考档位后再发送。";
    case "images_unavailable":
      return "当前所选模型不支持识别图片，请点左下角切换到支持看图的模型，或去掉图片后重新发送。";
    case "invalid_access_key":
    case "invalid_auth":
      return "当前模型渠道的访问密钥或认证方式配置无效，请前往「设置 › 模型与连接」核对密钥和认证设置后再试。";
    case "missing_endpoint":
    case "invalid_endpoint":
    case "invalid_catalog":
    case "bad_catalog":
      return "当前模型渠道的服务地址或模型目录配置异常，请前往「设置 › 模型与连接」核对地址并刷新模型列表后再试。";
    case "wrong_egress":
    case "proxy_isolation_unavailable":
      return "当前账号的固定代理或出口隔离配置异常，请前往「设置 › 模型与连接」检查该账号的代理设置后再试。";
    case "not_installed":
    case "unknown_cli":
      return "当前所选模型依赖的本地工具尚未安装或未就绪，请前往「设置 › 模型与连接」安装后再试，或点左下角改选其他模型。";
    case "unsupported_platform":
      return "当前电脑系统暂不支持该本地模型工具，请点左下角改选其他可用模型或在线渠道。";
    case "private_login_required":
      return "当前渠道需要使用官方账号完成登录授权，请前往「设置 › 模型与连接」登录后再试。";
    case "login_failed":
      return "模型工具官方授权登录未能完成，请前往「设置 › 模型与连接」重新登录，并检查网络或固定代理设置。";
    case "probe_failed":
      return "暂时无法核实当前模型渠道的连接或可用模型状态，请稍后重试，或前往「设置 › 模型与连接」刷新检测。";
    case "provider_rejected":
      return "上游模型渠道拒绝了本次请求或返回格式异常，请稍后重试；若多次出现，建议点左下角切换其他模型或核对渠道配置。";
    case "response_too_large":
      return "模型单次返回的内容超出了安全上限，已自动中止，请缩小问题范围或分步提问后再试。";
    case "closing":
    case "runtime_closed":
      return "本机服务正在重启或收尾，本次回复未能启动。请稍等几秒待服务恢复后重新发送。";
    case "proxy_unavailable":
      return "指定的固定出口代理连不上，请前往「设置 › 模型与连接 › 固定代理」检查代理状态或改选直连。";
    case "request_timeout":
      return "等待模型服务响应超时，请检查网络连接或固定代理设置后重试。";
    case "upstream_unavailable":
      return "上游模型服务暂时不可用，请稍后重试或切换其他可用渠道。";
    case "transport_failed":
      return "连接模型渠道时网络中断，请检查本机网络或固定代理设置后再试。";
    case "acp_incomplete":
      return "本地模型工具会话中途异常结束，未拿到完整回复，请重试或前往「设置 › 模型与连接」检测状态。";
    case "execution_failed":
      return "本次处理在执行阶段发生异常中断，请重试一次或调整指令后再试。";
    case "role_requires_tools":
      return "当前所选模型不支持调用工具，无法完成需要操作文件或网页的任务，请改选支持工具的模型后再试。";
    case "connection_reset":
      return "连接被中转站或网络中途重置断开，建议重试或检查中转站/固定代理稳定性。";
    case "socket_timeout":
      return "连接模型服务超时未响应，建议检查网络或固定代理后重试。";
    case "tls_error":
      return "安全证书校验未通过，为保护凭据已中止连接，请核对接口地址与本机网络/代理配置。";
    case "incomplete_stream":
    case "incomplete_response":
      return "模型回复在传输途中意外截断，未拿到完整内容，请重试一次。";
    case "turn_limit":
      return "本轮连续执行步骤达到安全上限，已自动停下，请把任务拆小或补充说明后继续。";
    case "stalled":
      return "该成员长时间未上报进展，系统已自动隔离并交由直属上级接手处理。";
    case "approval_timeout":
      return "等待确认时间过长，系统已提醒上级跟进，请在待处理卡片查看是否继续。";
    case "unknown_effects":
      return "中断前已有外部操作尚未确认结果，为安全起见已暂停，请核对实际结果后再决定继续或取消。";
    case "policy_violation":
      return "触发安全或复核规范保护，已停下本次执行并记录异常，请查看详情后调整。";
    case "restart_interrupted":
      return "上次软件重启打断了正在进行的任务，系统已保留现场并记录待核查工单。";
    case "circuit_open":
      return "连续多次遇到相同故障，已触发熔断停止重复尝试，交由上级换人或调整方案处理。";
    case "missing_delivery":
      return "该成员结束本轮处理但尚未提交正式交付，系统已安排自愈或交由组长跟进。";
    case "self_heal_exhausted":
      return "自动自愈已达上限仍未恢复，需你拍板决定下一步处理方式。";
    case "read_only_spin":
      return "该成员连续多步反复翻看文件未推进改动，系统已自动刹车并交由直属组长介入诊断。";
    case "tool_spin":
      return "该成员反复重复相同操作且未产生进展，系统已自动刹车并交由上级介入处理。";
    case "tool_error_loop":
      return "该成员连续多次工具执行均失败，疑似陷入死循环，系统已自动暂停并通知上级核查。";
    case "run_budget_exceeded":
      return "该成员单次持续执行超过 20 分钟仍未交稿，系统已自动暂停并通知组长核查进展，避免继续空耗额度。";
    case "blocker_scope_request":
      return "该成员遇到配套文件边界限制，已主动向直属组长申请临时扩权或协调。";
    case "blocker_dependency":
      return "该成员遇到前置依赖阻塞，已上报直属组长协调处理。";
    case "blocker_ambiguous_spec":
      return "该成员发现任务需求细节有歧义，已向直属组长求助澄清。";
    case "cli_timeout":
      return "本地模型工具思考或等待响应超时，请稍后重试；若正在使用极高思考，可适当调低思考深度后再试。";
    case "cli_closed":
    case "cli_failed":
    case "cli_disconnected":
    case "cli_aborted":
    case "claude_failed":
      return "本地模型工具进程中途意外退出或重启，未能拿到完整回复，请重试一次。";
    case "acp_bridge_unavailable":
    case "bad_acp_version":
    case "wrong_acp_session":
      return "本地模型工具连接会话不兼容或已失效，请重试一次；若多次出现，请前往「设置 › 模型与连接」检测工具状态。";
    case "cli_request_rejected":
      return "本地模型工具拒绝了本次请求，请检查模型配置或稍后重试。";
    case "domain.bad_request":
      return "本轮工具调用参数未通过校验导致中断，请重试或换一种方式补充说明。";
    case "tool_denied":
      return "模型尝试调用未授权的工具被安全策略拦截，请重试一次。";
    case "protected_path":
    case "outside_workspace":
      return "本次工具操作触碰了受保护路径或目录边界被拦截，请调整路径或说明后再试。";
    case "invalid_command":
    case "invalid_argument":
    case "file_too_large":
    case "tools.bad_request":
    case "tools.denied":
      return "本次本地工具调用参数或执行受限未能完成，可重试或调整操作范围后再试。";
    case "unexpected_host_failure":
      return "本地执行过程遇到未预期异常，系统已记录自我诊断信息，请查看详情或重试。";
    default: {
      if (scope === "chat") {
        return "本次回复未能顺利完成，未能拿到有效结果。请先确认上一条请求是否已办完；若连续出现，可从输入框下方切换其他模型，或展开下方「查看诊断详情」查看具体原因。";
      }
      const code = sanitizeFailureCode(key);
      return code && code !== "unknown"
        ? `执行过程中发生未分类异常（${code}），请查看任务状态或重试。`
        : "本次执行未能拿到完整结果，请重试或检查任务与渠道状态后再试。";
    }
  }
}

export interface RunDiagnosticSummary {
  readonly stage: string;
  readonly code: string;
  readonly headline: string;
  readonly copyText: string;
}

const SAFE_FAILURE_CODE_RE = /^[a-z0-9._-]{1,48}$/i;
const SAFE_TIME_RE = /^[\d:./\-\sT+Z]{1,32}$/;
const SAFE_RUN_ID_RE = /^[a-z0-9_-]{4,64}$/i;
const SECRET_PREFIX_RE = /^(?:sk|pk|ghp|gho|ghu|xox|eyJ|AIza)[-_A-Za-z0-9]{8,}$/;
const SENSITIVE_INLINE_RE = /(?:Bearer\s+\S+|(?:sk|pk|ghp|gho|ghu|xox|eyJ|AIza)[-_A-Za-z0-9]{8,}|(?:\/[^\s/]+){2,}|~\/[^\s]+|[A-Za-z]:\\[^\s]+|(?:token|secret|password|apikey|api_key)\s*[=:]\s*\S+)/gi;

function sanitizeFailureCode(raw: string | null | undefined): string {
  const trimmed = raw?.trim() ?? "";
  if (!trimmed || SECRET_PREFIX_RE.test(trimmed)) return "unknown";
  return SAFE_FAILURE_CODE_RE.test(trimmed) ? trimmed : "unknown";
}

const CHAT_TIMEOUT_STAGES: ReadonlySet<string> = new Set(["stalled", "run_budget_exceeded", "approval_timeout"]);
const CHAT_SPIN_STAGES: ReadonlySet<string> = new Set(["read_only_spin", "tool_spin", "tool_error_loop"]);
const CHAT_SAFETY_STAGES: ReadonlySet<string> = new Set([
  "unknown_effects", "policy_violation", "restart_interrupted", "circuit_open", "turn_limit",
]);
const CLI_STAGES: ReadonlySet<string> = new Set([
  "cli_timeout", "cli_closed", "cli_failed", "cli_disconnected", "cli_aborted", "claude_failed",
  "cli_request_rejected", "acp_incomplete", "acp_bridge_unavailable", "bad_acp_version",
  "wrong_acp_session", "not_installed", "unknown_cli", "unsupported_platform", "cli_busy", "stale_cli",
]);
const TOOL_STAGES: ReadonlySet<string> = new Set([
  "domain.bad_request", "tool_denied", "role_requires_tools", "protected_path", "outside_workspace",
  "invalid_command", "invalid_argument", "file_too_large", "tools.bad_request", "tools.denied",
]);
const CHANNEL_AUTH_STAGES: ReadonlySet<string> = new Set([
  "login_required", "private_login_required", "login_failed", "probe_failed", "unauthorized",
  "quota_exhausted", "rate_limited", "model_unavailable", "unknown_model", "invalid_model",
  "unexpected_model", "unsupported_option", "unsupported_fast", "unsupported_level", "option_not_applied",
  "variant_conflict", "missing_variant", "missing_variants", "stale_thinking", "images_unavailable",
  "unknown_channel", "channel_unavailable", "wrong_channel", "wrong_provider", "immutable_channel",
  "invalid_channel", "unknown_account", "unknown_account_in_channel", "account_unavailable",
  "account_switching", "channel_busy", "switch_pending", "stale_settings", "stale_account",
  "runtime_settings_changed_retry", "permission_mode_changed_retry", "tools_unavailable",
  "cancellation_unavailable", "invalid_access_key", "invalid_auth", "missing_endpoint",
  "invalid_endpoint", "invalid_catalog", "bad_catalog", "wrong_egress",
]);
const NETWORK_STAGES: ReadonlySet<string> = new Set([
  "proxy_unavailable", "proxy_isolation_unavailable", "request_timeout", "upstream_unavailable",
  "provider_rejected", "transport_failed", "connection_reset", "socket_timeout", "tls_error",
  "incomplete_stream", "incomplete_response",
]);
const CONTEXT_STAGES: ReadonlySet<string> = new Set([
  "context_too_long", "context_budget_exceeded", "request_too_large", "response_too_large",
]);
const SUPERVISION_STAGES: ReadonlySet<string> = new Set([
  "stalled", "approval_timeout", "unknown_effects", "policy_violation", "restart_interrupted",
  "circuit_open", "turn_limit", "read_only_spin", "tool_spin", "tool_error_loop",
  "run_budget_exceeded", "blocker_scope_request", "blocker_dependency", "blocker_ambiguous_spec",
  "missing_delivery", "self_heal_exhausted",
]);

function resolveFailureStage(code: string, scope: RunFailureScope = "task"): string {
  if (scope === "chat") {
    if (CHAT_TIMEOUT_STAGES.has(code)) return "对话超时保护";
    if (CHAT_SPIN_STAGES.has(code)) return "对话防空转保护";
    if (CHAT_SAFETY_STAGES.has(code)) return "对话安全保护";
  }
  if (CLI_STAGES.has(code)) return "本地模型工具执行";
  if (TOOL_STAGES.has(code)) return "工具调用校验";
  if (CHANNEL_AUTH_STAGES.has(code)) return "模型渠道与鉴权";
  if (NETWORK_STAGES.has(code)) return "网络与传输通道";
  if (CONTEXT_STAGES.has(code)) return "上下文容量检查";
  if (code === "empty_response") return "模型响应解析";
  if (code === "cancelled") return "手动中止";
  if (SUPERVISION_STAGES.has(code)) return "任务执行监管";
  return scope === "task" ? "任务执行" : "对话执行";
}

function sanitizeLabelField(raw: string | null | undefined, maxLen: number): string | null {
  const cleaned = (raw ?? "")
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(SENSITIVE_INLINE_RE, "[已脱敏]")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return null;
  return cleaned.slice(0, maxLen);
}

function sanitizeTimeField(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim() ?? "";
  return trimmed && SAFE_TIME_RE.test(trimmed) ? trimmed : null;
}

function sanitizeRunIdField(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim() ?? "";
  if (!trimmed || SECRET_PREFIX_RE.test(trimmed) || !SAFE_RUN_ID_RE.test(trimmed)) return null;
  return trimmed.slice(0, 16);
}

export function buildRunDiagnosticSummary(input: {
  readonly failureKey?: string | null;
  readonly modelLabel?: string | null;
  readonly time?: string | null;
  readonly runId?: string | null;
  readonly scope?: RunFailureScope;
}): RunDiagnosticSummary {
  const scope = input.scope ?? "task";
  const code = sanitizeFailureCode(input.failureKey);
  const stage = resolveFailureStage(code, scope);
  const headline = formatRunFailureText(code === "unknown" ? null : code, scope);
  const model = sanitizeLabelField(input.modelLabel, 64);
  const time = sanitizeTimeField(input.time);
  const shortRunId = sanitizeRunIdField(input.runId);
  const lines = [
    "PiOS 诊断摘要",
    `阶段：${stage}`,
    `失败代码：${code}`,
    `说明：${headline}`,
    ...(model ? [`模型：${model}`] : []),
    ...(time ? [`时间：${time}`] : []),
    ...(shortRunId ? [`记录：${shortRunId}`] : []),
  ];
  return {
    stage,
    code,
    headline,
    copyText: lines.join("\n"),
  };
}

export function resolveMessageOwnerRoleId(
  msg: Pick<InboxMessage, "executiveRoleVersionId">,
  snapshot: Pick<ConsoleSnapshot, "executive" | "departments" | "roleVersionOwners">,
): RoleId | null {
  const fromMap = snapshot.roleVersionOwners?.[msg.executiveRoleVersionId];
  if (fromMap) return fromMap;
  if (msg.executiveRoleVersionId === snapshot.executive.profileHead) {
    return snapshot.executive.id;
  }
  for (const dept of snapshot.departments) {
    if (dept.head.profileHead === msg.executiveRoleVersionId) return dept.head.id;
    for (const sp of dept.specialists) {
      if (sp.profileHead === msg.executiveRoleVersionId) return sp.id;
    }
  }
  return null;
}

export function isDirectDepartmentMessage(
  msg: Pick<InboxMessage, "executiveRoleVersionId">,
  snapshot: Pick<ConsoleSnapshot, "executive" | "departments" | "roleVersionOwners">,
): boolean {
  const owner = resolveMessageOwnerRoleId(msg, snapshot);
  return owner !== null && owner !== snapshot.executive.id;
}

export function isImageUploadFile(file: Pick<File, "name" | "type">): boolean {
  return classifyAttachmentMediaType(file.type, file.name) === "image";
}

export function isVideoUploadFile(file: Pick<File, "name" | "type">): boolean {
  return classifyAttachmentMediaType(file.type, file.name) === "video";
}

export function splitDroppedFiles(files: readonly File[]): {
  readonly images: readonly File[];
  readonly documents: readonly File[];
} {
  const images: File[] = [];
  const documents: File[] = [];
  for (const file of files) {
    if (isImageUploadFile(file)) images.push(file);
    else documents.push(file);
  }
  return { images, documents };
}

function isSafeClipboardFileName(name: string): boolean {
  if (!name || name === "." || name === ".." || name.startsWith(".")) return false;
  if (/[\\/\u0000-\u001f\u202a-\u202e\u2066-\u2069／＼]/.test(name)) return false;
  return true;
}

export function normalizeClipboardFile(file: File, now = Date.now(), index?: number): File {
  const cleanName = file.name?.trim() ?? "";
  if (isSafeClipboardFileName(cleanName)) return file;
  const mime = file.type.split(";")[0]?.trim().toLowerCase() ?? "";
  const imgExt = IMAGE_MIME_TO_EXT[mime];
  const suffix = index !== undefined && index > 0 ? `-${index}` : "";
  const fallbackName = imgExt ? `screenshot-${now}${suffix}.${imgExt}` : `clipboard-${now}${suffix}.txt`;
  return new File([file], fallbackName, {
    type: file.type || (imgExt ? mime : "text/plain"),
    lastModified: file.lastModified || now,
  });
}

export function resolveAttachmentFallbackPrompt(counts: {
  readonly imageCount: number;
  readonly fileCount: number;
  readonly videoCount?: number;
}): string {
  const img = counts.imageCount > 0;
  const vid = (counts.videoCount ?? 0) > 0;
  const doc = counts.fileCount > 0;
  if (img && vid && doc) return "请查看我发送的图片、视频和附带的文件";
  if (img && vid) return "请查看我发送的图片和视频";
  if (vid && doc) return "请查看我发送的视频和附带的文件";
  if (vid) return "请查看我发送的视频";
  if (img && doc) return "请查看我发送的图片和附带的文件";
  if (img) return "请查看我发送的图片";
  return "请查看我附带的文件";
}

export interface SlashCommandItem {
  readonly id: string;
  readonly kind: "skill" | "prompt";
  readonly insertText: string;
  readonly label: string;
  readonly description: string;
  readonly hint?: string;
}

export interface SlashQueryRange {
  readonly start: number;
  readonly end: number;
  readonly query: string;
}

export function buildSlashCandidates(
  skills: readonly PiSkillView[],
  prompts: readonly PromptTemplateView[],
): readonly SlashCommandItem[] {
  const items: SlashCommandItem[] = [];
  for (const sk of skills) {
    items.push({
      id: `skill:${sk.name}`,
      kind: "skill",
      insertText: `/skill:${sk.name} `,
      label: `/skill:${sk.name}`,
      description: sk.description || "调用该技能完成任务",
    });
  }
  for (const pt of prompts) {
    items.push({
      id: `prompt:${pt.name}`,
      kind: "prompt",
      insertText: `/${pt.name} `,
      label: `/${pt.name}`,
      description: pt.description || "展开该提示词模板",
      ...(pt.argumentHint ? { hint: pt.argumentHint } : {}),
    });
  }
  return items;
}

export function detectSlashQuery(text: string, caret: number): SlashQueryRange | null {
  const pos = Math.max(0, Math.min(caret, text.length));
  const before = text.slice(0, pos);
  const match = /(?:^|\s)(\/[^\s]*)$/.exec(before);
  if (!match) return null;
  const token = match[1]!;
  const start = pos - token.length;
  return { start, end: pos, query: token.slice(1) };
}

export function filterSlashCandidates(
  items: readonly SlashCommandItem[],
  query: string,
): readonly SlashCommandItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return items.slice(0, 16);
  const scored: { readonly item: SlashCommandItem; readonly rank: number }[] = [];
  for (const item of items) {
    const labelNoSlash = item.label.slice(1).toLowerCase();
    const shortName = item.kind === "skill" ? labelNoSlash.replace(/^skill:/, "") : labelNoSlash;
    const desc = item.description.toLowerCase();
    if (labelNoSlash.startsWith(q) || shortName.startsWith(q)) {
      scored.push({ item, rank: 0 });
    } else if (labelNoSlash.includes(q) || shortName.includes(q)) {
      scored.push({ item, rank: 1 });
    } else if (desc.includes(q)) {
      scored.push({ item, rank: 2 });
    }
  }
  return scored
    .sort((a, b) => a.rank - b.rank || a.item.label.localeCompare(b.item.label))
    .slice(0, 16)
    .map(s => s.item);
}

export function applySlashSelection(
  text: string,
  range: Pick<SlashQueryRange, "start" | "end">,
  item: SlashCommandItem,
): { readonly nextText: string; readonly nextCaret: number } {
  const before = text.slice(0, range.start);
  const after = text.slice(range.end);
  const insert = after.startsWith(" ") && item.insertText.endsWith(" ")
    ? item.insertText.slice(0, -1)
    : item.insertText;
  const nextText = `${before}${insert}${after}`;
  return { nextText, nextCaret: before.length + insert.length };
}

const PROACTIVE_ACK_WARN_RE = /^(?:无法确认电脑|提醒时间已经过去|前台模型暂不可用|未取得创建任务的成功回执|权限不足，无法|操作已中止|操作已取消|执行失败)|(?:^|[；;\n])(?:前面的步骤已有结果；)?(?:剩余步骤未继续|本机动作未执行|未设置提醒|未创建任务)/u;

export function classifyProactiveAckTone(text: string): "ok" | "warn" {
  const trimmed = text.trim();
  if (!trimmed) return "ok";
  return PROACTIVE_ACK_WARN_RE.test(trimmed) ? "warn" : "ok";
}
