import { mountSource } from "./runtime-resilience-transport-cases.ts";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { crc32 } from "node:zlib";
import { AGY_TOOL_RESULT_MAX_BYTES } from "../packages/runtime/src/protocol.ts";
import { array, configure, environment, model, obj, selection, server, turn } from "./runtime-support.ts";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/axoAAAAASUVORK5CYII=", "base64");
function screenshot(bytes: number) {
  // Add a private, safe-to-copy PNG chunk immediately before IEND; the result is still a 1×1 image.
  const chunk = Buffer.alloc(bytes + 12);
  chunk.writeUInt32BE(bytes, 0);
  chunk.write("piOs", 4);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
  return Buffer.concat([png.subarray(0, -12), chunk, png.subarray(-12)]).toString("base64");
}

// Only the vendor's ACP process is simulated. It calls the real authenticated MCP bridge over HTTP.
const acp = String.raw`
import assert from 'node:assert/strict';
import { createInterface } from 'node:readline';
const observer = process.argv[2];
const send = row => console.log(JSON.stringify({ jsonrpc: '2.0', ...row }));
let bridge;
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  const result = value => send({ id, result: value });
  if (method === 'initialize') {
    result({ protocolVersion: 1, agentCapabilities: { mcpCapabilities: { http: true } } });
  } else if (method === 'session/new') {
    await (${mountSource})(params.mcpServers[0]);
    bridge = params.mcpServers[0];
    result({ sessionId: 'screens', models: { currentModelId: 'chat', availableModels: [{ modelId: 'chat' }] } });
  } else if (method === 'session/prompt') {
    const headers = Object.fromEntries(bridge.headers.map(h => [h.name, h.value]));
    const post = (url, body, extras) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...extras },
      body: JSON.stringify(body) });
    const rpc = async (rpcId, name, args) => {
      const response = await post(bridge.url, { jsonrpc: '2.0', id: rpcId, method: name, params: args }, headers);
      assert.equal(response.status, 200);
      const row = await response.json();
      assert.equal(row.id, rpcId);
      assert.equal(row.error, undefined);
      assert(!row.result.isError, JSON.stringify(row.result));
      return row.result;
    };
    const listed = await rpc('list', 'tools/list');
    assert(listed.tools.some(tool => tool.name === 'department__view'));
    const results = [];
    for (const variant of ['valid', 'malformed', 'oversize', 'nonimage']) {
      results.push(await rpc(variant, 'tools/call', { name: 'department__view', arguments: { variant } }));
    }
    const observed = await post(observer, { results });
    assert.equal(observed.status, 200);
    send({ method: 'session/update', params: { sessionId: params.sessionId,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'MCP截图回执' } } } });
    result({ stopReason: 'end_turn', modelId: 'chat' });
  } else {
    throw Error('unexpected ACP method: ' + method);
  }
}`;

test("ACP 经真实 MCP RPC 交付超出文字预算的截图；文本模型、畸形、非图片与超限结果都不泄漏 base64", async t => {
  const valid = screenshot(AGY_TOOL_RESULT_MAX_BYTES + 1);
  const oversized = screenshot(4 * 1024 * 1024);
  assert(valid.length > AGY_TOOL_RESULT_MAX_BYTES);
  const observations: unknown[] = [];
  const observer = await server(t, (body, res) => { observations.push(body.results); res.end(); });
  for (const supportsImageInput of [true, false]) {
    const h = environment(t, { signedInCli: true, program: () => ({ file: process.execPath,
      args: [join(h.f.testBase, "screen-acp.mjs"), observer.url] }) });
    writeFileSync(join(h.f.testBase, "screen-acp.mjs"), acp, { mode: 0o600 });
    try {
      await configure(h.runtime, { id: "loop", kind: "antigravity", models: [model("chat", {
        requiresIsolatedHome: true, nativeExecution: true, supportsImageInput,
      })] });
      const { session, input } = turn(h, selection(), ["department.view"]);
      const images = { valid, malformed: valid.slice(0, -1) + "!", oversize: oversized, nonimage: "bm90IGFuIGltYWdl" };
      const answer = await session.execute({ ...input, async invoke(_ctx, tool, { variant }) {
        assert.equal(tool, "department.view");
        assert(typeof variant === "string" && Object.hasOwn(images, variant));
        return { value: { variant, image: { mimeType: "image/png", width: 1, height: 1,
          base64: images[variant as keyof typeof images] } } };
      } });
      assert.equal(answer.text, "MCP截图回执");
      const replies = array(observations.at(-1));
      assert.equal(replies.length, 4);
      for (const [i, variant] of Object.keys(images).entries()) {
        const blocks = array(obj(replies[i]).content).map(obj);
        const attached = variant === "valid" && supportsImageInput;
        const text = blocks[0];
        assert.equal(text?.type, "text");
        assert.equal(typeof text?.text, "string");
        assert(String(text?.text).length < 2048);
        const value = obj(JSON.parse(String(text?.text)));
        assert.equal(value.variant, variant);
        assert.deepEqual(value.image, { mediaType: "image/png", width: 1, height: 1, attached,
          ...(!attached ? { reason: supportsImageInput ? "invalid_image" : "model_no_image_input" } : {}) });
        assert.deepEqual(blocks.slice(1), attached ? [{ type: "image", mimeType: "image/png", data: valid }] : []);
      }
    } finally { h.runtime.close(); }
  }
  assert.equal(observations.length, 2);
});
