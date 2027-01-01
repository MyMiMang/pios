import {
  createAssistantMessageEventStream, type Api, type AssistantMessageEventStream,
  type JsonObject, type Message, type Model, type SimpleStreamOptions, type SystemMessage, type Tool,
  type ToolCall, type ToolResultMessage, type TranscriptContext,
} from "@earendil-works/pi-ai";
import {
  appendAssistantTurn, continueDialog, continueTruncatedText, executeDirectTurn, isReadOnlyBashCommand, MAX_MODEL_CALLS,
  projectToolImages, RuntimeError, textMessage, userDialogMessage, validateArguments,
  type AdapterIO, type ApiTurn, type DirectDialogCache, type ModelContext, type Obj, type ToolDefinition, type ToolImageHistory,
} from "../../runtime/src/index.ts";
import { beginDialogPrefix, dialogLayoutHash, type DialogPrefix } from "./dialog-prefix.ts";

import {
  emptyAssistant, exhaustCompaction, readPiToolResult, rebuildDialogFromContext, requestOverflowRecovery, runCompactionSummaryTurn,
  toPiUsage, type CompactionState,
} from "./compaction-bridge.ts";
export { toPiUsage };

const MAX_STEER_BYTES = 32_768;
const MAX_TOOL_RESULT_BYTES = 32_768;
const TOOL_RESULT_HEAD_BYTES = 18_432;
const TOOL_RESULT_TAIL_BYTES = 12_288;
const PSEUDO_TOOL_RE = /\[Archived tool records|调用参数原文[:：]|等待你的回复[，,]\s*你可以考虑是否需要继续调用工具/i;
const PSEUDO_TOOL_RETRY_PROMPT =
  "刚才输出了纯文本工具记录或占位提示，并未真正调用工具。如需使用工具请直接通过标准工具接口调用，否则直接给出最终结论。";

export type BridgeState = CompactionState & {
  dialog: Obj[] | null;
  prefix?: DialogPrefix;
  lastWireDialog?: Obj[] | undefined;
  layoutHash?: string | undefined;
  layoutChanged?: boolean;
  imageSeen?: boolean;
  toolImages: ToolImageHistory;
  foldedUntilIndex: number;
  turn: number;
  lastTurn: ApiTurn | null;
  processedResults: number;
  seenMessages: number;
  pseudoToolRetried: boolean;
  unlistedToolRetried: boolean;
  fatalError: unknown;
  terminated: boolean;
  readOnlySteps: number;
  lastReadOnlySignature: string | null;
  repeatedReadOnly: number;
  reminderPending: boolean;
  reminderCount: number;
};

export function createBridgeState(): BridgeState {
  return {
    compactionEnabled: false, compacting: false, compacted: false, compactionFailed: false,
    pendingOverflow: undefined, overflowRetryCount: 0, vendorTurns: new WeakMap(),
    dialog: null, toolImages: new Map(), foldedUntilIndex: 0, turn: 0, lastTurn: null, processedResults: 0, seenMessages: 0,
    pseudoToolRetried: false, unlistedToolRetried: false, fatalError: undefined, terminated: false,
    readOnlySteps: 0, lastReadOnlySignature: null, repeatedReadOnly: 0, reminderPending: false, reminderCount: 0,
  };
}

function sliceUtf8Head(buf: Buffer, maxBytes: number): string {
  let end = Math.min(maxBytes, buf.byteLength);
  while (end > 0 && end < buf.byteLength && (buf[end]! & 0xc0) === 0x80) end--;
  return buf.subarray(0, end).toString("utf8");
}

function sliceUtf8Tail(buf: Buffer, maxBytes: number): string {
  let start = Math.max(0, buf.byteLength - maxBytes);
  while (start < buf.byteLength && (buf[start]! & 0xc0) === 0x80) start++;
  return buf.subarray(start).toString("utf8");
}

function clampToolResult(raw: string): string {
  const buf = Buffer.from(raw, "utf8");
  if (buf.byteLength <= MAX_TOOL_RESULT_BYTES) return raw;
  const notice = `\n... [输出过长已截断，原始约 ${buf.byteLength} 字节，仅保留首尾片段] ...\n`;
  const budget = MAX_TOOL_RESULT_BYTES - Buffer.byteLength(notice, "utf8");
  const headBytes = Math.min(TOOL_RESULT_HEAD_BYTES, Math.floor(budget * 0.6));
  const tailBytes = Math.min(TOOL_RESULT_TAIL_BYTES, budget - headBytes);
  return sliceUtf8Head(buf, headBytes) + notice + sliceUtf8Tail(buf, tailBytes);
}

const OLD_TOOL_RESULT_LIMIT = 4_096;
const FOLD_CHECKPOINT_BYTES = 131_072;
const OLD_TOOL_HEAD_BYTES = 1_536;
const OLD_TOOL_TAIL_BYTES = 1_024;
const EFFICIENCY_REMINDER =
  "[效率提醒] 你已连续多步只读查文件而未产生进展，请停止重复翻看，直接基于已掌握信息执行改动、测试或给出结论。";
const READ_ONLY_TOOLS = new Set([
  "read", "grep", "find", "ls", "pi.read", "pi.grep", "pi.find", "pi.ls", "pi.attachment.read",
  "artifact.read", "workspace.list", "workspace.read",
]);

function normalizedToolName(name: string): string {
  return name.replaceAll("__", ".");
}

function readOnlySignature(call: ApiTurn["calls"][number]): string | null {
  const name = normalizedToolName(call.name);
  if (name === "bash" || name === "pi.bash") {
    const cmd = typeof call.args.command === "string" ? call.args.command
      : typeof call.args.cmd === "string" ? call.args.cmd : "";
    return isReadOnlyBashCommand(cmd) ? `${name}:${cmd.trim().replace(/\s+/g, " ")}` : null;
  }
  if (!READ_ONLY_TOOLS.has(name)) return null;
  const args = JSON.stringify(call.args, (_key, value: unknown) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return value;
    const fields = value as Obj;
    return Object.fromEntries(Object.keys(fields).sort().map(key => [key, fields[key]]));
  });
  return `${name}:${args}`;
}

