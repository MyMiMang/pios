import type { Usage } from "../../contracts/src/index.ts";
import { classifyQuotaSignal, isUpstreamTransientSignal, parseRetryAfterMs } from "./failover.ts";
import { RuntimeError, count, ensure, isObj, object, parse, text, type Obj } from "./guard.ts";
import type { AdapterIO } from "./protocol.ts";

type Call = { id: string; name: string; args: Obj; remoteId?: string };
export type ApiTurn = {
  text: string; blocks: Obj[]; calls: Call[]; usage: Usage; model: unknown; tier: unknown; reasoning?: string;
};
type Fragment = { id: string; name: string; json: string };
const list = (v: unknown) => Array.isArray(v) ? v.map(object) : [];
const str = (v: unknown) => typeof v === "string" ? v : "";
const idx = (v: unknown) => {
  const n = count(v);
  ensure(n !== null && n < 256, "invalid_item_index");
  return n;
};

type ReaderIO = Pick<AdapterIO, "delta" | "activity" | "assertLive"> & Readonly<{
  account: Readonly<{ channel: Pick<AdapterIO["account"]["channel"], "kind"> }>;
}>;

export function readTurn(io: ReaderIO, round: number) {
  const kind = io.account.channel.kind;
  const result: ApiTurn = { text: "", blocks: [], calls: [], model: null, tier: null,
    usage: { inputTokens: null, outputTokens: null } };
  let complete = false, ended = false, sentDelta = false, receivedTool = false, stop: unknown;
  const fragments = new Map<number, Fragment>();
  function delta(t: unknown) {
    if (typeof t === "string" && t) {
      sentDelta = true;
      result.text += t;
      io.delta(t);
    }
  }
  function metadata(p: Obj, actual = false) {
    result.model = p.model ?? p.modelVersion ?? result.model;
    // A streaming chunk may just repeat the requested tier, even the chunk carrying finish_reason.
    if (actual) result.tier = p.service_tier ?? null;
    const usage = p.usage ?? p.usageMetadata;
    if (!isObj(usage)) return;
    const inputTokens = count(usage.input_tokens ?? usage.prompt_tokens ?? usage.promptTokenCount);
    const outputTokens = count(usage.output_tokens ?? usage.completion_tokens ?? usage.candidatesTokenCount);
    const inputDetails = isObj(usage.input_tokens_details) ? usage.input_tokens_details : null;
    const promptDetails = isObj(usage.prompt_tokens_details) ? usage.prompt_tokens_details : null;
    const cachedInputTokens = kind === "openai-responses"
      ? count(inputDetails?.cached_tokens)
      : kind === "openai" || kind === "openai-compatible" ? count(promptDetails?.cached_tokens)
      : kind === "anthropic" ? count(usage.cache_read_input_tokens) : count(usage.cachedContentTokenCount);
    const cacheWriteTokens = kind === "anthropic" ? count(usage.cache_creation_input_tokens) : null;
    result.usage = {
      inputTokens: inputTokens ?? result.usage.inputTokens,
      outputTokens: outputTokens ?? result.usage.outputTokens,
      ...(cachedInputTokens !== null || result.usage.cachedInputTokens !== undefined
        ? { cachedInputTokens: cachedInputTokens ?? result.usage.cachedInputTokens } : {}),
      ...(cacheWriteTokens !== null || result.usage.cacheWriteTokens !== undefined
        ? { cacheWriteTokens: cacheWriteTokens ?? result.usage.cacheWriteTokens } : {}),
    };
  }
  function chat(p: Obj, whole: boolean) {
    metadata(p, whole);
    const choices = list(p.choices);
    ensure(choices.length <= 1, "multiple_choices");
    const choice = choices[0];
    if (!choice) return;
    ensure(!complete, "unexpected_frame");
    const msg = choice.delta ?? choice.message;
    if (isObj(msg)) {
      const thought = typeof msg.reasoning_content === "string" ? msg.reasoning_content
        : typeof msg.reasoning === "string" ? msg.reasoning : "";
      if (thought) result.reasoning = (result.reasoning ?? "") + thought;
      if (!whole && (thought || str(msg.reasoning) || (Array.isArray(msg.tool_calls) && msg.tool_calls.length))) io.activity?.();
      delta(msg.content);
      for (const [pos, tc] of list(msg.tool_calls).entries()) {
        const index = idx(tc.index ?? pos);
        const prev = fragments.get(index) ?? { id: "", name: "", json: "" };
        const fn = isObj(tc.function) ? tc.function : null;
        prev.id += str(tc.id);
        if (fn) {
          prev.name += str(fn.name);
          prev.json += str(fn.arguments);
        }
        fragments.set(index, prev);
      }
    }
    if (choice.finish_reason != null) {
      stop = choice.finish_reason;
      complete = stop === "stop" || stop === "tool_calls";
      ensure(complete, "incomplete_response");
    }
  }
  function responses(type: string, p: Obj) {
    if (type === "response.output_text.delta") delta(p.delta);
    if (type === "response.function_call_arguments.delta" || type === "response.output_item.added" ||
      /^response\..*(?:reasoning|summary).*\.delta$/.test(type)) io.activity?.();
    if (type === "response.function_call_arguments.delta" ||
      (type === "response.output_item.added" && isObj(p.item) && p.item.type === "function_call")) receivedTool = true;
    if (type !== "response.completed" && type !== "response.done" && type !== "json") return;
    const root = type === "json" ? p : object(p.response);
    ensure(root.status === "completed" && !root.error, "incomplete_response");
    metadata(root, true);
    result.blocks = list(root.output);
    const emitted = !!result.text;
    for (const block of result.blocks) {
      if (block.type === "function_call") result.calls.push({
        id: text(block.call_id), name: text(block.name), args: parse(text(block.arguments, 1_048_576)),
      });
      if (block.type === "message" && !emitted)
        for (const c of list(block.content)) if (c.type === "output_text") delta(c.text);
    }
    complete = true;
  }
  function anthropic(type: string, p: Obj) {
    if (type === "json") {
      metadata(p);
      result.blocks = list(p.content);
      for (const part of result.blocks) if (part.type === "text") delta(part.text);
      stop = p.stop_reason;
      complete = true;
    } else if (type === "message_start") metadata(object(p.message));
    else if (type === "content_block_start") {
      const i = idx(p.index), part = object(p.content_block);
      ensure(i === result.blocks.length, "invalid_block_order");
      io.activity?.();
      result.blocks.push(part);
      if (part.type === "text") delta(part.text);
    } else if (type === "content_block_delta") {
      const i = idx(p.index), part = result.blocks[i], value = object(p.delta);
      ensure(part, "missing_block");
      if (value.type === "thinking_delta" || value.type === "signature_delta" || value.type === "input_json_delta") io.activity?.();
      switch (value.type) {
        case "text_delta": delta(value.text); part.text = str(part.text) + str(value.text); break;
        case "thinking_delta": part.thinking = str(part.thinking) + str(value.thinking); break;
        case "signature_delta": part.signature = str(part.signature) + str(value.signature); break;
        case "input_json_delta": {
          const f = fragments.get(i) ?? { id: "", name: "", json: "" };
          f.json += str(value.partial_json);
          fragments.set(i, f);
        }
      }
    } else if (type === "message_delta") {
      metadata(p);
      stop = object(p.delta).stop_reason;
    } else if (type === "message_stop") complete = true;
  }
  function gemini(p: Obj, whole: boolean) {
    metadata(p);
    const choices = list(p.candidates);
    if (!choices.length && complete && isObj(p.usageMetadata)) return;
    ensure(!complete && choices.length === 1, "missing_candidate");
    const choice = choices[0]!;
    const content = choice.content === undefined && choice.finishReason ? {} : object(choice.content);
    for (const part of list(content.parts)) {
      result.blocks.push(part);
      const fn = part.functionCall;
      if (!whole && (part.thought || isObj(fn))) io.activity?.();
      if (!part.thought) delta(part.text);
      if (isObj(fn)) {
        const id = str(fn.id);
        result.calls.push({ id: id || round + ":" + result.calls.length, name: text(fn.name), args: object(fn.args ?? {}),
          ...(id ? { remoteId: id } : {}) });
      }
    }
    if (choice.finishReason != null) {
      ensure(choice.finishReason === "STOP", "incomplete_response");
      complete = true;
    }
  }
  function push(event: string, p: Obj) {
    io.assertLive();
    ensure(!ended, "provider_rejected", "unavailable");
    if (p.error || event === "error" || event === "response.failed" || p.type === "error" || p.type === "response.failed" ||
      (kind === "openai-responses" && (p.status === "failed" || (isObj(p.response) && p.response.error)))) {
      const nested = isObj(p.response) ? p.response.error : null;
      const errPayload = p.error ?? nested ?? p;
      const quota = classifyQuotaSignal(errPayload, p);
      if (quota) throw quota;
      if (isUpstreamTransientSignal(errPayload)) {
        throw new RuntimeError("upstream_unavailable", "unavailable", parseRetryAfterMs(p));
      }
      throw new RuntimeError("provider_rejected", "unavailable");
    }
    if (event === "done") { ended = true; return; }
    // "json" is an HTTP decoder marker, never a provider-defined streaming event.
    ensure(event === "json" || p.type !== "json", "invalid_frame");
    const type = event === "json" ? event : str(p.type) || event;
    ensure(type !== "response.incomplete", "provider_rejected", "unavailable");
    ensure(!complete || kind === "gemini" || kind === "openai" || kind === "openai-compatible", "unexpected_frame");
    if (kind === "anthropic") anthropic(type, p);
    else if (kind === "gemini") gemini(p, event === "json");
    else if (kind === "openai-responses") responses(type, p);
    else chat(p, event === "json");
  }
  function finish(): ApiTurn {
    ensure(complete, "incomplete_stream", "unavailable");
    if (kind === "anthropic") {
      ensure(stop === "tool_use" || stop === "end_turn" || stop === "stop_sequence", "invalid_stop");
      for (const [i, block] of result.blocks.entries()) {
        if (block.type !== "tool_use") continue;
        const json = fragments.get(i)?.json;
        if (json) block.input = parse(json);
        result.calls.push({ id: text(block.id), name: text(block.name), args: object(block.input) });
      }
      ensure((stop === "tool_use") === !!result.calls.length, "invalid_tool_stop");
    } else if (kind !== "gemini" && kind !== "openai-responses") {
      if (stop === "tool_calls") ensure(fragments.size > 0, "invalid_tool_stop");
      else ensure(stop === "stop", "invalid_tool_stop");
      for (const [, f] of [...fragments].sort(([a], [b]) => a - b)) {
        result.calls.push({ id: text(f.id), name: text(f.name), args: parse(f.json.trim() || "{}") });
      }
    }
    ensure(result.text || result.calls.length, "empty_response");
    ensure(result.calls.length <= 32 && new Set(result.calls.map(c => c.id)).size === result.calls.length, "invalid_tool_calls");
    return result;
  }
  return {
    push,
    finish,
    emitted: () => sentDelta || receivedTool || fragments.size > 0 || result.calls.length > 0 || result.blocks.length > 0,
  };
}
