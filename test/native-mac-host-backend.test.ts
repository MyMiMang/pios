import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { test, type TestContext } from "node:test";
import {
  PRODUCT_MANIFEST as product,
  type HostBounds, type HostNativeAction, type HostNativeDisplay, type HostWitnessSnapshot, type PrivateBootstrap,
} from "@pios/contracts";
import {
  computeHostNativeActionDigest, createHostNativeClient, createHostWitness,
  createMiniSkydiveMcpClient, HOST_NATIVE_PATH, hostNativeProof, mapHostNativePoint,
  normalizeHostNativeAction,
} from "@pios/platform";
import {
  acquireHostInputLease, checkFocus, checkMiniSkydiveAction, createMiniSkydiveAdapter,
  currentHostInputLeaseOwner, inputSummary, isHostExecutionBackend, parseInput,
} from "@pios/tools";
import { observe, sendInput } from "../packages/tools/src/cua-observation.ts";
import { createNativeMacHostBackend, resolveMacAppAlias } from "../apps/desktop/host-native-backend.ts";

const sig = () => new AbortController().signal;
const hex32 = () => randomBytes(32).toString("hex");
const makeBoot = (): PrivateBootstrap => ({
  identity: {
    productId: product.productId,
    buildId: product.buildId,
    protocolVersion: product.protocolVersion,
    bootId: hex32(),
    instanceId: hex32(),
  },
  port: 53531,
  sessionToken: hex32(),
  challengeSecret: hex32(),
});

const primaryDisplay: HostNativeDisplay = {
  displayId: 1,
  index: 0,
  isPrimary: true,
  logicalBounds: { x: 0, y: 0, width: 1440, height: 900 },
  pixelWidth: 2880,
  pixelHeight: 1800,
  scale: 2,
};
const secondaryDisplay: HostNativeDisplay = {
  displayId: 7,
  index: 1,
  isPrimary: false,
  logicalBounds: { x: -1920, y: -80, width: 1920, height: 1080 },
  pixelWidth: 3840,
  pixelHeight: 2160,
  scale: 2,
};

function makeWitnessSnapshot(overrides: Partial<HostWitnessSnapshot> = {}): HostWitnessSnapshot {
  return {
    platform: "darwin",
    supported: true,
    locked: false,
    secureInput: false,
    sensitive: false,
    frontmostPid: 4242,
    frontmostWindowId: 9001,
    frontmostApp: "Google Chrome",
    frontmostTitle: "Search",
    focusGeneration: "fg-native-1",
    humanInputActive: false,
    humanIdleMs: 5000,
    blockedReasons: [],
    sampledAtMs: Date.now(),
    ...overrides,
  };
}

type MockNativeBridgeState = {
  displays: HostNativeDisplay[];
  activeLease: { id: string; ownerId: string } | null;
  emergencyStop: boolean;
  stopReason: "escape" | "overlay_stop" | "requested" | "human_takeover" | "input_monitor_lost" | null;
  overlays: Record<string, unknown>[];
  actions: Record<string, unknown>[];
  consumedApprovals: Set<string>;
  captureOverride?: Record<string, unknown> | undefined;
  tamperResponseProof?: boolean;
  actionError?: string;
};

