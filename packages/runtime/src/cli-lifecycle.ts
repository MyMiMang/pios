import {
  CLI_KINDS, isCliKind, type CliAccountStatus, type CliChannelKind, type CliChannelStatus, type CliCommand,
  type CliStatus, type ErrorCode, type InstallProgress, type ProbeResult,
} from "../../contracts/src/index.ts";
import { login, probe } from "./cli-probe.ts";
import { ensure, frozen, name, RuntimeError } from "./guard.ts";
import type { createAccounts, ManagedDownload, RuntimeFiles } from "./settings.ts";
import type { TerminalAuth } from "./terminal-auth.ts";
import { getResource } from "./transport.ts";

type Accounts = ReturnType<typeof createAccounts>;
type Target = ReturnType<Accounts["cliAccount"]>;
type Reservation = ReturnType<Accounts["reserve"]>;
type Job = {
  op: NonNullable<CliChannelStatus["operation"]>; target: Target | null; stop: AbortController;
  done: Promise<void>; failure: ErrorCode | null;
};
const empty: CliAccountStatus = Object.freeze({
  state: "unknown", loggedIn: false, lastCheckedAt: null, modelCount: 0, models: [], error: null,
});
function failure(input: unknown, fallback: ErrorCode): ErrorCode {
  if (input instanceof RuntimeError) {
    if (input.reason.includes("proxy")) return "proxy_unavailable";
    if (input.code !== "bad_request" && input.code !== "unavailable") return input.code;
  }
  if (input instanceof Error) {
    switch (input.message) {
      case "unsafe_archive": case "integrity_mismatch": case "integrity_error":
      case "not_installed": case "unsupported_platform":
        return input.message;
    }
  }
  return fallback;
}
function downloader(proxy: string | null, signal: AbortSignal): ManagedDownload {
  return (url, consume) => getResource(url, proxy, { Accept: "application/octet-stream" }, signal, 600_000,
    async (response, active) => {
      const size = response.headers["content-length"];
      try { await consume(response, size === undefined ? null : Number(size), active); }
      catch (error) {
        if (error instanceof Error && error.message === "integrity_mismatch")
          throw new RuntimeError("integrity_mismatch", "integrity_mismatch");
        throw error;
      }
    });
}

