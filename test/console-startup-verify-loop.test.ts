import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { defaultSystemLifecycleState, PRODUCT_MANIFEST, type Identity } from "@pios/contracts";
import { createServer, type ViteDevServer } from "vite";
import { createDefaultDemoProjection } from "../apps/console/src/api/demo-data.ts";
import type { ConsoleTransport, HostGateStatus } from "../apps/console/src/api/types.ts";

interface MountedConsoleApp {
  readonly getState: () => { readonly gate: HostGateStatus; readonly hasData: boolean; readonly initialized: boolean; readonly gateHistory: readonly HostGateStatus["state"][]; };
  readonly verifyHost: (manual?: boolean) => Promise<void>;
  readonly unmount: () => void;
}
interface MountedLifecycleGuard {
  readonly getLatest: () => { readonly refreshLifecycle: (override?: ConsoleTransport | null) => Promise<void>; readonly applyLifecycle: unknown; readonly handleStartupFailure: unknown; readonly resetStartupRetry: unknown; };
  readonly rerender: (transport: ConsoleTransport | null, startupRecovering?: boolean) => void;
  readonly unmount: () => void;
}
interface StartupLoopHarness {
  readonly mountConsoleApp: () => MountedConsoleApp;
  readonly mountLifecycleGuard: (initialTransport: ConsoleTransport | null) => MountedLifecycleGuard;
}

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const consoleRoot = join(repoRoot, "apps/console");
const hookReactId = "\0startup-loop-hook-react";
const virtualId = "\0console-startup-verify-loop-harness.tsx";

const hookReactSource = `
import * as RealReact from "react";
export * from "react";
export default RealReact;
let active = null, currentSchedule = null;
function depsChanged(prev, next) {
  if (!prev || !next || prev.length !== next.length) return true;
  for (let i = 0; i < prev.length; i += 1) if (!Object.is(prev[i], next[i])) return true;
  return false;
}
export function __createHookRunner(fn) {
  const slots = [], effects = [];
  let mounted = true, renderScheduled = false, latestResult = null, currentArgs = [];
  function runRender() {
    if (!mounted) return latestResult;
    const runner = { cursor: 0, slots, pendingEffects: [] };
    const prevA = active, prevS = currentSchedule;
    active = runner; currentSchedule = scheduleRender;
    try { latestResult = fn(...currentArgs); } finally { active = prevA; currentSchedule = prevS; }
    for (const item of runner.pendingEffects) {
      const prev = effects[item.idx];
      if (prev && typeof prev.cleanup === "function") { try { prev.cleanup(); } catch {} }
      effects[item.idx] = { deps: item.deps, cleanup: item.create() };
    }
    return latestResult;
  }
  function scheduleRender() {
    if (!mounted || renderScheduled) return;
    renderScheduled = true;
    queueMicrotask(() => { renderScheduled = false; if (mounted) runRender(); });
  }
  return {
    mount(...args) { currentArgs = args; return runRender(); },
    rerender(...args) { currentArgs = args; return runRender(); },
    getResult() { return latestResult; },
    unmount() {
      mounted = false;
      for (const eff of effects) if (eff && typeof eff.cleanup === "function") { try { eff.cleanup(); } catch {} }
      effects.length = 0;
    },
  };
}
export function useState(init) {
  if (!active) return RealReact.useState(init);
  const idx = active.cursor++, slots = active.slots, sched = currentSchedule;
  if (!(idx in slots)) {
    const val = typeof init === "function" ? init() : init;
    const setter = (next) => {
      const prevVal = slots[idx].value;
      const nextVal = typeof next === "function" ? next(prevVal) : next;
      if (!Object.is(prevVal, nextVal)) { slots[idx].value = nextVal; if (sched) sched(); }
    };
    slots[idx] = { value: val, setter };
  }
  return [slots[idx].value, slots[idx].setter];
}
export function useRef(init) {
  if (!active) return RealReact.useRef(init);
  const idx = active.cursor++;
  if (!(idx in active.slots)) active.slots[idx] = { current: init };
  return active.slots[idx];
}
export function useCallback(fn, deps) {
  if (!active) return RealReact.useCallback(fn, deps);
  const idx = active.cursor++, prev = active.slots[idx];
  if (!prev || depsChanged(prev.deps, deps)) active.slots[idx] = { value: fn, deps };
  return active.slots[idx].value;
}
export function useMemo(factory, deps) {
  if (!active) return RealReact.useMemo(factory, deps);
  const idx = active.cursor++, prev = active.slots[idx];
  if (!prev || depsChanged(prev.deps, deps)) active.slots[idx] = { value: factory(), deps };
  return active.slots[idx].value;
}
export function useEffect(create, deps) {
  if (!active) return RealReact.useEffect(create, deps);
  const idx = active.cursor++, prev = active.slots[idx];
  if (!prev || !deps || depsChanged(prev.deps, deps)) {
    active.slots[idx] = { deps };
    active.pendingEffects.push({ idx, create, deps });
  }
}
export function useLayoutEffect(create, deps) { return useEffect(create, deps); }
export function useSyncExternalStore(sub, getSnap) {
  if (!active) return RealReact.useSyncExternalStore(...arguments);
  const val = getSnap(), sched = currentSchedule;
  useEffect(() => sub(() => { if (sched) sched(); }), [sub]);
  return val;
}
export function useContext(c) { return active ? c._currentValue : RealReact.useContext(c); }
`;

