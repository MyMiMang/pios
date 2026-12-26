import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as immediate } from "node:timers/promises";
import { startHost } from "../apps/desktop/host.ts";
import { createProactiveEngine } from "../apps/desktop/proactive-engine.ts";
import { planReminder } from "../apps/desktop/proactive-tools.ts";
import type { ProactivePolicyPatch } from "../packages/contracts/src/index.ts";
import { PROACTIVE_CLAIM_MS } from "../packages/company/src/index.ts";
import { PROACTIVE_REMINDER_PREFIX } from "../packages/contracts/src/index.ts";
import { commandClient } from "../packages/platform/src/index.ts";
import { deliver, first, harness, project, worker } from "./company-support.ts";
import { api, array, callTool, chatReply, model, obj, ok, server, type Json } from "./runtime-support.ts";
import { currentProviderTurn, parseProviderPrompt, setup } from "./scenario.ts";
import { fixture } from "./support.ts";
import { poll } from "./tools-support.ts";

const min = 60_000, hour = 60 * min;
const speak = { action: "speak", message: "交一下房租", reason: "还没看到办完" };
const silent = { action: "silent", reason: "已经办完了" };
const deferredReason = "快捷判断暂不可用，已按约定直接提醒";
type Harness = ReturnType<typeof harness>;
const once = (h: Harness, title: string, time = h.clock() + min) => h.store.createProactiveItem({ title, body: title,
  trigger: { kind: "once", fireAt: time } });
const policy = (h: Harness, patch: ProactivePolicyPatch = {}) => h.store.setProactivePolicy(h.store.getProactivePolicy().rev,
  { quietHoursEnabled: false, maxPerHour: 50, maxPerDay: 200, cooldownMinutes: 1, ...patch });
const messages = (h: Harness, segment = h.store.getCompany().segmentId) => h.store.listSegmentMessages(segment)
  .filter(m => m.clientId.startsWith(PROACTIVE_REMINDER_PREFIX));

test("A2：未到期零次调用，答复落回原话题，静默留痕，两种改期格式到新时间才触发", async t => {
  const h = harness(t), s = h.store;
  policy(h);
  const rows = [once(h, "发言", h.clock() + 2 * min), once(h, "已经处理"), once(h, "按延时改期"), once(h, "按时间改期")];
  const seg = s.getCompany().segmentId;
  s.turnPage();
  const calls: string[] = [];
  const engine = createProactiveEngine({ store: s, now: h.clock, think({ item, nowMs }) {
    calls.push(item.title);
    if (item.id === rows[1]?.id) return JSON.stringify(silent);
    if (item.attemptCount !== 1 || item.id === rows[0]?.id) return speak;
    return item.title === "按延时改期" ? { action: "reschedule", delayMinutes: 2, reason: "稍后更方便" }
      : { action: "reschedule", fireAt: nowMs + 3 * min, reason: "稍后更方便" };
  } });
  t.after(engine.close);
  await engine.start();
  for (let i = 0; i < 5; i++) { h.tick(100); await engine.nudge(); }
  assert.equal(calls.length, 0);
  assert.equal(messages(h, seg).length, 0);
  h.tick(min - 500);
  const [skip, relative, absolute] = rows.slice(1);
  assert(skip && relative && absolute);
  await engine.nudge();
  assert.deepEqual(calls, [skip.title, relative.title, absolute.title]);
  assert.equal(s.getProactiveItem(skip.id).status, "silenced");
  assert.equal(first(s.listProactiveDeliveries({ itemId: skip.id })).reason, silent.reason);
  assert.equal(s.getProactiveItem(relative.id).nextFireAt, h.clock() + 2 * min);
  assert.equal(s.getProactiveItem(absolute.id).nextFireAt, h.clock() + 3 * min);
  await engine.nudge();
  assert.equal(calls.length, 3);
  h.tick(min);
  await engine.nudge();
  assert.equal(messages(h, seg)[0]?.content, "提醒：交一下房租");
  assert.equal(messages(h).length, 0);
  h.tick(min);
  await engine.nudge();
  assert.equal(s.getProactiveItem(relative.id).status, "fired");
  assert.equal(s.getProactiveItem(absolute.id).status, "snoozed");
  h.tick(min);
  await engine.nudge();
  assert.equal(s.getProactiveItem(absolute.id).status, "fired");
  assert.equal(messages(h, seg).length, 3);
});

