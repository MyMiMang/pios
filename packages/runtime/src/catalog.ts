import {
  isCliKind, validPort, type ChannelDefinition, type ChannelKind, type ModelDefinition, type ModelPick, type ModelRef,
} from "../../contracts/src/index.ts";
import { ensure, frozen, modelId, name, shape, text } from "./guard.ts";
import { applyFastOverrides, isFastCapableKind, validateFastOverrides } from "./fast-overrides.ts";

export const isCli = isCliKind;
const platforms = ["darwin", "linux", "win32"];
const api = ["openai", "openai-compatible", "openai-responses", "anthropic", "gemini"];
const flags = ["supportsTools", "supportsStreaming", "supportsFast", "nativeExecution", "requiresIsolatedHome",
  "supportsAbort", "supportsImageInput"] as const;
const agyOrder = ["medium", "high", "low", "xhigh", "max"];
const apiThinkingDefaults = Object.freeze({
  anthropic: Object.freeze(["off", "low", "medium", "high", "max"]),
  gemini: Object.freeze(["off", "minimal", "low", "medium", "high"]),
  openai: Object.freeze(["off", "low", "medium", "high", "xhigh"]),
});

export function effectiveThinkingLevels(kind: ChannelKind, declared: readonly string[]): readonly string[] {
  if (isCli(kind) || declared.length > 0) return declared;
  if (kind === "anthropic") return apiThinkingDefaults.anthropic;
  if (kind === "gemini") return apiThinkingDefaults.gemini;
  if (kind === "openai" || kind === "openai-compatible" || kind === "openai-responses") return apiThinkingDefaults.openai;
  return declared;
}

