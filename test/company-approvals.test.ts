import assert from "node:assert/strict";
import { test } from "node:test";
import {
  action, base, binding, brief, chat, designer, engineer, first, harness, profile, project, rejects, start, worker,
} from "./company-support.ts";

test("可信穿透路径锁定派单主管与执行员工的当时版本，不随岗位改名换模漂移；伪造路径不可入账", t => {
  const h = harness(t);
  const s = h.store;
  const p = project(s, "验收项目");
  const w = worker(s, p);
  const gm = start(s, p.root);
  s.publishRoleVersion(gm.id, p.head.roleId, 1, profile("新主管", base));
  s.publishRoleVersion(p.head.id, w.employee.roleId, 1, profile("新编辑", engineer));
  const request = { kind: "computer", runId: w.employee.id, action, expiresAt: h.clock() + 500 } as const;
  const fake = { ...request, originPath: ["总经理", "直接通过"] };
  rejects("bad_request", () => s.createApproval(fake));
  const card = s.createApproval(request);
  assert.equal(card.departmentId, p.parent.departmentId);
  assert.equal(card.requester, w.employee.roleId);
  assert.equal(card.missionId, p.root.id);
  assert.equal(card.taskId, w.child.id);
  assert.deepEqual(card.model, designer);
  assert.equal(card.state, "pending");
  assert.deepEqual(card.originPath, ["验收项目", "材料部", "材料主管", "编辑", "mock-team / image", action.summary]);
  assert.deepEqual(s.getConsoleSnapshot().waiting, [card]);
  assert.equal(first(s.getDepartmentViews()).waiting, 1);
  assert.equal(s.getRun(w.employee.id).state, "waiting_approval");
  rejects("conflict", () => s.finishRun(w.employee.id));
  const head = s.createApproval({ ...request, runId: p.head.id, kind: "question" });
  assert.deepEqual(head.originPath, ["验收项目", "材料部", "材料主管", "mock-cli / code", action.summary]);
  const company = s.createApproval({ ...request, runId: gm.id, kind: "org" });
  assert.deepEqual(company.originPath, ["验收项目", "总经理", "mock-api / plain", action.summary]);
  const receipt = s.submitMessage({ clientId: "yes", content: "可以" });
  assert.equal(receipt.targetMissionId, null);
  assert.deepEqual(s.getConsoleSnapshot().waiting, [card, head, company]);
  rejects("denied", () => s.createApproval({ ...request, runId: chat(s, "not-a-project").id }));
});

test("只答不批：提问答复不产生工具权限，拒绝不授予，错误答复形态不会消耗卡片", t => {
  const h = harness(t);
  const s = h.store;
  const { head } = project(s, "Q");
  const request = { runId: head.id, action, expiresAt: h.clock() + 200 };
  const q = s.createApproval({ ...request, kind: "question" });
  rejects("denied", () => s.respondApproval({ ...binding(q), decision: "approve" }));
  const answered = s.respondApproval({ ...binding(q), decision: "answer", answer: "同意" });
  assert.equal(answered.decisionNote, "同意");
  assert.equal(s.getRun(head.id).state, "running");
  for (const k of ["question", "tool", "outbound", "org"] as const)
    rejects("conflict", () => s.consumeApproval(q.id, head.id, k, action));
  rejects("conflict", () => s.respondApproval({ ...binding(q), decision: "answer", answer: "再答" }));
  const pending = s.createApproval({ ...request, kind: "tool" });
  rejects("denied", () => s.respondApproval({ ...binding(pending), decision: "answer", answer: "批准" }));
  const refusal = s.respondApproval({ ...binding(pending), decision: "reject", note: "暂不允许" });
  assert.equal(refusal.state, "rejected");
  rejects("conflict", () => s.consumeApproval(pending.id, head.id, pending.kind, action));
  assert.deepEqual(s.getConsoleSnapshot().waiting, []);
});

