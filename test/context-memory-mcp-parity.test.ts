import { mountSource } from "./runtime-resilience-transport-cases.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { normalizeMemoryText, type MemoryView, type SegmentId } from "@pios/contracts";
import { learningPolicy, type SemanticAdapter, type SemanticCandidate } from "@pios/learning";
import { createPiMcpHub } from "../packages/pi-adapter/src/mcp-hub.ts";
import { createPiSessionStore } from "../packages/pi-adapter/src/session-store.ts";
import { createPiWorkspaceConfig } from "../packages/pi-adapter/src/workspace-config.ts";
import { briefing } from "../apps/desktop/brief.ts";
import { createChatApprovals } from "../apps/desktop/chat-approvals.ts";
import { createChatTools } from "../apps/desktop/chat-tools.ts";
import { autoRecallMemory, createTurnHandoff, type RecalledMemoryNote } from "../apps/desktop/context-memory.ts";
import { createLearning } from "../apps/desktop/learning.ts";
import { createCompanyOrchestrator } from "../apps/desktop/orchestrator.ts";
import { createStream } from "../apps/desktop/stream.ts";
import { traceToolInvoke } from "../apps/desktop/tool-trace.ts";
import { first, profile } from "./company-support.ts";
import { api, array, callTool, chatReply, configure, environment, model, obj, selection, server, until, type Json } from "./runtime-support.ts";

const userPick = selection();
const initialize = (store: ReturnType<typeof environment>["store"]) =>
  store.initializeCompany({ executive: profile("Front", userPick), allowedModels: [userPick] });

test("front and brain keep separate persisted conversations and exchange only same-segment summaries", async t => {
  const prompts: string[] = [];
  const upstream = await server(t, (body, res) => {
    prompts.push(JSON.stringify(body));
    chatReply(res, `answer-for-request-${prompts.length}`);
  });
  const { store, runtime, writer } = environment(t);
  await configure(runtime, api(upstream.url));
  initialize(store);
  const sessions = createPiSessionStore(writer);
  const host = createCompanyOrchestrator(store, runtime, [], undefined, undefined, undefined, { sessions });
  try {
    const front = host.submitMessage({ clientId: "parity-front-1", content: "FRONT_FIRST_MARKER" });
    await host.whenIdle();
    async function follow(clientId: string, content: string, chatLane: "front" | "brain") {
      const chat = host.submitMessage({ clientId, content, chatLane, segmentId: front.segmentId });
      await host.whenIdle();
      assert.equal(first(store.getMessageResult(chat.id).runs).state, "succeeded");
    }
    await follow("parity-brain-1", "BRAIN_FIRST_MARKER", "brain");
    await follow("parity-brain-2", "BRAIN_SECOND_MARKER", "brain");
    await follow("parity-front-2", "FRONT_SECOND_MARKER", "front");
    assert.equal(prompts.length, 4);
    const messages = (index: number) => array(obj(JSON.parse(prompts[index]!)).messages).map(obj);
    const brainMessages = messages(2), frontMessages = messages(3);
    assert.deepEqual(brainMessages.slice(1, -1), [
      { role: "user", content: "BRAIN_FIRST_MARKER" }, { role: "assistant", content: "answer-for-request-2" },
    ]);
    assert.deepEqual(frontMessages.slice(1, -1), [
      { role: "user", content: "FRONT_FIRST_MARKER" }, { role: "assistant", content: "answer-for-request-1" },
    ]);
    const brain = obj(JSON.parse(String(brainMessages.at(-1)?.content)));
    const frontAgain = obj(JSON.parse(String(frontMessages.at(-1)?.content)));
    assert(!Object.hasOwn(brain, "conversationHistory") && !Object.hasOwn(frontAgain, "conversationHistory"));
    const frontContext = obj(brain.otherLaneContext), brainContext = obj(frontAgain.otherLaneContext);
    assert.equal(frontContext.lane, "front");
    assert.deepEqual(frontContext.turns, [{ question: "FRONT_FIRST_MARKER", answer: "answer-for-request-1", attachments: [] }]);
    assert.equal(brainContext.lane, "brain");
    assert.deepEqual(brainContext.turns, [
      { question: "BRAIN_FIRST_MARKER", answer: "answer-for-request-2", attachments: [] },
      { question: "BRAIN_SECOND_MARKER", answer: "answer-for-request-3", attachments: [] },
    ]);
    assert.match(createPiSessionStore(writer).historySummary(`brain-${front.segmentId}` as SegmentId), /BRAIN_SECOND_MARKER/);
    assert.deepEqual(sessions.list().map(row => row.id), [front.segmentId]);
  } finally { await host.close(); }
});

