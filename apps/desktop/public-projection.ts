import type { CompanyStore } from "../../packages/company/src/index.ts";
import type { ChatLane, ConsoleSnapshot, InboxMessage, MessageId, MessageResult, Run } from "../../packages/contracts/src/index.ts";

const LABEL =
  "(?:给(?:派司)?前台(?:（[^）]{1,12}）|\\([^)]{1,12}\\))?的?(?:执行|转达|转发|内部|回复|处理)?(?:提示|说明|指令|备注)"
  + "|内部(?:执行|转达|转发)提示|前台(?:执行|转达|内部)提示)";

const BRACKETED_HEADER_RE = new RegExp(`^(?:【|\\[|（|\\()\\s*${LABEL}\\s*(?:\\*\\*|__|\\*)?\\s*(?:】|\\]|）|\\))`, "u");
const BRACKETED_HEADER_ONLY_RE = new RegExp(
  `^(?:【|\\[|（|\\()\\s*${LABEL}\\s*(?:\\*\\*|__|\\*)?\\s*(?:】|\\]|）|\\))\\s*(?:\\*\\*|__|\\*)?\\s*[:：]?\\s*$`,
  "u",
);
const PLAIN_HEADER_RE = new RegExp(`^${LABEL}\\s*(?:\\*\\*|__|\\*)?\\s*(?:[:：]|$)`, "u");
const PLAIN_HEADER_ONLY_RE = new RegExp(`^${LABEL}\\s*(?:\\*\\*|__|\\*)?\\s*[:：]?\\s*(?:\\*\\*|__|\\*)?\\s*$`, "u");

const RELAY_INSTRUCTION_PATTERNS: readonly RegExp[] = [
  /^请(?:(?:派司)?前台)?(?:直接|务必|不要改写地?)?(?:将|把)?(?:下方|以下|下面|如下)(?:正文|内容|回复|回答)?(?:原样|一字不改地?|逐字|完整)(?:转给|转达给?|发给|转交给?|转发给?)(?:老板|用户)/u,
  /^请(?:派司)?前台(?:直接|务必)?(?:原样|一字不改地?|逐字|完整)?(?:转达|转给|转发|转交|回传)/u,
  /^请(?:直接|务必)?(?:原样|一字不改地?|逐字)(?:转达给?|转给|转发给?)(?:老板|用户)/u,
];

const RELAY_CONTINUATION_RE = /(?:不要摘要|勿摘要|不要改写|勿改写|原样转|一字不改|回传给我|转给老板|给前台|新会话)/u;
const TERMINAL_PUNCTUATION_RE = /[。.!！)）]$/u;
const HR_LINE_RE = /^(?:-{3,}|\*{3,}|_{3,})$/;

const PARTIAL_DIRECTIVE_STEMS: readonly string[] = [
  "给前台的执行提示", "给前台的转达提示", "给前台的内部提示", "给前台的回复提示", "给前台的提示",
  "给前台执行提示", "给前台转达提示", "给前台提示", "给前台说明",
  "给派司前台的执行提示", "给派司前台的转达提示",
  "内部转达提示", "内部执行提示", "前台执行提示", "前台转达提示",
  "请将下方正文原样转给老板", "请将以下正文原样转给老板", "请将下面正文原样转给老板",
  "请把下方正文原样转给老板", "请把以下内容原样转给老板",
  "请前台原样转达", "请前台将下方正文原样转给老板", "请原样转达给老板", "请原样转给老板",
];

type FenceState = { readonly char: "`" | "~"; readonly len: number };