async function startMockNativeBridge(t: TestContext, boot: PrivateBootstrap) {
  const state: MockNativeBridgeState = {
    displays: [primaryDisplay, secondaryDisplay],
    activeLease: null,
    emergencyStop: false,
    stopReason: null,
    overlays: [],
    actions: [],
    consumedApprovals: new Set(),
  };
  let port = 0;
  let captureSeq = 0;
  let leaseSeq = 0;
  const nonces = new Set<string>();

  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks);
    const nonce = String(req.headers["x-pios-challenge"] ?? "");
    const stamp = String(req.headers["x-pios-time"] ?? "");
    const auth = String(req.headers.authorization ?? "");
    const expected = "Pios-HMAC " + hostNativeProof(boot, "request", port, nonce, stamp, body);
    if (req.method !== "POST" || req.url !== HOST_NATIVE_PATH || auth !== expected || nonces.has(nonce)) {
      res.writeHead(403, { "Content-Length": 0 });
      res.end();
      return;
    }
    nonces.add(nonce);

    const payload = JSON.parse(body.toString("utf8")) as Record<string, unknown>;
    let reply: Record<string, unknown>;
    switch (payload.op) {
      case "displays":
        reply = { ok: true, displays: state.displays };
        break;
      case "capture": {
        const requested = typeof payload.displayId === "number"
          ? state.displays.find(d => d.displayId === payload.displayId)
          : state.displays.find(d => d.isPrimary);
        if (!requested) {
          reply = { ok: false, code: "display_unavailable" };
        } else {
          reply = {
            ok: true,
            displayId: requested.displayId,
            scale: requested.scale,
            width: 1280,
            height: requested.displayId === 7 ? 720 : 800,
            mimeType: "image/jpeg",
            imageBase64: "/9j/2wBDAA==",
            ax: [{ role: "AXButton", title: "搜索", x: 100, y: 200, width: 80, height: 32 }],
            axTruncated: false,
            logicalBounds: requested.logicalBounds,
            focusGeneration: "fg-native-1",
            captureGeneration: `cap-${++captureSeq}`,
            frontmostApp: "Google Chrome",
            frontmostTitle: "Search",
            frontmostPid: 4242,
            frontmostWindowId: 9001,
            ...state.captureOverride,
          };
        }
        break;
      }
      case "lease_acquire": {
        if (state.emergencyStop) {
          reply = { ok: false, code: "emergency_stopped" };
        } else if (state.activeLease) {
          reply = { ok: false, code: "lease_busy" };
        } else {
          const leaseId = `lease-${++leaseSeq}`;
          state.activeLease = { id: leaseId, ownerId: String(payload.ownerId) };
          reply = { ok: true, leaseId, ownerId: payload.ownerId, ttlMs: payload.ttlMs };
        }
        break;
      }
      case "lease_release": {
        if (!state.activeLease || state.activeLease.id !== payload.leaseId) {
          reply = { ok: false, code: "lease_expired" };
        } else {
          state.activeLease = null;
          reply = { ok: true };
        }
        break;
      }
      case "action": {
        if (state.actionError) {
          reply = { ok: false, code: state.actionError };
          break;
        }
        if (!state.activeLease || state.activeLease.id !== payload.leaseId) {
          reply = { ok: false, code: "lease_expired" };
          break;
        }
        const authorization = payload.authorization as Record<string, unknown>;
        const act = payload.action as HostNativeAction;
        const expectedGeneration = String(payload.expectedGeneration);
        if (authorization.mode === "approved") {
          const id = String(authorization.approvalId);
          const digest = computeHostNativeActionDigest(act, expectedGeneration);
          if (state.consumedApprovals.has(id)) {
            reply = { ok: false, code: "approval_replayed" };
            break;
          }
          if (authorization.actionDigest !== digest) {
            reply = { ok: false, code: "approval_digest_mismatch" };
            break;
          }
          state.consumedApprovals.add(id);
        }
        state.actions.push(payload);
        if (act.kind === "open_app" || act.kind === "activate_app") {
          reply = { ok: true, confirmed: true, appBundleId: act.appNameOrBundleId };
        } else if (act.kind === "type") {
          reply = {
            ok: true,
            confirmed: true,
            insertMethod: act.text.includes("\n") ? "ax_selected_text" : "cgevent_unicode",
          };
        } else {
          reply = { ok: true, confirmed: true };
        }
        break;
      }
      case "overlay":
        if ((payload.phase === "looking" || payload.phase === "acting") &&
          (!state.activeLease || state.activeLease.id !== payload.leaseId)) {
          reply = { ok: false, code: "lease_expired" };
        } else {
          state.overlays.push(payload);
          reply = { ok: true };
        }
        break;
      case "emergency_stop_state":
        if (payload.stop === true) {
          state.emergencyStop = true;
          state.stopReason = "requested";
          state.activeLease = null;
        }
        reply = {
          ok: true,
          emergencyStop: state.emergencyStop,
          humanTakeover: false,
          reason: state.stopReason,
          humanIdleMs: 1200,
        };
        break;
      default:
        reply = { ok: false, code: "bad_request" };
    }

    const out = Buffer.from(JSON.stringify(reply), "utf8");
    const proof = state.tamperResponseProof
      ? "00".repeat(32)
      : hostNativeProof(boot, "response", port, nonce, stamp, out);
    res.writeHead(200, {
      "Content-Type": "application/json",
      "Content-Length": out.length,
      "X-Pios-Proof": proof,
      Connection: "close",
    });
    res.end(out);
  });

  await new Promise<void>(resolve => server.listen(0, product.host, () => resolve()));
  const addr = server.address();
  assert(addr && typeof addr === "object");
  port = addr.port;
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  return { port, state };
}