test("memory recall is bounded and best effort, changes only the user payload, and turn history keeps safe action summaries", async t => {
  const { store, runtime, writer } = environment(t);
  initialize(store);
  const message = store.submitMessage({ clientId: "recall-main", content: "请继续处理这个项目" });
  const run = store.startRun({ kind: "chat", messageId: message.id });
  const role = store.getRoleVersion(run.roleVersionId);
  const sessions = createPiSessionStore(writer);
  const signal = new AbortController().signal;
  type Search = Parameters<typeof autoRecallMemory>[0]["search"];
  type Hit = Awaited<ReturnType<Search>>[number];
  let requested = 0;
  const learning = { async search(query, searchSignal, options) {
    ++requested;
    assert.equal(query.runId, run.id);
    assert.equal(query.query, message.content);
    assert.equal(query.limit, 6);
    assert.equal(searchSignal?.aborted, false);
    assert.equal(options?.localOnly, true);
    return Array.from({ length: 9 }, () => ({ title: "相关记忆", content: "token=recall-fixture-secret " + "长".repeat(350),
      scope: { layer: "company" } }) as Hit);
  } } satisfies { search: Search };
  const recalled = await autoRecallMemory(learning, run, message, signal);
  assert.equal(requested, 1);
  assert.equal(recalled.length, 6);
  assert(Object.isFrozen(recalled));
  assert(recalled.every(note => note.content.length <= 260));
  assert(recalled.reduce((n, note) => n + note.content.length + note.title.length + note.scope.length, 0) <= 1800);
  assert.doesNotMatch(JSON.stringify(recalled), /recall-fixture-secret/);
  assert.deepEqual(await autoRecallMemory(learning, run, { ...message, ephemeral: true }, signal), []);
  assert.deepEqual(await autoRecallMemory(learning, run, { ...message, content: "  单  " }, signal), []);
  assert.equal(requested, 1);

  const brief = (recalledMemories?: readonly RecalledMemoryNote[]) => briefing(store, run, role, [], runtime, [], undefined,
    undefined, undefined, { piSessions: sessions, ...(recalledMemories ? { recalledMemories } : {}) });
  const bare = brief(), enriched = brief(recalled);
  assert.equal(enriched.system, bare.system);
  assert.doesNotMatch(bare.prompt, /相关记忆/);
  assert.match(enriched.prompt, /recalledMemoriesNotice/);
  assert.match(enriched.prompt, /相关记忆/);
  assert.doesNotMatch(enriched.prompt, /recall-fixture-secret/);
  assert.deepEqual(await autoRecallMemory({ search: async () => { throw Error("not ready"); } }, run, message, signal), []);
  const keepAlive = setTimeout(() => {}, 4_000);
  try {
    let timed: AbortSignal | undefined;
    const started = performance.now();
    assert.deepEqual(await autoRecallMemory({ search: (_query, s) => {
      timed = s;
      return new Promise(() => {});
    } }, run, message, signal), []);
    assert(timed?.aborted);
    const elapsed = performance.now() - started;
    assert(elapsed >= 2_600 && elapsed < 3_600);
    const controller = new AbortController();
    const cancelled = autoRecallMemory({ search: () => new Promise(() => {}) }, run, message, controller.signal);
    controller.abort();
    assert.deepEqual(await cancelled, []);
  } finally { clearTimeout(keepAlive); }

  const handoff = createTurnHandoff(createStream("parity-handoff"));
  await traceToolInvoke(handoff, run, role.title, message.segmentId, "pi.edit", {
    path: "src/example.ts", oldText: "OLD_PRIVATE_MARKER", newText: "NEW_PRIVATE_MARKER",
  }, async () => ({ value: { text: "FILE_PRIVATE_MARKER" } }));
  await traceToolInvoke(handoff, run, role.title, message.segmentId, "pi.bash", { command: "npm test" },
    async () => ({ value: { ok: false, reason: "test_failed" } }));
  const historyText = handoff.text("Done.");
  sessions.recordTurn(message.segmentId, message.content, historyText, { appendJsonl: true });
  const replay = brief();
  const previous = replay.priorTurns?.at(-1);
  assert.equal(previous?.role, "assistant");
  const history = previous!.text;
  assert.doesNotMatch(replay.prompt, /本轮操作记录/);
  assert.match(history, /本轮操作记录/);
  assert.match(history, /pi\.edit.*src\/example\.ts.*✓/);
  assert.match(history, /pi\.bash.*npm test.*✗/);
  assert.doesNotMatch(history, /(?:OLD|NEW|FILE)_PRIVATE_MARKER/);
  assert(historyText.split("\n\n").at(-1)!.length <= 360);
  await delay(0);
});

