import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { ServerResponse } from "node:http";
import type { MissionId, ModelPick } from "@pios/contracts";
import { commandClient, type DesktopCli } from "@pios/platform";
import { RuntimeError } from "@pios/runtime";
import { startHost } from "../apps/desktop/host.ts";
import type { ActiveAttempt } from "../apps/desktop/gateway.ts";
import { createSupervisor, WATCHDOG } from "../apps/desktop/supervisor.ts";
import { createSpinGuard, isToolFailureResult } from "../packages/runtime/src/spin-guard.ts";
import { action, base, binding, engineer, harness, profile, project, rejects, start, worker } from "./company-support.ts";
import { api, array, callTool, chatReply, configure, environment, event, model, obj, ok, selection, server, turn } from "./runtime-support.ts";
import { currentProviderTurn, parseProviderPrompt } from "./scenario.ts";
import { fixture } from "./support.ts";
import { poll } from "./tools-support.ts";

const cleanProfile = (title: string, modelName: string, toolCaps?: readonly string[]) =>
  ({ ...profile(title, selection({ model: modelName })), skillRefs: [], ...(toolCaps ? { toolCaps } : {}) });

function quotaExhausted(res: ServerResponse) {
  res.writeHead(403, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ error: { code: "insufficient_quota", message: "quota exhausted" } }));
}

function batch(res: ServerResponse, calls: [string, Record<string, unknown>][]) {
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  event(res, {
    model: "echo",
    choices: [{
      delta: {
        tool_calls: calls.map(([name, values], index) => ({
          id: "c-" + index, index, function: { name: name.replaceAll(".", "__"), arguments: JSON.stringify(values) },
        })),
      },
      finish_reason: "tool_calls",
    }],
  });
  res.end("data: [DONE]\n\n");
}

function finishLeadReview(
  res: ServerResponse, children: Record<string, unknown>[], results: unknown[], nextId: (p: string) => string,
) {
  const ready = children.find(c => c.state === "review");
  if (!ready) return false;
  if (!results.length) {
    const info = obj(ready.result);
    batch(res, [
      ["artifact.review", { id: info.id, note: "核对通过" }],
      ["task.review", { taskId: ready.id, expectedRev: ready.rev, decision: "pass", note: "达标" }],
    ]);
    return true;
  }
  callTool(res, "task.report", { result: obj(ready.result).id }, nextId("report"));
  return true;
}

function finishExecReview(
  res: ServerResponse, children: Record<string, unknown>[], results: unknown[], nextId: (p: string) => string,
) {
  const headTask = children[0]!;
  if (headTask.state === "review" && !results.length) {
    return callTool(res, "task.review", {
      taskId: headTask.id, expectedRev: headTask.rev, decision: "pass", note: "验收通过",
    }, nextId("gmrev"));
  }
  return callTool(res, "mission.complete", { result: obj(headTask.result).id }, nextId("done"));
}

async function initApiHost(
  t: test.TestContext, url: string, models: readonly string[], allowed: readonly string[],
  execModel: string, extraFixture?: ReturnType<typeof fixture>, desktopCli?: DesktopCli,
) {
  const f = extraFixture ?? fixture(t);
  const host = await startHost(f, {}, undefined, undefined, undefined, undefined, desktopCli);
  const call = commandClient(host.bootstrap);
  ok(await call({ kind: "channel.put", expectedRevision: 0, channel: api(url, "openai-compatible", models.map(id => model(id))) }));
  ok(await call({ kind: "account.put", expectedRevision: 1, account: { channel: "loop", id: "a", auth: "api_key", proxyId: null }, secret: "local-a" }));
  ok(await call({ kind: "company.initialize", setup: { executive: cleanProfile("派司", execModel), allowedModels: allowed.map(m => ({ provider: "loop", model: m })) } }));
  return { f, host, call };
}

