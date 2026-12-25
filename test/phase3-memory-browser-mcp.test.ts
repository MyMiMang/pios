import assert from "node:assert/strict";
import { test } from "node:test";
import { openCompany } from "@pios/company";
import { learningPolicy } from "@pios/learning";
import { autoRecallMemory } from "../apps/desktop/context-memory.ts";
import { createSpecialistHostAppTool, invokeHostApp } from "../apps/desktop/host-app-tools.ts";
import { createLearning } from "../apps/desktop/learning.ts";
import { createRunMemorySearch } from "../apps/desktop/memory-tools.ts";
import { toolDispatcher } from "../apps/desktop/tool-dispatch.ts";
import { challenge, type BrowserEngine, type BrowserFrame } from "../packages/tools/src/index.ts";
import { harness, profile, project, rejects } from "./company-support.ts";
import { array, callTool, chatReply, event, obj, ok, selection, server, type Json } from "./runtime-support.ts";
import { artifact, currentProviderTurn, parseProviderPrompt, type Scenario } from "./scenario.ts";
import { connected, lab, poll } from "./tools-support.ts";

const rememberName = "pi.memory_remember", recallName = "pi.memory_recall";
const mcpList = "pi.mcp.list", mcpCall = "pi.mcp.call", echo = "stage_three_echo";
// The scenario assigns "整理成品"; the group rule must match both the task and its explicit recall query.
const groupRule = "整理成品时核实数据并附银杏校核清单", companyRule = "核实数据时统一标注原始出处";
const port = "http://127.0.0.1:19997";

function request(body: Json) {
  const { messages, text } = currentProviderTurn(body);
  return { system: String(messages[0]?.content), ...parseProviderPrompt(text),
    tools: array(body.tools ?? []).map(tool => String(obj(obj(tool).function).name)) };
}
function advertises({ tools }: ReturnType<typeof request>, name: string) { return tools.includes(name.replaceAll(".", "__")); }

test("v11 小组记忆经重开跨项目继承、组间隔离、同组去重并尊重公司墓碑", async t => {
  const h = harness(t), a = project(h.store, "甲组先前项目"), b = project(h.store, "乙组先前项目");
  const aId = a.parent.departmentId, bId = b.parent.departmentId;
  const data = { title: "银杏校核", content: groupRule, sourceKind: "agent" as const, sourceId: a.head.id };
  const saved = h.store.rememberDepartmentMemory(aId, data, learningPolicy);
  assert.equal(h.store.rememberDepartmentMemory(aId, { ...data, title: "不同标题" }, learningPolicy).id, saved.id);
  assert.notEqual(h.store.rememberDepartmentMemory(bId, { ...data, sourceId: b.head.id }, learningPolicy).id, saved.id);
  const bOnly = "核实数据需附乙组专用附录。";
  h.store.rememberDepartmentMemory(bId, { ...data, content: bOnly, sourceId: b.head.id }, learningPolicy);
  h.store.rememberCompanyMemory({ title: "公司校核", content: companyRule, kind: "rule" }, learningPolicy);
  rejects("denied", () => h.store.rememberDepartmentMemory(aId, { ...data, content: "API token=fixture-only-secret" }, learningPolicy));

  const s = h.reopen(), next = project(s, "甲组后续项目", aId);
  const notes = await autoRecallMemory(createRunMemorySearch(s, createLearning(s)), next.head, null, new AbortController().signal, s);
  assert(notes.some(n => n.scope === "department" && n.content === groupRule));
  assert(notes.some(n => n.scope === "company" && n.content === companyRule));
  assert(!notes.some(n => n.content === bOnly));
  assert.deepEqual(s.listDepartmentMemories(aId, 10).map(x => x.id), [saved.id]);
  assert.deepEqual(s.searchDepartmentMemories(bId, "乙组专用附录", 10, learningPolicy).map(x => x.content), [bOnly]);
  const withdrawn = s.rememberCompanyMemory({ title: "待撤回", content: groupRule, kind: "rule" }, learningPolicy);
  s.learning(learningPolicy).changeRule({ kind: "rule.revoke", id: withdrawn.entry.id,
    expectedRev: withdrawn.entry.rev, expectedRulesEpoch: withdrawn.rulesEpoch });
  assert.deepEqual(s.listDepartmentMemories(aId, 10), []);
  rejects("denied", () => s.rememberDepartmentMemory(aId, data, learningPolicy));
});

