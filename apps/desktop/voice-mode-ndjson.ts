import type { InputAction } from "../../packages/contracts/src/index.ts";
import { parseInput } from "../../packages/tools/src/host-cua.ts";

export type FastLine = Readonly<{ n: number } & (
  { op: "input"; args: Exclude<InputAction, { kind: "clipboard" }> } |
  { op: "url"; args: { url: string } } | { op: "wait"; args: { ms: number } } |
  { op: "app"; args: { action: "open" | "activate"; appName: string } } | { op: "end" })>;

function invalid(code = "invalid_args"): never { throw new Error(`malformed_action:${code}`); }

export function exact(value: unknown, ...keys: string[]): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

const fenceTag = /^```[A-Za-z0-9_-]*$/u;
function fenceLine(source: string) {
  let start = 0, end = source.length;
  while (source[start] === " " || source[start] === "\t") start++;
  while (end > start && (source[end - 1] === " " || source[end - 1] === "\t" || source[end - 1] === "\r")) end--;
  return source.slice(start, end);
}

function stripCodeFence(source: string): string {
  const frame = source.trim();
  const first = frame.indexOf("\n"), last = frame.lastIndexOf("\n");
  return first >= 0 && last > first && fenceTag.test(fenceLine(frame.slice(0, first))) &&
    fenceLine(frame.slice(last + 1)) === "```" ? frame.slice(first + 1, last) : source;
}

/** JSON grammar with duplicate-member detection, including escaped aliases and nested objects. */
export function strictJson(input: string): unknown {
  const tokens = /[\t\n\r ]*("(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"|[{}\[\]:,]|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)/y;
  const next = () => tokens.exec(input)?.[1] ?? invalid();
  function read(token: string, depth: number): unknown {
    if (depth > 24) invalid();
    if (token === "{" || token === "[") {
      if (depth >= 24) invalid();
      const object = token === "{", end = object ? "}" : "]";
      const record: Record<string, unknown> = Object.create(null), array: unknown[] = [];
      for (let t = next(); t !== end;) {
        if (object) {
          if (!t.startsWith('"')) invalid();
          const key: string = JSON.parse(t);
          if (/[\uD800-\uDFFF]/u.test(key) || Object.hasOwn(record, key) || next() !== ":") invalid();
          record[key] = read(next(), depth + 1);
        } else array.push(read(t, depth + 1));
        t = next();
        if (t === end) break;
        if (t !== ",") invalid();
        t = next();
        if (t === end) invalid();
      }
      return object ? record : array;
    }
    if (token.startsWith('"')) {
      const value: string = JSON.parse(token);
      if (/[\uD800-\uDFFF]/u.test(value)) invalid();
      return value;
    }
    if (token === "true" || token === "false" || token === "null") return JSON.parse(token) as unknown;
    if (!/^-?\d/.test(token) || !Number.isFinite(Number(token))) invalid();
    return Number(token);
  }
  const result = read(next(), 0);
  if (/[^\t\n\r ]/.test(input.slice(tokens.lastIndex))) invalid();
  return result;
}

const STRUCTURED_LIMIT = 16 * 1024;
const invisible = /[\u200b-\u200d\ufeff]/u;
const jsonSpace = (ch: string | undefined) => ch === " " || ch === "\t" || ch === "\r" || ch === "\n";
const quote = (ch: string | undefined) => ch === '"' || ch === "“";

// End is exclusive. An unterminated string is left for strictJson to reject.
function quotedEnd(source: string, start: number) {
  const close = source[start] === "“" ? "”" : '"';
  for (let i = start + 1; i < source.length; i++) {
    if (source[i] === "\\") i++;
    else if (source[i] === close) return i + 1;
  }
  return source.length;
}

const dsmlActions = new Set(["click", "double_click", "right_click", "drag", "scroll", "type", "hotkey", "press",
  "wait", "open_app", "activate_app", "open_url", "url", "app"]);
