import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { createServer, request, type IncomingMessage, type ServerResponse } from "node:http";
import { test, type TestContext } from "node:test";
import {
  BUSINESS_PATH, PRODUCT_MANIFEST as product,
  type HostNativeAction, type HostNativeDisplay, type HostWitnessSnapshot, type PrivateBootstrap,
} from "../packages/contracts/src/index.ts";
import {
  commandClient, computeHostNativeActionDigest, createHostNativeClient, createHostWitness,
  createMiniSkydiveMcpClient, HOST_NATIVE_PATH, hostNativeProof, hostPlatform,
} from "../packages/platform/src/index.ts";
import { commandProof } from "../packages/platform/src/business.ts";
import { createMiniSkydiveAdapter } from "../packages/tools/src/miniskydive-adapter.ts";
import { createChatApprovals } from "../apps/desktop/chat-approvals.ts";
import { createChatTools } from "../apps/desktop/chat-tools.ts";
import { createLearning } from "../apps/desktop/learning.ts";
import { createNativeMacHostBackend } from "../apps/desktop/host-native-backend.ts";
import { createHostActionGuard, createHostWitnessBridge, hostWitnessProof } from "../apps/desktop/host-witness-bridge.ts";
import { startHost } from "../apps/desktop/host.ts";
import { toolDispatcher } from "../apps/desktop/tool-dispatch.ts";
import { createFastDecoder, parseLine } from "../apps/desktop/voice-mode-ndjson.ts";
import { runVoiceMode } from "../apps/desktop/voice-mode-runner.ts";
import { createPiWorkspaceConfig } from "../packages/pi-adapter/src/index.ts";
import { binding } from "./company-support.ts";
import { api, array, chatReply, model, obj, ok, server } from "./runtime-support.ts";
import { setup } from "./scenario.ts";
import { fixture } from "./support.ts";
import { lab, poll } from "./tools-support.ts";

const isDarwin = process.platform === "darwin";
const sig = () => new AbortController().signal;
const hex32 = () => randomBytes(32).toString("hex");
const tinyJpeg = "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==";

const primaryDisplay: HostNativeDisplay = {
  displayId: 1, index: 0, isPrimary: true,
  logicalBounds: { x: 0, y: 0, width: 1440, height: 900 }, pixelWidth: 2880, pixelHeight: 1800, scale: 2,
};
const secondaryDisplay: HostNativeDisplay = {
  displayId: 7, index: 1, isPrimary: false,
  logicalBounds: { x: -1920, y: -80, width: 1920, height: 1080 }, pixelWidth: 3840, pixelHeight: 2160, scale: 2,
};

type DualBridgeState = {
  witnessCalls: number;
  captureCalls: number;
  frontmostApp: string;
  frontmostTitle: string;
  focusGeneration: string;
  frontmostWindowId: number;
  frontmostPid: number;
  ax: { role: string; title: string; x: number; y: number; width: number; height: number }[];
  activeLease: { id: string; ownerId: string } | null;
  emergencyStop: boolean;
  humanTakeover: boolean;
  stopReason: "escape" | "overlay_stop" | "requested" | "human_takeover" | "input_monitor_lost" | null;
  stopTriggers: number;
  overlays: { phase: string; text?: string; leaseId?: string }[];
  actions: { leaseId: string; expectedGeneration: string; authorization: Record<string, unknown>; action: HostNativeAction }[];
  consumedApprovals: Set<string>;
  captureError?: string | undefined;
  approvalIdle?: number[];
  restoredTitle?: string;
};