test("单事、单版、单次：审批和实际消费双重绑定动作摘要，不接受别的项目、运行、版本、代次或参数", t => {
  const h = harness(t);
  const s = h.store;
  const a = project(s, "a");
  const b = project(s, "b", a.parent.departmentId);
  const request = { runId: a.head.id, action, kind: "computer", expiresAt: h.clock() + 100 } as const;
  const card = s.createApproval(request);
  assert.match(card.actionDigest, /^[0-9a-f]{64}$/);
  const yes = { ...binding(card), decision: "approve" } as const;
  for (const bad of [{ expectedEpoch: 0 }, { targetRev: card.targetRev + 1 }, { actionDigest: "f".repeat(64) }])
    rejects("conflict", () => s.respondApproval({ ...yes, ...bad }));
  rejects("conflict", () => s.createApproval(request));
  assert.equal(s.respondApproval(yes).state, "approved");
  rejects("conflict", () => s.respondApproval(yes));
  rejects("conflict", () => s.createApproval(request));
  rejects("conflict", () => s.consumeApproval(card.id, b.head.id, card.kind, action));
  rejects("conflict", () => s.consumeApproval(card.id, a.head.id, "tool", action));
  rejects("conflict", () => s.consumeApproval(card.id, a.head.id, card.kind, { ...action, parameters: { device: "other" } }));
  rejects("conflict", () => s.consumeApproval(card.id, a.head.id, card.kind, { ...action, summary: "另一动作" }));
  const authorized = s.consumeApproval(card.id, a.head.id, card.kind,
    { summary: action.summary, parameters: { scope: "this-window", device: "isolated" } });
  assert.equal(authorized.consumedAt, h.clock());
  assert.throws(() => s.db.prepare("UPDATE approvals SET consumed_at=NULL WHERE id=?").run(card.id), /sealed decision/);
  rejects("conflict", () => s.consumeApproval(card.id, a.head.id, card.kind, action));
  const another = s.createApproval({ ...request, runId: b.head.id });
  assert.notEqual(another.actionDigest, card.actionDigest);
  s.pauseMission(a.root.id, a.root.epoch);
  assert.equal(first(s.getMissionTree(a.root.id).approvals).consumedAt, authorized.consumedAt);
  assert.deepEqual(s.getConsoleSnapshot().waiting, [another]);
});

test("到期瞬间即失效：拒绝迟到的点答和过期未用授权，过期事件只记一次", t => {
  const h = harness(t);
  const s = h.store;
  const p = project(s, "时限");
  const request = { runId: p.head.id, action, kind: "tool" } as const;
  rejects("bad_request", () => s.createApproval({ ...request, expiresAt: h.clock() }));
  const card = s.createApproval({ ...request, expiresAt: h.clock() + 100 });
  const cursor = s.getConsoleSnapshot().cursor;
  h.tick(100);
  for (let i = 0; i < 2; i++)
    rejects("conflict", () => s.respondApproval({ ...binding(card), decision: "approve" }));
  assert.equal(first(s.getMissionTree(p.root.id).approvals).state, "expired");
  assert.equal(s.getRun(p.head.id).state, "running");
  assert.deepEqual(s.getEventsAfter(cursor).events.map(e => e.kind), ["approval.expired"]);
  const next = s.createApproval({ ...request, expiresAt: h.clock() + 100 });
  s.respondApproval({ ...binding(next), decision: "approve" });
  h.tick(101);
  rejects("conflict", () => s.consumeApproval(next.id, next.runId, next.kind, action));
  assert.deepEqual(s.getMissionTree(p.root.id).approvals.map(a => a.state), ["expired", "expired"]);
  const third = s.createApproval({ ...request, expiresAt: h.clock() + 500 });
  s.respondApproval({ ...binding(third), decision: "approve" });
  s.failRun(p.head.id, "aborted");
  assert.equal(s.getMissionTree(p.root.id).approvals.at(-1)?.state, "cancelled");
  rejects("conflict", () => s.consumeApproval(third.id, third.runId, third.kind, action));
});

test("明确禁止外发的项目不生成外发授权；未禁止的项目也只能用一次，不能靠普通回答或换参数放行", t => {
  const h = harness(t);
  const s = h.store;
  const a = project(s, "禁止外发");
  const request = { kind: "outbound", action: { summary: "发送确认函", parameters: { recipient: "示例收件人", file: "doc" } },
    expiresAt: h.clock() + 200 } as const;
  rejects("denied", () => s.createApproval({ ...request, runId: a.head.id }));
  assert.deepEqual(s.getMissionTree(a.root.id).approvals, []);
  const b = s.openMission(chat(s, "可确认").id, { ...brief("核对后发送", []), hardConstraints: [] });
  const gm = start(s, b);
  const card = s.createApproval({ ...request, runId: gm.id });
  s.respondApproval({ ...binding(card), decision: "approve" });
  rejects("conflict", () => s.consumeApproval(card.id, gm.id, card.kind, { ...request.action,
    parameters: { ...request.action.parameters, recipient: "其他收件人" } }));
  s.consumeApproval(card.id, gm.id, card.kind, request.action);
  rejects("conflict", () => s.consumeApproval(card.id, gm.id, card.kind, request.action));
});