const dsmlNumbers = new Set(["x", "y", "toX", "toY", "amount", "steps", "clicks", "deltaY", "ms"]);
type DsmlParameter = { body: string; asJson: boolean };
type DsmlCall = { op: string; parameters: Record<string, DsmlParameter> };

function readDsml(source: string, start: number, calls: DsmlCall[]) {
  const block = /<([|｜])DSML\1function_calls\s*>/y;
  const blockEnd = /<\/([|｜])DSML\1function_calls\s*>/y;
  const invoke = /<([|｜])DSML\1invoke\s+name\s*=\s*"([a-z_]{1,32})"\s*>/y;
  const invokeEnd = /<\/([|｜])DSML\1invoke\s*>/y;
  const parameter = /<([|｜])DSML\1parameter\s+name\s*=\s*"([A-Za-z_][\w-]{0,39})"(?:\s+string\s*=\s*"(true|false)")?\s*>/y;
  const parameterEnd = /<\/([|｜])DSML\1parameter\s*>/y;
  const nextTag = /<\/?[|｜]DSML[|｜]/g;
  let pos = start;
  const eat = (tag: RegExp) => {
    tag.lastIndex = pos;
    const match = tag.exec(source);
    if (match) pos = tag.lastIndex;
    return match;
  };
  const skipSpace = () => { while (jsonSpace(source[pos])) pos++; };
  if (!eat(block)) return invalid("invalid_dsml");
  for (;;) {
    skipSpace();
    if (eat(blockEnd)) return pos;
    const op = eat(invoke)?.[2];
    if (!op || !dsmlActions.has(op)) return invalid("invalid_dsml_tool");
    if (calls.length >= 3) return invalid("too_many_actions");
    const parameters: Record<string, DsmlParameter> = Object.create(null);
    for (;;) {
      skipSpace();
      if (eat(invokeEnd)) break;
      const attr = eat(parameter), key = attr?.[2];
      if (!key || Object.hasOwn(parameters, key)) return invalid("invalid_dsml_parameter");
      const begin = pos;
      nextTag.lastIndex = begin;
      const end = nextTag.exec(source)?.index;
      if (end === undefined) return invalid("invalid_dsml_parameter");
      pos = end;
      if (!eat(parameterEnd)) return invalid("invalid_dsml_parameter");
      const body = source.slice(begin, end);
      const asJson = attr?.[3] === "false" || (attr?.[3] === undefined &&
        (dsmlNumbers.has(key) || (key === "keys" && body.trimStart().startsWith("["))));
      parameters[key] = { body, asJson };
    }
    calls.push({ op, parameters });
  }
}

function prepareStructured(raw: string) {
  if (Buffer.byteLength(raw) > STRUCTURED_LIMIT) return invalid("oversize_json");
  const think = /<think>/iy, tags = /<(\/?)think>/ig, dsml = /<\/?[|｜]DSML[|｜]/y;
  const calls: DsmlCall[] = [];
  let frame = "";
  for (let i = 0; i < raw.length;) {
    const ch = raw[i]!;
    if (quote(ch)) {
      const end = quotedEnd(raw, i);
      frame += raw.slice(i, end); i = end; continue;
    }
    if (ch === "<") {
      think.lastIndex = dsml.lastIndex = i;
      if (think.test(raw)) {
        tags.lastIndex = think.lastIndex;
        let depth = 1;
        for (let tag = tags.exec(raw); tag !== null; tag = tags.exec(raw)) {
          depth += tag[1] ? -1 : 1;
          if (!depth) break;
        }
        // Never truncate at an unmatched tag or recover an answer from unfinished reasoning.
        if (depth) return invalid("invalid_json");
        frame += "\n"; i = tags.lastIndex; continue;
      }
      if (dsml.test(raw)) { frame += "\n"; i = readDsml(raw, i, calls); continue; }
    }
    if (!invisible.test(ch)) frame += ch;
    i++;
  }
  return { frame: stripCodeFence(frame.trim()).trim(), calls };
}

