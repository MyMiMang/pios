import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { CompanyError } from "@pios/company";
import {
  PRODUCT_MANIFEST as product, defaultVoiceHotkeyShortcut, isValidVoiceHotkeyShortcut, normalizeVoiceHotkeyShortcut,
  type HostNativeAxElement, type HostNativeDisplay, type ModelPick, type PrivateBootstrap, type Run,
} from "@pios/contracts";
import type { Runtime } from "@pios/runtime";
import { createHostNativeClient, HOST_NATIVE_PATH, hostNativeProof } from "@pios/platform";
import { executeGuardedHost, type GuardedHostContext } from "../apps/desktop/host-action-executor.ts";
import { createNativeMacHostBackend } from "../apps/desktop/host-native-backend.ts";
import { runVoiceMode } from "../apps/desktop/voice-mode-runner.ts";
import { createVoiceService } from "../apps/desktop/voice.ts";
import { environment } from "./runtime-support.ts";

test("voice hotkey aliases, supported keys and reserved combinations match the native parser", () => {
  const aliases = " shift + alt + control + super + f12 ";
  for (const platform of ["macos", "darwin", "linux", undefined] as const) {
    assert.equal(defaultVoiceHotkeyShortcut(platform), "Option+Space");
    assert.equal(normalizeVoiceHotkeyShortcut(aliases, platform), "Cmd+Ctrl+Option+Shift+F12");
  }
  for (const platform of ["win32", "windows"] as const) {
    assert.equal(defaultVoiceHotkeyShortcut(platform), "Ctrl+Shift+Space");
    assert.equal(normalizeVoiceHotkeyShortcut(aliases, platform), "Cmd+Ctrl+Alt+Shift+F12");
  }
  const supported = ["Space", ..."ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789", ...Array.from({ length: 12 }, (_, i) => `F${i + 1}`)];
  for (const platform of ["darwin", "win32"] as const) {
    const alt = platform === "win32" ? "Alt" : "Option";
    for (const key of supported) assert.equal(normalizeVoiceHotkeyShortcut(`option+control+${key.toLowerCase()}`, platform), `Ctrl+${alt}+${key}`);
    const allowed: readonly (readonly [string, string])[] = [["Cmd+Shift+A", "Cmd+Shift+A"], ["Shift+Command+C", "Cmd+Shift+C"],
      ["Cmd+Ctrl+C", "Cmd+Ctrl+C"], ["Shift+Space", "Shift+Space"], ["Shift+F12", "Shift+F12"],
      ["alt+shift+f4", `${alt}+Shift+F4`], ["Ctrl+Q", "Ctrl+Q"], ["\u0085control\u00a0+\u20091", "Ctrl+1"],
      [`Ctrl+F1${" ".repeat(89)}`, "Ctrl+F1"], [`Ctrl+F1${"\u00a0".repeat(44)} `, "Ctrl+F1"]];
    for (const [raw, canonical] of allowed) {
      assert.equal(normalizeVoiceHotkeyShortcut(raw, platform), canonical, raw);
      assert.equal(isValidVoiceHotkeyShortcut(raw, platform), true, raw);
    }
    for (const raw of ["", " ", "A", "SPACE", "Ctrl", "Cmd+", "+A", "Ctrl++A", "hyper+A", "Cmd+Super+A", "Option+Alt+B",
      "Control+ctrl+F1", "Alt+F4", "Option+F4", "Alt+Tab", "Ctrl+Alt+Delete", "Ctrl+Shift+Escape", "Cmd+Space", "Cmd+F0",
      "Cmd+F13", "Cmd+F01", "Cmd+AA", "Ctrl+ı", "Ctrl+ſ", "Ctrl+Ａ", "\ufeffCtrl+F1", `Ctrl+F1${" ".repeat(90)}`,
      `Ctrl+F1${"\u00a0".repeat(45)}`, ...[..."QWHM"].map(key => `Meta+${key}`),
      ...["Cmd", "Ctrl"].flatMap(mod => [..."CVXAZ"].map(key => `${mod}+${key}`)),
      ...[..."ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"].map(key => `Shift+${key}`)]) {
      assert.equal(normalizeVoiceHotkeyShortcut(raw, platform), null, raw);
      assert.equal(isValidVoiceHotkeyShortcut(raw, platform), false, raw);
    }
  }
});

