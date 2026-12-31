import type { LocalAsrModelId, VoiceLocalLocale, VoiceModeScope, WakeWordPhrase } from "@pios/contracts";

type TauriInvokeFn = (command: string, args?: Readonly<Record<string, unknown>>) => Promise<unknown>;
type TauriEventUnlisten = () => void;
type TauriEventListenFn = (
  event: string,
  handler: (event: { readonly payload: unknown }) => void,
) => Promise<TauriEventUnlisten>;

export type VoiceLocalEngine = "local_streaming" | "local_onnx";

export interface VoiceWakeProbeReply {
  readonly available: boolean;
  readonly reason: string | null;
}

export interface VoiceWakePushReply {
  readonly detected: boolean;
  readonly phrase: string | null;
}

export interface VoiceHotkeyReply {
  readonly enabled: boolean;
  readonly shortcut: string;
  readonly error?: string | null;
}

export interface VoiceLocalProbeReply {
  readonly available: boolean;
  readonly reason: string | null;
}

export interface VoiceLocalCaptureReply {
  readonly captureId: string;
}

export interface VoiceLocalPushReply {
  readonly ackedSeq: number;
  readonly partial: string | null;
  readonly final: string | null;
  readonly done: boolean;
}

export interface VoiceLocalAck {
  readonly ok: true;
}

interface BridgeLinkElement {
  href: string;
  download: string;
  click(): void;
  remove(): void;
}

interface BridgeDocument {
  createElement(tag: "a"): BridgeLinkElement;
  readonly body: { appendChild(node: BridgeLinkElement): unknown };
}

interface BridgeWindow {
  readonly __TAURI__?: {
    readonly core?: { readonly invoke?: TauriInvokeFn };
    readonly event?: { readonly listen?: TauriEventListenFn };
  };
  readonly __TAURI_INTERNALS__?: { readonly invoke?: TauriInvokeFn };
  readonly open?: (url?: string, target?: string, features?: string) => unknown;
  readonly setTimeout: (fn: () => void, ms: number) => unknown;
}

interface BridgeGlobal {
  readonly window?: BridgeWindow;
  readonly document?: BridgeDocument;
}

export interface SaveFileOutcome {
  readonly saved: boolean;
  readonly cancelled: boolean;
  readonly path?: string;
}

const MIME_EXT_MAP: Readonly<Record<string, string>> = {
  "text/markdown": ".md",
  "text/x-markdown": ".md",
  "text/plain": ".txt",
  "application/json": ".json",
  "text/csv": ".csv",
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/jpg": ".jpg",
  "image/webp": ".webp",
  "image/gif": ".gif",
  "application/pdf": ".pdf",
  "application/zip": ".zip",
  "application/x-zip-compressed": ".zip",
  "text/html": ".html",
};

const EXT_ALIASES: Readonly<Record<string, readonly string[]>> = {
  ".md": [".md", ".markdown"],
  ".jpg": [".jpg", ".jpeg"],
  ".html": [".html", ".htm"],
};

function getGlobal(): BridgeGlobal {
  return globalThis as unknown as BridgeGlobal;
}

function getTauriInvoke(): TauriInvokeFn | undefined {
  const win = getGlobal().window;
  if (!win) return undefined;
  const core = win.__TAURI__?.core?.invoke;
  if (typeof core === "function") return core;
  const internals = win.__TAURI_INTERNALS__?.invoke;
  return typeof internals === "function" ? internals : undefined;
}

export function hasNativeShell(): boolean {
  return typeof getTauriInvoke() === "function";
}

function normalizeHttpUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 4096 || /[\s\u0000-\u001f\u007f]/.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (parsed.username || parsed.password || !parsed.hostname) return null;
    return parsed.href;
  } catch {
    return null;
  }
}