/** Ephemeral operations are per binary; credentials and catalogs are per immutable profile scope. */
export function createCliLifecycle(accounts: Accounts, files: RuntimeFiles, terminal?: TerminalAuth) {
  const jobs = new Map<CliChannelKind, Job>();
  const progress = new Map<CliChannelKind, InstallProgress>();
  const errors = new Map<CliChannelKind, ErrorCode>();
  const states = new Map<string, CliAccountStatus>();
  const watchers = new Set<(k: CliChannelKind) => void>();
  let closed = false;
  function onChange(watch: (k: CliChannelKind) => void) {
    watchers.add(watch);
    return () => watchers.delete(watch);
  }
  function notify(kind: CliChannelKind) {
    for (const watch of watchers) {
      try { watch(kind); } catch { /* Observers cannot interfere with a profile lease. */ }
    }
  }
  function status(): CliStatus {
    const view = accounts.view();
    const scopes = new Set(view.accounts.map(a => a.profileRef));
    for (const key of states.keys()) if (!scopes.has(key)) states.delete(key);
    const installed = {} as Record<CliChannelKind, CliChannelStatus>;
    for (const kind of CLI_KINDS) {
      const job = jobs.get(kind);
      let info: ReturnType<typeof files.managed.describe>, error = errors.get(kind) ?? null;
      try { info = files.managed.describe(kind); }
      catch {
        info = { installed: false, version: null, availableVersion: null };
        error = "integrity_error";
      }
      const entries: Record<string, CliAccountStatus> = {};
      for (const profile of view.accounts) {
        if (!view.channels.some(c => c.id === profile.channel && c.kind === kind)) continue;
        const key = profile.channel + ":" + profile.id;
        const last = states.get(profile.profileRef) ?? empty;
        try {
          entries[key] = kind === "codex"
            ? { ...last, credentialsPresent: files.managed.credentials(profile.profileRef) } : last;
        } catch { entries[key] = { ...empty, state: "error", error: "integrity_error" }; }
      }
      installed[kind] = {
        ...info, operation: job?.op ?? null, channel: job?.target?.channel ?? null,
        accountId: job?.target?.accountId ?? null, progress: progress.get(kind) ?? null, error, accounts: entries,
      };
    }
    return frozen(installed);
  }

  function begin(kind: CliChannelKind, op: Job["op"], target: Target | null,
    operation: (lease: Reservation, signal: AbortSignal) => Promise<void>, parent?: AbortSignal) {
    const lease = accounts.reserve(kind);
    const stop = new AbortController();
    const job: Job = { op, target, stop, done: Promise.resolve(), failure: null };
    const signal = parent ? AbortSignal.any([parent, stop.signal]) : stop.signal;
    jobs.set(kind, job);
    errors.delete(kind);
    if (op === "install") progress.set(kind, { phase: "downloading", downloadedBytes: 0, totalBytes: null });
    else progress.delete(kind);
    if (target) {
      const prev = states.get(target.scope) ?? empty;
      states.set(target.scope, { ...prev, state: op === "login" ? "logging_in" : "probing", error: null });
    }
    job.done = Promise.resolve().then(async () => {
      signal.throwIfAborted();
      await operation(lease, signal);
      if (op === "install") progress.set(kind, { ...progress.get(kind)!, phase: "ready" });
    }).catch((error: unknown) => {
      const code = signal.aborted ? "cancelled" :
        failure(error, op === "install" ? "unavailable" : op === "login" ? "login_failed" : "probe_failed");
      errors.set(kind, code);
      job.failure = code;
      if (op === "install") progress.set(kind, { ...progress.get(kind)!, phase: "error" });
      if (target) {
        lease.publish(target.scope, null); // Failure is not proof of logout.
        states.set(target.scope, { ...empty, state: "error", error: code, lastCheckedAt: Date.now() });
      }
    }).finally(() => {
      lease.release();
      jobs.delete(kind);
      notify(kind);
    });
    notify(kind);
    return job;
  }

  function install(kind: CliChannelKind, proxyId?: string | null) {
    ensure(isCliKind(kind), "unknown_cli");
    const url = accounts.proxyUrl(proxyId);
    ensure(files.managed.describe(kind).availableVersion, "unsupported_platform", "unsupported_platform");
    begin(kind, "install", null, async (_lease, signal) => {
      let last = 0;
      await files.managed.install(kind, downloader(url, signal), signal, update => {
        const before = progress.get(kind);
        progress.set(kind, update);
        if (before?.phase !== update.phase || performance.now() - last >= 150) {
          last = performance.now();
          notify(kind);
        }
      });
    });
    return status();
  }
  async function cancel(kind: CliChannelKind, id?: string, loginTarget?: Target) {
    ensure(isCliKind(kind), "unknown_cli");
    const job = jobs.get(kind);
    ensure(job && (id === undefined || job.target?.accountId === name(id)) &&
      (!loginTarget || (job.op === "login" && job.target?.scope === loginTarget.scope)), "wrong_job", "conflict");
    job.stop.abort();
    await job.done;
    return status();
  }

  async function refresh(target: Target, lease: Reservation, signal: AbortSignal, sync: boolean) {
    const found = await probe(files, target, signal);
    signal.throwIfAborted();
    const { models, loggedIn } = found;
    lease.publish(target.scope, loggedIn, sync ? models : undefined);
    const error = !loggedIn ? "login_required" : !models.length ? "model_unavailable" : null;
    // A successful probe can report an unsigned account or an empty menu. Neither is a CLI failure.
    states.set(target.scope, { loggedIn, state: loggedIn ? "logged_in" : "logged_out", models, error,
      lastCheckedAt: Date.now(), modelCount: models.length });
  }
  async function logout(target: Target, parent?: AbortSignal) {
    const { kind, scope } = target;
    const job = begin(kind, "probe", target, async (lease, signal) => {
      // Never run a vendor-wide logout. Erase only the sealed private scope, then independently check
      // a fresh empty profile. A catalog still visible before authentication is not proof of login.
      files.managed.clear(kind, scope);
      lease.publish(scope, false);
      if (files.managed.describe(kind).installed) {
        try {
          const found = await probe(files, target, signal);
          ensure(!found.loggedIn, "unexpected_login", "conflict");
        } finally { files.managed.clear(kind, scope); }
      }
      signal.throwIfAborted();
      states.set(scope, { ...empty, state: "logged_out", lastCheckedAt: Date.now() });
    }, parent);
    await job.done;
    if (job.failure) throw new RuntimeError(job.failure, job.failure);
    return status();
  }

  async function execute(c: CliCommand, parent?: AbortSignal): Promise<CliStatus | ProbeResult> {
    ensure(!closed, "runtime_closed", "unavailable");
    parent?.throwIfAborted();
    switch (c.kind) {
      case "cli.status": return status();
      case "cli.install": return install(c.channelKind, c.proxyId);
      case "cli.cancel": return cancel(c.channelKind, c.accountId);
      case "cli.login.cancel": {
        const target = accounts.cliAccount(c);
        return cancel(target.kind, c.accountId, target);
      }
      case "cli.logout": return logout(accounts.cliAccount(c), parent);
      case "cli.probe": case "cli.login.start": {
        const target = accounts.cliAccount(c);
        const { kind } = target;
        ensure(!jobs.has(kind), "cli_busy", "busy");
        ensure(files.managed.describe(kind).installed, "not_installed", "not_installed");
        if (c.kind === "cli.probe") {
          ensure(c.syncChannel === undefined || typeof c.syncChannel === "boolean");
          const sync = c.syncChannel !== false;
          const job = begin(kind, "probe", target, (lease, signal) => refresh(target, lease, signal, sync), parent);
          await job.done;
          if (job.failure) throw new RuntimeError(job.failure, job.failure);
          return { status: status(), runtimeView: accounts.view() };
        }
        // The short IPC acknowledgment is not the lifetime of this operation.
        begin(kind, "login", target, async (lease, signal) => {
          const deadline = AbortSignal.any([signal, AbortSignal.timeout(600_000)]);
          await login(files, target, deadline, terminal);
          signal.throwIfAborted();
          states.set(target.scope, { ...empty, state: "probing" });
          notify(kind);
          await refresh(target, lease, signal, true);
        });
        return status();
      }
    }
  }
  async function close() {
    closed = true;
    const pending = [...jobs.values()];
    for (const job of pending) job.stop.abort();
    await Promise.allSettled(pending.map(job => job.done));
    watchers.clear();
  }
  return Object.freeze({ execute, status, onChange, close });
}
