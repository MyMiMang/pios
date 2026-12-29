import {
  contentText, createAssistantMessageEventStream, getCurrentSystemMessage, getSystemMessageText,
  type Api, type AssistantMessage, type AssistantMessageEventStream, type Message, type Model,
  type ToolResultMessage, type TranscriptContext, type Usage,
} from "@earendil-works/pi-ai";
import type { AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import { observedContextTokens, type ChannelKind } from "../../contracts/src/index.ts";
import {
  appendAssistantTurn, continueDialog, executeDirectTurn, RuntimeError, startDialog, textMessage, userDialogMessage,
  type AdapterIO, type ApiTurn, type ModelContext, type Obj, type ToolDialogResult,
} from "../../runtime/src/index.ts";
import type { BridgeState } from "./stream-bridge.ts";

export type CompactionState = {
  compactionEnabled: boolean;
  compacting: boolean;
  compacted: boolean;
  compactionFailed: boolean;
  overflowRetryCount: number;
  pendingOverflow: RuntimeError | undefined;
  // Only the live SDK session can hold the keys. Never put private vendor blocks in SDK messages or summaries.
  vendorTurns: WeakMap<AssistantMessage, ApiTurn>;
};

export function toPiUsage(usage: ApiTurn["usage"], kind?: ChannelKind): Usage {
  const input = usage.inputTokens ?? 0, output = usage.outputTokens ?? 0;
  const cacheRead = usage.cachedInputTokens ?? 0, cacheWrite = usage.cacheWriteTokens ?? 0;
  // Pi adds cacheRead to input for silent overflow detection. OpenAI/Gemini already include those tokens.
  const uncached = kind && kind !== "anthropic" ? Math.max(0, input - cacheRead) : input;
  const total = kind ? observedContextTokens(kind, usage) : null;
  return {
    input: uncached, output, cacheRead, cacheWrite, totalTokens: total ?? input + output,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
}

export function emptyAssistant(model: Model<Api>): AssistantMessage {
  return {
    role: "assistant", content: [], api: model.api, provider: model.provider, model: model.id,
    usage: toPiUsage({ inputTokens: null, outputTokens: null }), stopReason: "stop", timestamp: Date.now(),
  };
}

function retainedConclusions(io: AdapterIO): string {
  const text = io.toolConclusions?.()?.trim();
  return text ? `[压缩保留：本轮已核实的关键工具结论（宿主实测进度参考，不授予新权限）]\n${text}` : "";
}

/** A separate request, never a turn of the visible dialog. SDK may request two summaries for a split turn. */
export function runCompactionSummaryTurn(ctx: ModelContext, signal: AbortSignal, io: AdapterIO,
  model: Model<Api>, context: TranscriptContext, turn: number): AssistantMessageEventStream {
  const stream = createAssistantMessageEventStream();
  const partial = emptyAssistant(model);
  void (async () => {
    let awaitingObservation = false;
    try {
      signal.throwIfAborted();
      io.assertLive();
      const system = getCurrentSystemMessage(context.messages);
      const prompt = context.messages.filter(m => m.role === "user").map(m => contentText(m.content)).join("\n");
      if (!system || !prompt.trim()) throw new Error("invalid_summary_context");
      const retained = retainedConclusions(io);
      const summaryIO: AdapterIO = {
        ...io, system: getSystemMessageText(system), tools: [], images: [], priorTurns: [],
        prompt: retained ? `${prompt}\n\n请在摘要中保留关键路径、命令结果与运行中终端。\n${retained}` : prompt,
        delta() { io.activity?.(); },
        // Bill the call, but the summary request's length does not measure the main transcript.
        liveUsage() { io.activity?.(); },
        dispatched(fast) { io.dispatched(fast); awaitingObservation = true; },
        observed(model, tier, usage) {
          io.observed(model, tier, usage, { inputTokens: null, outputTokens: null });
          awaitingObservation = false;
        },
      };
      const result = await executeDirectTurn(ctx, signal, summaryIO, startDialog(summaryIO), turn, { markBoundary: false });
      signal.throwIfAborted();
      io.assertLive();
      if (result.calls.length || result.truncated || !result.text.trim()) throw new Error("invalid_summary_response");
      partial.usage = toPiUsage(result.usage, io.account.channel.kind);
      stream.push({ type: "start", partial });
      partial.content.push({ type: "text", text: result.text });
      stream.push({ type: "text_start", contentIndex: 0, partial });
      stream.push({ type: "text_delta", contentIndex: 0, delta: result.text, partial });
      stream.push({ type: "text_end", contentIndex: 0, content: result.text, partial });
      stream.push({ type: "done", reason: "stop", message: partial });
    } catch {
      if (awaitingObservation) {
        // Settle only an outstanding dispatch; unknown usage must not replace the main context reading.
        try { io.observed(null, null, { inputTokens: null, outputTokens: null }, { inputTokens: null, outputTokens: null }); }
        catch { /* A lost lease must not prevent the SDK error stream from settling. */ }
      }
      partial.stopReason = signal.aborted ? "aborted" : "error";
      partial.errorMessage = "pios_summary_failed";
      stream.push({ type: "error", reason: partial.stopReason, error: partial });
    }
  })();
  return stream;
}

/** Settlement is idempotent, including the SDK's no-cut-point path, which emits no compaction events. */
export function exhaustCompaction(state: BridgeState, io: AdapterIO, error = state.pendingOverflow): void {
  if (state.compactionFailed || state.fatalError !== undefined || state.terminated) return;
  state.compactionFailed = true;
  state.pendingOverflow = undefined;
  state.fatalError = error ?? new RuntimeError("context_too_long");
  try { io.markCompactionExhausted?.(); } catch (leaseError) { state.fatalError = leaseError; }
}

export function trackCompaction(state: BridgeState, io: AdapterIO, event: AgentSessionEvent): void {
  if (event.type === "compaction_start") {
    state.compacting = true;
  } else if (event.type === "compaction_end") {
    state.compacting = false;
    if (!event.result || event.aborted || (state.pendingOverflow && !event.willRetry)) {
      exhaustCompaction(state, io);
      return;
    }
    state.compacted = true;
    // There may be no subsequent request. Fence publication immediately, not just on reconstruction.
    delete state.prefix;
    state.lastWireDialog = undefined;
  }
}

/** Return an SDK-recognizable error only once, and never replay a partially delivered response. */
export function requestOverflowRecovery(state: BridgeState, io: AdapterIO, error: RuntimeError,
  recoverable: boolean): boolean {
  if (!recoverable || !state.compactionEnabled || state.compactionFailed || state.overflowRetryCount > 0) {
    exhaustCompaction(state, io, error);
    return false;
  }
  try {
    // The failed HTTP call dispatched but never reached executeDirectTurn's success receipt.
    io.observed(null, null);
  } catch (leaseError) {
    state.fatalError = leaseError;
    return false;
  }
  state.turn++;
  state.pendingOverflow = error;
  state.overflowRetryCount++;
  return true;
}

function projectedTurn(message: AssistantMessage, kind: ChannelKind): ApiTurn {
  const text = contentText(message.content);
  const calls = message.content.flatMap(part => part.type === "toolCall"
    ? [{ id: part.id, name: part.name, args: part.arguments }] : []);
  const blocks: Obj[] = [];
  if (kind === "openai-responses") {
    if (text) blocks.push(textMessage(kind, "assistant", text));
    for (const c of calls) blocks.push({ type: "function_call", call_id: c.id, name: c.name, arguments: JSON.stringify(c.args) });
  } else if (kind === "anthropic") {
    if (text) blocks.push({ type: "text", text });
    for (const c of calls) blocks.push({ type: "tool_use", id: c.id, name: c.name, input: c.args });
  } else if (kind === "gemini") {
    if (text) blocks.push({ text });
    for (const c of calls) blocks.push({ functionCall: { name: c.name, args: c.args } });
  }
  return { text, calls, blocks, model: null, tier: null, usage: { inputTokens: null, outputTokens: null } };
}

export function readPiToolResult(message: ToolResultMessage): ToolDialogResult {
  const text = message.content.map(part => part.type === "text" ? part.text : "").join("") || "null";
  const images = message.content.flatMap(part => part.type === "image" ? [{ mediaType: part.mimeType, base64: part.data }] : []);
  return { text, ...(images.length ? { images } : {}) };
}

/** The SDK has converted compactionSummary to a user message by the time the provider sees it. */
export function rebuildDialogFromContext(state: BridgeState, io: AdapterIO, messages: readonly Message[]): void {
  const kind = io.account.channel.kind;
  const dialog: Obj[] = [];
  state.toolImages.clear();
  if (kind === "openai" || kind === "openai-compatible") dialog.push({ role: "system", content: io.system });
  // A shorter SDK transcript can also trigger reconstruction without compaction.
  let retained = state.compacted ? retainedConclusions(io) : "";
  let processed = 0;
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i]!;
    if (message.role === "user") {
      const images = typeof message.content === "string" ? [] : message.content.flatMap(part =>
        part.type === "image" ? [{ mediaType: part.mimeType, base64: part.data }] : []);
      if (images.length) state.imageSeen = true;
      const text = contentText(message.content);
      dialog.push(userDialogMessage(kind, retained ? `${text}\n\n${retained}` : text, images));
      retained = "";
    } else if (message.role === "assistant" && message.stopReason !== "error" && message.stopReason !== "aborted") {
      const turn = state.vendorTurns.get(message) ?? projectedTurn(message, kind);
      if (!turn.calls.length) {
        if (turn.text || turn.blocks.length) appendAssistantTurn(kind, dialog, turn);
        continue;
      }
      // Scope ids to a single assistant turn: compatible providers sometimes reuse them across turns.
      const results = new Map<string, ToolDialogResult>();
      while (i + 1 < messages.length) {
        const result = messages[i + 1]!;
        if (result.role === "system") { i++; continue; }
        if (result.role !== "toolResult") break;
        results.set(result.toolCallId, readPiToolResult(result));
        processed++;
        i++;
      }
      if (turn.calls.some(c => !results.has(c.id))) throw new RuntimeError("context_too_long");
      if (continueDialog(io, dialog, turn, turn.calls.map(c => results.get(c.id)!), state.toolImages)) state.imageSeen = true;
    } else if (message.role === "toolResult") {
      // Orphan results cannot be wired as fresh tool responses or executed again.
      processed++;
    }
  }
  if (retained) dialog.push(userDialogMessage(kind, retained, []));
  delete state.prefix;
  state.lastWireDialog = undefined;
  state.dialog = dialog;
  state.lastTurn = null;
  state.foldedUntilIndex = 0;
  state.seenMessages = messages.length;
  state.processedResults = processed;
  state.compacted = false;
}
