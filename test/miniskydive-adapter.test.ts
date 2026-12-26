import assert from "node:assert/strict";
import { test } from "node:test";
import type { HostAuditRecord, HostWitnessSnapshot } from "@pios/contracts";
import { createHostWitness, createMiniSkydiveMcpClient, type MiniSkydiveArgs } from "@pios/platform";
import { acquireHostInputLease, adaptCuaDriverToBackend, createMiniSkydiveAdapter, currentHostInputLeaseOwner } from "@pios/tools";

const signal = new AbortController().signal;
const frame = [
  { type: "text", text: "Screenshot seq=1 resolution=640x480 px (X in 0..640, Y in 0..480)." },
  { type: "image", mimeType: "image/jpeg", data: "/9j/2Q==" },
];
function setup() {
  const expected: HostWitnessSnapshot = { platform: "darwin", supported: true, locked: false, secureInput: false,
    sensitive: false, frontmostPid: 91, frontmostWindowId: 23, frontmostApp: "Editor", frontmostTitle: "Scratch",
    focusGeneration: "fg1", humanInputActive: false, humanIdleMs: 5000, blockedReasons: [], sampledAtMs: Date.now() };
  const state = { witness: { ...expected }, protocol: "2024-11-05", opens: 0, closes: 0, wrongId: false, stopFails: false,
    onCall: undefined as undefined | ((signal: AbortSignal) => void | Promise<void>),
    onClose: undefined as undefined | (() => Promise<void>) };
  const calls: MiniSkydiveArgs[] = [], notifications: MiniSkydiveArgs[] = [], audit: HostAuditRecord[] = [];
  const client = createMiniSkydiveMcpClient(() => {
    state.opens++;
    return {
      async request(message, requestSignal) {
        const id = state.wrongId ? -1 : message.id;
        if (message.method === "initialize") return { id, jsonrpc: "2.0", result: { protocolVersion: state.protocol,
          serverInfo: { name: "skydive-computer-use", version: "0.1.0" }, capabilities: { tools: {} } } };
        assert.equal(message.method, "tools/call");
        const params = message.params as MiniSkydiveArgs;
        calls.push(params);
        await state.onCall?.(requestSignal);
        return { id, jsonrpc: "2.0", result: { isError: false, content: params.name === "computer_screenshot" ? frame :
          [{ type: "text", text: JSON.stringify(params.arguments) }] } };
      },
      async notify(message) { notifications.push(message); },
      async close() { state.closes++; await state.onClose?.(); if (state.stopFails) throw Error("fixture error"); },
    };
  });
  const witness = createHostWitness({ platform: "darwin", probe: () => ({ ...state.witness, sampledAtMs: Date.now() }) });
  const adapter = createMiniSkydiveAdapter({ witness, client, platform: "darwin", allowedApps: ["Calculator"],
    displays: () => [{ id: "primary", width: 640, height: 480, scale: 1 }], audit: record => audit.push(record) });
  return { state, calls, notifications, audit, client, adapter, expected,
    perform: (tool: unknown, args: unknown) => adapter.perform(tool, args, expected, signal) };
}

test("四个受控操作映射至钉版 MCP；逐动作检查并丢弃回显正文、网址与应用名", async () => {
  const f = setup();
  const { perform, calls, state } = f;
  assert.deepEqual(await perform("screenshot", {}), { width: 640, height: 480, mimeType: "image/jpeg", data: "/9j/2Q==" });
  const text = "fixture private text";
  assert.deepEqual(await perform("execute_actions", { actions: [{ verb: "type", text }, { verb: "click", x: 7, y: 8 }] }),
    { confirmed: true });
  assert.deepEqual(await perform("open_app", { app: "Calculator" }), { confirmed: true });
  assert.deepEqual(await perform("open_url", { url: "https://example.test/private" }), { confirmed: true });
  assert.deepEqual(calls.map(c => c.name), ["computer_screenshot", "computer_action", "computer_screenshot", "computer_action",
    "computer_open", "computer_open"]);
  assert.deepEqual(calls[1]?.arguments, { commands: [JSON.stringify({ verb: "type", text })], return_screenshot: false, settle_ms: 0 });
  assert.equal(state.opens, 4); assert.equal(state.closes, 4);
  assert(f.notifications.every(message => message.method === "notifications/initialized"));
  assert.deepEqual(f.audit.map(record => record.operation), ["screenshot", "batch_actions", "open_app", "open_url"]);
  assert.equal(f.audit[1]?.textCharacters, text.length);
  assert(!JSON.stringify(f.audit).match(/private|Calculator|example\.test|Scratch/));
  await f.adapter.backend.refresh?.(signal, false);
  assert.equal(f.adapter.backend.inspect().generation, "fg1");
  assert.equal((await f.adapter.backend.screen("fg1", signal)).display, "primary");
  assert.deepEqual(await f.adapter.backend.input({ kind: "hotkey", keys: ["escape"] }, "fg1", signal), { confirmed: true });
});