async function startDualNativeBridge(t: TestContext, getBoot: () => PrivateBootstrap) {
  const state: DualBridgeState = {
    witnessCalls: 0, captureCalls: 0, frontmostApp: "Notes", frontmostTitle: "Meeting Notes",
    focusGeneration: "fg-1", frontmostWindowId: 101, frontmostPid: 500,
    ax: [
      { role: "AXButton", title: "保存草稿", x: 100, y: 120, width: 120, height: 36 },
      { role: "AXButton", title: "确认付款", x: 300, y: 120, width: 120, height: 36 },
      { role: "AXButton", title: "删除", x: 500, y: 120, width: 80, height: 36 },
    ],
    activeLease: null, emergencyStop: false, humanTakeover: false, stopReason: null,
    stopTriggers: 0, overlays: [], actions: [], consumedApprovals: new Set(),
  };
  let port = 0, leaseSeq = 0, captureSeq = 0;
  const nonces = new Set<string>();
  const frames = new Map<string, { focusGeneration: string; displayId: number }>();

  const srv = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks), boot = getBoot();
    const nonce = String(req.headers["x-pios-challenge"] ?? ""), stamp = String(req.headers["x-pios-time"] ?? "");
    const auth = String(req.headers.authorization ?? "");
    if (req.method !== "POST" || !nonce || nonces.has(nonce)) { res.writeHead(403, { "Content-Length": 0 }); res.end(); return; }
    if (req.url === "/v1/host-witness") {
      if (auth !== "Pios-HMAC " + hostWitnessProof(boot, "request", port, nonce, stamp, body)) { res.writeHead(403, { "Content-Length": 0 }); res.end(); return; }
      nonces.add(nonce); state.witnessCalls++;
      const out = Buffer.from(JSON.stringify({
        platform: hostPlatform(), supported: true, locked: false, secureInput: false, sensitive: false,
        frontmostPid: state.frontmostPid, frontmostWindowId: state.frontmostWindowId,
        frontmostApp: state.frontmostApp, frontmostTitle: state.frontmostTitle,
        focusGeneration: state.focusGeneration, humanInputActive: state.humanTakeover,
        humanIdleMs: state.humanTakeover ? 10 : 5000, blockedReasons: [], sampledAtMs: Date.now(),
      } satisfies HostWitnessSnapshot));
      res.writeHead(200, { "Content-Type": "application/json", "Content-Length": out.length, "X-Pios-Proof": hostWitnessProof(boot, "response", port, nonce, stamp, out), Connection: "close" });
      res.end(out); return;
    }
    if (req.url !== HOST_NATIVE_PATH || auth !== "Pios-HMAC " + hostNativeProof(boot, "request", port, nonce, stamp, body)) {
      res.writeHead(403, { "Content-Length": 0 }); res.end(); return;
    }
    nonces.add(nonce);
    const payload = JSON.parse(body.toString("utf8")) as Record<string, unknown>;
    let reply: Record<string, unknown>;
    switch (payload.op) {
      case "displays":
        reply = { ok: true, displays: [primaryDisplay, secondaryDisplay] };
        break;
      case "capture": {
        state.captureCalls++;
        if (state.captureError) { reply = { ok: false, code: state.captureError }; break; }
        const disp = payload.displayId === 7 ? secondaryDisplay : primaryDisplay;
        const capGen = `cap-${++captureSeq}`;
        frames.set(capGen, { focusGeneration: state.focusGeneration, displayId: disp.displayId });
        reply = {
          ok: true, displayId: disp.displayId, scale: disp.scale, width: 1280, height: disp.displayId === 7 ? 720 : 800,
          mimeType: "image/jpeg", imageBase64: tinyJpeg, ax: state.ax, axTruncated: false,
          logicalBounds: disp.logicalBounds, focusGeneration: state.focusGeneration, captureGeneration: capGen,
          frontmostApp: state.frontmostApp, frontmostTitle: state.frontmostTitle,
          frontmostPid: state.frontmostPid, frontmostWindowId: state.frontmostWindowId,
        };
        break;
      }
      case "lease_acquire":
        if (state.emergencyStop) reply = { ok: false, code: "emergency_stopped" };
        else if (state.approvalIdle?.length) reply = { ok: false, code: "human_takeover" };
        else if (state.activeLease) reply = { ok: false, code: "lease_busy" };
        else {
          const leaseId = `lease-${++leaseSeq}`;
          state.activeLease = { id: leaseId, ownerId: String(payload.ownerId) };
          reply = { ok: true, leaseId, ownerId: payload.ownerId, ttlMs: payload.ttlMs };
        }
        break;
      case "lease_release":
        if (!state.activeLease || state.activeLease.id !== payload.leaseId) reply = { ok: false, code: "lease_expired" };
        else { state.activeLease = null; reply = { ok: true }; }
        break;
      case "overlay": {
        const phase = String(payload.phase);
        if ((phase === "looking" || phase === "acting") && (!state.activeLease || state.activeLease.id !== payload.leaseId)) {
          reply = { ok: false, code: "lease_expired" };
        } else {
          state.overlays.push({
            phase, ...(typeof payload.text === "string" ? { text: payload.text } : {}),
            ...(typeof payload.leaseId === "string" ? { leaseId: payload.leaseId } : {}),
          });
          reply = { ok: true };
        }
        break;
      }
      case "emergency_stop_state":
        if (payload.stop === true) { state.stopTriggers++; state.emergencyStop = true; state.stopReason = "requested"; state.activeLease = null; }
        const humanIdleMs = state.approvalIdle?.shift() ?? (state.humanTakeover ? 5 : 5000);
        reply = { ok: true, emergencyStop: state.emergencyStop, humanTakeover: state.humanTakeover, reason: state.stopReason, humanIdleMs };
        break;
      case "action": {
        if (!state.activeLease || state.activeLease.id !== payload.leaseId) { reply = { ok: false, code: "lease_expired" }; break; }
        const act = payload.action as HostNativeAction, expectedGen = String(payload.expectedGeneration);
        if ("coordSpace" in act && act.coordSpace === "image") {
          const frame = frames.get(expectedGen);
          if (!frame || frame.focusGeneration !== state.focusGeneration || frame.displayId !== act.displayId) { reply = { ok: false, code: "focus_changed" }; break; }
        } else if (expectedGen !== state.focusGeneration) { reply = { ok: false, code: "focus_changed" }; break; }
        const authorization = payload.authorization as Record<string, unknown>;
        if (authorization.mode === "approved") {
          const id = String(authorization.approvalId), digest = computeHostNativeActionDigest(act, expectedGen);
          if (state.consumedApprovals.has(id)) { reply = { ok: false, code: "approval_replayed" }; break; }
          if (authorization.actionDigest !== digest) { reply = { ok: false, code: "approval_digest_mismatch" }; break; }
          state.consumedApprovals.add(id);
        }
        state.actions.push({ leaseId: String(payload.leaseId), expectedGeneration: expectedGen, authorization, action: act });
        if (act.kind === "open_app" || act.kind === "activate_app") {
          if (act.appNameOrBundleId === "com.google.Chrome") {
            state.frontmostApp = "Google Chrome"; state.frontmostTitle = "New Tab";
            state.focusGeneration = `fg-chrome-${state.actions.length}`; state.ax = [];
          } else if (act.kind === "activate_app" && act.appNameOrBundleId === "com.apple.Notes" && state.restoredTitle) {
            const same = state.restoredTitle === "Meeting Notes";
            Object.assign(state, { frontmostApp: "Notes", frontmostTitle: state.restoredTitle, frontmostPid: 500,
              frontmostWindowId: same ? 101 : 102, focusGeneration: same ? "fg-1" : "fg-other-note" });
          } else if (act.appNameOrBundleId === "com.apple.Notes") {
            state.frontmostApp = "Notes"; state.frontmostTitle = "Quick Note"; state.focusGeneration = `fg-notes-${state.actions.length}`;
          }
          reply = { ok: true, confirmed: true, appBundleId: act.appNameOrBundleId };
        } else reply = { ok: true, confirmed: true };
        break;
      }
      default:
        reply = { ok: false, code: "bad_request" };
    }
    const out = Buffer.from(JSON.stringify(reply));
    res.writeHead(200, { "Content-Type": "application/json", "Content-Length": out.length, "X-Pios-Proof": hostNativeProof(boot, "response", port, nonce, stamp, out), Connection: "close" });
    res.end(out);
  });
  await new Promise<void>(resolve => srv.listen(0, product.host, () => resolve()));
  const addr = srv.address(); assert(addr && typeof addr === "object"); port = addr.port;
  t.after(() => new Promise<void>(resolve => srv.close(() => resolve())));
  return { port, state };
}