test("对话及结项自动沉淀；小组工具、任务期召回、私有 MCP 和目录技能贯通", async t => {
  const nativeCalls: unknown[] = [];
  const mcp = await server(t, (body, res) => {
    if (body.method === "notifications/initialized") { res.writeHead(202).end(); return; }
    const tool = { name: echo, description: "Return the local stage three marker.", inputSchema: { type: "object" },
      annotations: { readOnlyHint: true, openWorldHint: false } };
    const result = body.method === "initialize" ? {
      protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "Fixture", version: "1" },
    } : body.method === "tools/list" ? { tools: [tool] } : { content: [{ type: "text", text: "stage-three-mcp-result" }] };
    if (body.method === "tools/call") nativeCalls.push(obj(body.params).name);
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: body.id, result }));
  });
  const direct = ["问组长主动记忆", "问专员主动记忆"], directTurns = new Map<string, number>();
  const workerCaps = [mcpList, mcpCall];
  const options: Scenario = {
    capabilities: workerCaps,
    question(text, res) {
      if (!/^(?:以后|记住|问)/u.test(text)) return false;
      if (direct.includes(text)) {
        const turn = (directTurns.get(text) ?? 0) + 1;
        directTurns.set(text, turn);
        if (turn === 1) {
          const content = text === direct[0] ? "分派任务前先核对负责人的交付时段。" : "图表中的计量单位统一用公制。";
          callTool(res, rememberName, { title: text, content }, "direct-save");
          return true;
        }
        if (turn === 2) { callTool(res, recallName, { query: text }, "direct-recall"); return true; }
      }
      chatReply(res, "已确认口径");
      return true;
    },
    worker(goal, _model, res, results) {
      if (!results.length) callTool(res, mcpList, {}, "work-list");
      else if (results.length === 1) callTool(res, mcpCall, { serverId: "phase3-fixture", toolName: echo }, "work-call");
      else if (results.length === 2) callTool(res, recallName, { query: "核实数据" }, "work-recall");
      else if (results.length === 3) callTool(res, rememberName, { title: "项目期主动记忆", content: "核实数据后提交第三方校核清单。" }, "work-save");
      else callTool(res, "artifact.submit", { artifact: artifact(goal + "-write") }, "work-deliver");
      return true;
    },
    final(_goal, res, result) {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      event(res, { model: "echo", choices: [{ delta: { content: "复核结论：完成银杏校核流程。" } }] });
      event(res, { model: "echo", choices: [{ delta: { tool_calls: [{ id: "phase3-delivery", index: 0,
        function: { name: "mission__complete", arguments: JSON.stringify({ result }) } }] }, finish_reason: "tool_calls" }] });
      res.end("data: [DONE]\n\n");
      return true;
    },
  };
  const h = await connected(t, options);
  const { call } = h;
  const dept = ok(await call({ kind: "department.create", name: "银杏组", charter: "资料核对",
    head: profile("银杏组长", selection({ model: "lead" })) }));
  const specialist = ok(await call({ kind: "role.hire", departmentId: dept.id, expectedDepartmentRev: dept.rev,
    profile: { ...profile("write", selection({ model: "write" })), toolCaps: workerCaps } }));
  const other = ok(await call({ kind: "department.create", name: "梧桐组", charter: "独立核对",
    head: profile("梧桐组长", selection({ model: "lead" })) }));
  options.reuse = dept.id;
  ok(await call({ kind: "skills.import.bundle", files: [{ path: "SKILL.md",
    content: "---\nname: phase3-checklist\ndescription: Stage three directory checklist.\n---\n核对可复用检查单。" }] }));
  ok(await call({ kind: "mcp.stdio.put", id: "phase3-fixture", transport: "http", url: mcp.url, exposure: "direct", enabled: true }));
  ok(await call({ kind: "permissions.full.set", enabled: true, expectedRev: 1 }));
  const send = async (content: string, extra: { targetRoleId?: typeof dept.head.id; ephemeral?: boolean; chatLane?: "brain" } = {}) => {
    const message = ok(await call({ kind: "message.submit", message: { clientId: content, content, ...extra } }));
    await poll(async () => firstOrUndefined(ok(await call({ kind: "message.result", messageId: message.id })).outputs));
    return message;
  };
  await send(`以后${companyRule}。`, { chatLane: "brain" });
  await send("以后暂时不要保存这条临时偏好。", { ephemeral: true });
  await send("以后 API token=fixture-do-not-save", { targetRoleId: dept.head.id });
  const personal = await send(`记住，以后${groupRule}。`, { targetRoleId: dept.head.id });
  for (const [text, role] of direct.map((text, i) => [text, i === 0 ? dept.head : specialist] as const)) {
    await send(text, { targetRoleId: role.id });
  }
  const title = "核实数据验收";
  ok(await call({ kind: "chat.send", target: { kind: "brain" }, message: { clientId: title, content: title } }));
  const root = await h.done(title);

  const turns = h.provider.received.map(request);
  const roleTurns = turns.filter(turn => direct.includes(String(turn.payload.request)) || turn.payload.assignment !== undefined);
  assert(roleTurns.some(turn => turn.system.includes("银杏组长") && turn.payload.assignment));
  assert(roleTurns.some(turn => turn.system.includes("write") && turn.payload.assignment));
  for (const turn of roleTurns) {
    assert.match(turn.system, /phase3-checklist/);
    assert(advertises(turn, rememberName) && advertises(turn, recallName));
    assert(turn.tools.some(name => name.includes(echo)), "SDK direct MCP tool missing for role");
  }
  const workerTurn = roleTurns.find(turn => obj(turn.payload.assignment ?? {}).title === "write")!;
  assert(advertises(workerTurn, mcpList) && advertises(workerTurn, mcpCall));
  const workerResults = h.provider.received.flatMap(body => array(body.messages).map(obj).filter(m => m.role === "tool"));
  assert.match(JSON.stringify(workerResults), /stage-three-mcp-result/);
  assert(workerResults.some(row => String(row.content).includes(groupRule)));
  assert.deepEqual(nativeCalls, [echo]);
  const projectTurns = turns.filter(turn => turn.payload.goal === title);
  const projectTurn = projectTurns.find(turn => !turn.payload.assignment);
  assert(projectTurn, "未捕获项目轮");
  assert(array(obj(projectTurn.baseline?.learning).company).map(obj)
    .some(memory => memory.content === companyRule), "项目轮上下文基线缺少公司规矩");
  assert(!projectTurn.system.includes(companyRule), "动态公司规矩不应进入静态系统头部");
  for (const turn of projectTurns) {
    const recalled = array(turn.payload.recalledMemories ?? []).map(obj);
    assert(!recalled.some(memory => String(memory.content).includes(companyRule)), "不应重复召回已注入上下文基线的公司规矩");
  }
  const groupTurn = projectTurns.find(turn => turn.payload.assignment && turn.system.includes("银杏组长"));
  assert(groupTurn, "未捕获银杏组任务轮");
  assert(array(groupTurn.payload.recalledMemories ?? []).map(obj)
    .some(memory => memory.scope === "department" && memory.content === groupRule), "银杏组任务轮缺少自动召回的小组记忆");

  await h.host.close();
  const s = openCompany(h.f);
  try {
    const records = s.listDepartmentMemories(dept.id, 20);
    assert(records.some(m => m.sourceKind === "auto_chat" && m.sourceId === personal.id && m.content === groupRule));
    assert(records.some(m => m.sourceKind === "auto_mission" && m.sourceId === root.id && m.content.includes("完成银杏校核流程")));
    assert.equal(records.filter(m => m.sourceKind === "agent").length, 3);
    assert.deepEqual(s.listDepartmentMemories(other.id, 20), []);
    assert.deepEqual(s.learning(learningPolicy).rules().rules.map(m => m.content), [companyRule]);
  } finally { s.close(); }
});

