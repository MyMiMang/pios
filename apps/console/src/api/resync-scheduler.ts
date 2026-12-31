export const DESKTOP_MAX_READ_CONCURRENCY = 4;
export const REMOTE_MAX_READ_CONCURRENCY = 3;
export const DEFAULT_TOAST_COOLDOWN_MS = 30_000;
export const DEFAULT_MIN_OUTAGE_TOAST_MS = 2_500;
export const DEFAULT_ERROR_TOAST_COOLDOWN_MS = 8_000;

export type ClientTopology = "desktop" | "remote";
export type ChannelPriority = "vip_write" | "throttled_read";
export type ResyncWave = "critical" | "visible" | "background";

const WAVE_ORDER: readonly ResyncWave[] = ["critical", "visible", "background"];

export function resolveReadConcurrency(topology: ClientTopology = "desktop"): number {
  return topology === "remote" ? REMOTE_MAX_READ_CONCURRENCY : DESKTOP_MAX_READ_CONCURRENCY;
}

export class ResyncAbortError extends Error {
  constructor() {
    super("resync_aborted");
    this.name = "ResyncAbortError";
  }
}

export function isResyncAbortError(err: unknown): err is ResyncAbortError {
  return err instanceof ResyncAbortError;
}

interface SemaphoreWaiter {
  readonly grant: () => void;
  readonly reject: (err: unknown) => void;
  readonly cleanup: () => void;
}

export interface BoundedSemaphore {
  readonly acquire: (signal?: AbortSignal) => Promise<() => void>;
  readonly run: <T>(fn: () => Promise<T>, signal?: AbortSignal) => Promise<T>;
  readonly stats: () => { readonly active: number; readonly queued: number; readonly limit: number };
}

export function createBoundedSemaphore(limit: number): BoundedSemaphore {
  const safeLimit = Math.max(1, Math.floor(limit));
  let active = 0;
  const queue: SemaphoreWaiter[] = [];

  function releaseOne(): void {
    active = Math.max(0, active - 1);
    while (queue.length > 0 && active < safeLimit) {
      const next = queue.shift()!;
      next.cleanup();
      active += 1;
      next.grant();
    }
  }

  function makeRelease(): () => void {
    let released = false;
    return () => { if (!released) { released = true; releaseOne(); } };
  }

  function acquire(signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted) return Promise.reject(new ResyncAbortError());
    if (active < safeLimit) {
      active += 1;
      return Promise.resolve(makeRelease());
    }
    return new Promise<() => void>((resolve, reject) => {
      const onAbort = () => {
        const idx = queue.indexOf(waiter);
        if (idx >= 0) queue.splice(idx, 1);
        waiter.cleanup();
        reject(new ResyncAbortError());
      };
      const waiter: SemaphoreWaiter = {
        grant: () => resolve(makeRelease()),
        reject,
        cleanup: () => { signal?.removeEventListener("abort", onAbort); },
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      queue.push(waiter);
    });
  }

  async function run<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const release = await acquire(signal);
    try {
      if (signal?.aborted) throw new ResyncAbortError();
      return await fn();
    } finally {
      release();
    }
  }

  return { acquire, run, stats: () => ({ active, queued: queue.length, limit: safeLimit }) };
}

export interface KeyedSingleFlight {
  readonly run: <T>(key: string, fn: () => Promise<T>) => Promise<T>;
  readonly has: (key: string) => boolean;
  readonly size: () => number;
  readonly clear: () => void;
}

/** Coalesces concurrent identical requests under the same key into one shared flight. */
export function createKeyedSingleFlight(): KeyedSingleFlight {
  const flights = new Map<string, Promise<unknown>>();
  function run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const existing = flights.get(key);
    if (existing) return existing as Promise<T>;
    const flight = Promise.resolve().then(fn).finally(() => {
      if (flights.get(key) === flight) flights.delete(key);
    });
    flights.set(key, flight);
    return flight;
  }
  return { run, has: key => flights.has(key), size: () => flights.size, clear: () => { flights.clear(); } };
}

