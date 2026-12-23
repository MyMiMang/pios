import type {
  ConsoleSnapshot, InboxMessage, PiSkillView, PromptTemplateView, RoleId, Run,
} from "@pios/contracts";

const CHAT_IMAGE_MIMES: ReadonlySet<string> = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
]);

const CHAT_IMAGE_EXT_RE = /\.(?:png|jpe?g|webp|gif)$/i;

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
};

export function normalizeAudioMime(raw: string): string {
  const base = raw.split(";")[0]?.trim().toLowerCase() ?? "";
  return AUDIO_MIME_EXT[base] ?? "audio/webm";
}

export function isCancelledRun(run: Pick<Run, "state" | "failureKey"> | null | undefined): boolean {
  return Boolean(run && (run.state === "cancelled" || run.failureKey === "cancelled"));
}

export type RunFailureScope = "chat" | "task";

export function formatRunFailureText(
  failureKey: string | null | undefined,
  scope: RunFailureScope = "task",
): string {
  if (scope === "chat") {
    switch (failureKey) {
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
  switch (failureKey) {
    case "cancelled":
      return "这条回复已中途停下。";
    case "empty_response":
      return "模型渠道返回了空白回复，请重试一次；若多次出现，建议换一个模型或渠道。";
    case "context_too_long":
      return "当前对话和附件内容超过了模型上下文上限，请点「翻篇」开启新话题，或减少附带文件后再试。";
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
    case "context_budget_exceeded":
      return "当前对话历史与附件超出该渠道的最大容量限制，请点「翻篇」开新话题或减少大附件后重试。";
    case "incomplete_stream":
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
      return "本地模型工具进程中途意外退出或重启，未能拿到完整回复，请重试一次。";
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
      const code = sanitizeFailureCode(failureKey);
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

function resolveFailureStage(code: string, scope: RunFailureScope = "task"): string {
  if (scope === "chat") {
    switch (code) {
      case "stalled":
      case "run_budget_exceeded":
      case "approval_timeout":
        return "对话超时保护";
      case "read_only_spin":
      case "tool_spin":
      case "tool_error_loop":
        return "对话防空转保护";
      case "unknown_effects":
      case "policy_violation":
      case "restart_interrupted":
      case "circuit_open":
      case "turn_limit":
        return "对话安全保护";
      default:
        break;
    }
  }
  switch (code) {
    case "cli_timeout":
    case "cli_closed":
    case "cli_failed":
    case "cli_request_rejected":
    case "acp_incomplete":
      return "本地模型工具执行";
    case "domain.bad_request":
    case "tool_denied":
    case "role_requires_tools":
      return "工具调用校验";
    case "login_required":
    case "unauthorized":
    case "quota_exhausted":
    case "rate_limited":
    case "model_unavailable":
    case "unsupported_option":
    case "stale_thinking":
      return "模型渠道与鉴权";
    case "proxy_unavailable":
    case "request_timeout":
    case "upstream_unavailable":
    case "transport_failed":
    case "connection_reset":
    case "socket_timeout":
    case "tls_error":
    case "incomplete_stream":
      return "网络与传输通道";
    case "context_too_long":
    case "context_budget_exceeded":
      return "上下文容量检查";
    case "empty_response":
      return "模型响应解析";
    case "cancelled":
      return "手动中止";
    case "stalled":
    case "approval_timeout":
    case "unknown_effects":
    case "policy_violation":
    case "restart_interrupted":
    case "circuit_open":
    case "turn_limit":
    case "read_only_spin":
    case "tool_spin":
    case "tool_error_loop":
    case "run_budget_exceeded":
    case "blocker_scope_request":
    case "blocker_dependency":
    case "blocker_ambiguous_spec":
      return "任务执行监管";
    default:
      return "对话执行";
  }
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
  const mime = file.type.split(";")[0]?.trim().toLowerCase() ?? "";
  return CHAT_IMAGE_MIMES.has(mime) || CHAT_IMAGE_EXT_RE.test(file.name);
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

export function normalizeClipboardFile(file: File, now = Date.now()): File {
  const cleanName = file.name?.trim() ?? "";
  if (cleanName && cleanName !== "." && cleanName !== "..") return file;
  const mime = file.type.split(";")[0]?.trim().toLowerCase() ?? "";
  const imgExt = IMAGE_MIME_TO_EXT[mime];
  const fallbackName = imgExt ? `screenshot-${now}.${imgExt}` : `clipboard-${now}.txt`;
  return new File([file], fallbackName, {
    type: file.type || (imgExt ? mime : "text/plain"),
    lastModified: file.lastModified || now,
  });
}

export function resolveAttachmentFallbackPrompt(counts: {
  readonly imageCount: number;
  readonly fileCount: number;
}): string {
  if (counts.imageCount > 0 && counts.fileCount > 0) return "请查看我发送的图片和附带的文件";
  if (counts.imageCount > 0) return "请查看我发送的图片";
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
