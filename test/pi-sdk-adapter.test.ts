import assert from "node:assert/strict";
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { openCompanyWithWriter } from "@pios/company";
import { acquireWriter, commandClient, runtimeFiles, toolFiles } from "@pios/platform";
import { createRuntime } from "@pios/runtime";
import { createPiDirectPerform, createPiSkillsAdapter, parseSkillBlock, PI_SDK_VERSION } from "@pios/pi-adapter";
import { skillRegistry } from "../packages/tools/src/index.ts";
import { startHost } from "../apps/desktop/host.ts";
import { RuntimeError } from "../packages/runtime/src/index.ts";
import { profile } from "./company-support.ts";
import { api, array, callTool, chatReply, configure, environment, event, model, obj, ok, selection, server, turn } from "./runtime-support.ts";
import { lab, poll } from "./tools-support.ts";
import { fixture } from "./support.ts";

const setup = { executive: profile("派司", selection()), allowedModels: [{ provider: "loop", model: "chat" }] };

function writeSkill(root: string, dirName: string, content: string) {
  const dir = join(root, "pi-skills", dirName);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), content);
}

test("Pi SDK 适配器版本固定 1.10.0；直连会话支持流式吐字、纯读并发与混合串行、终态即停且不暴露原生工具", async t => {
  assert.equal(PI_SDK_VERSION, "1.10.0");
  const received: Record<string, unknown>[] = [];
  let mode: "qa" | "multi" | "terminal" | "forbidden" = "qa";
  let turnIndex = 0;
  let secondTool = "skill.read";

  const mock = await server(t, (body, res) => {
    received.push(body);
    turnIndex++;
    if (mode === "qa") {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      event(res, { model: "echo", choices: [{ delta: { content: "你好，" }, finish_reason: null }] });
      event(res, { model: "echo", choices: [{ delta: { content: "派司已就绪。" }, finish_reason: "stop" }] });
      res.end("data: [DONE]\n\n");
      return;
    }
    if (mode === "multi") {
      if (turnIndex === 1) {
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        event(res, { model: "echo", choices: [{ delta: { tool_calls: [
          { index: 0, id: "c1", function: { name: "department__view", arguments: "{}" } },
          { index: 1, id: "c2", function: { name: secondTool.replaceAll(".", "__"), arguments: secondTool === "skill.read" ? '{"name":"alpha"}' : '{"path":"note.txt","content":"ok"}' } },
        ] }, finish_reason: "tool_calls" }] });
        res.end("data: [DONE]\n\n");
        return;
      }
      chatReply(res, "两步工具已按序汇总");
      return;
    }
    if (mode === "terminal") {
      assert.equal(turnIndex, 1, "Terminal tool reply must stop immediately with no extra LLM turn");
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      event(res, { model: "echo", choices: [{ delta: { tool_calls: [
        { index: 0, id: "t1", function: { name: "mission__open", arguments: "{}" } },
        { index: 1, id: "t2", function: { name: "department__view", arguments: "{}" } },
      ] }, finish_reason: "tool_calls" }] });
      res.end("data: [DONE]\n\n");
      return;
    }
    callTool(res, "bash", { command: "echo hi" }, "bad-tool");
  });

  const f = fixture(t);
  const writer = acquireWriter(f);
  const store = openCompanyWithWriter(writer);
  t.after(() => store.close());
  const runtime = createRuntime(store.instanceId, runtimeFiles(writer), undefined, undefined, {
    directPerform: createPiDirectPerform(),
  });
  await configure(runtime, api(mock.url, "openai", [model("chat")]));
  store.initializeCompany(setup);

  const runSession = (names: string[]) => {
    const m = store.submitMessage({ clientId: crypto.randomUUID(), content: "测试" });
    const run = store.startRun({ kind: "chat", messageId: m.id });
    const role = store.getRoleVersion(run.roleVersionId);
    return runtime.createRunSession({
      companyId: store.getCompany().id, run, role, tools: names,
      abortSignal: new AbortController().signal, oneShot: !names.length, ephemeral: false,
      assertLive: () => assert.equal(store.getRun(run.id).state, "running"),
    });
  };

  // 1) Streaming Q&A
  mode = "qa"; turnIndex = 0;
  const deltas: string[] = [];
  const qaOut = await runSession([]).execute({
    system: "系统", prompt: "打招呼", tools: [],
    async invoke() { return { value: {} }; },
    onDelta(chunk) { deltas.push(chunk); },
  });
  assert.equal(qaOut.text, "你好，派司已就绪。");
  assert.deepEqual(deltas, ["你好，", "派司已就绪。"]);
  assert.equal(qaOut.receipt.calls, 1);

  // 2) Pure reads overlap; a write serializes the entire batch. Both preserve provider order.
  mode = "multi";
  async function checkBatch(second: "skill.read" | "pi.write") {
    secondTool = second; turnIndex = 0; received.length = 0;
    let inFlight = 0, maxInFlight = 0;
    const order: string[] = [], finished: string[] = [];
    const names = ["department.view", second];
    const multiOut = await runSession(names).execute({
      system: "系统", prompt: "调用两个工具",
      tools: names.map(name => ({ name, description: name, inputSchema: { type: "object" } })),
      async invoke(_ctx, name) {
        maxInFlight = Math.max(maxInFlight, ++inFlight);
        order.push(name);
        await delay(name === second ? 1 : 40);
        finished.push(name);
        inFlight--;
        return { value: { tool: name, ok: true } };
      },
      onDelta() {},
    });
    assert.equal(multiOut.text, "两步工具已按序汇总");
    assert.equal(multiOut.receipt.calls, 2);
    assert.deepEqual(order, names);
    if (second === "skill.read") {
      assert(maxInFlight >= 2);
      assert.deepEqual(finished, [second, "department.view"]);
    } else {
      assert.equal(maxInFlight, 1);
      assert.deepEqual(finished, names);
    }
    const advertised = array(received[0]?.tools).map(item => String(obj(obj(item).function).name));
    assert.deepEqual(advertised.sort(), names.map(name => name.replaceAll(".", "__")).sort());
    const replies = array(received[1]?.messages).map(obj).filter(m => m.role === "tool");
    assert.deepEqual(replies.map(m => m.tool_call_id), ["c1", "c2"]);
  }
  await checkBatch("skill.read");
  await checkBatch("pi.write");

  // 3) Terminal tool immediately stops remaining calls and prevents extra model turns.
  mode = "terminal"; turnIndex = 0;
  const termCalled: string[] = [];
  const termOut = await runSession(["mission.open", "department.view"]).execute({
    system: "系统", prompt: "开项目",
    tools: [
      { name: "mission.open", description: "open", inputSchema: { type: "object" } },
      { name: "department.view", description: "view", inputSchema: { type: "object" } },
    ],
    async invoke(_ctx, name) {
      termCalled.push(name);
      return name === "mission.open" ? { value: { opened: true }, terminal: true } : { value: {} };
    },
    onDelta() {},
  });
  assert.equal(termOut.receipt.calls, 1);
  assert.deepEqual(termCalled, ["mission.open"]);

  // 4) Unlisted Pi built-in tool call from model is rejected with tool_denied.
  mode = "forbidden"; turnIndex = 0;
  await assert.rejects(runSession(["department.view"]).execute({
    system: "系统", prompt: "试探",
    tools: [{ name: "department.view", description: "view", inputSchema: { type: "object" } }],
    async invoke() { assert.fail("Forbidden tool must never invoke"); },
    onDelta() {},
  }), /tool_denied/);
  assert.equal(turnIndex, 2);
});

