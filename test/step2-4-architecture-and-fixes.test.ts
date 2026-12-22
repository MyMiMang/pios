import assert from "node:assert/strict";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { openCompany, openCompanyWithWriter } from "@pios/company";
import type { SegmentId } from "@pios/contracts";
import { createPiWorkspaceConfig } from "../packages/pi-adapter/src/workspace-config.ts";
import { allowedTools, createRuntime, validateArguments } from "@pios/runtime";
import { acquireWriter, runtimeFiles } from "@pios/platform";
import { createAsyncWork } from "../apps/desktop/async-work.ts";
import { briefing } from "../apps/desktop/brief.ts";
import { createChatApprovals } from "../apps/desktop/chat-approvals.ts";
import { createChatTools } from "../apps/desktop/chat-tools.ts";
import { EXECUTIVE_TOOL_DEFINITIONS, invokeExecutiveTool } from "../apps/desktop/executive-tools.ts";
import { buildDepartmentProgress } from "../apps/desktop/coordination-commands.ts";
import { createLearning } from "../apps/desktop/learning.ts";
import { createStream } from "../apps/desktop/stream.ts";
import { traceToolInvoke } from "../apps/desktop/tool-trace.ts";
import { formatRunFailureText } from "../apps/console/src/api/chat-format.ts";
import { isImeEvent } from "../apps/console/src/utils/ime.ts";
import { fixture } from "./support.ts";
import { harness, pool, profile, project, worker } from "./company-support.ts";

test("新架构 v9：前台与大脑路由、全层级直聊目录、熟活直通与三类自我诊断审阅", t => {
  const f = fixture(t);
  const store = openCompany(f);
  try {
    store.initializeCompany({ executive: profile("派司"), allowedModels: pool });
    const initialRoutes = store.chatRoutes();
    assert.equal(initialRoutes.rev, 1);
    assert.equal(initialRoutes.front, null);
    assert.equal(initialRoutes.brain, null);

    const updated = store.setChatRoutes(initialRoutes.rev, {
      front: { provider: pool[0]!.provider, model: pool[0]!.model, thinking: null, fast: true },
      brain: { provider: pool[0]!.provider, model: pool[0]!.model, thinking: null, fast: false },
    });
    assert.equal(updated.rev, 2);
    assert.equal(updated.effective.front.fast, true);
    assert.equal(updated.effective.brain.fast, false);

    const dept = store.ownerCreateDepartment("交付部", "负责熟活交付", profile("交付组长"));
    const targets = store.chatTargets();
    assert(targets.some(x => x.kind === "front"));
    assert(targets.some(x => x.kind === "brain"));
    assert(targets.some(x => x.kind === "role" && x.roleId === dept.head.id));

    const first = store.submitMessage({ clientId: "direct-1", content: "前一个话题", targetRoleId: dept.head.id });
    const seg = store.turnPage();
    const second = store.submitMessage({ clientId: "direct-2", content: "当前话题", targetRoleId: dept.head.id });
    const brain = store.submitMessage({ clientId: "brain-1", content: "独立大脑", chatLane: "brain" });
    assert.equal(store.getConsoleSnapshot().messages.find(m => m.id === brain.id)?.chatLane, "brain");
    const target = { kind: "role", roleId: dept.head.id } as const;
    assert.deepEqual(store.chatHistory(target, undefined, 100).map(x => x.message.id), [first.id, second.id]);
    assert.deepEqual(store.chatHistory(target, seg).map(x => x.message.id), [second.id]);
    assert.deepEqual(store.chatHistory(target, undefined, 1, second.id).map(x => x.message.id), [first.id]);
    const routed = store.routeStanding({
      kind: "standing",
      departmentId: dept.id,
      mission: {
        title: "周报整理",
        goal: "输出本周总结",
        hardConstraints: ["不外发"],
        acceptance: [{ id: "c1", requirement: "包含重点进展", check: "全文核验" }],
        assignments: [{
          department: { reuse: dept.id },
          task: { title: "起草周报", instructions: "按要点整理", criteriaIds: ["c1"] },
        }],
      },
    }, { clientId: "stand-1", content: "整理周报", segmentId: seg });
    assert.equal(routed.route, "standing");
    assert(routed.mission !== null);

    const p = project(store, "诊断样本项目");
    const w = worker(store, p);
    store.failRun(w.employee.id, "unexpected_host_failure", { kind: "run_failed", severity: "error" });
    const diagnoses = store.listDiagnoses(20);
    const designDiag = diagnoses.find(d => d.runId === w.employee.id && d.category === "design");
    assert(designDiag && designDiag.proposal?.status === "pending");
    const reviewed = store.reviewDiagnosis(designDiag.id, "reviewed");
    assert.equal(reviewed.proposal?.status, "reviewed");
  } finally {
    store.close();
  }
});

