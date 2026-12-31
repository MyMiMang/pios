import { mountSource } from "./runtime-resilience-transport-cases.ts";
import assert from "node:assert/strict";
import { linkSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { PRODUCT_MANIFEST as product, type ChatTarget, type MessageInput } from "@pios/contracts";
import { toolFiles, type CuaSession } from "@pios/platform";
import { createCompanyOrchestrator } from "../apps/desktop/orchestrator.ts";
import { createSupervisor } from "../apps/desktop/supervisor.ts";
import { createChatTools } from "../apps/desktop/chat-tools.ts";
import { createChatApprovals } from "../apps/desktop/chat-approvals.ts";
import { createLearning } from "../apps/desktop/learning.ts";
import { createPiWorkspaceConfig } from "../packages/pi-adapter/src/workspace-config.ts";
import { createToolKit } from "../packages/tools/src/index.ts";
import { hostErrorGuide, invokeHostApp } from "../apps/desktop/host-app-tools.ts";
import { createPiWorkspaceTools } from "../packages/pi-adapter/src/pi-tools.ts";
import { cliTimeoutMs } from "../packages/runtime/src/cli-child.ts";
import { AGY_MAX_CHARS, AGY_TOOL_RESULT_MAX_BYTES, AGY_TURN_TOTAL_CHARS, toolSchemaChars, wireName } from "../packages/runtime/src/protocol.ts";
import { profile } from "./company-support.ts";
import { api, configure, environment, model, obj, selection, until } from "./runtime-support.ts";
import { fixture } from "./support.ts";
import { observe, sendInput } from "../packages/tools/src/cua-observation.ts";

const acpProgram = String.raw`
const { createInterface } = require('node:readline');
const { randomUUID } = require('node:crypto');
const mode = process.argv[1];
const send = row => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...row }) + '\n');
const result = (id, data) => send({ id, result: data });
let opened, rejected, original, bridge;
const fs = require('node:fs');
const marker = process.argv[2];
createInterface({ input: process.stdin }).on('line', async line => {
  const { id, method, params: p } = JSON.parse(line);
  if (id === 'permission') return result(original, { stopReason: 'cancelled' });
  if (method === 'initialize') return result(id, { protocolVersion: 1, agentCapabilities: {
    loadSession: true, mcpCapabilities: { http: true }, _meta: { antigravity: { systemPrompt: { append: true } } },
  } });
  if (method === 'session/new' || method === 'session/load') {
    await (${mountSource})(p.mcpServers[0]);
    bridge = p.mcpServers?.[0];
    opened = { method, sessionId: p.sessionId || randomUUID(), eager: p._meta?.antigravity?.eagerMcpServers,
      system: p._meta?.antigravity?.systemPrompt?.append };
    return result(id, { sessionId: opened.sessionId,
      models: { currentModelId: 'chat', availableModels: [{ modelId: 'chat' }] },
    });
  }
  if (method !== 'session/prompt') throw Error('Unexpected method: ' + method);
  const delta = text => send({ method: 'session/update', params: { sessionId: p.sessionId,
    update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
  } });
  if (mode === 'steer' || mode === 'drop' || mode === 'partial-drop') {
    const count = fs.existsSync(marker) ? Number(fs.readFileSync(marker, 'utf8')) : 0;
    fs.writeFileSync(marker, String(count + 1));
    if (count === 0) {
      if (mode === 'steer') return;
      if (mode === 'partial-drop') delta('已经输出');
      return process.stdout.write('', () => process.exit(1));
    }
  }
  if (opened.method === 'session/load' && mode === 'broken') return result(id, { stopReason: 'cancelled' });
  if (opened.method === 'session/load' && mode === 'broken-after-delta') {
    delta('已经开始回答');
    return result(id, { stopReason: 'cancelled' });
  }
  if (mode === 'builtin' && !rejected) {
    rejected = true;
    original = id;
    delta('先说一句：');
    return send({ id: 'permission', method: 'session/request_permission', params: { sessionId: p.sessionId,
      toolCall: { toolCallId: 'blocked', name: 'read_file' }, options: [{ kind: 'reject_once', optionId: 'deny' }],
    } });
  }
  if (mode === 'budget') {
    send({ method: 'session/update', params: { sessionId: p.sessionId,
      update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'thinking only' } } } });
    const cumulative = p.prompt[0].text === '累计预算';
    const headers = Array.isArray(bridge.headers) ? Object.fromEntries(bridge.headers.map(h => [h.name, h.value])) : bridge.headers;
    const values = [];
    for (let i = 0; i < (cumulative ? 40 : 11); i++) {
      const response = await fetch(bridge.url, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: i, method: 'tools/call',
          params: { name: 'department__view', arguments: { page: String(i).padStart(2, '0') } } }) });
      const row = (await response.json()).result;
      if (row.isError) {
        if (cumulative && row.content[0].text === 'context_too_long') break;
        throw Error(row.content[0].text);
      }
      values.push(row.content[0].text);
    }
    const lone = /(?:^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])/;
    delta(JSON.stringify(values.map(value => [value.length, Buffer.byteLength(value, 'utf8'),
      value.includes('请缩小范围或分段查看'), lone.test(value)])));
    return result(id, { stopReason: 'end_turn', modelId: 'chat' });
  }
  delta(JSON.stringify({ ...opened, prompt: p.prompt[0].text }));
  return result(id, { stopReason: 'end_turn', modelId: 'chat' });
});`;

test("ACP resume keeps eager MCP metadata, recovers rejected builtins after a prefix, and retries stale sessions once", async t => {
  let mode = "normal", closeRuntime = () => {};
  t.after(() => closeRuntime());
  const h = environment(t, { signedInCli: true, program: () => ({ file: process.execPath, args: ["-e", acpProgram, mode] }) });
  closeRuntime = () => h.runtime.close();
  await configure(h.runtime, { id: "loop", kind: "antigravity", models: [model("chat", {
    requiresIsolatedHome: true, nativeExecution: true, history: "retained",
  })] });
  const { store } = h;
  store.initializeCompany({ executive: profile("总经理", selection()), allowedModels: [{ provider: "loop", model: "chat" }] });
  const name = "department.view";
  const ask = async (onDelta: (delta: string) => void = () => {}) => {
    const message = store.submitMessage({ clientId: crypto.randomUUID(), content: "问题" });
    const run = store.startRun({ kind: "chat", messageId: message.id });
    const session = h.runtime.createRunSession({ run, companyId: store.getCompany().id,
      role: store.getRoleVersion(run.roleVersionId), tools: [name], threadKey: "live-overhaul",
      oneShot: false, ephemeral: false, abortSignal: new AbortController().signal, assertLive() {},
    });
    try {
      return (await session.execute({ system: "固定系统提示", prompt: "完整简报", resumePrompt: "增量简报", onDelta,
        tools: [{ name, description: "只读查询", inputSchema: { type: "object" } }],
        async invoke() { assert.fail("CLI builtins must not reach the host"); },
      })).text;
    } finally { store.finishRun(run.id); }
  };
  const first = obj(JSON.parse(await ask()));
  assert.equal(first.method, "session/new");
  assert.deepEqual(first.eager, [product.productId]);
  const resumed = obj(JSON.parse(await ask()));
  assert.equal(resumed.method, "session/load");
  assert.equal(resumed.sessionId, first.sessionId);
  assert.deepEqual(resumed.eager, first.eager);
  assert.equal(resumed.system, first.system);
  assert.equal(resumed.prompt, "增量简报");

  mode = "builtin";
  const prefix = "先说一句：";
  const recovered = await ask();
  assert(recovered.startsWith(prefix));
  const correction = obj(JSON.parse(recovered.slice(prefix.length)));
  assert.match(String(correction.prompt), /read_file/);
  assert(String(correction.prompt).includes(`mcp_${product.productId}_department__view`));

  mode = "broken";
  const fallback = obj(JSON.parse(await ask()));
  assert.equal(fallback.method, "session/new");
  assert.notEqual(fallback.sessionId, first.sessionId);
  assert.equal(fallback.prompt, "完整简报");
  mode = "normal";
  assert.equal(obj(JSON.parse(await ask())).sessionId, fallback.sessionId);
  mode = "broken-after-delta";
  let text = "";
  await assert.rejects(ask(delta => { text += delta; }));
  assert.equal(text, "已经开始回答");
  mode = "normal";
  assert.equal(obj(JSON.parse(await ask())).method, "session/new");
});

test("Antigravity separates initial, per-result and cumulative budgets", async t => {
  let closeRuntime = () => {};
  t.after(() => closeRuntime());
  const h = environment(t, { signedInCli: true, program: () => ({ file: process.execPath, args: ["-e", acpProgram, "budget"] }) });
  closeRuntime = () => h.runtime.close();
  await configure(h.runtime, { id: "loop", kind: "antigravity", models: [model("chat", {
    requiresIsolatedHome: true, nativeExecution: true, history: "retained",
  })] });
  h.store.initializeCompany(setup);
  const name = "department.view";
  const open = () => {
    const message = h.store.submitMessage({ clientId: crypto.randomUUID(), content: "问题" });
    const run = h.store.startRun({ kind: "chat", messageId: message.id });
    return h.runtime.createRunSession({ run, companyId: h.store.getCompany().id,
      role: h.store.getRoleVersion(run.roleVersionId), tools: [name], threadKey: "budget", oneShot: false,
      ephemeral: false, abortSignal: new AbortController().signal, assertLive() {},
    });
  };
  let calls = 0;
  const activity: string[] = [];
  const input = { system: "固定系统提示", prompt: "读取", onDelta() { activity.push("delta"); },
    onActivity() { activity.push("activity"); },
    tools: [{ name, description: "只读查询", inputSchema: { type: "object", properties: { page: { type: "string" } } } }],
    async invoke() {
      activity.push("tool");
      const n = ++calls;
      if (n === 1) return { value: "a".repeat(AGY_TOOL_RESULT_MAX_BYTES + 1) };
      if (n === 2) return { value: { text: "中".repeat(Math.floor(AGY_TOOL_RESULT_MAX_BYTES / 3)) + "🔥".repeat(50) } };
      return { value: String.fromCharCode(97 + (n % 26)).repeat(6_000) };
    },
  };
  await assert.rejects(open().execute({ ...input, prompt: "x".repeat(AGY_MAX_CHARS + 1) }), /context_too_long/);
  assert.equal(calls, 0);
  const result = await open().execute(input);
  const rows = JSON.parse(result.text) as [number, number, boolean, boolean][];
  assert.equal(calls, 11);
  assert.equal(activity[0], "activity", "thought frame must refresh activity before any visible output or host tool");
  assert.equal(activity.at(-1), "delta");
  assert(!result.text.includes("thinking only"));
  for (const row of rows.slice(0, 2)) assert(row[1] <= AGY_TOOL_RESULT_MAX_BYTES && row[2] && !row[3]);
  assert.deepEqual(rows.slice(2), Array.from({ length: 9 }, () => [6_002, 6_002, false, false]));

  const prompt = "累计预算";
  const initial = input.system.length + 1 + prompt.length + toolSchemaChars(input.tools);
  const overhead = wireName(name).length + JSON.stringify({ page: "00" }).length;
  const cumulative = await open().execute({ ...input, prompt,
    async invoke(_ctx, _name, args) {
      const page = String(args.page);
      return { value: page + "z".repeat(AGY_TOOL_RESULT_MAX_BYTES - 2 - page.length) };
    },
  });
  const sizes = JSON.parse(cumulative.text) as typeof rows;
  const fullyFitted = Math.floor((AGY_TURN_TOTAL_CHARS - initial) / (AGY_TOOL_RESULT_MAX_BYTES + overhead));
  assert(sizes.length > fullyFitted && sizes.length < 40);
  assert.equal(sizes.filter(row => row[1] === AGY_TOOL_RESULT_MAX_BYTES).length, fullyFitted);
  assert(initial + sizes.reduce((total, row) => total + overhead + row[0], 0) <= AGY_TURN_TOTAL_CHARS);
  assert(sizes.slice(fullyFitted).some(row => row[2]));
});

test("CUA observes native desktop windows with partial accessibility and confirms scroll", async () => {
  const first = { pid: 10, windowId: 20, secureInput: false as const, locked: false };
  const calls: { method: string; args: unknown }[] = [];
  let accessibility = true, screen_recording = true, confirmed = true;
  let winState: Record<string, unknown> = { pid: 10, window_id: 20, truncated: false, elements_complete: false,
    total_element_count: 12, elements: [{ role: "button", label: "Done" }] };
  const session: CuaSession = { id: "fixture", first, needsPermissions: true, witness: async () => first,
    stop: async () => {}, ended: new AbortController().signal,
    async call(method, args) {
      calls.push({ method, args });
      switch (method) {
        case "check_permissions": return { source: { attribution: "driver-daemon" }, accessibility, screen_recording };
        case "list_apps": return { apps: [{ active: true, running: true, pid: 10, name: "Notes" }] };
        case "list_windows": return { windows: [{ pid: 10, window_id: 20, app_name: "Notes", title: "Draft",
          is_on_screen: true, bounds: { x: 0, y: 0, width: 640, height: 480 } }] };
        case "get_screen_size": return { width: 800, height: 600, scale_factor: 1 };
        case "get_window_state": return winState;
        case "scroll": return { effect: confirmed ? "confirmed" : "unknown", committed: "committed" };
        default: throw new Error(`Unexpected method: ${method}`);
      }
    },
  };
  const signal = new AbortController().signal;
  const view = await observe(session, signal);
  assert.deepEqual(view.elements, [{ role: "button", label: "Done" }]);
  winState = { pid: 10, window_id: 20, truncated: false, elements_complete: false, total_element_count: 0, elements: [] };
  assert.deepEqual((await observe(session, signal)).elements, []);
  winState = { pid: 10, window_id: 20, truncated: true, elements_complete: false, total_element_count: 10, elements: [{ role: "button", label: "Done" }] };
  await assert.rejects(observe(session, signal), /incomplete_accessibility/);
  winState = { pid: 10, window_id: 20, truncated: false, elements_complete: false, total_element_count: 12, elements: [{ role: "button", label: "Done" }] };
  const x11First = { pid: 10, windowId: 20, secureInput: "accessibility" as const, locked: false };
  await assert.rejects(observe({ ...session, first: x11First, witness: async () => x11First }, signal), /incomplete_accessibility/);
  const action = { kind: "scroll" as const, direction: "down" as const, display: "primary", x: 5, y: 5, amount: 3 };
  await sendInput(session, view, action, signal);
  assert.deepEqual(calls.at(-1), { method: "scroll", args: {
    target: view.target, direction: "down", amount: 3, delivery_mode: "foreground",
  } });
  confirmed = false;
  await assert.rejects(sendInput(session, view, action, signal), /input_unconfirmed/);
  accessibility = false;
  await assert.rejects(observe(session, signal), /accessibility_permission_missing/);
  accessibility = true;
  screen_recording = false;
  await assert.rejects(observe(session, signal), /screen_recording_permission_missing/);
  assert.match(hostErrorGuide("accessibility_permission_missing").permissionsGuide ?? "", /辅助功能/);
  assert.match(hostErrorGuide("screen_recording_permission_missing").permissionsGuide ?? "", /屏幕录制/);
  assert.equal(hostErrorGuide("incomplete_accessibility").permissionsGuide, undefined);
  assert.match(hostErrorGuide("incomplete_accessibility").hint ?? "", /系统权限已正常/);
  assert.ok(hostErrorGuide("host_unavailable").permissionsGuide);
});

test("CLI reasoning budgets extend production requests but keep short deadlines unchanged", () => {
  assert.equal(cliTimeoutMs(120_000, "high"), 240_000);
  for (const thinking of ["xhigh", "max"]) assert.equal(cliTimeoutMs(120_000, thinking), 420_000);
  assert.equal(cliTimeoutMs(120_000, "medium"), 120_000);
  assert.equal(cliTimeoutMs(59_999, "xhigh"), 59_999);
  assert.equal(cliTimeoutMs(500, "high"), 500);
});

test("watchdog extends quiet thinking only at elevated effort", async t => {
  for (const [thinking, phase, limit] of [["xhigh", "thinking", 450_000], ["xhigh", "streaming", 450_000],
    ["high", "streaming", 270_000], ["medium", "thinking", 150_000], ["xhigh", "tool", 150_000]] as const)
    await t.test(`${thinking}/${phase}`, sub => {
    const { store } = environment(sub);
    store.initializeCompany({ ...setup, executive: profile("总经理", { ...selection(), thinking }) });
    const watchdog = createSupervisor(store, () => {}, () => {});
    const message = store.submitMessage({ clientId: `${thinking}-${phase}`, content: "继续" });
    const run = store.startRun({ kind: "chat", messageId: message.id });
    watchdog.heartbeat(run, phase);
    const beat = store.listActiveHeartbeats().find(row => row.runId === run.id);
    assert(beat);
    watchdog.sweep(beat.lastHeartbeatAt + limit - 1, new Map(), () => {});
    assert.equal(store.getRun(run.id).state, "running");
    watchdog.sweep(beat.lastHeartbeatAt + limit, new Map(), () => {});
    assert.equal(store.getRun(run.id).failureKey, "stalled");
  });
});

test("full-access file tools accept ordinary directory links while refusing credentials and runtime access", async t => {
  const base = realpathSync.native(fixture(t).testBase);
  const root = join(base, "work"), outside = join(base, "project"), writerRoot = join(base, "data");
  for (const dir of [root, outside, writerRoot, join(outside, ".ssh")]) mkdirSync(dir, { recursive: true });
  const alias = join(base, "project-link");
  symlinkSync(outside, alias, "dir");
  writeFileSync(join(outside, ".ssh", "id_rsa"), "fixture, not a key");
  writeFileSync(join(outside, ".env"), "fixture, not a secret");
  writeFileSync(join(writerRoot, "pios-company.sqlite-wal"), "runtime fixture");
  symlinkSync(join(outside, ".ssh"), join(alias, "key-dir"), "dir");
  symlinkSync(join(outside, ".env"), join(alias, "settings.txt"));
  symlinkSync(writerRoot, join(outside, "runtime-link"), "dir");
  const tools = createPiWorkspaceTools();
  const invoke = async (name: string, args: Record<string, unknown>, fullAccess = true) => {
    const tool = tools.find(item => item.name === name);
    assert(tool);
    return tool.execute(root, args, new AbortController().signal, join(base, "tmp"), { fullAccess, writerRoot });
  };
  const file = join(alias, "hello.txt");
  await assert.rejects(invoke("pi.write", { path: file, content: "safe" }, false), /outside_workspace/);
  await invoke("pi.write", { path: file, content: "safe" });
  assert.equal(readFileSync(join(outside, "hello.txt"), "utf8"), "safe");
  assert.match(JSON.stringify(await invoke("pi.read", { path: file })), /safe/);
  for (const path of [join(alias, "key-dir", "id_rsa"), join(alias, ".env"), join(alias, "settings.txt")]) {
    await assert.rejects(invoke("pi.read", { path }), /protected_path/);
    await assert.rejects(invoke("pi.write", { path, content: "changed" }), /protected_path/);
  }
  await assert.rejects(invoke("pi.write", { path: join(alias, "runtime-link", "pios-company.sqlite-wal"), content: "changed" }), /protected_path/);
  assert.equal(readFileSync(join(writerRoot, "pios-company.sqlite-wal"), "utf8"), "runtime fixture");
  for (const name of ["", "runtime-v1.json", "pios-company.sqlite-wal", "agy-acp", "managed",
    ".secrets", ".secrets/runtime.wrap", "runtime-secrets.enc", "profiles", "voice-config.json", "pi-mcp.json"]) {
    const path = join(writerRoot, name);
    await assert.rejects(invoke("pi.read", { path }), /protected_path/);
    await assert.rejects(invoke("pi.ls", { path }), /protected_path/);
    await assert.rejects(invoke("pi.bash", { command: `ls -la '${path}'` }), /protected_path/);
  }
  for (const command of [
    'ls -la "$HOME/Library/Application Support/PiOS/"',
    "ls -la ~/Library/Application\\ Support/PiOS/profiles",
    'cat "$HOME/Library/Application Support/PiOS/.secrets/runtime.wrap"',
  ]) {
    await assert.rejects(invoke("pi.bash", { command }), /protected_path/);
  }
  mkdirSync(join(writerRoot, "workspace"));
  mkdirSync(join(writerRoot, "pi-tmp"));
  writeFileSync(join(writerRoot, "workspace", "note.txt"), "ordinary note");
  assert.match(JSON.stringify(await invoke("pi.read", { path: join(writerRoot, "workspace", "note.txt") })), /ordinary note/);
  assert.ok(await invoke("pi.ls", { path: join(writerRoot, "pi-tmp") }));
  linkSync(join(outside, "hello.txt"), join(outside, "hard.txt"));
  const hardlink = join(alias, "hard.txt");
  assert.match(JSON.stringify(await invoke("pi.read", { path: hardlink })), /safe/);
  await assert.rejects(invoke("pi.write", { path: hardlink, content: "changed" }), /protected_path/);
});

test("workspace shell isolates standard mode and only inherits allowlisted development variables in full access", async t => {
  const root = realpathSync.native(fixture(t).testBase);
  const isolated = join(root, "shell-tmp");
  const tool = createPiWorkspaceTools().find(item => item.name === "pi.bash");
  assert(tool);
  const vars = { SSH_AUTH_SOCK: join(root, "fixture.sock"), TEST_API_KEY: "offline-fixture-value" };
  for (const [key, value] of Object.entries(vars)) {
    const previous = process.env[key];
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
    process.env[key] = value;
  }
  const invoke = (command: string, fullAccess: boolean) => tool.execute(root, { command },
    new AbortController().signal, isolated, { fullAccess });
  for (const fullAccess of [false, true]) {
    const value = obj(await invoke(`printf '%s\\n' "$HOME" "\${SSH_AUTH_SOCK-unset}" "\${TEST_API_KEY-unset}"`, fullAccess));
    assert.equal(String(value.text).trim(), `${fullAccess ? homedir() : isolated}\n${fullAccess ? vars.SSH_AUTH_SOCK : "unset"}\nunset`);
    await assert.rejects(invoke("printenv", fullAccess), /protected_path/);
  }
  await assert.rejects(invoke("cat ~/.ssh/id_rsa", true), /protected_path/);
});

const setup = { executive: profile("总经理", selection()), allowedModels: [{ provider: "loop", model: "chat" }] };

test("Antigravity attachment pages fit the complete JSON byte budget", async t => {
  let closeRuntime = () => {};
  t.after(() => closeRuntime());
  const { store, runtime, writer } = environment(t);
  closeRuntime = () => runtime.close();
  store.initializeCompany(setup);
  await configure(runtime, api("http://127.0.0.1:19999"));
  const kit = createToolKit(toolFiles(writer), store);
  const chatTools = createChatTools(writer.root, store, createPiWorkspaceConfig(writer),
    createChatApprovals(store, () => {}), createLearning(store), {}, kit.imports, () => "antigravity");
  const file = kit.imports.put({ name: "large.txt", mediaType: "text/plain", encoding: "utf8", data: "一行\n".repeat(10_000) });
  const message = store.submitMessage({ clientId: "compact-page", content: "读附件", importedFiles: [{ id: file.id, name: file.name, mediaType: file.mediaType, sizeBytes: file.sizeBytes, sha256: file.sha256 }] });
  const run = store.startRun({ kind: "chat", messageId: message.id });
  const session = runtime.createRunSession({ run, companyId: store.getCompany().id, role: store.getRoleVersion(run.roleVersionId),
    tools: ["pi.attachment.read"], oneShot: false, ephemeral: false, abortSignal: new AbortController().signal, assertLive() {} });
  try {
    const { value } = await chatTools.invokeChatTool(session.context, run, "pi.attachment.read", { id: file.id, maxChars: 24_000 }, null);
    const page = obj(value);
    assert.equal(page.hasMore, true);
    assert(typeof page.returnedChars === "number" && page.returnedChars > 0 && page.returnedChars <= 8_000);
    assert(Buffer.byteLength(JSON.stringify(value)) <= 7_500);
  } finally { session.abort(); store.finishRun(run.id); }
});

async function orchestratedCli(t: TestContext, mode: string) {
  let closeRuntime = () => {};
  t.after(() => closeRuntime());
  let marker = "";
  const { store, runtime, f, writer } = environment(t, { signedInCli: true, program: () => ({ file: process.execPath, args: ["-e", acpProgram, mode, marker] }) });
  marker = join(f.testBase, "prompt-count");
  await configure(runtime, { id: "loop", kind: "antigravity", models: [model("chat", { nativeExecution: true, requiresIsolatedHome: true })] });
  store.initializeCompany(setup);
  const kit = createToolKit(toolFiles(writer), store);
  const host = createCompanyOrchestrator(store, runtime, [], kit);
  closeRuntime = () => runtime.close();
  return { store, host, kit, count: () => { try { return Number(readFileSync(marker, "utf8")); } catch { return 0; } } };
}

test("single CLI account retries a silent disconnect once, never after output", async t => {
  for (const [mode, requests, state] of [["drop", 2, "succeeded"], ["partial-drop", 1, "failed"]] as const) {
    await t.test(mode, async sub => {
      const { store, host, count } = await orchestratedCli(sub, mode);
      const message = host.submitMessage({ clientId: mode, content: "继续" });
      await host.whenIdle();
      const result = store.getMessageResult(message.id).runs[0];
      assert.equal(count(), requests, JSON.stringify(result));
      assert.equal(result?.state, state);
    });
  }
});

test("steering an unanswered CLI picture message preserves the attachment without a phantom reply", async t => {
  const { store, host, kit, count } = await orchestratedCli(t, "steer");
  const file = kit.imports.put({ name: "photo.png", mediaType: "image/png", encoding: "base64",
    data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=" });
  const message = host.submitMessage({ clientId: "picture", content: "请查看我发送的图片", importedFiles: [file] });
  await until(() => count() === 1);
  const run = store.getMessageResult(message.id).runs[0];
  assert(run);
  assert.equal((await host.steerRun(run.id, "请描述颜色")).action, "restarted");
  await until(() => count() === 2);
  await host.whenIdle();
  const follow = store.listSegmentMessages(message.segmentId, 10).find(m => m.content === "请描述颜色");
  assert(follow);
  assert.deepEqual(follow.importedFiles, message.importedFiles);
  const output = store.getMessageResult(follow.id).outputs[0];
  assert(output);
  assert.equal(obj(JSON.parse(String(obj(JSON.parse(output.text)).prompt))).reply, null);
});

for (const lane of ["front", "brain", "role"] as const) {
  for (const action of ["steer", "followUp"] as const) {
    test(`native CLI ${lane} ${action}: durable acceptance and handoff across a topic change`, async t => {
      const { store, host, kit, count } = await orchestratedCli(t, "steer");
      const head = store.ownerCreateDepartment("测接力", "离线测试", profile("负责人", selection())).headRoleId;
      const input: Partial<MessageInput> = lane === "role" ? { targetRoleId: head } : { chatLane: lane };
      const target: ChatTarget = lane === "role" ? { kind: "role", roleId: head } : { kind: lane };
      const file = kit.imports.put({ name: "old.txt", mediaType: "text/plain", encoding: "utf8", data: "file context" });
      const message = host.submitMessage({ clientId: lane === "brain" ? "brain-escalate-original" : "old",
        content: "请核对原始细节", importedFiles: [file], ...input });
      const original = store.getMessageResult(message.id).runs[0]!;
      await until(() => count() === 1);
      store.turnPage();
      const send = action === "steer" ? host.steerRun : host.followUpRun;
      const text = "  要求：只核对第一点  ";
      const extra = { clientId: "operator-control" };
      const reply = await send(original.id, text, extra);
      assert.equal(reply.action, action === "steer" ? "restarted" : "queued");
      assert(reply.messageId);
      assert.deepEqual(await send(original.id, text, extra), reply);
      const rows = store.chatHistory(target, message.segmentId);
      const accepted = rows.find(row => row.message.id === reply.messageId);
      assert.equal(accepted?.message.content, text);
      assert.equal(accepted?.message.clientId, extra.clientId);
      assert.equal(accepted?.message.replyToId, message.id);
      assert.equal(accepted?.result.runs[0]?.state, "queued");
      assert(!store.listSegmentMessages(store.getCompany().segmentId).length);
      if (action === "followUp") {
        assert.equal(store.getRun(original.id).state, "running");
        assert.equal(count(), 1);
        host.abortRun(original.id);
      } else assert.equal(accepted?.message.importedFiles?.[0]?.id, file.id);
      await host.whenIdle();
      assert.equal(count(), 2);
      const output = store.getMessageResult(reply.messageId).outputs[0];
      assert(output);
      const prompt = obj(JSON.parse(String(obj(JSON.parse(output.text)).prompt)));
      assert.equal(prompt.request, text);
      assert.equal(obj(prompt.unansweredPrior).content, message.content);
      assert.equal(store.getConsoleSnapshot().inTurnReceipts?.length, 0);
    });
  }
}

test("macOS app tool keeps sensitive apps and clipboard material behind the guard", async () => {
  const signal = new AbortController().signal;
  const calls: [string, string[]][] = [];
  let clipboard = "password=offline-fixture", approved = true, approvals = 0;
  const invoke = async (args: Record<string, unknown>) => obj((await invokeHostApp(args, signal, () => true,
    async () => { approvals++; return approved; }, "darwin", async (file, argv) => {
      calls.push([file, argv]);
      return file.endsWith("/pbpaste") ? clipboard : "Finder, Notes";
    })).value);
  for (const appName of ["Keychain Access", "System Settings", "1Password"]) {
    assert.equal((await invoke({ action: "open", appName })).reason, "protected_app");
  }
  assert.equal(approvals, 0);
  assert.deepEqual(calls, []);
  assert.deepEqual((await invoke({ action: "list" })).apps, ["Finder", "Notes"]);
  assert.equal((await invoke({ action: "activate", appName: "Notes" })).ok, true);
  assert.deepEqual(calls.at(-1), ["/usr/bin/open", ["-a", "Notes"]]);
  assert.equal((await invoke({ action: "clipboard_read" })).reason, "sensitive_clipboard_redacted");
  clipboard = "普通文字";
  assert.equal((await invoke({ action: "clipboard_read" })).text, clipboard);
  approved = false;
  assert.equal((await invoke({ action: "clipboard_read" })).reason, "owner_denied");
  assert.equal(calls.length, 4);
});
