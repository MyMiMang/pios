import { createHash } from "node:crypto";
import {
  PRODUCT_MANIFEST as product, type AccountProfile, type ChannelDefinition, type ChannelKind, type ModelPick,
  type ProxyProfile, type RuntimeView, type SettingsChange, type CliChannelKind, type CliTarget,
  type DiscoveryCommand, type InstallProgress, type ModelDefinition,
} from "../../contracts/src/index.ts";
import { createCatalog, endpoint, isCli, lookup, solve } from "./catalog.ts";
import { discover } from "./discovery.ts";
import { deferred, ensure, frozen, name, shape, text } from "./guard.ts";

export type AttemptFiles = Readonly<{
  cwd: string; tmp: string; config(name: string, contents: string): string; dispose(): void;
}>;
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
  managed: ManagedFiles;
  load(): unknown;
  save(value: string): void;
  attempt(session: string): AttemptFiles;
  program(kind: ChannelKind): CliProgram;
  profile(kind: ChannelKind, scope: string): Readonly<Record<string, string> & { HOME: string; vendor: string }>;
}
type Account = { profile: AccountProfile; secret: string | null; createdRevision: number; scope: string;
  catalog?: readonly ModelDefinition[] };
type Slot = { id: string; current: string | null; generation: number };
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

function validate(candidate: Settings, instance: string) {
  shape(candidate, ["productId", "instanceId", "revision", "channels", "accounts", "proxies", "bindings"]);
  ensure(candidate.productId === product.productId && candidate.instanceId === instance, "wrong_settings_owner");
  ensure(Number.isSafeInteger(candidate.revision) && candidate.revision >= 0);
  for (const list of [candidate.channels, candidate.accounts, candidate.proxies, candidate.bindings])
    ensure(Array.isArray(list) && list.length <= 512);
  const catalog = createCatalog(candidate.channels);
  ensure(new Set(candidate.proxies.map(p => name(p.id))).size === candidate.proxies.length);
  for (const p of candidate.proxies) {
    shape(p, ["id", "url"]);
    endpoint(p.url, true);
  }
  const keys = new Set<string>();
  for (const entry of candidate.accounts) {
    shape(entry, ["profile", "secret", "scope", "createdRevision", "catalog"]);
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
    if (isCli(channel.kind)) {
      ensure(a.auth === (channel.kind === "antigravity" ? "google_official" : "managed") && secret === null,
        "private_login_required", "denied");
    } else if (a.auth === "api_key") {
      ensure(/^[\x21-\x7e]+$/.test(text(secret, 8192)), "invalid_access_key");
    } else ensure(channel.kind === "openai-compatible" && a.auth === "anonymous" && secret === null);
  }
  ensure(candidate.bindings.length === candidate.channels.length);
  for (const channel of candidate.channels) {
    const slot = candidate.bindings.find(x => x.id === channel.id);
    ensure(slot && Number.isSafeInteger(slot.generation) && slot.generation > 0);
    shape(slot, ["id", "current", "generation"]);
    ensure(slot.current === null || candidate.accounts.some(a => a.profile.channel === slot.id && a.profile.id === slot.current));
  }
  return frozen(candidate);
}
function replace<T>(list: T[], item: T, match: (other: T) => boolean) {
  const i = list.findIndex(match);
  if (i < 0) list.push(item); else list[i] = item;
}
function update(s: Settings, input: SettingsChange) {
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
      replace(s.channels, c, x => x.id === c.id);
      if (!old) s.bindings.push({ id: c.id, generation: revision, current: null });
      return c.id;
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
  const live = new Map<string, Set<Lease>>();
  let saving = false;
  let gate: { channel: string; opened: Promise<void> } | null = null;
  const maintenance = new Map<CliChannelKind, ReturnType<typeof deferred<void>>>();
  const verified = new Set<string>();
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
  function view(): RuntimeView {
    return frozen({ revision: value.revision, channels: value.channels, proxies: value.proxies,
      accounts: value.accounts.map(a => {
        const b = slot(a.profile.channel);
        return { ...a.profile, generation: b.generation, profileRef: a.scope, active: a.profile.id === b.current,
          configured: a.secret !== null || a.profile.auth === "anonymous" || verified.has(a.scope) };
      }) });
  }
  async function change(input: SettingsChange): Promise<RuntimeView> {
    ensure(!saving, "switch_pending", "busy");
    ensure(input.expectedRevision === value.revision, "stale_settings", "conflict");
    const next = structuredClone(value);
    const channel = update(next, structuredClone(input));
    next.revision++;
    if (channel) {
      const kind = providerKind(channel) ?? next.channels.find(c => c.id === channel)?.kind;
      ensure(!kind || !isCli(kind) || !maintenance.has(kind), "cli_busy", "busy");
    }
    if (channel && input.kind !== "channel.remove") {
      const b = next.bindings.find(x => x.id === channel);
      ensure(b);
      b.generation = next.revision;
    }
    validate(next, instanceId);
    const active = channel ? [...(live.get(channel) ?? [])] : [];
    ensure(!active.length || input.kind === "account.select", "channel_busy", "busy");
    saving = true;
    const release = deferred<void>();
    gate = channel ? { channel, opened: release.promise } : null;
    try {
      if (input.kind === "account.select" && input.drain === "cancel") for (const w of active) w.stop.abort();
      if (active.length) await Promise.all(active.map(l => l.finished));
      files.save(JSON.stringify(next));
      value = next;
      for (const scope of verified) if (!value.accounts.some(a => a.scope === scope)) verified.delete(scope);
      return view();
    } finally {
      saving = false;
      gate = null;
      release.resolve();
    }
  }
  function route(pick: ModelPick) {
    const provider = pick.provider;
    const b = slot(provider);
    const channel = value.channels.find(c => c.id === provider);
    const entry = value.accounts.find(a => a.profile.channel === provider && a.profile.id === b.current);
    ensure(channel && entry, "account_unavailable", "unavailable");
    const { sent, capabilities } = solve(channel, pick);
    const proxy = fixedEgress(provider, entry.profile, value.proxies);
    return { channel, generation: b.generation, entry, proxy, sent, capabilities };
  }
  function inspect(pick: ModelPick) {
    ensure(!barrier(pick.provider), "account_switching", "busy");
    return route(pick);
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
  function acquire(pick: ModelPick) {
    const route = inspect(pick);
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
    ensure(!anonymous || input.secret === undefined, "mixed_auth");
    let secret = input.secret === undefined ? null : text(input.secret, 8192);
    let proxy = proxyUrl(input.proxyId);
    ensure(!isCli(channelKind) && (channelId !== undefined || accountId === undefined));
    let hold: ReturnType<typeof lease> | undefined;
    if (channelId !== undefined) {
      const key = name(channelId);
      const b = slot(key);
      const channel = value.channels.find(c => c.id === key);
      // Do not compare only hosts or normalized paths. No borrowed key may change protocol, resource or egress.
      ensure(channel && channel.kind === channelKind && channel.endpoint === input.endpoint, "immutable_channel", "conflict");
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
    function publish(scope: string, loggedIn: boolean, models?: readonly ModelDefinition[]) {
      ensure(maintenance.get(kind) === done, "stale_cli", "conflict");
      const next = structuredClone(value);
      const account = next.accounts.find(a => a.scope === scope);
      ensure(account && providerKind(account.profile.channel) === kind, "stale_account", "conflict");
      if (models?.length && loggedIn) {
        ensure(!saving, "switch_pending", "busy");
        const binding = next.bindings.find(b => b.id === account.profile.channel);
        const channel = next.channels.find(c => c.id === account.profile.channel);
        ensure(binding && channel);
        // Probing another profile must not change the active account's capabilities.
        account.catalog = models;
        next.revision++;
        if (binding.current === account.profile.id) {
          binding.generation = next.revision;
          replace(next.channels, { ...channel, models }, c => c.id === channel.id);
        }
        validate(next, instanceId);
        files.save(JSON.stringify(next));
        value = next;
      }
      if (loggedIn) verified.add(scope); else verified.delete(scope);
    }
    function release() {
      if (maintenance.get(kind) === done) maintenance.delete(kind);
      done.resolve();
    }
    return { publish, release };
  }
  // Checking a proposed role is not a new execution. Do not expose the underlying
  // credential or permit a new lease via this projection while the old account drains.
  const roleCapabilities = (pick: ModelPick) => route(pick).capabilities;
  return Object.freeze({ view, change, acquire, inspect, roleCapabilities, barrier, discovery, proxyUrl, cliAccount, reserve, lookup: (ref: Pick<ModelPick, "provider" | "model">) =>
    lookup(createCatalog(value.channels).get(ref.provider), ref) });
}
export type AccountLease = ReturnType<ReturnType<typeof createAccounts>["acquire"]>;
