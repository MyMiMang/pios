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
const fenceLine = (source: string) => source.replace(/^[\t ]+|[\t\r ]+$/gu, "");

export function stripCodeFence(source: string): string {
  const frame = source.replace(/^[\t\r\n ]+|[\t\r\n ]+$/gu, "");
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

type Point = Readonly<{ x: number; y: number; coordSpace: "image" | "logical" }>;
const aliases = new Map(Object.entries({
  win: "cmd", windows: "cmd", command: "cmd", super: "cmd", meta: "cmd", "⌘": "cmd", control: "ctrl", "⌃": "ctrl", option: "opt", "⌥": "opt",
  "⇧": "shift", esc: "escape", enter: "return", del: "delete", back: "backspace", arrowup: "up", arrow_up: "up",
  arrowdown: "down", arrow_down: "down", arrowleft: "left", arrow_left: "left", arrowright: "right", arrow_right: "right",
  page_up: "pageup", pgup: "pageup", page_down: "pagedown", pgdn: "pagedown",
}));
function normalizeInput(a: Record<string, unknown>, point?: Point) {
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
  if ((a.button === "left" && (kind === "click" || kind === "double_click")) ||
      (a.button === "right" && kind === "right_click")) delete a.button;
  if (kind === "scroll") {
    if (typeof a.direction !== "string" || !["up", "down", "left", "right"].includes(a.direction.toLowerCase()))
      invalid("scroll_missing_direction");
    a.direction = a.direction.toLowerCase();
    if (typeof a.deltaY === "number" && Number.isFinite(a.deltaY)) delete a.deltaY;
    if (point && (a.x === undefined || a.y === undefined)) {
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

export function parseLine(source: string, n: number, point?: Point): FastLine {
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

function visionAction(raw: unknown, index: number, point?: Point): Action {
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

export function parseVisionTurn(raw: string, fallbackPoint?: Point): VisionTurn {
  if (Buffer.byteLength(raw) > 16384) invalid();
  const start = raw.indexOf("{"), end = raw.lastIndexOf("}");
  if (start < 0 || end <= start || /[\[\]]/u.test(raw.slice(0, start) + raw.slice(end + 1))) invalid("invalid_json");
  const frame = raw.slice(start, end + 1);
  let value: unknown;
  try { value = strictJson(frame); }
  catch {
    const normalized = frame.replace(/[“”]/gu, '"');
    try { value = strictJson(normalized); }
    catch {
      const actions: Action[] = [];
      const decoder = createFastDecoder(line => { if (line.op !== "end") actions.push(line); }, fallbackPoint);
      if (!/^\{\s*"n"\s*:/u.test(frame)) invalid("invalid_json");
      decoder.push(Buffer.from(frame)); decoder.finish();
      if (actions.length > 3) invalid("too_many_actions");
      if (!actions.length) invalid();
      return { status: "act", actions };
    }
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const turn = value as Record<string, unknown>;
    if (!("status" in turn) && !("n" in turn) && ("kind" in turn || "op" in turn))
      return { status: "act", actions: [visionAction(turn, 0, fallbackPoint)] };
    if (turn.status === "act" && "reply" in turn && !("say" in turn)) { turn.say = turn.reply; delete turn.reply; }
    for (const key of turn.status === "act" ? ["thought", "reason", "plan", "note"] : ["thought", "reason"]) {
      const text = turn[key];
      if (text !== undefined && (typeof text !== "string" || text.length > 500)) invalid();
      delete turn[key];
    }
    if ((turn.status === "done" || turn.status === "need_user") && Array.isArray(turn.actions) && !turn.actions.length)
      delete turn.actions;
  }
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

export function createFastDecoder(accept: (line: FastLine) => void, point?: Point) {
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
