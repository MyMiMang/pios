import { createHash } from "node:crypto";
import type {
  ApprovalAction, ApprovalKind, BrowserTarget, ErrorCode, MissionId, RunId, ToolPolicy,
} from "../../contracts/src/index.ts";
import type { AttemptPaths } from "../../platform/src/index.ts";

export class ToolError extends Error {
  readonly code: ErrorCode;
  constructor(code: ErrorCode, reason: string) { super(reason); this.name = "ToolError"; this.code = code; }
}
export function guard(value: unknown, reason: string, code: ErrorCode = "denied"): asserts value {
  if (!value) throw new ToolError(code, reason);
}
export function safe<T>(fn: () => T, reason = "unsafe_path"): T {
  try { return fn(); }
  catch (e) { if (e instanceof ToolError) throw e; throw new ToolError("denied", reason); }
}
export const digest = (text: string | Uint8Array) => createHash("sha256").update(text).digest("hex");
export type Fields = Readonly<Record<string, unknown>>;
export function object(input: unknown): input is Fields {
  return !!input && typeof input === "object" && !Array.isArray(input) && Object.getPrototypeOf(input) === Object.prototype;
}
export function string(input: unknown, limit = 1024, empty = false): string {
  guard(typeof input === "string" && (empty || input.trim()) && input.length <= limit && !input.includes("\0") &&
    Buffer.from(input).toString() === input, "invalid_text", "bad_request");
  return input;
}
export function integer(v: unknown, min: number, max: number): number {
  guard(typeof v === "number" && Number.isSafeInteger(v) && v >= min && v <= max, "invalid_integer", "bad_request");
  return v;
}
export function flag(v: unknown, fallback: boolean) {
  guard(v === undefined || typeof v === "boolean", "invalid_flag", "bad_request");
  return v ?? fallback;
}
export function fields(input: unknown, required: string[], optional: string[] = []): asserts input is Fields {
  guard(object(input) && required.every(k => Object.hasOwn(input, k)) &&
    Object.keys(input).every(k => required.includes(k) || optional.includes(k)), "invalid_arguments", "bad_request");
}
export type ToolContext = Readonly<{
  instanceId: string; runId: RunId; missionId: MissionId | null; missionEpoch: number | null;
  depth: number; execSessionId: string; workspaceRoot: string; abortSignal: AbortSignal;
  toolWhitelist: readonly string[]; role: Readonly<{ kind: string; toolCaps: readonly string[] }>;
}>;
export type Attempt = Readonly<{
  context: ToolContext; target: BrowserTarget; paths: AttemptPaths; fixedProxy: string | null;
  policy(): ToolPolicy; check(): void;
}>;
export type Authorization = "read" | Readonly<{ kind: Exclude<ApprovalKind, "question" | "org">; action: ApprovalAction }>;
export type Operation = Readonly<{
  authorization: Authorization;
  /** Synchronous precondition, checked after the card wait and before redemption. */
  validate?(): void;
  dispatch(): unknown;
}>;
export function approval(kind: "computer" | "tool" | "outbound", summary: string, parameters: Record<string, string> = {}) {
  return { kind, action: { summary, parameters } } as const;
}
export const textSchema = { type: "string" }, numberSchema = { type: "integer" }, flagSchema = { type: "boolean" };
export type Specification = Readonly<{
  name: string; description: string; inputSchema: Record<string, unknown>;
  plan(attempt: Attempt, values: Fields): Operation;
}>;
export type ExecutionTool = Omit<Specification, "plan"> & Readonly<{
  preflight?(ctx: ToolContext, values: Fields): { refresh(recheck: boolean): Promise<void>; release(): void } | undefined;
  prepare(ctx: ToolContext, values: Fields): Operation;
}>;
export function spec(name: string, description: string, properties: Fields, required: string[],
  plan: Specification["plan"]): Specification {
  guard(/^[a-z][a-z0-9_-]*(\.[a-z][a-z0-9_-]*)+$/.test(name) && !name.includes("__") &&
    name.replaceAll(".", "__").length <= 64, "invalid_tool_name");
  const inputSchema = { type: "object", properties, required, additionalProperties: false };
  return { name, description, inputSchema, plan(attempt, values) {
    fields(values, required, Object.keys(properties));
    return plan(attempt, values);
  } };
}

/** Drivers get a cancellation signal even on a deadline. A lost reply is never a terminal acknowledgement.
 * Cleanup uses a fresh deadline, not the already-cancelled attempt. */
export function driverCall<T>(parent: AbortSignal | undefined, invoke: (signal: AbortSignal) => Promise<T>,
  timeoutMs = 30_000): Promise<T> {
  parent?.throwIfAborted();
  const timer = new AbortController();
  const signal = parent ? AbortSignal.any([parent, timer.signal]) : timer.signal;
  return new Promise<T>((resolve, reject) => {
    const limit = setTimeout(() => timer.abort(), timeoutMs);
    const end = () => {
      clearTimeout(limit);
      signal.removeEventListener("abort", stop);
    };
    const stop = () => {
      end();
      reject(parent?.aborted ? new ToolError("paused", "driver_aborted") : new ToolError("unavailable", "driver_timeout"));
    };
    signal.addEventListener("abort", stop, { once: true });
    try {
      // No microtask before invocation: the caller may have just redeemed a one-use approval.
      void invoke(signal).then(v => { end(); resolve(v); }, error => { end(); reject(error); });
    } catch (error) { end(); reject(error); }
  });
}