test("A3：离线漏过的提醒启动补发一次，两实例竞争、重启、取消和静默不重发", async t => {
  const h = harness(t);
  policy(h);
  const expired = once(h, "关机时到期");
  const muted = once(h, "已静默", h.clock() + 10);
  const cancelled = once(h, "已取消");
  h.store.cancelProactiveItem(cancelled.id, cancelled.rev);
  h.tick(10);
  const claim = h.store.claimProactiveItem(muted.id, muted.rev, h.clock());
  assert(claim);
  h.store.settleProactiveSilent({ id: muted.id, expectedRev: claim.rev, reason: "已经做了" });
  h.tick(2 * min);
  h.reopen();
  let calls = 0, notified = 0;
  const item = h.store.createProactiveItem({ title: "通知", body: "通知", trigger: { kind: "once", fireAt: h.clock() + min },
    notifyChannelId: "optional" });
  h.tick(2 * min);
  const make = () => createProactiveEngine({ store: h.store, now: h.clock, async think(input) {
    calls++;
    assert.equal(input.catchup, true);
    await immediate();
    return speak;
  }, async notifyChannel() { notified++; throw Error("notifier unavailable"); } });
  const a = make(), b = make();
  t.after(a.close); t.after(b.close);
  await Promise.all([a.start(), a.nudge(), b.start(), b.nudge()]);
  assert.equal(calls, 2);
  assert.equal(notified, 1);
  assert.equal(messages(h).length, 2);
  assert.equal(h.store.getProactiveItem(expired.id).status, "fired");
  assert.equal(h.store.getProactiveItem(item.id).status, "fired");
  assert.equal(h.store.getProactiveItem(cancelled.id).status, "cancelled");
  assert.equal(h.store.getProactiveItem(muted.id).status, "silenced");
  await Promise.all([a.close(), b.close()]);
  h.reopen();
  const restarted = make();
  t.after(restarted.close);
  await restarted.start();
  assert.equal(calls, 2);
  assert.equal(messages(h).length, 2);
});

test("启动接手未结算的认领，失败或非法模型输出用原提醒兜底", async t => {
  const h = harness(t), s = h.store;
  policy(h);
  const original = once(h, "确认已经到期");
  h.tick(min);
  assert(s.claimProactiveItem(original.id, original.rev, h.clock()));
  let calls = 0;
  const engine = createProactiveEngine({ store: s, now: h.clock, think({ item }) {
    calls++;
    if (item.id === original.id) throw Error("unavailable");
    return '{"action":"speak","message":"SQLITE_BUSY","reason":"没处理"}';
  } });
  t.after(engine.close);
  await engine.start();
  assert.equal(calls, 0);
  h.tick(PROACTIVE_CLAIM_MS);
  await engine.nudge();
  assert.equal(s.getProactiveItem(original.id).lastDecisionReason, deferredReason);
  const invalid = once(h, "按原话说");
  h.tick(min);
  await engine.nudge();
  assert.equal(s.getProactiveItem(invalid.id).lastDecisionReason, deferredReason);
  assert.deepEqual(messages(h).map(m => m.content), ["提醒：确认已经到期", "提醒：按原话说"]);
  assert.equal(calls, 2);
});

