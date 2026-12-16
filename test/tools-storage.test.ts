import assert from "node:assert/strict";
import { omitFifth } from "./learning-support.ts";
import { test } from "node:test";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { migrate } from "../packages/company/src/migrations.ts";
import { binding, brief, deliver, file, first, harness, instruction, profile, project, rejects, worker } from "./company-support.ts";
import { lab } from "./tools-support.ts";

const prior = [
  "82a9b3e73843acd1afd0fb3dd5ef997388c9f02241ed71462be0ae2552ca1860",
  "77a93a0add78df17561dc60d2528c266ba58518573dd3264ed3568a28e091708",
  "61be947484ad47a6120cb83b885ff5c877af09f9d1994d67539138ffe5944b82",
];
const fourth = "443f99b3060b92f72094ffa72ed386b24668026b754805e66a2ebcf28b1a99f7";

test("存量 v3 原位升 v4：中断连同索引触发器全部回滚，重试幂等、原件与原校验和保持不变", t => {
  const h = harness(t), s = h.store, db = s.db;
  const p = project(s, "存量公司");
  const item = deliver(s, p, worker(s, p), "不能覆盖");
  const snapshot = s.getConsoleSnapshot();
  omitFifth(db);
  db.exec("DROP TABLE browser_sessions; DROP TABLE tool_audit_log; DROP TABLE tool_policies; " +
    "DELETE FROM schema_migrations WHERE version=4");
  const records = db.prepare("SELECT * FROM schema_migrations ORDER BY version").all();
  assert.deepEqual(records.map(r => r.checksum), prior);
  const objects = () => db.prepare("SELECT name,sql FROM sqlite_schema ORDER BY name").all();
  const before = objects();
  db.exec(`CREATE TEMP TRIGGER reject_four BEFORE INSERT ON main.schema_migrations WHEN NEW.version=4
    BEGIN SELECT RAISE(ABORT, 'interrupted-v4'); END`);
  assert.throws(() => migrate(db, s.instanceId), /interrupted-v4/);
  assert(!db.isTransaction);
  assert.deepEqual(objects(), before);
  assert.deepEqual(db.prepare("SELECT * FROM schema_migrations ORDER BY version").all(), records);
  const up = h.reopen();
  assert.deepEqual(up.getConsoleSnapshot(), snapshot);
  assert.equal(Buffer.from(up.exportArtifact(item.id)).toString(), "不能覆盖");
  const accepted = up.db.prepare("SELECT * FROM schema_migrations ORDER BY version").all();
  assert.deepEqual(accepted.slice(0, 3), records);
  assert.equal(accepted.length, 5);
  assert.deepEqual(accepted.slice(0, 4).map(r => r.checksum), [...prior, fourth]);
  for (const table of ["tool_audit_log", "tool_policies", "browser_sessions"]) {
    assert.equal(up.db.prepare("SELECT strict FROM pragma_table_list WHERE name=?").get(table)?.strict, 1);
  }
  assert.equal(up.db.prepare("PRAGMA foreign_key_check").get(), undefined);
  const policy = up.toolsPolicy();
  assert.deepEqual([policy.hostControl, policy.assistantDesktop, policy.builtinBrowser, policy.askBeforeEditFile,
    policy.askBeforeOutbound, policy.rev], [false, false, true, true, true, 1]);
  const next = up.setToolsPolicy(1, { builtinBrowser: false, hostControl: true }).policy;
  rejects("conflict", () => up.setToolsPolicy(1, { hostControl: false }));
  const second = h.reopen();
  assert.deepEqual(second.toolsPolicy(), next);
  assert.deepEqual(second.db.prepare("SELECT * FROM schema_migrations ORDER BY version").all(), accepted);
  second.db.exec("DROP TRIGGER tool_audit_immutable");
  assert.throws(() => migrate(second.db, second.instanceId), /drift/);
});

test("在领票事务中注入审计失败：撤销消费、取消未用授权、不启动执行、不留半笔变更", async t => {
  const h = await lab(t);
  const a = h.open("领票", ["workspace.write"]);
  const dest = join(a.ctx.workspaceRoot, "task.txt");
  h.db.exec(`CREATE TEMP TRIGGER invalid_start BEFORE INSERT ON main.tool_audit_log WHEN NEW.outcome='started'
    BEGIN SELECT RAISE(ABORT,'no-start'); END`);
  const write = a.call("workspace.write", { path: "task.txt", content: "禁止落盘" });
  const card = a.decide();
  await assert.rejects(write, /no-start/);
  assert(!existsSync(dest));
  const current = first(h.s.getMissionTree(a.root.id).approvals);
  assert.equal(current.id, card.id);
  assert.equal(current.consumedAt, null);
  assert.equal(current.state, "cancelled");
  assert.equal(a.active.pending.size, 0);
  assert.deepEqual(h.db.prepare("SELECT outcome FROM tool_audit_log ORDER BY seq").all().map(r => r.outcome),
    ["waiting", "denied"]);
  h.db.exec("DROP TRIGGER invalid_start");
  const retry = a.call("workspace.write", { path: "task.txt", content: "重新确认" });
  assert.notEqual(a.decide().id, card.id);
  assert.equal((await retry).backup, null);
  assert(existsSync(dest));
});

