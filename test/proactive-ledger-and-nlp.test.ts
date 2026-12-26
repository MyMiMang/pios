import assert from "node:assert/strict";
import { test } from "node:test";
import { buildHostChatTimeline } from "../apps/console/src/api/host-projection-chat.ts";
import { captureChatMemory } from "../apps/desktop/auto-memory.ts";
import { isReminderUtterance, parseChineseTimeExpression, parseProactiveChatIntent } from "../apps/desktop/proactive-nlp.ts";
import { PROACTIVE_CLAIM_MS } from "../packages/company/src/index.ts";
import { migrate } from "../packages/company/src/migrations.ts";
import { isPhase3CommandName, PROACTIVE_ACK_PREFIX, PROACTIVE_REMINDER_PREFIX } from "../packages/contracts/src/index.ts";
import { allowedTools } from "../packages/runtime/src/index.ts";
import { first, harness, omitFourteenth, project } from "./company-support.ts";
import { ok } from "./runtime-support.ts";
import { connected } from "./tools-support.ts";

const local = (d: number, h: number, m = 0, s = 0) => new Date(2026, 11, d, h, m, s).getTime();
const base = local(7, 17);
const minute = 60_000;

test("中文时间：相对、本地日期和周次、24h、中文钟点和严格校验", () => {
  for (const [phrase, expected] of [
    ["明天下午3点", local(8, 15)], ["明天 15:00", local(8, 15)], ["今天晚上8点半", local(7, 20, 30)],
    ["后天上午10点15分", local(9, 10, 15)], ["大后天9点", local(10, 9)], ["30分钟后", base + 30 * minute],
    ["2小时后", base + 120 * minute], ["半小时后", base + 30 * minute], ["下周一早上9点", local(14, 9)],
    ["周三下午2点半", local(9, 14, 30)], ["12月28日14:30", local(28, 14, 30)], ["2026年12月28日下午3点", local(28, 15)],
    ["下午4点", local(8, 16)], ["１８：３０", local(7, 18, 30)], ["18:30:47", local(7, 18, 30, 47)],
    ["二十分钟后", base + 20 * minute], ["三十秒后", base + 30_000],
  ] as const) assert.equal(parseChineseTimeExpression(phrase, base)?.fireAt, expected, phrase);
  for (const phrase of ["今天上午9点", "昨天", "明天25:00", "明天下午3点99分", "2026年2月30日下午3点", "18:69", "0分钟后", "1.5小时后"])
    assert.equal(parseChineseTimeExpression(phrase, base), null, phrase);
});

test("确定性意图只接单一明确请求，保留相对项目与改撤目标", () => {
  assert.deepEqual(parseProactiveChatIntent("记得明天下午3点提醒我交房租", base), {
    kind: "create_once", title: "交房租", body: "交房租", fireAt: local(8, 15), formattedTime: "明天 15:00",
    confirmText: "记下了，明天 15:00 提醒你：交房租。",
  });
  assert.equal(parseProactiveChatIntent("明天15:00提醒我开会", base)?.kind, "create_once");
  assert.equal(parseProactiveChatIntent("30分钟后叫我喝水", base)?.kind, "create_once");
  assert.deepEqual(parseProactiveChatIntent("这个项目结项了提醒我验收", base), {
    kind: "create_event", currentMission: true, title: "验收", body: "验收", eventKind: "mission.completed", confirmText: "记下了，项目结项时提醒你：验收。",
  });
  assert.equal(parseProactiveChatIntent("有任务失败时提醒我", base)?.kind, "create_event");
  const idle = parseProactiveChatIntent("项目超过2小时没动提醒我", base);
  assert(idle?.kind === "create_event" && "idleMinutes" in idle && idle.idleMinutes === 120);
  assert.deepEqual(parseProactiveChatIntent("把交房租的提醒改到明天下午5点", base), { kind: "reschedule", targetQuery: "交房租",
    fireAt: local(8, 17), formattedTime: "明天 17:00" });
  assert.deepEqual(parseProactiveChatIntent("交房租明天再说", base), { kind: "reschedule", targetQuery: "交房租",
    fireAt: local(8, 9), formattedTime: "明天 09:00" });
  assert.equal(parseProactiveChatIntent("改到后天上午10点", base)?.kind, "reschedule");
  for (const [phrase, q] of [["取消交房租提醒", "交房租"], ["取消提醒", ""], ["不用提醒我交房租了", "交房租"]] as const)
    assert.deepEqual(parseProactiveChatIntent(phrase, base), { kind: "cancel", targetQuery: q });
  for (const phrase of ["帮我总结一下周报，顺便明天3点提醒我发给王总", "明天3点提醒我发给王总，列一下清单", "下午三点天气怎么样",
    "明天3点提醒我开会；后天3点提醒我交房租", "你会在明天提醒我吗", "取消合同说明里的提醒，帮我润色"])
    assert.equal(parseProactiveChatIntent(phrase, base), null, phrase);
});