test("A5：真实项目结项、执行失败、巡检发现卡住及 SQL 闲置条件共用判断入口", async t => {
  const h = harness(t), s = h.store;
  policy(h);
  const p = project(s, "要结项"), w = worker(s, p);
  const q = project(s, "未结项", p.parent.departmentId), qw = worker(s, q, w.employee.roleId);
  const event = (title: string, trigger: Extract<Parameters<typeof s.createProactiveItem>[0]["trigger"], { kind: "event" }>) =>
    s.createProactiveItem({ title, body: title, trigger });
  s.recordSelfHealEvent(q.root.id, "mission", q.root.id, q.root.rev, "mission.ghost_wakeup", "历史巡检", {});
  const done = event("项目交付后验收", { kind: "event", eventKind: "mission.completed", missionId: p.root.id });
  const failure = event("任务失败时跟进", { kind: "event", eventKind: "task.failed", missionId: q.root.id, departmentId: q.parent.departmentId });
  const stalled = event("项目卡住时跟进", { kind: "event", eventKind: "mission.stalled", missionId: q.root.id });
  const manual = event("手动触发入口", { kind: "event", eventKind: "mission.completed", missionId: q.root.id });
  const idle = s.createProactiveItem({ title: "项目一段时间没动", body: "看看进度", trigger: {
    kind: "condition", conditionKind: "mission_idle", idleMinutes: 5, missionId: q.root.id } });
  const calls: { id: string; status: string | undefined }[] = [];
  const engine = createProactiveEngine({ store: s, now: h.clock, think({ item, mission }) {
    calls.push({ id: item.id, status: mission?.status });
    return { ...speak, message: item.body };
  } });
  t.after(engine.close);
  await engine.start();
  h.tick(min);
  await engine.nudge();
  assert.equal(calls.length, 0);
  deliver(s, p, w, "有据可查的项目结果");
  await poll(async () => s.getProactiveItem(done.id).status === "fired" ? true : undefined);
  assert.deepEqual(calls, [{ id: done.id, status: "已完成" }]);
  s.failRun(qw.employee.id, "unavailable");
  await poll(async () => s.getProactiveItem(failure.id).status === "fired" ? true : undefined);
  assert.equal(calls[1]?.id, failure.id);
  s.recordSelfHealEvent(q.root.id, "mission", q.root.id, q.root.rev, "mission.ghost_wakeup", "巡检发现项目卡住", {});
  await poll(async () => s.getProactiveItem(stalled.id).status === "fired" ? true : undefined);
  assert.equal(calls[2]?.id, stalled.id);
  h.tick(5 * min - 1);
  await engine.nudge();
  assert.equal(calls.length, 3);
  assert.equal(s.getProactiveItem(idle.id).status, "pending");
  h.tick(1);
  await engine.nudge();
  assert.equal(calls[3]?.id, idle.id);
  assert.equal(s.getProactiveItem(idle.id).status, "fired");
  await Promise.all([engine.triggerEvent("mission.completed", { missionId: q.root.id }),
    engine.triggerEvent("mission.completed", { missionId: q.root.id })]);
  assert.equal(calls[4]?.id, manual.id);
  assert.equal(calls.length, 5);
  assert.equal(messages(h).length, 5);
});

