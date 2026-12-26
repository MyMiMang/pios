import { createHash } from "node:crypto";
import {
  PRODUCT_MANIFEST as product, type AccountCooldownReason, type AccountProfile, type ChannelDefinition, type ChannelKind, type ModelPick,
  type ProxyProfile, type LiveRuntimeView, type SettingsChange, type UnifiedAccountQuota, type CliChannelKind, type CliTarget,
  type DiscoveryCommand, type InstallProgress, type ModelDefinition,
} from "../../contracts/src/index.ts";
import { createCatalog, endpoint, isCli, lookup, solve } from "./catalog.ts";
import { applyFastOverrides, sameModelIdSet, syncCatalogFast, withAppliedFastOverrides } from "./fast-overrides.ts";
import { createQuotaCache, createQuotaCooldowns, cliEligibility, INELIGIBLE_REASON, projectQuota, quota, type QuotaFiles } from "./quota-cache.ts";
import { discover } from "./discovery.ts";
import { cooldownRank } from "./failover.ts";
import { accountIdentity, deferred, ensure, frozen, name, RuntimeError, shape, text } from "./guard.ts";
export type AttemptFiles = Readonly<{ cwd: string; tmp: string; config(name: string, contents: string): string; dispose(): void }>;
export type CliProgram = Readonly<{
  file: string; args: readonly string[];
  /** Provided only by a trusted launcher that actually denies direct network egress. */
  localPortsOnly?(ports: readonly number[]): { file: string; args: readonly string[] };
}>;
export type ManagedDownload = (url: string,
  consume: (stream: AsyncIterable<unknown>, total: number | null, signal: AbortSignal) => Promise<void>) => Promise<void>;
export type LoginArea = Readonly<{ cwd: string; tmp: string; dispose(): void }>;
export interface ManagedFiles {
  describe(kind: CliChannelKind): { installed: boolean; version: string | null; availableVersion: string | null };
  install(kind: CliChannelKind, download: ManagedDownload, signal: AbortSignal, progress: (p: InstallProgress) => void): Promise<void>;
  area(kind: CliChannelKind, scope: string): LoginArea;
  credentials(scope: string, kind?: CliChannelKind): boolean;
  clear(kind: CliChannelKind, scope: string): void;
}
export interface RuntimeFiles {
  managed: ManagedFiles; quotaCache?: QuotaFiles;
  load(): unknown;
  save(value: string): void;
  attempt(session: string): AttemptFiles;
  program(kind: ChannelKind): CliProgram;
  profile(kind: ChannelKind, scope: string): Readonly<Record<string, string> & { HOME: string; vendor: string }>;
}
type Account = { profile: AccountProfile; secret: string | null; createdRevision: number; scope: string;
  catalog?: readonly ModelDefinition[]; identity?: string; verified?: boolean };
type Slot = { id: string; current: string | null; preferred?: string; generation: number; autoFailover?: boolean };
type Settings = {
  productId: string; instanceId: string; revision: number; channels: ChannelDefinition[];
  accounts: Account[]; bindings: Slot[]; proxies: ProxyProfile[];
};
type Lease = { stop: AbortController; finished: Promise<void> };
export const hash = (parts: readonly string[]) =>
  createHash("sha256").update(JSON.stringify([product.productId, ...parts])).digest("hex");
