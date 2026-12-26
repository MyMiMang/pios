import type { ChannelDefinition, ChannelKind, ModelDefinition } from "../../contracts/src/index.ts";
import { ensure, isObj, modelId, type Obj } from "./guard.ts";

export const FAST_CAPABLE_KINDS = Object.freeze([
  "openai", "openai-compatible", "openai-responses", "codex",
] as const);

export function isFastCapableKind(kind: ChannelKind): boolean {
  return (FAST_CAPABLE_KINDS as readonly string[]).includes(kind);
}

/** Validate ChannelDefinition.fastOverrides. Rejects non-plain objects, >1024 entries, invalid model ids, non-boolean values, and any true override on non-fast-capable kinds. */
export function validateFastOverrides(kind: ChannelKind, raw: unknown): void {
  if (raw === undefined) return;
  ensure(isObj(raw), "invalid_fast_overrides");
  const keys = Object.keys(raw);
  ensure(keys.length <= 1024, "invalid_fast_overrides");
  const fastCapable = isFastCapableKind(kind);
  for (const key of keys) {
    modelId(key);
    const val = raw[key];
    ensure(typeof val === "boolean", "invalid_fast_overrides");
    ensure(!val || fastCapable, "unsupported_fast");
  }
}

/** Apply explicit user fastOverrides to models of fast-capable kinds without mutating inputs or opening undeclared models. */
export function applyFastOverrides(
  kind: ChannelKind,
  models: readonly ModelDefinition[],
  fastOverrides?: Readonly<Record<string, boolean>>,
): readonly ModelDefinition[] {
  if (!fastOverrides || !isFastCapableKind(kind)) return models;
  let changed = false;
  const next = models.map(m => {
    if (!Object.hasOwn(fastOverrides, m.id)) return m;
    const target = Boolean(fastOverrides[m.id]);
    if (m.capabilities.supportsFast === target) return m;
    changed = true;
    return { ...m, capabilities: { ...m.capabilities, supportsFast: target } };
  });
  return changed ? next : models;
}

/** Check whether two model lists have the exact same set of platform+model ids. */
export function sameModelIdSet(a: readonly ModelDefinition[], b: readonly ModelDefinition[]): boolean {
  if (a.length !== b.length) return false;
  const keys = new Set(a.map(m => m.platform + ":" + m.id));
  if (keys.size !== b.length) return false;
  return b.every(m => keys.has(m.platform + ":" + m.id));
}

/** Check whether two model lists with the same ids agree on capabilities.supportsFast. */
export function sameModelFast(a: readonly ModelDefinition[], b: readonly ModelDefinition[]): boolean {
  if (!sameModelIdSet(a, b)) return false;
  const byKey = new Map(a.map(m => [m.platform + ":" + m.id, m.capabilities.supportsFast]));
  return b.every(m => byKey.get(m.platform + ":" + m.id) === m.capabilities.supportsFast);
}

/**
 * Resolve models for a Codex channel.put when the active account holds a raw probed catalog.
 * Returns the updated models to preserve the untouched raw catalog when the edit only changes
 * fastOverrides (or matches the raw catalog's fast flags), or null on manual catalog edits.
 */
export function resolveCodexPutModels(
  old: ChannelDefinition,
  next: ChannelDefinition,
  rawCatalog: readonly ModelDefinition[],
): readonly ModelDefinition[] | null {
  if (next.kind !== "codex" || !sameModelIdSet(rawCatalog, next.models)) return null;
  const applied = applyFastOverrides(next.kind, rawCatalog, next.fastOverrides);
  if (next.fastOverrides !== undefined || sameModelFast(applied, next.models)) return applied;
  if (old.fastOverrides && Object.keys(old.fastOverrides).length > 0) {
    const prevApplied = applyFastOverrides(old.kind, rawCatalog, old.fastOverrides);
    if (JSON.stringify(next.models) === JSON.stringify(prevApplied)) return applied;
  }
  return null;
}

/** Apply fastOverrides onto a channel's models (preserving original reference if unchanged). */
export function withAppliedFastOverrides(channel: ChannelDefinition): ChannelDefinition {
  const models = applyFastOverrides(channel.kind, channel.models, channel.fastOverrides);
  return models === channel.models ? channel : { ...channel, models };
}

const fastRejectedRe = /(?:service[_ -]?tier|serviceTierForTurn|(?:priority|fast)[_ -]+(?:service[_ -]*)?(?:tier|mode))/i;

/** Detect upstream HTTP 400/422 or Codex RPC/turn error explicitly rejecting service_tier / serviceTier / priority. */
export function isUnsupportedFastError(error: unknown, depth = 0): boolean {
  if (typeof error === "string") return fastRejectedRe.test(error.slice(0, 8192));
  if (depth >= 3 || !error || typeof error !== "object") return false;
  const row = error as Obj;
  if (row.param === "service_tier" || row.param === "serviceTier" || row.param === "serviceTierForTurn") return true;
  const details = Array.isArray(error) ? error.slice(0, 16)
    : [row.code, row.reason, row.type, row.param, row.message, row.data, row.error, row.codexErrorInfo, row.additionalDetails];
  return details.some(value => isUnsupportedFastError(value, depth + 1));
}