test("直聊误调目录外工具：整批不执行、逐 ID 回执，纠偏可直接回答或另起合法调用", async t => {
  const h = environment(t, { runtime: { directPerform: createPiDirectPerform() } });
  t.after(() => h.runtime.close());
  const requests: Record<string, unknown>[] = [];
  let useTool = false;
  const mock = await server(t, (body, res) => {
    requests.push(body);
    if (requests.length === 1) {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      event(res, { choices: [{ delta: { content: "错误批次的暂存文字", tool_calls: [
        { index: 0, id: "listed", function: { name: "department__view", arguments: "{}" } },
        { index: 1, id: "outside", function: { name: "pi__bash", arguments: "{}" } },
      ] }, finish_reason: "tool_calls" }] });
      res.end("data: [DONE]\n\n");
    } else if (requests.length === 2 && useTool) callTool(res, "department.view", {}, "fresh");
    else chatReply(res, "状态已核对");
  });
  await configure(h.runtime, api(mock.url, "openai-compatible"));
  for (useTool of [false, true]) {
    requests.length = 0;
    const { session, input } = turn(h, selection(), ["department.view"]);
    const called: string[] = [], chunks: string[] = [];
    const result = await session.execute({ ...input, onDelta(chunk) { chunks.push(chunk); },
      async invoke(_ctx, name) { called.push(name); assert.equal(requests.length, 2); return { value: {} }; } });
    assert.equal(result.text, "状态已核对");
    assert.equal(chunks.join(""), result.text);
    assert.deepEqual(called, useTool ? ["department.view"] : []);
    assert.equal(requests.length, useTool ? 3 : 2);
    const tail = array(requests[1]!.messages).slice(-3).map(obj);
    assert.equal(tail[0]!.role, "assistant");
    assert.deepEqual(array(tail[0]!.tool_calls).map(c => obj(c).id), ["listed", "outside"]);
    assert.deepEqual(tail.slice(1).map(m => [m.role, m.tool_call_id]), [["tool", "listed"], ["tool", "outside"]]);
    for (const m of tail.slice(1)) assert.equal(JSON.parse(String(m.content)).error, "tool_not_available");
  }
});