test("W1 3 组跨端 actionDigest SHA-256 向量逐字节一致 + 字段严格约束与 alt→opt 归一", () => {
  // Vector 1: CRLF/CR multiline UTF-8 text with Chinese + emoji
  assert.equal(
    computeHostNativeActionDigest({ kind: "type", text: "你好\r\nPiOS\r🌱" }, "gen-7"),
    "72007d6289617a246830a737fac0a2f7d1fe51a3841a335565436525c83729c7",
  );
  // Vector 2: scroll with negative float x, -0 y, negative deltaX
  assert.equal(
    computeHostNativeActionDigest(
      { kind: "scroll", displayId: 7, x: -1920.125, y: -0, deltaX: -24, deltaY: 120 },
      "gen-7",
    ),
    "da92f23125d39270763330315f59aa0c03e6504d6faaafe721c9ca860a852f49",
  );
  // Vector 3: hotkey upper/mixed case normalized to lowercase
  assert.equal(
    computeHostNativeActionDigest({ kind: "hotkey", keys: ["CMD", "Shift", "Enter"] }, "gen-7"),
    "d4c59dea39043647e4bc4e332acf815095f9c752782d53420f8c4db768049ab5",
  );

  // alt normalized to opt
  const normalizedHotkey = normalizeHostNativeAction({ kind: "hotkey", keys: ["Alt", "Tab"] });
  assert.deepEqual(normalizedHotkey, { kind: "hotkey", keys: ["opt", "tab"] });

  // Strict field constraints: non-coordinate actions cannot carry displayId / expectedWindowId / expectedAppBundleId
  for (const bad of [
    { kind: "type", text: "abc", displayId: 1 },
    { kind: "hotkey", keys: ["cmd", "c"], expectedWindowId: 42 },
    { kind: "open_app", appNameOrBundleId: "Notes", expectedAppBundleId: "com.apple.Notes" },
    { kind: "click", coordSpace: "image", x: 10, y: 20 }, // image coordSpace requires displayId
    { kind: "open_app", appNameOrBundleId: "bad/app" },
    { kind: "open_app", appNameOrBundleId: "bad|app" },
    { kind: "open_app", appNameOrBundleId: "bad:app" },
  ] as unknown as HostNativeAction[]) {
    assert.throws(() => normalizeHostNativeAction(bad), /invalid_action/);
  }
});

test("Retina 2x/3x 与多屏负坐标双向换算与边界夹取精准对齐 Rust map_point", () => {
  const bounds: HostBounds = { x: -1920, y: -80, width: 1920, height: 1080 };
  for (const frame of [[1280, 720], [1000, 563]] as const) {
    const logical: readonly [number, number] = [-960, 460];
    const image = mapHostNativePoint(bounds, frame, logical, "image");
    assert.deepEqual(image, [frame[0] / 2, frame[1] / 2]);
    assert.deepEqual(mapHostNativePoint(bounds, frame, image!, "logical"), logical);
    assert.deepEqual(mapHostNativePoint(bounds, frame, [-1, -1], "logical"), [-1920, -80]);
    const far = mapHostNativePoint(bounds, frame, [99_999, 99_999], "logical")!;
    assert(far[0] < bounds.x + bounds.width && far[1] < bounds.y + bounds.height);
    assert.equal(mapHostNativePoint(bounds, frame, [Number.NaN, 0], "logical"), null);
  }
  // Object form also supported (Retina 3x)
  const retina3x: HostBounds = { x: 0, y: 0, width: 1280, height: 800 };
  const mapped = mapHostNativePoint(retina3x, { width: 1280, height: 800 }, { x: 640, y: 400 }, "image");
  assert.deepEqual(mapped, [640, 400]);
});