function internalRpc(boot: PrivateBootstrap, command: object) {
  const body = Buffer.from(JSON.stringify(command)), n = hex32(), stamp = String(Date.now()), origin = product.desktopOrigin;
  return new Promise<{ status: number | undefined; value: unknown }>((resolve, reject) => {
    const req = request({
      host: product.host, path: BUSINESS_PATH, method: "POST", port: boot.port, agent: false, signal: AbortSignal.timeout(3000),
      headers: {
        "Content-Type": "application/json", "Content-Length": body.length, Origin: origin,
        Authorization: "Pios-HMAC " + commandProof(boot, "command", origin, n, stamp, body),
        "X-Pios-Challenge": n, "X-Pios-Time": stamp,
      },
    }, async res => {
      try {
        const chunks: Buffer[] = []; for await (const chunk of res) chunks.push(chunk as Buffer);
        const raw = Buffer.concat(chunks);
        assert.equal(res.headers["x-pios-proof"], commandProof(boot, "result", origin, n, stamp, raw, res.statusCode));
        resolve({ status: res.statusCode, value: JSON.parse(raw.toString()) });
      } catch (err) { reject(err); }
    });
    req.once("error", reject); req.end(body);
  });
}

test("1. 原生桥同口绑定与 sidecar.rs 兼容：未绑定保持 host_driver_not_installed，绑定后内置原生引擎就绪", async t => {
  const host = await startHost(fixture(t), undefined, undefined, undefined, undefined, undefined, undefined, { nativeWitness: true });
  t.after(host.close);
  const call = commandClient(host.bootstrap);
  const dual = await startDualNativeBridge(t, () => host.bootstrap);

  const status = ok(await call({ kind: "host.driver.status" }));
  assert.equal(status.installed, false);
  assert.equal(status.daemonRunning, false);
  assert.equal(status.operation, null);
  assert.equal(status.progress, null);
  assert.equal(status.availableVersion, "0.76.3");
  assert.ok(status.permissionsGuide.length > 0);
  if (isDarwin) { assert.equal(status.engineKind, "native_macos"); assert.equal(status.nativeReady, true); }
  assert.deepEqual(ok(await call({ kind: "host.driver.uninstall" })), status);

  const capsBefore = ok(await call({ kind: "tools.capabilities" }));
  assert.equal(capsBefore.hostControl.available, false);
  assert.equal(capsBefore.hostControl.reason, "host_driver_not_installed");

  assert.deepEqual((await internalRpc(host.bootstrap, { kind: "internal.host_witness.bind", port: dual.port })).value, { ok: true });
  assert.deepEqual((await internalRpc(host.bootstrap, { kind: "internal.host_witness.bind", port: dual.port })).value, { ok: false, code: "conflict" });

  const capsAfter = ok(await call({ kind: "tools.capabilities" }));
  if (isDarwin) {
    assert.deepEqual(capsAfter.hostControl, { available: true, detail: "macOS 原生视觉操控引擎内置就绪", reason: null });
  }
});

