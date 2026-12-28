import type { PromptCacheKeyMode } from "../../contracts/src/index.ts";
import { canonicalizeJson, sha256Hex } from "./dialog-cache.ts";
import type { AdapterIO, ModelContext, ModelImage, ToolDialogResult } from "./protocol.ts";
import { ensure, type Obj } from "./guard.ts";
import type { ApiTurn } from "./api-response.ts";

type RequestIO = Pick<AdapterIO, "prompt" | "system" | "images" | "tools" | "priorTurns"> & Readonly<{
  account: Pick<AdapterIO["account"], "channel" | "capabilities"> & Readonly<{
    entry: Pick<AdapterIO["account"]["entry"], "secret">;
  }>;
}>;

export function userDialogMessage(kind: AdapterIO["account"]["channel"]["kind"], prompt: string, images: AdapterIO["images"]): Obj {
  if (kind === "gemini") return { role: "user", parts: [{ text: prompt }, ...images.map(i =>
    ({ inlineData: { mimeType: i.mediaType, data: i.base64 } }))] };
  if (kind === "anthropic") return { role: "user", content: [{ type: "text", text: prompt }, ...images.map(i =>
    ({ type: "image", source: { type: "base64", media_type: i.mediaType, data: i.base64 } }))] };
  const responses = kind === "openai-responses";
  if (!images.length) return { role: "user", content: prompt };
  return { role: "user", content: [{ type: responses ? "input_text" : "text", text: prompt }, ...images.map(i => {
    const url = "data:" + i.mediaType + ";base64," + i.base64;
    return responses ? { type: "input_image", image_url: url } : { type: "image_url", image_url: { url } };
  })] };
}

export function startDialog(io: RequestIO, preserveUserShape = false) {
  const { prompt, system, images } = io;
  const kind = io.account.channel.kind;
  const dialog: Obj[] = [];
  if (kind === "openai" || kind === "openai-compatible") dialog.push({ role: "system", content: system });
  // A cached voice turn must replay in the same shape it had as the latest user message.
  for (const prior of io.priorTurns ?? []) dialog.push(prior.role === "user" && (preserveUserShape || prior.images?.length)
    ? userDialogMessage(kind, prior.text, prior.images ?? []) : textMessage(kind, prior.role, prior.text));
  dialog.push(userDialogMessage(kind, prompt, images));
  return dialog;
}

function promptCacheKey(ctx: ModelContext, io: RequestIO, model: string): string | undefined {
  if (ctx.ephemeral) return undefined;
  if (!ctx.companyId || !ctx.roleId) return ctx.threadKey
    ? sha256Hex(JSON.stringify(["voice", ctx.threadKey, io.account.channel.id, model])) : undefined;
  const session = ctx.threadKey ?? ctx.missionId ?? ctx.execSessionId;
  if (!session) return undefined;
  return "pios-" + sha256Hex(JSON.stringify([ctx.companyId, ctx.roleId, session, io.account.channel.id, model])).slice(0, 48);
}

export function canonicalToolParameters(tools: AdapterIO["tools"]) {
  return [...tools].sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
    .map(t => ({ name: t.name, description: t.description, parameters: canonicalizeJson(t.inputSchema) }));
}

function standardOpenAiChat(kind: string, endpoint: string): boolean {
  if (kind === "openai") return true;
  if (kind !== "openai-compatible") return false;
  // Unspecified third-party compatibility does not imply support for stream_options.
  try { return new URL(endpoint).origin === "https://api.openai.com"; }
  catch { return false; }
}

