import {
  createAssistantMessageEventStream, type Api, type AssistantMessage, type AssistantMessageEventStream,
  type JsonObject, type Message, type Model, type SimpleStreamOptions, type SystemMessage, type Tool,
  type ToolCall, type ToolResultMessage, type TranscriptContext, type Usage,
} from "@earendil-works/pi-ai";
import {
  continueDialog, executeDirectTurn, RuntimeError, startDialog, validateArguments,
  type AdapterIO, type ApiTurn, type ModelContext, type Obj, type ToolDefinition,
} from "../../runtime/src/index.ts";

const MAX_STEER_BYTES = 32_768;

export type BridgeState = {
  dialog: Obj[] | null;
  turn: number;
  lastTurn: ApiTurn | null;
  processedResults: number;
  seenMessages: number;
  fatalError: unknown;
  terminated: boolean;
};

export function createBridgeState(): BridgeState {
  return {
    dialog: null, turn: 0, lastTurn: null, processedResults: 0, seenMessages: 0,
    fatalError: undefined, terminated: false,
  };
}

function toPiUsage(usage: ApiTurn["usage"]): Usage {
  const input = usage.inputTokens ?? 0;
  const output = usage.outputTokens ?? 0;
  return {
    input, output, cacheRead: 0, cacheWrite: 0, totalTokens: input + output,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
}

function toolResultText(message: ToolResultMessage): string {
  const text = message.content.map(part => part.type === "text" ? part.text : "").join("");
  return text || "null";
}

function textOfMessage(message: Message): string {
  if (message.role === "user") {
    if (typeof message.content === "string") return message.content;
    return message.content.map(p => p.type === "text" ? p.text : "").join("\n");
  }
  if (message.role === "assistant") {
    return message.content.map(p => p.type === "text" ? p.text : "").join("\n");
  }
  return "";
}

function vendorMessage(kind: AdapterIO["account"]["channel"]["kind"], role: "user" | "assistant", text: string): Obj {
  if (kind === "gemini") return { role: role === "assistant" ? "model" : "user", parts: [{ text }] };
  if (kind === "anthropic") return { role, content: [{ type: "text", text }] };
  if (kind === "openai-responses") {
    return role === "assistant"
      ? { role: "assistant", content: [{ type: "output_text", text }] }
      : { role: "user", content: [{ type: "input_text", text }] };
  }
  return { role, content: text };
}

function clampText(text: string): string {
  return Buffer.byteLength(text, "utf8") <= MAX_STEER_BYTES ? text : Buffer.from(text, "utf8").subarray(0, MAX_STEER_BYTES).toString("utf8");
}

function isAllowedExtensionTool(name: string): boolean {
  return name === "tool_search" || name.startsWith("mcp__") ||
    name === "list_mcp_resources" || name === "list_mcp_resource_templates" || name === "read_mcp_resource";
}

function extraExtensionTools(ctx: ModelContext, io: AdapterIO, contextTools: readonly Tool[] | undefined): ToolDefinition[] {
  if (ctx.oneShot || !contextTools?.length) return [];
  const known = new Set(io.tools.map(t => t.name));
  const extra: ToolDefinition[] = [];
  for (const tool of contextTools) {
    if (known.has(tool.name) || !isAllowedExtensionTool(tool.name)) continue;
    extra.push({
      name: tool.name,
      description: tool.description || tool.name,
      inputSchema: (tool.parameters && typeof tool.parameters === "object"
        ? tool.parameters : { type: "object", properties: {} }) as Obj,
    });
  }
  return extra;
}

function replaySystemState(messages: readonly Message[]): { tools: Tool[]; sections: Map<string, string> } {
  const toolMap = new Map<string, Tool>();
  const sections = new Map<string, string>();
  for (const msg of messages) {
    if (msg.role !== "system") continue;
    const sys: SystemMessage = msg;
    if (sys.sections) {
      for (const [k, v] of Object.entries(sys.sections)) {
        if (v === null) sections.delete(k);
        else sections.set(k, v);
      }
    }
    if (sys.toolsAdded) {
      for (const t of sys.toolsAdded) toolMap.set(t.name, t);
    }
    if (sys.toolsRemoved) {
      for (const ref of sys.toolsRemoved) toolMap.delete(ref.name);
    }
  }
  return { tools: [...toolMap.values()], sections };
}

function mergeExtensionSystem(baseSystem: string, sections: ReadonlyMap<string, string>): string {
  const extras: string[] = [];
  for (const key of ["project_context", "mcp_servers"]) {
    const section = sections.get(key);
    if (section && !baseSystem.includes(section)) extras.push(section);
  }
  return extras.length ? `${baseSystem}\n${extras.join("\n")}` : baseSystem;
}

function emptyAssistant(model: Model<Api>): AssistantMessage {
  return {
    role: "assistant", content: [], api: model.api, provider: model.provider, model: model.id,
    usage: toPiUsage({ inputTokens: null, outputTokens: null }), stopReason: "stop", timestamp: Date.now(),
  };
}

/**
 * Bridges Pi SDK's AssistantMessageEventStream to PiOS's pinned-proxy, bounded-retry direct HTTP transport.
 * Preserves vendor dialog blocks, prior persisted session turns, mid-run steer/followUp messages,
 * and dynamically registered Pi MCP / tool_search extensions.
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
        const kind = io.account.channel.kind;
        if (state.dialog === null) {
          state.dialog = startDialog(io);
          state.processedResults = context.messages.filter(m => m.role === "toolResult").length;
          state.seenMessages = context.messages.length;
        } else {
          if (state.lastTurn !== null && state.lastTurn.calls.length > 0) {
            const allResults = context.messages.filter((m): m is ToolResultMessage => m.role === "toolResult");
            const fresh = allResults.slice(state.processedResults);
            state.processedResults = allResults.length;
            const byId = new Map(fresh.map(item => [item.toolCallId, toolResultText(item)]));
            const ordered = state.lastTurn.calls.map(call => byId.get(call.id) ?? "null");
            continueDialog(io, state.dialog, state.lastTurn, ordered);
          } else if (state.lastTurn !== null && state.lastTurn.text) {
            state.dialog.push(vendorMessage(kind, "assistant", state.lastTurn.text));
          }
          for (let i = state.seenMessages; i < context.messages.length; i++) {
            const msg = context.messages[i]!;
            if (msg.role !== "user") continue;
            const text = textOfMessage(msg).trim();
            if (text) state.dialog.push(vendorMessage(kind, "user", clampText(text)));
          }
          state.seenMessages = context.messages.length;
        }

        const replayed = replaySystemState(context.messages);
        const extraTools = extraExtensionTools(ctx, io, replayed.tools);
        const mergedSystem = mergeExtensionSystem(io.system, replayed.sections);
        if (mergedSystem !== io.system && state.dialog.length > 0 && state.dialog[0]?.role === "system") {
          state.dialog[0] = { role: "system", content: mergedSystem };
        }
        const turnIo: AdapterIO = extraTools.length || mergedSystem !== io.system
          ? { ...io, system: mergedSystem, tools: [...io.tools, ...extraTools] }
          : io;

        const mergedSignal = options?.signal ? AbortSignal.any([signal, options.signal]) : signal;
        const apiTurn = await executeDirectTurn(ctx, mergedSignal, turnIo, state.dialog, state.turn);
        if (apiTurn.calls.length > 0) {
          if (ctx.oneShot || !apiTurn.calls.every(call => turnIo.tools.some(tool => tool.name === call.name))) {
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
            type: "toolCall", id: call.id, name: call.name, arguments: call.args as JsonObject,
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