test("工具轨迹流式推送、按任务与角色回查并隐藏凭据", async t => {
  const { store } = harness(t);
  const { root, head } = project(store, "轨迹项目");
  const stream = createStream("trace-fixture");
  await traceToolInvoke(stream, head, "测试主管", undefined, "pi.read", {
    path: "notes.txt", command: "password=private-fixture-value",
  }, async () => ({ value: { text: "正文 passwd=another-fixture-value sk-proj-fixture-secret-token" } }));
  const frames = stream.after(0).frames;
  assert.deepEqual(frames.map(frame => frame.kind), ["tool.start", "tool.end"]);
  const records = stream.recentToolTraces({ roleId: head.roleId, missionId: root.id });
  assert.equal(records.length, 1);
  assert.equal(records[0]?.status, "ok");
  assert.match(records[0]?.outputPreview ?? "", /正文/);
  assert.doesNotMatch(JSON.stringify({ frames, records }), /private-fixture-value|another-fixture-value|fixture-secret-token/);
  assert.deepEqual(stream.recentToolTraces({ messageId: root.sourceMessageId }), []);
});

test("暂停过程和暂停状态均冻结小组任务计时", t => {
  const { store, clock, tick } = harness(t);
  t.mock.method(Date, "now", clock);
  const p = project(store, "冻结项目");
  tick(10_000);
  const segmentId = store.getMessage(p.root.sourceMessageId).segmentId;
  store.pauseMission(p.root.id, p.root.epoch);
  const progress = () => buildDepartmentProgress(store, segmentId).find(x => x.runId === p.head.id);
  const pausing = progress();
  assert(pausing);
  assert.equal(pausing.phase, "正在暂停");
  assert.equal(pausing.missionState, "pausing");
  assert.equal(pausing.active, false);
  tick(119 * 60_000);
  assert.equal(progress()?.elapsedMs, pausing.elapsedMs);
  store.markRunDrained(p.head.id);
  const paused = progress();
  assert(paused);
  assert.equal(paused.phase, "已暂停");
  assert.equal(paused.missionState, "paused");
  assert.equal(paused.active, false);
  tick(119 * 60_000);
  assert.equal(progress()?.elapsedMs, paused.elapsedMs);
});

test("后台异步轻任务：进度事件、完成摘要与即时取消", async () => {
  const events: string[] = [];
  const seg = "seg-async-1" as SegmentId;
  const asyncWork = createAsyncWork(async (input, signal, step) => {
    if (input.kind === "web" && input.url.includes("slow")) {
      await new Promise<void>((_, reject) => {
        signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      });
    }
    step("summarizing");
    return "提取到 3 条关键要点";
  }, view => events.push(`${view.id}:${view.phase}`));

  try {
    const fast = asyncWork.create(seg, { kind: "web", url: "https://example.test/fast" });
    await new Promise(r => setTimeout(r, 40));
    const list1 = asyncWork.list(seg);
    const fastDone = list1.find(x => x.id === fast.id);
    assert.equal(fastDone?.phase, "completed");
    assert(fastDone?.summary?.preview.includes("关键要点"));

    const slow = asyncWork.create(seg, { kind: "web", url: "https://example.test/slow" });
    await new Promise(r => setTimeout(r, 20));
    asyncWork.cancel(slow.id);
    await new Promise(r => setTimeout(r, 30));
    const slowDone = asyncWork.list(seg).find(x => x.id === slow.id);
    assert.equal(slowDone?.phase, "cancelled");
    assert(events.some(e => e.endsWith(":completed")));
    assert(events.some(e => e.endsWith(":cancelled")));
  } finally {
    await asyncWork.close();
  }
});