/** Record model tool calls without blocking them; a reminder is appended to the next result. */
export function enforceReadOnlySpin(state: BridgeState): void {
  if (state.reminderCount > 0 && (state.readOnlySteps >= 64 || state.repeatedReadOnly >= 5))
    throw new RuntimeError("read_only_spin", "conflict");
}

export function recordReadOnlyTools(state: BridgeState, calls: readonly ApiTurn["calls"][number][]): void {
  for (const call of calls) {
    const signature = readOnlySignature(call);
    if (!signature) {
      state.readOnlySteps = 0;
      state.lastReadOnlySignature = null;
      state.repeatedReadOnly = 0;
      state.reminderPending = false;
      state.reminderCount = 0;
      continue;
    }
    state.readOnlySteps++;
    if (state.lastReadOnlySignature === signature) state.repeatedReadOnly++;
    else {
      state.lastReadOnlySignature = signature;
      state.repeatedReadOnly = 1;
    }
    if (state.readOnlySteps >= 32 || state.repeatedReadOnly >= 3) state.reminderPending = true;
  }
}

function parsedToolResult(raw: string): unknown {
  try { return JSON.parse(raw) as unknown; } catch { return undefined; }
}

/** Structured tools (notably paged reads) must remain valid JSON on the wire. */
function remindToolResult(raw: string): string {
  const value = parsedToolResult(raw);
  if (value === undefined) return `${raw}\n\n${EFFICIENCY_REMINDER}`;
  const fields = value && typeof value === "object" && !Array.isArray(value) ? value as Obj : { value };
  let key = "efficiencyReminder";
  while (Object.hasOwn(fields, key)) key = `_${key}`;
  return JSON.stringify({ ...fields, [key]: EFFICIENCY_REMINDER });
}

