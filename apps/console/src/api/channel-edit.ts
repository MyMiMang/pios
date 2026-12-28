import type {
  AccountProfile, ApiChannelKind, ApiDiscoveryInput, ChannelDefinition, ModelDefinition,
  PromptCacheKeyMode, RuntimeView,
} from "@pios/contracts";
import { channelSupportsFast } from "./catalog.ts";
import { channelSupportsPromptCacheKey, normalizeEndpointPreview } from "./model-presets.ts";
import type { ChannelUpdateChange } from "./types.ts";

/** Pure rules for editing an existing API channel in place (M11a `channel.update`). */

export type EditAuth = "api_key" | "anonymous";

export interface EditAccountDraft {
  readonly id: string;
  readonly active: boolean;
  readonly originalAuth: EditAuth;
  readonly originalProxyId: string | null;
  readonly auth: EditAuth;
  readonly proxyId: string | null;
  /** Always starts blank. Blank means "keep the stored key"; never prefilled. */
  readonly secret: string;
}

export interface EndpointChangeInfo {
  readonly changed: boolean;
  /** api_key accounts that would keep sending their stored key to the new destination. */
  readonly oldKeyAccounts: readonly string[];
  readonly needsConfirm: boolean;
}

export function toEditAuth(auth: AccountProfile["auth"]): EditAuth {
  return auth === "anonymous" ? "anonymous" : "api_key";
}

export function createEditDrafts(rv: RuntimeView, channelId: string): readonly EditAccountDraft[] {
  return rv.accounts
    .filter(a => a.channel === channelId)
    .map(a => ({
      id: a.id,
      active: a.active,
      originalAuth: toEditAuth(a.auth),
      originalProxyId: a.proxyId,
      auth: toEditAuth(a.auth),
      proxyId: a.proxyId,
      secret: "",
    }));
}

/** Keep what the user typed for accounts that still exist; pick up accounts added or removed meanwhile. */
export function syncDrafts(
  prev: readonly EditAccountDraft[],
  rv: RuntimeView,
  channelId: string,
): readonly EditAccountDraft[] {
  return createEditDrafts(rv, channelId).map(fresh => prev.find(d => d.id === fresh.id) ?? fresh);
}

export function splitModelIds(text: string): string[] {
  return [...new Set(text.split(/[,，\s]+/).map(s => s.trim()).filter(Boolean))];
}

const KNOWN_SUFFIX = /\/(?:chat\/completions|responses|messages|models\/\{model\}[^/]*|models\/%7Bmodel%7D[^/]*)\/?$/i;

/** When the protocol switches, drop the old protocol's tail so the preview is rebuilt cleanly. */
export function stripEndpointSuffix(raw: string): string {
  return raw.trim().replace(KNOWN_SUFFIX, "");
}

/** The full POST address that would be saved, or null when the input is not acceptable. */
export function resolveEditEndpoint(
  original: ChannelDefinition,
  kind: ApiChannelKind,
  raw: string,
): string | null {
  const clean = raw.trim();
  if (!clean) return null;
  if (kind === original.kind && clean === original.endpoint) return original.endpoint;
  return normalizeEndpointPreview(kind, clean);
}

export function analyzeEndpointChange(
  original: ChannelDefinition,
  kind: ApiChannelKind,
  endpoint: string | null,
  drafts: readonly EditAccountDraft[],
): EndpointChangeInfo {
  const changed = endpoint !== null && (original.kind !== kind || original.endpoint !== endpoint);
  const oldKeyAccounts = changed
    ? drafts
      .filter(d => d.auth === "api_key" && d.originalAuth === "api_key" && d.secret.trim() === "")
      .map(d => d.id)
    : [];
  return { changed, oldKeyAccounts, needsConfirm: oldKeyAccounts.length > 0 };
}

export function validateDrafts(kind: ApiChannelKind, drafts: readonly EditAccountDraft[]): string | null {
  for (const d of drafts) {
    if (d.auth === "anonymous" && kind !== "openai-compatible") {
      return `账号「${d.id}」目前是免密钥账号，只有「OpenAI 兼容」协议才能免密钥。请先把它改成填写访问密钥，再保存。`;
    }
    if (d.auth === "api_key" && d.originalAuth === "anonymous" && d.secret.trim() === "") {
      return `账号「${d.id}」从免密钥改成了使用密钥，请填写新的访问密钥。`;
    }
  }
  return null;
}

