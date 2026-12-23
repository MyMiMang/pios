import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync, SQLInputValue, SQLOutputValue } from "node:sqlite";
import type { CompanyEventEnvelope, ErrorCode, IpcErrorReason, Id, MissionId } from "../../contracts/src/index.ts";
import type { ArtifactStorage } from "../../platform/src/index.ts";

export type Row = Record<string, SQLOutputValue>;
export type Ledger = Readonly<{ db: DatabaseSync; clock: () => number; storage: ArtifactStorage; committed?(): void }>;

export class CompanyError extends Error {
  readonly code: ErrorCode;
  readonly presentation: Readonly<{ reason?: IpcErrorReason; userDetail?: string }> | undefined;
  constructor(code: ErrorCode, message: string, presentation?: Readonly<{ reason?: IpcErrorReason; userDetail?: string }>) {
    super(message);
    this.name = "CompanyError";
    this.code = code;
    this.presentation = presentation;
  }
}
export function requireThat(value: unknown, message: string, code: ErrorCode = "conflict"): asserts value {
  if (!value) throw new CompanyError(code, message);
}
export function input(value: unknown, message = "Invalid input"): asserts value {
  requireThat(value, message, "bad_request");
}
export function denyUnless(value: unknown, message = "Not permitted"): asserts value {
  requireThat(value, message, "denied");
}

export function id<K extends string>(): Id<K> { return randomUUID() as Id<K>; }
export function digest(bytes: string | Uint8Array) { return createHash("sha256").update(bytes).digest("hex"); }
export function json(value: unknown): string { return JSON.stringify(value); }
export function now(l: Ledger) {
  const at = l.clock();
  input(Number.isSafeInteger(at) && at >= 0, "Invalid clock");
  return at;
}

/** All mutation paths are short synchronous transactions. In particular, no await within a lock. */
function transaction<T>(l: Ledger, begin: string, fn: () => T): T {
  requireThat(l.db.isOpen && !l.db.isTransaction, "Store closed or reentrant");
  l.db.exec(begin);
  try {
    const result = fn();
    if (result instanceof Promise) throw new Error("Async transaction");
    l.db.exec("COMMIT");
    return result;
  } catch (error) {
    if (l.db.isTransaction) l.db.exec("ROLLBACK");
    throw error;
  }
}
export function write<T>(l: Ledger, fn: () => T) {
  const result = transaction(l, "BEGIN IMMEDIATE", fn);
  l.committed?.();
  return result;
}
export function read<T>(l: Ledger, fn: () => T) { return transaction(l, "BEGIN", fn); }

export function find(l: Ledger, sql: string, ...args: SQLInputValue[]): Row | undefined {
  return l.db.prepare(sql).get(...args);
}
export function one(l: Ledger, sql: string, ...args: SQLInputValue[]): Row {
  const row = find(l, sql, ...args);
  requireThat(row, "Record not found", "not_found");
  return row;
}
export function all(l: Ledger, sql: string, ...args: SQLInputValue[]): Row[] {
  return l.db.prepare(sql).all(...args);
}
export function execute(l: Ledger, sql: string, ...args: SQLInputValue[]) {
  return Number(l.db.prepare(sql).run(...args).changes);
}
export function change(l: Ledger, sql: string, ...args: SQLInputValue[]) {
  requireThat(execute(l, sql, ...args) === 1, "Stale or conflicting write");
}

/** Validate SQLite primitives at one boundary. Enums and JSON shapes are written by domain constructors. */
export function str<T extends string = string>(row: Row, key: string): T {
  const value = row[key];
  requireThat(typeof value === "string", "Invalid field: " + key, "integrity_error");
  return value as T;
}
export function num(row: Row, key: string): number {
  const value = row[key];
  requireThat(typeof value === "number" && Number.isSafeInteger(value), "Invalid integer: " + key, "integrity_error");
  return value;
}
export function optional<T extends string = string>(row: Row, key: string): T | null {
  return row[key] === null ? null : str<T>(row, key);
}
export function decode<T>(row: Row, key: string): T {
  return JSON.parse(str(row, key)) as T;
}
export function emit(
  l: Ledger, entityType: CompanyEventEnvelope["entityType"], entityId: string, rev: number,
  kind: string, summary: string, missionId: MissionId | null = null, payload: CompanyEventEnvelope["payload"] = {},
) {
  requireThat(l.db.isTransaction, "Event outside transaction");
  change(l, `INSERT INTO events(event_id,company_id,mission_id,entity_type,entity_id,entity_rev,kind,safe_summary,payload_json,created_at)
    SELECT ?,id,?,?,?,?,?,?,?,? FROM company`, id(), missionId, entityType, entityId, rev, kind, summary, json(payload), now(l));
}