const harnessSource = `
import { __createHookRunner } from "${hookReactId}";
import { createLiveSyncMachine } from "/src/state/live-sync-machine.ts";
import { useConsoleApp } from "/src/state/useConsoleApp.ts";
import { useSystemLifecycleGuard } from "/src/state/useHostLiveSync.ts";
export function mountConsoleApp() {
  const gateHistory = [];
  const runner = __createHookRunner(() => {
    const app = useConsoleApp();
    if (gateHistory[gateHistory.length - 1] !== app.gate.state) gateHistory.push(app.gate.state);
    return app;
  });
  runner.mount();
  return {
    getState() { const app = runner.getResult(); return { gate: app.gate, hasData: Boolean(app.data), initialized: Boolean(app.data?.initialized), gateHistory: [...gateHistory] }; },
    verifyHost(manual = true) { return runner.getResult().verifyHost(manual); },
    unmount() { runner.unmount(); },
  };
}
export function mountLifecycleGuard(initialTransport) {
  const machine = createLiveSyncMachine(), showToast = () => {};
  const runner = __createHookRunner((transport, startupRecovering) => useSystemLifecycleGuard({ transport, machine, showToast, startupRecovering }));
  runner.mount(initialTransport, false);
  return {
    getLatest() { const r = runner.getResult(); return { refreshLifecycle: r.refreshLifecycle, applyLifecycle: r.applyLifecycle, handleStartupFailure: r.handleStartupFailure, resetStartupRetry: r.resetStartupRetry }; },
    rerender(transport, startupRecovering = false) { runner.rerender(transport, startupRecovering); },
    unmount() { runner.unmount(); machine.dispose(); },
  };
}`;

const delay = (ms: number) => new Promise<void>(resolve => { globalThis.setTimeout(resolve, ms); });
const validIdentity = (bootSeed = "b"): Identity => ({
  productId: PRODUCT_MANIFEST.productId, instanceId: "a".repeat(64),
  bootId: bootSeed.repeat(64), buildId: PRODUCT_MANIFEST.buildId, protocolVersion: PRODUCT_MANIFEST.protocolVersion,
});
async function waitFor(pred: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) { if (pred()) return; await delay(10); }
  assert.fail(`Timed out after ${timeoutMs}ms waiting for condition`);
}
function installBrowserEnv(invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>): () => void {
  const g = globalThis as Record<string, unknown>;
  const prevWin = g.window, prevDoc = g.document, prevLs = g.localStorage;
  g.document = { documentElement: { dataset: { themePref: "dark", theme: "dark" } }, querySelector: () => null, hidden: false, hasFocus: () => true };
  g.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  g.window = {
    __TAURI__: { core: { invoke } }, location: { search: "" },
    setTimeout: globalThis.setTimeout.bind(globalThis), clearTimeout: globalThis.clearTimeout.bind(globalThis),
    setInterval: globalThis.setInterval.bind(globalThis), clearInterval: globalThis.clearInterval.bind(globalThis),
    matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }),
    addEventListener() {}, removeEventListener() {},
  };
  return () => {
    if (prevWin === undefined) delete g.window; else g.window = prevWin;
    if (prevDoc === undefined) delete g.document; else g.document = prevDoc;
    if (prevLs === undefined) delete g.localStorage; else g.localStorage = prevLs;
  };
}

function makeMockInvoke(id: Identity, onVerify: () => Promise<Identity> | Identity, loadDelayMs = 0): (cmd: string, args?: Record<string, unknown>) => Promise<unknown> {
  const demo = createDefaultDemoProjection();
  return async (cmd, args) => {
    if (cmd === "verify_sidecar") return onVerify();
    if (cmd === "voice_hotkey_wait") return { seq: 0, fired: false, closed: true };
    if (cmd === "company_command") {
      const kind = (args?.command as { readonly kind?: string } | undefined)?.kind;
      if (kind === "runtime.view") { if (loadDelayMs) await delay(loadDelayMs); return { ok: true, value: demo.runtimeView }; }
      if (kind === "console.snapshot") { if (loadDelayMs) await delay(loadDelayMs); return { ok: true, value: demo.snapshot }; }
      if (kind === "system.lifecycle.status") return { ok: true, value: defaultSystemLifecycleState(true, Date.now()) };
      if (kind === "stream.after") { await delay(150); return { ok: true, value: { bootId: id.bootId, nextCursor: 1, gap: false, frames: [] } }; }
      if (kind === "events.after") { await delay(150); return { ok: true, value: { events: [], nextCursor: 1, hasMore: false } }; }
    }
    return { ok: false, code: "not_found" };
  };
}