test("Pi SDK 和运行时工具防线：可纠正的错误继续，取消、失效、熔断、鉴权和传输错误仍中止", async t => {
  let requests = 0;
  let injected: RuntimeError | undefined;
  let replies: unknown[] = [];
  const url = (await server(t, (body, res) => {
    if (++requests === 1) return callTool(res, "department.view", {});
    replies = array(body.messages).map(obj).filter(m => m.role === "tool").map(m => JSON.parse(String(m.content)));
    return chatReply(res, "继续完成");
  })).url;
  const perform = createPiDirectPerform();
  const h = environment(t, { runtime: { directPerform(ctx, signal, io) {
    // Model a tool error that escapes the runtime dispatcher, e.g. argument validation before dispatch.
    return perform(ctx, signal, injected ? { ...io, async tool() { throw injected; } } : io);
  } } });
  t.after(() => h.runtime.close());
  await configure(h.runtime, api(url, "openai-compatible"));
  const newTurn = () => { requests = 0; replies = []; return turn(h, selection(), ["department.view"]); };
  const missing = new RuntimeError("unknown_channel", "not_found");
  const conflict = new RuntimeError("tool_target_changed", "conflict");
  for (const [adapterFallback, error] of [[false, missing], [true, missing], [true, conflict],
    [true, new RuntimeError("invalid_action")], [true, new RuntimeError("owner_required", "denied")]] as const) {
    const { session, input } = newTurn();
    injected = adapterFallback ? error : undefined;
    const result = await session.execute({ ...input, async invoke() { throw error; } });
    assert.equal(result.text, "继续完成");
    assert.equal(requests, 2);
    assert.deepEqual([obj(replies[0]).recoverable, obj(replies[0]).reason], [true, error.reason]);
  }
  for (const error of [new RuntimeError("tool_spin", "conflict"), new RuntimeError("tool_error_loop", "conflict"),
    new RuntimeError("stale_account", "conflict"), new RuntimeError("unauthorized", "unauthorized"),
    new RuntimeError("transport_failed", "transport_failed")]) {
    const { session, input } = newTurn();
    injected = error;
    await assert.rejects(session.execute(input), e => e === error);
    assert.equal(requests, 1);
  }
  injected = undefined;
  for (const mode of ["abort", "stale"] as const) {
    const { session, input, controller, run } = newTurn();
    const stop = new Error("cancelled fixture");
    await assert.rejects(session.execute({ ...input, async invoke() {
      if (mode === "abort") controller.abort(stop);
      else h.store.finishRun(run.id);
      throw missing;
    } }), e => mode === "abort" ? e === stop : e instanceof assert.AssertionError);
    assert.equal(requests, 1);
  }
});

