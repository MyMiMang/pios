import { mountSource } from "./runtime-resilience-transport-cases.ts";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, linkSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { Readable } from "node:stream";
import type { IncomingMessage } from "node:http";
import type { SegmentId } from "@pios/contracts";
import { acquireWriter, commandClient, runtimeFiles, textPreview } from "@pios/platform";
import { createRuntime } from "@pios/runtime";
import { createVoiceService, type MacosVoice, type SayProcess } from "../apps/desktop/voice.ts";
import { cliModels, googleModels } from "../packages/runtime/src/cli-models.ts";
import { inferImageInput } from "../packages/runtime/src/discovery.ts";
import { withBridge } from "../packages/runtime/src/mcp.ts";
import { validateArguments } from "../packages/runtime/src/policy.ts";
import { streamRecords } from "../packages/runtime/src/transport.ts";
import { createPiMcpHub } from "../packages/pi-adapter/src/mcp-hub.ts";
import { createPiSessionStore } from "../packages/pi-adapter/src/session-store.ts";
import { createPiWorkspaceTools } from "../packages/pi-adapter/src/pi-tools.ts";
import { createPiWorkspaceConfig } from "../packages/pi-adapter/src/workspace-config.ts";
import { startHost } from "../apps/desktop/host.ts";
import { profile } from "./company-support.ts";
import { signedInCli, api, array, callTool, chatReply, model, obj, ok, selection, server } from "./runtime-support.ts";
import { fixture } from "./support.ts";
import { poll } from "./tools-support.ts";
import { quote } from "./runtime-cli-fixtures.ts";

const execSetup = { executive: profile("派司", selection()), allowedModels: [{ provider: "loop", model: "chat" }] };