test("真实环回 HMAC 模拟原生桥全 7 个 op、单操作者互斥租约、同代 capture 元数据、中英文别名与剪贴板硬拒", async t => {
  const boot = makeBoot();
  const bridge = await startMockNativeBridge(t, boot);
  const client = createHostNativeClient();
  assert.equal(client.bind(boot, boot.port), "bad_request");
  assert.equal(client.bind(boot, bridge.port), "bound");
  assert.equal(client.bind(boot, bridge.port), "conflict");

  // A native request must not require the old AX-dependent witness. The loopback server only implements /v1/host-native.
  bridge.state.captureOverride = { ax: [] };
  const backend = createNativeMacHostBackend({ client, platform: "darwin" });
  assert.equal(backend.kind, "native_macos");
  assert.equal(isHostExecutionBackend(backend), true);
  assert.equal(backend.available?.(), true);

  // 1) displays + refresh + inspect (multi-display Retina 2x)
  const list = await backend.displays(sig());
  assert.equal(list.length, 2);
  assert.equal(list[1]?.logicalBounds.x, -1920);
  await backend.refresh?.(sig(), false);
  const focus = backend.inspect();
  assert.equal(focus.generation, "fg-native-1");
  assert.equal(focus.displays.length, 2);
  assert.equal(focus.displays[1]?.x, -1920);
  assert.equal(backend.lastCapture()?.captureGeneration, "cap-1");

  // 2) Screen captures a fresh frame, with the same focus generation as refresh.
  const screen = await backend.screen("fg-native-1", sig());
  assert.equal(screen.display, "1");
  assert.equal(screen.scale, 2);
  assert.equal(screen.captureGeneration, "cap-2");
  assert.equal(screen.image?.mimeType, "image/jpeg");
  assert.equal(screen.axTruncated, false);
  assert.deepEqual(screen.elements, []);

  // Fail-closed when capture focusGeneration drifts from expectedGeneration
  bridge.state.captureOverride = { focusGeneration: "fg-drifted" };
  await assert.rejects(backend.screen("fg-native-1", sig()), /focus_changed/);
  bridge.state.captureOverride = { focusGeneration: "" };
  await assert.rejects(backend.capture(undefined, sig()), /capture_failed/);
  bridge.state.captureOverride = undefined;

  // 3) All input actions: click (image coordSpace -> uses captureGeneration), double_click, right_click, drag (secondary negative origin), scroll, long Chinese+English & multiline type, approved hotkey
  await backend.input({ kind: "click", display: "1", coordSpace: "image", x: 320, y: 240 }, "fg-native-1", sig());
  assert.equal(bridge.state.actions.at(-1)?.expectedGeneration, screen.captureGeneration);

  await backend.input({ kind: "double_click", display: "1", x: 100, y: 120 }, "fg-native-1", sig());
  await backend.input({ kind: "right_click", display: "1", x: 100, y: 120 }, "fg-native-1", sig());
  await backend.input({ kind: "drag", display: "7", x: -1200, y: 100, toX: -800, toY: 300 }, "fg-native-1", sig());
  await backend.input({ kind: "scroll", display: "1", x: 200, y: 300, direction: "down", amount: 4 }, "fg-native-1", sig());
  bridge.state.actionError = "secure_input_active";
  await assert.rejects(backend.input({ kind: "type", text: "普通文字" }, "fg-native-1", sig()), /secure_input/);
  delete bridge.state.actionError;

  const longChinese = "这是一段超过48字符的中英文多行输入验证文本 Hello PiOS Native Engine!\n第二行继续输入 🌱".repeat(2);
  await backend.input({ kind: "type", text: longChinese }, "fg-native-1", sig());
  const lastTypePayload = bridge.state.actions.at(-1)?.action as Record<string, unknown>;
  assert.equal(lastTypePayload.kind, "type");
  assert.equal(lastTypePayload.displayId, undefined);
  assert.equal(lastTypePayload.expectedWindowId, undefined);

  // Approved hotkey with exact W1 digest & replay rejection
  const submitAction: HostNativeAction = { kind: "hotkey", keys: ["cmd", "enter"] };
  const submitDigest = computeHostNativeActionDigest(submitAction, "fg-native-1");
  await backend.input(
    { kind: "hotkey", keys: ["cmd", "enter"] },
    "fg-native-1",
    sig(),
    undefined,
    { mode: "approved", approvalId: "ap-1", actionDigest: submitDigest },
  );
  await assert.rejects(
    backend.input(
      { kind: "hotkey", keys: ["cmd", "enter"] },
      "fg-native-1",
      sig(),
      undefined,
      { mode: "approved", approvalId: "ap-1", actionDigest: submitDigest },
    ),
    /approval_replayed/,
  );

  // 4) Chinese/English app alias resolution + hard block on sensitive apps
  const openRes = await backend.openApp("微信", { expectedGeneration: "fg-native-1" }, sig());
  assert.equal(openRes.appBundleId, "com.tencent.xinWeChat");
  const activateRes = await backend.openApp("备忘录", { activateOnly: true, expectedGeneration: "fg-native-1" }, sig());
  assert.equal(activateRes.appBundleId, "com.apple.Notes");
  assert.equal(resolveMacAppAlias("谷歌浏览器"), "com.google.Chrome");
  assert.equal(resolveMacAppAlias("访达"), "com.apple.finder");

  const actionsBeforeBlocked = bridge.state.actions.length;
  await assert.rejects(backend.openApp("系统设置", { expectedGeneration: "fg-native-1" }, sig()), /sensitive_window/);
  await assert.rejects(backend.openApp("System Settings", { expectedGeneration: "fg-native-1" }, sig()), /sensitive_window/);
  await assert.rejects(backend.openApp("Keychain Access", { expectedGeneration: "fg-native-1" }, sig()), /sensitive_window/);
  // Clipboard hard-rejected with zero wire dispatch
  assert.throws(() => backend.validate?.({ kind: "clipboard", text: "secret" }), /disallowed_tool/);
  await assert.rejects(backend.input({ kind: "clipboard", text: "secret" }, "fg-native-1", sig()), /disallowed_tool/);
  assert.equal(bridge.state.actions.length, actionsBeforeBlocked);

  // 5) Explicit lease_acquire / lease_release + overlay + process lease mutual exclusion
  const lease = await backend.acquireLease("voice-operator", 10_000, sig());
  await assert.rejects(backend.acquireLease("agent-operator", 10_000, sig()), /lease_busy/);
  await backend.setOverlay({ phase: "acting", text: "正在点击", leaseId: lease.leaseId }, sig());
  await assert.rejects(backend.setOverlay({ phase: "looking" }, sig()), /lease_busy/);
  await backend.releaseLease(lease.leaseId, sig());

  const processLease = acquireHostInputLease("voice-session");
  try {
    assert.equal(currentHostInputLeaseOwner(), "voice-session");
    await assert.rejects(backend.screen("fg-native-1", sig()), /lease_busy/);
  } finally {
    processLease.release();
  }

  // 6) emergency_stop_state: query, stop: true, and never stop: false
  const initialStop = await backend.emergencyStopState(sig());
  assert.equal(initialStop.emergencyStop, false);
  await assert.rejects(client.emergencyStopState(sig(), { stop: false }), /requires_local_resume/);
  const stopped = await backend.emergencyStopState(sig(), { stop: true });
  assert.equal(stopped.emergencyStop, true);
  assert.equal(stopped.reason, "requested");
  await assert.rejects(backend.acquireLease("after-stop", 5000, sig()), /emergency_stopped/);

  // 7) Tampered response HMAC rejected fail-closed
  bridge.state.tamperResponseProof = true;
  await assert.rejects(backend.displays(sig()), /witness_unavailable/);
  client.close();
  assert.equal(backend.available?.(), false);
});