test("A6：跨午夜静默，结束前零调用；结束时同话题合并，不挤占两份额度", async t => {
  const h = harness(t), s = h.store;
  const start = new Date(2027, 0, 15, 23, 30).getTime(), morning = new Date(2027, 0, 16, 8).getTime();
  h.tick(start - h.clock());
  policy(h, { quietHoursEnabled: true, quietStartMinute: 23 * 60, quietEndMinute: 8 * 60, maxPerHour: 1 });
  const a = once(h, "签合同", start + min), b = once(h, "交房租", start + hour);
  let calls = 0;
  const engine = createProactiveEngine({ store: s, now: h.clock, think({ item }) {
    calls++;
    return { ...speak, message: item.body };
  } });
  t.after(engine.close);
  await engine.start();
  h.tick(min);
  await engine.nudge();
  assert.equal(s.getProactiveItem(a.id).nextFireAt, morning);
  assert.match(s.getProactiveItem(a.id).lastDecisionReason ?? "", /静默/);
  h.tick(59 * min);
  await engine.nudge();
  assert.equal(s.getProactiveItem(b.id).nextFireAt, morning);
  assert.equal(messages(h).length, 0);
  assert.equal(calls, 0);
  h.tick(morning - h.clock());
  await engine.nudge();
  assert.equal(calls, 1);
  assert.match(first(messages(h)).content, /签合同.*交房租/su);
  assert.equal(messages(h).length, 1);
  assert.equal(s.getProactiveItem(b.id).lastDecision, "merged");
  assert.match(first(s.listProactiveDeliveries({ itemId: b.id })).reason, /已合并/);
  const c = once(h, "另外一件事", morning);
  await engine.nudge();
  assert.equal(calls, 1);
  assert.match(s.getProactiveItem(c.id).lastDecisionReason ?? "", /小时/);
  assert(s.getProactiveItem(c.id).nextFireAt! > morning);
  h.tick(hour);
  await engine.nudge();
  assert.equal(calls, 2);
  assert.equal(s.getProactiveItem(c.id).status, "fired");
});

test("A6：一天上限与重复提醒冷却均在模型前执行", async t => {
  const h = harness(t), s = h.store;
  const at = new Date(2027, 0, 16, 10).getTime();
  h.tick(at - h.clock());
  policy(h, { maxPerDay: 1, cooldownMinutes: 10 });
  const row = s.createProactiveItem({ title: "经常喝水", body: "喝水", trigger: { kind: "recurring", schedule: { kind: "interval", everyMinutes: 5 } } });
  let count = 0;
  const engine = createProactiveEngine({ store: s, now: h.clock, think() { count++; return speak; } });
  t.after(engine.close);
  await engine.start();
  h.tick(5 * min);
  await engine.nudge();
  assert.equal(count, 1);
  const next = s.getProactiveItem(row.id);
  assert.equal(next.cooldownUntil, h.clock() + 10 * min);
  h.tick(5 * min);
  await engine.nudge();
  assert.equal(count, 1);
  assert.equal(s.getProactiveItem(row.id).rev, next.rev);
  const extra = once(h, "另外提醒一次", h.clock());
  await engine.nudge();
  assert.equal(count, 1);
  assert.match(s.getProactiveItem(extra.id).lastDecisionReason ?? "", /今天/);
  assert.equal(s.getProactiveItem(extra.id).nextFireAt, new Date(2027, 0, 17).getTime());
  h.tick(5 * min);
  await engine.nudge();
  assert.equal(count, 1);
  assert.match(s.getProactiveItem(row.id).lastDecisionReason ?? "", /今天/);
});

test("取消已认领的提醒能拦住在途判断；close 中断判断而不落账", async t => {
  const h = harness(t), s = h.store;
  policy(h);
  const row = once(h, "用户已取消"), pending = once(h, "待下次恢复", h.clock() + 2 * min);
  let calls = 0;
  let signal: AbortSignal | undefined;
  const answer = Promise.withResolvers<unknown>();
  const engine = createProactiveEngine({ store: s, now: h.clock, think(_input, incoming) {
    signal = incoming;
    if (++calls === 1) return answer.promise;
    return new Promise(() => {});
  } });
  t.after(engine.close);
  await engine.start();
  h.tick(min);
  const cycle = engine.nudge();
  await poll(async () => calls === 1 ? true : undefined);
  s.cancelProactiveItem(row.id, s.getProactiveItem(row.id).rev);
  answer.resolve(speak);
  await cycle;
  assert.equal(messages(h).length, 0);
  assert.equal(s.getProactiveItem(row.id).status, "cancelled");
  h.tick(min);
  const other = engine.nudge();
  await poll(async () => calls === 2 ? true : undefined);
  await engine.close();
  await other;
  assert.equal(signal?.aborted, true);
  assert.equal(s.getProactiveItem(pending.id).status, "pending");
  assert.equal(messages(h).length, 0);
});