function foldUtf8(raw: string): string {
  const bytes = Buffer.from(raw, "utf8");
  if (bytes.byteLength <= OLD_TOOL_RESULT_LIMIT) return raw;
  const notice = `\n...[旧工具输出已折叠：原始 ${bytes.byteLength} 字节，需要细节时可重新定向读取]...\n`;
  const preview = sliceUtf8Head(bytes, OLD_TOOL_HEAD_BYTES) + notice + sliceUtf8Tail(bytes, OLD_TOOL_TAIL_BYTES);
  return parsedToolResult(raw) === undefined ? preview : JSON.stringify({ folded: true, content: preview });
}

function projectContent(value: unknown, project: (text: string) => string): unknown {
  if (typeof value === "string") return project(value);
  if (!Array.isArray(value)) return value;
  return value.map(part => {
    if (!part || typeof part !== "object") return part;
    const block = part as Obj;
    return block.type === "text" && typeof block.text === "string" ? { ...block, text: project(block.text) } : { ...block };
  });
}

function isVendorToolResult(message: Obj, kind: AdapterIO["account"]["channel"]["kind"]): boolean {
  if (kind === "openai-responses") return message.type === "function_call_output";
  if (kind === "anthropic") {
    return message.role === "user" && Array.isArray(message.content) && message.content.some(block =>
      !!block && typeof block === "object" && (block as Obj).type === "tool_result");
  }
  if (kind === "gemini") {
    return message.role === "user" && Array.isArray(message.parts) && message.parts.some(part =>
      !!part && typeof part === "object" && (part as Obj).functionResponse !== undefined);
  }
  return message.role === "tool";
}

function projectVendorToolResult(message: Obj, kind: AdapterIO["account"]["channel"]["kind"],
  project: (text: string) => string): Obj {
  if (kind === "openai-responses") return { ...message, output: projectContent(message.output, project) };
  if (kind === "anthropic" && Array.isArray(message.content)) {
    return { ...message, content: message.content.map(block => {
      if (!block || typeof block !== "object") return block;
      const item = block as Obj;
      return item.type === "tool_result" ? { ...item, content: projectContent(item.content, project) } : { ...item };
    }) };
  }
  if (kind === "gemini" && Array.isArray(message.parts)) {
    return { ...message, parts: message.parts.map(part => {
      if (!part || typeof part !== "object") return part;
      const item = part as Obj;
      if (!item.functionResponse || typeof item.functionResponse !== "object") return { ...item };
      const response = item.functionResponse as Obj;
      return { ...item, functionResponse: { ...response,
        response: response.response && typeof response.response === "object"
          ? { ...(response.response as Obj), result: projectContent((response.response as Obj).result, project) } : response.response,
      } };
    }) };
  }
  return { ...message, content: projectContent(message.content, project) };
}

function toolHistoryBoundary(dialog: readonly Obj[], kind: AdapterIO["account"]["channel"]["kind"]): number {
  let rounds = 0, boundary = 0, inRound = false;
  for (let i = dialog.length - 1; i >= 0; i--) {
    const isResult = isVendorToolResult(dialog[i]!, kind);
    if (isResult) {
      if (!inRound && ++rounds > 2) break;
      if (rounds === 2) boundary = i;
    }
    inRound = isResult;
  }
  return boundary;
}

/** Build a request-only projection; persisted dialog remains byte-for-byte untouched. */
export function foldToolHistory(dialog: readonly Obj[], kind: AdapterIO["account"]["channel"]["kind"],
  foldedUntilIndex = toolHistoryBoundary(dialog, kind), prefixLength = 0): Obj[] {
  return dialog.map((message, i) => i >= prefixLength && isVendorToolResult(message, kind)
    ? projectVendorToolResult(message, kind, i < foldedUntilIndex ? foldUtf8 : clampToolResult)
    : structuredClone(message));
}

