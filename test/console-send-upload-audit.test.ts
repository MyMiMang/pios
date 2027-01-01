import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  ATTACHMENT_MAX_FILE_BYTES, defaultSystemLifecycleState,
  type InboxMessage, type MessageId, type SystemLifecycleState,
} from "@pios/contracts";
import { createServer, type ViteDevServer } from "vite";
import { uploadLocalFile } from "../apps/console/src/api/attachment-media.ts";
import { normalizeClipboardFile } from "../apps/console/src/api/chat-format.ts";
import { createHostTransport } from "../apps/console/src/api/client.ts";
import {
  createSubmittedMessagePatcher, isAmbiguousSendError, isUnsentTransientSendError, runResilientSend,
} from "../apps/console/src/api/client-optimistic.ts";
import { createDefaultDemoProjection } from "../apps/console/src/api/demo-data.ts";
import { createDemoTransport } from "../apps/console/src/api/demo-transport.ts";
import {
  ConsoleApiError, mapErrorCodeToChinese, parseIpcEnvelope, parseRawInvokeError,
} from "../apps/console/src/api/ipc-errors.ts";
import { createRemoteWebInvoke, type FetchLike } from "../apps/console/src/api/remote-web-client.ts";
import type { ConsoleTransport } from "../apps/console/src/api/types.ts";
import { sanitizePublicAssistantText } from "../apps/console/src/api/unified-persona.ts";
import { formatSendFailureMessage } from "../apps/console/src/state/optimistic-chat.ts";

interface AuditUiHarness {
  readonly renderStartupGate: (opts: {
    readonly state: "checking" | "external" | "blocked" | "remote_pair";
    readonly errorCode?: ConsoleApiError["code"];
    readonly recoveringRestart?: boolean;
    readonly platform?: "macos" | "windows" | "other";
  }) => string;
  readonly mountLifecycleGuard: (transport: ConsoleTransport | null) => {
    readonly getState: () => {
      readonly rawLifecycle: SystemLifecycleState | null;
      readonly refreshLifecycle: (t?: ConsoleTransport | null) => Promise<void>;
      readonly applyLifecycle: (next: SystemLifecycleState) => void;
    };
    readonly unmount: () => void;
  };
  readonly mountChatImageUpload: (opts: {
    readonly onImportLocalFile: (file: File) => Promise<{
      readonly id: string; readonly name: string; readonly mediaType: string;
      readonly sizeBytes: number; readonly sha256: string; readonly isText: boolean; readonly createdAt: number;
    } | null>;
  }) => {
    readonly getState: () => {
      readonly uploading: boolean;
      readonly images: readonly { readonly id: string; readonly name: string }[];
      readonly ingestMixedFiles: (files: readonly File[]) => Promise<void>;
      readonly handlePaste: (e: unknown) => void;
    };
    readonly unmount: () => void;
  };
  readonly mountImeGuard: () => {
    readonly getGuard: () => {
      readonly onCompositionStart: (e: unknown) => void;
      readonly onCompositionEnd: (e: unknown) => void;
      readonly isComposingOrRecent: () => boolean;
    };
    readonly unmount: () => void;
  };
}

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const consoleRoot = join(repoRoot, "apps/console");
const hookReactId = "\0audit-hook-react";
const virtualId = "\0console-send-upload-audit-harness.tsx";