test("组长不能自主换模：目录不展示、实调被拒且不改岗位，老板签名换模重试可交付", async t => {
  const switchAttempt: { catalog?: ReadonlySet<unknown> } = {};
  let seq = 0;
  const nextId = (p: string) => `${p}-${++seq}`;
  const mock = await server(t, (body, res) => {
    const { text, toolMessages } = currentProviderTurn(body);
    const { payload: input } = parseProviderPrompt(text);
    const tools = new Set(array(body.tools ?? []).map(v => obj(obj(v).function).name));
    const results = toolMessages.map(r => JSON.parse(String(r.content)) as unknown);
    // Use a departmental blocker to wake the lead rather than a transient upstream error.
    if (body.model === "blocked") return callTool(res, "task.report_blocker", {
      blockerKind: "dependency", reason: "当前执行路线缺少所需能力，需人工调整",
    }, nextId("blocker"));
    if (input.request !== undefined) {
      return callTool(res, "mission.open", {
        mission: {
          title: "故障自愈测试", goal: String(input.request), hardConstraints: ["不外发"],
          acceptance: [{ id: "c1", requirement: "完成交付", check: "可读" }],
          assignments: [{
            department: { name: "研发组", kind: "standing", charter: "开发", head: cleanProfile("研发组长", "lead") },
            task: { title: "部门统筹", instructions: "安排专员执行", criteriaIds: ["c1"] },
          }],
        },
      }, nextId("open"));
    }
    if (body.model === "healthy") {
      return callTool(res, "artifact.submit", {
        artifact: { title: "健康成品", kind: "deliverable", mediaType: "text/plain", content: "切换健康模型后交付成功" },
      }, nextId("submit"));
    }
    const children = array(input.children).map(obj);
    if (body.model === "lead") {
      assert(!tools.has("task__switch_model"));
      assert(!tools.has("task__owner__retry"));
      if (!children.length) {
        return !results.length
          ? callTool(res, "staffing.assign", {
            assignments: [{ hire: cleanProfile("研发专员", "blocked", ["text.count"]), task: { title: "编写模块", instructions: "交付模块", criteriaIds: ["c1"] } }],
          }, nextId("staff"))
          : chatReply(res, "已派单");
      }
      const incidents = Array.isArray(input.activeIncidents) ? input.activeIncidents.map(obj) : [];
      const failed = children.find(c => c.state === "failed");
      if (failed && !switchAttempt.catalog && !results.length) {
        assert(incidents.some(i => i.taskId === failed.id), "故障工单应唤醒组长");
        switchAttempt.catalog = tools;
        return callTool(res, "task.switch_model", {
          taskId: failed.id, provider: "loop", model: "healthy", note: "当前执行路线阻塞，切换为 healthy",
        }, nextId("switch"));
      }
      if (failed && results.length) return chatReply(res, "换模调用已返回");
      if (finishLeadReview(res, children, results, nextId)) return;
      return chatReply(res, "等待执行");
    }
    if (!children.some(c => c.state === "review") && !results.length) {
      const i = (Array.isArray(input.activeIncidents) ? input.activeIncidents.map(obj) : [])[0];
      assert(i, "总经理缺少待处理的故障工单");
      return callTool(res, "incident.escalate", { incidentId: i.id, target: "owner", summary: "请老板处理故障" }, nextId("escalate"));
    }
    if (results.length && !children.some(c => c.state === "review")) return chatReply(res, "已升级给老板");
    return finishExecReview(res, children, results, nextId);
  });

  const models = ["chat", "lead", "blocked", "healthy"];
  const { host, call } = await initApiHost(t, mock.url, models, models, "chat");
  try {
    const msg = ok(await call({ kind: "message.submit", message: { clientId: randomUUID(), content: "做一次故障自愈演练" } }));
    const missionId = await poll(async () => ok(await call({ kind: "message.result", messageId: msg.id })).outputs[0]?.missionId ?? undefined, 8_000);
    const pausedTree = await poll(async () => {
      const tree = ok(await call({ kind: "mission.tree", missionId }));
      return tree.root.controlState === "paused" ? tree : undefined;
    }, 10_000).catch(async error => {
      const { root, tasks, runs, incidents } = ok(await call({ kind: "mission.tree", missionId }));
      throw new Error(JSON.stringify({ attemptedSwitch: switchAttempt.catalog !== undefined, catalog: [...(switchAttempt.catalog ?? [])], state: root.controlState,
        tasks: tasks.map(t => [t.depth, t.state]), runs: runs.map(r => [r.target.kind, r.state, r.failureKey]),
        incidents: incidents.map(i => [i.kind, i.state, i.failureKey, i.detail]) }), { cause: error });
    });
    const leadCatalog = switchAttempt.catalog;
    assert(leadCatalog, "应获取实际发给组长的模型工具目录");
    assert(leadCatalog.has("staffing__assign"));
    assert.equal(leadCatalog.has("task__switch_model"), false);
    assert.equal(leadCatalog.has("task__owner__retry"), false);
    const spec = ok(await call({ kind: "department.view" }))[0]!.specialists[0]!;
    const failed = pausedTree.tasks.find(task => task.depth === 2);
    assert(failed);
    assert.equal(failed.state, "failed");
    const leadTask = pausedTree.tasks.find(task => task.depth === 1);
    assert(leadTask);
    const deniedRun = pausedTree.runs.find(run => run.target.kind === "task" && run.target.taskId === leadTask.id && run.failureKey === "tool_denied");
    assert(deniedRun);
    assert.equal(deniedRun.state, "failed");
    const violation = pausedTree.incidents.find(i => i.runId === deniedRun.id && i.kind === "policy_violation");
    assert(violation);
    assert.equal(violation.severity, "critical");
    assert.equal(spec.profile.modelRoute.model, "blocked");
    assert.equal(spec.rev, 1);
    assert.equal(pausedTree.runs.filter(run => run.target.kind === "task" && run.target.taskId === failed.id).length, 1);
    assert.equal(pausedTree.artifacts.length, 0);

    const pick = selection({ model: "healthy" });
    const pausedRetry = await call({ kind: "task.owner.retry", taskId: failed.id, selection: pick });
    assert(!pausedRetry.ok);
    assert.equal(pausedRetry.code, "paused");
    ok(await call({ kind: "incident.owner.resolve", incidentId: violation.id, note: "已核实违规调用被阻止，岗位未变更" }));
    const resumed = ok(await call({ kind: "mission.resume", missionId, expectedEpoch: pausedTree.root.epoch }));
    // Let the executive finish routing the outstanding blocker before the owner retry closes it.
    await poll(async () => {
      const tree = ok(await call({ kind: "mission.tree", missionId }));
      const routed = tree.incidents.some(i => i.taskId === failed.id && i.failureKey === "blocker_dependency" && i.escalatedTo === "owner");
      return routed ? tree.runs.find(r => r.target.kind === "mission" && r.missionEpoch === resumed.epoch && r.state === "succeeded") : undefined;
    }, 10_000);
    const switched = ok(await call({ kind: "task.owner.retry", taskId: failed.id, selection: pick }));
    assert.equal(switched.task.state, "queued");
    assert.equal(switched.role?.profile.modelRoute.model, "healthy");
    assert.equal(switched.role?.rev, spec.rev + 1);
    await poll(async () => {
      const tree = ok(await call({ kind: "mission.tree", missionId }));
      return tree.tasks.find(task => task.id === failed.id && task.state === "review");
    }, 10_000);
    // The policy violation failed the lead's own attempt. Resume does not retry that task.
    ok(await call({ kind: "task.owner.retry", taskId: leadTask.id, note: "恢复组长复核，不改变组长模型" }));
    const doneTree = await poll(async () => {
      const tree = ok(await call({ kind: "mission.tree", missionId }));
      return tree.root.controlState === "completed" ? tree : undefined;
    }, 10_000).catch(async error => {
      const { root, tasks, runs, incidents } = ok(await call({ kind: "mission.tree", missionId }));
      throw new Error(JSON.stringify({ state: root.controlState, tasks: tasks.map(t => [t.depth, t.state, t.resultArtifactId]),
        runs: runs.map(r => [r.target.kind, r.state, r.failureKey]), incidents: incidents.map(i => [i.kind, i.state, i.failureKey, i.detail]) }), { cause: error });
    });
    const delivered = doneTree.tasks.find(task => task.id === failed.id);
    assert.equal(delivered?.state, "passed");
    assert(doneTree.artifacts.some(artifact => artifact.id === delivered?.resultArtifactId && artifact.title === "健康成品"));
    assert(doneTree.incidents.some(i => i.taskId === failed.id && i.kind === "conflict" && i.failureKey === "blocker_dependency" && i.state === "resolved"));
  } finally {
    await host.close();
  }

  // Ledger guard checks: disallowed model, unauthorized caller, pending unknown_effects
  const h = harness(t);
  const p = project(h.store, "守卫测试");
  const w = worker(h.store, p);
  h.store.failRun(w.employee.id, "upstream_unavailable");
  rejects("denied", () => h.store.switchRoleModelAndRetry(p.head.id, w.child.id, { provider: "mock-api", model: "not-in-pool", thinking: null, fast: false }));
  const other = project(h.store, "外部部门");
  rejects("denied", () => h.store.switchRoleModelAndRetry(other.head.id, w.child.id, base));
  const liveSpec = worker(h.store, p);
  rejects("denied", () => h.store.switchRoleModelAndRetry(liveSpec.employee.id, w.child.id, base));
  const execRun = start(h.store, p.root);
  rejects("denied", () => h.store.switchRoleModelAndRetry(execRun.id, w.child.id, base));
  const p2 = project(h.store, "副作用测试");
  const w2 = worker(h.store, p2);
  h.store.db.prepare("UPDATE runs SET pending_unknown_effects_json=? WHERE id=?").run('["outbound.mail"]', w2.employee.id);
  h.store.failRun(w2.employee.id, "upstream_unavailable");
  rejects("denied", () => h.store.switchRoleModelAndRetry(p2.head.id, w2.child.id, engineer));
  rejects("denied", () => h.store.ownerSwitchModelAndRetry(w2.child.id, engineer));
  const p3 = project(h.store, "暂停副作用测试");
  const w3 = worker(h.store, p3);
  h.store.pauseMission(p3.root.id, 1);
  h.store.markRunDrained(w3.employee.id, ["outbound.mail"]);
  rejects("denied", () => h.store.ownerSwitchModelAndRetry(w3.child.id, engineer));
});

