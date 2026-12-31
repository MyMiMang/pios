import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { HostNativeOverlayRequest, RunId } from "../packages/contracts/src/index.ts";
import { createHostNativeClient } from "../packages/platform/src/index.ts";
import { createPiWorkspaceConfig } from "../packages/pi-adapter/src/index.ts";
import { ToolError } from "../packages/tools/src/core.ts";
import { createChatApprovals } from "../apps/desktop/chat-approvals.ts";
import { createChatTools } from "../apps/desktop/chat-tools.ts";
import { createLearning } from "../apps/desktop/learning.ts";
import { createNativeMacHostBackend } from "../apps/desktop/host-native-backend.ts";
import { createHostOverlayCoordinator } from "../apps/desktop/host-overlay-coordinator.ts";
import { lab } from "./tools-support.ts";

const screen = { name: "pi.host.screen", args: {} } as const;
const app = { name: "pi.host.app", args: { action: "open", appName: "TextEdit" } } as const;
const input = { name: "pi.host.input", args: { kind: "type", text: "Hello" } } as const;
async function setup(t: TestContext) {
  const h = await lab(t);
  h.policy({ hostControl: true });
  h.s.setFullAccess(1, true);
  const frames: HostNativeOverlayRequest[] = [];
  const control = { capture: async () => {}, action: async () => {}, emergencyStop: false, humanTakeover: false };
  const client = createHostNativeClient();
  t.after(() => client.close());
  let lease = "", sequence = 0;
  const backend = createNativeMacHostBackend({ platform: "darwin", client: {
    ...client, bound: () => true,
    async leaseAcquire(ownerId, ttlMs) {
      assert.equal(lease, "");
      lease = `lease-${++sequence}`;
      return { leaseId: lease, ownerId, ttlMs };
    },
    async leaseRelease(id) {
      assert.equal(id, lease);
      lease = "";
      if (control.emergencyStop) throw new Error("lease_expired");
    },
    async overlay(req) {
      if (req.phase === "acting" || req.phase === "looking") {
        if (!lease || req.leaseId !== lease) return;
      }
      frames.push(req);
    },
    async emergencyStopState() {
      return { emergencyStop: control.emergencyStop, humanTakeover: control.humanTakeover, reason: null, humanIdleMs: 5000 };
    },
    async capture() {
      await control.capture();
      return { displayId: 1, scale: 1, width: 800, height: 600, mimeType: "image/jpeg", imageBase64: "/9j/", ax: [], axTruncated: false,
        logicalBounds: { x: 0, y: 0, width: 800, height: 600 }, focusGeneration: "focus", captureGeneration: "capture",
        frontmostPid: 1, frontmostWindowId: 2, frontmostApp: "Notes", frontmostTitle: "Meeting Notes" };
    },
    async action({ leaseId }) {
      assert.equal(leaseId, lease);
      await control.action();
      return { confirmed: true };
    },
  } });
  const overlay = createHostOverlayCoordinator(backend, { idleHideMs: 100, stoppedHoldMs: 100 });
  const tools = createChatTools(h.f.root, h.s, createPiWorkspaceConfig({ root: h.f.root }), createChatApprovals(h.s, () => {}), createLearning(h.s), {},
    undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
    undefined, undefined, undefined, undefined, undefined, undefined, false, backend, { hostOverlay: overlay });
  t.after(() => tools.close());
  const run = h.s.dispatchRun(h.s.acceptMessage({ content: "操控电脑", clientId: "overlay" }).queued!.id);
  const abort = new AbortController();
  const ctx = { abortSignal: abort.signal, target: run.target, runId: run.id, role: h.s.getRoleVersion(run.roleVersionId) } as Parameters<typeof tools.invokeChatTool>[0];
  type Call = Parameters<typeof tools.guardedAgentHost>[0];
  const chat = ({ name, args }: Call) => tools.invokeChatTool(ctx, run, name, args, null);
  const agent = (call: Call, id = run.id) => tools.guardedAgentHost(call, {
    run: { ...run, id }, signal: abort.signal, assertLive() {}, begin() {},
    async authorize(opts) { return opts?.forceConfirm ? false : { manual: false }; },
  });
  return { frames, phases: () => frames.map(f => f.phase), chat, agent, finish: () => tools.finishRun(run.id), control, abort, overlay, tools };
}