test("A1/A4：真实前台聊天及 IPC 创建、确认、改撤，且不调用模型", async t => {
  const ctx = await connected(t, {});
  const data = { clientId: "chat-rent", content: "记得明天下午3点提醒我交房租", chatLane: "front" as const };
  const reference = Date.now();
  const msg = ok(await ctx.call({ kind: "message.submit", message: data }));
  const replay = ok(await ctx.call({ kind: "message.submit", message: data }));
  assert.equal(replay.id, msg.id);
  const row = first(ok(await ctx.call({ kind: "proactive.list" })));
  assert.equal(row.nextFireAt, parseChineseTimeExpression("明天下午3点", reference)?.fireAt);
  assert.equal(row.sourceMessageId, msg.id);
  const initial = await ctx.view();
  const ack = initial.messages.find(m => m.clientId === PROACTIVE_ACK_PREFIX + msg.id);
  assert(ack);
  assert.equal(ack.content, "记下了，明天 15:00 提醒你：交房租。");
  assert.equal(ack.replyToId, msg.id);
  const tape = buildHostChatTimeline({ snapshot: initial, catalog: [], artifactById: new Map(), approvals: [], unresolvedEffects: [],
    missionTrees: {}, completedTrees: {}, messageResults: {} }).chat;
  assert(tape.some(line => line.role === "gm" && line.text === ack.content));
  await ctx.post("把交房租的提醒改到明天下午5点");
  const newTime = first(ok(await ctx.call({ kind: "proactive.list" })));
  assert.equal(newTime.status, "snoozed");
  assert(newTime.nextFireAt && row.nextFireAt);
  assert.equal(newTime.nextFireAt, row.nextFireAt + 2 * 60 * minute);
  const cancel = await ctx.post("取消提醒");
  assert.equal((await ctx.post("取消提醒")).id, cancel.id);
  assert.equal(first(ok(await ctx.call({ kind: "proactive.list", status: "cancelled" }))).id, row.id);
  const create = ok(await ctx.call({ kind: "proactive.create", title: "喝水", body: "喝水", whenText: "半小时后" }));
  assert.equal(create.trigger.kind, "once");
  assert.equal(ok(await ctx.call({ kind: "proactive.reschedule", id: create.id, whenText: "2小时后" })).status, "snoozed");
  assert.equal(ctx.provider.received.length, 0);
  assert.equal((await ctx.view()).running.length, 0);
  assert(isPhase3CommandName("proactive__policy__set"));
});