export function fixedEgress(channel: string, account: AccountProfile, pool: readonly ProxyProfile[]) {
  ensure(channel === account.channel, "wrong_egress", "denied");
  if (account.proxyId === null) return null;
  const proxy = pool.find(p => p.id === account.proxyId);
  ensure(proxy, "proxy_unavailable", "unavailable");
  return endpoint(proxy.url, true).href;
}
function accessKey(value: unknown) {
  ensure(typeof value === "string" && value.length <= 8192 && /^[\x21-\x7e]+$/.test(value), "invalid_access_key");
  return value;
}
function validate(candidate: Settings, instance: string) {
  shape(candidate, ["productId", "instanceId", "revision", "channels", "accounts", "proxies", "bindings"]);
  ensure(candidate.productId === product.productId && candidate.instanceId === instance, "wrong_settings_owner");
  ensure(Number.isSafeInteger(candidate.revision) && candidate.revision >= 0);
  for (const list of [candidate.channels, candidate.accounts, candidate.proxies, candidate.bindings])
    ensure(Array.isArray(list) && list.length <= 512);
  const catalog = createCatalog(candidate.channels);
  // M11c: migrate without changing the stable routing identity or touching the on-disk revision on read.
  candidate.channels = candidate.channels.map(c => ({ ...c, title: c.title?.trim() ?? c.id }));
  ensure(new Set(candidate.proxies.map(p => name(p.id))).size === candidate.proxies.length);
  for (const p of candidate.proxies) {
    shape(p, ["id", "url"]);
    endpoint(p.url, true);
  }
  const keys = new Set<string>();
  for (const entry of candidate.accounts) {
    shape(entry, ["profile", "secret", "scope", "createdRevision", "catalog", "identity", "verified"]);
    const { profile: a, secret } = entry;
    shape(a, ["channel", "id", "auth", "proxyId"]);
    const channel = catalog.get(a.channel);
    const key = hash([instance, channel.id, name(a.id)]);
    ensure(Number.isSafeInteger(entry.createdRevision) && entry.createdRevision > 0 && entry.createdRevision <= candidate.revision);
    ensure(entry.scope === hash([key, String(entry.createdRevision)]) && !keys.has(key), "duplicate_profile");
    keys.add(key);
    fixedEgress(channel.id, a, candidate.proxies);
    if (entry.catalog !== undefined) {
      ensure(isCli(channel.kind));
      createCatalog([{ ...channel, models: entry.catalog }]);
    }
    ensure(entry.verified === undefined || (isCli(channel.kind) && typeof entry.verified === "boolean"));
    if (entry.identity !== undefined) ensure(isCli(channel.kind) && accountIdentity(entry.identity) === entry.identity);
    if (isCli(channel.kind)) {
      ensure(a.auth === (channel.kind === "antigravity" ? "google_official" : "managed") && secret === null,
        "private_login_required", "denied");
    } else if (a.auth === "api_key") {
      accessKey(secret);
    } else ensure(channel.kind === "openai-compatible" && a.auth === "anonymous" && secret === null);
  }
  ensure(candidate.bindings.length === candidate.channels.length);
  for (const channel of candidate.channels) {
    const slot = candidate.bindings.find(x => x.id === channel.id);
    ensure(slot && Number.isSafeInteger(slot.generation) && slot.generation > 0);
    shape(slot, ["id", "current", "generation", "autoFailover", "preferred"]);
    ensure(slot.autoFailover === undefined || typeof slot.autoFailover === "boolean");
    for (const id of [slot.current, slot.preferred]) ensure(id == null || candidate.accounts.some(a => a.profile.channel === slot.id && a.profile.id === id));
  }
  return frozen(candidate);
}
function replace<T>(list: T[], item: T, match: (other: T) => boolean) {
  const i = list.findIndex(match);
  if (i < 0) list.push(item); else list[i] = item;
}
type ChannelUpdate = Extract<SettingsChange, { kind: "channel.update" }>;
const destinationChanged = (old: ChannelDefinition, kind: ChannelKind, url?: string) => old.kind !== kind || old.endpoint !== url;
// Edit the private draft only. An untouched backup account can also be selected by failover.
function updateApi(s: Settings, input: ChannelUpdate) {
  shape(input, ["kind", "expectedRevision", "channelId", "channel", "confirmEndpointChange", "accountUpdates"]);
  const { channelId, channel, accountUpdates, confirmEndpointChange } = input;
  const old = s.channels.find(c => c.id === channelId);
  ensure(old, "unknown_channel", "not_found");
  ensure(channel && channel.id === channelId, "wrong_channel");
  ensure(!isCli(old.kind) && !isCli(channel.kind), "api_channel_required", "denied");
  ensure(confirmEndpointChange === undefined || typeof confirmEndpointChange === "boolean");
  const changed = destinationChanged(old, channel.kind, channel.endpoint);
  const accounts = s.accounts.filter(a => a.profile.channel === channelId);
  ensure(accountUpdates === undefined || (Array.isArray(accountUpdates) && accountUpdates.length <= 512));
  const seen = new Set<string>(), supplied = new Set<string>();
  for (const patch of accountUpdates ?? []) {
    shape(patch, ["id", "auth", "proxyId", "secret"]);
    const id = name(patch.id);
    ensure(!seen.has(id), "duplicate_account");
    seen.add(id);
    const entry = accounts.find(a => a.profile.id === id);
    ensure(entry, "unknown_account", "not_found");
    const { auth, proxyId, secret } = patch;
    if (proxyId !== null) name(proxyId);
    ensure(secret === undefined || typeof secret === "string", "invalid_access_key");
    ensure(auth === "api_key" || (auth === "anonymous" && channel.kind === "openai-compatible"), "invalid_auth");
    if (auth === "anonymous") entry.secret = null;
    else {
      entry.secret = accessKey(secret === undefined ? entry.secret : secret);
      if (secret !== undefined) supplied.add(id);
    }
    entry.profile = { ...entry.profile, auth, proxyId };
  }
  if (changed && confirmEndpointChange !== true)
    ensure(accounts.every(a => a.profile.auth !== "api_key" || supplied.has(a.profile.id)),
      "endpoint_change_confirmation_required", "conflict");
  replace(s.channels, withAppliedFastOverrides(channel.title === undefined ? { ...channel, title: old.title ?? old.id } : channel), c => c.id === channelId);
  return changed;
}
function update(s: Settings, input: Exclude<SettingsChange, ChannelUpdate>) {
  const revision = s.revision + 1;
  switch (input.kind) {
    case "channel.put": {
      shape(input, ["kind", "expectedRevision", "channel"]);
      const c = input.channel;
      const old = s.channels.find(other => other.id === c.id);
      // Never send an existing account credential to a replacement endpoint.
      ensure(!old || (old.kind === c.kind && old.endpoint === c.endpoint), "immutable_channel", "conflict");
      // A manual catalog edit supersedes any stored probe of the currently selected profile.
      const nextChannel = withAppliedFastOverrides(old && c.title === undefined ? { ...c, title: old.title ?? old.id } : c);
      const active = old && isCli(c.kind) ? s.accounts.find(a => a.profile.channel === c.id && a.profile.id === s.bindings.find(b => b.id === c.id)?.current) : undefined;
      if (active?.catalog && c.kind === "codex" && sameModelIdSet(active.catalog, nextChannel.models)) active.catalog = syncCatalogFast(c.kind, active.catalog, nextChannel.models, nextChannel.fastOverrides);
      else if (active) delete active.catalog;
      replace(s.channels, nextChannel, x => x.id === c.id);
      if (!old) s.bindings.push({ id: c.id, generation: revision, current: null });
      return c.id;
    }
    case "channel.failover.set": {
      shape(input, ["kind", "expectedRevision", "channel", "autoFailover", "order"]);
      const id = name(input.channel);
      const b = s.bindings.find(x => x.id === id);
      ensure(b, "unknown_channel", "not_found");
      ensure(typeof input.autoFailover === "boolean");
      b.autoFailover = input.autoFailover;
      const order = input.order;
      if (order !== undefined) {
        const members = new Map(s.accounts.filter(a => a.profile.channel === id).map(a => [a.profile.id, a]));
        ensure(Array.isArray(order) && order.length === members.size && new Set(order).size === order.length &&
          Array.from(order).every(key => members.has(key)), "invalid_account_order");
        let i = 0;
        s.accounts = s.accounts.map(a => a.profile.channel === id ? members.get(order[i++]!)! : a);
        delete b.preferred;
      }
      return id;
    }
    case "channel.remove": {
      shape(input, ["kind", "expectedRevision", "channelId"]);
      const id = name(input.channelId);
      ensure(s.channels.some(c => c.id === id), "unknown_channel", "not_found");
      s.channels = s.channels.filter(c => c.id !== id);
      s.accounts = s.accounts.filter(a => a.profile.channel !== id);
      s.bindings = s.bindings.filter(b => b.id !== id);
      return id;
    }
    case "proxy.put":
    case "proxy.remove": {
      const put = input.kind === "proxy.put";
      shape(input, ["kind", "expectedRevision", put ? "proxy" : "proxyId"]);
      const id = name(put ? input.proxy.id : input.proxyId);
      ensure(!s.accounts.some(a => a.profile.proxyId === id), "bound_proxy", "conflict");
      if (put) replace(s.proxies, input.proxy, x => x.id === id);
      else s.proxies = s.proxies.filter(p => p.id !== id);
      return null;
    }
    case "account.put": {
      shape(input, ["kind", "expectedRevision", "account", "secret"]);
      const profile = input.account;
      const existing = s.accounts.find(a => a.profile.channel === profile.channel && a.profile.id === profile.id);
      // A removed profile's official login must not silently reappear when its display id is reused.
      const createdRevision = existing?.createdRevision ?? revision;
      const scope = hash([hash([s.instanceId, profile.channel, profile.id]), String(createdRevision)]);
      const secret = input.secret === undefined ? existing?.secret ?? null : text(input.secret, 8192);
      replace(s.accounts, { ...existing, profile, scope, secret, createdRevision }, a => a.scope === scope);
      const slot = s.bindings.find(b => b.id === profile.channel);
      ensure(slot);
      slot.current ??= profile.id;
      return profile.channel;
    }
    case "account.remove":
    case "account.select": {
      const select = input.kind === "account.select";
      shape(input, ["kind", "expectedRevision", "channel", "accountId", ...(select ? ["drain"] : [])]);
      const slot = s.bindings.find(b => b.id === input.channel);
      const item = s.accounts.find(a => a.profile.channel === input.channel && a.profile.id === input.accountId);
      ensure(slot && item, "unknown_account", "not_found");
      const previous = s.accounts.find(a => a.profile.channel === slot.id && a.profile.id === slot.current);
      if (select) {
        ensure(["wait", "cancel"].includes(input.drain));
        slot.current = slot.preferred = input.accountId;
      } else {
        s.accounts = s.accounts.filter(a => a !== item);
        if (slot.current === input.accountId) slot.current = null;
        if (slot.preferred === input.accountId) delete slot.preferred;
      }
      // A discovered list belongs to exactly one scope. A fresh account must never inherit a
      // sibling's private model ids. Retain a legacy, manually configured shared catalog.
      if ((select && item.catalog) || (previous?.catalog && previous.profile.id !== slot.current)) {
        const current = s.channels.find(c => c.id === input.channel);
        ensure(current);
        replace(s.channels, { ...current, models: select ? applyFastOverrides(current.kind, item.catalog ?? [], current.fastOverrides) : [] }, other => other.id === current.id);
      }
      return input.channel;
    }
    default: throw new Error("Unknown settings action");
  }
}
/** A writer owns a settings snapshot. A provider mutation seals admission before waiting for old callbacks. */
export function createAccounts(instanceId: string, files: RuntimeFiles) {
  const raw = files.load();
  let value = validate(raw === null ? {
    productId: product.productId, instanceId, revision: 0, channels: [], accounts: [], bindings: [], proxies: [],
  } : raw as Settings, instanceId);
  const quotas = createQuotaCache(files.quotaCache);
  const live = new Map<string, Set<Lease>>(); let saving = false;
  let gate: { channel: string; opened: Promise<void> } | null = null;
  const maintenance = new Map<CliChannelKind, ReturnType<typeof deferred<void>>>();
  const accountEpoch = new Map<string, number>();
  const cooldowns = createQuotaCooldowns(quotas), cooldown = cooldowns.get;
  const listeners = new Set<(channel: string) => void>();
  const sessionListeners = new Set<(channel: string) => void>();
  const subscribe = (group: typeof listeners) => (listener: (channel: string) => void) => {
    group.add(listener);
    return () => group.delete(listener);
  };
  const onChange = subscribe(listeners), onSessionChange = subscribe(sessionListeners);
  function notify(channel: string, group = listeners) {
    for (const listener of group) {
      try { listener(channel); } catch { /* An observer cannot roll back a lease or a committed change. */ }
    }
  }
  function markCooldown(channel: string, scope: string, reason: AccountCooldownReason, retryAfterMs?: number | null, generation?: number) {
    if (generation !== undefined && generation < (accountEpoch.get(scope) ?? 0)) return;
    if (value.accounts.some(a => a.profile.channel === channel && a.scope === scope) && cooldowns.mark(scope, reason, retryAfterMs)) notify(channel);
  }
  function markAccountFailure(channel: string, scope: string, reason: "account_ineligible" | "login_required") {
    if (!value.accounts.some(a => a.scope === scope && a.profile.channel === channel)) return;
    observeQuota(scope, reason === "account_ineligible" ? quota("probe_failed", INELIGIBLE_REASON) : quota("logged_out", "账号尚未登录"));
  }
  function observeQuota(scope: string, q: UnifiedAccountQuota, retryAfterMs?: number | null, reason?: AccountCooldownReason, authenticated = false) {
    const channel = value.accounts.find(a => a.scope === scope)?.profile.channel;
    if (channel && cooldowns.observe(scope, q, retryAfterMs, reason, authenticated)) notify(channel);
  }
  function apiQuotaTargets(channel?: string, accountId?: string) {
    return value.accounts.flatMap(a => {
      if ((channel && a.profile.channel !== channel) || (accountId && a.profile.id !== accountId)) return [];
      const c = value.channels.find(c => c.id === a.profile.channel)!;
      if (isCli(c.kind) || !c.endpoint) return [];
      const generation = slot(c.id).generation;
      return [{ scope: a.scope, kind: c.kind, endpoint: c.endpoint, secret: a.secret,
        configured: eligibility(a, c.kind) === "configured", proxy: fixedEgress(c.id, a.profile, value.proxies), previous: quotas.get(a.scope),
        stillCurrent: () => value.bindings.some(b => b.id === c.id && b.generation === generation) && value.accounts.some(row => row.scope === a.scope) }];
    });
  }
  function clearCooldown(channel: string, accountId?: string) {
    slot(name(channel));
    if (accountId !== undefined) name(accountId);
    const targets = value.accounts.filter(a => a.profile.channel === channel &&
      (accountId === undefined || a.profile.id === accountId));
    ensure(accountId === undefined || targets.length, "unknown_account", "not_found");
    for (const entry of targets) cooldowns.delete(entry.scope);
    notify(channel);
    return view();
  }
  const providerKind = (id: string) => value.channels.find(c => c.id === id)?.kind;
  const barrier = (provider: string) => {
    const kind = providerKind(provider);
    if (kind && isCli(kind) && maintenance.has(kind)) return maintenance.get(kind)!.promise;
    return gate?.channel === provider ? gate.opened : null;
  };
  const slot = (id: string) => {
    const b = value.bindings.find(b => b.id === id);
    ensure(b, "unknown_channel", "not_found"); return b;
  };
  const forceEpoch = new Map<string, number>();
  function eligibility(a: Account, kind: ChannelKind) {
    if (!isCli(kind)) return a.secret !== null || a.profile.auth === "anonymous" ? "configured" : "login_required";
    return cliEligibility(quotas.get(a.scope), a.verified, !!a.catalog?.length || !!a.identity,
      () => files.managed.credentials(a.scope, kind));
  }
  // Explicit selection > account order. Legacy current may record a temporary takeover, not intent.
  // Skip unverified, denied and cooling profiles. Expiry/available immediately restores the first healthy
  // choice (including main with higher weekly headroom). Nonzero windows never override manual priority.
  function ordered(b: Slot) {
    const pool = value.accounts.filter(a => a.profile.channel === b.id);
    const preference = pool.findIndex(a => a.profile.id === b.preferred);
    if (preference > 0) pool.unshift(...pool.splice(preference, 1));
    return b.autoFailover === false ? pool.slice(0, 1) : pool;
  }
  function view() {
    const now = Date.now();
    const priorities = new Map<string, number>();
    const kinds = new Map(value.channels.map(c => [c.id, c.kind]));
    const states = new Map(value.accounts.map(a => [a.scope, eligibility(a, kinds.get(a.profile.channel)!)]));
    const currents = new Map(value.bindings.map(b => {
      const pool = ordered(b);
      return [b.id, (pool.find(a => states.get(a.scope) === "configured" && !cooldown(a.scope, now)) ?? pool[0])?.profile.id];
    }));
    const channels = value.channels.map(c => {
      const selected = ordered(slot(c.id))[0];
      if (!selected || states.get(selected.scope) === "account_unavailable") return c;
      const catalog = value.accounts.find(a => a.profile.channel === c.id && a.profile.id === currents.get(c.id))?.catalog;
      return catalog ? { ...c, models: applyFastOverrides(c.kind, catalog, c.fastOverrides) } : withAppliedFastOverrides(c);
    });
    return frozen({ revision: value.revision, channels, proxies: value.proxies,
      failover: Object.fromEntries(value.bindings.map(b => [b.id, b.autoFailover !== false])),
      accounts: value.accounts.map(a => {
        const b = slot(a.profile.channel), state = cooldown(a.scope, now);
        const configured = states.get(a.scope) === "configured";
        const priority = priorities.get(a.profile.channel) ?? 0;
        priorities.set(a.profile.channel, priority + 1);
        return { ...a.profile, priority, ...projectQuota(quotas.get(a.scope), state, states.get(a.scope) === "login_required"), generation: b.generation, profileRef: a.scope, active: a.profile.id === currents.get(b.id),
          identity: a.identity ?? null, cooldownUntil: state?.until ?? null, cooldownReason: state?.reason ?? null,
          configured };
      }) } satisfies LiveRuntimeView);
  }
  async function save(input: SettingsChange, keepLeases = false): Promise<LiveRuntimeView> {
    ensure(!saving, "switch_pending", "busy");
    ensure(input.expectedRevision === value.revision, "stale_settings", "conflict");
    const next = structuredClone(value);
    let channel: string | null;
    let resetCooldowns = false;
    if (input.kind === "channel.update") {
      channel = name(input.channelId);
      resetCooldowns = updateApi(next, structuredClone(input));
    } else channel = update(next, structuredClone(input));
    next.revision++;
    const kind = channel && (providerKind(channel) ?? next.channels.find(c => c.id === channel)?.kind);
    ensure(!kind || !isCli(kind) || !maintenance.has(kind), "cli_busy", "busy");
    const forced = !keepLeases && (input.kind === "account.select" || input.kind === "channel.remove");
    const binding = next.bindings.find(b => b.id === channel);
    if (binding) binding.generation = input.kind === "channel.update" ? binding.generation + 1 : next.revision;
    validate(next, instanceId);
    const active = channel && forced ? [...(live.get(channel) ?? [])] : [];
    saving = true;
    const release = deferred<void>();
    gate = channel ? { channel, opened: release.promise } : null;
    try {
      if (input.kind === "account.select" && input.drain === "wait" && !keepLeases) await Promise.all(active.map(l => l.finished));
      files.save(JSON.stringify(next));
      value = next;
      if (forced && channel) {
        forceEpoch.set(channel, next.revision);
        // Do not cancel anyone until the replacement snapshot is durable.
        if (!keepLeases && (input.kind !== "account.select" || input.drain === "cancel")) for (const l of active) l.stop.abort();
      }
      if (channel) notify(channel, sessionListeners);
      const kept = new Set(value.accounts.map(a => a.scope)); quotas.retain(kept);
      for (const group of [accountEpoch, cooldowns])
        for (const scope of group.keys()) if (!kept.has(scope)) group.delete(scope);
      if (binding) for (const a of value.accounts) {
        if (a.profile.channel !== channel) continue;
        const rekey = input.kind === "account.put" && input.secret !== undefined && a.profile.id === input.account.id;
        if (rekey || resetCooldowns || input.kind === "channel.update" && input.accountUpdates?.some(p => p.id === a.profile.id))
          accountEpoch.set(a.scope, binding.generation);
        if (rekey || resetCooldowns) { cooldowns.delete(a.scope); quotas.invalidate(a.scope); }
      }
      if (input.kind === "account.select") return clearCooldown(input.channel, input.accountId);
      if (resetCooldowns && channel) return clearCooldown(channel);
      if (channel) notify(channel);
      return view();
    } finally { saving = false; gate = null; release.resolve(); }
  }
  const change = (input: SettingsChange) => save(input);
  // The approved operations tool explicitly changes preference without draining current work.
  function promoteAccount(channel: string, scope: string, generation?: number, manual = false) {
    const target = value.accounts.find(a => a.profile.channel === channel && a.scope === scope);
    if (!manual || !target || saving || barrier(channel) || slot(channel).generation !== generation || cooldown(scope, Date.now())) return;
    void save({ kind: "account.select", expectedRevision: value.revision, channel, accountId: target.profile.id, drain: "wait" }, true).catch(() => {});
  }
  function route(pick: ModelPick, excludeScopes?: ReadonlySet<string>, admission = true, needsTools = false) {
    const provider = pick.provider, b = slot(provider);
    const base = value.channels.find(c => c.id === provider);
    ensure(base, "unknown_channel", "not_found");
    const now = Date.now();
    let cooling: AccountCooldownReason | undefined, unsupported: RuntimeError | undefined, unsigned = false, ineligible = false;
    const pool = ordered(b);
    for (const entry of pool) {
      if (excludeScopes?.has(entry.scope)) continue;
      if (admission) {
        const state = eligibility(entry, base.kind);
        if (state !== "configured") {
          unsigned ||= state === "login_required";
          ineligible ||= state === "account_ineligible";
          continue;
        }
        const limited = cooldown(entry.scope, now);
        // A relay outage on one model must not block a different model on the sole relay account.
        if (limited && (limited.reason !== "upstream_unavailable" || pool.length > 1)) {
          if (cooldownRank(limited.reason) > cooldownRank(cooling)) cooling = limited.reason;
          continue;
        }
      }
      const channel = entry.catalog ? Object.freeze({ ...base, models: applyFastOverrides(base.kind, entry.catalog, base.fastOverrides) }) : base;
      let solved;
      try {
        solved = solve(channel, pick);
        if (admission) ensure(solved.capabilities.supportsAbort, "cancellation_unavailable", "denied");
        if (needsTools) ensure(solved.capabilities.supportsTools, "tools_unavailable", "denied");
      } catch (err) {
        if (!(err instanceof RuntimeError)) throw err;
        unsupported ??= err;
        continue;
      }
      const proxy = fixedEgress(provider, entry.profile, value.proxies);
      return { channel, generation: b.generation, entry, proxy, ...solved, observeQuota: (q: UnifiedAccountQuota, retry: number | null, reason?: AccountCooldownReason) => {
        if (b.generation >= (accountEpoch.get(entry.scope) ?? 0)) observeQuota(entry.scope, q, retry, reason);
      } };
    }
    if (cooling) throw new RuntimeError(cooling, cooling === "upstream_unavailable" ? "unavailable" : cooling);
    if (unsupported) throw unsupported;
    if (ineligible) throw new RuntimeError("account_ineligible", "unavailable");
    if (unsigned) throw new RuntimeError("login_required", "login_required");
    throw new RuntimeError("account_unavailable", "unavailable");
  }
  function inspect(pick: ModelPick, excludeScopes?: ReadonlySet<string>, needsTools = false) {
    ensure(!barrier(pick.provider), "account_switching", "busy");
    return route(pick, excludeScopes, true, needsTools);
  }
  function hasCandidate(pick: ModelPick, excludeScopes: ReadonlySet<string>, needsTools = false) {
    try { inspect(pick, excludeScopes, needsTools); return true; }
    catch (error) { if (error instanceof RuntimeError) return false; throw error; }
  }
  function lease(key: string) {
    const leases = live.get(key) ?? new Set<Lease>();
    const stop = new AbortController();
    const end = deferred<void>();
    const lease = { stop, finished: end.promise };
    leases.add(lease);
    live.set(key, leases);
    return {
      signal: stop.signal,
      assertCurrent() {
        ensure(!stop.signal.aborted && leases.has(lease),
          "stale_account", "conflict");
      },
      release() {
        leases.delete(lease);
        if (!leases.size && live.get(key) === leases) live.delete(key);
        end.resolve();
      },
    };
  }
  function acquire(pick: ModelPick, excludeScopes?: ReadonlySet<string>, needsTools = false) {
    const route = inspect(pick, excludeScopes, needsTools);
    return { ...route, ...lease(route.channel.id) };
  }
  function proxyUrl(id: string | null | undefined) {
    if (id == null) return null;
    const key = name(id);
    const proxy = value.proxies.find(p => p.id === key);
    ensure(proxy, "proxy_unavailable", "proxy_unavailable");
    return endpoint(proxy.url, true).href;
  }
  async function discovery(command: DiscoveryCommand, parent: AbortSignal) {
    const input = structuredClone(command);
    const { channelId, accountId, anonymous, channelKind } = input;
    ensure(anonymous === undefined || typeof anonymous === "boolean");
    ensure(input.confirmEndpointChange === undefined || typeof input.confirmEndpointChange === "boolean");
    ensure(!anonymous || input.secret === undefined, "mixed_auth");
    let secret = input.secret === undefined ? null : text(input.secret, 8192);
    let proxy = proxyUrl(input.proxyId);
    ensure(!isCli(channelKind) && (channelId !== undefined || accountId === undefined));
    let hold: ReturnType<typeof lease> | undefined;
    if (channelId !== undefined) {
      const key = name(channelId);
      const b = slot(key);
      const channel = value.channels.find(c => c.id === key);
      ensure(channel && !isCli(channel.kind), "immutable_channel", "conflict");
      // Compare the complete unnormalized resource before borrowing a stored credential.
      if (destinationChanged(channel, channelKind, input.endpoint) && secret === null && !anonymous)
        ensure(input.confirmEndpointChange === true, "immutable_channel", "conflict");
      ensure(!barrier(key), "channel_busy", "busy");
      const account = accountId === undefined ? view().accounts.find(a => a.channel === b.id && a.active)?.id : name(accountId);
      const entry = value.accounts.find(a => a.profile.channel === key && a.profile.id === account);
      if (accountId !== undefined) ensure(entry, "unknown_account", "not_found");
      if (entry) {
        ensure(input.proxyId === undefined || input.proxyId === entry.profile.proxyId, "bound_proxy", "conflict");
        proxy = fixedEgress(key, entry.profile, value.proxies);
        if (secret === null && !anonymous) secret = entry.secret;
      }
      hold = lease(key);
    }
    try {
      const signal = hold ? AbortSignal.any([parent, hold.signal]) : parent;
      const result = await discover(input, secret, proxy, signal);
      hold?.assertCurrent();
      return result;
    } finally { hold?.release(); }
  }
  function cliAccount(target: CliTarget) {
    const channel = name(target.channel), id = name(target.accountId);
    const kind = providerKind(channel);
    ensure(kind && isCli(kind), "unknown_cli", "not_found");
    const item = value.accounts.find(a => a.profile.channel === channel && a.profile.id === id);
    ensure(item, "unknown_account", "not_found");
    return { kind, channel, accountId: id, scope: item.scope, proxy: fixedEgress(channel, item.profile, value.proxies) };
  }

  /** Seal all channels sharing the executable. Only the owner of this gate may commit probe results. */
  function reserve(kind: CliChannelKind) {
    ensure(!saving && !maintenance.has(kind) &&
      !value.channels.some(c => c.kind === kind && live.get(c.id)?.size), "cli_busy", "busy");
    const done = deferred<void>();
    maintenance.set(kind, done);
    function publish(scope: string, loggedIn: boolean | null, models?: readonly ModelDefinition[], identity?: string | null) {
      ensure(maintenance.get(kind) === done, "stale_cli", "conflict");
      const next = structuredClone(value);
      const account = next.accounts.find(a => a.scope === scope);
      ensure(account && providerKind(account.profile.channel) === kind, "stale_account", "conflict");
      const clean = loggedIn ? accountIdentity(identity) : null;
      const syncModels = Boolean(loggedIn && models?.length);
      const syncIdentity = Boolean(loggedIn && models !== undefined && clean && account.identity !== clean);
      const clearIdentity = loggedIn === false && account.identity !== undefined;
      const saveAuth = loggedIn !== null && account.verified !== loggedIn;
      if (syncModels || syncIdentity || clearIdentity || saveAuth) {
        ensure(!saving, "switch_pending", "busy");
        next.revision++;
        if (syncModels && models) {
          const binding = next.bindings.find(b => b.id === account.profile.channel);
          const channel = next.channels.find(c => c.id === account.profile.channel);
          ensure(binding && channel);
          const applied = applyFastOverrides(channel.kind, models, channel.fastOverrides);
          account.catalog = applied;
          if (binding.current === account.profile.id) {
            binding.generation = next.revision;
            replace(next.channels, { ...channel, models: applied }, c => c.id === channel.id);
          }
        }
        if (loggedIn !== null) account.verified = loggedIn;
        if (syncIdentity && clean) account.identity = clean;
        if (clearIdentity) delete account.identity;
        validate(next, instanceId);
        files.save(JSON.stringify(next));
        value = next;
        notify(account.profile.channel);
      }
    }
    function release() {
      if (maintenance.get(kind) === done) maintenance.delete(kind);
      done.resolve();
    }
    return { publish, release };
  }
  // Role planning is a catalog projection, not a lease.
  function inspectRole(pick: ModelPick) {
    const { sent, capabilities } = route(pick, undefined, false);
    return { sent, capabilities };
  }
  const roleCapabilities = (pick: ModelPick) => inspectRole(pick).capabilities;
  const autoFailover = (provider: string, generation?: number) => {
    const b = value.bindings.find(b => b.id === provider);
    return !!b && !barrier(provider) && b.autoFailover !== false && (generation === undefined || generation >= (forceEpoch.get(provider) ?? 0));
  };
  const accountCount = (provider: string) => value.accounts.filter(a => a.profile.channel === provider).length;
  return Object.freeze({ view, observeQuota, apiQuotaTargets, channelBusy: (channel: string) => !!live.get(channel)?.size || !!barrier(channel), change, acquire, inspect, inspectRole, roleCapabilities, barrier, discovery, proxyUrl, cliAccount, reserve,
    onChange, onSessionChange, autoFailover, accountCount, markCooldown, markAccountFailure, clearCooldown, promoteAccount, hasCandidate, lookup: (ref: Pick<ModelPick, "provider" | "model">) =>
    lookup(createCatalog(value.channels).get(ref.provider), ref) });
}
export type AccountLease = ReturnType<ReturnType<typeof createAccounts>["acquire"]>;
