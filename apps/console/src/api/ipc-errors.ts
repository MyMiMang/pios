import type { ErrorCode, IpcErrorReason, IpcResult } from "@pios/contracts";
import {
  channelUpdateErrorText, cliSpecificText, formatCliInlineError, formatHostDriverInlineError,
  hindsightErrorText, mapDomainErrorToChinese,
} from "./ipc-domain-errors.ts";
import {
  isKnownIpcErrorReason, ownerActionFallbackErrorText, resolveSpecificIpcErrorMessage,
  runControlFallbackErrorText, sanitizeIpcErrorDetail, shouldRefreshForIpcErrorReason, voiceFallbackErrorText,
} from "./ipc-error-reasons.ts";
import {
  classifyIpcErrorLayer, isLocalIpcErrorCode, isNetworkFailureCode, KNOWN_IPC_ERROR_CODES,
  LOCAL_IPC_ERROR_CODES, mapLocalIpcErrorToChinese, mapRemoteNetworkErrorToChinese,
  normalizeRetryAfterMs, parseRawInvokeError, REMOTE_NETWORK_ERROR_CODES,
  type CommandErrorContext, type ConsoleErrorCode, type IpcErrorLayer, type ParsedInvokeError,
} from "./ipc-transport-errors.ts";
import { permissionErrorText } from "./permissions-format.ts";

export {
  classifyIpcErrorLayer, formatCliInlineError, formatHostDriverInlineError,
  isLocalIpcErrorCode, isNetworkFailureCode, KNOWN_IPC_ERROR_CODES, LOCAL_IPC_ERROR_CODES,
  mapLocalIpcErrorToChinese, mapRemoteNetworkErrorToChinese, normalizeRetryAfterMs,
  parseRawInvokeError, REMOTE_NETWORK_ERROR_CODES,
};
export type { CommandErrorContext, ConsoleErrorCode, IpcErrorLayer, ParsedInvokeError };

const REFRESH_CODES: ReadonlySet<string> = new Set<ErrorCode>(["conflict", "stale_version", "cursor_expired", "busy"]);

export class ConsoleApiError extends Error {
  readonly code: ConsoleErrorCode;
  readonly layer: IpcErrorLayer;
  readonly retryAfterMs?: number | undefined;
  readonly reason?: IpcErrorReason | undefined;
  readonly detail?: string | undefined;
  readonly userMessage: string;
  readonly needsRefresh: boolean;

  constructor(
    code: ConsoleErrorCode,
    context: CommandErrorContext = "general",
    reason?: IpcErrorReason,
    detail?: string,
    retryAfterMs?: number,
  ) {
    const safeReason = isKnownIpcErrorReason(reason) ? reason : undefined;
    const safeDetail = sanitizeIpcErrorDetail(detail);
    const safeRetryAfter = normalizeRetryAfterMs(retryAfterMs);
    const userMessage = mapErrorCodeToChinese(code, context, safeReason, safeDetail);
    super(userMessage);
    this.name = "ConsoleApiError";
    this.code = code;
    this.layer = classifyIpcErrorLayer(code);
    this.retryAfterMs = safeRetryAfter;
    this.reason = safeReason;
    this.detail = safeDetail;
    this.userMessage = userMessage;
    this.needsRefresh = REFRESH_CODES.has(code) || shouldRefreshForIpcErrorReason(safeReason);
  }
}

export function mapErrorCodeToChinese(
  code: ConsoleErrorCode,
  context: CommandErrorContext = "general",
  reason?: IpcErrorReason,
  detail?: string,
): string {
  const specific = resolveSpecificIpcErrorMessage(reason, detail, context);
  if (specific) return specific;
  if (context === "run_control") return runControlFallbackErrorText(code);
  if (code === "ipc_busy" || code === "ipc_restarting" || code === "ipc_timeout") {
    return mapLocalIpcErrorToChinese(code, context) ?? "本机服务正忙，请稍候片刻再试。";
  }
  if (context === "voice") {
    const voiceMsg = voiceFallbackErrorText(code);
    if (voiceMsg) return voiceMsg;
  }
  if (context === "owner_retry" || context === "owner_resolve" || context === "head_decision") {
    const ownerText = ownerActionFallbackErrorText(code, context);
    if (ownerText) return ownerText;
  }
  if (context === "host_driver") {
    if (isLocalIpcErrorCode(code)) {
      return mapLocalIpcErrorToChinese(code, context) ?? "暂时连不上本机服务，请稍候片刻或重启应用后再试。";
    }
    return formatHostDriverInlineError(code as ErrorCode) ?? "独立驱动操作未能完成，请稍后重试。";
  }
  if (context === "cli_manage" && !isLocalIpcErrorCode(code)) {
    const cliText = cliSpecificText(code as ErrorCode);
    if (cliText) return cliText;
  }
  if (context === "permissions") {
    if (isLocalIpcErrorCode(code)) {
      return mapLocalIpcErrorToChinese(code, context) ?? "暂时连不上本机服务，请稍候片刻或重启应用后再试。";
    }
    return permissionErrorText(code);
  }
  if (context === "hindsight" && !isLocalIpcErrorCode(code)) {
    const hsText = hindsightErrorText(code as ErrorCode);
    if (hsText) return hsText;
  }
  if (context === "channel_update") {
    const chText = channelUpdateErrorText(code);
    if (chText) return chText;
  }

  return mapLocalIpcErrorToChinese(code, context)
    ?? mapRemoteNetworkErrorToChinese(code, context)
    ?? mapDomainErrorToChinese(code, context)
    ?? "暂时连不上本机服务，请稍候片刻或重启应用后再试。";
}

export function parseIpcEnvelope<T>(raw: unknown): IpcResult<T> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (obj.ok === true && "value" in obj) {
    return { ok: true, value: obj.value as T };
  }
  if (obj.ok === false && typeof obj.code === "string" && KNOWN_IPC_ERROR_CODES.has(obj.code)) {
    const retryAfterMs = normalizeRetryAfterMs(obj.retryAfterMs);
    const reason = isKnownIpcErrorReason(obj.reason) ? obj.reason : undefined;
    const detail = sanitizeIpcErrorDetail(obj.detail);
    return {
      ok: false,
      code: obj.code as ErrorCode,
      ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
      ...(reason !== undefined ? { reason } : {}),
      ...(detail !== undefined ? { detail } : {}),
    };
  }
  return null;
}

/** The failure code worth pinning on a card; transient IPC / busy / conflict states are excluded. */
export function persistentFailureCode(err: unknown): ErrorCode | null {
  if (!(err instanceof ConsoleApiError)) return null;
  if (
    err.code === "transport_error"
    || err.code === "busy"
    || err.code === "conflict"
    || err.code === "ipc_busy"
    || err.code === "ipc_restarting"
    || err.code === "ipc_timeout"
  ) {
    return null;
  }
  return err.code;
}

export function isConsoleApiError(err: unknown): err is ConsoleApiError {
  return err instanceof ConsoleApiError;
}
