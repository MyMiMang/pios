import type {
  ApiChannelKind, ChannelTestResult, DiscoveredModel, DiscoveryCommand, DiscoveryResult,
} from "../../contracts/src/index.ts";
import { endpoint } from "./catalog.ts";
import { ensure, isObj, modelId, object, RuntimeError, text, type Obj } from "./guard.ts";
import { getResource } from "./transport.ts";

const limit = 4 * 1024 * 1024;
const version = /\/v\d+(?:\.\d+)?$/i;
const apiKinds = ["openai", "openai-compatible", "openai-responses", "anthropic", "gemini"];
function address(kind: ApiChannelKind, input: string | URL) {
  ensure(apiKinds.includes(kind), "invalid_channel");
  const raw = input instanceof URL ? input.href : text(input, 2048);
  ensure(/^https?:\/\//i.test(raw), "invalid_endpoint");
  const url = endpoint(raw);
  const path = url.pathname.replace(/\/+$/, "").replace(/%7Bmodel%7D/gi, "{model}");
  ensure(!/%(?:2f|5c|00)|[\u0000-\u001f]/i.test(path) && !/[%]7[bd]/i.test(path), "invalid_path");
  ensure(!path.includes("{model}") || (kind === "gemini" && path.split("{model}").length === 2), "invalid_template");
  return { origin: url.origin, path };
}

/** Pure preview. channel.put and actual POST dispatch never rewrite a saved address. */
export function normalizeApiEndpoint(kind: ApiChannelKind, rawInput: string | URL) {
  const { origin, path } = address(kind, rawInput);
  const base = origin + path;
  if (kind === "gemini") {
    if (path.includes("{model}")) return base;
    return base + (path.endsWith("/v1beta") ? "" : "/v1beta") + "/models/{model}:streamGenerateContent";
  }
  const suffix = kind === "anthropic" ? "/messages" : kind === "openai-responses" ? "/responses" : "/chat/completions";
  if (path.endsWith(suffix)) return base;
  return base + ((kind === "anthropic" ? path.endsWith("/v1") : /\/v(?:1|3|4)$/.test(path)) ? "" : "/v1") + suffix;
}
function routes(kind: ApiChannelKind, raw: string | URL) {
  // Work on pathname only: even a single-label host named "messages" must not be stripped.
  const { origin, path } = address(kind, raw);
  if (kind === "gemini") {
    const base = path.replace(/\/models\/\{model\}[^/]*$/, "");
    ensure(!base.includes("{model}"), "invalid_template");
    return [origin + base + (base.endsWith("/v1beta") ? "" : "/v1beta") + "/models"] as const;
  }
  if (kind === "anthropic") {
    const base = path.replace(/\/messages$/, "");
    return [origin + base + (base.endsWith("/v1") ? "" : "/v1") + "/models"] as const;
  }
  const base = path.replace(/\/(?:chat\/completions|responses)$/, "");
  return version.test(base) ? [origin + base + "/models"] as const :
    [origin + base + "/v1/models", origin + base + "/models"] as const;
}
export const modelsListUrl = (kind: ApiChannelKind, rawUrl: string | URL) => routes(kind, rawUrl)[0];

function safe(value: unknown, secret: string | null, max = 240): value is string {
  return typeof value === "string" && !!value.trim() && value.length <= max &&
    !(secret && value.includes(secret)) && !/[\p{Cc}\p{Cf}]|(?:bearer\s|sk-[\w-]{12,}|AIza[\w-]{25,}|ya29\.[\w-]{10,}|eyJ[\w-]{10,}\.[\w-]+\.)/iu.test(value);
}
export function discoveredId(raw: unknown, secret: string | null = null) {
  if (!safe(raw, secret) || !/^[\p{L}\p{N}@_](?:[\p{L}\p{N}._:@/+-]|\[[\p{L}\p{N}][\p{L}\p{N}._:+-]*\])*$/u.test(raw)) return null;
  try { return modelId(raw); } catch { return null; }
}
const array = (input: unknown) => Array.isArray(input) ? input as unknown[] : [];
const nonVisionModelRe = /(?:^|[-_/.:])(?:embed|embedding|embeddings|rerank|reranker|whisper|tts|moderation|babbage|davinci)(?:$|[-_/.:\d])/i;
const visionFamilyRe = /(?:^|[/:-])(?:muse-(?:spark|wonder)(?=$|[-.])|gemini-|gpt-4o|gpt-4\.1|gpt-4\.5|gpt-5|gpt-6|o3(?=$|[-_.])|o4(?=$|[-_.])|claude-3|claude-4|claude-sonnet|claude-opus|claude-haiku|qwen-vl|qwen2\.?5-vl|qwen3-vl|glm-4v|glm-4\.5v)/i;
export function inferImageInput(id: string): boolean | undefined {
  if (nonVisionModelRe.test(id)) return false;
  if (visionFamilyRe.test(id)) return true;
  return undefined;
}
export function modelMetadata(row: Obj, secret: string | null = null) {
  const image = row.input_modalities ?? row.inputModalities ?? (isObj(row.modalities) ? row.modalities.input : undefined)
    ?? (isObj(row.architecture) ? row.architecture.input_modalities : undefined);
  const levels = array(row.supportedReasoningEfforts ?? row.supported_reasoning_efforts ?? row.exactThinkingLevels)
    .map(item => isObj(item) ? item.reasoningEffort ?? item.reasoning_effort ?? item.value : item)
    .filter((item): item is string => safe(item, secret, 96) && /^[a-z0-9][a-z0-9._-]*$/i.test(item));
  const tiers = [row.serviceTiers, row.service_tiers, row.additionalSpeedTiers, row.additional_speed_tiers];
  const fast = tiers.flatMap(array).map(item => isObj(item) ? item.id ?? item.name ?? item.value ?? item.serviceTier ?? item.tier : item)
    .some(value => value === "fast" || value === "priority");
  return {
    ...(Array.isArray(image) ? { supportsImageInput: image.includes("image") }
      : typeof row.supportsImageInput === "boolean" ? { supportsImageInput: row.supportsImageInput } : {}),
    ...(levels.length ? { exactThinkingLevels: [...new Set(levels)].slice(0, 32) } : {}),
    ...(fast || row.supportsFast === true ? { supportsFast: true }
      : tiers.some(t => Array.isArray(t) && t.length > 0) || row.supportsFast === false ? { supportsFast: false } : {}),
  };
}

function parseCatalog(data: Obj, secret: string | null): DiscoveredModel[] {
  const rows = data.data ?? data.models;
  ensure(Array.isArray(rows), "invalid_catalog", "provider_rejected");
  const models = new Map<string, DiscoveredModel>();
  for (const row of rows) {
    if (!isObj(row) || row.hidden === true) continue;
    const value = row.id ?? row.name;
    const id = discoveredId(typeof value === "string" && !row.id ? value.replace(/^models\//, "") : value, secret);
    if (!id || models.has(id)) continue;
    const label = row.displayName ?? row.display_name ?? (row.id ? row.name : null);
    const meta = modelMetadata(row, secret);
    const inferredImage = meta.supportsImageInput === undefined ? inferImageInput(id) : undefined;
    models.set(id, {
      id,
      ...(safe(label, secret) && label !== id ? { displayName: label } : {}),
      ...meta,
      ...(inferredImage !== undefined ? { supportsImageInput: inferredImage } : {}),
    });
  }
  ensure(!rows.length || models.size, "invalid_catalog", "provider_rejected");
  return [...models.values()].sort((a, b) => a.id < b.id ? -1 : a.id === b.id ? 0 : 1);
}
function headers(kind: ApiChannelKind, secret: string | null) {
  const out: Record<string, string> = { Accept: "application/json" };
  if (kind === "anthropic") out["anthropic-version"] = "2023-06-01";
  if (secret) {
    ensure(/^[\x21-\x7e]+$/.test(text(secret, 8192)), "invalid_access_key");
    if (kind === "anthropic") out["x-api-key"] = secret;
    else if (kind === "gemini") out["x-goog-api-key"] = secret;
    else out.Authorization = "Bearer " + secret;
  }
  return out;
}

async function list(url: string, kind: ApiChannelKind, secret: string | null, proxy: string | null, signal: AbortSignal) {
  return getResource(url, proxy, headers(kind, secret), signal, 15_000, async reply => {
    ensure(Number(reply.headers["content-length"] ?? 0) <= limit, "catalog_too_large", "provider_rejected");
    let bytes = 0;
    const parts: Buffer[] = [];
    for await (const part of reply) {
      ensure(Buffer.isBuffer(part) && (bytes += part.length) <= limit, "catalog_too_large", "provider_rejected");
      parts.push(part);
    }
    try {
      const raw = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(parts));
      const body = object(JSON.parse(raw));
      ensure(!body.error);
      return parseCatalog(body, secret);
    } catch { throw new RuntimeError("invalid_catalog", "provider_rejected"); }
  }, true);
}

export async function discover(input: DiscoveryCommand, secret: string | null, proxy: string | null,
  signal: AbortSignal): Promise<DiscoveryResult | ChannelTestResult> {
  const { channelKind: kind, endpoint: raw } = input;
  const resolvedEndpoint = normalizeApiEndpoint(kind, raw);
  const origin = address(kind, raw).origin;
  const [primary, alternate] = routes(kind, raw);
  for (const url of [resolvedEndpoint, primary, alternate]) {
    if (url !== undefined) ensure(endpoint(url).origin === origin, "changed_endpoint", "denied");
  }
  const model = input.kind === "channel.test" ? input.modelId : undefined;
  if (model !== undefined) ensure(discoveredId(model), "invalid_model");
  const started = performance.now();
  let modelsUrl = primary;
  let models: readonly DiscoveredModel[];
  try { models = await list(primary, kind, secret, proxy, signal); }
  catch (error) {
    // A missing route is the only safe retry. Never retry auth, redirect, proxy or transport failures.
    if (!alternate || !(error instanceof RuntimeError) || error.reason !== "models_route_missing") throw error;
    modelsUrl = alternate;
    models = await list(alternate, kind, secret, proxy, signal);
  }
  if (input.kind === "channel.models.discover") return { modelsUrl, resolvedEndpoint, models };
  ensure(!model || models.some(m => m.id === model), "model_unavailable", "model_unavailable");
  return { ok: true, latencyMs: Math.round(performance.now() - started), modelCount: models.length, resolvedEndpoint };
}