test("崩溃恢复：收回页面控制、已启动的写入记为不明、未领用的确认过期且永不重放", t => {
  const h = harness(t), s = h.store;
  const p = project(s, "中断");
  const caps = ["browser.open", "workspace.write"];
  const children = s.staffAndAssign(p.head.id, ["甲", "乙"].map(name => ({
    task: instruction(name), hire: { ...profile(name), toolCaps: caps },
  })));
  const [firstRun, secondRun] = children.map(child =>
    s.startRun({ kind: "task", taskId: child.id, expectedEpoch: 1, expectedRev: child.rev }));
  assert(firstRun && secondRun);
  const target = { runId: firstRun.id, missionId: p.root.id, expectedEpoch: p.root.epoch };
  const frame = { currentUrl: "", title: "", takeoverReason: null };
  s.recordBrowser(target, null, { ...frame, state: "idle" });
  assert.throws(() => s.recordBrowser(target, "idle", { ...frame, state: "human_control" }), /transition/);
  s.recordBrowser(target, "idle", { ...frame, state: "agent_active" });
  const view = { ...frame, takeoverReason: "captcha" as const };
  s.recordBrowser(target, "agent_active", { ...view, state: "takeover_requested" });
  s.recordBrowser(target, "takeover_requested", { ...view, state: "human_control" });
  assert.throws(() => s.recordBrowser(target, "human_control", { ...frame, state: "agent_active" }), /transition/);
  const detail = { kind: "tool" as const, action: { summary: "写入草稿", parameters: { operation: "workspace.write" } } };
  const approval = s.askTool(firstRun.id, "workspace.write", 1, detail);
  s.respondApproval({ ...binding(approval), decision: "approve" });
  s.beginTool(firstRun.id, "workspace.write", 1, { ...detail, id: approval.id });
  const other = s.askTool(secondRun.id, "workspace.write", 1, detail);
  assert.equal(s.scenes().scenes.length, 2);
  const next = h.reopen();
  assert.equal(next.scenes().scenes.length, 0);
  assert.equal(next.browserView(firstRun.id)?.state, "closed");
  assert.equal(next.getMission(p.root.id).controlState, "paused");
  const latest = next.db.prepare("SELECT outcome FROM tool_audit_log WHERE run_id=? ORDER BY seq DESC LIMIT 1");
  assert.equal(latest.get(firstRun.id)?.outcome, "unknown");
  assert.equal(latest.get(secondRun.id)?.outcome, "denied");
  assert(next.getRun(firstRun.id).pendingUnknownEffects.includes("workspace.write:" + approval.id));
  rejects("conflict", () => next.respondApproval({ ...binding(other), decision: "approve" }));
  rejects("conflict", () => next.resumeMission(p.root.id, 2));
  const cursor = next.scenes().cursor;
  assert.equal(h.reopen().scenes().cursor, cursor);
});

test("续改只接正式成品，独立收件与任务；不可退化为聊天、遗漏硬约束、携旧授权或损坏原件", t => {
  const h = harness(t), s = h.store;
  const p = project(s, "原项目"), w = worker(s, p);
  const draft = s.submitArtifact(w.employee.id, { ...file("草稿"), kind: "draft" });
  const intent = { id: draft.id, clientId: "rework", instruction: "核实原有数字" };
  rejects("conflict", () => s.requestRevision(intent));
  const source = deliver(s, p, w, "可交付材料");
  const request = { ...intent, id: source.id };
  const original = s.getMissionTree(p.root.id);
  const req = s.requestRevision(request);
  assert(req.queued);
  assert.equal(s.requestRevision(request).queued, null);
  rejects("conflict", () => s.requestRevision({ ...request, instruction: "不同任务" }));
  rejects("conflict", () => s.submitMessage({ content: request.instruction, clientId: request.clientId, attachments: [source.id] }));
  assert.equal(s.revisionSource(req.message.id)?.departmentId, p.parent.departmentId);
  const r = s.dispatchRun(req.queued.id);
  rejects("bad_request", () => s.openMission(r.id, brief("空单", [])));
  const newMission = s.openMission(r.id, { ...brief("续改"), hardConstraints: [] });
  assert.notEqual(newMission.id, p.root.id);
  assert.deepEqual(newMission.hardConstraints, p.root.hardConstraints);
  assert.deepEqual(s.getMissionTree(newMission.id).approvals, []);
  assert.equal(Buffer.from(s.exportArtifact(source.id)).toString(), "可交付材料");
  const cursor = s.getEventsAfter(original.cursor).watermark;
  assert(cursor > original.cursor);
  assert.deepEqual(s.getMissionTree(p.root.id), { ...original, cursor });
  const folder = join(h.f.root, "artifacts");
  for (const filename of readdirSync(folder)) writeFileSync(join(folder, filename), "损坏");
  const count = s.db.prepare("SELECT count(*) n FROM inbox_messages").get()?.n;
  rejects("integrity_error", () => s.requestRevision({ ...request, clientId: "reject-corrupt" }));
  assert.equal(s.db.prepare("SELECT count(*) n FROM inbox_messages").get()?.n, count);
});

test("已同意、尚未执行的间隙变更策略：旧票当场撤销且动作不落地；新偏好不能关闭强制确认", async t => {
  const h = await lab(t);
  const a = h.open("等待领票", ["workspace.write"]);
  const name = "draft.txt", path = join(a.ctx.workspaceRoot, name);
  const work = a.call("workspace.write", { path: name, content: "旧版本" });
  const granted = a.decide();
  assert.equal(granted.kind, "tool");
  const { invalidated } = h.s.setToolsPolicy(1, { askBeforeEditFile: false });
  assert.deepEqual(invalidated.map(c => c.id), [granted.id]);
  await assert.rejects(work, /policy changed/);
  const original = first(h.s.getMissionTree(a.root.id).approvals);
  assert.equal(original.state, "cancelled");
  assert.equal(original.consumedAt, null);
  assert(!existsSync(path));
  assert.equal(a.active.pending.size, 0);
  const fresh = a.call("workspace.write", { path: name, content: "旧版本" });
  const rejected = a.decide("reject");
  assert.notEqual(rejected.actionDigest, granted.actionDigest);
  assert.equal((await fresh).denied, true);
  assert(!existsSync(path));
});
