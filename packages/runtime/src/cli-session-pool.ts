import { createHash } from "node:crypto";
import { isCli } from "./catalog.ts";
import type { AdapterIO, CliSessionStore, ModelContext, RunContext } from "./protocol.ts";
import type { LoginArea } from "./settings.ts";

const MAX_SESSIONS = 64;
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

function identity(ctx: ModelContext, io: Pick<AdapterIO, "account" | "system">) {
  if (ctx.oneShot || !ctx.threadKey || !ctx.companyId || !ctx.roleId || !ctx.toolWhitelist) return;
  const { channel, entry, generation } = io.account;
  const { model, thinking, fast } = ctx.modelRoute.sent;
  return {
    prefix: [ctx.companyId, ctx.roleId, ctx.threadKey, channel.id, entry.scope, generation, model, thinking ?? "", fast ? "1" : "0"],
    suffix: [sha256(io.system), sha256(ctx.toolWhitelist.join(","))],
  };
}

export function cliSessionKey(ctx: ModelContext, io: AdapterIO): string | undefined {
  const parts = io.cliSession && identity(ctx, io);
  if (parts) return sha256(JSON.stringify([...parts.prefix, ctx.workspaceRoot, ...parts.suffix]));
}

type Entry = { threadScope: string; channelId: string; area: LoginArea; busy: boolean; revoked: boolean; retire?: true; id?: string };
const threadIdentity = (companyId: string, roleId: string, threadKey: string) => JSON.stringify([companyId, roleId, threadKey]);

/** The native CLI has a private, stable cwd; PiOS tools still use the current attempt's own workspace. */
export function createCliSessionPool() {
  const workspaces = new Map<string, Entry>();
  let closed = false;
  function remove(key: string, entry: Entry) {
    if (workspaces.get(key) === entry) workspaces.delete(key);
    entry.revoked = true;
    delete entry.id;
    if (!entry.busy) entry.area.dispose();
  }
  function invalidateThread(companyId: string, roleId: string, threadKey: string | null | undefined, keepScope?: string) {
    if (!threadKey) return;
    const threadScope = threadIdentity(companyId, roleId, threadKey);
    for (const [key, row] of workspaces) if (row.threadScope === threadScope && key !== keepScope) remove(key, row);
  }
  function lease(ctx: RunContext, io: AdapterIO) {
    const parts = identity(ctx, io);
    const { channel, entry: account } = io.account;
    if (closed || !parts || !ctx.threadKey || !isCli(channel.kind)) return;
    // Never share a native cwd across different project targets, even within one role/mission.
    const scope = sha256(JSON.stringify([...parts.prefix, ...parts.suffix,
      ctx.target.kind === "task" ? ctx.target.taskId : ctx.target.kind, ctx.missionEpoch]));
    invalidateThread(ctx.companyId, ctx.roleId, ctx.threadKey, scope);
    let entry = workspaces.get(scope);
    if (entry?.busy) return;
    if (!entry) {
      if (workspaces.size >= MAX_SESSIONS) {
        const oldest = [...workspaces].find(([, row]) => !row.busy);
        if (!oldest) return;
        remove(...oldest);
      }
      entry = { threadScope: threadIdentity(ctx.companyId, ctx.roleId, ctx.threadKey), channelId: channel.id,
        area: io.files.managed.area(channel.kind, account.scope), busy: false, revoked: false };
    }
    const row = entry;
    row.busy = true;
    workspaces.delete(scope);
    workspaces.set(scope, row);
    const cwd = row.area.cwd;
    const key = sha256(JSON.stringify([...parts.prefix, cwd, ...parts.suffix]));
    let pending: string | undefined;
    let released = false;
    const usable = (candidate: string) => {
      if (candidate !== key || released || row.revoked) return false;
      ctx.abortSignal.throwIfAborted();
      io.account.assertCurrent();
      return true;
    };
    const store: CliSessionStore = Object.freeze({
      get: (candidate: string) => usable(candidate) ? row.id : undefined,
      set(candidate: string, id: string) { if (id && usable(candidate)) pending = id; },
      delete(candidate: string) { if (usable(candidate)) { delete row.id; pending = undefined; } },
    });
    return { cwd, store, release(success: boolean) {
      if (released) return;
      released = true;
      row.busy = false;
      if (!success || row.revoked || row.retire || !pending) remove(scope, row);
      else row.id = pending;
    } };
  }
  function clearChannel(channelId: string) {
    for (const [key, row] of workspaces) if (row.channelId === channelId) {
      if (!row.busy) remove(key, row);
      else { row.retire = true; workspaces.delete(key); }
    }
  }
  function close() {
    closed = true;
    for (const [key, row] of workspaces) remove(key, row);
  }
  return { lease, invalidateThread, clearChannel, close };
}