const nonOpenAiGateways = new Set([
  "api.deepseek.com", "openrouter.ai", "api.siliconflow.cn", "dashscope.aliyuncs.com", "dashscope-intl.aliyuncs.com",
  "api.moonshot.cn", "api.moonshot.ai", "open.bigmodel.cn", "api.z.ai", "api.x.ai",
  "generativelanguage.googleapis.com", "api.anthropic.com",
]);
const localCacheHosts = /^(?:localhost|0\.0\.0\.0|::1|(?:127|10|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.(?:\d{1,3}\.){0,2}\d{1,3})$/;

export function shouldSendPromptCacheKey(kind: string, endpoint: string, model: string,
  mode: PromptCacheKeyMode = "auto"): boolean {
  if (mode === "disabled") return false;
  if (kind === "openai" || kind === "openai-responses") return true;
  if (kind !== "openai-compatible") return false;
  if (mode === "enabled" || standardOpenAiChat(kind, endpoint)) return true;
  try {
    const url = new URL(endpoint);
    const host = url.hostname.toLowerCase().replace(/\.$/, "").replace(/^\[|\]$/g, "");
    if (url.protocol !== "https:" || localCacheHosts.test(host) || host.endsWith(".local") ||
        host === "volces.com" || host.endsWith(".volces.com") || nonOpenAiGateways.has(host)) return false;
    return /^(?:gpt-(?:4|5|6)|o[134](?:$|[-_.])|codex(?:$|[-_.]))/i.test(model.split("/").at(-1) ?? "");
  } catch { return false; }
}

const isThinkingOff = (thinking: string | null) => thinking === "off" || thinking === "none";

function chatThinkingFields(kind: string, endpoint: string, model: string, thinking: string | null): Obj {
  if (!thinking) return {};
  const off = isThinkingOff(thinking);
  if (standardOpenAiChat(kind, endpoint)) return { reasoning_effort: off ? "none" : thinking };
  let hostname = "";
  try { hostname = new URL(endpoint).hostname.toLowerCase(); } catch { /* An invalid endpoint is not a known vendor. */ }
  if (!off) return { reasoning_effort: thinking,
    ...(kind === "openai-compatible" && hostname === "api.deepseek.com" ? { thinking: { type: "enabled" } } : {}) };
  const baseModel = model.toLowerCase().split("/").at(-1) ?? "";
  if (/(?:^|\.)(?:deepseek\.com|bigmodel\.cn|z\.ai|volces\.com|moonshot\.(?:cn|ai))$/i.test(hostname) ||
      /^(?:deepseek|glm|doubao|kimi)(?:[-_.]|$)/i.test(baseModel)) return { thinking: { type: "disabled" } };
  if (/(?:^|\.)dashscope(?:-intl)?\.aliyuncs\.com$/i.test(hostname) ||
      /^(?:qwen|qwq)(?:[-_.]|$)/i.test(baseModel)) return { enable_thinking: false };
  return { reasoning_effort: "none" };
}

function anthropicMessages(dialog: readonly Obj[]): Obj[] {
  const messages: Obj[] = dialog.map((message): Obj => {
    const content = message.content;
    return Array.isArray(content) ? { ...message, content: content.map(block => {
      if (!block || typeof block !== "object") return block;
      const clone = { ...(block as Obj) };
      delete clone.cache_control;
      return clone;
    }) } : { ...message };
  });
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!;
    if (message.role !== "user" || !Array.isArray(message.content)) continue;
    const blocks = message.content as unknown[];
    for (let index = blocks.length - 1; index >= 0; index--) {
      const block = blocks[index];
      if (!block || typeof block !== "object") continue;
      const typed = block as Obj;
      if (typed.type === "text" || typed.type === "tool_result" || typed.type === "image") {
        blocks[index] = { ...typed, cache_control: { type: "ephemeral" } };
        break;
      }
    }
    break;
  }
  return messages;
}