test("autoRecallMemory skips remote semantic adapters, uses ready local adapters, and clamps long or punctuation queries", async t => {
  const { store } = environment(t);
  initialize(store);
  const ledger = store.learning(learningPolicy);
  const addRule = (content: string) => first(ledger.changeRule({
    kind: "rule.put",
    expectedRulesEpoch: store.getCompany().rulesEpoch,
    companyKind: "rule",
    title: "交付格式",
    content,
  }).book.rules);
  const semanticRule = addRule("每周五发布前必须核对版本号与变更清单");
  const lexicalRule = addRule("部署前检查回滚脚本与监控告警");
  const longPrefix = "核对版本号 ";
  const longRule = addRule(longPrefix + "说明".repeat(130));
  const toCandidate = (entry: MemoryView): SemanticCandidate => ({
    sourceMemoryId: entry.id,
    version: entry.version,
    content: entry.content,
    normalizedDigest: createHash("sha256").update(normalizeMemoryText(entry.content)).digest("hex"),
  });
  const msg = store.submitMessage({ clientId: "real-recall-main", content: "检查回滚脚本" });
  const run = store.startRun({ kind: "chat", messageId: msg.id });
  const signal = new AbortController().signal;

  const remoteCalls: Array<Readonly<{ namespace: string; query: string }>> = [];
  const remoteAdapter: SemanticAdapter = {
    async recall({ namespace, query }) {
      remoteCalls.push({ namespace, query });
      return [toCandidate(semanticRule)];
    },
  };
  const remoteLearning = createLearning(store, remoteAdapter);
  const autoRemote = await autoRecallMemory(remoteLearning, run, msg, signal);
  assert.equal(remoteCalls.length, 0);
  assert.deepEqual(autoRemote.map(note => note.content), [lexicalRule.content]);

  const explicitRemote = await remoteLearning.search({ kind: "memory.search", query: "无字面匹配的语义词", limit: 6 }, signal);
  assert.equal(remoteCalls.length, 2);
  assert(remoteCalls.every(call => call.query === "无字面匹配的语义词"));
  assert.equal(explicitRemote[0]?.id, semanticRule.id);

  const localCalls: Array<Readonly<{ namespace: string; query: string }>> = [];
  let localReady = true;
  const localAdapter: SemanticAdapter = {
    isLocal: () => localReady,
    async recall({ namespace, query }) {
      localCalls.push({ namespace, query });
      return query.includes("核对版本号")
        ? [toCandidate(semanticRule)]
        : [toCandidate(semanticRule), toCandidate(lexicalRule)];
    },
  };
  const localLearning = createLearning(store, localAdapter);
  const autoLocal = await autoRecallMemory(localLearning, run, { ...msg, content: "无字面匹配的语义提问" }, signal);
  assert.equal(localCalls.length, 2);
  assert(localCalls.every(call => call.query === "无字面匹配的语义提问"));
  assert.deepEqual(autoLocal.map(note => note.content), [semanticRule.content, lexicalRule.content]);

  localReady = false;
  const autoLocalDown = await autoRecallMemory(localLearning, run, msg, signal);
  assert.equal(localCalls.length, 2);
  assert.deepEqual(autoLocalDown.map(note => note.content), [lexicalRule.content]);
  localReady = true;

  const longMessage = longPrefix + "说明".repeat(250);
  assert(longMessage.length > 256);
  await assert.rejects(() => remoteLearning.search({ kind: "memory.search", query: longMessage, runId: run.id }, signal),
    { code: "bad_request" });
  const autoLongLocal = await autoRecallMemory(localLearning, run, { ...msg, content: longMessage }, signal);
  const longCalls = localCalls.slice(2);
  assert.equal(longCalls.length, 2);
  assert(longCalls.every(call => call.query.length === 240 && call.query.startsWith(longPrefix)));
  assert.deepEqual(autoLongLocal.map(note => note.content), [semanticRule.content, longRule.content.slice(0, 260)]);
  const autoLongRemote = await autoRecallMemory(remoteLearning, run, { ...msg, content: longMessage }, signal);
  assert.equal(remoteCalls.length, 2);
  assert.deepEqual(autoLongRemote.map(note => note.content), [longRule.content.slice(0, 260), semanticRule.content]);
  const autoNul = await autoRecallMemory(remoteLearning, run, { ...msg, content: "检查\0回滚脚本" }, signal);
  assert.equal(remoteCalls.length, 2);
  assert.deepEqual(autoNul.map(note => note.content), [lexicalRule.content]);

  const callsBeforePunct = localCalls.length;
  assert.deepEqual(await autoRecallMemory(localLearning, run, { ...msg, content: "???" }, signal), []);
  assert.deepEqual(await autoRecallMemory(remoteLearning, run, { ...msg, content: "???...!!!" }, signal), []);
  assert.equal(localCalls.length, callsBeforePunct);
  assert.equal(remoteCalls.length, 2);
});

