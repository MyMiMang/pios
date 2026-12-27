import type { HostInputLeaseGrant } from "../../contracts/src/host-execution.ts";
import type { ErrorCode, HostDriverStatus, InstallProgress } from "../../contracts/src/index.ts";
import { cuaSystem, hostPermissionsGuide, type CuaDownload, type CuaFixture, type CuaSession, type Writer } from "../../platform/src/index.ts";
import { guard, ToolError } from "./core.ts";
import { observe, sendInput, validateAction, type Observation } from "./cua-observation.ts";
import { parseInput, UnconfirmedHostTeardown, type CuaDriver, type Focus, type InputAction } from "./host-cua.ts";
import { adaptCuaDriverToBackend, registerManagedCuaBackend, quarantineHostInputLease, runUnderHostInputLease, withHostInputLease } from "./host-backend.ts";

const blocked: Focus = Object.freeze({ locked: true, sensitive: true, secureInput: true,
  generation: "", displays: Object.freeze([]), application: "", title: "" });

function errorCode(error: unknown): ErrorCode {
  const code = error instanceof Error && "code" in error ? error.code : error instanceof Error ? error.message : null;
  switch (code) {
    case "denied": case "busy": case "unsupported_platform": case "not_installed": case "identity_mismatch":
    case "proxy_unavailable": case "provider_rejected": case "request_timeout": case "transport_failed":
    case "integrity_mismatch": case "unsafe_archive": case "integrity_error": return code;
    case "protected_screen": return "denied";
    default: return "unavailable";
  }
}

type Job = { operation: "install" | "uninstall"; abort: AbortController; done: Promise<void> };

/** The component lifecycle and the foreground lease share one admission barrier. Status never
 * opens a socket, launches an executable, fetches a release or asks the OS for privileges. */
