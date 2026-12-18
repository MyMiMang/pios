import {
  createAssistantMessageEventStream, type Api, type AssistantMessage, type AssistantMessageEventStream,
  type JsonObject, type Model, type SimpleStreamOptions, type ToolCall, type ToolResultMessage,
  type TranscriptContext, type Usage,
} from "@earendil-works/pi-ai";
import {
  continueDialog, executeDirectTurn, RuntimeError, startDialog, validateArguments,
  type AdapterIO, type ApiTurn, type ModelContext, type Obj,
} from "../../runtime/src/index.ts";

export type BridgeState = {
  dialog: Obj[] | null;
  turn: number;
  lastTurn: ApiTurn | null;
  processedResults: number;
  fatalError: unknown;
  terminated: boolean;
};

export function createBridgeState(): BridgeState {
  return { dialog: null, turn: 0, lastTurn: null, processedResults: 0, fatalError: undefined, terminated: false };
}

function toPiUsage(usage: ApiTurn["usage"]): Usage {
  const input = usage.inputTokens ?? 0;
  const output = usage.outputTokens ?? 0;
  return {
    input,
    output,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: input + output,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
}

function toolResultText(message: ToolResultMessage): string {
  const text = message.content.map(part => part.type === "text" ? part.text : "").join("");
  return text || "null";
}

function emptyAssistant(model: Model<Api>): AssistantMessage {
  return {
    role: "assistant",
    content: [],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: toPiUsage({ inputTokens: null, outputTokens: null }),
    stopReason: "stop",
    timestamp: Date.now(),
  };
}

/**
 * Bridges Pi SDK's AssistantMessageEventStream to PiOS's pinned-proxy, bounded-retry direct HTTP transport.
 * Preserves vendor dialog blocks (Anthropic thinking, Gemini signatures, OpenAI Responses items) across turns.
 */
export function createPiStreamSimple(ctx: ModelContext, signal: AbortSignal, io: AdapterIO, state: BridgeState) {
  return function streamSimple(model: Model<Api>, context: TranscriptContext, options?: SimpleStreamOptions): AssistantMessageEventStream {
    const stream = createAssistantMessageEventStream();
    const partial = emptyAssistant(model);
    void (async () => {
      try {
        if (state.terminated || state.fatalError !== undefined) {
          partial.stopReason = "aborted";
          partial.errorMessage = "pios_stream_stopped";
          stream.push({ type: "error", reason: "aborted", error: partial });
          return;
        }
        if (state.turn >= 32) {
          state.fatalError = new RuntimeError("turn_limit", "circuit_open");
          partial.stopReason = "error";
          partial.errorMessage = "pios_turn_limit";
          stream.push({ type: "error", reason: "error", error: partial });
          return;
        }
        if (state.dialog === null) {
          state.dialog = startDialog(io);
        } else if (state.lastTurn !== null) {
          const allResults = context.messages.filter((m): m is ToolResultMessage => m.role === "toolResult");
          const fresh = allResults.slice(state.processedResults);
          state.processedResults = allResults.length;
          const byId = new Map(fresh.map(item => [item.toolCallId, toolResultText(item)]));
          const ordered = state.lastTurn.calls.map(call => byId.get(call.id) ?? "null");
          continueDialog(io, state.dialog, state.lastTurn, ordered);
        }

        const mergedSignal = options?.signal ? AbortSignal.any([signal, options.signal]) : signal;
        const apiTurn = await executeDirectTurn(ctx, mergedSignal, io, state.dialog, state.turn);
        if (apiTurn.calls.length > 0) {
          if (ctx.oneShot || !apiTurn.calls.every(call => io.tools.some(tool => tool.name === call.name))) {
            throw new RuntimeError("tool_denied", "denied");
          }
          for (const call of apiTurn.calls) validateArguments(call.args);
        }

        state.lastTurn = apiTurn;
        state.turn++;
        partial.usage = toPiUsage(apiTurn.usage);
        if (typeof apiTurn.model === "string") partial.responseModel = apiTurn.model;

        stream.push({ type: "start", partial });
        if (apiTurn.text) {
          const textIndex = partial.content.length;
          partial.content.push({ type: "text", text: "" });
          stream.push({ type: "text_start", contentIndex: textIndex, partial });
          partial.content[textIndex] = { type: "text", text: apiTurn.text };
          stream.push({ type: "text_delta", contentIndex: textIndex, delta: apiTurn.text, partial });
          stream.push({ type: "text_end", contentIndex: textIndex, content: apiTurn.text, partial });
        }
        for (const call of apiTurn.calls) {
          const callIndex = partial.content.length;
          const toolCall: ToolCall = {
            type: "toolCall",
            id: call.id,
            name: call.name,
            arguments: call.args as JsonObject,
          };
          partial.content.push(toolCall);
          stream.push({ type: "toolcall_start", contentIndex: callIndex, partial });
          stream.push({ type: "toolcall_end", contentIndex: callIndex, toolCall, partial });
        }
        const reason = apiTurn.calls.length > 0 ? "toolUse" : "stop";
        partial.stopReason = reason;
        stream.push({ type: "done", reason, message: partial });
      } catch (error) {
        state.fatalError ??= error;
        const aborted = signal.aborted || Boolean(options?.signal?.aborted);
        partial.stopReason = aborted ? "aborted" : "error";
        partial.errorMessage = aborted ? "pios_stream_aborted" : "pios_stream_error";
        stream.push({ type: "error", reason: aborted ? "aborted" : "error", error: partial });
      }
    })();
    return stream;
  };
}