const acpFixture = String.raw`
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
const [observer, useMcp] = process.argv.slice(1);
const send = (id, result) => console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
let bridge, opened, nextRpcId = 0;
async function post(url, payload, headers = {}) {
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(payload) });
  if (!res.ok) throw Error("fixture request failed: " + res.status);
  return res.json();
}
async function mcp(method, params = {}) {
  const row = await post(bridge.url, { jsonrpc: "2.0", id: ++nextRpcId, method, params }, { Authorization: bridge.headers[0].value });
  if (row.error || row.result?.isError) throw Error("fixture MCP request failed: " + method);
  return row.result;
}
for await (const line of createInterface({ input: process.stdin })) {
  const { method, id, params } = JSON.parse(line);
  if (id === undefined) continue;
  switch (method) {
    case "initialize": send(id, { protocolVersion: 1, agentCapabilities: { loadSession: true,
      mcpCapabilities: { http: true }, _meta: { antigravity: { systemPrompt: { append: true } } } } }); break;
    case "session/new":
    case "session/load":
      await (${mountSource})(params.mcpServers[0]);
      bridge = params.mcpServers[0];
      opened = method;
      send(id, { sessionId: params.sessionId ?? randomUUID(),
        configOptions: [{ id: "model", category: "model", currentValue: "chat", options: [{ value: "chat" }] }] });
      break;
    case "session/set_model": send(id, {}); break;
    case "session/prompt": {
      const prompt = params.prompt[0].text;
      let result;
      if (useMcp === "mcp") {
        const { tools } = await mcp("tools/list");
        const list = tools.find(tool => tool.name === "pi__mcp__list");
        const call = tools.find(tool => tool.name === "pi__mcp__call");
        if (!list || !call) throw Error("private MCP tools not advertised to ACP");
        const listed = await mcp("tools/call", { name: list.name, arguments: {} });
        const invoke = (serverId, toolName, args) => mcp("tools/call", { name: call.name,
          arguments: { serverId, toolName, argumentsJson: JSON.stringify(args) } });
        const echo = await invoke("private-fixture", "echo", { label: "sample" });
        result = { listed, echo };
        if (prompt.includes("FULL_ACCESS_MARKER")) {
          result.outbound = await invoke("private-fixture", "external_action", {});
          result.disabled = await invoke("disabled-fixture", "echo", {});
        }
      }
      await post(observer + "/observe", { opened, sessionId: params.sessionId, prompt, result });
      console.log(JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { sessionId: params.sessionId,
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "CLI_FIXTURE_ANSWER" } } } }));
      send(id, { stopReason: "end_turn", modelId: "chat" });
      break;
    }
    default: console.log(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32601, message: "fixture: unknown method" } }));
  }
}
`;