test("2. 三入口统一汇流、全动作集、三级风控与全权下强确认租约交接铁律（含目标漂移停手）", async t => {
  const h = await lab(t);
  h.policy({ hostControl: true });
  h.s.setFullAccess(1, true);

  const boot: PrivateBootstrap = {
    identity: { productId: product.productId, buildId: product.buildId, protocolVersion: product.protocolVersion, bootId: hex32(), instanceId: hex32() },
    port: 53531, sessionToken: hex32(), challengeSecret: hex32(),
  };
  const dual = await startDualNativeBridge(t, () => boot);
  const bridge = createHostWitnessBridge(), nativeClient = createHostNativeClient();
  assert.equal(bridge.bind(boot, dual.port), "bound");
  assert.equal(nativeClient.bind(boot, dual.port), "bound");
  t.after(() => { bridge.close(); nativeClient.close(); });

  const witness = createHostWitness({ platform: "darwin", probe: bridge.probe });
  const nativeBackend = createNativeMacHostBackend({ client: nativeClient, platform: "darwin" });
  const guard = createHostActionGuard(witness, bridge.signal);
  const pendingChatCards: string[] = [];
  const approvals = createChatApprovals(h.s, card => { if (card.state === "pending") pendingChatCards.push(card.id); });
  const chatTools = createChatTools(
    h.f.root, h.s, createPiWorkspaceConfig({ root: h.f.root }), approvals, createLearning(h.s), {},
    undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
    undefined, undefined, undefined, undefined, undefined, { guard }, false, nativeBackend,
  );

  const definitions = [...chatTools.specialistHostTools, ...(["front", "brain"] as const).flatMap(chatLane =>
    chatTools.chatDefinitionsFor(h.s.toolsPolicy(), { roleKind: "executive", targetKind: "chat", chatLane }))];
  for (const tool of definitions) assert.equal(obj(tool.inputSchema).type, "object", tool.name);
  for (const name of ["host.input", "pi.host.input"]) {
    const schema = obj(definitions.find(tool => tool.name === name)!.inputSchema);
    assert.deepEqual(schema.required, ["kind"]);
    for (const field of ["kind", "x", "y", "text", "keys", "display", "coordSpace", "direction", "amount", "toX", "toY"])
      assert(Object.hasOwn(obj(schema.properties), field), name + ":" + field);
  }

  // Entry A: Main chat (pi.host.*) under full access
  const chatMsg = h.s.acceptMessage({ content: "测试主台操控", clientId: "chat-e2e" });
  const chatRun = h.s.dispatchRun(chatMsg.queued!.id);
  const chatCtx = {
    runId: chatRun.id, missionId: null, missionEpoch: null, roleId: chatRun.roleId, roleVersionId: chatRun.roleVersionId,
    role: { ...h.s.getRoleVersion(chatRun.roleVersionId), modelRoute: chatRun.modelSnapshot },
    target: chatRun.target, execSessionId: chatRun.execSessionId, workspaceRoot: h.f.root, abortSignal: sig(), toolWhitelist: [],
  } as unknown as Parameters<typeof chatTools.invokeChatTool>[0];

  const screenReply = obj((await chatTools.invokeChatTool(chatCtx, chatRun, "pi.host.screen", {}, null)).value);
  assert.equal(screenReply.application, "Notes");
  assert.equal(screenReply.scale, 2);
  assert.equal(screenReply.captureGeneration, "cap-1");
  assert.equal(obj(screenReply.image).mediaType, "image/jpeg");
  assert.equal(dual.state.witnessCalls, 0);

  const longText = "超长中英文多行文本测试 Hello Native Engine! 1234567890 ABCDEFG\n第二行备忘录内容 🌱";
  for (const args of [
    { kind: "click", display: "1", coordSpace: "image", x: 320, y: 200 },
    { kind: "double_click", display: "1", x: 120, y: 130 },
    { kind: "right_click", display: "1", x: 120, y: 130 },
    { kind: "drag", display: "7", x: -1200, y: 100, toX: -800, toY: 300 },
    { kind: "scroll", display: "1", x: 200, y: 200, direction: "down", amount: 4 },
    { kind: "type", text: longText },
    { kind: "hotkey", keys: ["cmd", "c"] },
    { kind: "hotkey", keys: ["pageup"] },
  ]) assert.equal(obj((await chatTools.invokeChatTool(chatCtx, chatRun, "pi.host.input", args, null)).value).confirmed, true);
  const openWechat = obj((await chatTools.invokeChatTool(chatCtx, chatRun, "pi.host.app", { action: "open", appName: "微信" }, null)).value);
  assert.equal(openWechat.ok, true);
  assert.equal(openWechat.appBundleId, "com.tencent.xinWeChat");
  assert.equal(pendingChatCards.length, 0);
  assert.equal(dual.state.actions.every(a => a.authorization.mode === "direct_safe"), true);
  assert.equal(dual.state.activeLease, null);

  // Hard blocks: zero approval cards and zero OS calls.
  const actionsBeforeBlock = dual.state.actions.length;
  for (const [tool, args, expectedReason] of [
    ["pi.host.app", { action: "open", appName: "系统设置" }, "sensitive_window"],
    ["pi.host.app", { action: "open", appName: "Keychain Access" }, "sensitive_window"],
    ["pi.host.input", { kind: "hotkey", keys: ["cmd", "q"] }, "blocked_hotkey"],
    ["pi.host.input", { kind: "clipboard", text: "forbidden" }, "disallowed_tool"],
  ] as const) {
    const denied = obj((await chatTools.invokeChatTool(chatCtx, chatRun, tool, args, null)).value);
    assert.equal(denied.ok, false); assert.equal(denied.reason, expectedReason);
  }
  assert.equal(dual.state.actions.length, actionsBeforeBlock);
  assert.equal(pendingChatCards.length, 0);

  // A local approval may focus PiOS; another app or a different restored window is never authorized.
  const original = { frontmostApp: "Notes", frontmostTitle: "Meeting Notes", frontmostPid: 500,
    frontmostWindowId: 101, focusGeneration: "fg-1" };
  for (const scenario of ["third-party", "wrong-window", "restored"] as const) {
    Object.assign(dual.state, original);
    const before = dual.state.actions.length;
    const payOp = chatTools.invokeChatTool(chatCtx, chatRun, "pi.host.input", { kind: "click", display: "1", x: 350, y: 135 }, null);
    const card = await poll(async () => pendingChatCards.shift());
    assert.equal(dual.state.activeLease, null);
    const ownWindow = scenario !== "third-party";
    Object.assign(dual.state, { frontmostApp: ownWindow ? "PiOS" : "TextEdit", frontmostTitle: "Another Window",
      frontmostPid: 501, frontmostWindowId: 111, focusGeneration: "fg-intervening",
      restoredTitle: scenario === "wrong-window" ? "Other Note" : original.frontmostTitle, approvalIdle: [300, 380] });
    approvals.respond(card, "approved");
    const result = obj((await payOp).value);
    const dispatched = dual.state.actions.slice(before);
    assert.deepEqual(dual.state.approvalIdle, []);
    assert.deepEqual(dispatched.map(a => a.action.kind), scenario === "restored" ? ["activate_app", "click"] : ownWindow ? ["activate_app"] : []);
    if (ownWindow) {
      assert.deepEqual(dispatched[0]?.authorization, { mode: "direct_safe" });
      assert.equal(dispatched[0]?.expectedGeneration, "fg-intervening");
    }
    if (scenario === "restored") {
      const approved = dispatched[1]!;
      assert.equal(result.confirmed, true);
      assert.equal(approved.leaseId, dispatched[0]?.leaseId);
      assert.equal(approved.expectedGeneration, original.focusGeneration);
      assert.deepEqual(approved.authorization, { mode: "approved", approvalId: card,
        actionDigest: computeHostNativeActionDigest(approved.action, original.focusGeneration) });
    } else assert.equal(result.reason, "focus_changed");
    assert.equal(dual.state.consumedApprovals.has(card), scenario === "restored");
    assert.equal(dual.state.activeLease, null);
  }

  // Entry B: Specialist Agent via real toolDispatcher + SQLite store
  const task = h.open("视觉专员", ["host.screen", "host.input", "pi.host.app"]);
  const specialistTools = new Map(chatTools.specialistHostTools.map(tool => [tool.name, tool]));
  const pendingAgentCards: { id: string; resolve: () => void }[] = [];
  const dispatch = toolDispatcher(h.s, task.active, () => {}, async (_ctx, card) =>
    new Promise(resolve => {
      pendingAgentCards.push({ id: card.id, resolve: () => resolve(h.s.respondApproval({ ...binding(card), decision: "approve" })) });
    }), chatTools);
  const agentCtx = { ...task.ctx, toolWhitelist: ["host.screen", "host.input", "pi.host.app"] };

  assert.equal(obj((await dispatch(agentCtx, specialistTools.get("host.screen")!, {})).value).application, "Notes");
  assert.equal(dual.state.witnessCalls, 0);

  // Safe agent click under full access: auto-approved in SQLite, wire auth MUST stay direct_safe!
  const beforeAgent = dual.state.actions.length;
  assert.equal(obj((await dispatch(agentCtx, specialistTools.get("host.input")!, { kind: "click", display: "1", x: 120, y: 130 })).value).confirmed, true);
  assert.equal(dual.state.actions.length, beforeAgent + 1);
  assert.equal(dual.state.actions.at(-1)!.authorization.mode, "direct_safe");
  assert.equal(pendingAgentCards.length, 0);

  // High-risk agent hotkey (cmd+return) under full access: MUST force manual approval, no lease while waiting, approved + digest on wire.
  const agentReturnOp = dispatch(agentCtx, specialistTools.get("host.input")!, { kind: "hotkey", keys: ["cmd", "return"] });
  const pendingAgent = await poll(async () => pendingAgentCards.shift());
  assert.equal(dual.state.activeLease, null);
  pendingAgent.resolve();
  assert.equal(obj((await agentReturnOp).value).confirmed, true);
  assert.equal(dual.state.actions.at(-1)!.authorization.mode, "approved");
  assert.equal(dual.state.actions.at(-1)!.authorization.approvalId, pendingAgent.id);
  assert.equal(dual.state.activeLease, null);
});