test("专员 pi.* 报错优雅返还、直聊完全权限解禁、主助理项目透视调度与 .pios/agents/*.md 注入", async t => {
  const f = fixture(t);
  const writer = acquireWriter(f);
  const store = openCompanyWithWriter(writer);
  const wsDir = join(dirname(writer.root), "repo");
  mkdirSync(join(wsDir, ".pios", "agents"), { recursive: true });
  writeFileSync(join(wsDir, "AGENTS.md"), "全仓必须严守离线门禁与单文件 600 行上限。\n");
  writeFileSync(join(wsDir, ".pios", "agents", "后端架构师.md"), "后端改动必须补齐隔离离线测试。\n");
  try { symlinkSync(join(wsDir, "AGENTS.md"), join(wsDir, ".pios", "agents", "default.md")); } catch { /* ignore */ }

  try {
    store.initializeCompany({ executive: profile("派司"), allowedModels: pool });
    const piWorkspace = createPiWorkspaceConfig(writer);
    piWorkspace.set(wsDir);
    const roleDocs = piWorkspace.readRoleAgentFiles("后端架构师", wsDir);
    assert.equal(roleDocs.length, 1);
    assert.equal(roleDocs[0]?.path, ".pios/agents/后端架构师.md");

    const approvals = createChatApprovals(store, () => {});
    const learning = createLearning(store);
    const chatTools = createChatTools(writer.root, store, piWorkspace, approvals, learning, {});

    // 标准和完全权限均展示能力，审批由实际调用决定。
    const standardDefs = chatTools.chatDefinitionsFor(store.toolsPolicy(), { roleKind: "specialist" }).map(d => d.name);
    assert(standardDefs.includes("pi.read"));
    assert(standardDefs.includes("pi.bash") && standardDefs.includes("pi.edit"));
    store.setFullAccess(store.fullAccessState().rev, true);
    const fullDefs = chatTools.chatDefinitionsFor(store.toolsPolicy(), { roleKind: "specialist" }).map(d => d.name);
    assert(fullDefs.includes("pi.bash"));
    assert(fullDefs.includes("pi.edit"));

    // 2) 专员 pi.bash 触发 protected_path 时，优雅返回 { ok: false, denied: true } 不抛未捕获异常
    const p = project(store as Parameters<typeof project>[0], "透视与容错测试");
    const w = worker(store as Parameters<typeof worker>[0], p);
    const bashTool = chatTools.specialistHostTools.find(item => item.name === "pi.bash");
    assert(bashTool && "execute" in bashTool);
    const res = await bashTool.execute({
      runId: w.employee.id,
      execSessionId: w.employee.execSessionId,
      instanceId: store.instanceId,
      companyId: store.getCompany().id,
      roleId: w.employee.roleId,
      role: store.getRoleVersion(w.employee.roleVersionId),
      roleVersionId: w.employee.roleVersionId,
      depth: 2,
      target: w.employee.target,
      targetRev: w.employee.targetRev,
      missionId: p.root.id,
      missionEpoch: p.root.epoch,
      attempt: w.employee.attempt,
      workspaceRoot: wsDir,
      oneShot: false,
      toolWhitelist: ["pi.bash"],
      accountGeneration: 0,
      modelRoute: {
        selected: w.employee.modelSnapshot,
        sent: w.employee.modelSnapshot,
        transport: "api",
        providerReportedModel: null,
        fast: { requested: false, dispatched: false, observed: "standard" },
        accountId: "acc-1",
        accountScope: "default" as never,
        accountGeneration: 0,
        endpointRef: "ep-1" as never,
      },
      abortSignal: new AbortController().signal,
    }, { command: "cat ~/.ssh/id_rsa" }) as Record<string, unknown>;
    assert.equal(res.ok, false);
    assert.equal(res.denied, true);

    // 3) 主助理全局透视与调度工具（且全部参数键必须通过网关 validateArguments 防伪造校验，不得命中 forged/executionBinding）
    for (const def of EXECUTIVE_TOOL_DEFINITIONS) {
      const props = (def.inputSchema as { properties?: Record<string, unknown> }).properties ?? {};
      for (const key of Object.keys(props)) {
        validateArguments({ [key]: "sample-id" }, 0, false);
        validateArguments({ [key]: "sample-id" }, 0, true);
      }
    }
    const listReply = invokeExecutiveTool(store, "pi.missions.list", {}) as { value: { ok: boolean; count: number } };
    assert.equal(listReply.value.ok, true);
    assert(listReply.value.count >= 1);

    const inspectArgs = { id: p.root.id };
    validateArguments(inspectArgs, 0, true);
    const inspectReply = invokeExecutiveTool(store, "pi.mission.inspect", inspectArgs) as {
      value: { ok: boolean; tasks: readonly unknown[] };
    };
    assert.equal(inspectReply.value.ok, true);
    assert(inspectReply.value.tasks.length >= 2);

    const controlArgs = { action: "confirm_effects", projectId: p.root.id, targetRunId: w.employee.id, note: "核实测试" };
    validateArguments(controlArgs, 0, false);
    validateArguments(controlArgs, 0, true);

    // 4) briefing 为 CLI/API 全通道注入 AGENTS.md 与 .pios/agents/*.md
    const runtime = createRuntime(store.instanceId, runtimeFiles(writer));
    try {
      const chatMsg = store.submitMessage({ clientId: "brief-1", content: "检查项目状态" });
      const chatRun = store.startRun({ kind: "chat", messageId: chatMsg.id });
      const execRole = store.getRoleVersion(chatRun.roleVersionId);
      const execNames = allowedTools(execRole, chatRun.target, chatTools.chatDefinitionsFor(store.toolsPolicy()).map(d => d.name));
      assert(execNames.includes("pi.missions.list"));
      const b = briefing(store, chatRun, execRole, execNames, runtime, [], undefined, learning, undefined, { workspace: piWorkspace });
      assert(b.system.includes("AGENTS.md"));
      assert(b.system.includes("pi.missions.list"));
    } finally {
      await runtime.close();
    }
  } finally {
    store.close();
  }
});

test("前端错误文案不再错甩锅模型渠道 & macOS WebKit IME 回车防护有效", () => {
  const protectedMsg = formatRunFailureText("protected_path");
  assert(!protectedMsg.includes("连接模型渠道"));
  assert(protectedMsg.includes("受保护路径"));
  const unknownMsg = formatRunFailureText("custom_tool_error");
  assert(!unknownMsg.includes("连接模型渠道"));
  assert(unknownMsg.includes("custom_tool_error"));

  assert.equal(isImeEvent({ key: "Enter", nativeEvent: { isComposing: true, keyCode: 13 } } as never), true);
  assert.equal(isImeEvent({ key: "Enter", nativeEvent: { isComposing: false, keyCode: 229 } } as never), true);
  assert.equal(isImeEvent({ key: "Process", nativeEvent: { isComposing: false, keyCode: 229 } } as never), true);
  assert.equal(isImeEvent({ key: "Enter", nativeEvent: { isComposing: false, keyCode: 13 } } as never), false);
});
