import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { CompanyError, type CompanyStore } from "@pios/company";
import type { MissionId, Run } from "@pios/contracts";
import { commandClient } from "@pios/platform";
import type { ToolDefinition } from "@pios/runtime";
import { brief as missionBrief, chat, file, first, formation, harness, instruction, profile, start } from "./company-support.ts";
import { api, chatReply, configure, environment, model, ok, selection, server } from "./runtime-support.ts";
import { fixture } from "./support.ts";
import { poll } from "./tools-support.ts";
import { branch } from "../apps/desktop/brief.ts";
import { ready } from "../apps/desktop/dispatch.ts";
import { startHost } from "../apps/desktop/host.ts";
import { createSupervisor, safeFailureReason } from "../apps/desktop/supervisor.ts";
import { assertFields } from "../apps/desktop/tool-definitions.ts";

for (const multi of [false, true]) {
  test(multi ? "多账号中转的上游故障冷却旧号并实际切到备用号" : "单账号中转 502 后可立刻切换健康模型并完成运行", async t => {
    const contacts: string[] = [];
    const relay = await server(t, (body, res, req) => {
      const account = req.headers.authorization === "Bearer local-a" ? "a" : "b";
      contacts.push(`${account}:${body.model}`);
      if (account === "a" && body.model === "broken") {
        res.writeHead(502, { "Content-Type": "application/json", "Retry-After": "1" });
        res.end(JSON.stringify({ error: { message: "upstream unavailable" } }));
      } else chatReply(res, "健康模型回答");
    });
    const host = await startHost(fixture(t));
    try {
      const call = commandClient(host.bootstrap);
      const broken = selection({ model: "broken" }), healthy = selection({ model: "healthy" });
      const allowedModels = [broken, healthy].map(({ provider, model }) => ({ provider, model }));
      ok(await call({ kind: "channel.put", expectedRevision: 0,
        channel: api(relay.url, "openai-compatible", [model("broken"), model("healthy")]) }));
      ok(await call({ kind: "account.put", expectedRevision: 1,
        account: { channel: "loop", id: "a", auth: "api_key", proxyId: null }, secret: "local-a" }));
      if (multi) {
        ok(await call({ kind: "account.put", expectedRevision: 2,
          account: { channel: "loop", id: "b", auth: "api_key", proxyId: null }, secret: "local-b" }));
        ok(await call({ kind: "channel.failover.set", expectedRevision: 3, channel: "loop", autoFailover: true,
          order: ["a", "b"] }));
      }
      ok(await call({ kind: "company.initialize", setup: { executive: profile("总经理", broken), allowedModels } }));
      async function ask(content: string) {
        const m = ok(await call({ kind: "message.submit", message: { clientId: randomUUID(), content } }));
        return poll(async () => {
          const result = ok(await call({ kind: "message.result", messageId: m.id }));
          return result.runs.some(run => run.state === "failed" || run.state === "succeeded") ? result : undefined;
        }, 8_000);
      }
      const initial = await ask("初次试用");
      assert.equal(ok(await call({ kind: "runtime.view" })).accounts.find(a => a.id === "a")?.cooldownReason,
        "upstream_unavailable");
      const attempted = Array.from({ length: 5 }, () => "a:broken");
      if (multi) {
        assert.equal(initial.runs[0]?.state, "succeeded");
        assert.equal(initial.outputs[0]?.receipt.route.accountId, "b");
        assert.deepEqual(initial.outputs[0]?.receipt.route.failoverFrom, ["a"]);
        assert.deepEqual(contacts, [...attempted, "b:broken"]);
      } else {
        assert.deepEqual(contacts, attempted);
        assert.equal(initial.runs[0]?.failureKey, "upstream_unavailable");
        assert.equal(ok(await call({ kind: "executive.configure", selection: healthy, expectedRev: 1 })).rev, 2);
        const next = await ask("换模型再问");
        assert.equal(next.runs[0]?.state, "succeeded");
        assert.equal(next.outputs[0]?.receipt.route.sent.model, "healthy");
        assert.equal(next.outputs[0]?.receipt.route.accountId, "a");
        assert.deepEqual(contacts, [...attempted, "a:healthy"]);
      }
    } finally { await host.close(); }
  });
}

test("冷却不隐藏建组选项，额度和限流仍拦截实际运行", async t => {
  const { runtime } = environment(t);
  const relay = await server(t, (_body, res) => { res.writeHead(500); res.end(); });
  await configure(runtime, api(relay.url, "openai-compatible", [
    model("broken"), model("healthy"), model("no-tools", { supportsTools: false }),
    model("no-abort", { supportsAbort: false }),
  ]));
  const account = runtime.view().accounts[0];
  assert(account);
  const models = ["broken", "healthy", "no-tools", "no-abort"].map(model => ({ provider: "loop", model }));
  for (const reason of ["upstream_unavailable", "rate_limited", "quota_exhausted"] as const) {
    runtime.markCooldown("loop", account.profileRef, reason);
    assert.deepEqual(runtime.staffingOptions(models).map(option => option.model), ["broken", "healthy"]);
    if (reason !== "upstream_unavailable") {
      assert.throws(() => runtime.capabilities(selection({ model: "healthy" })), { code: reason });
    }
  }
});

