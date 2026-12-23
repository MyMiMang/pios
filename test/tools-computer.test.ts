import assert from "node:assert/strict";
import { CompanyError } from "@pios/company";
import { test } from "node:test";
import { PRODUCT_MANIFEST as product } from "@pios/contracts";
import type { CuaDriver, DesktopEngine, Focus, InputAction } from "../packages/tools/src/index.ts";
import { binding } from "./company-support.ts";
import { connected, lab, poll } from "./tools-support.ts";
import { artifact } from "./scenario.ts";
import { callTool, obj, ok, until } from "./runtime-support.ts";

const keys = ["host.input", "host.screen"];
const click = { kind: "click", x: 20, y: 15, display: "two" };
function local(input?: CuaDriver["input"]) {
  const state = { locked: false, secureInput: false, sensitive: false, generation: "view-1",
    title: "编辑", application: "文档", displays: [{ id: "two", width: 100, height: 80, scale: 2 }] } satisfies Focus;
  let focus: Focus = state;
  const actions: InputAction[] = [];
  let reads = 0;
  const driver: CuaDriver = {
    version: "0.76.3", inspect() { return focus; },
    async screen(stamp) {
      reads++;
      return { index: reads, display: "two", generation: stamp, elements: [{ role: "button", label: "确实看见" }] };
    },
    async input(action, stamp, signal) {
      assert.equal(stamp, focus.generation);
      signal.throwIfAborted();
      actions.push(action);
      return input ? input(action, stamp, signal) : { confirmed: true };
    },
  };
  return { driver, actions, reads: () => reads, set(patch: Partial<Focus>) { focus = { ...state, ...patch }; } };
}

test("本机总开关默认关闭：未注册、不能越权补注册；没有受管驱动和助理桌面时明确报不可用", async t => {
  const localOnly = local();
  const h = await lab(t, { host: localOnly.driver });
  const a = h.open("关闭", keys);
  assert(!a.names.some(v => v.startsWith("host.")));
  await assert.rejects(a.call("host.input", click), /tool_denied/);
  assert.equal(h.s.toolsPolicy().hostControl, false);
  h.policy({ hostControl: true, assistantDesktop: true });
  await assert.rejects(a.call("host.screen"), /tool_denied/);
  const b = h.open("无桌面", ["desktop.attach", "desktop.input", "desktop.screen", "desktop.start", "desktop.stop"]);
  assert(!b.names.includes("desktop.start") && !b.names.includes("desktop.stop"));
  assert.equal((await b.call("desktop.attach")).reason, "desktop_unavailable");
  assert.equal((await b.call("desktop.input", click)).reason, "desktop_unavailable");
  assert.equal(localOnly.reads(), 0);
  assert.deepEqual(localOnly.actions, []);
  const uninstalled = await lab(t);
  uninstalled.policy({ hostControl: true });
  assert.equal((await uninstalled.open("无驱动", keys).call("host.screen")).code, "unavailable");
});

