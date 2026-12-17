import assert from "node:assert/strict";
import { test } from "node:test";
import { isToolsAdminCommandName } from "@pios/contracts";
import { allowedTools } from "@pios/runtime";
import { installedTools } from "../apps/desktop/tool-definitions.ts";
import { action, base, binding, chat, deliver, designer, engineer, first, harness, instruction,
  profile, project, rejects, start, worker } from "./company-support.ts";
import { ok, selection } from "./runtime-support.ts";
import { connected, lab } from "./tools-support.ts";

test("老板常设部门与岗位：真实作者、过期版本、历史冻结、归档与事件；注入提交失败回滚", t => {
  const h = harness(t), s = h.store, original = s.getCompany();
  const bad = profile("越池", { ...base, model: "other" });
  rejects("denied", () => s.ownerCreateDepartment("非法", "无效", bad));
  assert.deepEqual(s.getDepartmentViews(), []);
  s.db.exec("CREATE TEMP TRIGGER fail_role BEFORE INSERT ON events WHEN new.kind='role.appointed' " +
    "BEGIN SELECT RAISE(ABORT,'fail-role'); END");
  assert.throws(() => s.ownerCreateDepartment("失败", "无效", profile("负责人")), /fail-role/);
  assert.deepEqual(s.getDepartmentViews(), []);
  assert.deepEqual(s.getCompany(), original);
  s.db.exec("DROP TRIGGER temp.fail_role");
  const d = s.ownerCreateDepartment("产品", "负责设计", profile("负责人", engineer));
  assert.equal(d.kind, "standing");
  assert.equal(d.missionId, null);
  assert.equal(d.head.profile.authoredBy, original.ownerPrincipal);
  assert.equal(d.rev, 1);
  rejects("denied", () => s.ownerHireRole(d.id, 1, bad));
  const firstRole = s.ownerHireRole(d.id, 1, profile("员工"));
  assert.equal(firstRole.profile.authoredBy, original.ownerPrincipal);
  rejects("conflict", () => s.ownerHireRole(d.id, 1, profile("冲突")));
  rejects("denied", () => s.ownerUpdateRole(firstRole.id, 1, bad));
  rejects("denied", () => s.ownerUpdateRole(original.executiveRoleId, 1, profile("越级")));
  rejects("denied", () => s.ownerRetireRole(original.executiveRoleId, 1));
  rejects("denied", () => s.ownerRetireRole(d.head.id, 1));
  const lead = s.ownerUpdateRole(d.head.id, 1, profile("新负责人", designer));
  assert.equal(lead.profile.parentId, d.head.profile.id);
  assert.equal(lead.profile.authoredBy, original.ownerPrincipal);
  const changed = s.ownerUpdateRole(firstRole.id, 1, profile("新岗位", engineer));
  assert.equal(changed.profile.parentId, firstRole.profile.id);
  assert.deepEqual(s.getRoleVersion(firstRole.profile.id), firstRole.profile);
  assert.deepEqual(changed.profile.modelRoute, engineer);
  rejects("conflict", () => s.ownerUpdateRole(changed.id, 1, profile("并发")));
  rejects("conflict", () => s.ownerRetireRole(changed.id, 1));
  const ended = s.ownerRetireRole(changed.id, 2);
  assert.equal(ended.status, "retired");
  rejects("conflict", () => s.ownerRetireRole(ended.id, 3));
  rejects("conflict", () => s.ownerUpdateRole(ended.id, 3, profile("复活")));
  rejects("conflict", () => s.ownerArchiveDepartment(d.id, 1));
  const current = first(s.getDepartmentViews());
  assert.equal(current.rev, 5);
  const archived = s.ownerArchiveDepartment(d.id, current.rev);
  assert.equal(archived.lifecycle, "archived");
  assert.equal(archived.head.status, "retired");
  assert.deepEqual(archived.specialists, [ended]);
  assert.equal(s.getCompany().orgRev, original.orgRev + 6);
  rejects("conflict", () => s.ownerHireRole(d.id, archived.rev, profile("不可用")));
  rejects("conflict", () => s.ownerUpdateRole(lead.id, archived.head.rev, profile("不可用")));
  assert.equal(s.getEventsAfter(0).events.at(-1)?.payload.author, original.ownerPrincipal);
  assert.deepEqual(h.reopen().getDepartmentViews(), [archived]);
});

test("占用的员工与部门：活跃任务、未领票、排空及待核实均不可撤；归档不抹掉历史", t => {
  const s = harness(t).store;
  const d = s.ownerCreateDepartment("审核", "资料", profile("主管", engineer));
  const w = s.ownerHireRole(d.id, d.rev, profile("员工", designer));
  const p = project(s, "并行", d.id), { child, employee } = worker(s, p, w.id);
  const next = s.ownerUpdateRole(w.id, 1, profile("换模", engineer));
  assert.equal(employee.roleVersionId, w.profileHead);
  assert.notEqual(next.profileHead, employee.roleVersionId);
  const blocked = () => {
    rejects("conflict", () => s.ownerRetireRole(w.id, next.rev));
    rejects("conflict", () => s.ownerArchiveDepartment(d.id, first(s.getDepartmentViews()).rev));
  };
  blocked();
  const pending = s.createApproval({ runId: employee.id, kind: "tool", action, expiresAt: 1_800_000_001_000 });
  blocked();
  s.respondApproval({ ...binding(pending), decision: "approve" });
  blocked();
  const stopped = s.pauseMission(p.root.id, p.root.epoch);
  blocked();
  for (const item of stopped.draining)
    s.markRunDrained(item.id, item.id === employee.id ? ["外部动作未确定"] : []);
  blocked();
  const paused = s.getMission(p.root.id);
  s.confirmEffects(paused.id, paused.epoch, employee.id, "核实未写入");
  s.cancelMission(paused.id, paused.epoch);
  assert.equal(s.getTask(child.id).state, "cancelled");
  const another = project(s, "实际任务", d.id), workerRun = worker(s, another, w.id);
  assert.equal(workerRun.employee.roleVersionId, next.profileHead);
  const file = deliver(s, another, workerRun, "历史原件");
  const archived = s.ownerArchiveDepartment(d.id, first(s.getDepartmentViews()).rev);
  assert(archived.specialists.every(person => person.status === "retired"));
  assert.equal(Buffer.from(s.exportArtifact(file.id)).toString(), "历史原件");
});