test("task.owner.retry（含/不含切换模型）与 incident.owner.resolve 可完整解封老板升级工单", async t => {
  let flakyCalls = 0, seq = 0;
  const nextId = (p: string) => `${p}-${++seq}`;
  const mock = await server(t, (body, res) => {
    const { text, toolMessages } = currentProviderTurn(body);
    const { payload: input } = parseProviderPrompt(text);
    const results = toolMessages.map(r => JSON.parse(String(r.content)) as unknown);
    if (body.model === "broken") return quotaExhausted(res);
    if (body.model === "flaky") {
      if (++flakyCalls === 1) return quotaExhausted(res);
      return callTool(res, "artifact.submit", { artifact: { title: "重试后成品", kind: "deliverable", mediaType: "text/plain", content: "原模型重试成功" } }, nextId("flaky"));
    }
    if (input.request !== undefined) {
      const useFlaky = String(input.request).includes("原模型");
      return callTool(res, "mission.open", {
        mission: {
          title: useFlaky ? "原模型重试" : "切模型恢复", goal: String(input.request), hardConstraints: ["不外发"],
          acceptance: [{ id: "c1", requirement: "完成", check: "可读" }],
          assignments: [{
            department: { name: useFlaky ? "重试组" : "运营组", kind: "standing", charter: "运营", head: cleanProfile(useFlaky ? "重试组长" : "运营组长", "lead") },
            task: { title: useFlaky ? "flaky" : "broken", instructions: "派发专员", criteriaIds: ["c1"] },
          }],
        },
      }, nextId("open"));
    }
    if (body.model === "healthy") {
      return callTool(res, "artifact.submit", { artifact: { title: "恢复后成品", kind: "deliverable", mediaType: "text/plain", content: "老板切模型后成功" } }, nextId("healthy"));
    }
    const children = array(input.children).map(obj);
    if (body.model === "lead") {
      const workerModel = String(obj(input.assignment).title);
      if (!children.length) {
        return !results.length
          ? callTool(res, "staffing.assign", { assignments: [{ hire: cleanProfile("专员", workerModel, ["text.count"]), task: { title: "写简报", instructions: "提交简报", criteriaIds: ["c1"] } }] }, nextId("staff"))
          : chatReply(res, "已安排");
      }
      if (finishLeadReview(res, children, results, nextId)) return;
      return chatReply(res, "等待中");
    }
    return finishExecReview(res, children, results, nextId);
  });

  const allModels = ["chat", "lead", "broken", "flaky", "healthy"];
  const { host, call } = await initApiHost(t, mock.url, allModels, allModels, "chat");
  const waitOwnerEscalation = (missionId: MissionId) => poll(async () => {
    const tree = ok(await call({ kind: "mission.tree", missionId }));
    const ownerInc = tree.incidents.find(i => i.state !== "resolved" && i.escalatedTo === "owner");
    const specTask = tree.tasks.find(tk => tk.depth === 2 && tk.state === "failed");
    return ownerInc && specTask ? { ownerInc, specTask } : undefined;
  }, 10_000);
  const waitCompleted = (missionId: MissionId) => poll(async () => {
    const tree = ok(await call({ kind: "mission.tree", missionId }));
    return tree.root.controlState === "completed" ? tree : undefined;
  }, 10_000);
  const clearCooldown = async () => {
    const view = ok(await call({ kind: "account.cooldown.clear", channel: "loop", accountId: "a" }));
    assert.equal(view.accounts.find(a => a.channel === "loop" && a.id === "a")?.cooldownUntil, null);
  };
  try {
    const m1 = ok(await call({ kind: "message.submit", message: { clientId: randomUUID(), content: "触发老板切模型恢复" } }));
    const m1Id = await poll(async () => ok(await call({ kind: "message.result", messageId: m1.id })).outputs[0]?.missionId ?? undefined, 8_000);
    const esc1 = await waitOwnerEscalation(m1Id);
    assert.equal(esc1.ownerInc.failureKey, "quota_exhausted");
    assert.equal(esc1.ownerInc.detail.allAccountsExhausted, true);
    assert.equal(esc1.ownerInc.detail.retries, 0);
    assert.equal(esc1.ownerInc.detail.reason, "专员（loop/broken）：上游额度耗尽，本轮已重试 0 次。同渠道没有可用账号；未擅自更换模型，请检查账号或手动调整模型。");
    await clearCooldown();
    const healthyPick: ModelPick = selection({ model: "healthy" });
    const switched = ok(await call({ kind: "task.owner.retry", taskId: esc1.specTask.id, selection: healthyPick, note: "切换 healthy 并重试" }));
    assert.equal(switched.role?.profile.modelRoute.model, "healthy");
    assert.equal(switched.task.state, "queued");
    const tree1 = await waitCompleted(m1Id);
    assert.equal(tree1.incidents.find(i => i.id === esc1.ownerInc.id)?.state, "resolved");

    const m2 = ok(await call({ kind: "message.submit", message: { clientId: randomUUID(), content: "触发原模型重试恢复" } }));
    const m2Id = await poll(async () => ok(await call({ kind: "message.result", messageId: m2.id })).outputs[0]?.missionId ?? undefined, 8_000);
    const esc2 = await waitOwnerEscalation(m2Id);
    assert.equal(esc2.ownerInc.failureKey, "quota_exhausted");
    assert.equal(esc2.ownerInc.detail.allAccountsExhausted, true);
    assert.equal(flakyCalls, 1);
    await clearCooldown();
    const resolved = ok(await call({ kind: "incident.owner.resolve", incidentId: esc2.ownerInc.id, note: "老板已核查临时波动并关闭工单" }));
    assert.equal(resolved.state, "resolved");
    assert.equal(resolved.id, esc2.ownerInc.id);
    assert.equal(resolved.resolutionNote, "老板已核查临时波动并关闭工单");

    const plainRetry = ok(await call({ kind: "task.owner.retry", taskId: esc2.specTask.id, note: "原模型重试" }));
    assert.equal(plainRetry.role, null);
    assert.equal(plainRetry.task.state, "queued");
    const tree2 = await waitCompleted(m2Id);
    assert.equal(flakyCalls, 2);
    assert.equal(tree2.incidents.every(i => i.state === "resolved"), true);
  } finally {
    await host.close();
  }
});