test("A3/A4：关机错过、重启认领和租约过期、改期不走旧时点、原话题唯一投递与取消", t => {
  const h = harness(t);
  const s = h.store;
  const source = s.submitMessage({ clientId: "early-rent", content: "交房租" });
  const fireAt = h.clock() + minute;
  const plan = { title: "交房租", body: "交房租", trigger: { kind: "once" as const, fireAt }, sourceMessageId: source.id };
  const row = s.createProactiveItem(plan);
  assert.equal(s.createProactiveItem(plan).id, row.id);
  const cancel = s.createProactiveItem({ ...plan, sourceMessageId: null, dedupeKey: "cancel" });
  assert.equal(s.createProactiveItem({ ...plan, dedupeKey: "cancel" }).id, cancel.id);
  s.cancelProactiveItem(cancel.id, cancel.rev);
  const shifted = s.rescheduleProactiveItem({ id: row.id, fireAt: fireAt + minute, expectedRev: row.rev });
  const other = s.turnPage();
  assert.deepEqual(s.listDueProactiveItems(fireAt), []);
  assert.equal(s.claimProactiveItem(row.id, shifted.rev, fireAt), null);
  h.tick(3 * minute);
  let restored = h.reopen();
  const due = first(restored.listDueProactiveItems(h.clock()));
  const lost = restored.claimProactiveItem(due.id, due.rev, h.clock());
  assert(lost);
  assert.equal(restored.claimProactiveItem(due.id, lost.rev, h.clock()), null);
  assert.deepEqual(restored.listDueProactiveItems(h.clock()), []);
  restored = h.reopen();
  h.tick(PROACTIVE_CLAIM_MS);
  const fresh = restored.claimProactiveItem(due.id, lost.rev, h.clock());
  assert(fresh && fresh.attemptCount === 2);
  const speak = { id: due.id, content: "该交房租了。", reason: "已到约定时间" };
  assert.throws(() => restored.settleProactiveSpeak({ ...speak, expectedRev: lost.rev }), /过期/);
  const done = restored.settleProactiveSpeak({ ...speak, expectedRev: fresh.rev });
  assert.equal(done.status, "fired");
  assert.throws(() => restored.settleProactiveSpeak({ ...speak, expectedRev: fresh.rev }), /过期/);
  restored = h.reopen();
  assert.deepEqual(restored.listDueProactiveItems(h.clock()), []);
  assert.equal(restored.countProactiveSpeaksSince(fireAt), 1);
  assert.equal(restored.listProactiveDeliveries({ itemId: done.id }).filter(delivery => delivery.action === "speak").length, 1);
  assert.equal(restored.getConsoleSnapshot().company.segmentId, other);
  restored.selectSegment(source.segmentId);
  const reminders = restored.getConsoleSnapshot().messages.filter(m => m.clientId.startsWith(PROACTIVE_REMINDER_PREFIX));
  assert.equal(reminders.length, 1);
  assert.equal(reminders[0]?.id, done.deliveredMessageId);
  assert.equal(reminders[0]?.chatLane, "front");
  assert.deepEqual(restored.getMessageResult(first(reminders).id).runs, []);
});

test("内部提醒不可伪造，两种消息和已确认来源均不会重排模型", t => {
  const h = harness(t);
  const s = h.store;
  const source = s.submitMessage({ clientId: "pending", content: "明天3点提醒我" });
  const root = s.submitMessage({ clientId: "previous-parent", content: "上条" });
  const run = s.queueRun({ kind: "chat", messageId: root.id });
  const { message } = s.recordInTurnMessage({ clientId: "steered-source", content: "第二条", segmentId: root.segmentId },
    { parentMessageId: root.id, runId: run.id, mode: "steer" }, { ok: true, action: "steered", runId: run.id, requestHash: "fixture" });
  const ackId = PROACTIVE_ACK_PREFIX + message.id;
  const reminderId = PROACTIVE_REMINDER_PREFIX + "test";
  const plain = { segmentId: root.segmentId, content: "仅内部" };
  for (const clientId of [ackId, reminderId, reminderId.toUpperCase()])
    assert.throws(() => s.acceptMessage({ clientId, ...plain }), /内部使用/);
  assert(s.recoverRunControlMessages().includes(message.id));
  assert.equal(s.getConsoleSnapshot().inTurnReceipts?.find(m => m.messageId === message.id)?.messageId, message.id);
  const acknowledge = { ...plain, clientId: ackId, intent: "proactive_ack" as const, replyToId: message.id };
  const ack = s.deliverProactiveMessage(acknowledge);
  assert.equal(s.deliverProactiveMessage({ ...acknowledge, content: "重复生成的文字" }).id, ack.id);
  const queued = s.queueRun({ kind: "chat", messageId: source.id });
  s.deliverProactiveMessage({ ...plain, clientId: PROACTIVE_ACK_PREFIX + source.id, intent: "proactive_ack", replyToId: source.id });
  assert.equal(s.getRun(queued.id).state, "cancelled");
  s.deliverProactiveMessage({ ...plain, clientId: reminderId, intent: "proactive_reminder" });
  const restarted = h.reopen();
  assert(!restarted.recoverRunControlMessages().includes(message.id));
  assert(!restarted.getConsoleSnapshot().inTurnReceipts?.some(m => m.messageId === message.id));
  for (const id of [message.id, ack.id]) assert.equal(restarted.promoteRunControlMessage(id), null);
});