test("chat keeps native lease-tagged phases across steps and hides on finish or idle", async t => {
  const f = await setup(t);
  for (const call of [screen, app, input]) await f.chat(call);
  assert.deepEqual(f.phases(), ["looking", "acting", "acting"]);
  assert.deepEqual(f.frames.map(x => x.leaseId), ["lease-1", "lease-2", "lease-3"]);
  assert.equal(f.frames[0]?.text, "正在查看屏幕");
  assert.equal(f.frames[1]?.text, "打开 TextEdit");
  assert.match(f.frames[2]?.text ?? "", /输入/);
  await f.finish();
  assert.equal(f.phases().at(-1), "hidden");
  await f.chat(screen);
  await delay(150);
  assert.deepEqual(f.phases().slice(-2), ["looking", "hidden"]);
});

test("agent shows confirmation only for forced manual approval; denial hides it", async t => {
  const f = await setup(t);
  for (const call of [screen, app, input]) await f.agent(call);
  const reply = await f.agent({ name: "pi.host.input", args: { kind: "hotkey", keys: ["cmd", "return"] } });
  assert.deepEqual(reply.value, { ok: false, denied: true, reason: "owner_denied" });
  assert.deepEqual(f.phases(), ["looking", "acting", "acting", "awaiting_approval", "hidden"]);
  assert.equal(f.frames.at(-2)?.text, "请确认高危操作");
});

for (const reason of ["capture", "emergency_stopped", "human_takeover"] as const) {
  test(`native stop survives finish: ${reason}`, async t => {
    const f = await setup(t);
    if (reason === "capture") {
      f.control.capture = async () => { f.control.emergencyStop = true; };
      assert.partialDeepStrictEqual((await f.chat(screen)).value, { ok: false, reason: "emergency_stopped" });
    } else {
      f.control.action = async () => { throw new ToolError("denied", reason); };
      await assert.rejects(f.agent(input), new RegExp(reason));
    }
    await f.finish();
    assert.deepEqual(f.frames.at(-1), { phase: "stopped", text: "已停手" });
    await delay(150);
    assert.equal(f.phases().at(-1), "hidden");
  });
}

test("focus change and cancellation clean up immediately", async t => {
  const f = await setup(t);
  f.control.action = async () => { throw new ToolError("denied", "focus_changed"); };
  await assert.rejects(f.agent(input), /focus_changed/);
  f.control.capture = async () => { f.abort.abort(); };
  await assert.rejects(f.agent(screen), /abort/i);
  assert.deepEqual(f.phases(), ["acting", "hidden", "looking", "hidden"]);
});

test("lease loser cannot hide owner, voice resumes and takes priority over stale finish", async t => {
  const f = await setup(t);
  const entered = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
  f.control.capture = async () => { entered.resolve(); await resume.promise; };
  const first = f.chat(screen);
  await entered.promise;
  try {
    await assert.rejects(f.agent(screen, "other" as RunId), /lease_busy/);
    assert.deepEqual(f.phases(), ["looking"]);
  } finally { resume.resolve(); await first; }
  await f.overlay.voiceOverlay({ phase: "listening" });
  await f.finish();
  await f.agent(screen);
  assert.deepEqual(f.phases(), ["looking", "listening", "looking", "listening"]);
  await f.overlay.voiceOverlay({ phase: "hidden" });
  await f.chat(screen);
  await f.tools.close();
  await delay(150);
  assert.deepEqual(f.phases().slice(-3), ["hidden", "looking", "hidden"]);
});