test("经由 Pi AgentSession 完整宿主链路：5xx 有界重连、429/5xx 无损触发同渠道自动切号与冷却", async t => {
  const hitsByAuth = new Map<string, number>();
  let phase: "reconnect" | "failover-5xx" | "failover-429" = "reconnect";
  const mock = await server(t, (_body, res, req) => {
    const auth = String(req.headers.authorization ?? "");
    const count = (hitsByAuth.get(auth) ?? 0) + 1;
    hitsByAuth.set(auth, count);
    if (phase === "reconnect") {
      if (count <= 2) {
        res.writeHead(502, { "Content-Type": "application/json", "Retry-After": "1" });
        res.end(JSON.stringify({ message: "Upstream service temporarily unavailable", type: "upstream_error" }));
        return;
      }
      chatReply(res, "重连恢复");
      return;
    }
    if (phase === "failover-5xx") {
      if (auth === "Bearer secret-a") {
        res.writeHead(502, { "Content-Type": "application/json", "Retry-After": "1" });
        res.end(JSON.stringify({ message: "Upstream service temporarily unavailable", type: "upstream_error" }));
        return;
      }
      chatReply(res, "切号B成功");
      return;
    }
    if (auth === "Bearer secret-b") {
      res.writeHead(429, { "Content-Type": "application/json", "Retry-After": "30" });
      res.end(JSON.stringify({ error: { message: "rate_limit_exceeded" } }));
      return;
    }
    chatReply(res, "切号C成功");
  });

  const f = fixture(t);
  const host = await startHost(f);
  t.after(async () => { await host.close(); });
  const call = commandClient(host.bootstrap);

  const ch = ok(await call({ kind: "channel.put", channel: api(mock.url), expectedRevision: 0 }));
  const a1 = ok(await call({ kind: "account.put", expectedRevision: ch.revision,
    account: { channel: "loop", id: "acc-a", auth: "api_key", proxyId: null }, secret: "secret-a" }));
  const a2 = ok(await call({ kind: "account.put", expectedRevision: a1.revision,
    account: { channel: "loop", id: "acc-b", auth: "api_key", proxyId: null }, secret: "secret-b" }));
  const a3 = ok(await call({ kind: "account.put", expectedRevision: a2.revision,
    account: { channel: "loop", id: "acc-c", auth: "api_key", proxyId: null }, secret: "secret-c" }));
  const switched = ok(await call({ kind: "account.select", expectedRevision: a3.revision, channel: "loop", accountId: "acc-a", drain: "wait" }));
  ok(await call({ kind: "channel.failover.set", expectedRevision: switched.revision, channel: "loop", autoFailover: true }));
  ok(await call({ kind: "company.initialize", setup }));

  // 1) Bounded 502 reconnect (2 failures then 200 on acc-a)
  phase = "reconnect";
  const m1 = ok(await call({ kind: "message.submit", message: { clientId: "m1", content: "测试重连" } }));
  const r1 = await poll(async () => ok(await call({ kind: "message.result", messageId: m1.id })).outputs[0]);
  assert.equal(r1.text, "重连恢复");
  assert.equal(hitsByAuth.get("Bearer secret-a"), 3);

  // 2) Exhausted 502 on acc-a propagates RuntimeError out of Pi AgentSession -> cools down acc-a -> switches to acc-b
  phase = "failover-5xx"; hitsByAuth.clear();
  const m2 = ok(await call({ kind: "message.submit", message: { clientId: "m2", content: "测试5xx切号" } }));
  const r2 = await poll(async () => ok(await call({ kind: "message.result", messageId: m2.id })).outputs[0], 8_000);
  assert.equal(r2.text, "切号B成功");
  assert.equal(hitsByAuth.get("Bearer secret-a"), 5); // 1 initial + 4 retries
  assert.equal(hitsByAuth.get("Bearer secret-b"), 1);
  const viewAfter5xx = ok(await call({ kind: "runtime.view" }));
  const accA = viewAfter5xx.accounts.find(a => a.id === "acc-a");
  assert.equal(accA?.cooldownReason, "upstream_unavailable");
  assert(typeof accA?.cooldownUntil === "number" && accA.cooldownUntil > Date.now());

  // 3) 429 rate_limited on acc-b propagates losslessly -> cools down acc-b -> switches to acc-c
  phase = "failover-429"; hitsByAuth.clear();
  const m3 = ok(await call({ kind: "message.submit", message: { clientId: "m3", content: "测试429切号" } }));
  const r3 = await poll(async () => ok(await call({ kind: "message.result", messageId: m3.id })).outputs[0]);
  assert.equal(r3.text, "切号C成功");
  assert.equal(hitsByAuth.get("Bearer secret-b"), 1); // with a healthy backup, 429 does not retry in place
  assert.equal(hitsByAuth.get("Bearer secret-c"), 1);
  const viewAfter429 = ok(await call({ kind: "runtime.view" }));
  assert.equal(viewAfter429.accounts.find(a => a.id === "acc-b")?.cooldownReason, "rate_limited");
});

