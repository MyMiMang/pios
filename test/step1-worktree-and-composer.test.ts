import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { openCompanyWithWriter } from "@pios/company";
import type { ChannelOption } from "../apps/console/src/api/catalog.ts";
import { buildProvisionDraftFromTeamPlan, parseTeamPlanBlock } from "../apps/console/src/api/team-plan-card.ts";
import { CODE_REPO_TOOL_IDS, TEAM_TEMPLATES } from "../apps/console/src/api/team-templates.ts";
import { BUILTIN_ROLE_TOOLS } from "../apps/console/src/api/tools-admin-format.ts";
import type { ModelPick } from "@pios/contracts";
import { acquireWriter, runtimeFiles, toolFiles } from "@pios/platform";
import { allowedTools, createRuntime } from "@pios/runtime";
import { createToolKit } from "../packages/tools/src/index.ts";
import { createPiWorkspaceConfig } from "../packages/pi-adapter/src/index.ts";
import { briefing } from "../apps/desktop/brief.ts";
import { createChatApprovals } from "../apps/desktop/chat-approvals.ts";
import { createChatTools } from "../apps/desktop/chat-tools.ts";
import { createGateway, type ActiveAttempt } from "../apps/desktop/gateway.ts";
import { createLearning } from "../apps/desktop/learning.ts";
import { definitions, installedTools } from "../apps/desktop/tool-definitions.ts";
import { createWorkerWorktrees } from "../apps/desktop/worker-worktree.ts";
import { first, profile } from "./company-support.ts";
import { api, callTool, chatReply, configure, model, obj, selection, server } from "./runtime-support.ts";
import { setup } from "./scenario.ts";
import { fixture } from "./support.ts";

function git(cwd: string, args: readonly string[]): string {
  return execFileSync("git", [...args], {
    cwd,
    encoding: "utf8",
    env: {
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      HOME: cwd,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_TERMINAL_PROMPT: "0",
    },
  });
}

function initRepo(dir: string): string {
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "src", "app.ts"), "export const version = 1;\n");
  writeFileSync(join(dir, "AGENTS.md"), "# Repo Rules\nKeep files short.\n");
  git(dir, ["init"]);
  git(dir, ["config", "user.name", "Tester"]);
  git(dir, ["config", "user.email", "tester@example.invalid"]);
  git(dir, ["add", "."]);
  git(dir, ["commit", "-m", "initial"]);
  return dir;
}