test("工具层解死锁: parseInput/checkFocus/inputSummary + miniskydive Retina 多屏 + cua-observation 可选截图", async () => {
  // 1) parseInput & inputSummary extended actions, coordSpace, arbitrary Chinese multiline type, extended hotkeys
  const drag = parseInput({ kind: "drag", display: "7", coordSpace: "logical", x: -1500, y: 100, toX: -900, toY: 400 });
  assert.equal(drag.kind, "drag");
  assert(inputSummary(drag).includes("拖拽"));
  const dbl = parseInput({ kind: "double_click", display: "1", coordSpace: "image", x: 300, y: 200 });
  assert(inputSummary(dbl).includes("双击"));
  const rclick = parseInput({ kind: "right_click", display: "1", x: 50, y: 60 });
  assert(inputSummary(rclick).includes("右击"));
  const longMultiline = parseInput({ kind: "type", text: "第一行中文测试内容超过四十八个字符 ABCDEFGHIJKLMNOPQRSTUVWXYZ\n第二行🌱" });
  assert.equal(longMultiline.kind, "type");
  for (const keys of [["opt", "tab"], ["alt", "f4"], ["cmd", "return"], ["pageup"], ["pagedown"], ["home"], ["end"], ["f12"]]) {
    assert.equal(parseInput({ kind: "hotkey", keys }).kind, "hotkey");
  }
  assert.throws(() => parseInput({ kind: "hotkey", keys: ["opt", "alt", "a"] }), /invalid_keys/);

  checkFocus({
    locked: false, sensitive: false, secureInput: false, application: "Chrome", title: "Home",
    generation: "g1",
    displays: [
      { id: "1", width: 1440, height: 900, scale: 2, x: 0, y: 0, isPrimary: true },
      { id: "7", width: 1920, height: 1080, scale: 2, x: -1920, y: -80, isPrimary: false },
    ],
  }, drag);

  // 2) miniskydive-adapter works on Retina scale=2 multi-display, still blocks computer_delegate & >48-char MCP clipboard fallback
  const expected = makeWitnessSnapshot();
  const witness = createHostWitness({ platform: "darwin", probe: () => ({ ...expected, sampledAtMs: Date.now() }) });
  const mcpClient = createMiniSkydiveMcpClient(() => ({
    async request(message) {
      if (message.method === "initialize") {
        return {
          id: message.id, jsonrpc: "2.0",
          result: { protocolVersion: "2024-11-05", serverInfo: { name: "skydive-computer-use", version: "0.1.0" }, capabilities: { tools: {} } },
        };
      }
      const params = message.params as Record<string, unknown>;
      return {
        id: message.id, jsonrpc: "2.0",
        result: {
          isError: false,
          content: params.name === "computer_screenshot"
            ? [
              { type: "text", text: "Screenshot seq=1 resolution=1280x800 px (X in 0..1280, Y in 0..800)." },
              { type: "image", mimeType: "image/jpeg", data: "/9j/2Q==" },
            ]
            : [{ type: "text", text: "ok" }],
        },
      };
    },
    async notify() {},
    async close() {},
  }));
  const adapter = createMiniSkydiveAdapter({
    platform: "darwin",
    witness,
    client: mcpClient,
    displays: () => [
      { id: "primary", width: 1440, height: 900, scale: 2, isPrimary: true },
      { id: "secondary", width: 1920, height: 1080, scale: 2, isPrimary: false },
    ],
    audit() {},
  });
  await adapter.backend.refresh?.(sig(), false);
  const shot = await adapter.backend.screen(expected.focusGeneration, sig());
  assert.equal(shot.scale, 2);
  assert.equal(shot.image?.width, 1280);
  await assert.rejects(adapter.perform("computer_delegate", {}, expected, sig()), /disallowed_tool/);
  assert.throws(() => checkMiniSkydiveAction("computer_delegate", {}), /disallowed_tool/);
  // miniskydive-mcp ASCII 48-char guard stays intact
  assert.throws(() => checkMiniSkydiveAction("batch_actions", { actions: [{ verb: "type", text: "中文" }] }), /disallowed_tool/);
  assert.throws(() => checkMiniSkydiveAction("batch_actions", { actions: [{ verb: "type", text: "a".repeat(49) }] }), /disallowed_tool/);
  // Unsupported new InputAction variants cleanly rejected on miniskydive backend
  assert.throws(() => adapter.backend.validate?.(drag), /disallowed_tool/);
  assert.throws(() => adapter.backend.validate?.(dbl), /disallowed_tool/);

  // 3) cua-observation: includeScreenshot: true requests screenshot & parses image; sendInput rejects drag cleanly
  const cuaCalls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const fakeSession = {
    id: "sess-1",
    needsPermissions: false,
    first: { pid: 123, windowId: 47, locked: false, secureInput: false as const },
    ended: sig(),
    async witness() { return { pid: 123, windowId: 47, locked: false, secureInput: false as const }; },
    async call(name: string, args: Record<string, unknown>) {
      cuaCalls.push({ name, args });
      if (name === "list_apps") return { apps: [{ pid: 123, name: "Editor", active: true, running: true }] };
      if (name === "list_windows") {
        return {
          windows: [{
            pid: 123, app_name: "Editor", window_id: 47, title: "Doc",
            is_on_screen: true, z_index: 1, bounds: { x: 0, y: 0, width: 800, height: 600 },
          }],
        };
      }
      if (name === "get_screen_size") return { width: 1440, height: 900, scale_factor: 2 };
      if (name === "get_window_state") {
        return {
          pid: 123, window_id: 47, app_name: "Editor", window_title: "Doc",
          window_bounds: { x: 0, y: 0, width: 800, height: 600 }, secure_input: false,
          elements: [{ role: "button", label: "Save", enabled: true }],
          screenshot: { mimeType: "image/jpeg", base64: "/9j/2Q==", width: 800, height: 600 },
        };
      }
      return { effect: "confirmed", committed: "committed" };
    },
    async stop() {},
  };
  const observed = await observe(fakeSession as unknown as Parameters<typeof observe>[0], sig(), { includeScreenshot: true });
  const winStateCall = cuaCalls.find(c => c.name === "get_window_state");
  assert.equal(winStateCall?.args.include_screenshot, true);
  assert.equal(observed.image?.mimeType, "image/jpeg");
  assert.equal(observed.image?.width, 800);

  // sendInput handles double_click/right_click cleanly and rejects drag without falling through to type_text
  await sendInput(fakeSession as unknown as Parameters<typeof sendInput>[0], observed,
    { kind: "double_click", display: "primary", x: 100, y: 120 }, sig());
  assert.equal(cuaCalls.at(-1)?.name, "click");
  assert.equal(cuaCalls.at(-1)?.args.count, 2);
  await sendInput(fakeSession as unknown as Parameters<typeof sendInput>[0], observed,
    { kind: "right_click", display: "primary", x: 100, y: 120 }, sig());
  assert.equal(cuaCalls.at(-1)?.args.button, "right");
  const beforeDrag = cuaCalls.length;
  await assert.rejects(
    sendInput(fakeSession as unknown as Parameters<typeof sendInput>[0], observed,
      { kind: "drag", display: "primary", x: 100, y: 120, toX: 200, toY: 220 }, sig()),
    /unsupported_action/,
  );
  assert.equal(cuaCalls.length, beforeDrag);
});