test("3. 三类意图端到端串联（纯问答/跨应用无AX视觉闭环/混合指令）+ 悬浮胶囊阶段 + 急停/让权秒停", async t => {
  const seen: { mode: unknown; images: number; messages: ReturnType<typeof obj>[] }[] = [];
  const provider = await server(t, (body, res) => {
    const messages = array(body.messages).map(obj), sys = String(messages.find(m => m.role === "system")?.content ?? "");
    const content = messages.findLast(m => m.role === "user")?.content;
    const parts = Array.isArray(content) ? content.map(obj) : [];
    const text = String(parts.length ? parts.find(p => p.type === "text")?.text : content ?? "");
    let reply = '{"kind":"need_user"}';
    const payload: unknown = sys.includes("只输出一个 JSON 对象") || text.startsWith("{") ? JSON.parse(text) : null;
    if (sys.includes("只输出一个 JSON 对象") && (typeof payload === "string" || typeof obj(payload).text === "string")) {
      const raw = typeof payload === "string" ? payload : String(obj(payload).text), split = raw.indexOf("，然后再");
      reply = split < 0 ? '{"kind":"pios"}' : JSON.stringify({ kind: "mixed", steps: [
        { kind: "host", text: raw.slice(0, split) }, { kind: "pios", text: raw.slice(split + 4) },
      ] });
    } else if (payload && typeof payload === "object" && obj(payload).mode === "fast") {
      const p = obj(payload);
      seen.push({ mode: p.mode, images: parts.filter(part => part.type === "image_url").length, messages });
      assert.equal(p.mode, "fast");
      if (array(p.history ?? []).length >= (String(p.instruction).includes("打开备忘录") ? 1 : 2)) {
        reply = '{"status":"done","reply":"电脑操作已完成并复核。"}';
      } else {
        const view = obj(p.observation), notes = String(p.instruction).includes("打开备忘录");
        if (!notes && view.application === "Google Chrome") {
          assert.deepEqual(view.elements, []);
          reply = '{"n":1,"op":"input","args":{"kind":"click","coordSpace":"image","x":640,"y":120}}\n{"n":2,"op":"end"}';
        } else reply = `${JSON.stringify({ n: 1, op: "app", args: { action: "open", appName: notes ? "备忘录" : "谷歌浏览器" } })}\n{"n":2,"op":"end"}\n`;
      }
    } else if (sys.includes("你是派司前台")) reply = "互斥租约保证同一时刻只有一个操作者控制键鼠。";
    if (body.stream === true) return chatReply(res, reply);
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: reply }, finish_reason: "stop" }] }));
  });
  const host = await startHost(fixture(t), undefined, undefined, undefined, undefined, undefined, undefined, { nativeWitness: true });
  t.after(host.close);
  const dual = await startDualNativeBridge(t, () => host.bootstrap);
  dual.state.frontmostApp = "Finder"; dual.state.frontmostTitle = "Desktop";
  assert.deepEqual((await internalRpc(host.bootstrap, { kind: "internal.host_witness.bind", port: dual.port })).value, { ok: true });

  const call = commandClient(host.bootstrap);
  const visionModel = model("chat", { supportsImageInput: true, supportsStreaming: true, exactThinkingLevels: ["low", "medium"] });
  const chan = ok(await call({ kind: "channel.put", expectedRevision: 0, channel: api(provider.url, "openai-compatible", [visionModel]) }));
  ok(await call({ kind: "account.put", expectedRevision: chan.revision, account: { channel: "loop", id: "one", proxyId: null, auth: "api_key" }, secret: "offline-only" }));
  ok(await call({ kind: "company.initialize", setup: { ...setup, allowedModels: [{ provider: "loop", model: "chat" }] } }));
  const pol = ok(await call({ kind: "tools.policy.get" }));
  ok(await call({ kind: "tools.policy.set", expectedRev: pol.rev, patch: { hostControl: true } }));
  ok(await call({ kind: "voice.config.set", patch: { enabled: true, sttMode: "local_streaming" } }));
  const routes = ok(await call({ kind: "chat.routes.get" }));
  ok(await call({
    kind: "chat.routes.set", expectedRev: routes.rev,
    routes: {
      front: routes.front,
      brain: routes.brain,
      voiceFast: { provider: "loop", model: "chat", thinking: "low", fast: false },
      voiceSlow: { provider: "loop", model: "chat", thinking: "medium", fast: false },
    },
  }));
  const snap = async () => ok(await call({ kind: "console.snapshot" }));
  const { segmentId } = (await snap()).company;
  const started = ok(await call({ kind: "voice.mode.start", segmentId, stt: "local_streaming", send: "direct" }));
  const scope = { modeId: started.modeId, generation: started.generation };
  async function say(text: string) {
    ok(await call({ kind: "voice.mode.keepalive", ...scope }));
    const utteranceId = randomUUID();
    ok(await call({ kind: "voice.mode.capture", ...scope, phase: "recognizing", utteranceId }));
    const accepted = ok(await call({ kind: "voice.mode.submit", ...scope, utteranceId, text }));
    const reply = await poll(async () => {
      const result = ok(await call({ kind: "message.result", messageId: accepted.messageId }));
      if (!result.runs.some(r => r.id === accepted.runId && r.state === "succeeded")) return;
      return (await snap()).messages.findLast(m => m.replyToId === accepted.messageId);
    }, 5000);
    return reply.content;
  }

  // 3A: Pure Q&A -> main dialog (pios), zero native calls!
  assert.match(await say("什么是互斥租约"), /互斥租约/u);
  assert.equal(dual.state.captureCalls, 0);
  assert.equal(dual.state.actions.length, 0);

  if (isDarwin) {
    // 3B: Cross-app multi-round visual loop (Finder -> Chrome empty AX -> image coordSpace click)
    assert.match(await say("打开谷歌浏览器然后点击页面搜索框"), /已完成并复核/u);
    assert.equal(dual.state.actions.length, 2);
    assert.equal(dual.state.actions[0]?.action.kind, "open_app");
    assert.equal(dual.state.actions[1]?.action.kind, "click");
    assert.equal(obj(dual.state.actions[1]?.action).displayId, 1);
    assert.equal(dual.state.actions[1]?.expectedGeneration.startsWith("cap-"), true);
    assert.deepEqual(seen.map(({ mode, images, messages }) => [mode, images, messages.length]),
      [["fast", 1, 2], ["fast", 1, 4], ["fast", 1, 6]]);
    for (let i = 1; i < seen.length; i++) {
      const previous = seen[i - 1]!.messages;
      assert.deepEqual(seen[i]!.messages.slice(0, previous.length), previous);
    }
    assert.ok(dual.state.overlays.some(o => o.phase === "listening"));
    assert.ok(dual.state.overlays.some(o => o.phase === "looking" && typeof o.leaseId === "string"));
    assert.ok(dual.state.overlays.some(o => o.phase === "acting" && typeof o.leaseId === "string"));
    assert.ok(dual.state.overlays.every(o => !o.text || [...o.text].length <= 40));

    // 3C: Mixed intent (host open Notes -> pios reminder) with natural spoken "，然后再"
    assert.match(await say("打开备忘录，然后再十分钟后提醒我整理笔记"), /整理笔记/u);
    assert.equal(ok(await call({ kind: "proactive.list" })).length, 1);
    assert.equal(dual.state.actions.at(-1)?.action.kind, "open_app");

    // 3D: Capture error reports clear guide without hiding overlay + human takeover stop + button stop
    dual.state.captureError = "screen_recording_permission_missing";
    const capErrReply = await say("打开谷歌浏览器然后点击页面搜索框");
    assert.match(capErrReply, /屏幕录制/u);
    assert.notEqual(dual.state.overlays.at(-1)?.phase, "hidden");
    dual.state.captureError = "system_dialog_active";
    const beforeDialog = dual.state.actions.length;
    assert.match(await say("打开谷歌浏览器然后点击页面搜索框"), /请先手动处理该系统弹窗/u);
    assert.equal(dual.state.actions.length, beforeDialog);
    dual.state.captureError = undefined;

    dual.state.humanTakeover = true; dual.state.stopReason = "human_takeover";
    assert.match(await say("打开谷歌浏览器然后点击页面搜索框"), /你正在操作电脑，我先停手/u);
    assert.ok(dual.state.overlays.some(o => o.phase === "stopped"));
    dual.state.humanTakeover = false; dual.state.stopReason = null;

    const stopTriggers = dual.state.stopTriggers;
    ok(await call({ kind: "voice.mode.stop", ...scope, why: "button" }));
    await poll(async () => dual.state.overlays.at(-1)?.phase === "hidden" ? true : undefined, 2000);
    assert.equal(dual.state.stopTriggers, stopTriggers);
  }
});

