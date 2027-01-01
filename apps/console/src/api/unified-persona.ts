import type { ChatLane } from "@pios/contracts";

export const MAIN_CHAT_UNIFIED_AUTHOR = "派司";
export const DIRECT_BRAIN_AUTHOR = "总控大脑";

export interface MainChatPersona {
  readonly authorLabel: string;
  readonly showLaneBadge: boolean;
}

const UNIFIED_MAIN_CHAT_PERSONA: MainChatPersona = Object.freeze({
  authorLabel: MAIN_CHAT_UNIFIED_AUTHOR,
  showLaneBadge: false,
});

export function isEscalatedMainBrainClientId(clientId: string | undefined): boolean {
  return Boolean(clientId && (clientId.startsWith("brain-escalate-") || clientId.startsWith("brain-supplement-")));
}

export function resolveMainChatPersona(
  _item?: { readonly chatLane?: ChatLane | undefined; readonly clientId?: string | undefined } | null,
): MainChatPersona {
  return UNIFIED_MAIN_CHAT_PERSONA;
}

const LABEL =
  "(?:给(?:派司)?前台(?:（[^）]{1,12}）|\\([^)]{1,12}\\))?的?(?:执行|转达|转发|内部|回复|处理)?(?:提示|说明|指令|备注)"
  + "|内部(?:执行|转达|转发)提示|前台(?:执行|转达|内部)提示|内部(?:转达|转发)|转给前台|给(?:派司)?前台)";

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
  "内部转达提示", "内部执行提示", "前台执行提示", "前台转达提示", "内部转达", "转给前台",
  "请将下方正文原样转给老板", "请将以下正文原样转给老板", "请将下面正文原样转给老板",
  "请把下方正文原样转给老板", "请把以下内容原样转给老板",
  "请前台原样转达", "请前台将下方正文原样转给老板", "请原样转达给老板", "请原样转给老板",
];

type FenceState = { readonly char: "`" | "~"; readonly len: number };

function stripLineDecorators(line: string): string {
  return line
    .trim()
    .replace(/^#{1,6}\s+/, "")
    .replace(/^[-*•]\s+/, "")
    .replace(/^(?:\*\*|__|\*)\s*/, "")
    .trim();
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

function isPartialRelayPrefix(line: string, inQuote: boolean): boolean {
  const cleaned = stripLineDecorators(line);
  const openBracket = /^[【[（(]\s*/.exec(cleaned);
  const body = openBracket ? cleaned.slice(openBracket[0].length) : cleaned;
  if (!body) return inQuote || Boolean(openBracket);
  const minLen = inQuote || openBracket ? 1 : body.startsWith("给") ? 2 : 3;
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

export function sanitizePublicAssistantText(text: string): string {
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
        || (j === lines.length && (firstNonEmpty === "" || (qContents.length === 1 && isPartialRelayPrefix(firstNonEmpty, true))));
      if (stripQuote) { strippedAny = true; i = skipPostStripBlanks(lines, j, out); continue; }
      for (let k = i; k < j; k += 1) out.push(lines[k]!);
      i = j;
      continue;
    }
    if (/^#{1,6}\s+/.test(trimmed)) {
      if (isInternalRelayDirective(trimmed) || (i === lines.length - 1 && isPartialRelayPrefix(trimmed, false))) {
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
    if (i === lines.length - 1 && isPartialRelayPrefix(trimmed, false)) {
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