test("Runtime 基础修复：视觉默认推断、MCP 405/安全错误、参数校验与 Content-Type 大小写", async t => {
  // 1) CLI models & discovery vision inference
  const agy = googleModels("gemini-2.5-pro\ntext-embedding-004\n");
  assert.equal(agy.find(m => m.id === "gemini-2.5-pro")?.capabilities.supportsImageInput, true);
  assert.equal(agy.find(m => m.id === "text-embedding-004")?.capabilities.supportsImageInput, false);
  const claude = cliModels("claude-code", [
    { id: "claude-sonnet-4-5" },
    { id: "claude-no-vision", supportsImageInput: false },
  ]);
  assert.equal(claude.find(m => m.id === "claude-sonnet-4-5")?.capabilities.supportsImageInput, true);
  assert.equal(claude.find(m => m.id === "claude-no-vision")?.capabilities.supportsImageInput, false);
  for (const id of ["gemini-2.5-flash", "gpt-4o", "gpt-4.1", "gpt-5", "o3", "o4-mini", "claude-sonnet-4", "qwen2.5-vl-72b", "glm-4v"]) {
    assert.equal(inferImageInput(id), true, "expected vision true for " + id);
  }
  assert.equal(inferImageInput("text-embedding-3-large"), false);
  assert.equal(inferImageInput("gemini-embedding-001"), false);

  // 2) Policy: common business keys allowed; third_party blocks only prototype pollution; internal keys still blocked
  validateArguments({ workspace: "acme", session_id: "s1", task_id: "t1", account_id: "a1" }, 0, true);
  validateArguments({ run_id: "gh-123", roleId: "admin", mission_id: "m1" }, 0, "third_party");
  assert.throws(() => validateArguments({ ["__proto__"]: {}, constructor: "x" }, 0, "third_party"), /forged_identity/);
  assert.throws(() => validateArguments({ run_id: "forged" }, 0, true), /forged_identity/);

  // 3) Transport: uppercase Content-Type handled cleanly
  const sse = Readable.from([Buffer.from('data: {"ok":true}\n\ndata: [DONE]\n\n')]) as unknown as IncomingMessage;
  sse.headers = { "content-type": "TEXT/EVENT-STREAM; charset=UTF-8" };
  Object.defineProperty(sse, "complete", { value: true });
  const frames: Array<{ event: string; data: unknown }> = [];
  for await (const frame of streamRecords(sse)) frames.push(frame);
  assert.deepEqual(frames, [{ event: "", data: { ok: true } }, { event: "done", data: {} }]);

  // 4) MCP bridge: GET/DELETE -> 405 Allow: POST, and safe error returned instead of generic fixed string
  const mockIo = {
    tools: [{ name: "demo__ping", description: "ping", inputSchema: { type: "object", properties: {} } }],
    assertLive() {},
    disconnect() {},
    async tool(_id: string, _name: string, args: unknown) {
      if ((args as { mode?: string }).mode === "secret") throw new Error("failed reading /Users/alice/.ssh/id_rsa");
      throw new Error("missing required field: query");
    },
  } as unknown as Parameters<typeof withBridge>[0];
  await withBridge(mockIo, async (access, activate) => {
    assert(access);
    activate();
    const getRes = await fetch(access.url, { method: "GET", headers: { Authorization: access.authorization } });
    assert.equal(getRes.status, 405);
    assert.equal(getRes.headers.get("allow"), "POST");
    const delRes = await fetch(access.url, { method: "DELETE", headers: { Authorization: access.authorization } });
    assert.equal(delRes.status, 405);
    assert.equal(delRes.headers.get("allow"), "POST");

    const callSafe = await fetch(access.url, {
      method: "POST",
      headers: { Authorization: access.authorization, "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "demo__ping", arguments: {} } }),
    });
    const safeJson = obj(await callSafe.json());
    assert.equal(obj(safeJson.result).isError, true);
    assert.equal(obj(array(obj(safeJson.result).content)[0]).text, "missing required field: query");

    const callSecret = await fetch(access.url, {
      method: "POST",
      headers: { Authorization: access.authorization, "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "demo__ping", arguments: { mode: "secret" } } }),
    });
    const secretJson = obj(await callSecret.json());
    assert.equal(obj(array(obj(secretJson.result).content)[0]).text, "Request denied or expired");
  });
  void t;
});

test("ACP 白名单权限放行与非白名单单次拒绝（不发 cancelled 杀对话）", async t => {
  const f = fixture(t);
  const cliScript = join(f.testBase, "mock-agy-perm.mjs");
  writeFileSync(cliScript, `import assert from "node:assert/strict";
import { createInterface } from "node:readline";
const rl = createInterface({ input: process.stdin });
const send = m => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\\n");
let promptId = null, bridge = null;
rl.on("line", async line => {
  if (!line.trim()) return;
  const row = JSON.parse(line);
  if (row.method === "initialize") {
    send({ id: row.id, result: { protocolVersion: 1, agentCapabilities: { mcpCapabilities: { http: true } } } });
  } else if (row.method === "session/new") {
    await (${mountSource})(row.params.mcpServers[0]);
    bridge = row.params.mcpServers[0];
    send({ id: row.id, result: { sessionId: "s1", configOptions: [{ id: "model", category: "model", currentValue: "chat", options: [{ value: "chat" }] }] } });
  } else if (row.method === "session/prompt") {
    promptId = row.id;
    send({ id: 201, method: "session/request_permission", params: {
      sessionId: "s1",
      toolCall: { title: "read_file", toolName: "read_file" },
      options: [{ optionId: "allow-1", kind: "allow_once" }, { optionId: "deny-1", kind: "reject_once" }],
    } });
  } else if (row.id === 201) {
    assert.deepEqual(row.result.outcome, { outcome: "selected", optionId: "deny-1" });
    send({ id: 202, method: "session/request_permission", params: {
      sessionId: "s1",
      toolCall: { title: "mcp__pios__department__view" },
      options: [{ optionId: "allow-2", kind: "allow_once" }, { optionId: "deny-2", kind: "reject_once" }],
    } });
  } else if (row.id === 202) {
    assert.deepEqual(row.result.outcome, { outcome: "selected", optionId: "allow-2" });
    const res = await fetch(bridge.url, {
      method: "POST",
      headers: { Authorization: bridge.headers[0].value, "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "department__view", arguments: {} } }),
    });
    const out = await res.json();
    assert(!out.result.isError);
    send({ method: "session/update", params: { sessionId: "s1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ACP权限闭环成功" } } } });
    send({ id: promptId, result: { stopReason: "end_turn", modelId: "chat", usage: { inputTokens: 4, outputTokens: 2 } } });
  }
});
`, { mode: 0o600 });

  const { createRuntime } = await import("@pios/runtime");
  const { runtimeFiles } = await import("@pios/platform");
  const { openCompanyWithWriter } = await import("@pios/company");
  const writer = acquireWriter(f);
  t.after(() => writer.close());
  const store = openCompanyWithWriter(writer, f);
  t.after(() => store.close());
  const managedDir = join(f.root, "managed");
  mkdirSync(managedDir, { recursive: true, mode: 0o700 });
  const fakeBin = join(managedDir, "agy");
  writeFileSync(fakeBin, "#!/bin/sh\nexec " + [process.execPath, cliScript].map(quote).join(" ") + ' "$@"\n', { mode: 0o755 });
  const rt = createRuntime(store.instanceId, signedInCli(runtimeFiles(writer)));
  await rt.change({
    kind: "channel.put", expectedRevision: 0,
    channel: {
      id: "antigravity", kind: "antigravity", models: [{
        id: "chat", platform: process.platform as "darwin" | "linux" | "win32",
        capabilities: {
          supportsTools: true, supportsStreaming: true, supportsAbort: true,
          nativeExecution: true, requiresIsolatedHome: true, supportsFast: false,
          supportsImageInput: true, history: "unknown", exactThinkingLevels: [],
        },
      }],
    },
  });
  await rt.change({
    kind: "account.put", expectedRevision: 1,
    account: { channel: "antigravity", id: "a1", auth: "google_official", proxyId: null },
  });
  const agyPick = { provider: "antigravity", model: "chat", thinking: null, fast: false };
  store.initializeCompany({ executive: profile("总经理", agyPick), allowedModels: [{ provider: "antigravity", model: "chat" }] });
  const msg = store.submitMessage({ clientId: "acp-1", content: "测试权限" });
  const run = store.startRun({ kind: "chat", messageId: msg.id });
  const role = store.getRoleVersion(run.roleVersionId);
  const session = rt.createRunSession({
    run, role, companyId: store.getCompany().id, tools: ["department.view"], oneShot: false, ephemeral: false,
    abortSignal: new AbortController().signal, assertLive() {},
  });
  const big = "x".repeat(70_000);
  const result = await session.execute({
    system: "sys", prompt: "hello",
    tools: [{ name: "department.view", description: "view", inputSchema: { type: "object", properties: {} } }],
    onDelta() {},
    async invoke() { return { value: { summary: big } }; },
  });
  assert.equal(result.text, "ACP权限闭环成功");
});

test("Pi-Adapter、技能路径、工作区路径、MCP 凭据复用与源码文件文本预览", async t => {
  const f = fixture(t);
  const writer = acquireWriter(f);
  t.after(() => writer.close());

  // 1) Preview: .rs/.go/.sh/.swift/.toml/.vue under application/octet-stream are readable text; spoofed PNG is rejected
  for (const name of ["main.rs", "server.go", "run.sh", "App.swift", "Cargo.toml", "App.vue"]) {
    const okPreview = textPreview("application/octet-stream", Buffer.from("fn main() {}\n"), 1024, name);
    assert.equal(okPreview.isText, true, name + " should preview as text");
    assert.equal(okPreview.content, "fn main() {}\n");
  }
  const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.equal(textPreview("application/octet-stream", pngHeader, 1024, "fake.rs").isText, false);
  assert.equal(textPreview("application/octet-stream", Buffer.from("a\0b"), 1024, "bad.rs").isText, false);
  assert.equal(textPreview("application/toml", Buffer.from("[package]\nname='x'\n"), 1024).isText, true);

  // 2) Workspace config allows folder named "pios" & pi-tools allows src/credentials/, pios/, read-only hardlink, grep context
  const projDir = join(f.testBase, "projects", "pios");
  mkdirSync(join(projDir, "src", "credentials"), { recursive: true });
  writeFileSync(join(projDir, "src", "credentials", "loader.ts"), "line1\nmatch-here\nline3\nline4\n");
  const hardCopy = join(projDir, "hardlink.txt");
  linkSync(join(projDir, "src", "credentials", "loader.ts"), hardCopy);
  const outsideFile = join(f.testBase, "outside-secret.txt");
  writeFileSync(outsideFile, "secret");
  symlinkSync(outsideFile, join(projDir, "escape-link.txt"));

  const wsCfg = createPiWorkspaceConfig(writer);
  const bound = wsCfg.set(projDir);
  assert.equal(bound.isCustom, true);
  assert(bound.path.endsWith("/projects/pios"));

  const tools = new Map(createPiWorkspaceTools().map(spec => [spec.name, spec]));
  const tmp = join(f.root, "pi-tmp");
  const readHard = obj(await tools.get("pi.read")!.execute(bound.path, { path: "hardlink.txt" }, new AbortController().signal, tmp));
  assert(String(readHard.text).includes("match-here"));
  await assert.rejects(
    () => tools.get("pi.write")!.execute(bound.path, { path: "hardlink.txt", content: "overwrite" }, new AbortController().signal, tmp),
    /protected_path/,
  );
  await assert.rejects(
    () => tools.get("pi.read")!.execute(bound.path, { path: "escape-link.txt" }, new AbortController().signal, tmp),
    /protected_path/,
  );
  const grepCtx = obj(await tools.get("pi.grep")!.execute(bound.path, { path: "src/credentials", pattern: "match-here", context: 1 }, new AbortController().signal, tmp));
  assert(String(grepCtx.text).includes("src/credentials/loader.ts-1- line1"));
  assert(String(grepCtx.text).includes("src/credentials/loader.ts:2: match-here"));
  assert(String(grepCtx.text).includes("src/credentials/loader.ts-3- line3"));

  // 3) Session store rename, remove & assistantLabel
  const sessions = createPiSessionStore(writer);
  const segA = "seg-alpha" as SegmentId;
  const segB = "seg-beta" as SegmentId;
  sessions.create(segA, "初始标题");
  sessions.create(segB, "保留话题");
  sessions.recordTurn(segA, "同步进度", "已完成接口联调", { assistantLabel: "研发主管" });
  const summary = sessions.historySummary(segA);
  assert(summary.includes("研发主管: 已完成接口联调"), "expected custom assistantLabel in summary: " + summary);
  const renamed = sessions.rename(segA, "新名字");
  assert.equal(renamed.title, "新名字");
  assert.deepEqual(sessions.remove(segA), { id: segA, removed: true });
  assert.equal(existsSync(join(sessions.sessionsDir, `${segA}.jsonl`)), false);
  assert.equal(sessions.list().some(s => s.id === segA), false);

  // 4) MCP hub: headerKeys view, optional id on test, credential reuse when unchanged
  const mcpSrv = await server(t, (body, res, req) => {
    assert.equal(req.headers["x-api-token"], "saved-secret-header");
    if (body.method === "initialize") {
      res.end(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "h", version: "1" } } }));
    } else if (body.method === "tools/list") {
      res.end(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { tools: [{ name: "ping", description: "ok" }] } }));
    } else res.end("{}");
  });
  const hub = createPiMcpHub(writer);
  const saved = hub.put({ id: "remote-http", transport: "http", url: mcpSrv.url, headers: { "X-Api-Token": "saved-secret-header" } });
  assert.deepEqual(saved.headerKeys, ["X-Api-Token"]);
  assert(!JSON.stringify(saved).includes("saved-secret-header"));
  const reused = await hub.test({ id: "remote-http", transport: "http", url: mcpSrv.url });
  assert.equal(reused.ok, true);
  assert.equal(reused.tools[0]?.name, "ping");
  const anonymousTest = await hub.test({ transport: "http", url: mcpSrv.url, headers: { "X-Api-Token": "saved-secret-header" } });
  assert.equal(anonymousTest.ok, true);
});

