import { canonicalToolsHash } from "./bridge-lease.ts";
import { createHash } from "node:crypto";
import { isCli } from "./catalog.ts";
import type { AdapterIO, CliSessionStore, ModelContext, RunContext } from "./protocol.ts";
import type { LoginArea } from "./settings.ts";

const MAX_SESSIONS = 64;
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

function identity(ctx: ModelContext, io: Pick<AdapterIO, "account" | "system" | "tools">) {
  if (ctx.oneShot || !ctx.threadKey || !ctx.companyId || !ctx.roleId || !ctx.toolWhitelist) return;
  const { channel, entry, generation } = io.account;
  const { model, thinking, fast } = ctx.modelRoute.sent;
  return {
    prefix: [ctx.companyId, ctx.roleId, ctx.threadKey, channel.id, entry.scope, generation, model, thinking ?? "", fast ? "1" : "0"],
    suffix: [sha256(io.system), sha256(ctx.toolWhitelist.join(",")), canonicalToolsHash(io.tools ?? [])],
  };
}

export function cliSessionKey(ctx: ModelContext, io: AdapterIO): string | undefined {
  const parts = io.cliSession && identity(ctx, io);
  if (parts) return sha256(JSON.stringify([...parts.prefix, ctx.workspaceRoot, ...parts.suffix]));
}

type Entry = { threadScope: string; channelId: string; area: LoginArea; busy: boolean; revoked: boolean; retire?: true; id?: string };
type ThreadContext = Pick<RunContext, "companyId" | "roleId" | "threadKey" | "missionId" | "target">;
function threadIdentity(ctx: ThreadContext) {
  const { companyId, roleId, missionId, target, threadKey } = ctx;
  if (!threadKey) return;
  // Revocation follows the ledger target, not the provider cache key or native session fingerprint.
  const targetScope = target.kind === "task" ? ["task", missionId, target.taskId]
    : target.kind === "mission" ? ["mission", missionId] : ["chat", threadKey];
  return JSON.stringify([companyId, roleId, targetScope]);
}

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
  function invalidateScope(threadScope: string, keepScope?: string) {
    for (const [key, row] of workspaces) if (row.threadScope === threadScope && key !== keepScope) remove(key, row);
  }
  function invalidateThread(ctx: ThreadContext) {
    const threadScope = threadIdentity(ctx);
    if (threadScope) invalidateScope(threadScope);
  }
  function lease(ctx: RunContext, io: AdapterIO) {
    const parts = identity(ctx, io);
    const threadScope = threadIdentity(ctx);
    const { channel, entry: account } = io.account;
    if (closed || !parts || !threadScope || !isCli(channel.kind)) return;
    const version = ctx.target.kind === "task" ? ctx.targetRev : null;
    const scope = sha256(JSON.stringify([threadScope, ...parts.prefix, ...parts.suffix, ctx.missionEpoch, version]));
    invalidateScope(threadScope, scope);
    let entry = workspaces.get(scope);
    if (entry?.busy) return;
    if (!entry) {
      if (workspaces.size >= MAX_SESSIONS) {
        const oldest = [...workspaces].find(([, row]) => !row.busy);
        if (!oldest) return;
        remove(...oldest);
      }
      entry = { threadScope, channelId: channel.id,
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