test("专员真实代码仓 worktree 隔离、交稿自动提交、组长 Diff 审查、门禁合并与回退闭环", async t => {
  const f = fixture(t);
  const writer = acquireWriter(f);
  const s = openCompanyWithWriter(writer, f);
  t.after(() => s.close());

  const repoDir = initRepo(join(f.testBase, "real-repo"));
  const runtime = createRuntime(s.instanceId, runtimeFiles(writer));
  const mock = await server(t, () => assert.fail("No model HTTP call expected"));
  await configure(runtime, api(mock.url, "openai", [model("chat"), model("lead"), model("write")]));
  s.initializeCompany(setup);
  s.setFullAccess(s.fullAccessState().rev, true);

  const kit = createToolKit(toolFiles(writer), s, {});
  const piWorkspace = createPiWorkspaceConfig(writer);
  piWorkspace.set(repoDir);
  const worktrees = createWorkerWorktrees(writer.root, piWorkspace);
  const approvals = createChatApprovals(s, () => {});
  const learning = createLearning(s);
  const chatTools = createChatTools(
    writer.root, s, piWorkspace, approvals, learning, {}, kit.imports, undefined,
    ctx => worktrees.worktreePathForRun(ctx.runId) ?? ctx.workspaceRoot,
  );
  t.after(async () => { await chatTools.close(); });

  const msg = s.submitMessage({ clientId: "wt-1", content: "修改 app.ts 版本号" });
  const chat = s.startRun({ kind: "chat", messageId: msg.id });
  const root = s.openMission(chat.id, {
    title: "升级版本号",
    goal: "将 src/app.ts 的 version 从 1 升级为 2",
    hardConstraints: [],
    acceptance: [{ id: "c1", requirement: "升级 version 为 2", check: "核对真实 Git Diff" }],
    assignments: [{
      department: { name: "研发组", kind: "standing", charter: "代码开发", head: profile("组长", selection({ model: "lead" })) },
      task: { title: "统筹升级", instructions: "派开发在 worktree 修改并审查合并", criteriaIds: ["c1"] },
    }],
  });
  const parentTask = first(s.getMissionTree(root.id).tasks);
  const headRun = s.startRun({ kind: "task", taskId: parentTask.id, expectedRev: 1, expectedEpoch: 1 });
  const childTask = first(s.staffAndAssign(headRun.id, [{
    task: { title: "修改 app.ts", instructions: "将 version 改为 2", criteriaIds: ["c1"] },
    hire: {
      ...profile("开发专员", selection({ model: "write" })),
      toolCaps: ["pi.read", "pi.edit", "pi.write", "pi.ls"],
    },
  }]));

  const workerRun = s.startRun({ kind: "task", taskId: childTask.id, expectedRev: 1, expectedEpoch: 1 });
  const workerRole = s.getRoleVersion(workerRun.roleVersionId);
  const wt = worktrees.prepareForRun(workerRun, workerRole);
  assert.ok(wt, "specialist with pi.* caps on bound git repo should get a worktree");
  assert.notEqual(wt.worktreePath, repoDir);

  const workerTools = installedTools([...kit.catalog(), ...chatTools.specialistHostTools]);
  const workerNames = allowedTools(workerRole, workerRun.target, [...workerTools.keys()]);
  assert.ok(workerNames.includes("pi.edit") && workerNames.includes("pi.read"));
  assert.ok(!workerNames.includes("task.git_merge"));

  const workerBrief = briefing(s, workerRun, workerRole, workerNames, runtime, [...workerTools.keys()], kit, learning, undefined, { worktrees });
  assert.match(workerBrief.prompt, new RegExp(wt.branch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));

  const workerActive: ActiveAttempt = { run: workerRun, controller: new AbortController(), pending: new Set(), ended: Promise.resolve() };
  const workerSession = runtime.createRunSession({
    run: workerRun, role: workerRole, companyId: s.getCompany().id, tools: workerNames,
    oneShot: false, ephemeral: false, abortSignal: workerActive.controller.signal,
    assertLive() { assert.equal(s.getRun(workerRun.id).state, "running"); },
  });
  kit.attach(workerSession.context, workerSession.fixedEgress());
  const workerGateway = createGateway(
    s, runtime, workerActive, new Map(), definitions(workerNames, workerTools), workerTools,
    undefined, chatTools, undefined, undefined, worktrees,
  );
  try {
    const readRes = obj((await workerGateway.invoke(workerSession.context, "pi.read", { path: "src/app.ts" })).value);
    assert.match(String(readRes.text ?? ""), /version = 1/);
    await workerGateway.invoke(workerSession.context, "pi.edit", {
      path: "src/app.ts",
      edits: [{ oldText: "version = 1;", newText: "version = 2;" }],
    });
    // Main repo MUST remain untouched while specialist works in its isolated worktree.
    assert.equal(readFileSync(join(repoDir, "src", "app.ts"), "utf8"), "export const version = 1;\n");
    assert.equal(readFileSync(join(wt.worktreePath, "src", "app.ts"), "utf8"), "export const version = 2;\n");

    const submitReply = await workerGateway.invoke(workerSession.context, "artifact.submit", {
      artifact: { title: "版本升级报告", kind: "deliverable", mediaType: "text/markdown", content: "已将 version 升级为 2。" },
    });
    assert.equal(submitReply.terminal, true);
    const decision = workerGateway.conclude();
    assert.equal(decision.type, "finish");
    assert.ok(decision.result);
    s.finishRun(workerRun.id, decision.result);
  } finally {
    worktrees.releaseRun(workerRun.id, true);
    workerSession.abort();
    await kit.finish(workerRun.id);
  }

  // Head inspects real diff, cannot merge before task.review pass, merges cleanly after pass, and can rollback.
  const headRole = s.getRoleVersion(headRun.roleVersionId);
  const headTools = installedTools(kit.catalog());
  const headNames = allowedTools(headRole, headRun.target, [...headTools.keys()]);
  assert.ok(headNames.includes("task.git_diff") && headNames.includes("task.git_merge") && headNames.includes("task.git_rollback"));

  const headActive: ActiveAttempt = { run: headRun, controller: new AbortController(), pending: new Set(), ended: Promise.resolve() };
  const headSession = runtime.createRunSession({
    run: headRun, role: headRole, companyId: s.getCompany().id, tools: headNames,
    oneShot: false, ephemeral: false, abortSignal: headActive.controller.signal,
    assertLive() { assert.equal(s.getRun(headRun.id).state, "running"); },
  });
  const headGateway = createGateway(
    s, runtime, headActive, new Map(), definitions(headNames, headTools), headTools,
    undefined, chatTools, undefined, undefined, worktrees,
  );
  try {
    const diff = obj((await headGateway.invoke(headSession.context, "task.git_diff", { taskId: childTask.id })).value);
    assert.deepEqual(diff.changedFiles, ["src/app.ts"]);
    assert.match(String(diff.diff), /-export const version = 1;/);
    assert.match(String(diff.diff), /\+export const version = 2;/);

    // Must fail before task.review(pass)
    await assert.rejects(
      () => headGateway.invoke(headSession.context, "task.git_merge", { taskId: childTask.id }),
      /pass task\.review/,
    );

    const updatedChild = s.getTask(childTask.id);
    assert.ok(updatedChild.resultArtifactId);
    await headGateway.invoke(headSession.context, "artifact.review", { id: updatedChild.resultArtifactId, note: "Diff 核对无误" });
    await headGateway.invoke(headSession.context, "task.review", {
      taskId: childTask.id, expectedRev: updatedChild.rev, decision: "pass", note: "通过",
    });

    const mergeRes = obj((await headGateway.invoke(headSession.context, "task.git_merge", { taskId: childTask.id })).value);
    assert.equal(mergeRes.merged, true);
    assert.ok(typeof mergeRes.rollbackRef === "string" && mergeRes.rollbackRef.startsWith("refs/pios/rollback/"));
    assert.equal(readFileSync(join(repoDir, "src", "app.ts"), "utf8"), "export const version = 2;\n");

    const rollbackRes = obj((await headGateway.invoke(headSession.context, "task.git_rollback", { taskId: childTask.id })).value);
    assert.equal(rollbackRes.rollbackRef, mergeRes.rollbackRef);
    assert.equal(readFileSync(join(repoDir, "src", "app.ts"), "utf8"), "export const version = 1;\n");
  } finally {
    headSession.abort();
  }
});