test("Host IPC：voice.stop、segment.rename/remove、技能特殊文件名放行与伪工具重试零垃圾前缀", async t => {
  const f = fixture(t);
  let reqNum = 0;
  const mock = await server(t, (body, res) => {
    reqNum++;
    const msgs = array(body.messages).map(obj);
    if (reqNum === 1) {
      chatReply(res, "[Archived tool records: history_read]\n等待你的回复，你可以考虑是否需要继续调用工具。");
      return;
    }
    if (reqNum === 2) {
      callTool(res, "department.view", {}, "dv-1");
      return;
    }
    assert(msgs.some(m => m.role === "tool"));
    chatReply(res, "干净的最终结论");
  });

  const host = await startHost(f);
  t.after(async () => { await host.close(); });
  const call = commandClient(host.bootstrap);

  // voice.stop & segment.rename / segment.remove
  assert.deepEqual(ok(await call({ kind: "voice.stop" })), { stopped: false });
  const created = ok(await call({ kind: "segment.create", title: "待改名" }));
  assert.equal(ok(await call({ kind: "segment.rename", segmentId: created.id, title: "已改名话题" })).title, "已改名话题");
  assert.deepEqual(await call({ kind: "segment.remove", segmentId: created.id }), { ok: false, code: "conflict" });
  const second = ok(await call({ kind: "segment.create", title: "保留话题" }));
  assert.notEqual(second.id, created.id);
  assert.deepEqual(ok(await call({ kind: "segment.remove", segmentId: created.id })), { id: created.id, removed: true });

  // skills bundle accepts .gitignore, credentials.example.json, pios/info.md, ~notes.md while still rejecting .env / id_rsa
  const imported = ok(await call({
    kind: "skills.import.bundle",
    files: [
      { path: "SKILL.md", content: "---\nname: clean-files\ndescription: Clean skill files.\n---\n\n说明。" },
      { path: ".gitignore", content: "dist/\n" },
      { path: "credentials.example.json", content: '{"apiKey":"REPLACE_ME"}' },
      { path: "pios/info.md", content: "ok" },
      { path: "~notes.md", content: "draft" },
    ],
  }));
  assert.deepEqual(imported.files, [".gitignore", "credentials.example.json", "pios/info.md", "~notes.md"]);
  assert.equal(ok(await call({ kind: "skills.file.read", name: "clean-files", path: ".gitignore" })).content, "dist/\n");
  assert.deepEqual(await call({
    kind: "skills.import.bundle",
    files: [
      { path: "SKILL.md", content: "---\nname: bad-secret\ndescription: Bad.\n---\n\nx" },
      { path: "id_rsa", content: "PRIVATE" },
    ],
  }), { ok: false, code: "bad_request" });

  // Pseudo-tool retry suppresses garbage prefix from final text
  const ch = ok(await call({ kind: "channel.put", channel: api(mock.url, "openai-compatible", [model("chat")]), expectedRevision: 0 }));
  ok(await call({ kind: "account.put", expectedRevision: ch.revision, account: { channel: "loop", id: "m", auth: "api_key", proxyId: null }, secret: "k" }));
  ok(await call({ kind: "company.initialize", setup: execSetup }));
  const m = ok(await call({ kind: "message.submit", message: { clientId: "clean-retry", content: "检查部门" } }));
  const out = await poll(async () => ok(await call({ kind: "message.result", messageId: m.id })).outputs[0]);
  assert.equal(out.text, "干净的最终结论");
  assert(!out.text.includes("Archived tool records"));
});