test("department.workspace.* 绑定专属目录并在直聊中加载该目录 AGENTS.md 与 pi.ls/pi.read", async t => {
  let sawAgentsMarker = false, lsOutput = "", readOutput = "", seq = 0;
  const mock = await server(t, (body, res) => {
    const { messages, toolMessages } = currentProviderTurn(body);
    const system = String(messages[0]!.content);
    const results = toolMessages.map(r => JSON.parse(String(r.content)) as unknown);
    if (system.includes("DEPT_B_AGENT_MARKER")) sawAgentsMarker = true;
    if (!results.length) return callTool(res, "pi.ls", {}, `ls-${++seq}`);
    if (results.length === 1) {
      lsOutput = JSON.stringify(results[0]);
      return callTool(res, "pi.read", { path: "dept-secret.txt" }, `read-${++seq}`);
    }
    readOutput = JSON.stringify(results[1]);
    return chatReply(res, "已读取专属工作区文件");
  });

  const { f, host, call } = await initApiHost(t, mock.url, ["chat"], ["chat"], "chat");
  try {
    const deptA = ok(await call({ kind: "department.create", name: "项目甲组", charter: "负责项目甲", head: cleanProfile("甲组组长", "chat") }));
    const deptB = ok(await call({ kind: "department.create", name: "项目乙组", charter: "负责项目乙", head: cleanProfile("乙组组长", "chat") }));
    const specB = ok(await call({ kind: "role.hire", departmentId: deptB.id, expectedDepartmentRev: deptB.rev, profile: cleanProfile("乙组专员", "chat", ["pi.ls", "pi.read"]) }));
    assert.deepEqual(ok(await call({ kind: "department.workspace.list" })), {});

    const hub = ok(await call({ kind: "workspace.dir.get" })).path;
    const boundA = ok(await call({ kind: "department.workspace.set", departmentId: deptA.id, path: null }));
    assert.equal(boundA.autoCreated, true);
    assert(boundA.projectDir.startsWith(hub) && existsSync(boundA.projectDir));

    const extDir = join(f.testBase, "dept-b-workspace");
    mkdirSync(extDir, { recursive: true });
    writeFileSync(join(extDir, "AGENTS.md"), "# Dept B Rules\nDEPT_B_AGENT_MARKER\n");
    writeFileSync(join(extDir, "dept-secret.txt"), "HELLO_FROM_DEPT_B\n");
    const deniedExt = await call({ kind: "department.workspace.set", departmentId: deptB.id, path: extDir });
    assert.equal(deniedExt.ok, false);
    assert.equal(deniedExt.code, "denied");

    const fa = ok(await call({ kind: "permissions.full.get" }));
    ok(await call({ kind: "permissions.full.set", expectedRev: fa.rev, enabled: true }));
    const deniedSys = await call({ kind: "department.workspace.set", departmentId: deptB.id, path: "/etc" });
    assert.equal(deniedSys.ok, false);
    assert.equal(deniedSys.code, "denied");

    const boundB = ok(await call({ kind: "department.workspace.set", departmentId: deptB.id, path: extDir }));
    assert.equal(boundB.autoCreated, false);
    assert.equal(boundB.projectDir, realpathSync.native(extDir));

    const map = ok(await call({ kind: "department.workspace.list" }));
    assert.equal(map[deptA.id], boundA.projectDir);
    assert.equal(map[deptB.id], boundB.projectDir);

    const msg = ok(await call({ kind: "chat.send", target: { kind: "role", roleId: specB.id }, message: { clientId: randomUUID(), content: "列出目录并读取 dept-secret.txt" } }));
    const chatRes = await poll(async () => {
      const r = ok(await call({ kind: "message.result", messageId: msg.id }));
      return r.runs.some(run => run.state === "succeeded" || run.state === "failed") ? r : undefined;
    }, 8_000);
    assert.equal(chatRes.runs[0]?.state, "succeeded");
    assert.equal(sawAgentsMarker, true);
    assert(lsOutput.includes("dept-secret.txt"), lsOutput);
    assert(readOutput.includes("HELLO_FROM_DEPT_B"), readOutput);
  } finally {
    await host.close();
  }
});

