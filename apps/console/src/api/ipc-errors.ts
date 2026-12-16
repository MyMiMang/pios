import type { ErrorCode, IpcResult } from "@pios/contracts";

const KNOWN_CODES: ReadonlySet<string> = new Set<ErrorCode>([
  "unauthorized",
  "origin_denied",
  "bad_request",
  "not_found",
  "replay",
  "denied",
  "cursor_expired",
  "stale_version",
  "unavailable",
  "identity_mismatch",
  "forbidden_port",
  "conflict",
  "paused",
  "circuit_open",
  "busy",
  "integrity_error",
]);

const REFRESH_CODES: ReadonlySet<string> = new Set<ErrorCode>([
  "conflict",
  "stale_version",
  "cursor_expired",
  "busy",
]);

export type CommandErrorContext =
  | "general"
  | "message_submit_mission"
  | "runtime_settings"
  | "approval"
  | "company_models"
  | "onboarding"
  | "artifact";

export class ConsoleApiError extends Error {
  readonly code: ErrorCode | "transport_error";
  readonly userMessage: string;
  readonly needsRefresh: boolean;

  constructor(code: ErrorCode | "transport_error", context: CommandErrorContext = "general") {
    const userMessage = mapErrorCodeToChinese(code, context);
    super(userMessage);
    this.name = "ConsoleApiError";
    this.code = code;
    this.userMessage = userMessage;
    this.needsRefresh = REFRESH_CODES.has(code);
  }
}

export function mapErrorCodeToChinese(
  code: ErrorCode | "transport_error",
  context: CommandErrorContext = "general",
): string {
  if (code === "busy") {
    if (context === "message_submit_mission") {
      return "这个项目已经进入收尾复核，暂时收不进新补充。已帮你刷新最新进度，你可以直接查看结果或另发一条新消息。";
    }
    if (context === "runtime_settings") {
      return "这个渠道正有任务在跑，请先等它干完，或在切账号时选「立刻停下切换」。";
    }
    return "当前正有任务在处理中，请稍候片刻再试。";
  }

  if (code === "conflict") {
    if (context === "approval") {
      return "这张确认卡的状态刚刚变动过，已同步最新进度，请核对后再决定。";
    }
    if (context === "company_models") {
      return "请先等正在运行的任务结束或暂停，再调整公司可用模型范围。";
    }
    if (context === "runtime_settings") {
      return "设置刚刚被更新过，或目标代理仍绑定着账号（请先改绑再删）。已为你同步最新配置。";
    }
    return "当前状态刚刚有新变化，已帮你同步到最新内容，请核对后再操作。";
  }

  switch (code) {
    case "stale_version":
      return "配置或模型选项刚刚更新过，已帮你同步最新状态，请重新确认。";
    case "cursor_expired":
      return "消息进度需要重新对齐，正在为你拉取最新记录。";
    case "not_found":
      return context === "onboarding"
        ? "还没有建立公司，请先完成首次设置。"
        : "找不到这条记录，可能已经被更新或移除。";
    case "denied":
      return "当前安全规则不允许执行这一步，请检查填写的认证方式、权限或限制条件。";
    case "bad_request":
      return "填写的信息格式有误，请检查名称、接口地址、代理格式或必填项后再试。";
    case "forbidden_port":
      return "这个地址使用了受保护端口，请更换其它可用端口。";
    case "paused":
      return "这件事当前处于暂停状态，如需继续请先点恢复。";
    case "circuit_open":
      return "这一步连续失败太多次，已自动停下来保护，请检查模型渠道后再试。";
    case "integrity_error":
      return "文件校验未通过，为保护数据安全已停止读取。";
    case "unauthorized":
    case "origin_denied":
    case "replay":
    case "identity_mismatch":
      return "本机安全连接需要重新核验，请回到桌面应用重试。";
    case "unavailable":
    case "transport_error":
    default:
      return "暂时连不上本机服务或所选模型渠道，请检查网络、代理或桌面服务状态后再试。";
  }
}

export function parseIpcEnvelope<T>(raw: unknown): IpcResult<T> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (obj.ok === true && "value" in obj) {
    return { ok: true, value: obj.value as T };
  }
  if (obj.ok === false && typeof obj.code === "string" && KNOWN_CODES.has(obj.code)) {
    return { ok: false, code: obj.code as ErrorCode };
  }
  return null;
}

export function isConsoleApiError(err: unknown): err is ConsoleApiError {
  return err instanceof ConsoleApiError;
}
