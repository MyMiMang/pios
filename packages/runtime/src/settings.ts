import { createHash } from "node:crypto";
import {
  PRODUCT_MANIFEST as product, type AccountCooldownReason, type AccountProfile, type ChannelDefinition, type ChannelKind, type ModelPick,
  type ProxyProfile, type LiveRuntimeView, type SettingsChange, type UnifiedAccountQuota, type CliChannelKind, type CliTarget,
  type DiscoveryCommand, type InstallProgress, type ModelDefinition,
} from "../../contracts/src/index.ts";
import { createCatalog, endpoint, isCli, lookup, solve } from "./catalog.ts";
import { createQuotaCache, createQuotaCooldowns, projectQuota, type QuotaFiles } from "./quota-cache.ts";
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
  credentials(scope: string): boolean;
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
  catalog?: readonly ModelDefinition[]; identity?: string };
type Slot = { id: string; current: string | null; generation: number; autoFailover?: boolean };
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
    shape(entry, ["profile", "secret", "scope", "createdRevision", "catalog", "identity"]);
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
    shape(slot, ["id", "current", "generation", "autoFailover"]);
    ensure(slot.autoFailover === undefined || typeof slot.autoFailover === "boolean");
    ensure(slot.current === null || candidate.accounts.some(a => a.profile.channel === slot.id && a.profile.id === slot.current));
  }
  return frozen(candidate);
}
function replace<T>(list: T[], item: T, match: (other: T) => boolean) {
  const i = list.findIndex(match);
  if (i < 0) list.push(item); else list[i] = item;
}
type ChannelUpdate = Extract<SettingsChange, { kind: "channel.update" }>;
function destinationChanged(old: ChannelDefinition, kind: ChannelKind, endpoint: string | undefined) {
  return old.kind !== kind || old.endpoint !== endpoint;
}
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
  replace(s.channels, channel.title === undefined ? { ...channel, title: old.title ?? old.id } : channel, c => c.id === channelId);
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
      if (old && isCli(c.kind)) {
        const selected = s.bindings.find(b => b.id === c.id)?.current;
        const active = s.accounts.find(a => a.profile.channel === c.id && a.profile.id === selected);
        if (active) delete active.catalog;
      }
      replace(s.channels, old && c.title === undefined ? { ...c, title: old.title ?? old.id } : c, x => x.id === c.id);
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
        slot.current = input.accountId;
      } else {
        s.accounts = s.accounts.filter(a => a !== item);
        if (slot.current === input.accountId) slot.current = null;
      }
      // A discovered list belongs to exactly one scope. A fresh account must never inherit a
      // sibling's private model ids. Retain a legacy, manually configured shared catalog.
      if ((select && item.catalog) || (previous?.catalog && previous.profile.id !== slot.current)) {
        const current = s.channels.find(c => c.id === input.channel);
        ensure(current);
        replace(s.channels, { ...current, models: select ? item.catalog ?? [] : [] }, other => other.id === current.id);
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
  const verified = new Set<string>(), loggedOut = new Set<string>();
  const cooldowns = createQuotaCooldowns(quotas), cooldown = cooldowns.get;
  const listeners = new Set<(channel: string) => void>();
  const sessionListeners = new Set<(channel: string) => void>();
  function onSessionChange(listener: (channel: string) => void) {
    sessionListeners.add(listener);
    return () => sessionListeners.delete(listener);
  }
  function invalidateSessions(channel: string) {
    for (const listener of sessionListeners) {
      try { listener(channel); } catch { /* A cleanup failure cannot undo the committed credential change. */ }
    }
  }
  function onChange(listener: (channel: string) => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }
  function notify(channel: string) {
    for (const listener of listeners) {
      try { listener(channel); } catch { /* An observer cannot roll back a lease or a committed change. */ }
    }
  }
  function markCooldown(channel: string, scope: string, reason: AccountCooldownReason, retryAfterMs?: number | null) {
    if (value.accounts.some(a => a.profile.channel === channel && a.scope === scope) && cooldowns.mark(scope, reason, retryAfterMs)) notify(channel);
  }
  function observeQuota(scope: string, q: UnifiedAccountQuota, retryAfterMs?: number | null, reason?: AccountCooldownReason) {
    const channel = value.accounts.find(a => a.scope === scope)?.profile.channel;
    if (channel && cooldowns.observe(scope, q, retryAfterMs, reason)) notify(channel);
  }
  function apiQuotaTargets(channel?: string, accountId?: string) {
    return value.accounts.flatMap(a => {
      if ((channel && a.profile.channel !== channel) || (accountId && a.profile.id !== accountId)) return [];
      const c = value.channels.find(c => c.id === a.profile.channel)!;
      if (isCli(c.kind) || !c.endpoint) return [];
      const generation = slot(c.id).generation;
      return [{ scope: a.scope, kind: c.kind, endpoint: c.endpoint, secret: a.secret,
        configured: a.profile.auth === "anonymous" || a.secret !== null, proxy: fixedEgress(c.id, a.profile, value.proxies), previous: quotas.get(a.scope),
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
    ensure(b, "unknown_channel", "not_found");
    return b;
  };
  function view() {
    const now = Date.now();
    const priorities = new Map<string, number>();
    return frozen({ revision: value.revision, channels: value.channels, proxies: value.proxies,
      failover: Object.fromEntries(value.bindings.map(b => [b.id, b.autoFailover !== false])),
      accounts: value.accounts.map(a => {
        const b = slot(a.profile.channel), state = cooldown(a.scope, now);
        const configured = a.secret !== null || a.profile.auth === "anonymous" || verified.has(a.scope);
        const priority = priorities.get(a.profile.channel) ?? 0;
        priorities.set(a.profile.channel, priority + 1);
        return { ...a.profile, priority, ...projectQuota(quotas.get(a.scope), state, loggedOut.has(a.scope) || (a.profile.auth === "api_key" && !configured)), generation: b.generation, profileRef: a.scope, active: a.profile.id === b.current,
          identity: a.identity ?? null, cooldownUntil: state?.until ?? null, cooldownReason: state?.reason ?? null,
          configured };
      }) } satisfies LiveRuntimeView);
  }
  async function change(input: SettingsChange): Promise<LiveRuntimeView> {
    ensure(!saving, "switch_pending", "busy");
    ensure(input.expectedRevision === value.revision, "stale_settings", "conflict");
    const next = structuredClone(value);
    let channel: string | null;
    let resetCooldowns = false;
    if (input.kind === "channel.update") {
      channel = name(input.channelId);
      ensure(!live.get(channel)?.size, "channel_busy", "busy");
      resetCooldowns = updateApi(next, structuredClone(input));
    } else channel = update(next, structuredClone(input));
    next.revision++;
    if (channel) {
      const kind = providerKind(channel) ?? next.channels.find(c => c.id === channel)?.kind;
      ensure(!kind || !isCli(kind) || !maintenance.has(kind), "cli_busy", "busy");
    }
    // Reordering or disabling failover cannot invalidate a lease already in flight.
    const policyOnly = input.kind === "channel.failover.set";
    if (channel && !policyOnly && input.kind !== "channel.remove") {
      const b = next.bindings.find(x => x.id === channel);
      ensure(b);
      b.generation = input.kind === "channel.update" ? b.generation + 1 : next.revision;
    }
    validate(next, instanceId);
    const active = channel && !policyOnly ? [...(live.get(channel) ?? [])] : [];
    ensure(!active.length || input.kind === "account.select", "channel_busy", "busy");
    saving = true;
    const release = deferred<void>();
    gate = channel ? { channel, opened: release.promise } : null;
    try {
      if (input.kind === "account.select" && input.drain === "cancel") for (const w of active) w.stop.abort();
      if (active.length) await Promise.all(active.map(l => l.finished));
      files.save(JSON.stringify(next));
      value = next;
      if (channel && !policyOnly) invalidateSessions(channel);
      const kept = new Set(value.accounts.map(a => a.scope)); quotas.retain(kept);
      for (const group of [verified, loggedOut, cooldowns])
        for (const scope of group.keys()) if (!kept.has(scope)) group.delete(scope);
      if (input.kind === "account.put" && input.secret !== undefined) for (const a of value.accounts)
        if (a.profile.channel === input.account.channel && a.profile.id === input.account.id) { cooldowns.delete(a.scope); quotas.invalidate(a.scope); }
      if (input.kind === "account.select") return clearCooldown(input.channel, input.accountId);
      if (input.kind === "channel.update") {
        if (resetCooldowns) {
          for (const a of value.accounts) if (a.profile.channel === input.channelId) quotas.invalidate(a.scope);
          return clearCooldown(input.channelId);
        }
        notify(input.channelId);
      }
      if (policyOnly || input.kind === "account.put" || input.kind === "account.remove" || input.kind === "channel.remove") notify(channel!);
      return view();
    } finally {
      saving = false;
      gate = null;
      release.resolve();
    }
  }
  function route(pick: ModelPick, excludeScopes?: ReadonlySet<string>, admission = true, needsTools = false) {
    const provider = pick.provider, b = slot(provider);
    const base = value.channels.find(c => c.id === provider);
    ensure(base, "unknown_channel", "not_found");
    const pool = value.accounts.filter(a => a.profile.channel === provider);
    const start = pool.findIndex(a => a.profile.id === b.current);
    const auto = b.autoFailover !== false;
    const now = Date.now();
    let cooling: AccountCooldownReason | undefined, unsupported: RuntimeError | undefined, unsigned = false;
    for (let i = 0; i < pool.length; i++) {
      const entry = pool[(Math.max(0, start) + i) % pool.length]!;
      if (!auto && b.current !== entry.profile.id) break;
      if (excludeScopes?.has(entry.scope)) continue;
      if (!isCli(base.kind) && entry.profile.auth === "api_key" && !entry.secret) continue;
      if (auto && admission) {
        const state = cooldown(entry.scope, now);
        // One relay account can expose many independent models.
        if (state && (pool.length > 1 || state.reason !== "upstream_unavailable")) {
          if (cooldownRank(state.reason) > cooldownRank(cooling)) cooling = state.reason;
          continue;
        }
        if (loggedOut.has(entry.scope) || quotas.get(entry.scope)?.state === "logged_out") { unsigned = true; continue; }
      }
      const channel = entry.catalog ? Object.freeze({ ...base, models: entry.catalog }) : base;
      let solved;
      try {
        solved = solve(channel, pick);
        if (admission) ensure(solved.capabilities.supportsAbort, "cancellation_unavailable", "denied");
        if (needsTools) ensure(solved.capabilities.supportsTools, "tools_unavailable", "denied");
      } catch (err) {
        if (!auto || !(err instanceof RuntimeError)) throw err;
        unsupported ??= err;
        continue;
      }
      const proxy = fixedEgress(provider, entry.profile, value.proxies);
      return { channel, generation: b.generation, entry, proxy, ...solved, observeQuota: (q: UnifiedAccountQuota, retry: number | null, reason?: AccountCooldownReason) => observeQuota(entry.scope, q, retry, reason) };
    }
    if (cooling) throw new RuntimeError(cooling, cooling === "upstream_unavailable" ? "unavailable" : cooling);
    if (unsupported) throw unsupported;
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
  // Manual preference changes preserve in-flight leases; auto-promotion must not replay a run.
  function promoteAccount(channel: string, scope: string, generation?: number, manual = false, revision?: number) {
    const b = value.bindings.find(x => x.id === channel);
    const entry = value.accounts.find(a => a.profile.channel === channel && a.scope === scope);
    if (!b || !entry || (!manual && b.autoFailover === false) || b.current === entry.profile.id ||
      (generation !== undefined && generation !== b.generation) || (revision !== undefined && revision !== value.revision) ||
      cooldown(scope, Date.now())) return;
    if ((!manual && live.get(channel)?.size) || saving || maintenance.size || barrier(channel)) return;
    saving = true;
    try {
      const next = structuredClone(value);
      const binding = next.bindings.find(x => x.id === channel)!;
      const previous = next.accounts.find(a => a.profile.channel === channel && a.profile.id === binding.current);
      binding.current = entry.profile.id;
      if (!manual) binding.generation++;
      next.revision++;
      if (entry.catalog || previous?.catalog) {
        const current = next.channels.find(c => c.id === channel)!;
        replace(next.channels, { ...current, models: entry.catalog ?? [] }, c => c.id === channel);
      }
      validate(next, instanceId);
      files.save(JSON.stringify(next));
      value = next;
    } catch { /* Preserve the last atomic snapshot. */ } finally { saving = false; }
    notify(channel);
  }
  function lease(key: string, generation: number) {
    const leases = live.get(key) ?? new Set<Lease>();
    const stop = new AbortController();
    const end = deferred<void>();
    const lease = { stop, finished: end.promise };
    leases.add(lease);
    live.set(key, leases);
    return {
      signal: stop.signal,
      assertCurrent() {
        ensure(!stop.signal.aborted && leases.has(lease) && slot(key).generation === generation,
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
    return { ...route, ...lease(route.channel.id, route.generation) };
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
      const account = accountId === undefined ? b.current : name(accountId);
      const entry = value.accounts.find(a => a.profile.channel === key && a.profile.id === account);
      if (accountId !== undefined) ensure(entry, "unknown_account", "not_found");
      if (entry) {
        ensure(input.proxyId === undefined || input.proxyId === entry.profile.proxyId, "bound_proxy", "conflict");
        proxy = fixedEgress(key, entry.profile, value.proxies);
        if (secret === null && !anonymous) secret = entry.secret;
      }
      hold = lease(key, b.generation);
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
      if (syncModels || syncIdentity || clearIdentity) {
        ensure(!saving, "switch_pending", "busy");
        next.revision++;
        if (syncModels && models) {
          const binding = next.bindings.find(b => b.id === account.profile.channel);
          const channel = next.channels.find(c => c.id === account.profile.channel);
          ensure(binding && channel);
          // Probing another profile must not change the active account's capabilities.
          account.catalog = models;
          if (binding.current === account.profile.id) {
            binding.generation = next.revision;
            replace(next.channels, { ...channel, models }, c => c.id === channel.id);
          }
        }
        if (syncIdentity && clean) account.identity = clean;
        if (clearIdentity) delete account.identity;
        validate(next, instanceId);
        files.save(JSON.stringify(next));
        value = next;
        notify(account.profile.channel);
      }
      if (loggedIn) verified.add(scope); else verified.delete(scope);
      if (loggedIn) loggedOut.delete(scope); else if (loggedIn === false) loggedOut.add(scope);
    }
    function release() {
      if (maintenance.get(kind) === done) maintenance.delete(kind);
      done.resolve();
    }
    return { publish, release };
  }
  // Checking a proposed role is not a new execution. Do not expose the underlying
  // credential or permit a new lease via this projection while the old account drains.
  function inspectRole(pick: ModelPick) {
    const { sent, capabilities } = route(pick, undefined, false);
    return { sent, capabilities };
  }
  const roleCapabilities = (pick: ModelPick) => inspectRole(pick).capabilities;
  const autoFailover = (provider: string, generation?: number) => {
    const b = slot(provider);
    return b.autoFailover !== false && (generation === undefined || generation === b.generation);
  };
  const accountCount = (provider: string) => value.accounts.filter(a => a.profile.channel === provider).length;
  return Object.freeze({ view, observeQuota, apiQuotaTargets, channelBusy: (channel: string) => !!live.get(channel)?.size || !!barrier(channel), change, acquire, inspect, inspectRole, roleCapabilities, barrier, discovery, proxyUrl, cliAccount, reserve,
    onChange, onSessionChange, autoFailover, accountCount, markCooldown, clearCooldown, promoteAccount, hasCandidate, lookup: (ref: Pick<ModelPick, "provider" | "model">) =>
    lookup(createCatalog(value.channels).get(ref.provider), ref) });
}
export type AccountLease = ReturnType<ReturnType<typeof createAccounts>["acquire"]>;
