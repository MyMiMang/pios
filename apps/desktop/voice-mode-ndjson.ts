import type { InputAction } from "../../packages/contracts/src/index.ts";
import { parseInput } from "../../packages/tools/src/host-cua.ts";

export type FastLine = Readonly<{ n: number } & (
  { op: "input"; args: Exclude<InputAction, { kind: "clipboard" }> } |
  { op: "app"; args: { action: "open" | "activate"; appName: string } } | { op: "end" })>;

function invalid(): never { throw new Error("malformed_action"); }

export function exact(value: unknown, ...keys: string[]): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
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

export function parseLine(source: string, n: number): FastLine {
  const value = strictJson(source);
  if (exact(value, "n", "op") && value.n === n && value.op === "end") return { n, op: "end" };
  if (!exact(value, "n", "op", "args") || value.n !== n || !value.args ||
      typeof value.args !== "object" || Array.isArray(value.args)) return invalid();
  if (value.op === "input") {
    try {
      const args = parseInput({ ...(value.args as Record<string, unknown>) }, { allowScroll: true, allowClipboard: false });
      if (args.kind === "clipboard") invalid();
      return { n, op: "input", args };
    } catch { return invalid(); }
  }
  if (value.op !== "app" || !exact(value.args, "action", "appName") ||
      (value.args.action !== "open" && value.args.action !== "activate") || typeof value.args.appName !== "string") {
    return invalid();
  }
  const appName = value.args.appName.normalize("NFKC").trim();
  if (!appName || appName.length > 120 || /[\u0000-\u001f\u007f/\\|:]/.test(appName)) return invalid();
  return { n, op: "app", args: { action: value.args.action, appName } };
}

export function createFastDecoder(accept: (line: FastLine) => void) {
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  let line = "", n = 0, bytes = 0, ended = false, finished = false, broken = false;
  return Object.freeze({
    push(chunk: Uint8Array) {
      if (broken || finished || (bytes += chunk.byteLength) > 16 * 1024) return invalid();
      try {
        line += decoder.decode(chunk, { stream: true });
        for (let at = line.indexOf("\n"); at !== -1; at = line.indexOf("\n")) {
          if (ended || Buffer.byteLength(line.slice(0, at)) > 4096) invalid();
          const action = parseLine(line.slice(0, at), ++n);
          line = line.slice(at + 1);
          ended = action.op === "end";
          accept(action);
        }
        if ((ended && line.length) || Buffer.byteLength(line) > 4096) invalid();
      } catch (error) { broken = true; throw error; }
    },
    finish() {
      if (broken || finished || !ended || line || decoder.decode()) invalid();
      finished = true;
    },
  });
}