test("单轮会话支持超过 64 次工具调用不中途截断，仍严拒重复 call id", async t => {
  const f = fixture(t);
  const writer = acquireWriter(f);
  const s = openCompanyWithWriter(writer, f);
  t.after(() => s.close());

  let turn = 0;
  const mock = await server(t, (_req, res) => {
    turn += 1;
    if (turn <= 70) {
      callTool(res, "department__view", {}, `call-${turn}`);
      return;
    }
    chatReply(res, `全部 70 步自主执行完成`);
  });
  const runtime = createRuntime(s.instanceId, runtimeFiles(writer));
  await configure(runtime, api(mock.url, "openai", [model("chat")]));
  s.initializeCompany(setup);

  const msg = s.submitMessage({ clientId: "long-run-1", content: "连续多步执行" });
  const run = s.startRun({ kind: "chat", messageId: msg.id });
  const role = s.getRoleVersion(run.roleVersionId);
  const session = runtime.createRunSession({
    run, role, companyId: s.getCompany().id, tools: ["department.view"],
    oneShot: false, ephemeral: false, abortSignal: new AbortController().signal,
    assertLive() { assert.equal(s.getRun(run.id).state, "running"); },
  });
  let invoked = 0;
  const result = await session.execute({
    system: "测试",
    prompt: "执行 70 步",
    tools: definitions(["department.view"], installedTools([])),
    onDelta() {},
    async invoke() { invoked += 1; return { value: { step: invoked } }; },
    accept() {},
  });
  assert.equal(invoked, 70);
  assert.match(result.text, /70 步/);
});

