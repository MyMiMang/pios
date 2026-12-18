import type { CliChannelKind, CliStatus, RuntimeView } from "@pios/contracts";
import { isCliChannelKind } from "./catalog.ts";
import { demoNetworkFailureActive } from "./demo-flags.ts";
import { demoModelsForCliKind, demoQuotaForCli } from "./demo-runtime.ts";
import { ConsoleApiError } from "./ipc-errors.ts";
import type { ConsoleProjection } from "./types.ts";

interface DemoStateAccess {
  readonly get: () => ConsoleProjection;
  readonly set: (next: ConsoleProjection) => void;
}

function demoIdentityForCli(kind: CliChannelKind): string | null {
  if (kind === "antigravity") return "demo-google@example.com";
  if (kind === "codex") return "demo-openai@example.com";
  if (kind === "claude-code") return "demo-claude@example.com";
  return null;
}

export function createDemoCliSim(access: DemoStateAccess) {
  const timers = new Map<CliChannelKind, number[]>();

  function clearKind(kind: CliChannelKind) {
    for (const id of timers.get(kind) ?? []) window.clearTimeout(id);
    timers.delete(kind);
  }

  function clearAll() {
    for (const k of timers.keys()) clearKind(k);
  }

  function schedule(kind: CliChannelKind, ms: number, fn: () => void) {
    const list = timers.get(kind) ?? [];
    list.push(window.setTimeout(fn, ms));
    timers.set(kind, list);
  }

  function findCliKind(rv: RuntimeView | null, channel: string): CliChannelKind {
    const ch = rv?.channels.find(c => c.id === channel);
    if (!ch || !isCliChannelKind(ch.kind)) throw new ConsoleApiError("not_found", "cli_manage");
    return ch.kind as CliChannelKind;
  }

  return {
    clearAll,
    getStatus(): CliStatus {
      const cli = access.get().cliStatus;
      if (!cli) throw new ConsoleApiError("unavailable", "cli_manage");
      return cli;
    },
    install(channelKind: CliChannelKind, proxyId?: string | null): CliStatus {
      const st = access.get();
      if (!st.cliStatus) throw new ConsoleApiError("unavailable", "cli_manage");
      const cur = st.cliStatus[channelKind];
      if (cur.operation) throw new ConsoleApiError("busy", "cli_manage");
      clearKind(channelKind);
      const total = 42_000_000;
      const patchKind = (patch: Partial<CliStatus[CliChannelKind]>) => {
        const latest = access.get();
        if (!latest.cliStatus) return;
        access.set({
          ...latest,
          cliStatus: { ...latest.cliStatus, [channelKind]: { ...latest.cliStatus[channelKind], ...patch } },
        });
      };
      patchKind({
        operation: "install",
        error: null,
        progress: { phase: "downloading", downloadedBytes: 12_600_000, totalBytes: total },
      });
      if (demoNetworkFailureActive() && !proxyId) {
        schedule(channelKind, 1200, () => {
          clearKind(channelKind);
          patchKind({ operation: null, channel: null, accountId: null, progress: null, error: "transport_failed" });
        });
        return access.get().cliStatus!;
      }
      schedule(channelKind, 900, () => patchKind({
        progress: { phase: "downloading", downloadedBytes: 31_500_000, totalBytes: total },
      }));
      schedule(channelKind, 1800, () => patchKind({
        progress: { phase: "verifying", downloadedBytes: total, totalBytes: total },
      }));
      schedule(channelKind, 2500, () => patchKind({
        progress: { phase: "extracting", downloadedBytes: total, totalBytes: total },
      }));
      schedule(channelKind, 3200, () => {
        clearKind(channelKind);
        patchKind({
          installed: true,
          version: cur.availableVersion ?? "1.19.5",
          operation: null,
          error: null,
          progress: { phase: "ready", downloadedBytes: total, totalBytes: total },
        });
      });
      return access.get().cliStatus!;
    },
    cancel(channelKind: CliChannelKind): CliStatus {
      const st = access.get();
      if (!st.cliStatus) throw new ConsoleApiError("unavailable", "cli_manage");
      const cur = st.cliStatus[channelKind];
      if (!cur.operation) throw new ConsoleApiError("conflict", "cli_manage");
      clearKind(channelKind);
      access.set({
        ...st,
        cliStatus: {
          ...st.cliStatus,
          [channelKind]: { ...cur, operation: null, channel: null, accountId: null, progress: null, error: "cancelled" },
        },
      });
      return access.get().cliStatus!;
    },
    startLogin(channel: string, accountId: string): CliStatus {
      const st = access.get();
      if (!st.cliStatus || !st.runtimeView) throw new ConsoleApiError("unavailable", "cli_manage");
      const kind = findCliKind(st.runtimeView, channel);
      const cur = st.cliStatus[kind];
      if (!cur.installed) throw new ConsoleApiError("not_installed", "cli_manage");
      if (cur.operation) throw new ConsoleApiError("busy", "cli_manage");
      clearKind(kind);
      const key = `${channel}:${accountId}`;
      const prev = cur.accounts[key];
      access.set({
        ...st,
        cliStatus: {
          ...st.cliStatus,
          [kind]: {
            ...cur,
            operation: "login",
            channel,
            accountId,
            error: null,
            accounts: {
              ...cur.accounts,
              [key]: {
                loggedIn: prev?.loggedIn ?? false,
                state: "logging_in",
                lastCheckedAt: prev?.lastCheckedAt ?? null,
                modelCount: prev?.modelCount ?? 0,
                error: null,
                identity: prev?.identity ?? null,
                quota: prev?.quota ?? null,
                models: prev?.models ?? [],
                ...(kind === "codex" ? { credentialsPresent: prev?.credentialsPresent ?? false } : {}),
              },
            },
          },
        },
      });
      schedule(kind, 4500, () => {
        const latest = access.get();
        if (!latest.cliStatus || !latest.runtimeView) return;
        const models = demoModelsForCliKind(kind);
        const identity = demoIdentityForCli(kind);
        const quota = demoQuotaForCli(kind);
        const isActive = latest.runtimeView.accounts.some(a => a.channel === channel && a.id === accountId && a.active);
        access.set({
          ...latest,
          runtimeView: {
            ...latest.runtimeView,
            revision: latest.runtimeView.revision + 1,
            accounts: latest.runtimeView.accounts.map(a =>
              a.channel === channel && a.id === accountId ? { ...a, configured: true, identity } : a,
            ),
            channels: isActive
              ? latest.runtimeView.channels.map(c => (c.id === channel ? { ...c, models } : c))
              : latest.runtimeView.channels,
          },
          cliStatus: {
            ...latest.cliStatus,
            [kind]: {
              ...latest.cliStatus[kind],
              operation: null, channel: null, accountId: null, error: null,
              accounts: {
                ...latest.cliStatus[kind].accounts,
                [key]: {
                  loggedIn: true, state: "logged_in", lastCheckedAt: Date.now(),
                  modelCount: models.length, error: null, identity, quota, models,
                  ...(kind === "codex" ? { credentialsPresent: true } : {}),
                },
              },
            },
          },
        });
      });
      return access.get().cliStatus!;
    },
    cancelLogin(channel: string, accountId: string): CliStatus {
      const st = access.get();
      if (!st.cliStatus) throw new ConsoleApiError("unavailable", "cli_manage");
      const kind = findCliKind(st.runtimeView, channel);
      const cur = st.cliStatus[kind];
      if (cur.operation !== "login" || cur.channel !== channel || cur.accountId !== accountId) {
        throw new ConsoleApiError("conflict", "cli_manage");
      }
      clearKind(kind);
      const key = `${channel}:${accountId}`;
      const prev = cur.accounts[key];
      access.set({
        ...st,
        cliStatus: {
          ...st.cliStatus,
          [kind]: {
            ...cur, operation: null, channel: null, accountId: null, error: "cancelled",
            accounts: {
              ...cur.accounts,
              [key]: {
                loggedIn: prev?.loggedIn ?? false,
                state: prev?.loggedIn ? "logged_in" : "logged_out",
                lastCheckedAt: Date.now(),
                modelCount: prev?.modelCount ?? 0,
                error: "cancelled",
                identity: prev?.identity ?? null,
                quota: prev?.quota ?? null,
                models: prev?.models ?? [],
              },
            },
          },
        },
      });
      return access.get().cliStatus!;
    },
    probe(channel: string, accountId: string, syncChannel = true) {
      const st = access.get();
      if (!st.cliStatus || !st.runtimeView) throw new ConsoleApiError("unavailable", "cli_manage");
      const kind = findCliKind(st.runtimeView, channel);
      const cur = st.cliStatus[kind];
      if (!cur.installed) throw new ConsoleApiError("not_installed", "cli_manage");
      if (cur.operation) throw new ConsoleApiError("busy", "cli_manage");
      const key = `${channel}:${accountId}`;
      const prev = cur.accounts[key];
      const now = Date.now();
      if (!prev?.loggedIn) {
        access.set({
          ...st,
          cliStatus: {
            ...st.cliStatus,
            [kind]: {
              ...cur, error: null,
              accounts: {
                ...cur.accounts,
                [key]: {
                  loggedIn: false, state: "logged_out", lastCheckedAt: now,
                  modelCount: 0, error: "login_required", identity: null, quota: null, models: [],
                },
              },
            },
          },
        });
        return { status: access.get().cliStatus!, projection: access.get() };
      }
      const models = demoModelsForCliKind(kind);
      const identity = prev.identity ?? demoIdentityForCli(kind);
      const quota = demoQuotaForCli(kind);
      const isActive = st.runtimeView.accounts.some(a => a.channel === channel && a.id === accountId && a.active);
      const nextAccounts = st.runtimeView.accounts.map(a =>
        a.channel === channel && a.id === accountId ? { ...a, identity } : a,
      );
      access.set({
        ...st,
        runtimeView: {
          ...st.runtimeView,
          revision: st.runtimeView.revision + 1,
          accounts: nextAccounts,
          channels: syncChannel && isActive
            ? st.runtimeView.channels.map(c => (c.id === channel ? { ...c, models } : c))
            : st.runtimeView.channels,
        },
        cliStatus: {
          ...st.cliStatus,
          [kind]: {
            ...cur, error: null,
            accounts: {
              ...cur.accounts,
              [key]: {
                loggedIn: true, state: "logged_in", lastCheckedAt: now,
                modelCount: models.length, error: null, identity, quota, models,
                ...(kind === "codex" ? { credentialsPresent: true } : {}),
              },
            },
          },
        },
      });
      return { status: access.get().cliStatus!, projection: access.get() };
    },
    logout(channel: string, accountId: string): CliStatus {
      const st = access.get();
      if (!st.cliStatus || !st.runtimeView) throw new ConsoleApiError("unavailable", "cli_manage");
      const kind = findCliKind(st.runtimeView, channel);
      const cur = st.cliStatus[kind];
      if (cur.operation) throw new ConsoleApiError("busy", "cli_manage");
      const key = `${channel}:${accountId}`;
      access.set({
        ...st,
        runtimeView: {
          ...st.runtimeView,
          revision: st.runtimeView.revision + 1,
          accounts: st.runtimeView.accounts.map(a =>
            a.channel === channel && a.id === accountId ? { ...a, configured: false, identity: null } : a,
          ),
        },
        cliStatus: {
          ...st.cliStatus,
          [kind]: {
            ...cur, error: null,
            accounts: {
              ...cur.accounts,
              [key]: {
                loggedIn: false, state: "logged_out", lastCheckedAt: Date.now(),
                modelCount: 0, error: null, identity: null, quota: null, models: [],
                ...(kind === "codex" ? { credentialsPresent: false } : {}),
              },
            },
          },
        },
      });
      return access.get().cliStatus!;
    },
  };
}