const hookReactSource = `
import * as RealReact from "react";
export * from "react";
export default RealReact;
let active = null, sched = null;
const changed = (a, b) => !a || !b || a.length !== b.length || a.some((v, i) => !Object.is(v, b[i]));
export function __createHookRunner(fn) {
  const slots = [], effects = [];
  let mounted = true, pending = false, last = null, args = [];
  function render() {
    if (!mounted) return last;
    const runner = { cursor: 0, slots, effs: [] };
    const pA = active, pS = sched; active = runner; sched = schedule;
    try { last = fn(...args); } finally { active = pA; sched = pS; }
    for (const e of runner.effs) {
      if (effects[e.idx]?.cleanup) try { effects[e.idx].cleanup(); } catch {}
      effects[e.idx] = { deps: e.deps, cleanup: e.create() };
    }
    return last;
  }
  function schedule() {
    if (!mounted || pending) return;
    pending = true;
    queueMicrotask(() => { pending = false; if (mounted) render(); });
  }
  return {
    mount(...a) { args = a; return render(); },
    getResult() { return last; },
    unmount() {
      mounted = false;
      for (const e of effects) if (e?.cleanup) try { e.cleanup(); } catch {}
      effects.length = 0;
    },
  };
}
export function useState(init) {
  if (!active) return RealReact.useState(init);
  const idx = active.cursor++, slots = active.slots, s = sched;
  if (!(idx in slots)) {
    const val = typeof init === "function" ? init() : init;
    slots[idx] = { value: val, setter: next => {
      const nv = typeof next === "function" ? next(slots[idx].value) : next;
      if (!Object.is(slots[idx].value, nv)) { slots[idx].value = nv; s?.(); }
    } };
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
  if (!prev || changed(prev.deps, deps)) active.slots[idx] = { value: fn, deps };
  return active.slots[idx].value;
}
export function useMemo(fn, deps) {
  if (!active) return RealReact.useMemo(fn, deps);
  const idx = active.cursor++, prev = active.slots[idx];
  if (!prev || changed(prev.deps, deps)) active.slots[idx] = { value: fn(), deps };
  return active.slots[idx].value;
}
export function useEffect(create, deps) {
  if (!active) return RealReact.useEffect(create, deps);
  const idx = active.cursor++, prev = active.slots[idx];
  if (!prev || !deps || changed(prev.deps, deps)) {
    active.slots[idx] = { deps };
    active.effs.push({ idx, create, deps });
  }
}
export function useLayoutEffect(create, deps) { return useEffect(create, deps); }
export function useContext(c) { return active ? c._currentValue : RealReact.useContext(c); }
`;

const harnessSource = `
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { __createHookRunner } from "${hookReactId}";
import { useChatImageUpload } from "/src/components/ChatImageBar.tsx";
import { StartupGate } from "/src/components/StartupGate.tsx";
import { createLiveSyncMachine } from "/src/state/live-sync-machine.ts";
import { useSystemLifecycleGuard } from "/src/state/useHostLiveSync.ts";
import { useImeGuard } from "/src/utils/ime.ts";

export const renderStartupGate = (opts) =>
  renderToStaticMarkup(createElement(StartupGate, {
    state: opts.state, errorCode: opts.errorCode, recoveringRestart: opts.recoveringRestart,
    platform: opts.platform, onRetry: () => {},
  }));

export function mountLifecycleGuard(transport) {
  const machine = createLiveSyncMachine();
  const runner = __createHookRunner((t) => useSystemLifecycleGuard({
    transport: t, machine, showToast: () => {}, startupRecovering: false,
  }));
  runner.mount(transport);
  return {
    getState: () => {
      const r = runner.getResult();
      return { rawLifecycle: r.rawLifecycle, refreshLifecycle: r.refreshLifecycle, applyLifecycle: r.applyLifecycle };
    },
    unmount: () => { runner.unmount(); machine.dispose(); },
  };
}

export function mountChatImageUpload({ onImportLocalFile }) {
  const runner = __createHookRunner(() => useChatImageUpload({ onImportLocalFile, onNotify: () => {} }));
  runner.mount();
  return {
    getState: () => {
      const r = runner.getResult();
      return {
        uploading: r.uploading,
        images: r.images.map(i => ({ id: i.id, name: i.name })),
        ingestMixedFiles: r.ingestMixedFiles,
        handlePaste: r.handlePaste,
      };
    },
    unmount: () => { runner.unmount(); },
  };
}

export function mountImeGuard() {
  const runner = __createHookRunner(() => useImeGuard());
  runner.mount();
  return { getGuard: () => runner.getResult(), unmount: () => { runner.unmount(); } };
}
`;

let vite: ViteDevServer | null = null;
let ui: AuditUiHarness | null = null;

before(async () => {
  vite = await createServer({
    root: consoleRoot, appType: "custom", logLevel: "error", optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false, ws: false },
    plugins: [{
      name: "console-send-upload-audit-harness",
      resolveId(id) { return id === virtualId || id === hookReactId ? id : null; },
      load(id) { return id === hookReactId ? hookReactSource : id === virtualId ? harnessSource : null; },
      transform(code, id) {
        return id.includes("/src/") && code.includes(`from "react"`)
          ? code.replaceAll(`from "react"`, `from "${hookReactId}"`) : null;
      },
    }],
  });
  ui = (await vite.ssrLoadModule(virtualId)) as AuditUiHarness;
});

after(async () => { await vite?.close(); vite = null; ui = null; });