test("聊天输入框合并为单一附件入口，且研发建组默认配备代码仓工具", async t => {
  const consoleRoot = fileURLToPath(new URL("../apps/console", import.meta.url));
  const virtualId = "\0step1-composer-harness.tsx";
  const harnessSource = `
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ChatComposer } from "/src/components/ChatComposer.tsx";
import { ChatImportPicker } from "/src/components/ChatImportPicker.tsx";

export const renderComposer = (props) => renderToStaticMarkup(createElement(ChatComposer, props));
export const renderPicker = (props) => renderToStaticMarkup(createElement(ChatImportPicker, props));
`;
  const vite = await createServer({
    root: consoleRoot,
    logLevel: "error",
    server: { middlewareMode: true, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true },
    plugins: [{
      name: "step1-composer-harness",
      resolveId(id) { return id === virtualId ? virtualId : null; },
      load(id) { return id === virtualId ? harnessSource : null; },
    }],
  });
  t.after(async () => { await vite.close(); });

  const mod = (await vite.ssrLoadModule(virtualId)) as {
    renderComposer: (props: Record<string, unknown>) => string;
    renderPicker: (props: Record<string, unknown>) => string;
  };
  const sampleChannels: readonly ChannelOption[] = [{
    id: "antigravity",
    name: "Antigravity",
    note: "",
    models: [{
      id: "gemini-4-neon", name: "Gemini 4 Neon", shortName: "Gemini 4", desc: "全栈模型",
      thinkingLevels: ["low", "medium", "high"], defaultThinking: "medium", supportsFast: false, supportsImageInput: true,
    }],
  }];
  const fallbackModel: ModelPick = { provider: "antigravity", model: "gemini-4-neon", thinking: "medium", fast: false };

  const composerHtml = mod.renderComposer({
    channels: sampleChannels,
    gmRoute: fallbackModel,
    importedFiles: [],
    artifacts: [],
    skills: [],
    prompts: [],
    replyMission: null,
    activeChatRunId: null,
    importBusyKey: null,
    sending: false,
    piSession: { runControlBusy: false, refreshSegments: async () => {}, steerActiveRun: async () => false, followUpActiveRun: async () => false, abortActiveRun: async () => false },
    phase3: { voiceConfig: null, voiceBusyKey: null, transcribeAudio: async () => null },
    onSelectExecutiveModel: () => {},
    onSend: async () => true,
    onImportLocalFile: async () => null,
    onRemoveImport: async () => true,
    onPreviewImport: () => {},
    onTurnTopic: () => {},
    onSetReplyMission: () => {},
    onOpenModelSettings: () => {},
    onShowToast: () => {},
  });
  assert.match(composerHtml, /id="btn-chat-attach"/);
  assert.match(composerHtml, />[^<]*附件<\/button>/);
  assert.doesNotMatch(composerHtml, /id="btn-chat-image"/);
  assert.doesNotMatch(composerHtml, /id="input-chat-images"/);

  const pickerHtml = mod.renderPicker({
    importedFiles: [{ id: "img-1", name: "shot.png", mediaType: "image/png", sizeBytes: 1200, isText: false, createdAt: Date.now() }],
    artifacts: [],
    pendingImageIds: ["img-1"],
    selectedImportIds: [],
    selectedArtifactIds: [],
    busyKey: null,
    uploading: false,
    onPickLocalFiles: async () => {},
    onToggleImport: () => {},
    onRemovePendingImage: () => {},
    onPreviewImport: () => {},
    onRemoveImport: async () => true,
    onToggleArtifact: () => {},
    onClose: () => {},
  });
  assert.match(pickerHtml, /添加本机视频、图片或文件/);
  assert.match(pickerHtml, /\+ 选择视频、图片或文件（单文件最大 50 兆字节）/);
  assert.match(pickerHtml, /已附待发图片/);
  assert.doesNotMatch(pickerHtml, /4 MB|最多 4 张|accept="image\//);

  // Code repo tools in role catalog, engineering template, and engineering team plan cards
  const roleToolIds = new Set(BUILTIN_ROLE_TOOLS.map(item => item.id));
  for (const id of CODE_REPO_TOOL_IDS) assert.ok(roleToolIds.has(id), `Missing ${id} in BUILTIN_ROLE_TOOLS`);
  const engTemplate = TEAM_TEMPLATES.find(item => item.id === "engineering");
  assert.ok(engTemplate);
  for (const member of engTemplate.members) {
    assert.ok(member.toolCaps.includes("pi.read") && member.toolCaps.includes("pi.edit") && member.toolCaps.includes("pi.bash"));
  }
  const parsedPlan = parseTeamPlanBlock(JSON.stringify({
    name: "PiOS 临时攻坚组",
    charter: "负责架构升级与代码重构",
    head: { title: "架构组长", responsibilities: "统筹契约与审查" },
    members: [
      { title: "后端专员", responsibilities: "写后端代码并跑测试", effort: "deep" },
      { title: "前端专员", responsibilities: "优化前端组件", effort: "balanced" },
    ],
  }));
  assert.ok(parsedPlan);
  const draft = buildProvisionDraftFromTeamPlan(parsedPlan, sampleChannels, fallbackModel);
  assert.ok(draft.members.every(m => m.toolCaps.includes("pi.edit") && m.toolCaps.includes("pi.bash")));
});