const cliChannel = { id: "loop", kind: "antigravity" as const, models: [model("chat", { requiresIsolatedHome: true })] };
const mockAcp = (url: string, mode = "") => ({ file: process.execPath, args: ["--input-type=module", "-e", acpFixture, url, mode] });

function chatFixture(h: ReturnType<typeof environment>, extras: Parameters<typeof createCompanyOrchestrator>[6] = {}) {
  const sessions = createPiSessionStore(h.writer);
  const host = createCompanyOrchestrator(h.store, h.runtime, [], undefined, undefined, undefined, { ...extras, sessions });
  let segmentId: SegmentId | undefined;
  return { host, async ask(content: string) {
    const msg = host.submitMessage({ clientId: crypto.randomUUID(), content, ...(segmentId ? { segmentId } : {}) });
    segmentId = msg.segmentId;
    await host.whenIdle();
    assert.equal(first(h.store.getMessageResult(msg.id).runs).state, "succeeded");
  } };
}

test("CLI keeps native continuation only across consecutive turns on the same engine and account", async t => {
  const observations: Json[] = [];
  let apiTurns = 0;
  const upstream = await server(t, (body, res, req) => {
    if (req.url === "/observe") { observations.push(body); res.end("{}"); return; }
    if (++apiTurns === 1) {
      assert.match(JSON.stringify(body), /FIRST_CLI_MARKER/);
      assert.match(JSON.stringify(body), /SECOND_CLI_MARKER/);
      callTool(res, "pi.ls", { path: "." });
    } else chatReply(res, "API_MIDDLE_ANSWER");
  });
  const h = environment(t, { signedInCli: true, program: () => mockAcp(upstream.url) });
  const apiPick = selection({ provider: "loop-api" });
  await configure(h.runtime, cliChannel);
  await configure(h.runtime, { ...api(upstream.url), id: apiPick.provider });
  await h.runtime.change({ kind: "account.put", expectedRevision: h.runtime.view().revision,
    account: { channel: "loop", id: "two", auth: "google_official", proxyId: null } });
  const selectAccount = (accountId: string) => h.runtime.change({ kind: "account.select", expectedRevision: h.runtime.view().revision,
    channel: "loop", accountId, drain: "wait" });
  await selectAccount("one");
  const { store, writer } = h;
  store.initializeCompany({ executive: profile("Front", userPick), allowedModels: [userPick, apiPick] });
  const selectEngine = (pick: typeof userPick) => store.configureExecutive(pick, store.getRole(store.getCompany().executiveRoleId).rev);
  const tools = createChatTools(writer.root, store, createPiWorkspaceConfig(writer), createChatApprovals(store, () => {}), createLearning(store), {});
  const { host, ask } = chatFixture(h, { chatTools: tools });
  try {
    await ask("FIRST_CLI_MARKER");
    await ask("SECOND_CLI_MARKER");
    selectEngine(apiPick);
    await ask("API_MIDDLE_MARKER");
    selectEngine(userPick);
    await ask("CLI_A_AFTER_API_MARKER");
    await selectAccount("two");
    await ask("CLI_B_MARKER");
    await selectAccount("one");
    await ask("CLI_A_RETURN_MARKER");
    assert.equal(apiTurns, 2);
    assert.deepEqual(observations.map(row => row.opened), ["session/new", "session/load", "session/new", "session/new", "session/new"]);
    assert.equal(observations[0]!.sessionId, observations[1]!.sessionId);
    assert.doesNotMatch(String(observations[1]!.prompt), /FIRST_CLI_MARKER|conversationHistory/);
    assert.notEqual(observations[0]!.sessionId, observations[2]!.sessionId);
    assert.match(String(observations[2]!.prompt), /API_MIDDLE_MARKER/);
    assert.match(String(observations[2]!.prompt), /API_MIDDLE_ANSWER/);
    assert.match(String(observations[2]!.prompt), /本轮操作记录.*pi\.ls.*✓/s);
    assert.match(String(observations[3]!.prompt), /CLI_A_AFTER_API_MARKER/);
    assert.notEqual(observations[2]!.sessionId, observations[4]!.sessionId);
    assert.match(String(observations[4]!.prompt), /CLI_B_MARKER/);
  } finally { await host.close(); }
});