test("A4：工具委托真实账本命令，改期跨过旧时间，取消后不再触发", async t => {
  const h = harness(t), s = h.store;
  policy(h);
  const source = s.submitMessage({ clientId: "manage-reminders", content: "顺手设置提醒" });
  const signal = new AbortController().signal;
  const manage = (args: Json) => planReminder(args, source, async c => {
    switch (c.kind) {
      case "proactive.create": {
        assert(c.trigger);
        const { kind: _kind, whenText: _text, ...item } = c;
        return { ok: true, value: s.createProactiveItem({ ...item, trigger: c.trigger }) };
      }
      case "proactive.reschedule": {
        assert(c.fireAt);
        return { ok: true, value: s.rescheduleProactiveItem({ id: c.id, fireAt: c.fireAt }) };
      }
      case "proactive.cancel": return { ok: true, value: s.cancelProactiveItem(c.id, c.expectedRev) };
      case "proactive.list": return { ok: true, value: s.listProactiveItems() };
      default: return assert.fail("unexpected command");
    }
  }, signal).execute();
  const add = (title: string) => manage({ action: "create", title, body: title, trigger: { kind: "once", fireAt: h.clock() + min } });
  const moved = obj(await add("要改期")), cancelled = obj(await add("要取消"));
  assert.equal(array(await manage({ action: "list" })).length, 2);
  const next = h.clock() + 2 * min;
  await manage({ action: "reschedule", id: moved.id, fireAt: next });
  await manage({ action: "cancel", id: cancelled.id });
  let calls = 0;
  const engine = createProactiveEngine({ store: s, now: h.clock, think() { calls++; return speak; } });
  t.after(engine.close);
  await engine.start();
  h.tick(min);
  await engine.nudge();
  assert.equal(calls, 0);
  h.tick(min);
  await engine.nudge();
  assert.equal(calls, 1);
  assert.deepEqual(await manage({ action: "list" }), []);
  assert.equal(first(messages(h)).content, "提醒：交一下房租");
});

