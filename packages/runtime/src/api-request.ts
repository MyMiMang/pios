import type { AdapterIO, ModelContext } from "./protocol.ts";
import { ensure, type Obj } from "./guard.ts";
import type { ApiTurn } from "./api-response.ts";

export function startDialog(io: AdapterIO) {
  const { prompt, system, images } = io;
  const kind = io.account.channel.kind;
  if (kind === "gemini") return [{ role: "user", parts: [{ text: prompt }, ...images.map(i =>
    ({ inlineData: { mimeType: i.mediaType, data: i.base64 } }))] }] as Obj[];
  if (kind === "anthropic") return [{ role: "user", content: [{ type: "text", text: prompt }, ...images.map(i =>
    ({ type: "image", source: { type: "base64", media_type: i.mediaType, data: i.base64 } }))] }] as Obj[];
  const responses = kind === "openai-responses";
  const content = images.length ? [{ type: responses ? "input_text" : "text", text: prompt }, ...images.map(i => {
    const url = "data:" + i.mediaType + ";base64," + i.base64;
    return responses ? { type: "input_image", image_url: url } : { type: "image_url", image_url: { url } };
  })] : prompt;
  const dialog: Obj[] = [{ role: "user", content }];
  if (!responses) dialog.unshift({ role: "system", content: system });
  return dialog;
}

export function requestBody(ctx: ModelContext, io: AdapterIO, dialog: Obj[]) {
  const { channel, capabilities, entry } = io.account;
  const { model, thinking, fast } = ctx.modelRoute.sent;
  const { kind } = channel;
  const stream = capabilities.supportsStreaming;
  const headers: Record<string, string> = {};
  const tools = io.tools.map(t => ({ name: t.name, description: t.description, parameters: t.inputSchema }));
  const priority = fast ? { service_tier: "priority" } : {};
  ensure(channel.endpoint, "missing_endpoint");
  let url = channel.endpoint;
  let body: Obj;
  if (kind === "anthropic") {
    headers["x-api-key"] = entry.secret!;
    headers["anthropic-version"] = "2023-06-01";
    body = { model, system: io.system, stream, max_tokens: 8192, messages: dialog,
      ...(thinking ? { thinking: { type: "adaptive" }, output_config: { effort: thinking } } : {}),
      ...(tools.length ? { tools: tools.map(t => ({ name: t.name, description: t.description, input_schema: t.parameters })) } : {}) };
  } else if (kind === "gemini") {
    headers["x-goog-api-key"] = entry.secret!;
    url = url.replace("{model}", encodeURIComponent(model)) + (stream ? "?alt=sse" : "");
    body = { systemInstruction: { parts: [{ text: io.system }] }, contents: dialog,
      ...(thinking ? { generationConfig: { thinkingConfig: { thinkingLevel: thinking.toUpperCase() } } } : {}),
      ...(tools.length ? { tools: [{ functionDeclarations: tools.map(t => ({
        name: t.name, description: t.description, parametersJsonSchema: t.parameters,
      })) }] } : {}) };
  } else {
    if (entry.secret) headers.Authorization = "Bearer " + entry.secret;
    body = kind === "openai-responses" ? {
      model, instructions: io.system, store: false, input: dialog, stream, ...priority,
      ...(thinking ? { reasoning: { effort: thinking }, include: ["reasoning.encrypted_content"] } : {}),
      ...(tools.length ? { tools: tools.map(t => ({ type: "function", ...t })) } : {}),
    } : {
      model, messages: dialog, stream, ...priority,
      ...(stream && kind === "openai" ? { stream_options: { include_usage: true } } : {}),
      ...(thinking ? { reasoning_effort: thinking } : {}),
      ...(tools.length ? { tools: tools.map(t => ({ type: "function", function: t })) } : {}),
    };
  }
  return { url, headers, body };
}

/** Preserve vendor item ids and opaque thought signatures for this turn only. */
export function continueDialog(io: AdapterIO, dialog: Obj[], turn: ApiTurn, results: string[]) {
  const kind = io.account.channel.kind;
  const calls = turn.calls;
  if (kind === "openai-responses") {
    dialog.push(...turn.blocks, ...calls.map((c, i) => ({ type: "function_call_output", call_id: c.id, output: results[i] })));
  } else if (kind === "anthropic") {
    dialog.push({ role: "assistant", content: turn.blocks }, { role: "user", content: calls.map((c, i) =>
      ({ type: "tool_result", tool_use_id: c.id, content: results[i] })) });
  } else if (kind === "gemini") {
    dialog.push({ role: "model", parts: turn.blocks }, { role: "user", parts: calls.map((c, i) =>
      ({ functionResponse: { name: c.name, ...(c.remoteId ? { id: c.remoteId } : {}), response: { result: results[i] } } })) });
  } else {
    dialog.push({
      role: "assistant",
      content: turn.text || null,
      ...(turn.reasoning ? { reasoning_content: turn.reasoning } : {}),
      tool_calls: calls.map(c => ({
        type: "function", id: c.id, function: { name: c.name, arguments: JSON.stringify(c.args) },
      })),
    }, ...calls.map((c, i) => ({ role: "tool", tool_call_id: c.id, content: results[i] })));
  }
}