test("账本事件范围、纯 SQL 闲置判定、重启后找回已认领事件、只追加审计与重复提醒", t => {
  const h = harness(t);
  let s = h.store;
  const { root, parent } = project(s, "测试项目");
  const content = { title: "验收", body: "准备验收" };
  const precise = s.createProactiveItem({ ...content, trigger: { kind: "event", eventKind: "mission.completed",
    missionId: root.id, departmentId: parent.departmentId } });
  const condition = s.createProactiveItem({ ...content, trigger: { kind: "condition", conditionKind: "mission_idle", idleMinutes: 2 } });
  assert.deepEqual(s.listMatchingEventProactiveItems("mission.completed", { missionId: root.id }), []);
  assert.deepEqual(s.listMatchingEventProactiveItems("task.failed", { departmentId: parent.departmentId, missionId: root.id }), []);
  assert.equal(first(s.listMatchingEventProactiveItems("mission.completed", { departmentId: parent.departmentId, missionId: root.id })).id, precise.id);
  assert.deepEqual(s.listIdleActiveMissions(h.clock(), 2, root.id), []);
  h.tick(2 * minute);
  assert.equal(first(s.listIdleActiveMissions(h.clock(), 2, root.id)).id, root.id);
  assert.equal(first(s.listActiveConditionProactiveItems()).id, condition.id);
  const claimed = s.claimProactiveItem(precise.id, precise.rev, h.clock());
  assert(claimed);
  assert.deepEqual(s.listDueProactiveItems(h.clock()), []);
  s = h.reopen();
  h.tick(PROACTIVE_CLAIM_MS);
  const due = first(s.listDueProactiveItems(h.clock()));
  assert.equal(due.id, precise.id);
  const lease = s.claimProactiveItem(due.id, due.rev, h.clock());
  assert(lease);
  const postponed = s.settleProactiveDeferred({ id: lease.id, expectedRev: lease.rev, reason: "免打扰", fireAt: h.clock() + minute });
  assert.equal(postponed.status, "snoozed");
  assert.throws(() => s.db.exec("UPDATE proactive_deliveries SET reason='other'"), /immutable/);
  assert.throws(() => s.db.exec("DELETE FROM proactive_deliveries"), /immutable/);
  const recurring = s.createProactiveItem({ ...content, trigger: { kind: "recurring", schedule: { kind: "interval", everyMinutes: 60 } } });
  h.tick(60 * minute);
  const use = s.claimProactiveItem(recurring.id, recurring.rev, h.clock());
  assert(use);
  const done = s.settleProactiveSilent({ id: use.id, expectedRev: use.rev, reason: "无需打扰" });
  assert.equal(done.status, "pending");
  assert.equal(done.nextFireAt, h.clock() + 60 * minute);
  assert.equal(s.listProactiveDeliveries({ itemId: recurring.id })[0]?.action, "silent");
});