test("桌面宿主：复杂请求经前台工具、确认与真实命令落账；到点走一次真实 memoryModel 离线通道", async t => {
  let quickCalls = 0;
  const mock = await server(t, (request, res) => {
    const { text, toolMessages } = currentProviderTurn(request);
    const { payload } = parseProviderPrompt(text);
    const tools = array(request.tools ?? []).map(v => obj(obj(v).function).name);
    if (Object.hasOwn(payload, "要提醒的事")) {
      quickCalls++;
      assert.equal(request.model, "chat");
      assert.deepEqual(tools, []);
      assert.equal(payload.要提醒的事, "交房租");
      assert.match(JSON.stringify(payload.最近对话), /另办一件/);
      return chatReply(res, JSON.stringify(speak));
    }
    assert(tools.includes("pi__reminder__manage"));
    const args = toolMessages.length === 0 ? { action: "create", title: "交房租", body: "交房租", whenText: "两小时后" } :
      toolMessages.length === 1 ? { action: "list" } : null;
    if (args) return callTool(res, "pi.reminder.manage", args, `rem-${toolMessages.length}`);
    const item = obj(first(array(JSON.parse(String(toolMessages[1]?.content)))));
    if (toolMessages.length === 2) return callTool(res, "pi.reminder.manage", { action: "reschedule", id: item.id,
      expectedRev: item.rev, fireAt: Date.now() + 500 }, "move-reminder");
    assert.equal(obj(JSON.parse(String(toolMessages[2]?.content))).status, "snoozed");
    chatReply(res, "已经为你改好提醒。");
  });
  const h = await startHost(fixture(t));
  t.after(h.close);
  const call = commandClient(h.bootstrap);
  const ch = ok(await call({ kind: "channel.put", channel: api(mock.url, "openai", ["chat", "lead", "design", "write"].map(id => model(id))), expectedRevision: 0 }));
  ok(await call({ kind: "account.put", expectedRevision: ch.revision, account: { channel: "loop", id: "one", proxyId: null, auth: "api_key" }, secret: "local-only" }));
  ok(await call({ kind: "company.initialize", setup }));
  const prior = ok(await call({ kind: "proactive.policy.get" }));
  ok(await call({ kind: "proactive.policy.set", expectedRev: prior.rev, patch: { quietHoursEnabled: false } }));
  const submitted = ok(await call({ kind: "message.submit", message: { clientId: "complex-reminder", chatLane: "front",
    content: "记住交房租这件开销。另办一件：登记房租的到期安排，再改一下时间。" } }));
  const pendingCard = () => poll(async () => ok(await call({ kind: "chat.approvals.list" })).find(v => v.state === "pending"));
  const approve = async (id: string) => ok(await call({ kind: "chat.approval.respond", id, decision: "approved" }));
  await approve((await pendingCard()).id);
  const created = first(ok(await call({ kind: "proactive.list" })));
  assert.equal(created.segmentId, submitted.segmentId);
  assert.equal(created.sourceMessageId, submitted.id);
  assert.equal(quickCalls, 0);
  await approve((await pendingCard()).id);
  const receipt = await poll(async () => {
    const snapshot = ok(await call({ kind: "console.snapshot" }));
    return snapshot.messages.find(m => m.clientId.startsWith(PROACTIVE_REMINDER_PREFIX));
  });
  assert.equal(receipt.content, "提醒：交一下房租");
  assert.equal(receipt.segmentId, submitted.segmentId);
  assert.equal(quickCalls, 1);
  await poll(async () => ok(await call({ kind: "message.result", messageId: submitted.id })).runs.some(r => r.state === "succeeded") || undefined);
  await immediate();
  assert(!JSON.stringify(ok(await call({ kind: "memory.search", query: "交房租这件开销" }))).includes("交房租这件开销"));
  assert.equal(quickCalls, 1);
});

test("事件触发后被免打扰顺延，重启只补发已命中的提醒，不重放历史事件", async t => {
  const h = harness(t), s = h.store;
  const at = new Date(2027, 0, 16, 23, 45).getTime(), end = new Date(2027, 0, 17, 8).getTime();
  h.tick(at - h.clock());
  policy(h, { quietHoursEnabled: true, quietStartMinute: 23 * 60, quietEndMinute: 8 * 60 });
  const p = project(s, "免打扰期间卡住"), trigger = { kind: "event", eventKind: "mission.stalled", missionId: p.root.id } as const;
  const add = (title: string) => s.createProactiveItem({ title, body: title, trigger });
  const firstItem = add("按约定稍后提醒");
  const before = createProactiveEngine({ store: s, now: h.clock, think: () => { assert.fail("静默时段不得调用"); } });
  t.after(before.close);
  await before.start();
  s.recordSelfHealEvent(p.root.id, "mission", p.root.id, p.root.rev, "mission.ghost_wakeup", "项目卡住", {});
  await before.nudge();
  assert.equal(s.getProactiveItem(firstItem.id).nextFireAt, end);
  await before.close();
  const later = add("只等下一次事件");
  h.tick(end - h.clock() + 1);
  const calls: string[] = [];
  const after = createProactiveEngine({ store: s, now: h.clock, think({ item }) { calls.push(item.id); return speak; } });
  t.after(after.close);
  await after.start();
  assert.deepEqual(calls, [firstItem.id]);
  assert.equal(s.getProactiveItem(later.id).status, "pending");
  assert.equal(s.getProactiveItem(firstItem.id).status, "fired");
});