function createFakeSay(autoClose: boolean) {
  const emitter = new EventEmitter();
  const signals: Array<NodeJS.Signals | number | undefined> = [];
  let exitCode: number | null = null;
  let signalCode: NodeJS.Signals | null = null;
  const finish = (code: number | null, sig: NodeJS.Signals | null) => {
    if (exitCode !== null || signalCode !== null) return;
    exitCode = code;
    signalCode = sig;
    queueMicrotask(() => { emitter.emit("close", code, sig); });
  };
  const proc: SayProcess = {
    get exitCode() { return exitCode; },
    get signalCode() { return signalCode; },
    kill(sig) {
      signals.push(sig);
      finish(null, typeof sig === "string" ? sig : "SIGTERM");
      return true;
    },
    onError(listener) { emitter.once("error", listener); },
    onClose(listener) { emitter.once("close", listener); },
  };
  if (autoClose) finish(0, null);
  return { proc, signals, finish };
}

test("voice macos_say 冷启动竞态：加载音色在途 stop 立即取消且不拉起 say；并发 speak 仅保留最后一次；空列表不缓存", async t => {
  const tingting: readonly MacosVoice[] = [Object.freeze({ name: "Tingting", locale: "zh_CN" })];

  // Case 1: stop() while loadMacosVoices() is still in flight cancels speak() immediately and never spawns say.
  const f1 = fixture(t);
  const w1 = acquireWriter(f1);
  const rt1 = createRuntime(w1.info.instanceId, runtimeFiles(w1));
  let resolveVoices1!: (list: readonly MacosVoice[]) => void;
  let loadCalls1 = 0;
  const spawned1: Array<readonly string[]> = [];
  const v1 = createVoiceService(w1, rt1, {
    platform: "darwin",
    loadVoices: () => {
      loadCalls1 += 1;
      return new Promise<readonly MacosVoice[]>(r => { resolveVoices1 = r; });
    },
    spawnSay: args => {
      spawned1.push(args);
      return createFakeSay(true).proc;
    },
  });
  await v1.setConfig({ enabled: true, ttsMode: "macos_say", ttsVoice: "Ting-Ting" });
  const pendingSpeak = v1.speak("冷启动测试朗读内容");
  assert.deepEqual(v1.stop(), { stopped: true });
  assert.deepEqual(v1.stop(), { stopped: false });
  await assert.rejects(pendingSpeak, { code: "cancelled" });
  resolveVoices1(tingting);
  await Promise.resolve();
  assert.equal(spawned1.length, 0);
  // Non-empty voice list is cached in-memory; next speak does not reload voices.
  const after = await v1.speak("缓存命中测试");
  assert.deepEqual(after, { mode: "macos_say", ok: true });
  assert.equal(loadCalls1, 1);
  assert.deepEqual(spawned1, [["-v", "Tingting", "--", "缓存命中测试"]]);

  // Case 2: two concurrent speak() calls during cold load only spawn the last one.
  const f2 = fixture(t);
  const w2 = acquireWriter(f2);
  const rt2 = createRuntime(w2.info.instanceId, runtimeFiles(w2));
  let resolveVoices2!: (list: readonly MacosVoice[]) => void;
  let loadCalls2 = 0;
  const spawned2: Array<readonly string[]> = [];
  const v2 = createVoiceService(w2, rt2, {
    platform: "darwin",
    loadVoices: () => {
      loadCalls2 += 1;
      return new Promise<readonly MacosVoice[]>(r => { resolveVoices2 = r; });
    },
    spawnSay: args => {
      spawned2.push(args);
      return createFakeSay(true).proc;
    },
  });
  await v2.setConfig({ enabled: true, ttsMode: "macos_say", ttsVoice: "Tingting" });
  const firstSpeak = v2.speak("旧句子必须取消");
  const secondSpeak = v2.speak("新句子唯一生效");
  await assert.rejects(firstSpeak, { code: "cancelled" });
  assert.equal(loadCalls2, 1);
  resolveVoices2(tingting);
  assert.deepEqual(await secondSpeak, { mode: "macos_say", ok: true });
  assert.deepEqual(spawned2, [["-v", "Tingting", "--", "新句子唯一生效"]]);

  // Case 3: empty voice list is NOT cached; stop() during live say kills child with SIGTERM.
  const f3 = fixture(t);
  const w3 = acquireWriter(f3);
  const rt3 = createRuntime(w3.info.instanceId, runtimeFiles(w3));
  let loadCalls3 = 0;
  const spawned3: Array<readonly string[]> = [];
  let liveFake: ReturnType<typeof createFakeSay> | null = null;
  const v3 = createVoiceService(w3, rt3, {
    platform: "darwin",
    loadVoices: async () => {
      loadCalls3 += 1;
      return loadCalls3 === 1 ? [] : tingting;
    },
    spawnSay: args => {
      spawned3.push(args);
      const fake = createFakeSay(spawned3.length === 1);
      if (spawned3.length === 2) liveFake = fake;
      return fake.proc;
    },
  });
  await v3.setConfig({ enabled: true, ttsMode: "macos_say", ttsVoice: "Tingting" });
  await v3.speak("首次空列表走默认音色");
  assert.deepEqual(spawned3[0], ["--", "首次空列表走默认音色"]);
  const liveSpeak = v3.speak("第二次重新加载并中途停止");
  await poll(async () => liveFake ?? undefined);
  assert.equal(loadCalls3, 2);
  assert.deepEqual(spawned3[1], ["-v", "Tingting", "--", "第二次重新加载并中途停止"]);
  assert.deepEqual(v3.stop(), { stopped: true });
  await assert.rejects(liveSpeak, { code: "cancelled" });
  assert.equal(liveFake!.signals[0], "SIGTERM");
});