export function createManagedHostControl(writer: Writer, enabled: () => boolean = () => false, fixture?: CuaFixture) {
  const system = cuaSystem(writer, fixture);
  const watchers = new Set<() => void>();
  const changed = () => { for (const callback of watchers) queueMicrotask(callback); };
  let session: CuaSession | undefined, cached: Observation | undefined;
  let job: Job | undefined, active: { abort: AbortController; done: Promise<void> } | undefined;
  let stopping: Promise<void> | undefined, closing: Promise<void> | undefined;
  let closed = false, reserved = 0, index = 0, sampled = 0;
  let progress: InstallProgress | null = null, error: ErrorCode | null = null;
  const isRunning = () => !!session && !session.ended.aborted;
  function status(): HostDriverStatus {
    let state;
    try { state = system.installer.describe(); }
    catch {
      return { installed: false, version: null, availableVersion: null, operation: job?.operation ?? null,
        progress, error: "integrity_error", daemonRunning: isRunning(), permissionsGuide: hostPermissionsGuide() };
    }
    return { ...state, operation: job?.operation ?? null, progress, error, daemonRunning: isRunning(), permissionsGuide: hostPermissionsGuide() };
  }
  function admit() {
    guard(!closed && enabled(), "host_disabled");
    guard(!job && !stopping, "driver_busy", "busy");
    guard(status().installed, "host_unavailable", "unavailable");
  }
  function reserve() {
    admit();
    reserved++;
    let held = true;
    return () => { if (held) { held = false; reserved--; } };
  }
  async function disconnect() {
    const old = session;
    cached = undefined;
    if (!old) return;
    try { await old.stop(); } catch { throw new UnconfirmedHostTeardown(); }
    if (old === session) { session = undefined; changed(); }
  }
  function stop() {
    if (stopping) return stopping;
    active?.abort.abort();
    const pending = active?.done;
    stopping = (async () => {
      await pending;
      await disconnect();
    })().finally(() => { stopping = undefined; });
    return stopping;
  }
  function inspect(): Focus {
    if (!closed && !stopping && !job && cached && isRunning() && performance.now() - sampled <= 5000 && enabled())
      return cached.focus;
    return blocked;
  }

  async function use<T>(signal: AbortSignal, initial: boolean, expected: string | undefined,
    run: (connection: CuaSession, view: Observation, current: AbortSignal) => Promise<T>) {
    admit();
    signal.throwIfAborted();
    guard(!active, "driver_busy", "busy");
    if (!initial) guard(isRunning() && cached && expected === cached.focus.generation, "focus_changed", "conflict");
    const abort = new AbortController(), finish = Promise.withResolvers<void>();
    active = { abort, done: finish.promise };
    const current = AbortSignal.any([signal, abort.signal, AbortSignal.timeout(28_000)]);
    try {
      if (initial && session) {
        const witness = !session.ended.aborted && await session.witness(current);
        if (!witness || witness.pid !== session.first.pid || witness.windowId !== session.first.windowId) await disconnect();
      }
      current.throwIfAborted();
      if (!session) {
        guard(initial, "focus_changed", "conflict");
        session = await system.start(current);
        if (error === "identity_mismatch") error = null;
        const own = session;
        own.ended.addEventListener("abort", () => {
          if (session === own) { cached = undefined; changed(); }
        }, { once: true });
        changed();
      }
      const view = await observe(session, current);
      current.throwIfAborted();
      admit();
      guard(isRunning() && (!expected || view.focus.generation === expected), "focus_changed", "conflict");
      cached = view;
      sampled = performance.now();
      const result = await run(session, view, current);
      current.throwIfAborted();
      guard(enabled() && isRunning(), "driver_stopped", "unavailable");
      return result;
    } catch (e) {
      await disconnect();
      if (e instanceof ToolError) throw e;
      const code = errorCode(e);
      if (code === "identity_mismatch") { error = code; changed(); }
      throw new ToolError(code, code === "denied" ? "protected_screen" : "host_unavailable");
    } finally {
      active = undefined;
      finish.resolve();
    }
  }
  const rawDriver = Object.freeze({
    version: "0.76.3" as const, available: () => status().installed, inspect, isRunning, reserve, stop,
    async refresh(signal: AbortSignal, recheck: boolean, lease?: HostInputLeaseGrant) {
      const refresh = () => use(signal, !recheck, recheck ? cached?.focus.generation : undefined, async () => {});
      const apply = async (grant: HostInputLeaseGrant) => {
        try { await runUnderHostInputLease(grant, refresh); }
        catch (error) {
          if (error instanceof UnconfirmedHostTeardown) quarantineHostInputLease(grant);
          throw error;
        }
      };
      if (lease) await apply(lease);
      else await withHostInputLease("cua-driver", apply);
    },
    validate(action: InputAction) {
      guard(cached && inspect() === cached.focus, "focus_changed", "conflict");
      validateAction(cached, action);
    },
    screen(expected: string, signal: AbortSignal) {
      return use(signal, false, expected, async (_conn, view) => ({
        generation: view.focus.generation, display: "primary", index: ++index, elements: view.elements,
        ...(view.image ? { image: view.image } : {}),
      }));
    },
    input(action: InputAction, expected: string, signal: AbortSignal) {
      const parsed = parseInput({ ...action }, { allowScroll: true });
      return use(signal, false, expected, async (conn, view, current) => {
        await sendInput(conn, view, parsed, current);
        // A write can invalidate both the element layout and the active window.
        cached = undefined;
        return { confirmed: true as const };
      });
    },
  } satisfies CuaDriver & { stop(): Promise<void>; isRunning(): boolean });
  // Direct host callers and hostTools must contend on the same lease without double-acquiring.
  const backend = adaptCuaDriverToBackend(rawDriver);
  const driver = Object.freeze({ ...rawDriver, screen: backend.screen, input: backend.input });
  registerManagedCuaBackend(driver, backend);

  function begin(operation: Job["operation"], work: (signal: AbortSignal) => Promise<void>) {
    guard(!closed, "driver_closed", "unavailable");
    guard(!active && !reserved && !job && !stopping, "driver_busy", "busy");
    const next: Job = { operation, abort: new AbortController(), done: Promise.resolve() };
    job = next;
    const signal = next.abort.signal;
    error = null;
    progress = operation === "install" ? { phase: "downloading", downloadedBytes: 0, totalBytes: null } : null;
    next.done = (async () => {
      try {
        await disconnect();
        signal.throwIfAborted();
        await work(signal);
        if (progress) progress = { ...progress, phase: "ready" };
      } catch (cause) {
        error = signal.aborted ? "cancelled" : errorCode(cause);
        if (progress) progress = { ...progress, phase: "error" };
      } finally {
        job = undefined;
        changed();
      }
    })();
    changed();
    return next;
  }
  function install(download: CuaDownload) {
    const state = status();
    guard(state.error !== "integrity_error", "damaged_installation", "integrity_error");
    guard(state.availableVersion, "unsupported_platform", "unsupported_platform");
    begin("install", signal => {
      let last = 0;
      return system.installer.install(download(signal), signal, update => {
        const next = progress?.phase !== update.phase || performance.now() - last >= 150;
        progress = Object.freeze(update);
        if (next) { last = performance.now(); changed(); }
      });
    });
    return status();
  }
  async function cancel() {
    guard(job?.operation === "install", "no_active_install", "conflict");
    job.abort.abort();
    await job.done;
    return status();
  }
  async function uninstall() {
    const removal = begin("uninstall", async () => system.installer.uninstall());
    await removal.done;
    if (error) throw new ToolError(error, "uninstall_failed");
    return status();
  }
  function close() {
    if (closing) return closing;
    closed = true;
    watchers.clear();
    if (job?.operation === "install") job.abort.abort();
    return closing = (async () => { await job?.done; await stop(); })();
  }
  function onChange(callback: () => void) {
    watchers.add(callback);
    return () => { watchers.delete(callback); };
  }
  const driverManager = Object.freeze({ status, install, cancel, uninstall, onChange, stop, close });
  return Object.freeze({ driver, driverManager });
}
export type HostDriverManager = ReturnType<typeof createManagedHostControl>["driverManager"];