for (const platform of ["darwin", "win32"] as const) {
  test(`voice config on ${platform} persists and clears shortcuts; a corrupt shortcut does not discard other settings`, async t => {
    const { writer, runtime } = environment(t);
    const open = () => createVoiceService(writer, runtime, { platform });
    const path = join(writer.root, "voice-config.json");
    const voice = open();
    const readDisk = () => JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    const expected = platform === "win32" ? "Alt+Shift+V" : "Option+Shift+V";
    assert.equal((await voice.getConfig()).hotkeyShortcut, null);
    await voice.setConfig({ hotkeyShortcut: " shift + option + v ", enabled: true, hotkeyEnabled: false, localLocale: "en-US" });
    assert.equal(readDisk().hotkeyShortcut, expected);
    assert.equal((await open().getConfig()).hotkeyShortcut, expected);
    writeFileSync(path, JSON.stringify({ ...readDisk(), hotkeyShortcut: " Shift + Alt + v " }));
    assert.equal((await open().getConfig()).hotkeyShortcut, expected);
    for (const patch of [{ hotkeyShortcut: "Ctrl+C" }, { hotkeyShortcut: " " }, JSON.parse('{"hotkeyShortcut":42}') as unknown]) {
      await assert.rejects(voice.setConfig({ ...(patch as { hotkeyShortcut: string }), enabled: false }), (err: unknown) =>
        err instanceof CompanyError && err.code === "bad_request" && /该快捷键不可用/.test(err.presentation?.userDetail ?? ""));
      assert.equal(readDisk().enabled, true);
      assert.equal((await open().getConfig()).hotkeyShortcut, expected);
    }
    for (const reset of [null, ""]) {
      await voice.setConfig({ hotkeyShortcut: "Alt+Shift+V" });
      assert.equal((await voice.setConfig({ hotkeyShortcut: reset })).hotkeyShortcut, null);
      assert.equal(readDisk().hotkeyShortcut, null);
      assert.equal((await open().getConfig()).hotkeyShortcut ?? defaultVoiceHotkeyShortcut(platform),
        platform === "win32" ? "Ctrl+Shift+Space" : "Option+Space");
    }
    for (const damaged of ["Shift+1", { unexpected: true }]) {
      writeFileSync(path, JSON.stringify({ ...readDisk(), hotkeyShortcut: damaged }));
      assert.partialDeepStrictEqual(await open().getConfig(), {
        hotkeyShortcut: null, enabled: true, hotkeyEnabled: false, localLocale: "en-US",
      });
    }
  });
}

const secondary: HostNativeDisplay = {
  displayId: 7, index: 2, isPrimary: false, scale: 2, pixelWidth: 2560, pixelHeight: 1440,
  logicalBounds: { x: 0, y: 0, width: 1280, height: 720 },
};
const primary: HostNativeDisplay = {
  displayId: 1, index: 1, isPrimary: true, scale: 1, pixelWidth: 1440, pixelHeight: 900,
  logicalBounds: { x: -1440, y: 0, width: 1440, height: 900 },
};
const inventory = [primary, secondary];

// Exercise the real HTTP/HMAC client and desktop executor without producing an OS click.
async function startBridge(t: TestContext) {
  const hex = () => randomBytes(32).toString("hex");
  const boot: PrivateBootstrap = {
    identity: { productId: product.productId, buildId: product.buildId, protocolVersion: product.protocolVersion,
      bootId: hex(), instanceId: hex() },
    sessionToken: hex(), challengeSecret: hex(), port: 53531,
  };
  const state: { frameDisplays: unknown; ax: HostNativeAxElement[]; actions: Record<string, unknown>[] } = {
    frameDisplays: inventory, ax: [], actions: [],
  };
  let port = 0, capture = 0;
  const requests = new Set<string>();
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) { assert(Buffer.isBuffer(chunk)); chunks.push(chunk); }
    const body = Buffer.concat(chunks);
    const nonce = String(req.headers["x-pios-challenge"]), stamp = String(req.headers["x-pios-time"]);
    if (req.method !== "POST" || req.url !== HOST_NATIVE_PATH || requests.has(nonce) ||
        req.headers.authorization !== `Pios-HMAC ${hostNativeProof(boot, "request", port, nonce, stamp, body)}`) {
      res.writeHead(403).end();
      return;
    }
    requests.add(nonce);
    const payload = JSON.parse(body.toString("utf8")) as Record<string, unknown>;
    let reply: Record<string, unknown> = { ok: true };
    switch (payload.op) {
      case "displays": reply.displays = inventory; break;
      case "capture": {
        const d = payload.displayId === undefined ? secondary : inventory.find(item => item.displayId === payload.displayId);
        reply = d ? { ok: true, displayId: d.displayId, scale: d.scale, logicalBounds: d.logicalBounds,
          width: d.logicalBounds.width, height: d.logicalBounds.height, mimeType: "image/jpeg", imageBase64: "/9j/2wBDAA==",
          ax: state.ax, axTruncated: false, frontmostApp: "Notes", frontmostTitle: "Work", frontmostPid: 4242, frontmostWindowId: 9001,
          focusGeneration: "focus", captureGeneration: `frame-${++capture}`, displays: state.frameDisplays }
          : { ok: false, code: "display_unavailable" };
        break;
      }
      case "emergency_stop_state": Object.assign(reply, { emergencyStop: false, humanTakeover: false, reason: null, humanIdleMs: 1200 }); break;
      case "lease_acquire": Object.assign(reply, { leaseId: "lease-1", ownerId: payload.ownerId, ttlMs: payload.ttlMs }); break;
      case "lease_release": break;
      case "action": state.actions.push(payload); reply.confirmed = true; break;
      default: reply = { ok: false, code: "bad_request" };
    }
    const bytes = Buffer.from(JSON.stringify(reply));
    res.writeHead(200, { "Content-Type": "application/json", "Content-Length": bytes.length, Connection: "close",
      "X-Pios-Proof": hostNativeProof(boot, "response", port, nonce, stamp, bytes) }).end(bytes);
  });
  await new Promise<void>(resolve => server.listen(0, product.host, resolve));
  const address = server.address();
  assert(address && typeof address === "object");
  port = address.port;
  const client = createHostNativeClient();
  t.after(() => { client.close(); return new Promise<void>(resolve => server.close(() => resolve())); });
  assert.equal(client.bind(boot, port), "bound");
  return { client, state, backend: createNativeMacHostBackend({ client, platform: "darwin" }) };
}