function firstOrUndefined<T>(values: readonly T[]): T | undefined { return values[0]; }

test("前台与大脑交接附件摘要；异步完成或失败只唤醒原话题一次且不能再派发", async t => {
  const release = Promise.withResolvers<void>();
  let opened = false;
  const asyncBrowser: BrowserEngine = { launch: () => ({
    async perform(action, _revision, signal) {
      if (action.kind === "open" && action.url.endsWith("/failed")) throw new Error("fixture failed");
      opened = true;
      await Promise.race([release.promise, new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }))]);
      signal.throwIfAborted();
      return { url: port + "/docs/read", title: "年度 20261222", revision: "r1", elements: [
        { ref: "sensitive-note", role: "paragraph", label: "API token: fixture-secret-marker" },
        ...Array.from({ length: 24 }, (_, i) => ({ ref: `paragraph-${i}`, role: "paragraph", label: "工作说明".repeat(40) })),
      ] };
    }, async close() {}, async handToOwner() {}, async returnToAgent() { throw new Error("unused"); },
  }) };
  const h = await connected(t, { question(text, res) {
    if (text === "问前台安排阅读") {
      const seen = h.provider.received.filter(body => request(body).payload.request === text).length;
      if (seen === 1) { callTool(res, "pi.async_task.start", { taskKind: "web", url: port + "/docs/read" }); return true; }
    }
    chatReply(res, text.startsWith("后台任务完成回执") ? "前台已汇总回执" : "收到：" + text);
    return true;
  } }, { browser: asyncBrowser });
  const { call } = h;
  const policy = ok(await call({ kind: "tools.policy.get" }));
  ok(await call({ kind: "tools.policy.set", expectedRev: policy.rev, patch: { builtinBrowser: true } }));
  const file = ok(await call({ kind: "import.put", name: "校核手册.md", data: "本地测试附件", encoding: "utf8", mediaType: "text/markdown" }));
  const front = ok(await call({ kind: "message.submit", message: { clientId: "phase3-front", content: "问前台安排阅读", importedFiles: [file] } }));
  const answer = (messageId: typeof front.id) => poll(async () => ok(await call({ kind: "message.result", messageId })).outputs[0]);
  await answer(front.id);
  await poll(async () => opened || undefined);
  const brain = ok(await call({ kind: "chat.send", target: { kind: "brain" }, message: { clientId: "phase3-brain", content: "问大脑规划" } }));
  await answer(brain.id);
  const frontAgain = await h.post("问前台接续");
  await answer(frontAgain.id);
  const newSegment = ok(await call({ kind: "segment.turn" }));
  assert.notEqual(newSegment, front.segmentId);
  const elsewhere = await h.post("问新话题");
  await answer(elsewhere.id);
  const failed = ok(await call({ kind: "async_task.create", segmentId: front.segmentId, input: { kind: "web", url: port + "/failed" } }));
  release.resolve();
  const receipts = await poll(async () => {
    const history = ok(await call({ kind: "chat.history", target: { kind: "front" }, segmentId: front.segmentId }));
    const rows = history.filter(row => row.message.clientId.startsWith("async-followup-"));
    return rows.length === 2 && rows.every(row => row.result.outputs.length === 1) ? rows : undefined;
  });
  for (const { message, result } of receipts) {
    assert.equal(result.outputs[0]?.text, "前台已汇总回执");
    assert.equal(message.segmentId, front.segmentId);
  }
  const tasks = ok(await call({ kind: "async_task.list", segmentId: front.segmentId }));
  const completed = tasks.find(task => task.phase === "completed")!;
  assert.equal(tasks.length, 2);
  assert.equal(completed.summary?.preview.length, 2400);
  assert.match(completed.summary?.preview ?? "", /20261222/);
  assert.doesNotMatch(completed.summary?.preview ?? "", /fixture-secret-marker|API token/);
  assert(receipts.some(row => row.message.clientId === "async-followup-" + failed.id && row.message.content.includes("失败")));
  assert(receipts.some(row => row.message.clientId === "async-followup-" + completed.id && row.message.replyToId === front.id));
  const seen = h.provider.received.map(request);
  const turn = (content: string) => seen.find(row => row.payload.request === content)!;
  const brainContext = obj(turn("问大脑规划").payload.otherLaneContext);
  assert.equal(brainContext.lane, "front");
  assert.deepEqual(brainContext.turns, [{ question: "问前台安排阅读", answer: "收到：问前台安排阅读", attachments: [file.name] }]);
  assert.match(JSON.stringify(turn("问前台接续").payload.otherLaneContext), /问大脑规划.*收到：问大脑规划/s);
  assert.equal(turn("问新话题").payload.otherLaneContext, undefined);
  const followups = seen.filter(row => String(row.payload.request).startsWith("后台任务完成回执"));
  assert.equal(followups.length, 2);
  assert(followups.every(row => row.tools.length === 0));
});