const flushMicrotasks = () => new Promise<void>(resolve => { globalThis.setTimeout(resolve, 15); });

test("1. createSubmittedMessagePatcher prevents older in-flight executeSync from wiping newly submitted messages", async () => {
  const demo = createDefaultDemoProjection();
  const baseSnap = { ...demo.snapshot, messages: [] as InboxMessage[], missions: [], completedMissions: [], recent: [] };
  const receipt: InboxMessage = {
    id: "msg-new-1" as MessageId, clientId: "cid-new-1", requestHash: "h1", content: "刚发的图文消息",
    segmentId: baseSnap.company.segmentId, ephemeral: false, replyToId: null, targetMissionId: null, targetEpoch: null,
    executiveRoleVersionId: baseSnap.executive.profileHead, executiveModelSnapshot: baseSnap.executive.profile.modelRoute,
    attachments: [], createdAt: 1_700_000_001_000,
  };

  const patcher = createSubmittedMessagePatcher();
  const ep1 = patcher.beginSync();
  patcher.recordReceipt(receipt);
  assert.equal(patcher.applyToSnapshot(baseSnap, ep1).messages[0]?.id, receipt.id);
  const ep2 = patcher.beginSync();
  assert.equal(patcher.applyToSnapshot({ ...baseSnap, messages: [receipt] }, ep2).messages.length, 1);
  assert.equal(patcher.applyToSnapshot(baseSnap, patcher.beginSync()).messages.length, 0);

  let releaseSecondSnapshot!: () => void;
  const secondSnapshotGate = new Promise<void>(resolve => { releaseSecondSnapshot = resolve; });
  let snapshotCalls = 0;
  const transport = createHostTransport(async (_cmd, args) => {
    const kind = (args?.command as { readonly kind?: string })?.kind;
    if (kind === "runtime.view") return { ok: true, value: demo.runtimeView };
    if (kind === "console.snapshot") {
      snapshotCalls += 1;
      if (snapshotCalls === 1) return { ok: true, value: baseSnap };
      if (snapshotCalls === 2) { await secondSnapshotGate; return { ok: true, value: baseSnap }; }
      return { ok: true, value: { ...baseSnap, messages: [receipt] } };
    }
    if (kind === "message.submit") return { ok: true, value: receipt };
    if (kind === "cli.status") return { ok: true, value: demo.cliStatus };
    if (kind === "tools.policy.get") return { ok: true, value: demo.toolPolicy };
    if (kind === "scene.list") return { ok: true, value: { scenes: [], policy: demo.toolPolicy } };
    if (kind === "rule.list") return { ok: true, value: { rules: [], epoch: 1 } };
    if (kind === "evolution.list") return { ok: true, value: { proposals: [], evidence: [], reviews: [] } };
    if (kind === "message.result") return { ok: true, value: { runs: [], outputs: [] } };
    return { ok: true, value: [] };
  });

  await transport.load();
  const slowLoad = transport.load();
  await flushMicrotasks();
  const fastRes = await transport.submitMessageFast!({ clientId: receipt.clientId, content: receipt.content });
  assert.equal(fastRes.projection.snapshot.messages.some(m => m.id === receipt.id), true);
  releaseSecondSnapshot();
  const staleLoadProj = await slowLoad;
  assert.equal(staleLoadProj.snapshot.messages.some(m => m.id === receipt.id), true);
});