test("本机每个写动作单卡绑定，锁屏、密码弹窗、副屏失联、越界与等确认时焦点改变都不发输入", async t => {
  const device = local();
  const h = await lab(t, { host: device.driver });
  h.policy({ hostControl: true, askBeforeEditFile: false, askBeforeOutbound: false });
  const a = h.open("输入保护", keys);
  for (const state of [{ locked: true }, { secureInput: true }, { sensitive: true },
    { application: "Keychain Access" }, { title: "系统凭据" }, { title: "1Password" }, { displays: [] }]) {
    device.set(state);
    assert.equal((await a.call("host.input", click)).denied, true);
    assert.equal((await a.call("host.screen")).denied, true);
  }
  assert.equal(device.reads(), 0);
  device.set({});
  assert.equal((await a.call("host.screen")).index, 1);
  assert.equal(h.kit.screenshot(a.run.id), 1);
  for (const args of [{ ...click, x: 100 }, { ...click, display: "unplugged" }, { ...click, y: -1 },
    { kind: "hotkey", keys: ["unknown"] }, { kind: "run_script" }])
    assert.equal((await a.call("host.input", args)).denied, true);
  await assert.rejects(a.call("host.input", { ...click, allowLocked: true }), /Malformed/);
  assert.equal(h.s.getConsoleSnapshot().waiting.length, 0);
  for (const change of [{ generation: "new" }, { locked: true }, { displays: [] }]) {
    device.set({});
    const pending = a.call("host.input", click);
    device.set(change);
    const old = a.decide();
    assert.equal((await pending).denied, true);
    assert.equal(h.s.getMissionTree(a.root.id).approvals.find(p => p.id === old.id)?.consumedAt, null);
  }
  device.set({});
  const rejected = a.call("host.input", click);
  a.decide("reject");
  assert.equal((await rejected).denied, true);
  assert.equal(device.actions.length, 0);
  const seen = new Set<string>();
  const secret = "测试正文不应入账";
  for (const action of [click, { kind: "type", text: secret }, { kind: "hotkey", keys: ["cmd", "a"] },
    { kind: "clipboard", text: secret }]) {
    const done = a.call("host.input", action);
    assert.equal(device.actions.length, seen.size);
    const card = a.decide();
    assert.equal(card.kind, "computer");
    assert(!card.action.includes(secret));
    assert.equal((await done).confirmed, true);
    assert.throws(() => h.s.respondApproval({ ...binding(card), decision: "approve" }), (error: unknown) =>
      error instanceof CompanyError && error.code === "conflict" && error.presentation?.reason === "approval_already_settled");
    assert.equal(device.actions.length, seen.size + 1);
    seen.add(card.actionDigest);
  }
  assert.equal(seen.size, 4);
  assert(!JSON.stringify(h.s.getMissionTree(a.root.id)).includes(secret));
  assert(!JSON.stringify(h.s.getEventsAfter(0, 500)).includes(secret));
  assert(!JSON.stringify(h.db.prepare("SELECT * FROM tool_audit_log").all()).includes(secret));
  assert.equal(h.db.prepare("SELECT count(*) AS n FROM approvals WHERE consumed_at IS NOT NULL").get()?.n, 4);
  assert.equal(a.active.pending.size, 0);
});

test("两个独立宿主竞争同机键鼠：先申请后撞车仍拒绝，直到前一个真实终态才放开单槽", async t => {
  const hold = Promise.withResolvers<{ confirmed: true }>();
  const one = local(async () => hold.promise);
  const two = local();
  const first = await lab(t, { host: one.driver });
  const second = await lab(t, { host: two.driver });
  first.policy({ hostControl: true }); second.policy({ hostControl: true });
  const a = first.open("A", keys), b = second.open("B", keys);
  const fight = b.call("host.input", click);
  const win = a.call("host.input", click);
  a.decide();
  await until(() => one.actions.length === 1);
  const stale = b.decide();
  assert.equal((await fight).code, "busy");
  assert.equal(second.s.getMissionTree(b.root.id).approvals.find(c => c.id === stale.id)?.consumedAt, null);
  assert.equal((await b.call("host.input", click)).reason, "keyboard_busy");
  assert.equal(two.actions.length, 0);
  hold.resolve({ confirmed: true });
  await win;
  const another = b.call("host.input", click);
  b.decide();
  assert.equal((await another).confirmed, true);
  assert.equal(two.actions.length, 1);
});

test("设置变更使尚未领用的电脑确认立刻作废：签名主台拒绝旧卡且无键鼠副作用", async t => {
  const machine = local();
  const h = await connected(t, { capability: "host.input", worker(goal, model, res, replies) {
    if (!replies.length) callTool(res, "host.input", click);
    else {
      assert.equal(obj(replies[0]).denied, true);
      callTool(res, "artifact.submit", { artifact: artifact(goal + "-" + model) }, "report");
    }
    return true;
  } }, { host: machine.driver });
  const on = ok(await h.call({ kind: "tools.policy.set", expectedRev: 1, patch: { hostControl: true } }));
  await h.post("改设置");
  const card = await h.card("改设置");
  ok(await h.call({ kind: "tools.policy.set", expectedRev: on.rev, patch: { hostControl: false } }));
  assert.deepEqual(await h.call({ kind: "decision.respond", response: { ...binding(card), decision: "approve" } }),
    { ok: false, code: "conflict", reason: "approval_policy_changed", detail: "本次审批的权限设置已变，这张审批卡已失效。" });
  await h.done("改设置");
  assert.equal(machine.actions.length, 0);
  const tree = ok(await h.call({ kind: "mission.tree", missionId: card.missionId }));
  assert.equal(tree.approvals[0]?.state, "cancelled");
  assert.equal(tree.approvals[0]?.consumedAt, null);
});