function repairQuotes(source: string) {
  let result = "";
  for (let i = 0; i < source.length;) {
    const ch = source[i]!;
    if (!quote(ch)) { result += ch; i++; continue; }
    const end = quotedEnd(source, i);
    if (ch === "“" && source[end - 1] === "”" && end > i + 1) {
      result += '"' + source.slice(i + 1, end - 1).replace(/\\[\s\S]|"/gu, m => m === '"' ? '\\"' : m) + '"';
    } else result += source.slice(i, end);
    i = end;
  }
  return result;
}

function removeTrailingCommas(source: string) {
  let result = "", previous: string | undefined;
  for (let i = 0; i < source.length;) {
    const ch = source[i]!;
    if (quote(ch)) {
      const end = quotedEnd(source, i);
      result += source.slice(i, end); i = end; previous = '"'; continue;
    }
    if (ch === "," && previous !== "{" && previous !== "[" && previous !== ",") {
      let next = i + 1;
      while (jsonSpace(source[next])) next++;
      if (source[next] === "}" || source[next] === "]") { i++; continue; }
    }
    if (!jsonSpace(ch)) previous = ch;
    result += ch; i++;
  }
  return result;
}

// Prefer the final top-level object. Never unwrap arrays, malformed parents, or an open fence.
function lastObject(source: string) {
  const closing: string[] = [];
  let start = -1, lastStart = -1, lastEnd = -1, fence = false;
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (quote(ch)) { i = quotedEnd(source, i) - 1; continue; }
    if (!closing.length && source.startsWith("```", i)) { fence = !fence; i += 2; continue; }
    if (ch === "{" || ch === "[") {
      if (!closing.length) start = ch === "{" ? i : -1;
      if (closing.length >= 24) return invalid("invalid_json");
      closing.push(ch === "{" ? "}" : "]");
    } else if (ch === "}" || ch === "]") {
      if (closing.pop() !== ch) return invalid("invalid_json");
      if (!closing.length && start >= 0) { lastStart = start; lastEnd = i + 1; }
    }
  }
  if (fence || closing.length || lastStart < 0) return invalid("invalid_json");
  return source.slice(lastStart, lastEnd);
}

function recoverObject(frame: string): Record<string, unknown> {
  let normalized = frame;
  const candidates = [() => frame, () => (normalized = repairQuotes(frame)), () => removeTrailingCommas(normalized),
    () => removeTrailingCommas(repairQuotes(lastObject(frame)))];
  for (const candidate of candidates) {
    let value: unknown;
    try { value = strictJson(candidate()); } catch { continue; }
    if (!value || typeof value !== "object" || Array.isArray(value)) return invalid("invalid_json");
    return value as Record<string, unknown>;
  }
  return invalid("invalid_json");
}

/** Recovery is syntax-only. Callers must validate the returned object against their own schema. */
export function recoverStructuredObject(raw: string): Record<string, unknown> {
  return recoverObject(prepareStructured(raw).frame);
}