test("已派但未启动的岗位也不能停用，暂停不等于取消", t => {
  const s = harness(t).store;
  const p = project(s, "只派不启");
  const child = first(s.staffAndAssign(p.head.id, [{ hire: profile("执行"), task: instruction("先查证") }]));
  rejects("conflict", () => s.ownerRetireRole(child.ownerRoleId, 1));
  const handles = s.pauseMission(p.root.id, 1).draining;
  for (const item of handles) s.markRunDrained(item.id, []);
  rejects("conflict", () => s.ownerRetireRole(child.ownerRoleId, 1));
  const back = s.resumeMission(p.root.id, s.getMission(p.root.id).epoch);
  const attempt = start(s, back, s.getTask(child.id));
  assert.equal(attempt.roleId, child.ownerRoleId);
  assert.throws(() => s.archiveDepartment(chat(s, "不能代行").id, child.departmentId, 1));
});

test("双向签名老板管理五条命令：无任务建部、技能锁版、并发招聘仅一笔、越权拒绝", async t => {
  const { call, view, provider } = await connected(t, {});
  const head = profile("主管", selection({ model: "lead" }));
  const team = ok(await call({ kind: "department.create", name: "资料", charter: "整理核对", head }));
  const saved = ok(await call({ kind: "skills.publish", id: "fact", expectedVersion: 0, body: "逐项比对" }));
  const worker = { ...profile("员工", selection({ model: "write" })), skillRefs: [saved.ref] };
  const hire = { kind: "role.hire", departmentId: team.id, expectedDepartmentRev: team.rev, profile: worker } as const;
  assert.equal((await call({ ...hire, profile: { ...worker, skillRefs: ["fact@1:" + "0".repeat(64)] } })).ok, false);
  assert.equal((await call({ ...hire, profile: { ...worker, modelRoute: selection({ thinking: "unsupported" }) } })).ok, false);
  assert.deepEqual(await call({ ...hire, profile: { ...worker, modelRoute: selection({ model: "absent" }) } }),
    { ok: false, code: "denied" });
  assert.deepEqual(await call({ ...hire, profile: { ...worker, toolCaps: ["skills.publish"] } }), { ok: false, code: "denied" });
  const results = await Promise.all([call(hire), call(hire)]);
  assert.equal(results.filter(r => r.ok).length, 1);
  assert.deepEqual(results.find(r => !r.ok), { ok: false, code: "conflict" });
  const hired = ok(results.find(r => r.ok)!);
  assert.deepEqual(hired.profile.skillRefs, [saved.ref]);
  const update = { kind: "role.update", roleId: hired.id, expectedRev: 1,
    profile: { ...worker, modelRoute: selection({ model: "design" }), persona: "新岗位职责" } } as const;
  assert.equal((await call({ ...update, profile: { ...worker, skillRefs: ["fact@2"] } })).ok, false);
  const next = ok(await call(update));
  assert.equal(next.profile.modelRoute.model, "design");
  assert.deepEqual(await call(update), { ok: false, code: "conflict" });
  assert.equal(ok(await call({ kind: "role.retire", roleId: hired.id, expectedRev: next.rev })).status, "retired");
  const current = first(ok(await call({ kind: "department.view" })));
  const last = ok(await call({ kind: "department.archive", departmentId: team.id, expectedRev: current.rev }));
  assert.equal(last.head.status, "retired");
  assert.deepEqual(first((await view()).departments), last);
  assert.equal(provider.received.length, 0);
});

test("员工注册、岗位投影与执行网关三道封口；伪造的扩展调用也不能注册", async t => {
  const forbidden = ["import.put", "import.list", "import.read", "import.remove", "skills.get", "skills.list",
    "host.driver.status", "host.driver.install", "host.driver.cancel", "host.driver.uninstall",
    "ＨＯＳＴ__driver__install", "host.driver.future", "host__driver.status",
    "skills.publish", "mcp.test", "mcp.remove", "mcp.put", "mcp.list", "tools.capabilities", "department.create",
    "department.archive", "role.hire", "role.update", "role.retire", "artifact.read", "ＭＣＰ__put", "IMPORT.read"];
  const h = await lab(t);
  const a = h.open("不能伪造", forbidden.filter(n => !n.includes("__")));
  const names = allowedTools({ ...a.role, toolCaps: forbidden }, a.run.target, forbidden);
  for (const name of [...forbidden, "mcp.test.fake"]) {
    assert(isToolsAdminCommandName(name));
    assert.throws(() => installedTools([{ name, description: "", inputSchema: {}, authorization: "read", async execute() {} }]));
    assert(!names.includes(name) && !a.names.includes(name));
    await assert.rejects(a.call(name), /tool_denied/);
  }
});