test("v14 从 v13 事务升级保留原校验与数据；默认设置与修改使用版本检查", t => {
  const { store: s } = harness(t);
  const msg = s.submitMessage({ clientId: "survives-migration", content: "历史消息" });
  const digest = () => s.db.prepare("SELECT * FROM schema_migrations WHERE version<=13 ORDER BY version").all();
  const before = digest();
  omitFourteenth(s.db);
  s.db.exec("CREATE TEMP TRIGGER stop_v14 BEFORE INSERT ON schema_migrations WHEN NEW.version=14 BEGIN SELECT RAISE(ABORT,'stop v14'); END");
  assert.throws(() => migrate(s.db, s.instanceId), /stop v14/);
  assert.equal(s.db.prepare("SELECT name FROM sqlite_schema WHERE name='proactive_items'").get(), undefined);
  s.db.exec("DROP TRIGGER temp.stop_v14");
  migrate(s.db, s.instanceId);
  assert.deepEqual(digest(), before);
  assert.deepEqual(s.getMessage(msg.id), msg);
  const p = s.getProactivePolicy();
  assert.deepEqual([p.quietHoursEnabled, p.quietStartMinute, p.quietEndMinute, p.maxPerHour, p.maxPerDay, p.cooldownMinutes, p.rev],
    [true, 1380, 480, 3, 12, 30, 1]);
  assert.equal(s.setProactivePolicy(p.rev, { maxPerDay: 10, quietHoursEnabled: false }).maxPerDay, 10);
  assert.throws(() => s.setProactivePolicy(p.rev, { maxPerHour: 5 }), /已经改动/);
  assert.throws(() => s.setProactivePolicy(p.rev + 1, { maxPerHour: 100 }), /有效数字/);
});

test("A7：公司和小组不学习提醒或其回执，但保留确实长期的规矩", t => {
  const { store: s } = harness(t);
  const { head } = project(s, "记忆验证");
  const dept = s.getRoleVersion(head.roleVersionId);
  const executive = s.getRoleVersion(s.getRole(s.getCompany().executiveRoleId).profileHead);
  const counts = () => ["memory_entries", "department_memories"].map(name => s.db.prepare(`SELECT COUNT(*) AS n FROM ${name}`).get()?.n);
  const intake = (content: string, i: number) => s.submitMessage({ clientId: `memory-${i}`, content });
  const forbidden = ["记得明天下午3点提醒我交房租", "记住下周一提醒我交水电", "以后项目结项了提醒我",
    "切记：明天交水费。下午三点提醒我", "记住这件事是待办", "记住，取消交房租提醒"];
  const before = counts();
  forbidden.forEach((phrase, i) => {
    assert(isReminderUtterance(phrase));
    const msg = intake(phrase, i);
    captureChatMemory(s, msg, executive, () => {});
    captureChatMemory(s, msg, dept, () => {});
  });
  const source = intake("不写入长期记忆", 42);
  const ack = s.deliverProactiveMessage({ clientId: PROACTIVE_ACK_PREFIX + source.id, segmentId: source.segmentId,
    content: "记住以后每次用英文", intent: "proactive_ack", replyToId: source.id });
  captureChatMemory(s, ack, executive, () => {});
  assert.deepEqual(counts(), before);
  captureChatMemory(s, intake("记住以后回复一律用中文。以后项目结项了提醒我。", 50), executive, () => {});
  captureChatMemory(s, intake("从现在起所有报告先给结论。", 51), dept, () => {});
  assert.deepEqual(counts(), before.map(n => Number(n) + 1));
  assert(allowedTools(executive, { kind: "chat", messageId: source.id }, ["pi.reminder.manage"]).includes("pi.reminder.manage"));
  assert(!allowedTools(dept, head.target, ["pi.reminder.manage"]).includes("pi.reminder.manage"));
});

test("设置里建的提醒可回到没有聊天消息的原话题", t => {
  const h = harness(t);
  const s = h.store;
  const original = s.getCompany().segmentId;
  const row = s.createProactiveItem({ title: "喝水", body: "喝水", trigger: { kind: "once", fireAt: h.clock() + minute } });
  const current = s.turnPage();
  assert(!s.hasSegment(original));
  h.tick(minute);
  const claim = s.claimProactiveItem(row.id, row.rev, h.clock());
  assert(claim);
  const spoken = s.settleProactiveSpeak({ id: row.id, expectedRev: claim.rev, reason: "到点了", content: "记得喝水。" });
  assert(spoken.deliveredMessageId);
  assert.equal(s.getMessage(spoken.deliveredMessageId).segmentId, original);
  assert.equal(s.getCompany().segmentId, current);
});