export function requestBody(ctx: ModelContext, io: RequestIO, dialog: readonly Obj[]) {
  const { channel, capabilities, entry } = io.account;
  const { model, thinking, fast } = ctx.modelRoute.sent;
  const { kind } = channel;
  const stream = capabilities.supportsStreaming;
  const headers: Record<string, string> = {};
  const tools = canonicalToolParameters(io.tools);
  const priority = fast ? { service_tier: "priority" } : {};
  const off = isThinkingOff(thinking);
  ensure(channel.endpoint, "missing_endpoint");
  let url = channel.endpoint;
  let body: Obj;
  if (kind === "anthropic") {
    headers["x-api-key"] = entry.secret!;
    headers["anthropic-version"] = "2023-06-01";
    const anthropicTools: Obj[] = tools.map(t => ({ name: t.name, description: t.description, input_schema: t.parameters }));
    if (anthropicTools.length) anthropicTools[anthropicTools.length - 1] = {
      ...anthropicTools[anthropicTools.length - 1]!, cache_control: { type: "ephemeral" },
    };
    body = { model, system: [{ type: "text", text: io.system, cache_control: { type: "ephemeral" } }],
      stream, max_tokens: thinking && !off ? 32_768 : 16_384, messages: anthropicMessages(dialog),
      ...(off ? { thinking: { type: "disabled" } }
        : thinking ? { thinking: { type: "adaptive" }, output_config: { effort: thinking } } : {}),
      ...(anthropicTools.length ? { tools: anthropicTools } : {}) };
  } else if (kind === "gemini") {
    headers["x-goog-api-key"] = entry.secret!;
    url = url.replace("{model}", encodeURIComponent(model)) + (stream ? "?alt=sse" : "");
    body = { systemInstruction: { parts: [{ text: io.system }] }, contents: dialog,
      ...(thinking ? { generationConfig: { thinkingConfig: off ? { thinkingBudget: 0 } : { thinkingLevel: thinking.toUpperCase() } } } : {}),
      ...(tools.length ? { tools: [{ functionDeclarations: tools.map(t => ({
        name: t.name, description: t.description, parametersJsonSchema: t.parameters,
      })) }] } : {}) };
  } else {
    if (entry.secret) headers.Authorization = "Bearer " + entry.secret;
    const standardChat = standardOpenAiChat(kind, channel.endpoint);
    const cacheKey = shouldSendPromptCacheKey(kind, channel.endpoint, model, channel.promptCacheKeyMode)
      ? promptCacheKey(ctx, io, model) : undefined;
    body = kind === "openai-responses" ? {
      model, instructions: io.system, store: false, input: dialog, stream, ...priority,
      ...(cacheKey ? { prompt_cache_key: cacheKey } : {}),
      ...(off ? { reasoning: { effort: "none" } }
        : thinking ? { reasoning: { effort: thinking }, include: ["reasoning.encrypted_content"] } : {}),
      ...(tools.length ? { tools: tools.map(t => ({ type: "function", ...t })) } : {}),
    } : {
      model, messages: dialog, stream, ...priority,
      ...(cacheKey ? { prompt_cache_key: cacheKey } : {}),
      ...(stream && standardChat ? { stream_options: { include_usage: true } } : {}),
      ...chatThinkingFields(kind, channel.endpoint, model, thinking),
      ...(tools.length ? { tools: tools.map(t => ({ type: "function", function: t })) } : {}),
    };
  }
  return { url, headers, body };
}

export function textMessage(kind: AdapterIO["account"]["channel"]["kind"], role: "user" | "assistant", text: string): Obj {
  if (kind === "gemini") return { role: role === "assistant" ? "model" : "user", parts: [{ text }] };
  if (kind === "anthropic") return { role, content: [{ type: "text", text }] };
  if (kind === "openai-responses") return { role, content: [{ type: role === "assistant" ? "output_text" : "input_text", text }] };
  return { role, content: text };
}

