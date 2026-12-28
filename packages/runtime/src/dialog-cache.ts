import { createHash } from "node:crypto";
import type { Obj } from "./guard.ts";

/** Canonicalize JSON object keys, never reorder arrays or change their values. */
export function canonicalizeJson<T>(value: T): T {
  if (Array.isArray(value)) return value.map(item => canonicalizeJson(item)) as T;
  if (value === null || typeof value !== "object") return value;
  const fields = value as Record<string, unknown>;
  return Object.fromEntries(Object.keys(fields).sort().map(key => [key, canonicalizeJson(fields[key])])) as T;
}

export const sha256Hex = (text: string): string => createHash("sha256").update(text).digest("hex");

export type DialogCacheIdentity = Readonly<{
  companyId: string; roleId: string; threadKey: string; channelId: string; model: string;
  accountScope: string; systemHash: string; toolsHash: string;
}>;
const threadPrefix = (companyId: string, threadKey: string) => sha256Hex(JSON.stringify([companyId, threadKey])) + ":";
export function buildDialogCacheKey(identity: DialogCacheIdentity): string {
  const { companyId, roleId, threadKey, channelId, model, accountScope, systemHash, toolsHash } = identity;
  return threadPrefix(companyId, threadKey) + sha256Hex(roleId) + ":" +
    sha256Hex(JSON.stringify([channelId, model, accountScope, systemHash, toolsHash]));
}

export type DialogCacheEntry = Readonly<{
  dialog: Obj[]; contextFingerprint: string; approxBytes: number; updatedAt: number;
}>;
type DialogSnapshot = Pick<DialogCacheEntry, "dialog" | "contextFingerprint">;

export function hasInlineDialogImage(value: unknown): boolean {
  if (typeof value === "string") return /data:image\s*\//i.test(value);
  if (value === null || typeof value !== "object") return false;
  if (Array.isArray(value)) return value.some(hasInlineDialogImage);
  const fields = value as Obj;
  if (["image", "input_image", "image_url", "image_generation_call"].includes(String(fields.type)) ||
      Object.hasOwn(fields, "inlineData") || Object.hasOwn(fields, "inline_data")) return true;
  return Object.values(fields).some(hasInlineDialogImage);
}

export const dialogBytes = (dialog: readonly Obj[]): number => Buffer.byteLength(JSON.stringify(dialog), "utf8");

/** Memory only. The caller publishes snapshots after the owning turn is accepted. */
export function createDirectDialogCache(options: Readonly<{ maxEntries?: number; maxDialogBytes?: number }> = {}) {
  const limit = (n: number | undefined, fallback: number) => Number.isSafeInteger(n) && n! > 0 ? n! : fallback;
  const maxEntries = limit(options.maxEntries, 32), maxDialogBytes = limit(options.maxDialogBytes, 512_000);
  const entries = new Map<string, DialogCacheEntry>();
  let invalidation = 0;
  const scopeOf = (key: string) => key.slice(0, key.lastIndexOf(":") + 1);
  const current = (scope: string) => [...entries].find(([key]) => key.startsWith(scope))?.[1];
  function get(key: string): DialogCacheEntry | undefined {
    const entry = entries.get(key);
    if (!entry) return;
    entries.delete(key);
    entries.set(key, entry);
    return structuredClone(entry);
  }
  function set(key: string, snapshot: DialogSnapshot | null): boolean {
    // A successful turn in a new account/model/system replaces the thread's old epoch.
    const scope = scopeOf(key);
    for (const stored of entries.keys()) if (stored.startsWith(scope)) entries.delete(stored);
    if (!snapshot) return false;
    const approxBytes = dialogBytes(snapshot.dialog);
    if (approxBytes > maxDialogBytes || hasInlineDialogImage(snapshot.dialog)) return false;
    if (entries.size >= maxEntries) entries.delete(entries.keys().next().value!);
    entries.set(key, { ...structuredClone(snapshot), approxBytes, updatedAt: Date.now() });
    return true;
  }
  function begin(key: string, reuse = true) {
    const scope = scopeOf(key), before = current(scope), generation = invalidation;
    return {
      entry: reuse ? get(key) : undefined,
      commit(snapshot: DialogSnapshot | null) {
        // Do not revive a deleted conversation or overwrite a concurrently accepted turn.
        if (generation === invalidation && current(scope) === before) set(key, snapshot);
      },
    };
  }
  function invalidateThread(companyId: string, threadKey: string) {
    invalidation++;
    const prefix = threadPrefix(companyId, threadKey);
    for (const key of entries.keys()) if (key.startsWith(prefix)) entries.delete(key);
  }
  return Object.freeze({ maxDialogBytes, get, set, begin, invalidateThread, clear() { invalidation++; entries.clear(); } });
}

export type DirectDialogCache = ReturnType<typeof createDirectDialogCache>;