test("2. runResilientSend auto-retries ipc_busy/ipc_restarting, reconciles ambiguous timeouts, and never retries domain errors", async () => {
  assert.equal(isUnsentTransientSendError(new ConsoleApiError("ipc_busy")), true);
  assert.equal(isUnsentTransientSendError(new ConsoleApiError("ipc_restarting")), true);
  assert.equal(isUnsentTransientSendError(new ConsoleApiError("ipc_timeout")), false);
  assert.equal(isAmbiguousSendError(new ConsoleApiError("ipc_timeout")), true);
  assert.equal(isAmbiguousSendError(new ConsoleApiError("unavailable")), true);
  assert.equal(isAmbiguousSendError(new ConsoleApiError("transport_error")), true);
  assert.equal(isAmbiguousSendError(new ConsoleApiError("bad_request")), false);

  const waited: number[] = [];
  let attempts = 0;
  const retryOutcome = await runResilientSend({
    send: async () => {
      attempts += 1;
      if (attempts === 1) throw new ConsoleApiError("ipc_busy", "general", undefined, undefined, 450);
      if (attempts === 2) throw new ConsoleApiError("ipc_restarting", "general", undefined, undefined, 800);
      return "ok-delivered";
    },
    delayMs: async ms => { waited.push(ms); },
  });
  assert.deepEqual(retryOutcome, { kind: "sent", value: "ok-delivered" });
  assert.equal(attempts, 3);
  assert.deepEqual(waited, [450, 800]);

  const demo = createDefaultDemoProjection();
  let reconcileCalls = 0;
  const recovered = await runResilientSend({
    send: async () => { throw new ConsoleApiError("ipc_timeout"); },
    findLocallyDelivered: () => null,
    reconcileFromServer: async () => { reconcileCalls += 1; return { projection: demo, messageId: "msg-landed-1" as MessageId }; },
    delayMs: async () => {},
  });
  assert.equal(recovered.kind, "recovered_remote");
  assert.equal(reconcileCalls, 1);

  const localRecovered = await runResilientSend({
    send: async () => { throw new ConsoleApiError("unavailable"); },
    findLocallyDelivered: () => "msg-local-1" as MessageId,
    reconcileFromServer: async () => assert.fail("should not poll server when already delivered locally"),
    delayMs: async () => {},
  });
  assert.deepEqual(localRecovered, { kind: "recovered_local", messageId: "msg-local-1" });

  let domainCalls = 0;
  await assert.rejects(
    runResilientSend({
      send: async () => { domainCalls += 1; throw new ConsoleApiError("bad_request"); },
      delayMs: async () => {},
    }),
    err => err instanceof ConsoleApiError && err.code === "bad_request",
  );
  assert.equal(domainCalls, 1);

  const restartMsg = formatSendFailureMessage(new ConsoleApiError("unavailable"), { restarting: true });
  assert.match(restartMsg.message, /正在重启恢复/);
  assert.doesNotMatch(restartMsg.message, /暂时连不上本机服务/);
});

test("3. uploadLocalFile retries transient ipc_busy/ipc_restarting on direct & chunked steps and preserves IPC errors on oversized files", async () => {
  const demo = createDemoTransport("empty");
  let putAttempts = 0;
  const delays: number[] = [];
  const smallOk = await uploadLocalFile(
    new File(["hello"], "截图.png", { type: "image/png" }),
    {
      putImport: async input => {
        putAttempts += 1;
        if (putAttempts <= 2) throw new ConsoleApiError("ipc_busy", "file_import", undefined, undefined, 220);
        return demo.putImport!(input);
      },
    },
    { delayMs: async ms => { delays.push(ms); } },
  );
  assert.equal(smallOk.ok, true);
  assert.equal(putAttempts, 3);
  assert.deepEqual(delays, [220, 220]);

  let chunkAttempts = 0;
  const chunkedOk = await uploadLocalFile(
    new File(["abcdef"], "大图.png", { type: "image/png" }),
    {
      beginImportUpload: demo.beginImportUpload!,
      pushImportUploadChunk: async input => {
        chunkAttempts += 1;
        if (chunkAttempts === 1) throw new ConsoleApiError("ipc_restarting", "file_import", undefined, undefined, 300);
        return demo.pushImportUploadChunk!(input);
      },
      commitImportUpload: demo.commitImportUpload!,
    },
    { delayMs: async () => {} },
  );
  assert.equal(chunkedOk.ok, true);
  assert.equal(chunkAttempts, 2);

  class OversizedFile extends File { override get size() { return ATTACHMENT_MAX_FILE_BYTES + 1024; } }
  const oversizedTimeout = await uploadLocalFile(
    new OversizedFile([], "录屏.mov", { type: "video/quicktime" }),
    {
      beginImportUpload: async () => { throw new ConsoleApiError("ipc_timeout", "file_import"); },
      pushImportUploadChunk: async () => assert.fail("unreachable"),
      commitImportUpload: async () => assert.fail("unreachable"),
    },
    { delayMs: async () => {} },
  );
  assert.equal(oversizedTimeout.ok, false);
  if (!oversizedTimeout.ok) {
    assert.match(oversizedTimeout.message, /响应超时/);
    assert.doesNotMatch(oversizedTimeout.message, /没能完成转换/);
  }
});