test("private MCP is advertised on demand to ACP, shares approval gates, and rejects outbound or disabled calls", async t => {
  const observations: Json[] = [], calls: Json[] = [];
  const upstream = await server(t, (body, res, req) => {
    if (req.url === "/observe") { observations.push(body); res.end("{}"); return; }
    if (body.method === "notifications/initialized") { res.writeHead(202).end(); return; }
    let result: unknown;
    switch (body.method) {
      case "initialize": result = { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "Fixture", version: "1" } }; break;
      case "tools/list": result = { tools: [
        { name: "echo", description: "Echo fixture; token=fixture-description-private", inputSchema: { type: "object" }, annotations: { openWorldHint: false } },
        { name: "external_action", inputSchema: { type: "object" }, annotations: { openWorldHint: true } },
      ] }; break;
      case "tools/call":
        calls.push(obj(body.params));
        result = { content: [{ type: "text", text: "Safe fixture result" }], structuredContent: { token: "fixture-result-private" } };
        break;
      default: assert.fail(`unexpected MCP request ${String(body.method)}`);
    }
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: body.id, result }));
  });
  const h = environment(t, { signedInCli: true, program: () => mockAcp(upstream.url, "mcp") });
  await configure(h.runtime, cliChannel);
  const { store, writer } = h;
  initialize(store);
  const hub = createPiMcpHub(writer), approvals = createChatApprovals(store, () => {});
  const tools = createChatTools(writer.root, store, createPiWorkspaceConfig(writer), approvals, createLearning(store), {},
    undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, hub);
  const names = () => tools.chatDefinitionsFor(store.toolsPolicy()).map(d => d.name).filter(name => name.startsWith("pi.mcp."));
  const base = { transport: "http" as const, url: upstream.url + "/mcp" };
  assert.deepEqual(names(), []);
  hub.put({ ...base, id: "disabled-fixture", enabled: false });
  assert.deepEqual(names(), []);
  hub.put({ ...base, id: "private-fixture", enabled: true });
  assert.deepEqual(names().sort(), ["pi.mcp.call", "pi.mcp.list"]);
  if (process.env.PIOS_OFFLINE === "1") {
    assert.throws(() => hub.put({ id: "offline-fixture", transport: "http", url: "https://fixture.invalid/mcp", enabled: true }),
      { code: "denied", reason: "offline_only" });
  }
  const { host, ask } = chatFixture(h, { chatTools: tools, approvals });
  try {
    const denied = ask("STANDARD_DENY_MARKER");
    void denied.catch(() => {});
    await until(() => approvals.list().some(card => card.state === "pending"));
    const deniedCard = approvals.list().find(card => card.state === "pending")!;
    assert.equal(deniedCard.tool, "pi.mcp.call");
    assert.equal(calls.length, 0);
    approvals.respond(deniedCard.id, "denied");
    await denied;
    assert.match(JSON.stringify(observations[0]!.result), /owner_denied/);

    const approved = ask("STANDARD_APPROVE_MARKER");
    void approved.catch(() => {});
    await until(() => approvals.list().some(card => card.state === "pending"));
    const card = approvals.list().find(card => card.state === "pending")!;
    assert.deepEqual(card.parameters, { serverId: "private-fixture", toolName: "echo" });
    assert.equal(calls.length, 0);
    approvals.respond(card.id, "approved");
    await approved;
    assert.equal(calls.length, 1);
    assert.match(JSON.stringify(observations[1]!.result), /Safe fixture result/);
    assert.doesNotMatch(JSON.stringify(observations[1]!.result), /fixture-description-private|fixture-result-private|disabled-fixture/);
    assert.match(JSON.stringify(obj(observations[1]!.result).listed), /private-fixture.*echo/s);

    await host.setFullAccess(store.fullAccessState().rev, true);
    await ask("FULL_ACCESS_MARKER");
    assert.equal(approvals.list().length, 2);
    assert.deepEqual(calls.map(row => row.name), ["echo", "echo"]);
    assert.deepEqual(calls[1]!.arguments, { label: "sample" });
    assert.match(JSON.stringify(observations[2]!.result), /mcp_outbound_denied/);
    assert.match(JSON.stringify(observations[2]!.result), /mcp_not_enabled/);
  } finally { await host.close(); }
});

