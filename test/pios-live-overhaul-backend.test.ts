import assert from "node:assert/strict";
import { linkSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { PRODUCT_MANIFEST as product } from "@pios/contracts";
import { toolFiles } from "@pios/platform";
import { createCompanyOrchestrator } from "../apps/desktop/orchestrator.ts";
import { createChatTools } from "../apps/desktop/chat-tools.ts";
import { createChatApprovals } from "../apps/desktop/chat-approvals.ts";
import { createLearning } from "../apps/desktop/learning.ts";
import { createPiWorkspaceConfig } from "../packages/pi-adapter/src/workspace-config.ts";
import { createToolKit } from "../packages/tools/src/index.ts";
import { invokeHostApp } from "../apps/desktop/host-app-tools.ts";
import { createPiWorkspaceTools } from "../packages/pi-adapter/src/pi-tools.ts";
import { cliTimeoutMs } from "../packages/runtime/src/cli-child.ts";
import { profile } from "./company-support.ts";
import { api, configure, environment, model, obj, selection, until } from "./runtime-support.ts";
import { fixture } from "./support.ts";

const acpProgram = String.raw`
const { createInterface } = require('node:readline');
const { randomUUID } = require('node:crypto');
const mode = process.argv[1];
const send = row => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...row }) + '\n');
const result = (id, data) => send({ id, result: data });
let opened, rejected, original;
const fs = require('node:fs');
const marker = process.argv[2];
createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params: p } = JSON.parse(line);
  if (id === 'permission') return result(original, { stopReason: 'cancelled' });
  if (method === 'initialize') return result(id, { protocolVersion: 1, agentCapabilities: {
    loadSession: true, mcpCapabilities: { http: true }, _meta: { antigravity: { systemPrompt: { append: true } } },
  } });
  if (method === 'session/new' || method === 'session/load') {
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
  delta(JSON.stringify({ ...opened, prompt: p.prompt[0].text }));
  return result(id, { stopReason: 'end_turn', modelId: 'chat' });
});`;

test("ACP resume keeps eager MCP metadata, recovers rejected builtins after a prefix, and retries stale sessions once", async t => {
  let mode = "normal", closeRuntime = () => {};
  t.after(() => closeRuntime());
  const h = environment(t, { program: () => ({ file: process.execPath, args: ["-e", acpProgram, mode] }) });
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

test("CLI reasoning budgets extend production requests but keep short deadlines unchanged", () => {
  assert.equal(cliTimeoutMs(120_000, "high"), 240_000);
  for (const thinking of ["xhigh", "max"]) assert.equal(cliTimeoutMs(120_000, thinking), 420_000);
  assert.equal(cliTimeoutMs(120_000, "medium"), 120_000);
  assert.equal(cliTimeoutMs(59_999, "xhigh"), 59_999);
  assert.equal(cliTimeoutMs(500, "high"), 500);
});

test("full-access file tools accept ordinary directory links while refusing credentials and runtime writes", async t => {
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
  const { store, runtime, f, writer } = environment(t, { program: () => ({ file: process.execPath, args: ["-e", acpProgram, mode, marker] }) });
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
  assert.equal((await host.steerRun(run.id, "请描述颜色")).action, "queued");
  await until(() => count() === 2);
  await host.whenIdle();
  const follow = store.listSegmentMessages(message.segmentId, 10).find(m => m.content === "请描述颜色");
  assert(follow);
  assert.deepEqual(follow.importedFiles, message.importedFiles);
  const output = store.getMessageResult(follow.id).outputs[0];
  assert(output);
  assert.equal(obj(JSON.parse(String(obj(JSON.parse(output.text)).prompt))).reply, null);
});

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
