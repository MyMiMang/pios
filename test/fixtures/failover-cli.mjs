import assert from "node:assert/strict";
import { appendFileSync } from "node:fs";
import { basename, dirname } from "node:path";
import { createInterface } from "node:readline";

const [kind, plan, trace] = process.argv.slice(2);
const scope = basename(dirname(process.env.HOME));
assert.match(scope, /^[a-f0-9]{64}$/);
const { mode, account, chunks, stopReason, deliver } = JSON.parse(plan)[scope];
appendFileSync(trace, JSON.stringify({ account, cwd: process.cwd(), home: process.env.HOME }) + "\n");
const send = row => process.stdout.write(JSON.stringify(row) + "\n");
const secret = "private-error-canary";
const threadId = "thread", turnId = "turn", sessionId = "acp";
let bridge;
for await (const raw of createInterface({ input: process.stdin })) {
  const { method, id, type, params } = JSON.parse(raw);
  const ok = result => send({ jsonrpc: "2.0", id, result });
  const fail = error => send({ jsonrpc: "2.0", id, error: { message: secret, ...error } });
  if (kind === "claude-code") {
    assert.equal(type, "user");
    if (mode === "claude") send({ type: "result", subtype: "success", is_error: true,
      result: secret, errors: [{ type: "overloaded_error", retry_after_ms: 34000 }] });
    else send({ type: "result", subtype: "success", result: "ok" });
  } else if (kind === "codex") {
    if (method === "initialize") ok({});
    if (method === "account/read") ok({ loggedIn: mode !== "logged-out" });
    if (method === "account/rateLimits/read") fail({ code: -32601 });
    if (method === "model/list") {
      if (mode === "login") fail({ code: 401, message: "login required rate_limit " + secret });
      else if (mode === "rpc") fail({ code: 429, data: { retryAfterMs: 34000 } });
      else ok({ data: [{ id: mode === "other" ? "other" : "chat", supportsTools: mode !== "no-tools", supportsImageInput: true }] });
    }
    if (method === "thread/start") ok({ thread: { id: threadId }, model: "chat" });
    if (method === "turn/start") {
      ok({ turn: { id: turnId } });
      const failed = mode === "codex" || mode === "rate";
      if (!failed) send({ method: "item/agentMessage/delta", params: { threadId, turnId, delta: "ok" } });
      const error = { message: secret, codexErrorInfo: mode === "rate" ? "rate_limit" : "UsageLimitExceeded",
        additionalDetails: { resetsInSeconds: 34 } };
      send({ method: "turn/completed", params: { threadId,
        turn: { id: turnId, status: failed ? "failed" : "completed", ...(failed ? { error } : {}) } } });
    }
  } else {
    if (method === "initialize") ok({ protocolVersion: 1, agentCapabilities: { mcpCapabilities: { http: true } } });
    if (method === "session/new") {
      if (mode === "grpc") fail({ code: 8, data: { status: "RESOURCE_EXHAUSTED", retry_after: 34 } });
      else {
        bridge = params.mcpServers[0];
        await mountBridge(bridge);
        ok({ sessionId, models: { currentModelId: "chat", availableModels: [{ modelId: "chat" }] } });
      }
    }
    if (method === "session/prompt") {
      if (mode === "acp") fail({ code: 429, data: { retryAfterMs: 34000 } });
      else {
        for (const text of chunks ?? ["ok"]) send({ method: "session/update", params: { sessionId,
          update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } } });
        if (deliver) {
          assert(bridge);
          const response = await fetch(bridge.url, { method: "POST", headers: {
            ...Object.fromEntries(bridge.headers.map(h => [h.name, h.value])), "Content-Type": "application/json",
          }, body: JSON.stringify({ jsonrpc: "2.0", id: "submit", method: "tools/call", params: {
            name: "artifact__submit", arguments: { artifact: deliver },
          } }) });
          assert.equal(response.status, 200);
          const reply = (await response.json()).result;
          assert.notEqual(reply.isError, true, JSON.stringify(reply));
          assert.deepEqual(JSON.parse(reply.content[0].text), { accepted: true });
        }
        ok({ stopReason: stopReason ?? "end_turn" });
      }
    }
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
