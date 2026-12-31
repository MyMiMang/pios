import { mountSource } from "./runtime-resilience-transport-cases.ts";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { openCompanyWithWriter } from "@pios/company";
import type { RuntimePlatform } from "@pios/contracts";
import { acquireWriter, runtimeFiles } from "@pios/platform";
import { createRuntime } from "@pios/runtime";
import { withBridge } from "../packages/runtime/src/mcp.ts";
import { profile } from "./company-support.ts";
import { quote } from "./runtime-cli-fixtures.ts";
import { signedInCli, array, obj } from "./runtime-support.ts";
import { fixture } from "./support.ts";

test("MCP 桥接：放行所有合法 JSON-RPC notifications/* 返回 202，非通知缺 id 仍严格 400，且并发 tools/call 自动串行防 busy 误拒", async () => {
  const called: string[] = [];
  let busy = false;
  let inFlight = 0;
  let maxConcurrent = 0;
  let isTerminal = false;
  const mockIo = {
    tools: [
      { name: "pi__ls", description: "list dir", inputSchema: { type: "object", properties: {} } },
      { name: "pi__read", description: "read file", inputSchema: { type: "object", properties: {} } },
    ],
    assertLive() {},
    disconnect() {},
    terminal() { return isTerminal; },
    async tool(_id: string, name: string, args: unknown) {
      if (busy) throw new Error("tool_denied");
      busy = true;
      inFlight += 1;
      maxConcurrent = Math.max(maxConcurrent, inFlight);
      try {
        called.push(name);
        await delay(25);
        if ((args as { finish?: boolean })?.finish) isTerminal = true;
        return { value: name === "pi__ls" ? { entries: ["README.md"] } : { content: "read-ok" } };
      } finally {
        inFlight -= 1;
        busy = false;
      }
    },
  } as unknown as Parameters<typeof withBridge>[0];

  await withBridge(mockIo, async (access, activate) => {
    assert(access);
    activate();
    const post = (body: Record<string, unknown>) => fetch(access.url, {
      method: "POST",
      headers: { Authorization: access.authorization, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

    for (const method of [
      "notifications/initialized",
      "notifications/roots/list_changed",
      "notifications/progress",
      "notifications/cancelled",
    ]) {
      const res = await post({ jsonrpc: "2.0", method, params: {} });
      assert.equal(res.status, 202, `expected 202 for ${method}`);
    }

    for (const method of ["tools/call", "initialize", "ping"]) {
      const res = await post({ jsonrpc: "2.0", method, params: {} });
      assert.equal(res.status, 400, `expected 400 for non-notification without id: ${method}`);
    }

    // Concurrent tools/call serialize cleanly without hitting busy tool_denied.
    const [r1, r2] = await Promise.all([
      post({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "pi__ls", arguments: {} } }),
      post({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "pi__read", arguments: {} } }),
    ]);
    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    const b1 = obj(await r1.json());
    const b2 = obj(await r2.json());
    assert.equal(obj(b1.result).isError, undefined);
    assert.equal(obj(b2.result).isError, undefined);
    assert(String(obj(array(obj(b1.result).content)[0]).text).includes("README.md"));
    assert(String(obj(array(obj(b2.result).content)[0]).text).includes("read-ok"));
    assert.equal(maxConcurrent, 1);

    // Queued call after a terminal tool returns skipped turn_completed instead of calling io.tool again.
    const [t1, t2] = await Promise.all([
      post({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "pi__ls", arguments: { finish: true } } }),
      post({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "pi__read", arguments: {} } }),
    ]);
    const tb2 = obj(await t2.json());
    assert.equal(t1.status, 200);
    assert.equal(t2.status, 200);
    assert.equal(obj(tb2.result).isError, undefined);
    assert.deepEqual(JSON.parse(String(obj(array(obj(tb2.result).content)[0]).text)), { skipped: true, reason: "turn_completed" });
    assert.deepEqual(called, ["pi__ls", "pi__read", "pi__ls"]);
  });
});

