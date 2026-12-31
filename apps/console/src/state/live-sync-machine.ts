import {
  isConsoleApiError, normalizeRetryAfterMs, parseRawInvokeError, type ConsoleErrorCode,
} from "../api/ipc-errors.ts";

export type LiveSyncPhase = "connected" | "reconnecting" | "restarting" | "offline";

export interface LiveSyncSnapshot {
  readonly phase: LiveSyncPhase;
  readonly consecutiveFailures: number;
  readonly disconnectedAt: number | null;
  readonly lastConnectedAt: number | null;
  readonly lastOutageDurationMs: number;
  readonly lastErrorCode: ConsoleErrorCode | null;
  readonly nextRetryDelayMs: number;
  readonly retryAfterMs: number | null;
}

export interface FailureSignal {
  readonly code?: ConsoleErrorCode | null;
  readonly retryAfterMs?: number | null;
}

export interface RecoveryReport {
  readonly wasDisconnected: boolean;
  readonly previousPhase: LiveSyncPhase;
  readonly outageDurationMs: number;
  readonly failuresRecovered: number;
}

export interface BackoffOptions {
  readonly attempt: number;
  readonly baseMs?: number;
  readonly capMs?: number;
  readonly retryAfterMs?: number | null;
  readonly random?: () => number;
}

export interface EventTargetLike {
  readonly addEventListener: (type: string, listener: () => void) => void;
  readonly removeEventListener: (type: string, listener: () => void) => void;
}

export interface VisibilityTargetLike extends EventTargetLike {
  readonly visibilityState?: string;
}

export interface LiveSyncMachineOptions {
  readonly baseMs?: number;
  readonly capMs?: number;
  readonly offlineThreshold?: number;
  readonly now?: () => number;
  readonly random?: () => number;
  readonly setTimeoutFn?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  readonly clearTimeoutFn?: (handle: ReturnType<typeof setTimeout>) => void;
  readonly windowTarget?: EventTargetLike | null;
  readonly documentTarget?: VisibilityTargetLike | null;
}

export interface LiveSyncMachine {
  readonly getSnapshot: () => LiveSyncSnapshot;
  readonly getOutageDurationMs: () => number;
  readonly shouldPauseBackgroundLoops: () => boolean;
  readonly recordFailure: (err?: unknown) => number;
  readonly recordSuccess: () => RecoveryReport;
  readonly waitForBackoff: (delayMs: number) => Promise<boolean>;
  readonly waitUntilConnected: () => Promise<boolean>;
  readonly nudge: () => void;
  readonly subscribe: (listener: (snapshot: LiveSyncSnapshot) => void) => () => void;
  readonly dispose: () => void;
}

export const DEFAULT_BACKOFF_BASE_MS = 400;
export const DEFAULT_BACKOFF_CAP_MS = 12_000;
export const DEFAULT_OFFLINE_THRESHOLD = 5;

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0.5;
  return value <= 0 ? 0 : value >= 1 ? 1 : value;
}

/**
 * Truncated Exponential Backoff + Full Jitter with server/Rust `retryAfterMs` respected as lower bound.
 * Samples uniformly in `[floor, max(floor, min(capMs, baseMs * 2^(attempt - 1)))]`.
 */
export function computeFullJitterBackoffMs(opts: BackoffOptions): number {
  const baseMs = Math.max(1, Math.round(opts.baseMs ?? DEFAULT_BACKOFF_BASE_MS));
  const capMs = Math.max(baseMs, Math.round(opts.capMs ?? DEFAULT_BACKOFF_CAP_MS));
  const attempt = Math.max(1, Math.floor(opts.attempt));
  const expCeiling = Math.min(capMs, baseMs * Math.pow(2, Math.min(attempt - 1, 20)));
  const floor = normalizeRetryAfterMs(opts.retryAfterMs) ?? 0;
  const ceiling = Math.max(expCeiling, floor);
  const r = clamp01((opts.random ?? Math.random)());
  return Math.round(floor + r * (ceiling - floor));
}

function extractFailureSignal(err: unknown): { readonly code: ConsoleErrorCode; readonly retryAfterMs: number | null } {
  if (isConsoleApiError(err)) {
    return { code: err.code, retryAfterMs: err.retryAfterMs ?? null };
  }
  const parsed = err && typeof err === "object" && !Array.isArray(err) && typeof (err as FailureSignal).code === "string"
    ? parseRawInvokeError({ code: (err as FailureSignal).code, retryAfterMs: (err as FailureSignal).retryAfterMs })
    : parseRawInvokeError(err);
  return { code: parsed.code, retryAfterMs: parsed.retryAfterMs ?? null };
}

interface PendingBackoffWait {
  readonly timer: ReturnType<typeof setTimeout>;
  readonly settle: (keepGoing: boolean) => void;
}