let vite: ViteDevServer | null = null;
let api: StartupLoopHarness | null = null;

before(async () => {
  vite = await createServer({
    root: consoleRoot, appType: "custom", logLevel: "error", optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false, ws: false },
    plugins: [{
      name: "startup-verify-loop-harness",
      resolveId(id) { return id === virtualId || id === hookReactId ? id : null; },
      load(id) { return id === hookReactId ? hookReactSource : id === virtualId ? harnessSource : null; },
      transform(code, id) {
        return id.includes("/src/") && code.includes(`from "react"`) ? code.replaceAll(`from "react"`, `from "${hookReactId}"`) : null;
      },
    }],
  });
  api = (await vite.ssrLoadModule(virtualId)) as StartupLoopHarness;
});
after(async () => { await vite?.close(); vite = null; api = null; });

test("1. Startup with 50ms delayed company_command calls verify_sidecar strictly once and never bounces to checking/blocked", async () => {
  assert.ok(api);
  let verifyCalls = 0;
  const id = validIdentity("b");
  const restore = installBrowserEnv(makeMockInvoke(id, () => { verifyCalls += 1; return id; }, 50));
  const mounted = api.mountConsoleApp();
  try {
    await waitFor(() => mounted.getState().hasData);
    await delay(80);
    const st = mounted.getState();
    assert.equal(verifyCalls, 1, `verify_sidecar must be invoked strictly once, got ${verifyCalls}`);
    assert.equal(st.gate.state, "ready");
    assert.equal(st.initialized, true);
    assert.deepEqual(st.gateHistory, ["checking", "ready"]);
  } finally { mounted.unmount(); restore(); }
});

test("2. useSystemLifecycleGuard keeps callback identities strictly === across transport null -> T1 -> T2 -> null", async () => {
  assert.ok(api);
  let t1Calls = 0, t2Calls = 0;
  const makeT = (onCall: () => void): ConsoleTransport => ({
    mode: "host",
    getSystemLifecycleStatus: async () => { onCall(); return defaultSystemLifecycleState(true, Date.now()); },
  } as unknown as ConsoleTransport);
  const t1 = makeT(() => { t1Calls += 1; }), t2 = makeT(() => { t2Calls += 1; });
  const guard = api.mountLifecycleGuard(null);
  try {
    const ref0 = guard.getLatest();
    guard.rerender(t1, false); const ref1 = guard.getLatest();
    guard.rerender(t2, true); const ref2 = guard.getLatest();
    guard.rerender(null, false); const ref3 = guard.getLatest();
    for (const snap of [ref1, ref2, ref3]) {
      assert.strictEqual(snap.refreshLifecycle, ref0.refreshLifecycle);
      assert.strictEqual(snap.applyLifecycle, ref0.applyLifecycle);
      assert.strictEqual(snap.handleStartupFailure, ref0.handleStartupFailure);
      assert.strictEqual(snap.resetStartupRetry, ref0.resetStartupRetry);
    }
    guard.rerender(t2, false);
    await ref0.refreshLifecycle();
    assert.equal(t1Calls, 0);
    assert.equal(t2Calls, 1);
  } finally { guard.unmount(); }
});

test("3. Concurrent manual retry: older slow verifyHost failing with unavailable never overwrites newer ready state", async () => {
  assert.ok(api);
  let verifyCalls = 0;
  let rejectSlowVerify!: (err: unknown) => void;
  const slowVerifyPromise = new Promise<Identity>((_res, rej) => { rejectSlowVerify = rej; });
  const id = validIdentity("c");
  const restore = installBrowserEnv(makeMockInvoke(id, () => {
    verifyCalls += 1;
    return verifyCalls === 1 ? slowVerifyPromise : id;
  }));
  const mounted = api.mountConsoleApp();
  try {
    await waitFor(() => verifyCalls === 1);
    const retryPromise = mounted.verifyHost(true);
    await waitFor(() => mounted.getState().hasData);
    await retryPromise;
    assert.equal(mounted.getState().gate.state, "ready");
    rejectSlowVerify(new Error("unavailable"));
    await delay(40);
    assert.equal(verifyCalls, 2);
    assert.equal(mounted.getState().gate.state, "ready");
    assert.equal(mounted.getState().hasData, true);
  } finally { mounted.unmount(); restore(); }
});
