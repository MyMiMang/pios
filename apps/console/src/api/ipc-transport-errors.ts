import type { ErrorCode, IpcErrorReason } from "@pios/contracts";
import { isKnownIpcErrorReason, sanitizeIpcErrorDetail } from "./ipc-error-reasons.ts";

export type ConsoleErrorCode = ErrorCode | "transport_error";

export type IpcErrorLayer = "local_ipc" | "remote_network" | "domain";

export type CommandErrorContext =
  | "general"
  | "message_submit_mission"
  | "runtime_settings"
  | "api_discovery"
  | "api_test"
  | "channel_remove"
  | "channel_update"
  | "cli_manage"
  | "approval"
  | "company_models"
  | "onboarding"
  | "artifact"
  | "tools_policy"
  | "browser_control"
  | "browser_release"
  | "artifact_revise"
  | "learning_rule"
  | "learning_memory"
  | "learning_evolution"
  | "tools_skills"
  | "tools_mcp"
  | "file_import"
  | "artifact_read"
  | "owner_org"
  | "host_driver"
  | "hindsight"
  | "permissions"
  | "workspace_dir"
  | "pi_mcp"
  | "pi_prompts"
  | "owner_retry"
  | "owner_resolve"
  | "run_control"
  | "voice"
  | "head_decision";

const MAX_RETRY_AFTER_MS = 120_000;

/** Compile-time exhaustive set of all contract ErrorCode literals. */
const KNOWN_CODE_MAP: Readonly<Record<ErrorCode, true>> = {
  ipc_busy: true,
  ipc_restarting: true,
  ipc_timeout: true,
  unauthorized: true,
  origin_denied: true,
  bad_request: true,
  not_found: true,
  replay: true,
  denied: true,
  cursor_expired: true,
  stale_version: true,
  unavailable: true,
  identity_mismatch: true,
  forbidden_port: true,
  conflict: true,
  paused: true,
  circuit_open: true,
  busy: true,
  integrity_error: true,
  proxy_unavailable: true,
  provider_rejected: true,
  transport_failed: true,
  request_timeout: true,
  model_unavailable: true,
  route_unavailable: true,
  integrity_mismatch: true,
  unsafe_archive: true,
  not_installed: true,
  unsupported_platform: true,
  login_required: true,
  quota_exhausted: true,
  rate_limited: true,
  confirmation_required: true,
  login_failed: true,
  probe_failed: true,
  cancelled: true,
};

export const KNOWN_IPC_ERROR_CODES: ReadonlySet<string> = new Set<string>(
  Object.keys(KNOWN_CODE_MAP),
);

export const LOCAL_IPC_ERROR_CODES: ReadonlySet<ConsoleErrorCode> = new Set<ConsoleErrorCode>([
  "ipc_busy",
  "ipc_restarting",
  "ipc_timeout",
  "unavailable",
  "transport_error",
]);

export const REMOTE_NETWORK_ERROR_CODES: ReadonlySet<ConsoleErrorCode> = new Set<ConsoleErrorCode>([
  "transport_failed",
  "proxy_unavailable",
  "request_timeout",
  "model_unavailable",
  "route_unavailable",
  "provider_rejected",
]);

export function isLocalIpcErrorCode(code: ConsoleErrorCode | null | undefined): boolean {
  return code != null && LOCAL_IPC_ERROR_CODES.has(code);
}

/** Network-class failures where a fixed proxy is the natural next thing to try. */
export function isNetworkFailureCode(code: ErrorCode | null | undefined): boolean {
  return code === "transport_failed" || code === "request_timeout" || code === "proxy_unavailable";
}

export function classifyIpcErrorLayer(code: ConsoleErrorCode): IpcErrorLayer {
  if (LOCAL_IPC_ERROR_CODES.has(code)) return "local_ipc";
  if (REMOTE_NETWORK_ERROR_CODES.has(code)) return "remote_network";
  return "domain";
}

export function normalizeRetryAfterMs(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return Math.min(Math.round(value), MAX_RETRY_AFTER_MS);
  }
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    const parsed = Number.parseInt(value.trim(), 10);
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.min(parsed, MAX_RETRY_AFTER_MS);
    }
  }
  return undefined;
}

export interface ParsedInvokeError {
  readonly code: ConsoleErrorCode;
  readonly retryAfterMs?: number;
  readonly reason?: IpcErrorReason;
  readonly detail?: string;
}

const COLON_RETRY_RE = /^(ipc_busy|ipc_restarting|ipc_timeout):(\d+)$/;

function parseMappedTransportToken(token: string): ParsedInvokeError | null {
  if (token === "invalid_scope") {
    return { code: "denied", detail: "当前窗口未处于激活状态，请点击应用窗口后再试。" };
  }
  if (token === "too_large") {
    return { code: "bad_request", detail: "单次上传体积超出传输上限，请压缩或拆分后再试。" };
  }
  if (token === "timeout") {
    return { code: "ipc_timeout" };
  }
  return null;
}