test("4. NDJSON 协议全动作集与硬拒边界：clipboard、computer_delegate 与急停毫秒拦截", async () => {
  const longMultiline = "这是一段超过四十八个字符的完整中英文混合输入验证文本 Hello PiOS Native!\n第二行多行内容继续输入 🌱";
  const samples = [
    { n: 1, op: "input", args: { kind: "click", display: "1", x: 100, y: 200, coordSpace: "image" } },
    { n: 2, op: "input", args: { kind: "double_click", display: "1", x: 120, y: 220, coordSpace: "logical" } },
    { n: 3, op: "input", args: { kind: "right_click", display: "1", x: 140, y: 240 } },
    { n: 4, op: "input", args: { kind: "drag", display: "7", x: -1000, y: 50, toX: -500, toY: 250 } },
    { n: 5, op: "input", args: { kind: "scroll", display: "1", x: 200, y: 300, direction: "down", amount: 5, coordSpace: "image" } },
    { n: 6, op: "input", args: { kind: "type", text: longMultiline } },
    { n: 7, op: "input", args: { kind: "hotkey", keys: ["alt", "pagedown"] } },
    { n: 8, op: "input", args: { kind: "hotkey", keys: ["cmd", "return"] } },
    { n: 9, op: "input", args: { kind: "hotkey", keys: ["esc"] } },
    { n: 10, op: "app", args: { action: "open", appName: "微信" } },
    { n: 11, op: "end" },
  ];
  const decoded: string[] = [];
  const decoder = createFastDecoder(line => decoded.push(line.op === "input" ? line.args.kind : line.op));
  for (const row of samples) {
    assert.ok(parseLine(JSON.stringify(row), row.n));
    decoder.push(Buffer.from(JSON.stringify(row) + "\n"));
  }
  decoder.finish();
  assert.deepEqual(decoded, ["click", "double_click", "right_click", "drag", "scroll", "type", "hotkey", "hotkey", "hotkey", "app", "end"]);

  for (const bad of [
    '{"n":1,"op":"input","args":{"kind":"clipboard","text":"secret"}}',
    '{"n":1,"op":"app","args":{"action":"open","appName":"../System"}}',
    '{"n":1,"op":"input","args":{"kind":"click","display":"1","x":1,"y":2,"coordSpace":"screen"}}',
  ]) assert.throws(() => parseLine(bad, 1), /malformed_action/);

  const overlays: string[] = [];
  const stubRuntime = {
    streamModelText: Object.assign(async () => '{"kind":"host","span":[0,4]}', { available() {}, diagnose: () => ({ ok: true } as const) }),
  } as unknown as Parameters<typeof runVoiceMode>[1];
  await assert.rejects(
    runVoiceMode("当前页往下滚一屏", stubRuntime, { provider: "p", model: "m", thinking: null, fast: false }, sig(), {
      report() {}, overlay: req => { overlays.push(req.phase); },
      emergencyStopState: async () => ({ emergencyStop: true, humanTakeover: false, reason: "escape", humanIdleMs: 5000 }),
      host: async () => assert.fail("must not call host after emergency stop"),
      pios: async () => false,
    }),
    { reason: "user_stopped" },
  );
  assert.deepEqual(overlays, ["stopped"]);

  const mcpClient = createMiniSkydiveMcpClient(() => ({
    async request(msg) {
      return { id: msg.id, jsonrpc: "2.0", result: { protocolVersion: "2024-11-05", serverInfo: { name: "test", version: "0.1" }, capabilities: { tools: {} } } };
    },
    async notify() {}, async close() {},
  }));
  const witnessSnap: HostWitnessSnapshot = {
    platform: hostPlatform(), supported: true, locked: false, secureInput: false, sensitive: false,
    frontmostPid: 1, frontmostWindowId: 1, frontmostApp: "Notes", frontmostTitle: "Note",
    focusGeneration: "fg-1", humanInputActive: false, humanIdleMs: 5000, blockedReasons: [], sampledAtMs: Date.now(),
  };
  const adapter = createMiniSkydiveAdapter({
    witness: createHostWitness({ probe: () => ({ ...witnessSnap, sampledAtMs: Date.now() }) }),
    client: mcpClient, platform: hostPlatform(), allowedApps: ["Notes"], audit() {},
    displays: () => [{ id: "primary", width: 1440, height: 900, scale: 2 }],
  });
  await assert.rejects(adapter.perform("computer_delegate", {}, witnessSnap, sig()), /disallowed_tool/);
});