test("Agent Skills 目录隔离加载、冲突诊断、disable-model-invocation 与旧纯文本兼容；绝不读取或创建 ~/.pi", async t => {
  const f = fixture(t);
  // Seed poisoned skills under fake HOME/.pi and HOME/.agents to prove strict isolation.
  const fakeHome = join(f.testBase, "isolated-home");
  mkdirSync(join(fakeHome, ".pi", "agent", "skills", "poison-pi"), { recursive: true });
  writeFileSync(join(fakeHome, ".pi", "agent", "skills", "poison-pi", "SKILL.md"),
    "---\nname: poison-pi\ndescription: Must never be loaded\n---\n\nPoison");
  mkdirSync(join(fakeHome, ".agents", "skills", "poison-agents"), { recursive: true });
  writeFileSync(join(fakeHome, ".agents", "skills", "poison-agents", "SKILL.md"),
    "---\nname: poison-agents\ndescription: Must never be loaded\n---\n\nPoison");

  const outsideSecret = join(f.testBase, "outside.md");
  writeFileSync(outsideSecret, "---\nname: evil-link\ndescription: Outside symlink\n---\n\nEscaped!");

  const prevHome = process.env.HOME;
  process.env.HOME = fakeHome;
  t.after(() => { process.env.HOME = prevHome; });

  const writer = acquireWriter(f);
  t.after(() => writer.close());
  const reg = skillRegistry(toolFiles(writer));
  const adapter = createPiSkillsAdapter(writer, reg);

  // Empty state does not create pi-skills directory on read.
  assert.equal(existsSync(join(f.root, "pi-skills")), false);
  assert.deepEqual(adapter.catalog().skills, []);
  assert.equal(adapter.promptSection(), "");

  // Populate isolated pi-skills directory (normal, disable-model-invocation, shadowed, symlink escape).
  writeSkill(f.root, "research-brief", [
    "---",
    "name: research-brief",
    "description: Summarize verified facts with citations.",
    "---",
    "",
    "# Research Brief",
    "Always verify dates first.",
  ].join("\n"));
  writeSkill(f.root, "manual-only", [
    "---",
    "name: manual-only",
    "description: Manual workflow only.",
    "disable-model-invocation: true",
    "---",
    "",
    "Run checklist step 1 to 3.",
  ].join("\n"));
  writeSkill(f.root, "shadowed", [
    "---",
    "name: shadowed",
    "description: Directory version should be shadowed.",
    "---",
    "",
    "Directory body",
  ].join("\n"));
  mkdirSync(join(f.root, "pi-skills", "evil-link"), { recursive: true });
  symlinkSync(outsideSecret, join(f.root, "pi-skills", "evil-link", "SKILL.md"));

  // Publish versioned registry skills: one frontmatter skill shadowing dir, one legacy plain-text skill.
  reg.publish("shadowed", "---\nname: shadowed\ndescription: Registry wins.\n---\n\nRegistry body", 0);
  reg.publish("legacy-plain", "旧版纯文本说明，无 YAML frontmatter", 0);

  const cat = adapter.catalog();
  const names = cat.skills.map(s => s.name);
  assert.deepEqual(names, ["legacy-plain", "manual-only", "research-brief", "shadowed"]);
  assert(!names.includes("poison-pi") && !names.includes("poison-agents") && !names.includes("evil-link"));
  assert.equal(cat.skills.find(s => s.name === "shadowed")?.source, "registry");
  assert.equal(cat.skills.find(s => s.name === "research-brief")?.source, "directory");
  assert.equal(cat.skills.find(s => s.name === "manual-only")?.disableModelInvocation, true);
  assert(cat.diagnostics.some(d => d.type === "collision" && d.message.includes("shadowed")));

  // <available_skills> XML includes only frontmatter skills without disable-model-invocation.
  const xml = adapter.promptSection();
  assert(xml.includes("<available_skills>"));
  assert(xml.includes("<name>research-brief</name>"));
  assert(xml.includes("<name>shadowed</name>"));
  assert(!xml.includes("manual-only"));
  assert(!xml.includes("legacy-plain"));
  assert(!xml.includes("poison-pi") && !xml.includes("poison-agents") && !xml.includes("evil-link"));

  // /skill:<name> works even for disable-model-invocation and legacy-plain, and round-trips via official parseSkillBlock.
  const expanded = adapter.expandSlashSkill("/skill:manual-only 请重点核对第三段");
  const parsed = parseSkillBlock(expanded);
  assert(parsed, "Expanded /skill block must parse via official Pi parseSkillBlock");
  assert.equal(parsed.name, "manual-only");
  assert.equal(parsed.content, "Run checklist step 1 to 3.");
  assert.equal(parsed.userMessage, "请重点核对第三段");

  assert.equal(adapter.readSkill("research-brief").body, "# Research Brief\nAlways verify dates first.");
  assert.equal(adapter.readSkill("shadowed").body, "Registry body");
  assert.equal(adapter.readSkill("legacy-plain").body, "旧版纯文本说明，无 YAML frontmatter");
  for (const bad of ["../escape", "UPPER", "a--b", "bad-", ""]) {
    assert.throws(() => adapter.readSkill(bad), /invalid_skill/);
  }
  assert.throws(() => adapter.readSkill("evil-link"), /skill_not_found/);
  assert.throws(() => adapter.readSkill("missing-skill"), /skill_not_found/);
});