test("desktop.autostart.get / set 默认关闭、跨重启持久化且在离线夹具中永不自动启动桌面", async t => {
  let cliCalls = 0;
  const trackingCli: DesktopCli = async () => { cliCalls += 1; return "unexpected-autostart"; };
  const mock = await server(t, (_body, res) => chatReply(res, "ok"));
  const f = fixture(t);

  const firstRun = await initApiHost(t, mock.url, ["chat"], ["chat"], "chat", f, trackingCli);
  try {
    assert.deepEqual(ok(await firstRun.call({ kind: "desktop.autostart.get" })), { enabled: false });
    assert.deepEqual(ok(await firstRun.call({ kind: "desktop.autostart.set", enabled: true })), { enabled: true });
    const policy = ok(await firstRun.call({ kind: "tools.policy.get" }));
    ok(await firstRun.call({ kind: "tools.policy.set", expectedRev: policy.rev, patch: { assistantDesktop: true } }));
  } finally {
    await firstRun.host.close();
  }

  const secondHost = await startHost(f, {}, undefined, undefined, undefined, undefined, trackingCli);
  try {
    const call2 = commandClient(secondHost.bootstrap);
    await delay(60);
    assert.equal(cliCalls, 0);
    assert.deepEqual(ok(await call2({ kind: "desktop.autostart.get" })), { enabled: true });
    assert.deepEqual(ok(await call2({ kind: "desktop.autostart.set", enabled: false })), { enabled: false });
  } finally {
    await secondHost.close();
  }

  const thirdHost = await startHost(f, {}, undefined, undefined, undefined, undefined, trackingCli);
  try {
    const call3 = commandClient(thirdHost.bootstrap);
    assert.deepEqual(ok(await call3({ kind: "desktop.autostart.get" })), { enabled: false });
    assert.equal(cliCalls, 0);
  } finally {
    await thirdHost.close();
  }
});

