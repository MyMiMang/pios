import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";
import { connect } from "node:net";
import { request } from "node:http";

const [kind, scenario, ...args] = process.argv.slice(2);
const env = process.env;
const send = row => process.stdout.write(JSON.stringify(row) + "\n");
const rpc = (id, result) => send({ jsonrpc: "2.0", id, result });
const value = flag => { assert(args.includes(flag)); return args[args.indexOf(flag) + 1]; };
let sessionId = randomUUID();
const snapshot = {
  sessionId, home: env.HOME, cwd: process.cwd(), config: env.XDG_CONFIG_HOME, tmp: env.TMPDIR,
  state: env.XDG_STATE_HOME, cache: env.XDG_CACHE_HOME, vendor: env.CODEX_HOME || env.CLAUDE_CONFIG_DIR,
};
assert.equal(env.SENTINEL_PARENT_LOGIN, undefined);
if (scenario.startsWith("pinned:")) {
  const proxy = new URL(env.HTTPS_PROXY);
  assert.equal(proxy.hostname, "127.0.0.1");
  assert.equal(env.HTTP_PROXY, env.HTTPS_PROXY);
  const direct = await new Promise(resolve => {
    const socket = connect(Number(scenario.split(":")[1]), "127.0.0.1");
    socket.once("connect", () => { socket.destroy(); resolve("connected"); });
    socket.once("error", e => resolve(e.code));
  });
  assert.equal(direct, "EPERM");
  snapshot.pinned = await new Promise((resolve, reject) => {
    const auth = "Basic " + Buffer.from(proxy.username + ":" + proxy.password).toString("base64");
    const req = request({ host: proxy.hostname, port: proxy.port, agent: false,
      method: "CONNECT", path: "example.invalid:443", headers: { "Proxy-Authorization": auth } });
    req.once("connect", (res, tunnel) => { tunnel.destroy(); resolve(res.statusCode); });
    req.once("error", reject);
    req.end();
  });
} else assert.equal(env.HTTPS_PROXY, undefined);
assert.equal(env.USERPROFILE, env.HOME);
assert.equal(env.TMPDIR, env.TMP);