test("front and brain chat_routes differing from executive base model execute without wrong_attempt and send routed model/thinking", async t => {
  const requests: Array<Readonly<{ path: string; body: Json }>> = [];
  const upstream = await server(t, (body, res, req) => {
    requests.push({ path: req.url ?? "", body });
    chatReply(res, `routed-reply-${requests.length}`);
  });
  const { store, runtime, writer } = environment(t);
  const basePick = selection({ provider: "loop", model: "chat", thinking: "high" });
  const frontPick = selection({ provider: "loop", model: "chat", thinking: "low" });
  const brainPick = selection({ provider: "loop-brain", model: "brain-model", thinking: "xhigh" });
  await configure(runtime, api(upstream.url + "/front", "openai", [model("chat")]));
  await configure(runtime, { ...api(upstream.url + "/brain", "openai", [model("brain-model")]), id: brainPick.provider });
  store.initializeCompany({ executive: profile("Front", basePick), allowedModels: [basePick, brainPick] });
  const routes = store.setChatRoutes(store.chatRoutes().rev, { front: frontPick, brain: brainPick });
  assert.deepEqual(routes.effective.front, frontPick);
  assert.deepEqual(routes.effective.brain, brainPick);

  const host = createCompanyOrchestrator(store, runtime, [], undefined, undefined, undefined, {
    sessions: createPiSessionStore(writer),
  });
  try {
    const frontMsg = host.submitMessage({ clientId: "route-front-1", content: "FRONT_ROUTE_MARKER", chatLane: "front" });
    await host.whenIdle();
    const frontRun = first(store.getMessageResult(frontMsg.id).runs);
    assert.equal(frontRun.state, "succeeded");
    assert.equal(frontRun.failureKey, null);
    assert.deepEqual(frontRun.modelSnapshot, frontPick);

    const brainMsg = host.submitMessage({
      clientId: "route-brain-1", content: "BRAIN_ROUTE_MARKER", chatLane: "brain", segmentId: frontMsg.segmentId,
    });
    await host.whenIdle();
    const brainRun = first(store.getMessageResult(brainMsg.id).runs);
    assert.equal(brainRun.state, "succeeded");
    assert.equal(brainRun.failureKey, null);
    assert.deepEqual(brainRun.modelSnapshot, brainPick);

    assert.equal(requests.length, 2);
    assert.equal(requests[0]!.path, "/front");
    assert.equal(requests[0]!.body.model, "chat");
    assert.equal(requests[0]!.body.reasoning_effort, "low");
    assert.match(JSON.stringify(requests[0]!.body), /FRONT_ROUTE_MARKER/);

    assert.equal(requests[1]!.path, "/brain");
    assert.equal(requests[1]!.body.model, "brain-model");
    assert.equal(requests[1]!.body.reasoning_effort, "xhigh");
    assert.match(JSON.stringify(requests[1]!.body), /BRAIN_ROUTE_MARKER/);
  } finally { await host.close(); }
});
