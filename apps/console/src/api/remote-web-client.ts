import { ConsoleApiError, KNOWN_IPC_ERROR_CODES, normalizeRetryAfterMs } from "./ipc-errors.ts";
import type { ConsoleTransport, HostGateStatus } from "./types.ts";

export interface RemoteWebInfo {
  readonly productName: string;
  readonly nodeName: string;
  readonly nodeId: string;
  readonly platform: string;
  readonly authenticated: boolean;
  readonly deviceName: string | null;
}

export interface RemoteWebSession {
  readonly nodeName: string;
  readonly nodeId: string;
  readonly platform: string;
  readonly deviceName: string | null;
  readonly logout: () => Promise<void>;
}

export interface RemotePairResult {
  readonly ok: boolean;
  readonly deviceName?: string | null;
  readonly message?: string;
  readonly rateLimited?: boolean;
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;
export type RemoteInvokeFn = (command: string, args?: Readonly<Record<string, unknown>>) => Promise<unknown>;

const PAIRING_CODE_RE = /^[a-z0-9]{4}-?[a-z0-9]{4}$/i;
const PROBE_TIMEOUT_MS = 4000;

function resolveFetch(fetchImpl?: FetchLike): FetchLike | null {
  if (fetchImpl) return fetchImpl;
  if (typeof globalThis.fetch === "function") {
    return (input, init) => globalThis.fetch(input, init);
  }
  return null;
}

export function normalizePairingCodeInput(raw: string): string {
  const compact = raw.replace(/[^a-z0-9]/gi, "").toUpperCase().slice(0, 8);
  return compact.length > 4 ? `${compact.slice(0, 4)}-${compact.slice(4)}` : compact;
}

export function formatPlatformLabel(platform: string | null | undefined): string {
  const lower = (platform ?? "").trim().toLowerCase();
  if (lower === "darwin" || lower === "macos" || lower === "mac") return "macOS";
  if (lower === "win32" || lower === "windows") return "Windows";
  if (lower === "linux") return "Linux";
  return platform?.trim() || "桌面端";
}

export function guessRemoteDeviceName(ua?: string): string {
  const source = ua ?? (typeof navigator !== "undefined" ? navigator.userAgent : "");
  if (/iPhone/i.test(source)) return "iPhone 浏览器";
  if (/iPad/i.test(source)) return "iPad 浏览器";
  if (/Android/i.test(source)) return "Android 浏览器";
  if (/Macintosh|Mac OS X/i.test(source)) return "Mac 浏览器";
  if (/Windows/i.test(source)) return "Windows 浏览器";
  return "远程浏览器";
}

function parseCodeFromParams(raw: string): { readonly code: string | null; readonly rest: string } {
  const params = new URLSearchParams(raw);
  const candidate = params.get("code")?.trim() ?? "";
  if (!candidate) return { code: null, rest: raw };
  params.delete("code");
  const normalized = PAIRING_CODE_RE.test(candidate) ? normalizePairingCodeInput(candidate) : null;
  return { code: normalized, rest: params.toString() };
}

export function extractInitialPairingCode(
  loc?: { readonly pathname?: string; readonly search?: string; readonly hash?: string },
  historyApi?: { readonly replaceState?: History["replaceState"] },
): string {
  const targetLoc = loc ?? (typeof window !== "undefined" ? window.location : null);
  if (!targetLoc) return "";
  const pathname = targetLoc.pathname ?? "/";
  const rawSearch = targetLoc.search ?? "";
  const rawHash = targetLoc.hash ?? "";

  let found: string | null = null;
  let nextSearch = rawSearch;
  let nextHash = rawHash;

  if (rawSearch.length > 1) {
    const parsed = parseCodeFromParams(rawSearch.slice(1));
    if (parsed.code) {
      found = parsed.code;
      nextSearch = parsed.rest ? `?${parsed.rest}` : "";
    }
  }
  if (!found && rawHash.length > 1) {
    const hashBody = rawHash.startsWith("#?") ? rawHash.slice(2) : rawHash.slice(1);
    const parsed = parseCodeFromParams(hashBody);
    if (parsed.code) {
      found = parsed.code;
      nextHash = parsed.rest ? `#${parsed.rest}` : "";
    }
  }

  if (found) {
    const hist = historyApi ?? (typeof window !== "undefined" ? window.history : null);
    try {
      hist?.replaceState?.(null, "", `${pathname}${nextSearch}${nextHash}`);
    } catch {
      // Ignore restricted history state environments.
    }
  }
  return found ?? "";
}

export async function probeRemoteWebGateway(fetchImpl?: FetchLike): Promise<RemoteWebInfo | null> {
  const fetcher = resolveFetch(fetchImpl);
  if (!fetcher) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
  try {
    const res = await fetcher("/api/remote/info", {
      method: "GET",
      credentials: "same-origin",
      cache: "no-store",
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const raw: unknown = await res.json().catch(() => null);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const rec = raw as Record<string, unknown>;
    if (
      rec.ok !== true
      || typeof rec.nodeName !== "string"
      || typeof rec.nodeId !== "string"
      || typeof rec.platform !== "string"
      || typeof rec.authenticated !== "boolean"
    ) {
      return null;
    }
    return {
      productName: typeof rec.productName === "string" && rec.productName.trim() ? rec.productName : "PiOS",
      nodeName: rec.nodeName,
      nodeId: rec.nodeId,
      platform: rec.platform,
      authenticated: rec.authenticated,
      deviceName: typeof rec.deviceName === "string" ? rec.deviceName : null,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function pairRemoteWebDevice(
  input: { readonly code: string; readonly deviceName?: string },
  fetchImpl?: FetchLike,
): Promise<RemotePairResult> {
  const fetcher = resolveFetch(fetchImpl);
  if (!fetcher) return { ok: false, message: "当前浏览器环境不支持远程配对请求。" };
  const cleanCode = normalizePairingCodeInput(input.code);
  if (!PAIRING_CODE_RE.test(cleanCode)) {
    return { ok: false, message: "请输入桌面端显示的 8 位配对码（例如 ABCD-2345）。" };
  }
  const cleanName = input.deviceName?.trim().slice(0, 48);
  try {
    const res = await fetcher("/api/remote/pair", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        code: cleanCode,
        ...(cleanName ? { deviceName: cleanName } : {}),
      }),
    });
    if (res.status === 200) {
      const data: unknown = await res.json().catch(() => null);
      const rec = data && typeof data === "object" ? (data as Record<string, unknown>) : null;
      const dev = rec?.device && typeof rec.device === "object" ? (rec.device as Record<string, unknown>) : null;
      return { ok: true, deviceName: typeof dev?.name === "string" ? dev.name : cleanName ?? null };
    }
    if (res.status === 401) {
      return { ok: false, message: "配对码错误或已过期，请在桌面端重新生成" };
    }
    if (res.status === 429) {
      return { ok: false, rateLimited: true, message: "尝试次数过多，请 60 秒后重试" };
    }
    if (res.status === 403) {
      return { ok: false, message: "桌面端当前未开放手机网页访问，请在电脑端开启后再试" };
    }
    return { ok: false, message: "配对未能完成，请确认与桌面端网络连通后重试" };
  } catch {
    return { ok: false, message: "暂时连不上桌面端，请检查网络或 Tailscale 状态后重试" };
  }
}

export async function logoutRemoteWebDevice(fetchImpl?: FetchLike): Promise<void> {
  const fetcher = resolveFetch(fetchImpl);
  if (!fetcher) return;
  try {
    await fetcher("/api/remote/logout", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", "X-Pios-Remote": "1" },
      body: "{}",
    });
  } catch {
    // Always allow client-side return to pairing screen even if network drops.
  }
}

export function createRemoteWebInvoke(
  onUnauthorized: () => void,
  fetchImpl?: FetchLike,
): RemoteInvokeFn {
  const fetcher = resolveFetch(fetchImpl);
  return async (command: string, args?: Readonly<Record<string, unknown>>): Promise<unknown> => {
    if (!fetcher) throw new ConsoleApiError("transport_error", "general");
    const cmdPayload = command === "company_command" && args && "command" in args
      ? args.command
      : (args ?? { kind: command });
    const res = await fetcher("/api/remote/command", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", "X-Pios-Remote": "1" },
      body: JSON.stringify({ command: cmdPayload }),
    });
    if (res.status === 401) {
      onUnauthorized();
      throw new ConsoleApiError("unauthorized", "general", undefined, "远程登录已失效，请重新输入配对码连接");
    }
    const raw: unknown = await res.json().catch(() => null);
    const rec = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
    const rawCode = typeof rec?.code === "string" ? rec.code.trim() : "";
    const rawDetail = typeof rec?.detail === "string" ? rec.detail : (typeof rec?.reason === "string" ? rec.reason : undefined);
    const retryAfterMs = normalizeRetryAfterMs(rec?.retryAfterMs ?? rec?.retry_after_ms);
    if (res.status === 403) {
      const code = rawCode && KNOWN_IPC_ERROR_CODES.has(rawCode) ? rawCode : "denied";
      const reason = typeof rec?.reason === "string" ? rec.reason : "该安全配置项仅允许在本机桌面端操作";
      return { ok: false, code, reason, detail: typeof rec?.detail === "string" ? rec.detail : reason };
    }
    if (res.status === 413 || rawCode === "too_large") {
      return {
        ok: false,
        code: "bad_request",
        detail: "单次上传体积超出远程网页通道上限，请压缩后再试或在本机桌面端发送。",
      };
    }
    if (res.status === 400) {
      return { ok: false, code: "bad_request", ...(rawDetail ? { detail: rawDetail } : {}) };
    }
    if (res.status === 429) {
      return {
        ok: false,
        code: "rate_limited",
        ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
        ...(rawDetail ? { detail: rawDetail } : {}),
      };
    }
    if (res.status === 504 || rawCode === "timeout") {
      return { ok: false, code: "ipc_timeout" };
    }
    if (res.status === 503) {
      const code = rawCode === "ipc_busy" || rawCode === "ipc_restarting" ? rawCode : "unavailable";
      return { ok: false, code, ...(retryAfterMs !== undefined ? { retryAfterMs } : {}) };
    }
    if (!res.ok) {
      if (rec && rec.ok === false && rawCode && KNOWN_IPC_ERROR_CODES.has(rawCode)) return raw;
      throw new ConsoleApiError("transport_error", "general");
    }
    return raw;
  };
}

export async function bootstrapRemoteWebHost(
  createTransport: (invokeRaw: RemoteInvokeFn) => ConsoleTransport,
  onUnauthorized?: (info: RemoteWebInfo) => void,
  fetchImpl?: FetchLike,
): Promise<HostGateStatus> {
  const info = await probeRemoteWebGateway(fetchImpl);
  if (!info) return { state: "external" };
  if (!info.authenticated) return { state: "remote_pair", remoteInfo: info };
  let notified = false;
  const triggerUnauthorized = () => {
    if (notified) return;
    notified = true;
    onUnauthorized?.({ ...info, authenticated: false, deviceName: null });
  };
  const transport = createTransport(createRemoteWebInvoke(triggerUnauthorized, fetchImpl));
  const remoteSession: RemoteWebSession = {
    nodeName: info.nodeName,
    nodeId: info.nodeId,
    platform: info.platform,
    deviceName: info.deviceName,
    logout: async () => {
      await logoutRemoteWebDevice(fetchImpl);
      onUnauthorized?.({ ...info, authenticated: false, deviceName: null });
    },
  };
  return { state: "ready", identity: null, transport, remoteSession };
}
