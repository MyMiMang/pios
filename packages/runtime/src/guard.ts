import type { ErrorCode } from "../../contracts/src/index.ts";

export class RuntimeError extends Error {
  readonly code: ErrorCode;
  readonly reason: string;
  readonly retryAfterMs: number | null;
  constructor(reason: string, code: ErrorCode = "bad_request", retryAfterMs: number | null = null) {
    super(reason === "connection_reset" && code === "transport_failed" ? "transport_failed" : reason);
    this.code = code;
    this.retryAfterMs = retryAfterMs;
    this.reason = reason;
  }
}
export function ensure(value: unknown, reason = "invalid_input", code?: ErrorCode): asserts value {
  if (!value) throw new RuntimeError(reason, code);
}
export type Obj = Record<string, unknown>;
export function isObj(value: unknown): value is Obj {
  return typeof value === "object" && value !== null && Object.getPrototypeOf(value) === Object.prototype;
}
export function object(value: unknown): Obj {
  ensure(isObj(value), "invalid_payload");
  return value;
}
export function shape(value: unknown, allowed: readonly string[]) {
  ensure(Object.keys(object(value)).every(k => allowed.includes(k)), "unexpected_field");
}
export function name(value: unknown): string {
  ensure(typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/.test(value), "invalid_identifier");
  return value;
}
export function text(value: unknown, max = 262144): string {
  ensure(typeof value === "string" && value.length > 0 && value.length <= max && !value.includes("\0"), "invalid_text");
  return value;
}
export function parse(line: string): Obj {
  try { return object(JSON.parse(line)); } catch { throw new RuntimeError("malformed_response"); }
}
export function frozen<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const part of Object.values(value)) frozen(part);
  }
  return value;
}
export const modelId = (value: unknown) => {
  const id = text(value, 240);
  ensure(!/[\s\u0000-\u001f?#{}\\]/.test(id) && !id.split("/").some(s => s === "." || s === ".." || !s), "invalid_model");
  return id;
};
export const count = (v: unknown): number | null => Number.isSafeInteger(v) && typeof v === "number" && v >= 0 ? v : null;

const BAD_IDENTITY = /[\s\p{Cc}\p{Cf}\u202a-\u202e\u2066-\u2069/\\]/u;
const SECRET_IDENTITY = /^(?:sk-|ya29\.|eyJ|gh[pousr]_|xox[baprs]-|bearer$)/i;
export function accountIdentity(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const clean = value.trim();
  if (!clean || clean.length > 160 || BAD_IDENTITY.test(clean) || SECRET_IDENTITY.test(clean)) return null;
  return clean;
}

export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}