export async function openExternalUrl(url: string): Promise<boolean> {
  const safe = normalizeHttpUrl(url);
  if (!safe) return false;
  const invoke = getTauriInvoke();
  if (invoke) {
    try {
      await invoke("open_external_url", { url: safe });
      return true;
    } catch {
      return false;
    }
  }
  const win = getGlobal().window;
  if (win && typeof win.open === "function") {
    try {
      win.open(safe, "_blank", "noopener,noreferrer");
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

export async function pickNativeDirectory(): Promise<string | null> {
  const invoke = getTauriInvoke();
  if (!invoke) return null;
  try {
    const raw = await invoke("pick_directory");
    return typeof raw === "string" && raw.trim() ? raw.trim() : null;
  } catch {
    return null;
  }
}

export async function setNativeAppBadge(count: number): Promise<void> {
  const invoke = getTauriInvoke();
  if (!invoke) return;
  const safeCount = Number.isFinite(count) && count > 0 ? Math.min(999, Math.floor(count)) : 0;
  try {
    await invoke("set_app_badge", { count: safeCount });
  } catch {
    // Ignore when native badge command is unavailable.
  }
}

export async function sendNativeDesktopNotification(input: {
  readonly title: string;
  readonly body: string;
  readonly subtitle?: string | undefined;
  readonly urgent?: boolean | undefined;
}): Promise<boolean> {
  const invoke = getTauriInvoke();
  if (!invoke) return false;
  const title = input.title.trim();
  const body = input.body.trim();
  if (!title || !body) return false;
  try {
    await invoke("send_native_notification", {
      title,
      body,
      subtitle: input.subtitle?.trim() || null,
      urgent: Boolean(input.urgent),
    });
    return true;
  } catch {
    return false;
  }
}

export function buildSafeDownloadName(title: string, mediaType: string): string {
  const cleaned = title
    .replace(/[\u0000-\u001f\u007f《》\\/:*?"<>|]/g, "")
    .trim()
    .replace(/^\.+/, "")
    .slice(0, 180)
    .trim();
  const baseName = cleaned && cleaned !== "." && cleaned !== ".." ? cleaned : "pios-file";
  const mime = mediaType.split(";")[0]?.trim().toLowerCase() ?? "";
  let ext = MIME_EXT_MAP[mime] ?? "";
  if (!ext && mime.endsWith("+json")) ext = ".json";
  if (!ext) return baseName;
  const lower = baseName.toLowerCase();
  const aliases = EXT_ALIASES[ext] ?? [ext];
  if (aliases.some(suffix => lower.endsWith(suffix))) return baseName;
  return `${baseName}${ext}`;
}

function parseSaveResult(raw: unknown): SaveFileOutcome | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  if (typeof rec.saved !== "boolean" || typeof rec.cancelled !== "boolean") return null;
  return {
    saved: rec.saved,
    cancelled: rec.cancelled,
    ...(typeof rec.path === "string" && rec.path.trim() ? { path: rec.path.trim() } : {}),
  };
}

export async function saveBase64File(
  title: string,
  mediaType: string,
  base64: string,
): Promise<SaveFileOutcome> {
  const defaultName = buildSafeDownloadName(title, mediaType);
  const invoke = getTauriInvoke();
  if (invoke) {
    try {
      const raw = await invoke("save_base64_file", { defaultName, base64 });
      const parsed = parseSaveResult(raw);
      return parsed ?? { saved: false, cancelled: false };
    } catch {
      return { saved: false, cancelled: false };
    }
  }
  const { document: doc, window: win } = getGlobal();
  if (!doc || !win || typeof URL === "undefined") {
    return { saved: false, cancelled: false };
  }
  try {
    const binary = atob(base64.replace(/\s+/g, ""));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    const blob = new Blob([bytes], { type: mediaType || "application/octet-stream" });
    const url = URL.createObjectURL(blob);
    const link = doc.createElement("a");
    link.href = url;
    link.download = defaultName;
    doc.body.appendChild(link);
    link.click();
    link.remove();
    win.setTimeout(() => URL.revokeObjectURL(url), 1000);
    return { saved: true, cancelled: false };
  } catch {
    return { saved: false, cancelled: false };
  }
}

function asRecord(raw: unknown): Record<string, unknown> | null {
  return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
}

function makeScopeArg(scope: VoiceModeScope): { readonly modeId: string; readonly generation: number } {
  return { modeId: scope.modeId, generation: scope.generation };
}

export async function voiceLocalProbe(
  scope: VoiceModeScope,
  locale: VoiceLocalLocale,
  engine?: VoiceLocalEngine,
  model?: LocalAsrModelId,
): Promise<VoiceLocalProbeReply> {
  const invoke = getTauriInvoke();
  if (!invoke) return { available: false, reason: "unavailable" };
  try {
    const raw = await invoke("voice_local_probe", {
      scope: makeScopeArg(scope),
      locale,
      ...(engine !== undefined ? { engine } : {}),
      ...(model !== undefined ? { model } : {}),
    });
    const rec = asRecord(raw);
    if (!rec || typeof rec.available !== "boolean") return { available: false, reason: "unavailable" };
    return {
      available: rec.available,
      reason: typeof rec.reason === "string" ? rec.reason : null,
    };
  } catch (err) {
    const reason = typeof err === "string" ? err : err instanceof Error && err.message ? err.message : "unavailable";
    return { available: false, reason };
  }
}

export async function voiceLocalBegin(
  scope: VoiceModeScope,
  locale: VoiceLocalLocale,
  engine?: VoiceLocalEngine,
  model?: LocalAsrModelId,
): Promise<VoiceLocalCaptureReply> {
  const invoke = getTauriInvoke();
  if (!invoke) throw new Error("unavailable");
  const raw = await invoke("voice_local_begin", {
    scope: makeScopeArg(scope),
    locale,
    ...(engine !== undefined ? { engine } : {}),
    ...(model !== undefined ? { model } : {}),
  });
  const rec = asRecord(raw);
  if (!rec || typeof rec.captureId !== "string" || !rec.captureId) throw new Error("stt_failed");
  return { captureId: rec.captureId };
}

export async function voiceLocalPush(input: {
  readonly scope: VoiceModeScope;
  readonly captureId: string;
  readonly seq: number;
  readonly pcmBase64: string;
  readonly finalize: boolean;
}): Promise<VoiceLocalPushReply> {
  const invoke = getTauriInvoke();
  if (!invoke) throw new Error("unavailable");
  const raw = await invoke("voice_local_push", {
    scope: makeScopeArg(input.scope),
    captureId: input.captureId,
    seq: input.seq,
    pcmBase64: input.pcmBase64,
    finalize: input.finalize,
  });
  const rec = asRecord(raw);
  if (!rec || typeof rec.ackedSeq !== "number" || typeof rec.done !== "boolean") {
    throw new Error("stt_failed");
  }
  return {
    ackedSeq: rec.ackedSeq,
    partial: typeof rec.partial === "string" ? rec.partial : null,
    final: typeof rec.final === "string" ? rec.final : null,
    done: rec.done,
  };
}

export async function voiceLocalEnd(
  scope: VoiceModeScope,
  captureId: string,
): Promise<VoiceLocalAck> {
  const invoke = getTauriInvoke();
  if (!invoke) return { ok: true };
  const raw = await invoke("voice_local_end", { scope: makeScopeArg(scope), captureId });
  const rec = asRecord(raw);
  if (!rec || rec.ok !== true) throw new Error("invalid_capture");
  return { ok: true };
}

export async function voiceWakeProbe(): Promise<VoiceWakeProbeReply> {
  const invoke = getTauriInvoke();
  if (!invoke) return { available: false, reason: "unavailable" };
  try {
    const raw = await invoke("voice_wake_probe");
    const rec = asRecord(raw);
    if (!rec || typeof rec.available !== "boolean") return { available: false, reason: "unavailable" };
    return { available: rec.available, reason: typeof rec.reason === "string" ? rec.reason : null };
  } catch (err) {
    const reason = typeof err === "string" ? err : err instanceof Error && err.message ? err.message : "unavailable";
    return { available: false, reason };
  }
}

export async function voiceWakeStart(phrase: WakeWordPhrase): Promise<{ readonly ok: boolean }> {
  const invoke = getTauriInvoke();
  if (!invoke) return { ok: false };
  try {
    const raw = await invoke("voice_wake_start", { phrase });
    const rec = asRecord(raw);
    return { ok: rec?.ok === true };
  } catch {
    return { ok: false };
  }
}

export async function voiceWakePush(pcmBase64: string): Promise<VoiceWakePushReply> {
  const invoke = getTauriInvoke();
  if (!invoke) return { detected: false, phrase: null };
  try {
    const raw = await invoke("voice_wake_push", { pcmBase64 });
    const rec = asRecord(raw);
    return {
      detected: rec?.detected === true,
      phrase: typeof rec?.phrase === "string" ? rec.phrase : null,
    };
  } catch {
    return { detected: false, phrase: null };
  }
}

export async function voiceWakeStop(): Promise<{ readonly ok: boolean }> {
  const invoke = getTauriInvoke();
  if (!invoke) return { ok: true };
  try {
    const raw = await invoke("voice_wake_stop");
    const rec = asRecord(raw);
    return { ok: rec?.ok !== false };
  } catch {
    return { ok: true };
  }
}

function extractBridgeError(err: unknown): string {
  if (typeof err === "string") return err.trim();
  if (err instanceof Error) return err.message.trim();
  if (typeof err === "object" && err !== null && "message" in err && typeof err.message === "string") {
    return err.message.trim();
  }
  return "";
}

export async function voiceHotkeySet(enabled: boolean, shortcut?: string | null): Promise<VoiceHotkeyReply> {
  const invoke = getTauriInvoke();
  if (!invoke) return { enabled: false, shortcut: "" };
  try {
    const raw = await invoke("voice_hotkey_set", shortcut === undefined ? { enabled } : { enabled, shortcut });
    const rec = asRecord(raw);
    return {
      enabled: rec?.enabled === true,
      shortcut: typeof rec?.shortcut === "string" ? rec.shortcut : "",
    };
  } catch (err) {
    const errMsg = extractBridgeError(err);
    return { enabled: false, shortcut: "", error: errMsg || "hotkey-unavailable" };
  }
}

function isFatalVoiceHotkeyError(err: unknown): boolean {
  const lower = extractBridgeError(err).toLowerCase();
  return lower.includes("unsupported") || lower.includes("origin_denied") || lower.includes("not found");
}

export function listenVoiceHotkey(handler: () => void): () => void {
  const invoke = getTauriInvoke();
  if (invoke) {
    let disposed = false;
    let afterSeq: number | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let retryResolve: (() => void) | null = null;
    let consecutiveErrors = 0;

    const waitRetry = (ms: number) => new Promise<void>(resolve => {
      if (disposed) { resolve(); return; }
      retryResolve = resolve;
      retryTimer = globalThis.setTimeout(() => {
        retryTimer = null;
        retryResolve = null;
        resolve();
      }, ms);
    });

    void (async () => {
      while (!disposed) {
        try {
          const raw = await invoke("voice_hotkey_wait", afterSeq === null ? {} : { afterSeq });
          if (disposed) return;
          const rec = asRecord(raw);
          if (!rec) {
            consecutiveErrors += 1;
            if (consecutiveErrors > 5) return;
            await waitRetry(1000);
            continue;
          }
          if (typeof rec.seq === "number" && Number.isSafeInteger(rec.seq) && rec.seq >= 0) {
            afterSeq = rec.seq;
            consecutiveErrors = 0;
          }
          if (rec.fired === true && !disposed) {
            try { handler(); } catch { /* isolate handler failure */ }
          }
          if (rec.closed === true) return;
        } catch (err) {
          if (disposed || isFatalVoiceHotkeyError(err)) return;
          consecutiveErrors += 1;
          if (consecutiveErrors > 5) return;
          await waitRetry(1000);
        }
      }
    })();

    return () => {
      disposed = true;
      if (retryTimer !== null) {
        globalThis.clearTimeout(retryTimer);
        retryTimer = null;
      }
      const finish = retryResolve;
      retryResolve = null;
      finish?.();
    };
  }

  const listen = getGlobal().window?.__TAURI__?.event?.listen;
  if (typeof listen !== "function") return () => {};
  let disposed = false;
  let unlisten: TauriEventUnlisten | null = null;
  void listen("pios-voice-hotkey", () => {
    if (!disposed) {
      try { handler(); } catch { /* isolate handler failure */ }
    }
  }).then(fn => {
    if (disposed) {
      try { fn(); } catch { /* ignore */ }
    } else {
      unlisten = fn;
    }
  }).catch(() => {});
  return () => {
    disposed = true;
    const fn = unlisten;
    unlisten = null;
    if (fn) {
      try { fn(); } catch { /* ignore */ }
    }
  };
}