export type FallbackPoint = Readonly<{ x?: number; y?: number; coordSpace?: "image" | "logical"; display?: string }>;
const aliases = new Map(Object.entries({
  win: "cmd", windows: "cmd", command: "cmd", super: "cmd", meta: "cmd", "⌘": "cmd", control: "ctrl", "⌃": "ctrl", option: "opt", "⌥": "opt",
  "⇧": "shift", esc: "escape", enter: "return", del: "delete", back: "backspace", arrowup: "up", arrow_up: "up",
  arrowdown: "down", arrow_down: "down", arrowleft: "left", arrow_left: "left", arrowright: "right", arrow_right: "right",
  page_up: "pageup", pgup: "pageup", page_down: "pagedown", pgdn: "pagedown",
}));
function normalizeInput(a: Record<string, unknown>, point?: FallbackPoint) {
  const kind = a.kind === "press" ? "hotkey" : a.kind;
  if (typeof kind !== "string") invalid();
  a.kind = kind;
  for (const key of ["label", "description", "target", "element"]) delete a[key];
  if (kind === "type" || kind === "hotkey") {
    if (a.display === "primary") delete a.display;
    if (a.coordSpace === "image" || a.coordSpace === "logical") delete a.coordSpace;
    if (kind === "type") return a;
    if (typeof a.key === "string" && a.keys === undefined) { a.keys = a.key; delete a.key; }
    const values = typeof a.keys === "string" ? [a.keys] : a.keys;
    if (!Array.isArray(values) || !values.every((k: unknown) => typeof k === "string")) invalid("invalid_hotkey");
    const single = values.length === 1 ? String(values[0]).trim() : "";
    if (/^[!-~]$/u.test(single) && !/[a-z0-9]/iu.test(single)) {
      delete a.keys;
      if (!exact(a, "kind")) invalid("invalid_hotkey");
      return { kind: "type", text: single };
    }
    a.keys = (single ? single.split("+") : values).map((k: string) => {
      const key = k.trim().toLowerCase();
      return aliases.get(key) ?? key;
    });
    return a;
  }
  if (!["click", "double_click", "right_click", "drag", "scroll"].includes(kind)) invalid();
  if (a.display === undefined && point?.display) a.display = point.display;
  if ((a.button === "left" && (kind === "click" || kind === "double_click")) ||
      (a.button === "right" && kind === "right_click")) delete a.button;
  if (kind === "scroll") {
    if (typeof a.direction !== "string" || !["up", "down", "left", "right"].includes(a.direction.toLowerCase()))
      invalid("scroll_missing_direction");
    a.direction = a.direction.toLowerCase();
    if (typeof a.deltaY === "number" && Number.isFinite(a.deltaY)) delete a.deltaY;
    if (point?.x !== undefined && point.y !== undefined && point.coordSpace !== undefined &&
        (a.x === undefined || a.y === undefined)) {
      if (a.coordSpace !== undefined && a.coordSpace !== point.coordSpace) invalid();
      if (a.x === undefined) a.x = point.x;
      if (a.y === undefined) a.y = point.y;
      a.coordSpace = point.coordSpace;
    }
    for (const alias of ["steps", "clicks"]) {
      if (a.amount === undefined && a[alias] !== undefined) { a.amount = a[alias]; delete a[alias]; }
    }
    const amount = a.amount;
    if (typeof amount === "number" && amount >= 1 && amount <= 5000)
      a.amount = amount > 50 ? Math.min(20, Math.max(1, Math.round(amount / 120))) : Math.round(amount);
  }
  if (a.coordSpace === undefined && point?.coordSpace === "image") a.coordSpace = "image";
  for (const field of ["x", "y", "toX", "toY"]) {
    const v = a[field];
    if (typeof v === "number" && Number.isFinite(v)) {
      if (Math.abs(v) > 1_000_000 || (a.coordSpace === "image" && (v < 0 || v > 131071))) invalid();
      a[field] = Math.round(v * 100) / 100;
    }
  }
  return a;
}