test("端到端宿主：/skill 展开、临时对话跳过、派司与员工只读 skill.read、skills.import 与零 ~/.pi 落盘", async t => {
  const captured: Record<string, unknown>[] = [];
  let callSkillRead = false;
  let readStep = 0;

  const mock = await server(t, (body, res) => {
    captured.push(body);
    if (callSkillRead) {
      readStep++;
      if (readStep === 1) {
        callTool(res, "skill.read", { name: "cite-check" }, "sr1");
        return;
      }
      const msgs = array(body.messages).map(obj);
      const toolMsg = msgs.find(m => m.role === "tool");
      const payload = obj(JSON.parse(String(toolMsg?.content ?? "{}")));
      chatReply(res, "读到技能:" + String(payload.body));
      return;
    }
    chatReply(res, "已收到");
  });

  const f = fixture(t);
  const cleanHome = join(f.testBase, "clean-home");
  mkdirSync(cleanHome, { recursive: true });
  const prevHome = process.env.HOME;
  process.env.HOME = cleanHome;
  t.after(() => { process.env.HOME = prevHome; });

  const host = await startHost(f);
  t.after(async () => { await host.close(); });
  const call = commandClient(host.bootstrap);

  // Import SKILL.md v1, re-import v2, optimistic lock conflict, auto-frontmatter with id, invalid rejections.
  const importedV1 = ok(await call({
    kind: "skills.import",
    content: "---\nname: cite-check\ndescription: Verify citations before answering.\n---\n\n先核对原文出处。",
  }));
  assert.equal(importedV1.name, "cite-check");
  assert.equal(importedV1.skill.version, 1);
  assert.equal(importedV1.description, "Verify citations before answering.");

  const importedV2 = ok(await call({
    kind: "skills.import",
    content: "---\nname: cite-check\ndescription: Verify citations v2.\n---\n\n核对原文出处与日期。",
  }));
  assert.equal(importedV2.skill.version, 2);
  assert.deepEqual(await call({
    kind: "skills.import",
    expectedVersion: 1,
    content: "---\nname: cite-check\ndescription: Stale.\n---\n\n旧版本",
  }), { ok: false, code: "conflict" });

  // Plain markdown import with explicit id auto-synthesizes YAML frontmatter.
  const autoFm = ok(await call({
    kind: "skills.import",
    id: "quick-note",
    content: "# 快速纪要\n按三条结论输出。",
  }));
  assert.equal(autoFm.name, "quick-note");
  assert.equal(autoFm.description, "快速纪要");
  assert(autoFm.skill.body.startsWith("---\nname: quick-note\n"));

  // Invalid imports rejected cleanly with bad_request.
  for (const bad of [
    { content: "---\nname: no-desc\n---\n\nBody" },
    { content: "纯正文缺少id" },
    { id: "other-id", content: "---\nname: cite-check\ndescription: Mismatch\n---\n\nBody" },
    { id: "../evil", content: "正文" },
    { id: "BadCase", content: "正文" },
    { id: "too-big", content: "x".repeat(33_000) },
  ]) {
    assert.deepEqual(await call({ kind: "skills.import", ...bad }), { ok: false, code: "bad_request" });
  }

  // skills.list retains 100% exact legacy shape; skills.catalog exposes full PiSkillCatalog.
  const list = ok(await call({ kind: "skills.list" }));
  const citeItem = list.find(s => s.id === "cite-check");
  assert.deepEqual(Object.keys(citeItem ?? {}).sort(), ["body", "id", "preview", "ref", "sha256", "totalVersions", "version"]);
  const cat = ok(await call({ kind: "skills.catalog" }));
  assert.deepEqual(cat.skills.map(s => s.name), ["cite-check", "quick-note"]);

  // Add directory manual-only skill for slash expansion test.
  writeSkill(f.root, "manual-check", "---\nname: manual-check\ndescription: Manual only.\ndisable-model-invocation: true\n---\n\n逐条核验。");

  const ch = ok(await call({ kind: "channel.put", channel: api(mock.url), expectedRevision: 0 }));
  ok(await call({ kind: "account.put", expectedRevision: ch.revision,
    account: { channel: "loop", id: "main", auth: "api_key", proxyId: null }, secret: "offline-key" }));
  ok(await call({ kind: "company.initialize", setup }));

  // 1) Non-temporary chat with /skill:<name>: XML injected + slash expanded.
  const m1 = ok(await call({ kind: "message.submit", message: { clientId: "slash1", content: "/skill:manual-check 检查附件" } }));
  await poll(async () => ok(await call({ kind: "message.result", messageId: m1.id })).outputs[0]);
  const req1Msgs = array(captured[0]?.messages).map(obj);
  const sys1 = String(req1Msgs[0]?.content ?? "");
  const usr1 = obj(JSON.parse(String(req1Msgs[1]?.content ?? "{}")));
  assert(sys1.includes("<available_skills>"));
  assert(sys1.includes("<name>cite-check</name>") && sys1.includes("<name>quick-note</name>"));
  assert(!sys1.includes("manual-check"));
  const parsedSlash = parseSkillBlock(String(usr1.request));
  assert(parsedSlash && parsedSlash.name === "manual-check" && parsedSlash.userMessage === "检查附件");

  // 2) Ephemeral chat: skips both <available_skills> XML and /skill:<name> expansion.
  captured.length = 0;
  const m2 = ok(await call({ kind: "message.submit", message: {
    clientId: "ephemeral1", content: "/skill:cite-check 临时提问", ephemeral: true,
  } }));
  await poll(async () => ok(await call({ kind: "message.result", messageId: m2.id })).outputs[0]);
  const req2Msgs = array(captured[0]?.messages).map(obj);
  assert(!String(req2Msgs[0]?.content ?? "").includes("<available_skills>"));
  assert.equal(obj(JSON.parse(String(req2Msgs[1]?.content ?? "{}"))).request, "/skill:cite-check 临时提问");

  // 3) Executive ("派司") invokes read-only skill.read with zero approval cards.
  captured.length = 0; callSkillRead = true; readStep = 0;
  const m3 = ok(await call({ kind: "message.submit", message: { clientId: "exec-read", content: "读取核验技能" } }));
  const r3 = await poll(async () => ok(await call({ kind: "message.result", messageId: m3.id })).outputs[0]);
  assert.equal(r3.text, "读到技能:核对原文出处与日期。");
  assert.equal(ok(await call({ kind: "console.snapshot" })).waiting.length, 0);

  // 4) Strict physical isolation: clean HOME never gets ~/.pi or ~/.agents created.
  assert.equal(existsSync(join(cleanHome, ".pi")), false);
  assert.equal(existsSync(join(cleanHome, ".agents")), false);
});