test("助理电脑命名空间独立：同名岗位各自登记、精准关闭，不泄到本机驱动或别人的桌面", async t => {
  const native = local(), virtual = local();
  const started: string[] = [], stopped: string[] = [];
  const engine: DesktopEngine = { create(identity) {
    assert(identity.name.startsWith(product.desktopPrefix));
    assert.equal(identity.vmName, product.vmName);
    assert.equal(identity.wslName, product.wslName);
    started.push(identity.name);
    return { identity, driver: virtual.driver, async ready(signal) { signal.throwIfAborted(); },
      async close() { stopped.push(identity.name); } };
  } };
  const h = await lab(t, { host: native.driver, desktop: engine });
  h.policy({ assistantDesktop: true });
  const names = ["desktop.attach", "desktop.screen", "desktop.input", "desktop.detach"];
  const a = h.open("A", names), b = h.open("B", names);
  assert.equal((await a.call("desktop.screen")).code, "conflict");
  for (const user of [a, b]) {
    const job = user.call("desktop.attach");
    user.decide();
    assert.equal((await job).ready, true);
    assert.equal((await user.call("desktop.screen")).display, "two");
  }
  assert.equal(new Set(started).size, 2);
  a.stop();
  await h.kit.finish(a.run.id);
  assert.deepEqual(stopped, [started[0]]);
  const act = b.call("desktop.input", click);
  assert.equal(b.decide().kind, "computer");
  assert.equal((await act).confirmed, true);
  const stop = b.call("desktop.detach");
  b.decide();
  await stop;
  assert.deepEqual(stopped, started);
  assert.deepEqual(native.actions, []);
  assert.equal(native.reads(), 0);
  assert.equal(virtual.actions.length, 1);
});

test("本机驱动迟迟不回：暂停立即关闸但不早放键鼠槽；只有原驱动结束后别人才可操作", async t => {
  const hold = Promise.withResolvers<{ confirmed: true }>();
  const machine = local(async () => hold.promise);
  const h = await lab(t, { host: machine.driver });
  h.policy({ hostControl: true });
  const a = h.open("A", keys), b = h.open("B", keys);
  const claim = a.call("host.input", click);
  const card = a.decide();
  await until(() => machine.actions.length === 1);
  const rejected = assert.rejects(claim, /driver_aborted/);
  try {
    a.stop();
    await h.kit.finish(a.run.id);
    await rejected;
    assert.deepEqual([...a.active.pending], ["host.input:" + card.id]);
    assert.equal((await b.call("host.input", click)).reason, "keyboard_busy");
    assert.equal(machine.actions.length, 1);
  } finally { hold.resolve({ confirmed: true }); }
  await new Promise<void>(resolve => setImmediate(resolve));
  const next = b.call("host.input", click);
  b.decide();
  assert.equal((await next).confirmed, true);
  assert.equal(machine.actions.length, 2);
});

test("桌面回收未确认不得提前结项：先封本次尝试，登记待核实，保留已提交证据而不误报最近交付", async t => {
  const fake = local();
  let closed = 0;
  const desktop: DesktopEngine = { create(identity) {
    return { identity, driver: fake.driver, async ready() {},
      async close() { closed++; throw Error("missing close acknowledgement"); } };
  } };
  const h = await connected(t, { capability: "desktop.attach", worker(goal, model, res, replies) {
    if (!replies.length) callTool(res, "desktop.attach", {});
    else {
      assert.equal(obj(replies[0]).ready, true);
      callTool(res, "artifact.submit", { artifact: artifact(goal + "-" + model) }, "commit");
    }
    return true;
  } }, { desktop });
  ok(await h.call({ kind: "tools.policy.set", expectedRev: 1, patch: { assistantDesktop: true } }));
  await h.post("等待关闭");
  const card = await h.card("等待关闭");
  await h.approve(card);
  const tree = await poll(async () => {
    const v = ok(await h.call({ kind: "mission.tree", missionId: card.missionId }));
    return v.root.controlState === "paused" ? v : undefined;
  });
  assert.equal(closed, 1);
  const r = tree.runs.find(row => row.id === card.runId)!;
  assert.equal(r.state, "paused");
  assert.deepEqual(r.pendingUnknownEffects, ["tool.cleanup:" + r.execSessionId]);
  assert.equal(tree.root.resultArtifactId, null);
  assert.equal(tree.artifacts.length, 1);
  assert.equal((await h.view()).recent.length, 0);
  assert.deepEqual(await h.call({ kind: "mission.resume", missionId: card.missionId, expectedEpoch: tree.root.epoch }),
    { ok: false, code: "conflict" });
});
