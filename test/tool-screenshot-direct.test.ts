import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { crc32 } from "node:zlib";
import { createPiDirectPerform } from "@pios/pi-adapter";
import { api, array, configure, environment, model, obj, server, turn, type Json } from "./runtime-support.ts";

const kinds = ["openai", "openai-compatible", "openai-responses", "anthropic", "gemini"] as const;
type Kind = typeof kinds[number];
const mediaType = "image/png";
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/axoAAAAASUVORK5CYII=", "base64");
const tool = "department.view", wireName = "department__view", finish = "已看到工具截图";

function screenshot(serial: number) {
  // Distinct valid 1×1 PNGs beyond the SDK's 32 KiB tool-text budget, not data URLs in text.
  const chunk = Buffer.alloc(32_768 + 12, serial);
  chunk.writeUInt32BE(chunk.length - 12);
  chunk.write("piOs", 4);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
  return Buffer.concat([png.subarray(0, -12), chunk, png.subarray(-12)]).toString("base64");
}

function response(kind: Kind, round: number, rounds: number): Json {
  const done = round === rounds, id = `screen-${round}`, args = { round };
  switch (kind) {
    case "anthropic": return { stop_reason: done ? "end_turn" : "tool_use",
      content: [done ? { type: "text", text: finish } : { type: "tool_use", id, name: wireName, input: args }] };
    case "gemini": return { candidates: [{ finishReason: "STOP", content: { role: "model",
      parts: [done ? { text: finish } : { functionCall: { id, name: wireName, args } }] } }] };
    case "openai-responses": return { status: "completed", output: [done
      ? { type: "message", role: "assistant", content: [{ type: "output_text", text: finish }] }
      : { type: "function_call", call_id: id, name: wireName, arguments: JSON.stringify(args) }] };
    default: return { choices: [{ finish_reason: done ? "stop" : "tool_calls", message: done ? { content: finish }
      : { content: null, tool_calls: [{ id, type: "function", function: { name: wireName, arguments: JSON.stringify(args) } }] } }] };
  }
}

function assertRequest(kind: Kind, body: Json, round: number, images: readonly string[], supportsImageInput: boolean) {
  const dialog = array(kind === "gemini" ? body.contents : kind === "openai-responses" ? body.input : body.messages).map(obj);
  const results = dialog.flatMap((message, i) => {
    if (kind === "anthropic" && message.role === "user") {
      return array(message.content).map(obj).filter(block => block.type === "tool_result").map(block => {
        const content = block.content;
        if (typeof content === "string") return { id: block.tool_use_id, text: content, images: [] };
        const [text, ...pictures] = array(content).map(obj);
        assert.equal(text?.type, "text");
        return { id: block.tool_use_id, text: text?.text, images: pictures.map(picture => {
          assert.equal(picture.type, "image");
          const source = obj(picture.source);
          assert.equal(source.type, "base64");
          assert.equal(source.media_type, mediaType);
          return source.data;
        }) };
      });
    }
    let id: unknown, text: unknown;
    if (kind === "gemini") {
      if (message.role !== "user") return [];
      const [part] = array(message.parts).map(obj);
      if (!part?.functionResponse) return [];
      const result = obj(part.functionResponse);
      assert.equal(result.name, wireName);
      id = result.id; text = obj(result.response).result;
    } else if (kind === "openai-responses" && message.type === "function_call_output") {
      id = message.call_id; text = message.output;
    } else if (message.role === "tool") {
      id = message.tool_call_id; text = message.content;
    } else return [];
    const next = dialog[i + 1];
    const parts = next?.role === "user" && (kind === "gemini" ? next.parts : next.content);
    const pictures = Array.isArray(parts) ? parts.map(obj).slice(1).map(part => {
      if (kind === "gemini") {
        const image = obj(part.inlineData);
        assert.equal(image.mimeType, mediaType);
        return image.data;
      }
      const url = kind === "openai-responses" ? part.image_url : obj(part.image_url).url;
      assert.equal(part.type, kind === "openai-responses" ? "input_image" : "image_url");
      assert(typeof url === "string" && url.startsWith(`data:${mediaType};base64,`));
      return url.slice(`data:${mediaType};base64,`.length);
    }) : [];
    return [{ id, text, images: pictures }];
  });
  assert.equal(results.length, round);
  for (const [i, result] of results.entries()) {
    assert.equal(result.id, `screen-${i}`);
    assert(typeof result.text === "string" && result.text.length < 512);
    const frame = images[i];
    assert.deepEqual(JSON.parse(result.text), frame ? { round: i, image: { mediaType, width: 1, height: 1,
      attached: supportsImageInput, ...(!supportsImageInput ? { reason: "model_no_image_input" } : {}) } } : { round: i });
    assert.deepEqual(result.images, frame && supportsImageInput && i >= round - 2 ? [frame] : []);
  }
  const json = JSON.stringify(body);
  for (const [i, image] of images.entries()) {
    assert.equal(json.includes(image), supportsImageInput && i < round && i >= round - 2, `image ${i} after ${round} tool rounds`);
  }
}

async function exercise(t: TestContext, kind: Kind, viaPi: boolean, supportsImageInput: boolean) {
  const images = Array.from({ length: supportsImageInput ? 3 : 1 }, (_, i) => screenshot(i + 1));
  const rounds = supportsImageInput ? 5 : 1; // Two text-only rounds also age out the last screenshot.
  let requests = 0, invoked = 0;
  const provider = await server(t, (body, res) => {
    const round = requests++;
    assertRequest(kind, body, round, images, supportsImageInput);
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(response(kind, round, rounds)));
  });
  const h = environment(t, viaPi ? { runtime: { directPerform: createPiDirectPerform() } } : {});
  try {
    const endpoint = kind === "gemini" ? provider.url + "/models/{model}:generateContent" : provider.url;
    await configure(h.runtime, api(endpoint, kind, [model("chat", { supportsImageInput, supportsStreaming: false })]));
    const { session, input } = turn(h, undefined, [tool]);
    const output = await session.execute({ ...input, async invoke(_ctx, name, { round }) {
      assert.equal(name, tool);
      assert.equal(round, invoked);
      const base64 = images[invoked++];
      if (!base64) return { value: { round } };
      const image = { mediaType, width: 1, height: 1 };
      return round === 1 ? { value: { round, image }, images: [{ mediaType, base64 }] }
        : { value: { round, image: { ...image, base64 } } };
    } });
    assert.equal(output.text, finish);
    assert.equal(requests, rounds + 1);
    assert.equal(invoked, rounds);
  } finally { h.runtime.close(); }
}

for (const viaPi of [false, true]) {
  const transport = viaPi ? "Pi SDK" : "直连 API";
  for (const kind of kinds) test(`${transport} ${kind}：真实请求透传工具截图且只保留最近两轮`,
    t => exercise(t, kind, viaPi, true));
  test(`${transport}：纯文本模型仅收到截图元信息，不发送图片`, t => exercise(t, "openai-compatible", viaPi, false));
}