export function endpoint(raw: string, proxy = false) {
  text(raw, 2048);
  // Check raw authority (even empty userinfo) and traversal before URL normalizes either away.
  const parts = /^https?:\/\/([^/]+)(\/.*)?$/i.exec(raw);
  ensure(parts && !/[\s\\?#\p{Cc}]/u.test(raw) && !parts[1]!.endsWith(":") &&
    !(proxy ? raw : parts[1]!).includes("@"), "invalid_endpoint");
  const path = (parts[2] ?? "").replace(/%(?:25)*2e/gi, ".").replace(/%(?:25)*(?:2f|5c)/gi, "/");
  ensure(!path.split("/").includes(".."), "invalid_endpoint");
  let url: URL | undefined;
  try { url = new URL(raw); } catch { /* Do not forward the input URL in errors. */ }
  ensure(url && !url.hash && !url.search && !url.password && !url.username, "invalid_endpoint");
  ensure(validPort(Number(url.port || (url.protocol === "https:" ? 443 : 80))), "forbidden_port", "forbidden_port");
  ensure(proxy ? url.protocol === "http:" && url.pathname === "/" :
    url.protocol === "https:" || url.protocol === "http:" && url.hostname === "127.0.0.1", "invalid_endpoint");
  return url;
}

function checkModel(kind: ChannelKind, model: ModelDefinition) {
  shape(model, ["id", "platform", "capabilities", "family", ...(kind === "muse" ? ["contextLimit", "defaultReasoningEffort"] : [])]);
  if (model.contextLimit !== undefined) ensure(Number.isSafeInteger(model.contextLimit) && model.contextLimit > 0, "invalid_context_limit");
  modelId(model.id);
  ensure(platforms.includes(model.platform), "unsupported_platform");
  const c = model.capabilities;
  shape(c, [...flags, "exactThinkingLevels", "history"]);
  ensure(flags.every(k => typeof c[k] === "boolean") && ["ephemeral", "retained", "unknown"].includes(c.history));
  ensure(isCli(kind) ? c.requiresIsolatedHome : !c.nativeExecution && !c.requiresIsolatedHome, "unsafe_channel");
  ensure(!c.supportsFast || isFastCapableKind(kind), "unsupported_fast");
  const levels = c.exactThinkingLevels;
  ensure(Array.isArray(levels) && levels.length <= 32 && new Set(levels).size === levels.length, "invalid_levels");
  if (model.defaultReasoningEffort !== undefined) ensure(levels.includes(model.defaultReasoningEffort), "unsupported_level");
  for (const level of levels) {
    name(level);
    ensure(kind === "codex" || (kind === "muse" && level === "ultra") || !["ultra", "persistent"].includes(level), "unsupported_level");
    if (kind === "antigravity") ensure(agyOrder.includes(level), "unsupported_level");
  }
  if (kind !== "antigravity") ensure(!model.family, "unexpected_family");
  if (!model.family) {
    ensure(kind !== "antigravity" || !levels.length, "missing_variants");
    return;
  }
  const f = model.family;
  shape(f, ["base", "variants"]);
  if (f.base !== null) modelId(f.base);
  shape(f.variants, levels);
  ensure(Object.keys(f.variants).length === levels.length && (f.base || levels.length), "missing_variants");
  for (const level of levels) modelId(f.variants[level]);
}

export function channelDefinition(source: ChannelDefinition): ChannelDefinition {
  const data = structuredClone(source);
  shape(data, ["id", "title", "kind", "models", "endpoint", "fastOverrides", "promptCacheKeyMode"]);
  name(data.id);
  if (data.title !== undefined) ensure(typeof data.title === "string" && data.title.length <= 96 &&
    data.title.trim().length > 0 && !/[\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]/u.test(data.title), "invalid_channel_title");
  if (isCli(data.kind)) ensure(data.endpoint === undefined, "unexpected_endpoint");
  else {
    ensure(api.includes(data.kind) && data.endpoint);
    const resource = endpoint(data.endpoint);
    if (data.kind === "gemini") ensure(resource.pathname.includes("%7Bmodel%7D") &&
      data.endpoint.split("{model}").length === 2, "missing_model_template");
    else ensure(!data.endpoint.includes("{"), "unexpected_template");
  }
  if (data.promptCacheKeyMode !== undefined) ensure(
    ["openai", "openai-compatible", "openai-responses"].includes(data.kind) &&
    ["auto", "enabled", "disabled"].includes(data.promptCacheKeyMode), "invalid_prompt_cache_key_mode", "bad_request");
  validateFastOverrides(data.kind, data.fastOverrides);
  ensure(Array.isArray(data.models) && (isCli(data.kind) || data.models.length > 0) && data.models.length <= 1024, "invalid_catalog");
  const ids = new Set<string>();
  for (const model of data.models) {
    checkModel(data.kind, model);
    const all = [model.id, ...Object.values(model.family?.variants ?? {})];
    if (model.family?.base && model.family.base !== model.id) all.push(model.family.base);
    for (const id of all) {
      const key = model.platform + ":" + id;
      ensure(!ids.has(key), "ambiguous_variant");
      ids.add(key);
    }
  }
  const applied = applyFastOverrides(data.kind, data.models, data.fastOverrides);
  return frozen(applied === data.models ? data : { ...data, models: applied });
}

export function lookup(channel: ChannelDefinition, ref: ModelRef, platform: string = process.platform) {
  ensure(channel.id === ref.provider, "wrong_provider");
  const model = channel.models.find(m => m.platform === platform && (m.id === ref.model ||
    m.family?.base === ref.model || Object.values(m.family?.variants ?? {}).includes(ref.model)));
  ensure(model, "model_unavailable", "unavailable");
  return model;
}

/** An explicitly selected level is exact. A legacy full id locks its level; family defaults apply only to null. */
export function solve(channel: ChannelDefinition, pick: ModelPick, platform: string = process.platform) {
  const model = lookup(channel, pick, platform);
  const c = model.capabilities;
  const supportsFast = channel.fastOverrides && isFastCapableKind(channel.kind) && Object.hasOwn(channel.fastOverrides, model.id)
    ? Boolean(channel.fastOverrides[model.id]) : c.supportsFast;
  ensure(typeof pick.fast === "boolean" && (!pick.fast || supportsFast), "unsupported_fast");
  const allowedLevels = effectiveThinkingLevels(channel.kind, c.exactThinkingLevels);
  let level = pick.thinking;
  if (level !== null) ensure(allowedLevels.includes(level), "stale_thinking", "stale_version");
  let wire = pick.model;
  const f = model.family;
  if (f) {
    const legacy = Object.entries(f.variants).find(([, exact]) => exact === pick.model)?.[0];
    ensure(!legacy || level === null || legacy === level, "variant_conflict", "conflict");
    if (legacy) level = legacy;
    if (level === null && !f.base) level = agyOrder.find(key => Object.hasOwn(f.variants, key)) ?? null;
    const id = level === null ? f.base : f.variants[level];
    ensure(id, "missing_variant");
    wire = id;
  }
  const sent: ModelPick = { provider: channel.id, model: wire, thinking: level, fast: pick.fast };
  return frozen({ sent, capabilities: { ...structuredClone(c), supportsFast } });
}

export function createCatalog(sources: readonly ChannelDefinition[]) {
  const entries = new Map<string, ChannelDefinition>();
  for (const item of sources) {
    const channel = channelDefinition(item);
    ensure(!entries.has(channel.id), "duplicate_channel");
    entries.set(channel.id, channel);
  }
  const get = (id: string) => {
    const channel = entries.get(id);
    ensure(channel, "channel_unavailable", "unavailable");
    return channel;
  };
  return Object.freeze({ get, list: () => [...entries.values()], solve: (pick: ModelPick) => solve(get(pick.provider), pick) });
}