test("createSpinGuard 与 session.ts 拦截重复空转、连续失败循环，且成功调用正常清零", async t => {
  assert.equal(isToolFailureResult({ denied: true }), true);
  assert.equal(isToolFailureResult({ ok: false }), true);
  assert.equal(isToolFailureResult({ exitCode: 1 }), true);
  assert.equal(isToolFailureResult({ code: "E_BAD", error: "bad" }), true);
  assert.equal(isToolFailureResult({ error: "boom" }), true);
  assert.equal(isToolFailureResult({ ok: true }), false);
  assert.equal(isToolFailureResult({ exitCode: 0 }), false);
  assert.equal(isToolFailureResult({ error: "   " }), false);
  assert.equal(isToolFailureResult(null), false);
  assert.equal(isToolFailureResult("error"), false);

  // Rule A: 5 identical consecutive calls with identical results (canonical key order) -> tool_spin
  const repeat = createSpinGuard();
  for (let i = 0; i < 4; i++) {
    const sig = repeat.before("pi.read", i % 2 === 0 ? { path: "a.ts", limit: 20 } : { limit: 20, path: "a.ts" });
    repeat.after(sig, { value: { ok: true, content: "ok" } });
  }
  assert.throws(() => {
    const sig = repeat.before("pi.read", { path: "a.ts", limit: 20 });
    repeat.after(sig, { value: { content: "ok", ok: true } });
  }, (err: unknown) => err instanceof RuntimeError && err.reason === "tool_spin" && err.code === "conflict");

  // Polling with identical args but changing results does NOT falsely trip
  const polling = createSpinGuard();
  for (let step = 1; step <= 6; step++) {
    const sig = polling.before("browser.snapshot", {});
    polling.after(sig, { value: { step } });
  }

  // Rule B: 3 identical consecutive failing calls -> tool_spin
  const repeatFail = createSpinGuard();
  for (let i = 0; i < 2; i++) {
    const sig = repeatFail.before("pi.bash", { command: "npm test" });
    repeatFail.after(sig, { value: { exitCode: 1, stderr: "fail" } });
  }
  assert.throws(() => {
    const sig = repeatFail.before("pi.bash", { command: "npm test" });
    repeatFail.after(sig, { value: { exitCode: 1, stderr: "fail" } });
  }, (err: unknown) => err instanceof RuntimeError && err.reason === "tool_spin" && err.code === "conflict");

  // Rule C: 6 consecutive failing calls with different args -> tool_error_loop
  const errLoop = createSpinGuard();
  for (let i = 0; i < 5; i++) {
    const sig = errLoop.before("pi.edit", { path: `f${i}.ts` });
    errLoop.after(sig, { value: { ok: false, error: `miss-${i}` } });
  }
  assert.throws(() => {
    const sig = errLoop.before("pi.bash", { command: "check" });
    errLoop.after(sig, { value: { denied: true } });
  }, (err: unknown) => err instanceof RuntimeError && err.reason === "tool_error_loop" && err.code === "conflict");

  // Interleaved success resets failure streak & changing args resets identical streak
  const mixed = createSpinGuard();
  for (let i = 0; i < 5; i++) mixed.after(mixed.before("pi.edit", { step: i }), { value: { ok: false } });
  mixed.after(mixed.before("pi.read", { path: "ok.ts" }), { value: { ok: true } });
  for (let i = 0; i < 5; i++) mixed.after(mixed.before("pi.edit", { step: i + 10 }), { value: { error: "retry" } });
  mixed.after(mixed.before("artifact.submit", { id: "final" }), { terminal: true, value: { ok: false } });

  // End-to-end session.ts io.tool wiring: 5th identical unchanged call aborts with tool_spin
  let seq = 0, invoked = 0;
  const mock = await server(t, (_body, res) => callTool(res, "department.view", {}, `spin-${++seq}`));
  const env = environment(t);
  await configure(env.runtime, api(mock.url));
  const { session, input } = turn(env, selection(), ["department.view"]);
  await assert.rejects(
    session.execute({ ...input, async invoke() { invoked++; return { value: { ok: true } }; } }),
    (err: unknown) => err instanceof RuntimeError && err.reason === "tool_spin" && err.code === "conflict",
  );
  assert.equal(invoked, 5);
});