test("小组执行成员可通过网关只读调用 skill.read，不产生审批卡且拒绝非法名", async t => {
  const h = await lab(t);
  h.kit.skills.publish("spec-guide", "---\nname: spec-guide\ndescription: Spec checklist.\n---\n\n逐条核对规格。", 0);
  const piSkills = createPiSkillsAdapter({ root: h.f.root }, h.kit.skills);
  const w = h.open("技能核对", []);
  assert(w.names.includes("skill.read"));
  // Build a gateway with piSkills attached for the specialist run.
  const { createGateway } = await import("../apps/desktop/gateway.ts");
  const { definitions, installedTools } = await import("../apps/desktop/tool-definitions.ts");
  const manifest = installedTools(h.kit.catalog());
  const gw = createGateway(h.s, h.runtime, w.active, new Map(), definitions(w.names, manifest), manifest, piSkills);
  const reply = await gw.invoke(w.ctx, "skill.read", { name: "spec-guide" });
  const doc = obj(reply.value);
  assert.equal(doc.name, "spec-guide");
  assert.equal(doc.body, "逐条核对规格。");
  assert.equal(h.s.getConsoleSnapshot().waiting.length, 0);
  await assert.rejects(gw.invoke(w.ctx, "skill.read", { name: "../secret" }), /invalid_skill/);
  await assert.rejects(gw.invoke(w.ctx, "skill.read", { name: "nonexistent" }), /skill_not_found/);
});