export interface PriorityChannelGate {
  readonly maxReadConcurrency: number;
  readonly runVipWrite: <T>(fn: () => Promise<T>) => Promise<T>;
  readonly runRead: <T>(fn: () => Promise<T>, opts?: { readonly key?: string; readonly signal?: AbortSignal }) => Promise<T>;
  readonly runWithPriority: <T>(
    priority: ChannelPriority,
    fn: () => Promise<T>,
    opts?: { readonly key?: string; readonly signal?: AbortSignal },
  ) => Promise<T>;
  readonly stats: () => { readonly activeReads: number; readonly queuedReads: number; readonly limit: number };
}

/** Splits VIP user mutations (unblocked) from bounded, deduplicated background reads. */
export function createPriorityChannelGate(opts?: {
  readonly topology?: ClientTopology;
  readonly maxReadConcurrency?: number;
}): PriorityChannelGate {
  const limit = opts?.maxReadConcurrency ?? resolveReadConcurrency(opts?.topology ?? "desktop");
  const readSem = createBoundedSemaphore(limit);
  const singleFlight = createKeyedSingleFlight();

  const runVipWrite = <T>(fn: () => Promise<T>): Promise<T> => fn();
  const runRead = <T>(
    fn: () => Promise<T>,
    readOpts?: { readonly key?: string; readonly signal?: AbortSignal },
  ): Promise<T> => {
    const exec = () => readSem.run(fn, readOpts?.signal);
    return readOpts?.key ? singleFlight.run(readOpts.key, exec) : exec();
  };

  return {
    maxReadConcurrency: limit,
    runVipWrite,
    runRead,
    runWithPriority: (priority, fn, callOpts) => (priority === "vip_write" ? runVipWrite(fn) : runRead(fn, callOpts)),
    stats: () => {
      const s = readSem.stats();
      return { activeReads: s.active, queuedReads: s.queued, limit: s.limit };
    },
  };
}

export interface ResyncTask {
  readonly key: string;
  readonly wave: ResyncWave;
  readonly run: (signal: AbortSignal) => Promise<unknown>;
}

export interface ResyncRunResult {
  readonly aborted: boolean;
  readonly completedKeys: readonly string[];
  readonly failedKeys: readonly string[];
  readonly skippedKeys: readonly string[];
  readonly wavesExecuted: readonly ResyncWave[];
}

export interface ResyncScheduler {
  readonly maxReadConcurrency: number;
  readonly gate: PriorityChannelGate;
  readonly schedule: (tasks: readonly ResyncTask[], opts?: { readonly coalesceKey?: string }) => Promise<ResyncRunResult>;
  readonly abort: () => void;
  readonly isRunning: () => boolean;
}

/**
 * Staged resync scheduler: advances strictly wave-by-wave (critical -> visible -> background),
 * enforces bounded read concurrency inside each wave, deduplicates concurrent calls via
 * keyed single-flight, and cleanly cancels in-flight waves via AbortController.
 */