test("supervisor 看门狗处理 tool_spin / tool_error_loop 与 90 分钟项目活跃超时且排除审批等待时间", t => {
  const budgetMinutes = 90;
  assert.equal(WATCHDOG.taskMaxRunMs, budgetMinutes * 60_000);
  const h = harness(t);
  const p = project(h.store, "看门狗盲区测试");
  const scheduled: MissionId[] = [];
  const paused: MissionId[] = [];
  const sup = createSupervisor(h.store, id => { paused.push(id); }, id => { scheduled.push(id); });

  // 1) tool_spin opens stalled warning incident, records blocker diagnosis, and wakes supervisor
  const wSpin = worker(h.store, p);
  sup.fail(wSpin.employee, { error: new RuntimeError("tool_spin", "conflict") });
  assert.equal(h.store.getRun(wSpin.employee.id).state, "failed");
  assert.equal(h.store.getRun(wSpin.employee.id).failureKey, "tool_spin");
  const spinInc = h.store.listIncidents({ taskId: wSpin.child.id }).find(i => i.kind === "stalled");
  assert(spinInc && spinInc.severity === "warning" && spinInc.failureKey === "tool_spin");
  assert(typeof spinInc.detail.reason === "string" && spinInc.detail.reason.length > 0);
  assert.equal(h.store.listDiagnoses().find(d => d.runId === wSpin.employee.id)?.signal, "blocker");
  assert.equal(scheduled.at(-1), p.root.id);

  // 2) tool_error_loop opens stalled warning incident, records blocker diagnosis, and wakes supervisor
  const wLoop = worker(h.store, p);
  sup.fail(wLoop.employee, { error: new RuntimeError("tool_error_loop", "conflict") });
  assert.equal(h.store.getRun(wLoop.employee.id).state, "failed");
  assert.equal(h.store.getRun(wLoop.employee.id).failureKey, "tool_error_loop");
  const loopInc = h.store.listIncidents({ taskId: wLoop.child.id }).find(i => i.kind === "stalled");
  assert(loopInc && loopInc.severity === "warning" && loopInc.failureKey === "tool_error_loop");
  assert(typeof loopInc.detail.reason === "string" && loopInc.detail.reason.length > 0);
  assert.equal(h.store.listDiagnoses().find(d => d.runId === wLoop.employee.id)?.signal, "blocker");
  assert.equal(scheduled.at(-1), p.root.id);

  // 3) The project budget excludes approval waits and trips exactly at the 90th active minute.
  const wLong = worker(h.store, p);
  const live: ActiveAttempt = { run: wLong.employee, controller: new AbortController(), pending: new Set(), ended: Promise.resolve() };
  const active = new Map<string, ActiveAttempt>([[wLong.employee.execSessionId, live]]);
  const enqueue = () => {};
  sup.heartbeat(wLong.employee, "thinking");
  for (let min = 1; min <= 10; min++) {
    h.tick(60_000);
    sup.heartbeat(wLong.employee, min % 2 === 0 ? "thinking" : "tool");
    sup.sweep(h.clock(), active, enqueue);
  }
  assert.equal(h.store.getRun(wLong.employee.id).state, "running");
  assert.equal(live.controller.signal.aborted, false);

  // Wait longer than the entire active budget without spending any of it.
  const approvalMinutes = budgetMinutes + 5;
  const card = h.store.createApproval({ runId: wLong.employee.id, action, kind: "tool", expiresAt: h.clock() + (approvalMinutes + 5) * 60_000 });
  sup.heartbeat(wLong.employee, "waiting_approval");
  for (let min = 0; min < approvalMinutes; min += 5) {
    h.tick(5 * 60_000);
    sup.sweep(h.clock(), active, enqueue);
  }
  assert.equal(h.store.getRun(wLong.employee.id).state, "waiting_approval");
  assert.equal(live.controller.signal.aborted, false);

  // Resume and confirm the watchdog still permits the 89th active minute.
  h.store.respondApproval({ ...binding(card), decision: "approve" });
  sup.heartbeat(wLong.employee, "thinking");
  for (let min = 11; min < budgetMinutes; min++) {
    h.tick(60_000);
    sup.heartbeat(wLong.employee, min % 2 === 0 ? "thinking" : "tool");
    sup.sweep(h.clock(), active, enqueue);
  }
  assert.equal(h.store.getRun(wLong.employee.id).state, "running");
  assert.equal(live.controller.signal.aborted, false);

  const beforeSchedules = scheduled.length;
  h.tick(60_000);
  sup.heartbeat(wLong.employee, "thinking");
  sup.sweep(h.clock(), active, enqueue);
  assert.equal(live.controller.signal.aborted, true);
  assert.equal(h.store.getRun(wLong.employee.id).state, "failed");
  assert.equal(h.store.getRun(wLong.employee.id).failureKey, "run_budget_exceeded");
  const budgetInc = h.store.listIncidents({ taskId: wLong.child.id }).find(i => i.kind === "stalled");
  assert(budgetInc && budgetInc.severity === "warning" && budgetInc.failureKey === "run_budget_exceeded");
  assert(String(budgetInc.detail.reason).includes("90 分钟"));
  assert.equal(h.store.listDiagnoses().find(d => d.runId === wLong.employee.id)?.signal, "blocker");
  assert(scheduled.length > beforeSchedules && scheduled.at(-1) === p.root.id);
  assert.deepEqual(paused, []);
});