test("HMAC loopback forwards the foreground display and targets the screenshot when display is omitted", async t => {
  const { backend, state } = await startBridge(t);
  const context: GuardedHostContext = { run: { id: randomUUID(), attempt: 1 } as Run, source: "fast",
    nativeBackend: backend, signal: new AbortController().signal, enabled: () => true, assertLive() {} };
  const screen = await executeGuardedHost({ name: "pi.host.screen", args: {} }, context);
  // A secondary display at (0, 0) must use native isPrimary, not the coordinate heuristic.
  assert.partialDeepStrictEqual(screen.value, { display: "7", isPrimary: false, captureGeneration: "frame-1" });
  assert.deepEqual(backend.lastCapture()?.displays, inventory);
  const args = { kind: "click", x: 16, y: 24, coordSpace: "image" };
  assert.deepEqual(backend.toNativeAction({ kind: "click", x: 16, y: 24, coordSpace: "image", display: "primary" }),
    { kind: "click", x: 16, y: 24, coordSpace: "image", displayId: 1 });
  const screenshotContext = { ...context, expectedGeneration: "frame-1" };
  const explicit = await executeGuardedHost({ name: "pi.host.input", args: { ...args, display: "primary" } }, screenshotContext);
  assert.partialDeepStrictEqual(explicit.value, { ok: false, denied: true, reason: "focus_changed" });
  assert.equal(state.actions.length, 0);
  const implicit = await executeGuardedHost({ name: "pi.host.input", args }, screenshotContext);
  assert.deepEqual(implicit.value, { confirmed: true });
  assert.equal(state.actions.length, 1);
  assert.partialDeepStrictEqual(state.actions[0], {
    expectedGeneration: "frame-1", action: { ...args, displayId: 7 }, authorization: { mode: "direct_safe" },
  });
});

test("an explicit cross-display image click is denied before forced confirmation", async t => {
  const { backend, state } = await startBridge(t);
  state.ax = [{ role: "AXButton", title: "Send", x: 8, y: 16, width: 36, height: 24 }];
  const approvals: (boolean | undefined)[] = [];
  const context: GuardedHostContext = { run: { id: randomUUID(), attempt: 1 } as Run, source: "fast",
    nativeBackend: backend, signal: new AbortController().signal, enabled: () => true, assertLive() {},
    async authorize(options) { approvals.push(options?.forceConfirm); return false; } };
  const screen = await executeGuardedHost({ name: "pi.host.screen", args: {} }, context);
  assert.partialDeepStrictEqual(screen.value, { display: "7", captureGeneration: "frame-1" });
  const screenshotContext = { ...context, expectedGeneration: "frame-1" };
  const click = { kind: "click", x: 16, y: 24, coordSpace: "image" };
  const cross = await executeGuardedHost({ name: "pi.host.input", args: { ...click, display: "primary" } }, screenshotContext);
  assert.partialDeepStrictEqual(cross.value, { ok: false, denied: true, reason: "focus_changed" });
  assert.deepEqual(approvals, []);
  assert.equal(state.actions.length, 0);
  // Control: the same image point on the captured display is genuinely force_confirm.
  const same = await executeGuardedHost({ name: "pi.host.input", args: { ...click, display: "7" } }, screenshotContext);
  assert.deepEqual(same.value, { ok: false, denied: true, reason: "owner_denied" });
  assert.deepEqual(approvals, [true]);
  assert.equal(state.actions.length, 0);
});