export function createLiveSyncMachine(opts: LiveSyncMachineOptions = {}): LiveSyncMachine {
  const baseMs = opts.baseMs ?? DEFAULT_BACKOFF_BASE_MS;
  const capMs = opts.capMs ?? DEFAULT_BACKOFF_CAP_MS;
  const offlineThreshold = Math.max(1, Math.floor(opts.offlineThreshold ?? DEFAULT_OFFLINE_THRESHOLD));
  const now = opts.now ?? (() => Date.now());
  const random = opts.random ?? Math.random;
  const setTimer = opts.setTimeoutFn ?? ((fn, ms) => globalThis.setTimeout(fn, ms));
  const clearTimer = opts.clearTimeoutFn ?? (handle => { globalThis.clearTimeout(handle); });

  const winTarget: EventTargetLike | null = opts.windowTarget !== undefined
    ? opts.windowTarget
    : (typeof window !== "undefined" && typeof window.addEventListener === "function" ? window : null);
  const docTarget: VisibilityTargetLike | null = opts.documentTarget !== undefined
    ? opts.documentTarget
    : (typeof document !== "undefined" && typeof document.addEventListener === "function" ? document : null);

  let disposed = false;
  let browserOffline = false;
  let phase: LiveSyncPhase = "connected";
  let consecutiveFailures = 0;
  let disconnectedAt: number | null = null;
  let lastConnectedAt: number | null = now();
  let lastOutageDurationMs = 0;
  let lastErrorCode: ConsoleErrorCode | null = null;
  let nextRetryDelayMs = 0;
  let retryAfterMs: number | null = null;

  const listeners = new Set<(snapshot: LiveSyncSnapshot) => void>();
  const backoffWaits = new Set<PendingBackoffWait>();
  const connectedWaiters = new Set<(keepGoing: boolean) => void>();

  const getSnapshot = (): LiveSyncSnapshot => ({
    phase, consecutiveFailures, disconnectedAt, lastConnectedAt,
    lastOutageDurationMs, lastErrorCode, nextRetryDelayMs, retryAfterMs,
  });

  function notify(): void {
    if (disposed || listeners.size === 0) return;
    const snap = getSnapshot();
    for (const fn of listeners) fn(snap);
  }

  function flushBackoffWaits(keepGoing: boolean): void {
    if (backoffWaits.size === 0) return;
    const entries = [...backoffWaits];
    backoffWaits.clear();
    for (const entry of entries) {
      clearTimer(entry.timer);
      entry.settle(keepGoing);
    }
  }

  function flushConnectedWaiters(keepGoing: boolean): void {
    if (connectedWaiters.size === 0) return;
    const entries = [...connectedWaiters];
    connectedWaiters.clear();
    for (const settle of entries) settle(keepGoing);
  }

  function recordFailure(err?: unknown): number {
    if (disposed) return 0;
    const signal = extractFailureSignal(err);
    const t = now();
    if (disconnectedAt === null) disconnectedAt = t;
    consecutiveFailures += 1;
    lastErrorCode = signal.code;
    retryAfterMs = signal.retryAfterMs;
    phase = browserOffline
      ? "offline"
      : signal.code === "ipc_restarting"
        ? "restarting"
        : consecutiveFailures >= offlineThreshold
          ? "offline"
          : "reconnecting";
    nextRetryDelayMs = computeFullJitterBackoffMs({
      attempt: consecutiveFailures, baseMs, capMs, retryAfterMs, random,
    });
    notify();
    return nextRetryDelayMs;
  }

  function recordSuccess(): RecoveryReport {
    const t = now();
    const previousPhase = phase;
    const wasDisconnected = phase !== "connected" || disconnectedAt !== null || consecutiveFailures > 0;
    const outageDurationMs = disconnectedAt !== null ? Math.max(0, t - disconnectedAt) : 0;
    const failuresRecovered = consecutiveFailures;
    phase = "connected";
    consecutiveFailures = 0;
    disconnectedAt = null;
    lastConnectedAt = t;
    lastOutageDurationMs = outageDurationMs;
    lastErrorCode = null;
    nextRetryDelayMs = 0;
    retryAfterMs = null;
    flushConnectedWaiters(true);
    if (wasDisconnected) notify();
    return { wasDisconnected, previousPhase, outageDurationMs, failuresRecovered };
  }

  function waitForBackoff(delayMs: number): Promise<boolean> {
    if (disposed) return Promise.resolve(false);
    const safeMs = Math.max(0, Math.round(delayMs));
    return new Promise<boolean>(resolve => {
      const entry: PendingBackoffWait = {
        timer: setTimer(() => { backoffWaits.delete(entry); resolve(!disposed); }, safeMs),
        settle: resolve,
      };
      backoffWaits.add(entry);
    });
  }

  function waitUntilConnected(): Promise<boolean> {
    if (disposed) return Promise.resolve(false);
    if (phase === "connected") return Promise.resolve(true);
    return new Promise<boolean>(resolve => { connectedWaiters.add(resolve); });
  }

  const nudge = () => { if (!disposed) flushBackoffWaits(true); };

  const handleOnline = () => {
    if (disposed) return;
    browserOffline = false;
    if (phase === "offline") { phase = "reconnecting"; notify(); }
    nudge();
  };

  const handleOffline = () => {
    if (disposed) return;
    browserOffline = true;
    if (disconnectedAt === null) disconnectedAt = now();
    if (phase !== "offline") { phase = "offline"; notify(); }
  };

  const handleVisibilityChange = () => {
    if (!disposed && !browserOffline && docTarget?.visibilityState === "visible" && phase !== "connected") nudge();
  };

  winTarget?.addEventListener("online", handleOnline);
  winTarget?.addEventListener("offline", handleOffline);
  docTarget?.addEventListener("visibilitychange", handleVisibilityChange);

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    winTarget?.removeEventListener("online", handleOnline);
    winTarget?.removeEventListener("offline", handleOffline);
    docTarget?.removeEventListener("visibilitychange", handleVisibilityChange);
    flushBackoffWaits(false);
    flushConnectedWaiters(false);
    listeners.clear();
  }

  return {
    getSnapshot,
    getOutageDurationMs: () => (disconnectedAt !== null ? Math.max(0, now() - disconnectedAt) : lastOutageDurationMs),
    shouldPauseBackgroundLoops: () => phase !== "connected",
    recordFailure,
    recordSuccess,
    waitForBackoff,
    waitUntilConnected,
    nudge,
    subscribe(listener) {
      if (disposed) return () => {};
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    dispose,
  };
}