export function createResyncScheduler(opts?: {
  readonly topology?: ClientTopology;
  readonly maxReadConcurrency?: number;
  readonly gate?: PriorityChannelGate;
}): ResyncScheduler {
  const gate = opts?.gate ?? createPriorityChannelGate({
    ...(opts?.topology ? { topology: opts.topology } : {}),
    ...(opts?.maxReadConcurrency !== undefined ? { maxReadConcurrency: opts.maxReadConcurrency } : {}),
  });
  const scheduleFlights = createKeyedSingleFlight();
  let activeController: AbortController | null = null;
  let runningCount = 0;

  async function executeWaves(tasks: readonly ResyncTask[]): Promise<ResyncRunResult> {
    const controller = new AbortController();
    activeController = controller;
    runningCount += 1;

    const completedKeys: string[] = [];
    const failedKeys: string[] = [];
    const skippedKeys: string[] = [];
    const wavesExecuted: ResyncWave[] = [];
    const seenKeys = new Set<string>();
    const deduped = tasks.filter(task => {
      if (seenKeys.has(task.key)) return false;
      seenKeys.add(task.key);
      return true;
    });

    try {
      for (const wave of WAVE_ORDER) {
        const waveTasks = deduped.filter(t => t.wave === wave);
        if (waveTasks.length === 0) continue;
        if (controller.signal.aborted) {
          for (const t of waveTasks) skippedKeys.push(t.key);
          continue;
        }
        wavesExecuted.push(wave);
        await Promise.allSettled(
          waveTasks.map(async task => {
            if (controller.signal.aborted) { skippedKeys.push(task.key); return; }
            try {
              await gate.runRead(() => task.run(controller.signal), {
                key: `wave:${wave}:${task.key}`,
                signal: controller.signal,
              });
              completedKeys.push(task.key);
            } catch (err) {
              if (controller.signal.aborted || isResyncAbortError(err)) skippedKeys.push(task.key);
              else failedKeys.push(task.key);
            }
          }),
        );
      }
      return { aborted: controller.signal.aborted, completedKeys, failedKeys, skippedKeys, wavesExecuted };
    } finally {
      runningCount = Math.max(0, runningCount - 1);
      if (activeController === controller) activeController = null;
    }
  }

  return {
    maxReadConcurrency: gate.maxReadConcurrency,
    gate,
    schedule: (tasks, scheduleOpts) =>
      scheduleFlights.run(scheduleOpts?.coalesceKey ?? "resync:full", () => executeWaves(tasks)),
    abort() {
      activeController?.abort();
      activeController = null;
      scheduleFlights.clear();
    },
    isRunning: () => runningCount > 0,
  };
}

export interface ReconnectToastGate {
  readonly shouldNotify: (outageDurationMs: number) => boolean;
  readonly reset: () => void;
  readonly getLastShownAt: () => number | null;
}

/** Suppresses reconnect toasts for glitches (< 2.5s) and enforces a 30s cooldown window. */
export function createReconnectToastGate(opts?: {
  readonly cooldownMs?: number;
  readonly minOutageMs?: number;
  readonly now?: () => number;
}): ReconnectToastGate {
  const cooldownMs = opts?.cooldownMs ?? DEFAULT_TOAST_COOLDOWN_MS;
  const minOutageMs = opts?.minOutageMs ?? DEFAULT_MIN_OUTAGE_TOAST_MS;
  const now = opts?.now ?? (() => Date.now());
  let lastShownAt: number | null = null;
  return {
    shouldNotify(outageDurationMs: number): boolean {
      if (!Number.isFinite(outageDurationMs) || outageDurationMs < minOutageMs) return false;
      const t = now();
      if (lastShownAt !== null && t - lastShownAt < cooldownMs) return false;
      lastShownAt = t;
      return true;
    },
    reset() { lastShownAt = null; },
    getLastShownAt: () => lastShownAt,
  };
}

export interface ErrorToastThrottle {
  readonly shouldShow: (key: string) => boolean;
  readonly reset: () => void;
}

/** Throttles repeated local IPC error toasts during outages without hiding distinct domain errors. */
export function createErrorToastThrottle(opts?: {
  readonly cooldownMs?: number;
  readonly now?: () => number;
}): ErrorToastThrottle {
  const cooldownMs = opts?.cooldownMs ?? DEFAULT_ERROR_TOAST_COOLDOWN_MS;
  const now = opts?.now ?? (() => Date.now());
  const lastByKey = new Map<string, number>();
  return {
    shouldShow(key: string): boolean {
      const t = now();
      const prev = lastByKey.get(key);
      if (prev !== undefined && t - prev < cooldownMs) return false;
      lastByKey.set(key, t);
      return true;
    },
    reset() { lastByKey.clear(); },
  };
}