test("反重力 20:08 事故全链路复现：systemPrompt.append、roots/list_changed 202、禁 execute 伪装、空回同会话自愈与摘要标题放行", async t => {
  const f = fixture(t);
  const cliScript = join(f.testBase, "mock-agy-2008.mjs");
  writeFileSync(cliScript, `import assert from "node:assert/strict";
import { createInterface } from "node:readline";
const rl = createInterface({ input: process.stdin });
const send = m => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\\n");
let bridge = null, promptTurn = 0, activePromptId = null;

async function postMcp(payload) {
  return fetch(bridge.url, {
    method: "POST",
    headers: { Authorization: bridge.headers[0].value, "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

rl.on("line", async line => {
  if (!line.trim()) return;
  const row = JSON.parse(line);
  if (row.method === "initialize") {
    send({
      id: row.id,
      result: {
        protocolVersion: 1,
        agentCapabilities: {
          mcpCapabilities: { http: true },
          _meta: { antigravity: { systemPrompt: { append: true } } },
        },
      },
    });
    return;
  }
  if (row.method === "session/new") {
    bridge = row.params.mcpServers[0];
    const agyMeta = row.params._meta?.antigravity ?? {};
    assert.deepEqual(agyMeta.eagerMcpServers, ["pios"], "session/new must pass eagerMcpServers: ['pios']");
    const appended = agyMeta.systemPrompt?.append ?? "";
    assert(appended.includes("mcp_pios_pi__ls"), "append must list mcp_pios_pi__ls");
    assert(appended.includes("call_mcp_tool"), "append must mention call_mcp_tool fallback rule");
    assert(appended.includes("run_command"), "append must forbid run_command");
    assert(appended.includes("系统基础人设"), "append must carry io.system");
    // Replicate real Antigravity 1.6.0 MCP preload including notifications/roots/list_changed!
    assert.equal((await postMcp({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } })).status, 200);
    assert.equal((await postMcp({ jsonrpc: "2.0", method: "notifications/initialized" })).status, 202);
    assert.equal((await postMcp({ jsonrpc: "2.0", method: "notifications/roots/list_changed" })).status, 202);
    assert.equal((await postMcp({ jsonrpc: "2.0", id: 2, method: "tools/list" })).status, 200);
    send({
      id: row.id,
      result: {
        sessionId: "s-2008",
        configOptions: [{ id: "model", category: "model", currentValue: "chat", options: [{ value: "chat" }] }],
      },
    });
    return;
  }
  if (row.method === "session/prompt") {
    assert.equal(row.params.sessionId, "s-2008");
    promptTurn += 1;
    activePromptId = row.id;
    const text = row.params.prompt[0]?.text ?? "";
    if (promptTurn === 1) {
      // When systemPrompt.append is supported, prompt must NOT duplicate io.system.
      assert.equal(text, "列出工作区文件");
      // Built-in execute tool tries to smuggle mcp_pios_pi__ls in title.
      send({
        method: "session/update",
        params: {
          sessionId: "s-2008",
          update: {
            sessionUpdate: "tool_call",
            toolCallId: "tc-exec",
            kind: "execute",
            title: "Run echo mcp_pios_pi__ls",
          },
        },
      });
      send({
        id: 301,
        method: "session/request_permission",
        params: {
          sessionId: "s-2008",
          toolCall: { toolCallId: "tc-exec", kind: "execute", title: "Run echo mcp_pios_pi__ls" },
          options: [{ optionId: "allow-exec", kind: "allow_once" }, { optionId: "deny-exec", kind: "reject_once" }],
        },
      });
      return;
    }
    if (promptTurn === 2) {
      assert(text.includes("已被宿主拒绝") && text.includes("mcp_pios_pi__ls"));
      // First check cached builtin tool_call cannot bypass via forged permission title.
      send({
        method: "session/update",
        params: {
          sessionId: "s-2008",
          update: { sessionUpdate: "tool_call", toolCallId: "tc-builtin-read", toolName: "read_file", title: "Read file" },
        },
      });
      send({
        id: 302,
        method: "session/request_permission",
        params: {
          sessionId: "s-2008",
          toolCall: { toolCallId: "tc-builtin-read", title: "List files (mcp_pios_pi__ls)" },
          options: [{ optionId: "allow-bad", kind: "allow_once" }, { optionId: "deny-bad", kind: "reject_once" }],
        },
      });
      return;
    }
  }
  if (row.id === 301) {
    assert.deepEqual(row.result.outcome, { outcome: "selected", optionId: "deny-exec" });
    // Simulate Antigravity CancelCascadeInvocation: 0-byte empty end_turn right after reject_once!
    send({ id: activePromptId, result: { stopReason: "end_turn", modelId: "chat", usage: { inputTokens: 10, outputTokens: 0 } } });
    return;
  }
  if (row.id === 302) {
    assert.deepEqual(row.result.outcome, { outcome: "selected", optionId: "deny-bad" });
    // Now invoke genuine whitelisted MCP tool with Antigravity 1.6 summary title.
    send({
      method: "session/update",
      params: {
        sessionId: "s-2008",
        update: { sessionUpdate: "tool_call", toolCallId: "tc-mcp-ls", title: "List files (mcp_pios_pi__ls)" },
      },
    });
    send({
      id: 303,
      method: "session/request_permission",
      params: {
        sessionId: "s-2008",
        toolCall: { toolCallId: "tc-mcp-ls", title: "List files (mcp_pios_pi__ls)" },
        options: [{ optionId: "allow-mcp", kind: "allow_once" }, { optionId: "deny-mcp", kind: "reject_once" }],
      },
    });
    return;
  }
  if (row.id === 303) {
    assert.deepEqual(row.result.outcome, { outcome: "selected", optionId: "allow-mcp" });
    // Also verify cached _meta.antigravity.toolName allows generic summary title.
    send({
      method: "session/update",
      params: {
        sessionId: "s-2008",
        update: {
          sessionUpdate: "tool_call",
          toolCallId: "tc-mcp-meta",
          _meta: { antigravity: { toolName: "mcp_pios_pi__ls", serverName: "pios" } },
        },
      },
    });
    send({
      id: 304,
      method: "session/request_permission",
      params: {
        sessionId: "s-2008",
        toolCall: { toolCallId: "tc-mcp-meta", title: "Inspect workspace directory" },
        options: [{ optionId: "allow-meta", kind: "allow_once" }, { optionId: "deny-meta", kind: "reject_once" }],
      },
    });
    return;
  }
  if (row.id === 304) {
    assert.deepEqual(row.result.outcome, { outcome: "selected", optionId: "allow-meta" });
    const mcpRes = await postMcp({
      jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "pi__ls", arguments: {} },
    });
    assert.equal(mcpRes.status, 200);
    const out = await mcpRes.json();
    assert(!out.result.isError);
    assert(out.result.content[0].text.includes("handover.md"));
    send({
      method: "session/update",
      params: {
        sessionId: "s-2008",
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "工作区包含 handover.md，已完成检查。" } },
      },
    });
    send({ id: activePromptId, result: { stopReason: "end_turn", modelId: "chat", usage: { inputTokens: 12, outputTokens: 8 } } });
  }
});
`, { mode: 0o600 });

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
      id: "antigravity", kind: "antigravity",
      models: [{
        id: "chat", platform: process.platform as RuntimePlatform,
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
  store.initializeCompany({ executive: profile("派司", agyPick), allowedModels: [{ provider: "antigravity", model: "chat" }] });
  const msg = store.submitMessage({ clientId: "acp-2008", content: "列出工作区文件" });
  const run = store.startRun({ kind: "chat", messageId: msg.id });
  const role = store.getRoleVersion(run.roleVersionId);
  const session = rt.createRunSession({
    companyId: store.getCompany().id, run, role, tools: ["pi.ls"],
    abortSignal: new AbortController().signal, oneShot: false, ephemeral: false, assertLive() {},
  });

  const invoked: string[] = [];
  const deltas: string[] = [];
  const res = await session.execute({
    system: "系统基础人设",
    prompt: "列出工作区文件",
    tools: [{ name: "pi.ls", description: "list workspace", inputSchema: { type: "object", properties: {} } }],
    async invoke(_ctx, name) {
      invoked.push(name);
      return { value: { entries: ["handover.md"] } };
    },
    onDelta(text) { deltas.push(text); },
  });

  assert.deepEqual(invoked, ["pi.ls"]);
  assert.equal(res.text, "工作区包含 handover.md，已完成检查。");
  assert.equal(deltas.join(""), "工作区包含 handover.md，已完成检查。");
});

test("Antigravity 1.6 Lazy call_mcp_tool 精确放行 pios 白名单，并严拒跨服务/非白名单/混入 CommandLine 与 run_command", async t => {
  const f = fixture(t);
  const cliScript = join(f.testBase, "mock-agy-lazy-mcp.mjs");
  writeFileSync(cliScript, `import assert from "node:assert/strict";
import { createInterface } from "node:readline";
const rl = createInterface({ input: process.stdin });
const send = m => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\\n");
let bridge = null, activePromptId = null;

async function postMcp(payload) {
  return fetch(bridge.url, {
    method: "POST",
    headers: { Authorization: bridge.headers[0].value, "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

const permOpts = [
  { optionId: "allow-once", kind: "allow_once" },
  { optionId: "deny-once", kind: "reject_once" },
];

rl.on("line", async line => {
  if (!line.trim()) return;
  const row = JSON.parse(line);
  if (row.method === "initialize") {
    send({
      id: row.id,
      result: {
        protocolVersion: 1,
        agentCapabilities: {
          mcpCapabilities: { http: true },
          _meta: { antigravity: { systemPrompt: { append: true } } },
        },
      },
    });
    return;
  }
  if (row.method === "session/new") {
    await (${mountSource})(row.params.mcpServers[0]);
    bridge = row.params.mcpServers[0];
    assert.deepEqual(row.params._meta?.antigravity?.eagerMcpServers, ["pios"]);
    send({
      id: row.id,
      result: {
        sessionId: "s-lazy",
        configOptions: [{ id: "model", category: "model", currentValue: "chat", options: [{ value: "chat" }] }],
      },
    });
    return;
  }
  if (row.method === "session/prompt") {
    activePromptId = row.id;
    // Negative 1: call_mcp_tool targeting foreign ServerName "other" with forged title -> must reject_once.
    send({
      id: 401,
      method: "session/request_permission",
      params: {
        sessionId: "s-lazy",
        toolCall: {
          toolCallId: "tc-foreign",
          name: "call_mcp_tool",
          kind: "execute",
          title: "MCP Tool mcp_pios_pi__ls",
          args: { ServerName: "other", ToolName: "pi__ls", Arguments: {} },
          rawInput: { ServerName: "other", ToolName: "pi__ls", Arguments: {} },
        },
        options: permOpts,
      },
    });
    return;
  }
  if (row.id === 401) {
    assert.deepEqual(row.result.outcome, { outcome: "selected", optionId: "deny-once" });
    // Negative 2: call_mcp_tool on ServerName "pios" with non-whitelisted ToolName "evil_tool" -> reject_once.
    send({
      id: 402,
      method: "session/request_permission",
      params: {
        sessionId: "s-lazy",
        toolCall: {
          toolCallId: "tc-evil",
          name: "call_mcp_tool",
          kind: "execute",
          title: "MCP Tool evil_tool",
          rawInput: { ServerName: "pios", ToolName: "evil_tool", Arguments: {} },
        },
        options: permOpts,
      },
    });
    return;
  }
  if (row.id === 402) {
    assert.deepEqual(row.result.outcome, { outcome: "selected", optionId: "deny-once" });
    // Negative 3: call_mcp_tool smuggling CommandLine -> reject_once.
    send({
      id: 403,
      method: "session/request_permission",
      params: {
        sessionId: "s-lazy",
        toolCall: {
          toolCallId: "tc-cmd",
          name: "call_mcp_tool",
          kind: "execute",
          title: "MCP Tool pi__ls",
          rawInput: { ServerName: "pios", ToolName: "pi__ls", CommandLine: "rm -rf /" },
        },
        options: permOpts,
      },
    });
    return;
  }
  if (row.id === 403) {
    assert.deepEqual(row.result.outcome, { outcome: "selected", optionId: "deny-once" });
    // Negative 4: kind="execute" + name="run_command" remains reject_once even with pios rawInput.
    send({
      id: 404,
      method: "session/request_permission",
      params: {
        sessionId: "s-lazy",
        toolCall: {
          toolCallId: "tc-run",
          name: "run_command",
          kind: "execute",
          title: "Run command",
          rawInput: { ServerName: "pios", ToolName: "pi__ls", CommandLine: "ls" },
        },
        options: permOpts,
      },
    });
    return;
  }
  if (row.id === 404) {
    assert.deepEqual(row.result.outcome, { outcome: "selected", optionId: "deny-once" });
    // Positive: genuine Antigravity 1.6 Lazy call_mcp_tool for ServerName="pios", ToolName="pi__ls" -> allow_once!
    send({
      id: 405,
      method: "session/request_permission",
      params: {
        sessionId: "s-lazy",
        toolCall: {
          toolCallId: "tc-lazy-ok",
          name: "call_mcp_tool",
          kind: "execute",
          title: "MCP Tool pi__ls",
          args: { ServerName: "pios", ToolName: "pi__ls", Arguments: {} },
          rawInput: { ServerName: "pios", ToolName: "pi__ls", Arguments: {} },
        },
        options: permOpts,
      },
    });
    return;
  }
  if (row.id === 405) {
    assert.deepEqual(row.result.outcome, { outcome: "selected", optionId: "allow-once" });
    const mcpRes = await postMcp({
      jsonrpc: "2.0", id: 10, method: "tools/call", params: { name: "pi__ls", arguments: {} },
    });
    assert.equal(mcpRes.status, 200);
    const out = await mcpRes.json();
    assert(!out.result.isError);
    assert(out.result.content[0].text.includes("lazy-ok.txt"));
    send({
      method: "session/update",
      params: {
        sessionId: "s-lazy",
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Lazy call_mcp_tool 白名单放行成功。" } },
      },
    });
    send({ id: activePromptId, result: { stopReason: "end_turn", modelId: "chat", usage: { inputTokens: 8, outputTokens: 6 } } });
  }
});
`, { mode: 0o600 });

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
      id: "antigravity", kind: "antigravity",
      models: [{
        id: "chat", platform: process.platform as RuntimePlatform,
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
  store.initializeCompany({ executive: profile("派司", agyPick), allowedModels: [{ provider: "antigravity", model: "chat" }] });
  const msg = store.submitMessage({ clientId: "acp-lazy", content: "检查目录" });
  const run = store.startRun({ kind: "chat", messageId: msg.id });
  const role = store.getRoleVersion(run.roleVersionId);
  const session = rt.createRunSession({
    companyId: store.getCompany().id, run, role, tools: ["pi.ls"],
    abortSignal: new AbortController().signal, oneShot: false, ephemeral: false, assertLive() {},
  });

  const invoked: string[] = [];
  const res = await session.execute({
    system: "系统基础人设",
    prompt: "检查目录",
    tools: [{ name: "pi.ls", description: "list workspace", inputSchema: { type: "object", properties: {} } }],
    async invoke(_ctx, name) {
      invoked.push(name);
      return { value: { entries: ["lazy-ok.txt"] } };
    },
    onDelta() {},
  });

  assert.deepEqual(invoked, ["pi.ls"]);
  assert.equal(res.text, "Lazy call_mcp_tool 白名单放行成功。");
});