function parseRawObjectError(obj: Readonly<Record<string, unknown>>): ParsedInvokeError | null {
  const rawCode = typeof obj.code === "string" ? obj.code.trim() : "";
  if (rawCode && (KNOWN_IPC_ERROR_CODES.has(rawCode) || rawCode === "transport_error")) {
    const retryAfterMs = normalizeRetryAfterMs(obj.retryAfterMs ?? obj.retry_after_ms);
    const reason = isKnownIpcErrorReason(obj.reason) ? obj.reason : undefined;
    const detail = sanitizeIpcErrorDetail(obj.detail);
    return {
      code: rawCode as ConsoleErrorCode,
      ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
      ...(reason !== undefined ? { reason } : {}),
      ...(detail !== undefined ? { detail } : {}),
    };
  }
  return rawCode ? parseMappedTransportToken(rawCode) : null;
}

function parseRawErrorString(raw: string): ParsedInvokeError {
  const trimmed = raw.trim();
  if (!trimmed) return { code: "transport_error" };
  if (trimmed === "transport_error" || KNOWN_IPC_ERROR_CODES.has(trimmed)) {
    return { code: trimmed as ConsoleErrorCode };
  }
  const mapped = parseMappedTransportToken(trimmed);
  if (mapped) return mapped;
  const colonMatch = COLON_RETRY_RE.exec(trimmed);
  if (colonMatch) {
    const retryAfterMs = normalizeRetryAfterMs(colonMatch[2]);
    return {
      code: colonMatch[1] as ErrorCode,
      ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    };
  }
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const fromObj = parseRawObjectError(parsed as Record<string, unknown>);
        if (fromObj) return fromObj;
      }
    } catch {
      // Ignore malformed JSON error strings.
    }
  }
  return { code: "transport_error" };
}

/**
 * Extracts structured Rust/Tauri or HTTP transport errors without collapsing
 * distinct local IPC codes (`ipc_busy`, `ipc_restarting`, `ipc_timeout`, `unavailable`,
 * `identity_mismatch`, etc.) into a generic `transport_error`.
 */
export function parseRawInvokeError(err: unknown): ParsedInvokeError {
  if (typeof err === "string") return parseRawErrorString(err);
  if (err && typeof err === "object" && !Array.isArray(err)) {
    const rec = err as Record<string, unknown>;
    const fromObj = parseRawObjectError(rec);
    if (fromObj) return fromObj;
    if (typeof rec.message === "string") {
      return parseRawErrorString(rec.message);
    }
  }
  return { code: "transport_error" };
}

/** Local IPC layer copy: strictly describes local sidecar/IPC health, never external network/proxy/model channels. */
export function mapLocalIpcErrorToChinese(
  code: ConsoleErrorCode,
  context: CommandErrorContext = "general",
): string | null {
  switch (code) {
    case "ipc_busy":
      return "本机服务正忙，请稍候片刻再试。";
    case "ipc_restarting":
      return "本机服务正在启动或恢复，稍后将自动重连。";
    case "ipc_timeout":
      return "本机服务响应超时，原操作已保留，请稍后重试。";
    case "unavailable":
      if (context === "tools_mcp" || context === "pi_mcp") {
        return "暂时连不上这个扩展服务，请确认命令或服务地址可用且接口协议兼容。";
      }
      if (context === "tools_policy" || context === "browser_control" || context === "browser_release") {
        return "本机尚未配备可用的独立浏览器或桌面引擎，当前不可开启使用。";
      }
      return "暂时连不上本机服务，请稍候片刻或重启应用后再试。";
    case "transport_error":
      return "暂时连不上本机服务，请稍候片刻或重启应用后再试。";
    default:
      return null;
  }
}

/** Remote network and upstream model channel layer copy. */
export function mapRemoteNetworkErrorToChinese(
  code: ConsoleErrorCode,
  context: CommandErrorContext = "general",
): string | null {
  switch (code) {
    case "proxy_unavailable":
      return "固定代理连不上，已拦截直连，请检查代理服务是否在线。";
    case "provider_rejected":
      return context === "api_discovery" || context === "api_test"
        ? "地址填错了、接口不兼容，或服务商拒绝了模型列表请求，请核对地址和协议类型。"
        : "所选模型渠道拒绝了请求或返回的目录无效，请稍后再试。";
    case "model_unavailable":
      return context === "cli_manage"
        ? "已登录，但未在这个账号下找到可用模型。"
        : "所选模型渠道已连通，但未在模型列表里找到指定型号。";
    case "route_unavailable":
      return "当前语音操控模型暂不可用于快慢回路，请在「设置 → 模型与连接 → 对话模型与智能分流」更换模型或恢复「跟随前台对话模型」。";
    case "request_timeout":
      if (context === "tools_mcp") {
        return "连接这个本地扩展超时，请确认扩展服务已经在本机启动运行。";
      }
      return "外网或所选模型渠道连接超时，请检查网络、服务地址或固定代理后再试。";
    case "transport_failed":
      if (context === "tools_mcp") {
        return "连不上这个本地扩展服务，请检查服务是否已启动以及端口和路径是否填写正确。";
      }
      return context === "api_discovery" || context === "api_test"
        ? "连不上这个地址，请检查网址是否填写正确，或本地服务是否已经启动。"
        : "外网或所选模型渠道连接失败，请检查网络和固定代理设置后再试。";
    default:
      return null;
  }
}