test("4. IPC & remote HTTP error classification never mislabels 413/400/429/504/invalid_scope/remote network errors as local server down", async () => {
  const remoteNet = mapErrorCodeToChinese("transport_failed", "run_control");
  const remoteTimeout = mapErrorCodeToChinese("request_timeout", "run_control");
  const localDown = mapErrorCodeToChinese("unavailable", "run_control");
  assert.match(remoteNet, /外网或所选模型渠道连接失败/);
  assert.doesNotMatch(remoteNet, /连不上本机服务/);
  assert.match(remoteTimeout, /外网或所选模型渠道连接超时/);
  assert.doesNotMatch(remoteTimeout, /连不上本机服务/);
  assert.match(localDown, /暂时连不上本机服务/);

  assert.equal(parseRawInvokeError("invalid_scope").code, "denied");
  assert.equal(parseRawInvokeError("too_large").code, "bad_request");
  assert.equal(parseRawInvokeError("timeout").code, "ipc_timeout");

  const makeResp = (status: number, body: unknown) =>
    new Response(typeof body === "string" ? body : JSON.stringify(body), {
      status,
      headers: { "Content-Type": typeof body === "string" ? "text/plain" : "application/json" },
    });

  const cases: ReadonlyArray<readonly [number, unknown, string]> = [
    [413, { ok: false, code: "too_large" }, "bad_request"],
    [413, "Payload Too Large", "bad_request"],
    [400, { ok: false, code: "bad_request", detail: "参数有误" }, "bad_request"],
    [429, { ok: false, code: "rate_limited", retryAfterMs: 3000 }, "rate_limited"],
    [504, { ok: false, code: "timeout" }, "ipc_timeout"],
    [503, { ok: false, code: "ipc_busy", retryAfterMs: 500 }, "ipc_busy"],
    [503, { ok: false, code: "ipc_restarting" }, "ipc_restarting"],
  ];

  for (const [status, body, expectedCode] of cases) {
    const fetchMock: FetchLike = async () => makeResp(status, body);
    const invoke = createRemoteWebInvoke(() => {}, fetchMock);
    const raw = await invoke("company_command", { command: { kind: "import.put" } });
    const env = parseIpcEnvelope(raw);
    assert.ok(env && !env.ok, `status=${status} must produce a valid IPC error envelope`);
    assert.equal(env.code, expectedCode, `status=${status} expected ${expectedCode}`);
  }
});

test("5. Offline clipboard edge cases, serialized upload queue, WKWebView paste fallback, and IME blur reset", async () => {
  assert.equal(normalizeClipboardFile(new File(["x"], "", { type: "image/tiff" }), 1700000000000).name, "screenshot-1700000000000.tiff");
  assert.equal(normalizeClipboardFile(new File(["x"], ".hidden.heic", { type: "image/heic" }), 1700000000000).name, "screenshot-1700000000000.heic");
  assert.equal(normalizeClipboardFile(new File(["x"], "../evil.png", { type: "image/png" }), 1700000000000, 2).name, "screenshot-1700000000000-2.png");
  assert.equal(normalizeClipboardFile(new File(["x"], "diagram.png", { type: "image/png" }), 1700000000000).name, "diagram.png");

  assert.ok(ui);
  const gates: Array<() => void> = [];
  const startedOrder: string[] = [];
  let seq = 0;
  const mounted = ui.mountChatImageUpload({
    onImportLocalFile: async file => {
      startedOrder.push(file.name);
      await new Promise<void>(resolve => { gates.push(resolve); });
      return { id: `imp-${++seq}`, name: file.name, mediaType: file.type || "image/png", sizeBytes: Math.max(1, file.size), sha256: "a".repeat(64), isText: false, createdAt: Date.now() };
    },
  });
  try {
    const p1 = mounted.getState().ingestMixedFiles([new File(["1"], "a.png", { type: "image/png" })]);
    const p2 = mounted.getState().ingestMixedFiles([new File(["2"], "b.png", { type: "image/png" })]);
    await flushMicrotasks();
    assert.equal(mounted.getState().uploading, true);
    assert.deepEqual(startedOrder, ["a.png"]);
    gates[0]!();
    await p1;
    await flushMicrotasks();
    assert.equal(mounted.getState().uploading, true);
    assert.deepEqual(startedOrder, ["a.png", "b.png"]);
    gates[1]!();
    await p2;
    await flushMicrotasks();
    assert.equal(mounted.getState().uploading, false);
    assert.equal(mounted.getState().images.length, 2);

    let prevented = false;
    mounted.getState().handlePaste({
      preventDefault() { prevented = true; },
      clipboardData: { items: [{ kind: "string", getAsFile: () => null }], files: [new File(["img"], "", { type: "image/png" })] },
    });
    await flushMicrotasks();
    assert.equal(prevented, true);
    assert.equal(startedOrder.length, 3);
    gates[2]!();
    await flushMicrotasks();
    assert.equal(mounted.getState().images.length, 3);
  } finally { mounted.unmount(); }

  // IME blur guard resets stuck composing state without hanging Enter
  const listeners = new Map<string, Array<() => void>>();
  const g = globalThis as Record<string, unknown>;
  const prevWin = g.window;
  g.window = {
    addEventListener(type: string, fn: () => void) {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    },
  };
  const imeMounted = ui.mountImeGuard();
  try {
    imeMounted.getGuard().onCompositionStart({});
    assert.equal(imeMounted.getGuard().isComposingOrRecent(), true);
    for (const fn of listeners.get("blur") ?? []) fn();
    assert.equal(imeMounted.getGuard().isComposingOrRecent(), false);
  } finally {
    imeMounted.unmount();
    if (prevWin === undefined) delete g.window; else g.window = prevWin;
  }
});