export function buildAccountUpdates(drafts: readonly EditAccountDraft[]) {
  const out: { id: string; auth: EditAuth; proxyId: string | null; secret?: string }[] = [];
  for (const d of drafts) {
    const secret = d.auth === "api_key" ? d.secret.trim() : "";
    const touched = d.auth !== d.originalAuth || d.proxyId !== d.originalProxyId || secret !== "";
    if (!touched) continue;
    out.push({ id: d.id, auth: d.auth, proxyId: d.proxyId, ...(secret !== "" ? { secret } : {}) });
  }
  return out;
}

export function sanitizeModelsForKind(
  models: readonly ModelDefinition[],
  kind: ApiChannelKind,
): ModelDefinition[] {
  const fastOk = channelSupportsFast(kind);
  return models.map(m => (
    !fastOk && m.capabilities.supportsFast
      ? { ...m, capabilities: { ...m.capabilities, supportsFast: false } }
      : m
  ));
}

export function buildUpdateChange(params: {
  readonly revision: number;
  readonly title: string;
  readonly original: ChannelDefinition;
  readonly kind: ApiChannelKind;
  readonly endpoint: string;
  readonly models: readonly ModelDefinition[];
  readonly fastOverrides?: Readonly<Record<string, boolean>> | undefined;
  readonly promptCacheKeyMode?: PromptCacheKeyMode | undefined;
  readonly drafts: readonly EditAccountDraft[];
  readonly sendConfirm: boolean;
}): ChannelUpdateChange {
  const updates = buildAccountUpdates(params.drafts);
  const effectiveFastOverrides = channelSupportsFast(params.kind)
    && params.fastOverrides
    && Object.keys(params.fastOverrides).length > 0
    ? params.fastOverrides
    : undefined;
  const effectivePromptCacheKeyMode = channelSupportsPromptCacheKey(params.kind)
    && (params.promptCacheKeyMode === "enabled" || params.promptCacheKeyMode === "disabled")
    ? params.promptCacheKeyMode
    : undefined;
  return {
    kind: "channel.update",
    expectedRevision: params.revision,
    channelId: params.original.id,
    channel: {
      id: params.original.id,
      title: params.title,
      kind: params.kind,
      endpoint: params.endpoint,
      models: params.models === params.original.models ? params.models : sanitizeModelsForKind(params.models, params.kind),
      ...(effectiveFastOverrides ? { fastOverrides: effectiveFastOverrides } : {}),
      ...(effectivePromptCacheKeyMode ? { promptCacheKeyMode: effectivePromptCacheKeyMode } : {}),
    },
    ...(params.sendConfirm ? { confirmEndpointChange: true } : {}),
    ...(updates.length > 0 ? { accountUpdates: updates } : {}),
  };
}

export type ProbeBuild =
  | { readonly ok: true; readonly input: ApiDiscoveryInput }
  | { readonly ok: false; readonly message: string };

/**
 * Probe (list models / test) with the stored account or with brand-new credentials.
 * Never mixes a new key with a stored one, never overrides the account's bound proxy,
 * and only asks for endpoint confirmation when the stored key would really be borrowed.
 */
export function buildEditProbe(params: {
  readonly original: ChannelDefinition;
  readonly kind: ApiChannelKind;
  readonly rawEndpoint: string;
  readonly info: EndpointChangeInfo;
  readonly drafts: readonly EditAccountDraft[];
  readonly confirmed: boolean;
}): ProbeBuild {
  const endpoint = params.rawEndpoint.trim();
  if (!endpoint) return { ok: false, message: "请先填写服务地址。" };
  const draft = params.drafts.find(d => d.active) ?? params.drafts[0];
  if (!draft) {
    return { ok: false, message: "这个渠道还没有绑定账号，请先在「管理账号」里添加一个账号，再来拉取模型。" };
  }
  const base = { channelKind: params.kind, endpoint, channelId: params.original.id, accountId: draft.id };
  if (draft.auth === "anonymous") {
    if (params.kind !== "openai-compatible") {
      return { ok: false, message: `账号「${draft.id}」是免密钥账号，请先改成填写密钥，或把协议改回「OpenAI 兼容」。` };
    }
    return { ok: true, input: { ...base, anonymous: true } };
  }
  const fresh = draft.secret.trim();
  if (fresh) return { ok: true, input: { ...base, secret: fresh } };
  if (draft.originalAuth === "anonymous") {
    return { ok: false, message: `账号「${draft.id}」从免密钥改成了使用密钥，请先填写新的访问密钥。` };
  }
  if (params.info.changed) {
    if (!params.confirmed) {
      return {
        ok: false,
        message: "你改了地址或协议，而账号「" + draft.id + "」还在沿用原来的密钥。请先勾选下方的安全确认，或为它填写新密钥后再试。",
      };
    }
    return { ok: true, input: { ...base, confirmEndpointChange: true } };
  }
  return { ok: true, input: base };
}