/** Preserve the vendor's completed assistant message, including reasoning or signed blocks. */
export function appendAssistantTurn(kind: AdapterIO["account"]["channel"]["kind"], dialog: Obj[], turn: ApiTurn) {
  if (kind === "openai-responses" && turn.blocks.length) dialog.push(...turn.blocks);
  else if (kind === "anthropic" && turn.blocks.length) dialog.push({ role: "assistant", content: turn.blocks });
  else if (kind === "gemini" && turn.blocks.length) dialog.push({ role: "model", parts: turn.blocks });
  else dialog.push({ ...textMessage(kind, "assistant", turn.text),
    ...((kind === "openai" || kind === "openai-compatible") && turn.reasoning ? { reasoning_content: turn.reasoning } : {}) });
}

type ToolImageRound = readonly (readonly ModelImage[] | undefined)[];
export type ToolImageHistory = Map<number, ToolImageRound>;
const TOOL_SCREENSHOT_PROMPT = "以上工具已附带屏幕截图，请结合工具结果继续判断。";

function attachToolImages(kind: AdapterIO["account"]["channel"]["kind"], message: Obj, round: ToolImageRound): Obj[] {
  if (kind === "anthropic" && Array.isArray(message.content)) {
    const content = message.content.map((block: Obj, i) => {
      const images = round[i];
      return images?.length ? { ...block, content: [
        { type: "text", text: block.content }, ...images.map(({ mediaType, base64 }) =>
          ({ type: "image", source: { type: "base64", media_type: mediaType, data: base64 } })),
      ] } : block;
    });
    return [{ ...message, content }];
  }
  const images = round.flatMap(items => items ?? []).slice(0, 4);
  return [message, userDialogMessage(kind, TOOL_SCREENSHOT_PROMPT, images)];
}

/** Inject screenshots into the request only, after any text-only history folding. */
export function projectToolImages(kind: AdapterIO["account"]["channel"]["kind"], dialog: Obj[], history: ToolImageHistory): Obj[] {
  if (!history.size) return dialog;
  return dialog.flatMap((message, i) => {
    const round = history.get(i);
    return round?.some(items => items?.length) ? attachToolImages(kind, message, round) : [message];
  });
}

/** Preserve vendor item ids and opaque thought signatures alongside their tool results. */
export function continueDialog(io: AdapterIO, dialog: Obj[], turn: ApiTurn, results: readonly ToolDialogResult[],
  toolImages: ToolImageHistory): boolean {
  const kind = io.account.channel.kind;
  const calls = turn.calls;
  if (kind === "openai-responses") {
    dialog.push(...turn.blocks, ...calls.map((c, i) => ({ type: "function_call_output", call_id: c.id, output: results[i]?.text })));
  } else if (kind === "anthropic") {
    dialog.push({ role: "assistant", content: turn.blocks }, { role: "user", content: calls.map((c, i) =>
      ({ type: "tool_result", tool_use_id: c.id, content: results[i]?.text })) });
  } else if (kind === "gemini") {
    dialog.push({ role: "model", parts: turn.blocks }, { role: "user", parts: calls.map((c, i) =>
      ({ functionResponse: { name: c.name, ...(c.remoteId ? { id: c.remoteId } : {}), response: { result: results[i]?.text } } })) });
  } else {
    dialog.push({
      role: "assistant",
      content: turn.text || null,
      ...(turn.reasoning ? { reasoning_content: turn.reasoning } : {}),
      tool_calls: calls.map(c => ({
        type: "function", id: c.id, function: { name: c.name, arguments: JSON.stringify(c.args) },
      })),
    }, ...calls.map((c, i) => ({ role: "tool", tool_call_id: c.id, content: results[i]?.text })));
  }
  if (!io.account.capabilities.supportsImageInput) return false;
  const images = results.map(result => result.images);
  const hasImages = images.some(items => items?.length);
  if (hasImages || toolImages.size) {
    // Count tool rounds, including text-only rounds, without retaining old screenshot payloads here.
    toolImages.set(dialog.length - 1, images);
    if (toolImages.size > 2) toolImages.delete(toolImages.keys().next().value!);
  }
  return hasImages;
}