test("HMAC capture rejects malformed display arrays and refresh does not cache a drifted frame", async t => {
  const { client, backend, state } = await startBridge(t);
  assert(backend.refresh);
  const refresh = backend.refresh.bind(backend);
  const signal = new AbortController().signal;
  const first = await client.capture(undefined, signal);
  assert.deepEqual(first.displays, inventory);
  assert(Object.isFrozen(first.displays) && Object.isFrozen(first.displays?.[0]) && Object.isFrozen(first.displays?.[0]?.logicalBounds));
  for (const invalid of [null, {}, [], Array(17).fill(primary), [primary, null], [primary, { ...secondary, scale: "2" }],
    [primary, { ...secondary, logicalBounds: { ...secondary.logicalBounds, width: 0 } }]]) {
    state.frameDisplays = invalid;
    await assert.rejects(client.capture(undefined, signal), { code: "capture_failed" });
  }
  state.frameDisplays = Array.from({ length: 16 }, (_, i) => ({ ...secondary, displayId: i + 1, index: i + 1 }));
  assert.equal((await client.capture(undefined, signal)).displays?.length, 16);
  state.frameDisplays = undefined;
  assert.equal(Object.hasOwn(await client.capture(undefined, signal), "displays"), false);
  await refresh(signal, false);
  assert.equal(backend.inspect().displays.length, 2);
  state.frameDisplays = inventory;
  await refresh(signal, true);
  const last = backend.lastCapture();
  state.frameDisplays = [primary, { ...secondary, logicalBounds: { ...secondary.logicalBounds, y: -30 } }];
  await assert.rejects(refresh(signal, true), { message: "focus_changed" });
  assert.equal(backend.lastCapture(), last);
  assert.deepEqual(backend.inspect().displays.map(d => d.y), [0, 0]);
});

test("fast voice mode end-to-end hits secondary display when display is omitted and rejects cross-display before approval", async t => {
  const { backend, state } = await startBridge(t);
  const pick: ModelPick = { provider: "fixture", model: "fixture", fast: false, thinking: "medium" };
  type StreamArgs = Parameters<Runtime["streamModelText"]>;
  const makeRuntime = (replies: string[]) => ({
    streamModelText: Object.assign(async (...args: StreamArgs) => {
      const next = replies.shift();
      assert.notEqual(next, undefined);
      args[6](next!);
      return next!;
    }, { available() {}, diagnose: () => ({ ok: true } as const) }),
  }) as unknown as Runtime;
  const approvals: (boolean | undefined)[] = [];
  const run = { id: randomUUID(), attempt: 1 } as Run;
  const host: Parameters<typeof runVoiceMode>[4]["host"] = (name, args, signal, generation, userIntent) =>
    executeGuardedHost({ name, args }, {
      run, source: "fast", nativeBackend: backend, signal, enabled: () => true, assertLive() {},
      ...(generation === undefined ? {} : { expectedGeneration: generation }),
      ...(userIntent === undefined ? {} : { userIntent }),
      async authorize(options) { approvals.push(options?.forceConfirm); return false; },
    });

  // 1) Omitting display in fast JSON resolves to the foreground secondary display (displayId 7).
  const okRes = await runVoiceMode("点击搜索框", makeRuntime([
    JSON.stringify({ status: "act", actions: [{ kind: "click", x: 16, y: 24, coordSpace: "image" }] }),
    JSON.stringify({ status: "done", reply: "已点到副屏搜索框。" }),
  ]), pick, new AbortController().signal, {
    report() {}, host, async pios() { return assert.fail("unexpected PiOS step"); },
  });
  assert.equal(okRes.effect, "confirmed");
  assert.equal(state.actions.length, 1);
  assert.partialDeepStrictEqual(state.actions[0], {
    expectedGeneration: "frame-1",
    action: { kind: "click", x: 16, y: 24, coordSpace: "image", displayId: 7 },
    authorization: { mode: "direct_safe" },
  });

  // 2) Explicit cross-display image click is rejected before forced confirmation and native dispatch.
  state.ax = [{ role: "AXButton", title: "Send", x: 8, y: 16, width: 36, height: 24 }];
  await assert.rejects(runVoiceMode("点击发送按钮", makeRuntime([
    JSON.stringify({ status: "act", actions: [{ kind: "click", x: 16, y: 24, coordSpace: "image", display: "primary" }] }),
  ]), pick, new AbortController().signal, {
    report() {}, host, async pios() { return assert.fail("unexpected PiOS step"); },
  }), { reason: "need_user" });
  assert.deepEqual(approvals, []);
  assert.equal(state.actions.length, 1);
});