async function call(access) {
  const headers = Array.isArray(access.headers)
    ? Object.fromEntries(access.headers.map(h => [h.name, h.value])) : access.headers;
  let id = 0;
  const query = async (method, params, auth = headers.Authorization) => {
    const r = await fetch(access.url, { method: "POST", headers: { Authorization: auth, "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) });
    return r.status === 200 ? (await r.json()).result : r.status;
  };
  assert.equal(await query("tools/list", {}, "Bearer wrong"), 403);
  assert((await query("initialize", { protocolVersion: "2025-06-18" })).capabilities.tools);
  const tools = await query("tools/list", {});
  assert.deepEqual(tools.tools.map(t => t.name), ["department__view"]);
  assert.equal((await query("tools/call", { name: "staffing__assign", arguments: {} })).isError, true);
  const result = await query("tools/call", { name: "department__view", arguments: {} });
  assert.equal(JSON.parse(result.content[0].text).ok, true);
  snapshot.bridge = true;
}

let bridge, started, turnId;
const museLevels = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"];
const museOptions = () => [
  { id: "model", category: "model", type: "select", currentValue: "muse-spark", options: [{ value: "muse-spark" }] },
  { id: "effort", category: "thought_level", type: "select", currentValue: snapshot.effort ?? "medium",
    options: museLevels.map(value => ({ value })) },
];
if (kind === "muse") {
  assert.equal(env.MUSE_NO_AUTO_UPDATE, "1");
  assert.equal(env.MUSE_LOGIN, "0");
  assert.deepEqual(args, ["acp", "--provider", "meta", "--disable-sandbox", "--disable-write", "--disable-shell", "--disable-request-user-input"]);
}
const line = createInterface({ input: process.stdin });
for await (const raw of line) {
  const row = JSON.parse(raw);
  const { method, id, params: p } = row;
  if (kind === "muse") {
    if (method === "initialize") {
      assert.equal(p.protocolVersion, 1);
      rpc(id, { protocolVersion: 1, agentCapabilities: { loadSession: true, promptCapabilities: { image: true },
        mcpCapabilities: { http: true } } });
    } else if (method === "session/new" || method === "session/load") {
      assert.equal(p.cwd, process.cwd());
      assert.equal(p.mcpServers.length, 1);
      [bridge] = p.mcpServers;
      await mountBridge(bridge);
      assert.equal(bridge.type, "http");
      assert.equal(new URL(bridge.url).hostname, "127.0.0.1");
      assert.equal(bridge.headers[0].name, "Authorization");
      snapshot.open = method;
      if (method === "session/load") {
        assert(p.sessionId);
        snapshot.sessionId = sessionId = p.sessionId;
      }
      rpc(id, { sessionId, configOptions: museOptions() });
    } else if (method === "session/set_config_option") {
      assert.equal(p.sessionId, sessionId);
      assert.equal(p.configId, "effort");
      assert(museLevels.includes(p.value));
      snapshot.effort = p.value;
      rpc(id, { configOptions: museOptions() });
    } else if (method === "session/prompt") {
      assert.equal(p.sessionId, sessionId);
      if (scenario.startsWith("failover:")) {
        if (env.HOME === scenario.slice("failover:".length)) {
          send({ jsonrpc: "2.0", id, error: { code: -32000, message: "Usage limit exceeded. Resets in 1h" } });
        } else {
          send({ method: "session/update", params: { sessionId, update: { sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "备号成功" } } } });
          rpc(id, { stopReason: "end_turn", modelId: "muse-spark" });
        }
        continue;
      }
      started = id;
      snapshot.prompt = p.prompt;
      send({ id: 102, method: "session/request_permission", params: { sessionId,
        toolCall: { toolCallId: "builtin", title: "run_command", kind: "execute" },
        options: [{ kind: "allow_once", optionId: "yes" }, { kind: "reject_once", optionId: "no" }] } });
    } else if (id === 102) {
      assert.deepEqual(row.result.outcome, { outcome: "selected", optionId: "no" });
      snapshot.denied = true;
      send({ id: 103, method: "session/request_permission", params: { sessionId,
        toolCall: { toolCallId: "approved", title: "mcp_pios_department__view", kind: "other" },
        options: [{ kind: "allow_once", optionId: "yes" }, { kind: "reject_once", optionId: "no" }] } });
    } else if (id === 103) {
      assert.deepEqual(row.result.outcome, { outcome: "selected", optionId: "yes" });
      await call(bridge);
      const update = update => send({ method: "session/update", params: { sessionId, update } });
      update({ sessionUpdate: "session_info_update" });
      update({ sessionUpdate: "available_commands_update", availableCommands: [] });
      update({ sessionUpdate: "usage_update", inputTokens: 18, cachedInputTokens: 9, outputTokens: 3 });
      const json = JSON.stringify(snapshot);
      for (const text of [json.slice(0, 32), json.slice(32)]) {
        update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
      }
      rpc(started, { stopReason: "end_turn", modelId: "muse-spark" });
    } else assert.fail("unexpected Muse request: " + method);
    continue;
  }
  if (kind === "claude-code") {
    assert.equal(row.type, "user");
    assert(args.includes("--strict-mcp-config") && args.includes("--no-session-persistence"));
    assert.equal(value("--tools"), "");
    assert.equal(value("--effort"), "high");
    assert.equal(value("--setting-sources"), "");
    assert.equal(value("--allowedTools"), "mcp__pios__department__view");
    assert.equal(readFileSync(value("--system-prompt-file"), "utf8"), "派司");
    assert.equal(env.DISABLE_AUTOUPDATER, "1");
    await call(JSON.parse(readFileSync(value("--mcp-config"), "utf8")).mcpServers.pios);
    send({ type: "assistant", message: { model: "real-revision" } });
    send({ type: "stream_event", event: { type: "content_block_delta",
      delta: { type: "text_delta", text: JSON.stringify(snapshot) } } });
    send({ type: "result", result: "duplicate", subtype: "success", usage: { input_tokens: 5, output_tokens: 3 } });
    continue;
  }
  if (kind === "codex") {
    assert.equal(args[0], "app-server");
    assert(args.includes("features.shell_tool=false") && args.includes("mcp_servers={}"));
    if (method === "initialize") { assert(p.capabilities.experimentalApi); rpc(id, {}); }
    if (method === "model/list") {
      if (!p.cursor) rpc(id, { data: [{ hidden: true, id: "chat" }], nextCursor: "page2" });
      else {
        assert.equal(p.cursor, "page2");
        const levels = scenario === "stale" ? ["medium"] : ["ultra", "persistent"];
        rpc(id, { data: [{ id: "chat", supportedReasoningEfforts: levels.map(reasoningEffort => ({ reasoningEffort })),
          serviceTiers: [{ id: "fast" }] }] });
      }
    }
    if (method === "thread/start") {
      assert.notEqual(scenario, "stale");
      assert.equal(p.sandbox, "read-only");
      assert.equal(p.approvalPolicy, "never");
      assert.equal(p.cwd, process.cwd());
      assert.equal(p.ephemeral, scenario === "once");
      if (p.ephemeral) assert.equal(p.dynamicTools, undefined);
      else assert.deepEqual(p.dynamicTools.map(t => t.name), ["department__view"]);
      rpc(id, { thread: { id: sessionId }, model: p.model });
    }
    const final = () => {
      send({ method: "thread/tokenUsage/updated", params: { threadId: sessionId, tokenUsage: { total: { inputTokens: 5, outputTokens: 3 } } } });
      send({ method: "item/agentMessage/delta", params: { threadId: sessionId, turnId, delta: JSON.stringify(snapshot) } });
      send({ method: "turn/completed", params: { threadId: sessionId,
        turn: { id: turnId, status: "completed", serviceTier: "default" } } });
    };
    if (method === "turn/start") {
      assert.equal(p.threadId, sessionId);
      assert.equal(p.serviceTierForTurn, "priority");
      assert(["ultra", "persistent"].includes(p.effort));
      snapshot.effort = p.effort;
      turnId = randomUUID();
      rpc(id, { turn: { id: turnId } });
      if (scenario === "hold") {
        send({ method: "item/agentMessage/delta", params: { threadId: sessionId, delta: "ready" } });
      } else if (scenario === "once") final();
      else send({ id: 84, method: "item/commandExecution/requestApproval", params: { threadId: sessionId } });
    } else if (id === 84) {
      assert.equal(row.result.decision, "decline");
      send({ id: 85, method: "item/tool/call", params: { threadId: sessionId, turnId,
        callId: "tool1", tool: "department__view", arguments: {} } });
    } else if (id === 85) {
      assert(row.result.success && JSON.parse(row.result.contentItems[0].text).ok);
      snapshot.bridge = true;
      final();
    }
    continue;
  }
  assert.equal(args[0], "acp");
  if (kind === "opencode") {
    assert.equal(env.OPENCODE_DISABLE_AUTOUPDATE, "1");
    assert.equal(env.OPENCODE_DISABLE_PROJECT_CONFIG, "1");
    const cfg = JSON.parse(readFileSync(env.OPENCODE_CONFIG, "utf8"));
    assert.deepEqual(cfg.permission, { "*": "deny", pios_department__view: "allow" });
    assert.equal(cfg.autoupdate, false);
    assert.equal(cfg.share, "disabled");
    assert.equal(value("--cwd"), process.cwd());
  } else {
    assert.equal(env.XDG_CONFIG_HOME, join(env.HOME, ".config"));
    assert.equal(env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE, "1");
  }
  const split = scenario.startsWith("split");
  let currentModel = scenario === "split-current" ? "family" : "other";
  let currentLevel = "low";
  const splitOptions = () => {
    const modelOpt = { id: "model", category: "model", currentValue: currentModel, options: [
      { value: "other" }, { value: "family" }, { value: "solo" },
    ] };
    if (currentModel === "solo" || (currentModel === "family" && scenario === "split-no-effort")) return [modelOpt];
    const levels = currentModel === "family" && scenario !== "split-stale-effort"
      ? [{ value: "low" }, { value: "high" }] : [{ value: "low" }];
    return [modelOpt, { id: "thought_level", category: "thought_level", currentValue: currentLevel, options: levels }];
  };
  const options = split ? splitOptions() : [{ id: "model", category: "model", currentValue: "different", options: [
    { value: "chat" }, { value: "family-wire-h" },
  ] }, { id: "effort", category: "thought_level", options: [{ value: scenario === "stale" ? "low" : "high" }] }];
  if (method === "initialize") rpc(id, { protocolVersion: 1, agentCapabilities: { mcpCapabilities: { http: true } } });
  if (method === "session/new") {
    assert.equal(p.cwd, process.cwd());
    bridge = p.mcpServers[0];
    await mountBridge(bridge);
    if (bridge) assert(Array.isArray(bridge.headers) && bridge.headers[0].name === "Authorization");
    const extra = split ? { models: { currentModelId: currentModel === "family" ? "family-wire-l" : "other-low",
      availableModels: [{ modelId: "family-wire-l" }, { modelId: "family-wire-h" }, { modelId: "solo" }] } } : {};
    rpc(id, { sessionId, configOptions: options, ...extra });
  }
  if (method === "session/set_config_option") {
    assert.equal(p.sessionId, sessionId);
    snapshot[p.configId] = p.value;
    snapshot.steps = [...(snapshot.steps ?? []), [p.configId, p.value]];
    if (split) {
      if (p.configId === "model") { currentModel = p.value; currentLevel = "low"; }
      if (p.configId === "thought_level") currentLevel = p.value;
      rpc(id, { configOptions: splitOptions() });
    } else rpc(id, {});
  }
  if (method === "session/prompt") {
    assert.equal(p.sessionId, sessionId);
    started = id;
    send({ id: 102, method: "session/request_permission", params: { sessionId } });
  } else if (id === 102) {
    assert.equal(row.result.outcome.outcome, "cancelled");
    if (bridge) await call(bridge);
    const update = (s, text) => send({ method: "session/update", params: { sessionId: s,
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } } });
    update("other", "unexpected");
    update(sessionId, JSON.stringify(snapshot));
    if (scenario === "hold") continue;
    rpc(started, { stopReason: "end_turn", modelId: snapshot.model, usage: { inputTokens: 5, outputTokens: 3 } });
  }
}

async function mountBridge(server) {
  if (!server) return;
  for (const [id, method] of ['initialize', 'notifications/initialized', 'tools/list'].entries()) {
    const response = await fetch(server.url, { method: 'POST', headers: { Authorization: server.headers[0].value },
      body: JSON.stringify({ jsonrpc: '2.0', method, id: id === 1 ? undefined : id, params: { protocolVersion: '2025-06-18' } }) });
    if (id === 1 ? response.status !== 202 : !response.ok || !(await response.json()).result) throw Error('MCP ' + method);
  }
}