export function parseLine(source: string, n: number, point?: FallbackPoint): FastLine {
  let value: unknown;
  try { value = strictJson(source); } catch { return invalid("invalid_json"); }
  if (exact(value, "n", "op") && value.n === n && value.op === "end") return { n, op: "end" };
  if (!exact(value, "n", "op", "args") || value.n !== n || !value.args ||
      typeof value.args !== "object" || Array.isArray(value.args)) return invalid();
  if (value.op === "url" && exact(value.args, "url")) {
    const { url } = value.args;
    if (typeof url !== "string" || Buffer.byteLength(url) > 2048 || /[\s\p{Cc}\\]/u.test(url) ||
        !/^https?:\/\/[^/?#]+/iu.test(url) || /^https?:\/\/[^/?#]*@/iu.test(url) || !URL.canParse(url)) invalid();
    const parsed = new URL(url);
    if (!parsed.hostname || parsed.username || parsed.password || Buffer.byteLength(parsed.href) > 2048) invalid();
    return { n, op: "url", args: { url: parsed.href } };
  }
  if (value.op === "wait" && exact(value.args, "ms")) {
    const { ms } = value.args;
    if (typeof ms !== "number" || !Number.isInteger(ms) || ms < 100 || ms > 3000) invalid("invalid_wait");
    return { n, op: "wait", args: { ms } };
  }
  if (value.op === "input") {
    const input = normalizeInput({ ...value.args }, point);
    try {
      const args = parseInput(input, { allowScroll: true, allowClipboard: false });
      if (args.kind === "clipboard") invalid();
      return { n, op: "input", args };
    } catch { return invalid(input.kind === "hotkey" ? "invalid_hotkey" : "invalid_args"); }
  }
  if (value.op !== "app" || !exact(value.args, "action", "appName") ||
      (value.args.action !== "open" && value.args.action !== "activate") || typeof value.args.appName !== "string") {
    return invalid();
  }
  const appName = value.args.appName.normalize("NFKC").trim();
  if (!/^[\p{L}\p{N}][\p{L}\p{M}\p{N} ._+&()’-]{0,119}$/u.test(appName)) return invalid();
  return { n, op: "app", args: { action: value.args.action, appName } };
}

type Action = Exclude<FastLine, { op: "end" }>;
export type VisionTurn = { status: "act"; actions: Action[]; say?: string } |
  { status: "done" | "need_user"; reply: string } | { status: "delegate_pios"; step: 2 };

function visionAction(raw: unknown, index: number, point?: FallbackPoint): Action {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return invalid();
  const n = index + 1;
  let op: unknown, args: Record<string, unknown>;
  if (exact(raw, "op", "args") || (exact(raw, "n", "op", "args") && raw.n === n)) {
    if (!raw.args || typeof raw.args !== "object" || Array.isArray(raw.args)) return invalid();
    op = raw.op; args = { ...raw.args };
  } else {
    const { op: name, kind, ...rest } = raw as Record<string, unknown>;
    if (name !== undefined && kind !== undefined) invalid();
    op = name ?? kind; args = rest;
  }
  if (op === "open_url") op = "url";
  if (op === "open_app" || op === "activate_app") {
    if (Object.hasOwn(args, "action")) invalid();
    if (exact(args, "appNameOrBundleId")) args = { appName: args.appNameOrBundleId };
    args.action = op === "open_app" ? "open" : "activate";
    op = "app";
  }
  if (op !== "input" && op !== "url" && op !== "wait" && op !== "app") {
    if (typeof op !== "string" || Object.hasOwn(args, "kind")) return invalid();
    args.kind = op; op = "input";
  }
  const line = parseLine(JSON.stringify({ n, op, args }), n, point);
  return line.op === "end" ? invalid() : line;
}

export function parseVisionTurn(raw: string, fallbackPoint?: FallbackPoint): VisionTurn {
  const { frame, calls } = prepareStructured(raw);
  if (!frame && calls.length) {
    const actions = calls.map(({ op, parameters }, i) => {
      const args: Record<string, unknown> = Object.create(null);
      for (const [key, { body, asJson }] of Object.entries(parameters)) {
        args[key] = asJson ? strictJson(body) : body;
      }
      return visionAction({ op, args }, i, fallbackPoint);
    });
    return { status: "act", actions };
  }
  if (/^\{\s*"n"\s*:/u.test(frame)) {
    const actions: Action[] = [];
    const decoder = createFastDecoder(line => {
      if (line.op === "end") return;
      if (actions.length >= 3) invalid("too_many_actions");
      actions.push(line);
    }, fallbackPoint);
    decoder.push(Buffer.from(frame)); decoder.finish();
    if (!actions.length) invalid();
    return { status: "act", actions };
  }
  const value = recoverObject(frame);
  if (!("status" in value) && !("n" in value) && ("kind" in value || "op" in value))
    return { status: "act", actions: [visionAction(value, 0, fallbackPoint)] };
  if (value.status === "act" && "reply" in value && !("say" in value)) { value.say = value.reply; delete value.reply; }
  for (const key of value.status === "act" ? ["thought", "reason", "plan", "note"] : ["thought", "reason"]) {
    const text = value[key];
    if (text !== undefined && (typeof text !== "string" || text.length > 500)) invalid();
    delete value[key];
  }
  if ((value.status === "done" || value.status === "need_user") && Array.isArray(value.actions) && !value.actions.length)
    delete value.actions;
  if (exact(value, "status", "step") && value.status === "delegate_pios" && value.step === 2)
    return { status: value.status, step: 2 };
  if (exact(value, "status", "reply") && (value.status === "done" || value.status === "need_user") &&
      typeof value.reply === "string" && value.reply.trim() && value.reply.length <= 500)
    return { status: value.status, reply: value.reply.trim() };
  for (const key of ["actions", "action"]) {
    if (!(exact(value, "status", key) || exact(value, "status", key, "say")) || value.status !== "act") continue;
    const items = key === "actions" ? value[key] : [value[key]];
    if (!Array.isArray(items) || !items.length) invalid();
    if (items.length > 3) invalid("too_many_actions");
    const say = value.say;
    if (say !== undefined && (typeof say !== "string" || say.length > 500)) invalid();
    return { status: "act", actions: items.map((item, i) => visionAction(item, i, fallbackPoint)), ...(say ? { say } : {}) };
  }
  return invalid();
}

export function createFastDecoder(accept: (line: FastLine) => void, point?: FallbackPoint) {
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  let line = "", frame = "", n = 0, bytes = 0, ended = false, finished = false, broken = false;
  const closing: string[] = [];
  let fence: "bare" | "open" | "closed" = "bare";
  function consume(source: string) {
    if (Buffer.byteLength(source) > 4096) invalid();
    if (!frame) {
      const framing = fenceLine(source);
      if (!framing) return;
      if (n === 0 && fence === "bare" && fenceTag.test(framing)) { fence = "open"; return; }
      if (ended && fence === "open" && framing === "```") { fence = "closed"; return; }
      if (ended || !framing.startsWith("{")) return invalid();
    }
    frame += (frame ? "\n" : "") + source;
    if (Buffer.byteLength(frame) > 4096) return invalid();
    let quoted = false, escaped = false;
    for (const ch of source) {
      if (quoted) {
        if (escaped) escaped = false;
        else if (ch === "\\") escaped = true;
        else if (ch === '"') quoted = false;
      } else if (ch === '"') quoted = true;
      else if (ch === "{" || ch === "[") closing.push(ch === "{" ? "}" : "]");
      else if (ch === "}" || ch === "]") {
        if (closing.pop() !== ch) return invalid();
        if (!closing.length) break; // strictJson still validates everything after the close.
      }
    }
    if (quoted) return invalid(); // A JSON string may contain an escaped newline, not a physical one.
    if (closing.length) return;
    const action = parseLine(frame, ++n, point);
    frame = "";
    ended = action.op === "end";
    accept(action);
  }
  return Object.freeze({
    push(chunk: Uint8Array) {
      if (broken || finished || (bytes += chunk.byteLength) > 16 * 1024) return invalid();
      try {
        line += decoder.decode(chunk, { stream: true });
        for (let at = line.indexOf("\n"); at !== -1; at = line.indexOf("\n")) {
          const source = line.slice(0, at);
          line = line.slice(at + 1);
          consume(source);
        }
        if (Buffer.byteLength(line) > 4096) invalid();
      } catch (error) { broken = true; throw error; }
    },
    finish() {
      if (broken || finished) invalid();
      try {
        line += decoder.decode();
        if (line) consume(line);
        line = "";
        if (frame || !ended || fence === "open") invalid();
        finished = true;
      } catch (error) { broken = true; throw error; }
    },
  });
}