test("完全权限浏览不弹卡；导航登录不误冻，可读路径和数字保留，真正的认证提示被识别", async t => {
  const path = "/org/repo/issues/42", secret = "ghp_FakeStageThree0123456789Fixture9";
  const page: BrowserFrame = { url: `${port}${path}?token=${secret}#results`, title: "统计日期 20261222", revision: "r1", elements: [
    { ref: "signin", role: "link", label: "Sign in" }, { ref: "login", role: "button", label: "登录" },
    { ref: "search", role: "textbox", label: "搜索" }, { ref: "docs", role: "text", label: "https://fixture.invalid/docs/guide" },
    { ref: "secret", role: "text", label: secret },
  ] };
  const paths: string[] = [];
  const engine: BrowserEngine = { launch: () => ({ async perform(action) { paths.push(action.kind); return page; },
    async close() {}, async handToOwner() { assert.fail("Public page must not require takeover"); }, async returnToAgent() { return page; },
  }) };
  const h = await lab(t, { browser: engine });
  h.s.setFullAccess(1, true);
  const task = h.open("公开网页核验", ["browser.open", "browser.click", "browser.type"]);
  const result = await task.call("browser.open", { url: page.url });
  assert.equal(result.url, port + path);
  const visible = JSON.stringify(result);
  for (const text of ["20261222", "https://fixture.invalid/docs/guide", "登录", "Sign in"]) assert(visible.includes(text));
  assert(!visible.includes(secret));
  await task.call("browser.click", { ref: "login" });
  await task.call("browser.type", { ref: "search", text: "公开信息" });
  assert.deepEqual(paths, ["open", "click", "type"]);
  assert.deepEqual(h.s.getConsoleSnapshot().waiting, []);
  assert(h.s.getMissionTree(task.root.id).approvals.every(card => card.kind === "tool" && card.consumedAt));
  assert.equal(challenge({ ...page, url: port + "/login" }), "login");
  for (const [label, reason] of [["Password", "login"], ["API token", "login"], ["验证码", "mfa"], ["验证码图片", "captcha"]] as const) {
    assert.equal(challenge({ ...page, elements: [{ ref: "field", label, role: reason === "captcha" ? "heading" : "textbox" }] }), reason);
  }
  assert.equal(challenge({ ...page, elements: [{ ref: "masked", label: "字段", role: "textbox", sensitive: true }] }), "login");
});

test("项目专员的本机应用列表确实走只读派发，写类操作仍需确认", async t => {
  const h = await lab(t), capability = "pi.host.app";
  h.policy({ hostControl: true });
  const task = h.open("读取本机应用列表", [capability]);
  const tool = createSpecialistHostAppTool(() => true);
  assert("execute" in tool && typeof tool.authorization === "function");
  assert.equal(tool.authorization({ action: "list" }), "read");
  assert.notEqual(tool.authorization({ action: "activate", appName: "Notes fixture" }), "read");
  const dispatch = toolDispatcher(h.s, task.active, () => {}, async () => assert.fail("只读列表不应发审批"));
  const ctx = { ...task.ctx, toolWhitelist: [...task.ctx.toolWhitelist, capability] };
  const result = await dispatch(ctx, { ...tool, async execute(ctx, args) {
    return (await invokeHostApp(args, ctx.abortSignal, () => true, async () => assert.fail("列表不需确认"), "darwin",
      async () => "Fixture Editor, Fixture Viewer")).value;
  } }, { action: "list" });
  assert.deepEqual(result.value, { ok: true, apps: ["Fixture Editor", "Fixture Viewer"] });
  assert.deepEqual(h.s.getMissionTree(task.root.id).approvals, []);
});