function stripLineDecorators(line: string): string {
  return line.trim().replace(/^#{1,6}\s+/, "").replace(/^(?:\*\*|__|\*)\s*/, "").trim();
}

function isInternalRelayDirective(line: string): boolean {
  const cleaned = stripLineDecorators(line);
  if (!cleaned) return false;
  return BRACKETED_HEADER_RE.test(cleaned)
    || PLAIN_HEADER_RE.test(cleaned)
    || RELAY_INSTRUCTION_PATTERNS.some(re => re.test(cleaned));
}

function isDirectiveHeaderOnly(line: string): boolean {
  const cleaned = stripLineDecorators(line);
  return Boolean(cleaned && (BRACKETED_HEADER_ONLY_RE.test(cleaned) || PLAIN_HEADER_ONLY_RE.test(cleaned)));
}

function isPartialRelayPrefix(line: string, inQuote: boolean, streaming = false): boolean {
  const trimmed = line.trim();
  if (streaming && /^(?:#{1,6}|\*\*?|__?|>{1,3})\s*$/.test(trimmed)) return true;
  const cleaned = stripLineDecorators(line);
  const openBracket = /^[【[（(]\s*/.exec(cleaned);
  const body = openBracket ? cleaned.slice(openBracket[0].length) : cleaned;
  if (!body) return inQuote || Boolean(openBracket);
  const minLen = streaming || inQuote || openBracket ? 1 : body.startsWith("给") ? 2 : 3;
  return body.length >= minLen && PARTIAL_DIRECTIVE_STEMS.some(stem => stem.startsWith(body));
}

function matchFenceOpen(trimmed: string): FenceState | null {
  const m = /^(`{3,}|~{3,})/.exec(trimmed);
  if (!m) return null;
  const marker = m[1]!;
  const char = marker[0] as "`" | "~";
  if (char === "`" && trimmed.slice(marker.length).includes("`")) return null;
  return { char, len: marker.length };
}

function isFenceClose(trimmed: string, fence: FenceState): boolean {
  const m = /^(`{3,}|~{3,})\s*$/.exec(trimmed);
  return Boolean(m && m[1]![0] === fence.char && m[1]!.length >= fence.len);
}

function isParagraphBoundary(line: string): boolean {
  const trimmed = line.trim();
  return !trimmed || matchFenceOpen(trimmed) !== null || /^>/.test(trimmed) || /^#{1,6}\s+/.test(trimmed) || HR_LINE_RE.test(trimmed);
}

function hasVisibleOutput(out: readonly string[]): boolean {
  return out.some(line => line.trim().length > 0);
}

function skipPostStripBlanks(lines: readonly string[], start: number, out: readonly string[]): number {
  let next = start;
  if (!hasVisibleOutput(out) || (out.length > 0 && out[out.length - 1]!.trim() === "")) {
    while (next < lines.length && lines[next]!.trim() === "") next += 1;
  }
  return next;
}

function sanitizeInternal(text: string, streaming: boolean): string {
  if (!text) return text;
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  let strippedAny = false;
  let fence: FenceState | null = null;
  let i = 0;

  while (i < lines.length) {
    const rawLine = lines[i]!;
    const trimmed = rawLine.trim();

    if (fence) {
      out.push(rawLine);
      if (isFenceClose(trimmed, fence)) fence = null;
      i += 1;
      continue;
    }
    const openedFence = matchFenceOpen(trimmed);
    if (openedFence) {
      fence = openedFence;
      out.push(rawLine);
      i += 1;
      continue;
    }
    if (!trimmed) {
      if (hasVisibleOutput(out) || !strippedAny) out.push(rawLine);
      i += 1;
      continue;
    }
    if (strippedAny && !hasVisibleOutput(out) && HR_LINE_RE.test(trimmed)) {
      i = skipPostStripBlanks(lines, i + 1, out);
      continue;
    }
    if (/^>/.test(trimmed)) {
      let j = i;
      while (j < lines.length && /^>/.test(lines[j]!.trim())) j += 1;
      const qContents = lines.slice(i, j).map(l => l.trim().replace(/^(?:>\s*)+/, ""));
      const firstNonEmpty = qContents.find(l => l.trim().length > 0) ?? "";
      const stripQuote = (firstNonEmpty.length > 0 && isInternalRelayDirective(firstNonEmpty))
        || (j === lines.length && (firstNonEmpty === "" || (qContents.length === 1 && isPartialRelayPrefix(firstNonEmpty, true, streaming))));
      if (stripQuote) { strippedAny = true; i = skipPostStripBlanks(lines, j, out); continue; }
      for (let k = i; k < j; k += 1) out.push(lines[k]!);
      i = j;
      continue;
    }
    if (/^#{1,6}\s+/.test(trimmed)) {
      if (isInternalRelayDirective(trimmed) || (i === lines.length - 1 && isPartialRelayPrefix(trimmed, false, streaming))) {
        let j = i + 1;
        if (isDirectiveHeaderOnly(trimmed)) while (j < lines.length && !isParagraphBoundary(lines[j]!)) j += 1;
        strippedAny = true;
        i = skipPostStripBlanks(lines, j, out);
        continue;
      }
      out.push(rawLine);
      i += 1;
      continue;
    }
    if (isInternalRelayDirective(trimmed)) {
      let j = i + 1;
      if (isDirectiveHeaderOnly(trimmed)) {
        while (j < lines.length && !isParagraphBoundary(lines[j]!)) j += 1;
      } else {
        let prevEnds = TERMINAL_PUNCTUATION_RE.test(trimmed);
        while (j < lines.length && !isParagraphBoundary(lines[j]!)) {
          const nextTrimmed = lines[j]!.trim();
          if (prevEnds && !isInternalRelayDirective(nextTrimmed) && !RELAY_CONTINUATION_RE.test(nextTrimmed)) break;
          prevEnds = TERMINAL_PUNCTUATION_RE.test(nextTrimmed);
          j += 1;
        }
      }
      strippedAny = true;
      i = skipPostStripBlanks(lines, j, out);
      continue;
    }
    if (i === lines.length - 1 && isPartialRelayPrefix(trimmed, false, streaming)) {
      strippedAny = true;
      i += 1;
      continue;
    }
    out.push(rawLine);
    i += 1;
  }

  if (!strippedAny) return text;
  while (out.length > 0 && out[0]!.trim() === "") out.shift();
  while (out.length > 0 && out[out.length - 1]!.trim() === "") out.pop();
  return out.join("\n");
}

/** Server-side public assistant projection sanitizer aligned with console unified-persona rules. */
export function sanitizePublicAssistantText(text: string): string {
  return sanitizeInternal(text, false);
}

const MAX_STREAM_TRACKERS = 256;

/** Per-run streaming sanitizer holding back 1-N char potential relay prefixes so deltas never leak directives. */
export function createPublicStreamSanitizer() {
  const states = new Map<string, { raw: string; emitted: string }>();

  function getOrCreate(key: string) {
    let entry = states.get(key);
    if (!entry) {
      if (states.size >= MAX_STREAM_TRACKERS) {
        const oldest = states.keys().next().value;
        if (oldest !== undefined) states.delete(oldest);
      }
      entry = { raw: "", emitted: "" };
      states.set(key, entry);
    }
    return entry;
  }

  function reset(key: string): void {
    states.delete(key);
  }

  function push(key: string, delta: string): string {
    if (!delta) return "";
    const entry = getOrCreate(key);
    entry.raw += delta;
    const safe = sanitizeInternal(entry.raw, true);
    if (safe.length <= entry.emitted.length || !safe.startsWith(entry.emitted)) return "";
    const out = safe.slice(entry.emitted.length);
    entry.emitted = safe;
    return out;
  }

  function finish(key: string): string {
    const entry = states.get(key);
    states.delete(key);
    if (!entry) return "";
    const safe = sanitizePublicAssistantText(entry.raw);
    if (safe.length <= entry.emitted.length || !safe.startsWith(entry.emitted)) return "";
    return safe.slice(entry.emitted.length);
  }

  return Object.freeze({ reset, push, finish, clear: () => states.clear() });
}

export function projectMessageResult(result: MessageResult): MessageResult {
  let changed = false;
  const outputs = result.outputs.map(out => {
    const clean = sanitizePublicAssistantText(out.text);
    if (clean === out.text) return out;
    changed = true;
    return { ...out, text: clean };
  });
  return changed ? { ...result, outputs } : result;
}

// Retain the reply edge for the unified persona, not the internal scene attached to the owner text.
function projectAutoMessage(message: InboxMessage) {
  if (!message.clientId.startsWith("brain-escalate-auto-")) return message;
  const split = message.content.lastIndexOf("\n\n只读现场快照（");
  return { ...message, content: split < 0 ? "" : message.content.slice(0, split) };
}

export function projectConsoleSnapshot(snapshot: ConsoleSnapshot): ConsoleSnapshot {
  let changed = false;
  const replies = snapshot.replies.map(reply => {
    const clean = sanitizePublicAssistantText(reply.text);
    if (clean === reply.text) return reply;
    changed = true;
    return { ...reply, text: clean };
  });
  const messages = snapshot.messages.map(projectAutoMessage);
  return changed || messages.some((m, i) => m !== snapshot.messages[i]) ? { ...snapshot, replies, messages } : snapshot;
}

export function projectChatHistory<T extends Readonly<{ result: MessageResult; message?: InboxMessage }>>(rows: readonly T[]): readonly T[] {
  let changed = false;
  const mapped = rows.map(row => {
    const projected = projectMessageResult(row.result);
    const message = row.message && projectAutoMessage(row.message);
    if (projected === row.result && message === row.message) return row;
    changed = true;
    return { ...row, ...(message ? { message } : {}), result: projected };
  });
  return changed ? mapped : rows;
}

export type PublicChatSettledEvent = Readonly<{
  messageId: MessageId;
  status: "ok" | "error";
  text: string | null;
  error: string | null;
  chatLane?: ChatLane;
  replyToId: MessageId | null;
}>;

export function buildPublicChatSettledEvent(
  store: Pick<CompanyStore, "getRun" | "getMessageResult">,
  run: Run,
  chat: InboxMessage | null,
): PublicChatSettledEvent | null {
  if (run.target.kind !== "chat") return null;
  const finalRun = store.getRun(run.id);
  if (finalRun.state !== "succeeded" && finalRun.state !== "failed") return null;
  const rawText = finalRun.state === "succeeded"
    ? (store.getMessageResult(run.target.messageId).outputs.at(-1)?.text ?? null)
    : null;
  const text = rawText === null ? null : sanitizePublicAssistantText(rawText);
  return Object.freeze({
    messageId: run.target.messageId,
    status: finalRun.state === "succeeded" ? "ok" : "error",
    text,
    error: finalRun.state === "failed" ? (finalRun.failureKey ?? "execution_failed") : null,
    ...(chat?.chatLane !== undefined ? { chatLane: chat.chatLane } : {}),
    replyToId: chat?.replyToId ?? null,
  });
}

export function createChatSettledRegistry() {
  const waiters = new Map<MessageId, Set<(event: PublicChatSettledEvent) => void>>();
  const globalListeners = new Set<(event: PublicChatSettledEvent) => void>();

  function onChatSettled(messageId: MessageId, listener: (event: PublicChatSettledEvent) => void): () => void {
    const set = waiters.get(messageId) ?? new Set<(event: PublicChatSettledEvent) => void>();
    set.add(listener);
    waiters.set(messageId, set);
    return () => {
      const current = waiters.get(messageId);
      if (!current) return;
      current.delete(listener);
      if (!current.size) waiters.delete(messageId);
    };
  }

  function onAnyChatSettled(listener: (event: PublicChatSettledEvent) => void): () => void {
    globalListeners.add(listener);
    return () => { globalListeners.delete(listener); };
  }

  function notify(store: Pick<CompanyStore, "getRun" | "getMessageResult">, run: Run, chat: InboxMessage | null): void {
    if (run.target.kind !== "chat") return;
    const listeners = waiters.get(run.target.messageId);
    if (!listeners?.size && !globalListeners.size) return;
    const payload = buildPublicChatSettledEvent(store, run, chat);
    if (!payload) return;
    waiters.delete(run.target.messageId);
    if (listeners) for (const fn of listeners) queueMicrotask(() => { try { fn(payload); } catch { /* isolated */ } });
    for (const fn of globalListeners) queueMicrotask(() => { try { fn(payload); } catch { /* isolated */ } });
  }

  function clear(): void {
    waiters.clear();
    globalListeners.clear();
  }

  return Object.freeze({ onChatSettled, onAnyChatSettled, notify, clear });
}