test("总经理部门分支包含专员子任务和最近复核事实", () => {
  const missionId = randomUUID() as MissionId;
  const parentId = randomUUID();
  const subtaskId = randomUUID();
  const artifactId = randomUUID();
  const parent = { id: parentId, parentTaskId: null, spec: { title: "部门交付", instructions: "", hardConstraints: [] },
    state: "review", rev: 1, criteriaIds: ["c1"], departmentId: "dept", effectiveOwnerRoleId: "head",
    resultArtifactId: artifactId };
  const subtask = { id: subtaskId, parentTaskId: parentId, spec: { title: "文案撰写", instructions: "", hardConstraints: [] },
    state: "passed", rev: 2, criteriaIds: ["c1"], departmentId: "dept", effectiveOwnerRoleId: "writer",
    resultArtifactId: artifactId };
  const store = {
    getMissionTree() { return { root: { id: missionId }, tasks: [parent, subtask], dependencies: [], reviews: [],
      artifacts: [{ id: artifactId, checks: [{ level: "peer_reviewed", note: "组长已核验中文成品", at: 10 }] }] }; },
    getRole(id: string) { return { id, rev: 1, profile: { title: id === "writer" ? "文案撰写专员" : "内容组长", modelRoute: {} } }; },
    exportArtifact() { return Buffer.from("已通过的成品"); },
  } as unknown as CompanyStore;
  const result = branch(store, missionId, null);
  assert.deepEqual(result.children[0]?.subtasks, [{ id: subtaskId, title: "文案撰写", state: "passed",
    ownerTitle: "文案撰写专员", resultArtifactId: artifactId }]);
  assert.deepEqual(result.children[0]?.peerReviews, [{ decision: "peer_reviewed", note: "组长已核验中文成品" }]);
});

test("工具字段错误只回显字段名，失败工单写入脱敏原因", () => {
  const tool: ToolDefinition = { name: "task.report", description: "", inputSchema: {
    type: "object", properties: { result: { type: "string" } }, required: ["result"], additionalProperties: false,
  } };
  assert.throws(() => assertFields(tool, { result: "成品", note: "secret-value" }), (error: unknown) =>
    error instanceof CompanyError && error.code === "bad_request" && error.message === "Unexpected fields: note" &&
    !error.message.includes("secret-value"));
  assert.throws(() => assertFields(tool, {}), (error: unknown) =>
    error instanceof CompanyError && error.code === "bad_request" && error.message === "Missing fields: result");

  const run = { id: "run", state: "running", missionId: "mission", missionEpoch: 1,
    target: { kind: "mission", missionId: "mission" } } as unknown as Run;
  let incident: unknown;
  const store = { getRun: () => run, failRun: (_id: string, _key: string, value: unknown) => { incident = value; } } as unknown as CompanyStore;
  const supervisor = createSupervisor(store, () => {}, () => {});
  const error = new CompanyError("bad_request", "Invalid /Users/dengdeng/private.txt token=super-secret-value");
  supervisor.fail(run, { error });
  const detail = (incident as { detail?: { reason?: string } }).detail?.reason ?? "";
  assert(detail.length > 0 && detail.length <= 180);
  assert(!detail.includes("/Users/dengdeng") && !detail.includes("super-secret-value"));
  assert.equal(safeFailureReason(error), detail);
});


test("部门漏分验收项可诊断；总经理重试后新修订只补唤醒一次", t => {
  const { store } = harness(t);
  const criteria = ["A1", "A2", "A3"];
  const title = "验收项补派";
  const root = store.openMission(chat(store, title).id, {
    ...missionBrief(title, [{ ...formation(), task: instruction("部门统筹", criteria) }]),
    acceptance: criteria.map(id => ({ id, requirement: id, check: "独立核对" })),
  });
  const parent = first(store.getMissionTree(root.id).tasks);
  const head = start(store, root, parent);
  const child = first(store.staffAndAssign(head.id, [{ hire: profile("文案专员"), task: instruction("撰写", ["A2", "A3"]) }]));
  const specialist = start(store, root, child);
  const result = store.submitArtifact(specialist.id, file("A2 和 A3 的成果"));
  store.verifyArtifact(result.id, { level: "checked" });
  store.finishRun(specialist.id, result.id);
  store.verifyArtifact(result.id, { level: "peer_reviewed", reviewerRunId: head.id, note: "已独立核对" });
  store.reviewTask(head.id, child.id, child.rev, "pass", "A2 和 A3 已通过");
  assert.equal(store.getTask(child.id).state, "passed");
  assert.deepEqual(branch(store, root.id, parent.id).unassignedCriteriaIds, ["A1"]);
  assert.throws(() => store.finishRun(head.id, result.id), (error: unknown) =>
    error instanceof CompanyError && error.code === "conflict" && error.message === "Child acceptance incomplete: missing A1");
  assert.equal(store.getRun(head.id).state, "running", "验收拒绝不得结束本次运行");

  store.failRun(head.id, "domain.conflict");
  const executive = start(store, root);
  store.retryTask(executive.id, parent.id, "补派 A1");
  const next = store.getTask(parent.id);
  const tree = store.getMissionTree(root.id);
  assert.equal(next.state, "queued");
  assert.equal(next.rev, parent.rev + 1);
  assert.deepEqual(ready(tree, new Set()), [{ kind: "task", taskId: parent.id, expectedEpoch: root.epoch, expectedRev: next.rev }]);

  const retried = start(store, root, next);
  // 即便部门仍在队列且没有占用槽，已有本修订的尝试也不应再次触发补唤醒。
  assert.deepEqual(ready({ ...tree, runs: [...tree.runs, { ...retried, state: "succeeded" }] }, new Set()), []);
});
