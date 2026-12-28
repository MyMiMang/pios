import { isCliKind, type ChannelDefinition, type RuntimeView, type SettingsChange } from "@pios/contracts";
import { channelTitleProblem } from "./catalog.ts";
import { ConsoleApiError } from "./ipc-errors.ts";
import { channelSupportsPromptCacheKey, normalizeEndpointPreview } from "./model-presets.ts";

type ChannelUpdate = Extract<SettingsChange, { kind: "channel.update" }>;

/**
 * Demo twin of the host's `channel.update`: same refusal rules, redacted result,
 * and it never stores a real secret (accounts only carry `configured: true`).
 */
export function applyDemoChannelUpdate(
  rv: RuntimeView,
  change: ChannelUpdate,
  inUseModelKeys: ReadonlySet<string>,
): RuntimeView {
  const old = rv.channels.find(c => c.id === change.channelId);
  if (!old) throw new ConsoleApiError("not_found", "channel_update");
  const title = change.channel.title ?? old.title;
  if (title !== undefined && channelTitleProblem(title)) throw new ConsoleApiError("bad_request", "channel_update");
  const next = { ...change.channel, ...(title !== undefined ? { title: title.trim() } : {}) };
  if (next.id !== change.channelId) throw new ConsoleApiError("bad_request", "channel_update");
  if (isCliKind(old.kind) || isCliKind(next.kind)) {
    throw new ConsoleApiError("denied", "channel_update");
  }
  if (!next.endpoint || normalizeEndpointPreview(next.kind, next.endpoint) === null) {
    throw new ConsoleApiError("bad_request", "channel_update");
  }
  if (next.models.length === 0) throw new ConsoleApiError("bad_request", "channel_update");
  if (next.promptCacheKeyMode !== undefined) {
    const validMode = next.promptCacheKeyMode === "auto"
      || next.promptCacheKeyMode === "enabled"
      || next.promptCacheKeyMode === "disabled";
    if (!channelSupportsPromptCacheKey(next.kind) || !validMode) {
      throw new ConsoleApiError("bad_request", "channel_update");
    }
  }

  const own = rv.accounts.filter(a => a.channel === change.channelId);
  const patches = change.accountUpdates ?? [];
  const seen = new Set<string>();
  const supplied = new Set<string>();
  for (const p of patches) {
    if (seen.has(p.id)) throw new ConsoleApiError("bad_request", "channel_update");
    seen.add(p.id);
    if (!own.some(a => a.id === p.id)) throw new ConsoleApiError("not_found", "channel_update");
    if (p.proxyId !== null && !rv.proxies.some(x => x.id === p.proxyId)) {
      throw new ConsoleApiError("proxy_unavailable", "channel_update");
    }
    if (p.auth === "anonymous" && next.kind !== "openai-compatible") {
      throw new ConsoleApiError("bad_request", "channel_update");
    }
    if (p.auth === "api_key" && p.secret !== undefined && p.secret.trim() !== "") supplied.add(p.id);
  }

  const patchById = new Map(patches.map(p => [p.id, p]));
  const authAfter = (id: string, current: string) => patchById.get(id)?.auth ?? current;
  const destinationChanged = old.kind !== next.kind || old.endpoint !== next.endpoint;
  if (destinationChanged && change.confirmEndpointChange !== true) {
    const stillOldKey = own.some(a => authAfter(a.id, a.auth) === "api_key" && !supplied.has(a.id));
    if (stillOldKey) throw new ConsoleApiError("conflict", "channel_update");
  }
  // Anonymous accounts cannot survive a switch to another protocol.
  if (next.kind !== "openai-compatible" && own.some(a => authAfter(a.id, a.auth) === "anonymous")) {
    throw new ConsoleApiError("bad_request", "channel_update");
  }

  const kept = new Set(next.models.map(m => m.id));
  for (const m of old.models) {
    if (!kept.has(m.id) && inUseModelKeys.has(`${old.id}\0${m.id}`)) {
      throw new ConsoleApiError("conflict", "channel_update");
    }
  }

  const channels: readonly ChannelDefinition[] = rv.channels.map(c => (c.id === old.id ? next : c));
  const accounts = rv.accounts.map(a => {
    if (a.channel !== change.channelId) return a;
    const p = patchById.get(a.id);
    const base = destinationChanged ? { ...a, cooldownUntil: null, cooldownReason: null } : a;
    return {
      ...base,
      auth: p?.auth ?? a.auth,
      proxyId: p ? p.proxyId : a.proxyId,
      generation: a.generation + 1,
      configured: true,
    };
  });
  return { ...rv, revision: rv.revision + 1, channels, accounts };
}