test("外置护栏在启动 MCP 前拒绝基础危险状态与提案；传输层重复封闭白名单", async () => {
  const { state, calls, audit, client, perform } = setup();
  state.witness.locked = true;
  await assert.rejects(perform("screenshot", {}), /screen_locked/);
  state.witness.locked = false;
  state.witness.secureInput = true;
  await assert.rejects(perform("screenshot", {}), /secure_input/);
  state.witness.secureInput = false;
  state.witness.frontmostPid = 92;
  await assert.rejects(perform("screenshot", {}), /focus_changed/);
  state.witness.frontmostPid = 91;
  state.witness.humanInputActive = true;
  await assert.rejects(perform("screenshot", {}), /human_takeover/);
  state.witness.humanInputActive = false;
  const blocked: [string, MiniSkydiveArgs, RegExp][] = [
    ["screenshot", { save_path: "another.jpg" }, /unsafe_path/], ["computer_delegate", {}, /disallowed_tool/],
    ["computer_screenshot", {}, /disallowed_tool/], ["open_app", { app: "Calc;open" }, /disallowed_tool/],
    ["screenshot", { save_path: null }, /unsafe_path/], ["open_url", { url: "https://example.test/", save_path: "./inside" }, /unsafe_path/],
    ...(["file:///outside", "javascript:void(0)", "data:text/plain,test", "ftp://example.test/"] as const)
      .map((url): [string, MiniSkydiveArgs, RegExp] => ["open_url", { url }, /disallowed_protocol/]),
    ["batch_actions", { actions: Array(9).fill({ verb: "click", x: 1, y: 1 }) }, /disallowed_tool/],
    ["batch_actions", { actions: [{ verb: "type", text: "first\nsecond" }] }, /disallowed_tool/],
  ];
  for (const [tool, args, reason] of blocked) await assert.rejects(perform(tool, args), reason);
  await assert.rejects(perform("open_app", { app: "Unlisted" }), /disallowed_tool/);
  assert.equal(state.opens, 0);
  assert(audit.every(record => record.outcome === "denied"));
  await client.use(signal, async invoke => {
    for (const [tool, args, reason] of blocked) await assert.rejects(invoke(tool, args), reason);
    await assert.rejects(invoke("screenshot", { target: "android" }), /disallowed_tool/);
  });
  assert.deepEqual(calls, []);
});

test("执行后焦点、输入或锁屏变化即停止后续批量动作；截图不返回；已派发副作用记为未知", async () => {
  for (const [change, why] of [
    [{ frontmostWindowId: 999 }, "focus_changed"], [{ humanInputActive: true }, "human_takeover"],
    [{ locked: true }, "screen_locked"], [{ secureInput: true }, "secure_input"],
  ] as const) {
    const f = setup();
    f.state.onCall = () => Object.assign(f.state.witness, change);
    await assert.rejects(f.perform("batch_actions", { actions: [{ verb: "type", text: "first" }, { verb: "type", text: "second" }] }),
      { message: why });
    assert.equal(f.calls.length, 1); assert.equal(f.state.closes, 1);
    assert.equal(f.audit[0]?.outcome, "unknown"); assert.equal(f.audit[0]?.reason, why);
    assert.equal(currentHostInputLeaseOwner(), null);
  }
  const f = setup();
  f.state.onCall = () => { f.state.witness.secureInput = true; };
  await assert.rejects(f.perform("screenshot", {}), /secure_input/);
});

test("CUA 与 MiniSkydive 共用一把租约，MCP 停止完成前不释放，协议不匹配不派发", async () => {
  const f = setup(), closeStarted = Promise.withResolvers<void>(), closeEnded = Promise.withResolvers<void>();
  f.state.onClose = async () => { closeStarted.resolve(); await closeEnded.promise; };
  const driver = adaptCuaDriverToBackend({ version: "0.76.3", inspect() { throw Error("not needed"); },
    screen: async () => ({ index: 1, display: "primary", elements: [], generation: "g" }), input: async () => ({ confirmed: true }) });
  const active = f.perform("open_url", { url: "https://example.test/" });
  await closeStarted.promise;
  assert.equal(currentHostInputLeaseOwner(), "miniskydive");
  await assert.rejects(driver.screen("g", signal), /lease_busy/);
  closeEnded.resolve();
  assert.deepEqual(await active, { confirmed: true });
  const grant = acquireHostInputLease("cua-other");
  try { await assert.rejects(f.perform("screenshot", {}), /lease_busy/); } finally { grant.release(); }
  f.state.protocol = "2099-01-01";
  await assert.rejects(f.perform("screenshot", {}), /miniskydive_unconfirmed/);
  assert.equal(f.calls.length, 1);
});

test("RPC 等待中检测人工输入并取消；退出后才放回租约", async () => {
  const f = setup();
  f.state.onCall = cancel => new Promise((_resolve, reject) => {
    f.state.witness.humanInputActive = true;
    cancel.addEventListener("abort", () => reject(Error("aborted fixture")), { once: true });
  });
  await assert.rejects(f.perform("open_url", { url: "https://example.test/" }), /human_takeover/);
  assert.equal(f.state.closes, 1);
  assert.equal(f.audit[0]?.outcome, "unknown");
  assert.equal(currentHostInputLeaseOwner(), null);
});

test("进程树停止无法确认时全局租约隔离，避免重放或并发接管", async () => {
  const f = setup();
  f.state.stopFails = true;
  await assert.rejects(f.perform("open_app", { app: "Calculator" }), /miniskydive_unconfirmed/);
  assert.equal(f.audit[0]?.outcome, "unknown");
  assert.throws(() => acquireHostInputLease("cua-other"), /lease_busy/);
});