function projectDialog(state: BridgeState, kind: AdapterIO["account"]["channel"]["kind"], checkpoint: number): Obj[] {
  const dialog = state.dialog ?? [], prefixLength = state.prefix?.length ?? 0;
  const boundary = toolHistoryBoundary(dialog, kind);
  let bytes = 0;
  for (let i = Math.max(prefixLength, state.foldedUntilIndex); i < boundary && bytes <= checkpoint; i++) {
    const message = dialog[i]!;
    if (!isVendorToolResult(message, kind)) continue;
    projectVendorToolResult(message, kind, text => {
      const length = Buffer.byteLength(text, "utf8");
      if (length > OLD_TOOL_RESULT_LIMIT) bytes += length;
      return text;
    });
  }
  // A sliding cutoff rewrites the cached prefix every turn. Only advance it in batches.
  if (bytes > checkpoint) state.foldedUntilIndex = boundary;
  const folded = foldToolHistory(dialog, kind, state.foldedUntilIndex, prefixLength);
  state.lastWireDialog = folded;
  return projectToolImages(kind, folded, state.toolImages);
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

function appendUserMessage(kind: AdapterIO["account"]["channel"]["kind"], dialog: Obj[], text: string): void {
  const last = dialog[dialog.length - 1];
  if (last && last.role === "user") {
    if (kind === "anthropic" && Array.isArray(last.content)) {
      dialog[dialog.length - 1] = { ...last, content: [...last.content, { type: "text", text }] };
      return;
    }
    if (kind === "gemini" && Array.isArray(last.parts)) {
      dialog[dialog.length - 1] = { ...last, parts: [...last.parts, { text }] };
      return;
    }
    if (kind === "openai-responses" && Array.isArray(last.content)) {
      dialog[dialog.length - 1] = { ...last, content: [...last.content, { type: "input_text", text }] };
      return;
    }
    if (typeof last.content === "string") {
      dialog[dialog.length - 1] = { ...last, content: `${last.content}\n\n${text}` };
      return;
    }
  }
  dialog.push(textMessage(kind, "user", text));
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

export function deferAcceptedDialog(state: BridgeState, io: AdapterIO): void {
  const { prefix, lastTurn, lastWireDialog } = state;
  if (!prefix?.publish || !lastTurn || lastTurn.calls.length || state.terminated || state.fatalError !== undefined ||
      !io.deferDialogCommit || io.terminal() || io.contextFingerprint === undefined) return;
  const publish = prefix.publish, contextFingerprint = io.contextFingerprint;
  // Image turns end the old prefix epoch: never cache live screenshots as a conversation prefix.
  if (state.unlistedToolRetried || !lastWireDialog || state.layoutChanged || state.imageSeen || lastTurn.truncated) {
    io.deferDialogCommit(() => publish(null));
    return;
  }
  appendAssistantTurn(io.account.channel.kind, lastWireDialog, lastTurn);
  io.deferDialogCommit(() => publish({ dialog: lastWireDialog, contextFingerprint }));
}

/**
 * Bridges Pi SDK's AssistantMessageEventStream to PiOS's pinned-proxy, bounded-retry direct HTTP transport.
 * Preserves vendor dialog blocks, prior persisted session turns, mid-run steer/followUp messages,
 * and dynamically registered Pi MCP / tool_search extensions.
 */
export function createPiStreamSimple(ctx: ModelContext, signal: AbortSignal, io: AdapterIO, state: BridgeState,
  config: Readonly<{ dialogCache?: DirectDialogCache; foldCheckpointBytes?: number }> = {}) {
  const checkpoint = config.foldCheckpointBytes ?? FOLD_CHECKPOINT_BYTES;
  const kind = io.account.channel.kind;
  const projected = () => projectDialog(state, kind, checkpoint);
  return function streamSimple(model: Model<Api>, context: TranscriptContext, options?: SimpleStreamOptions): AssistantMessageEventStream {
    const mergedSignal = options?.signal ? AbortSignal.any([signal, options.signal]) : signal;
    if (state.compacting && state.compactionEnabled && !state.terminated && state.fatalError === undefined) {
      return runCompactionSummaryTurn(ctx, mergedSignal, io, model, context, state.turn++);
    }
    const stream = createAssistantMessageEventStream();
    const partial = emptyAssistant(model);
    let dispatched = false, delivered = false;
    void (async () => {
      try {
        if (state.pendingOverflow && !state.compacted) exhaustCompaction(state, io);
        if (state.terminated || state.fatalError !== undefined) {
          partial.stopReason = "aborted";
          partial.errorMessage = "pios_stream_stopped";
          stream.push({ type: "error", reason: "aborted", error: partial });
          return;
        }
        if (state.turn >= MAX_MODEL_CALLS) {
          state.fatalError = new RuntimeError("turn_limit", "circuit_open");
          partial.stopReason = "error";
          partial.errorMessage = "pios_turn_limit";
          stream.push({ type: "error", reason: "error", error: partial });
          return;
        }
        const replayed = replaySystemState(context.messages);
        const extraTools = extraExtensionTools(ctx, io, replayed.tools);
        const mergedSystem = mergeExtensionSystem(io.system, replayed.sections);
        const turnIo: AdapterIO = {
          ...io, system: mergedSystem, tools: [...io.tools, ...extraTools],
          delta(chunk) { delivered ||= Boolean(chunk); io.delta(chunk); },
          dispatched(fast) { io.dispatched(fast); dispatched = true; },
          observed(...args) { dispatched = false; io.observed(...args); },
        };
        const layout = config.dialogCache ? JSON.stringify(dialogLayoutHash(turnIo)) : undefined;
        if (state.compacted || context.messages.length < state.seenMessages) {
          rebuildDialogFromContext(state, turnIo, context.messages);
        } else if (state.dialog === null) {
          state.prefix = beginDialogPrefix(ctx, turnIo, config.dialogCache);
          state.dialog = state.prefix.dialog;
          state.layoutHash = layout;
          state.imageSeen = io.images.length > 0;
          state.processedResults = context.messages.filter(m => m.role === "toolResult").length;
          state.seenMessages = context.messages.length;
        } else {
          if (state.lastTurn !== null && state.lastTurn.calls.length > 0) {
            const allResults = context.messages.filter((m): m is ToolResultMessage => m.role === "toolResult");
            const fresh = allResults.slice(state.processedResults);
            state.processedResults = allResults.length;
            const byId = new Map(fresh.map(item => [item.toolCallId, readPiToolResult(item)]));
            const ordered = state.lastTurn.calls.map(call => byId.get(call.id) ?? { text: "null" });
            const last = ordered.at(-1);
            if (state.reminderPending && last) {
              ordered[ordered.length - 1] = { ...last, text: remindToolResult(last.text) };
              state.reminderPending = false;
              state.reminderCount++;
            }
            if (continueDialog(io, state.dialog, state.lastTurn, ordered, state.toolImages)) state.imageSeen = true;
          } else if (state.lastTurn !== null) {
            appendAssistantTurn(kind, state.dialog, state.lastTurn);
          }
          for (let i = state.seenMessages; i < context.messages.length; i++) {
            const msg = context.messages[i]!;
            if (msg.role !== "user") continue;
            const text = textOfMessage(msg).trim();
            const images = typeof msg.content === "string" ? [] : msg.content.flatMap(part =>
              part.type === "image" ? [{ mediaType: part.mimeType, base64: part.data }] : []);
            if (images.length) {
              state.imageSeen = true;
              state.dialog.push(userDialogMessage(kind, clampText(text), images));
            } else if (text) appendUserMessage(kind, state.dialog, clampText(text));
          }
          state.seenMessages = context.messages.length;
        }

        if (!state.dialog) throw new RuntimeError("invalid_dialog");
        if (state.layoutHash !== layout) state.layoutChanged = true;
        if (state.dialog[0]?.role === "system" && state.dialog[0].content !== mergedSystem) {
          state.dialog[0] = { role: "system", content: mergedSystem };
        }

        const canRetryPseudo = turnIo.tools.length > 0 && !state.pseudoToolRetried && state.turn + 1 < MAX_MODEL_CALLS;
        const unlisted = (turn: ApiTurn) => turn.calls.some(call => !turnIo.tools.some(tool => tool.name === call.name));
        let apiTurn: ApiTurn, buffered = "";
        if (canRetryPseudo) {
          let flushed = false;
          let matchedPseudo = false;
          const bufferedIo: AdapterIO = {
            ...turnIo,
            delta(chunk) {
              if (flushed) { turnIo.delta(chunk); return; }
              turnIo.activity?.();
              buffered += chunk;
              if (PSEUDO_TOOL_RE.test(buffered)) { matchedPseudo = true; return; }
              if (!matchedPseudo && buffered.length > 512 && !/\[Archived|调用参数|等待你的/i.test(buffered)) {
                flushed = true;
                turnIo.delta(buffered);
                buffered = "";
              }
            },
          };
          apiTurn = await executeDirectTurn(ctx, mergedSignal, bufferedIo, projected(), state.turn);
          if (apiTurn.calls.length === 0 && !flushed && PSEUDO_TOOL_RE.test(apiTurn.text)) {
            buffered = "";
            state.pseudoToolRetried = true;
            state.turn++;
            appendAssistantTurn(kind, state.dialog, apiTurn);
            appendUserMessage(kind, state.dialog, PSEUDO_TOOL_RETRY_PROMPT);
            apiTurn = await executeDirectTurn(ctx, mergedSignal, turnIo, projected(), state.turn);
          }
        } else {
          apiTurn = await executeDirectTurn(ctx, mergedSignal, turnIo, projected(), state.turn);
        }
        if (unlisted(apiTurn)) {
          if (ctx.oneShot || ctx.target?.kind !== "chat" || !turnIo.tools.length || state.unlistedToolRetried || state.turn + 1 >= MAX_MODEL_CALLS)
            throw new RuntimeError("tool_denied", "denied");
          buffered = "";
          state.unlistedToolRetried = true;
          state.turn++;
          // Reject the entire batch before the SDK sees any calls. Pair every wire id, including listed siblings.
          const text = JSON.stringify({ ok: false, error: "tool_not_available",
            message: "本批包含未开放的工具，所有调用均未执行。请只使用当前目录内的工具、直接作答或用已开放的转交工具升级给大脑。" });
          continueDialog(turnIo, state.dialog, apiTurn, apiTurn.calls.map(() => ({ text })), state.toolImages);
          apiTurn = await executeDirectTurn(ctx, mergedSignal, turnIo, projected(), state.turn);
        }
        if (apiTurn.calls.length > 0) {
          if (ctx.oneShot || unlisted(apiTurn)) {
            throw new RuntimeError("tool_denied", "denied");
          }
          for (const call of apiTurn.calls) {
            validateArguments(call.args, 0, isAllowedExtensionTool(call.name) ? "third_party" : false);
          }
        }

        if (buffered) turnIo.delta(buffered);
        if (apiTurn.truncated) {
          const continued = await continueTruncatedText(ctx, mergedSignal, turnIo, projected(), apiTurn, state.turn);
          apiTurn = continued.result;
          state.turn += continued.extraCalls;
          // The continuation helper uses a separate wire dialog; don't publish a partial prefix.
          if (continued.extraCalls || apiTurn.truncated) state.lastWireDialog = undefined;
        }
        recordReadOnlyTools(state, apiTurn.calls);
        enforceReadOnlySpin(state);
        state.lastTurn = apiTurn;
        state.turn++;
        state.pendingOverflow = undefined;
        state.overflowRetryCount = 0;
        state.vendorTurns.set(partial, apiTurn);
        partial.usage = toPiUsage(apiTurn.usage, kind);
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
        const aborted = mergedSignal.aborted;
        const recover = !aborted && error instanceof RuntimeError && error.reason === "context_too_long" &&
          requestOverflowRecovery(state, io, error, dispatched && !delivered);
        if (!recover) state.fatalError ??= error;
        partial.stopReason = aborted ? "aborted" : "error";
        partial.errorMessage = recover ? "prompt is too long" : aborted ? "pios_stream_aborted" : "pios_stream_error";
        stream.push({ type: "error", reason: aborted ? "aborted" : "error", error: partial });
      }
    })();
    return stream;
  };
}