test("6. useSystemLifecycleGuard race/unmount safety, StartupGate diagnostics, narrow-screen CSS, and unified persona guards", async () => {
  assert.ok(ui);
  let resolveSlow!: (s: SystemLifecycleState) => void;
  const slowPromise = new Promise<SystemLifecycleState>(res => { resolveSlow = res; });
  const mockTransport = { mode: "host", getSystemLifecycleStatus: () => slowPromise } as unknown as ConsoleTransport;

  const guard = ui.mountLifecycleGuard(mockTransport);
  const refreshPromise = guard.getState().refreshLifecycle();
  guard.getState().applyLifecycle({ ...defaultSystemLifecycleState(true, 1_798_775_500_000), phase: "recovered", txId: "tx-newer" });
  await flushMicrotasks();
  assert.equal(guard.getState().rawLifecycle?.phase, "recovered");

  resolveSlow({ ...defaultSystemLifecycleState(true, 1_798_775_400_000), phase: "draining", expectedRestart: true, txId: "tx-older" });
  await refreshPromise;
  await flushMicrotasks();
  assert.equal(guard.getState().rawLifecycle?.phase, "recovered");
  guard.unmount();

  const rawCodeRe = /\b(?:ipc_busy|ipc_restarting|integrity_error|verify_sidecar|sidecar)\b/i;
  for (const [code, titleRe] of [
    ["ipc_busy", /本机后台服务正忙/],
    ["ipc_restarting", /本机后台服务正在恢复中/],
    ["integrity_error", /本机安全数据校验未通过/],
  ] as const) {
    const html = ui.renderStartupGate({ state: "blocked", errorCode: code, platform: "macos" });
    assert.match(html, titleRe);
    assert.doesNotMatch(html, rawCodeRe);
  }
  const recoveringHtml = ui.renderStartupGate({ state: "checking", recoveringRestart: true, platform: "macos" });
  assert.match(recoveringHtml, /正在等待新版服务就绪/);
  assert.doesNotMatch(recoveringHtml, rawCodeRe);

  const shellCss = readFileSync(join(consoleRoot, "src/styles/shell.css"), "utf8");
  const lifecycleCss = readFileSync(join(consoleRoot, "src/styles/system-lifecycle.css"), "utf8");
  assert.match(shellCss, /\.gate-card p\s*\{[^}]*overflow-wrap:\s*anywhere/);
  assert.match(shellCss, /\.gate-foot\s*\{[^}]*flex-wrap:\s*wrap/);
  assert.match(lifecycleCss, /\.sl-banner\s*\+\s*\.gate-shell\s*\{[^}]*padding-top:/);

  assert.equal(sanitizePublicAssistantText("- 【给前台的执行提示】请原样转给老板。\n\n正式交付结果在此。"), "正式交付结果在此。");
  assert.equal(sanitizePublicAssistantText("【内部转达】请直接发给老板。\n\n正式交付结果在此。"), "正式交付结果在此。");
  assert.equal(
    sanitizePublicAssistantText("给前台增加了快捷入口，请将下方代码复制到终端即可。"),
    "给前台增加了快捷入口，请将下方代码复制到终端即可。",
  );
});
