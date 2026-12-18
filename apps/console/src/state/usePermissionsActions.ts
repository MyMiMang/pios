import { useLayoutEffect, useMemo, useRef, useSyncExternalStore } from "react";
import type { FullAccessState, Identity } from "@pios/contracts";
import { isConsoleApiError } from "../api/ipc-errors.ts";
import { permissionErrorText } from "../api/permissions-format.ts";
import type { ConsoleTransport, PermissionsTransport } from "../api/types.ts";

interface View {
  /** Only a verified read or write reply can change this value. */
  readonly full: FullAccessState | null;
  readonly busy: boolean;
  readonly reading: boolean;
  readonly unconfirmed: boolean;
  readonly error: string | null;
}

export interface PermissionsActions extends View {
  readonly refresh: () => Promise<void>;
  readonly handleChanged: (bootChanged?: boolean) => Promise<void>;
  readonly setFull: (enabled: boolean) => Promise<boolean>;
}

interface Effects {
  readonly showToast: (msg: string) => void;
  readonly onApplied?: (isCurrent: () => boolean) => Promise<unknown>;
}

interface Params extends Effects {
  readonly transport: ConsoleTransport | null;
  readonly identity?: Identity | null;
}

const initial: View = { full: null, busy: false, reading: false, unconfirmed: false, error: null };
const unknownWrite = "没有收到切换结果，完全权限的状态未确认。只会重新读取，不会重复提交。";
const unknownRead = "暂时读不到最新状态，完全权限是否开启还未确认。";
const denied = permissionErrorText("denied");

function createSession(api: PermissionsTransport | undefined, effects: () => Effects) {
  let view = initial;
  let active = false;
  let generation = 0;
  let readSeq = 0;
  let queued = false;
  let reconcile: "lost" | "conflict" | null = null;
  const listeners = new Set<() => void>();

  function update(patch: Partial<View>) {
    view = { ...view, ...patch };
    listeners.forEach(notify => notify());
  }

  // Ancillary tool settings are never a second vote on a committed permission change.
  async function refreshTools(rev: number) {
    const epoch = generation;
    const current = () => active && epoch === generation && view.full?.rev === rev;
    try {
      await effects().onApplied?.(current);
    } catch {
      if (current() && !view.unconfirmed) {
        const result = view.full?.enabled ? "已确认开启" : "已确认关回";
        effects().showToast(`完全权限${result}，但其他工具设置暂时没能刷新。`);
      }
    }
  }

  async function refresh(verifyWrite = false) {
    if (!active || !api) return;
    if (view.busy) {
      queued = true;
      return;
    }
    const epoch = generation;
    const seq = ++readSeq;
    update({ reading: true });
    let next: FullAccessState;
    try {
      next = await api.get();
    } catch (err) {
      if (!active || epoch !== generation || seq !== readSeq) return;
      const error = isConsoleApiError(err) && err.code === "denied" ? denied
        : reconcile === "lost" ? unknownWrite : unknownRead;
      update({ reading: false, unconfirmed: true, error });
      return;
    }
    if (!active || epoch !== generation) return;
    const prev = view.full;
    // Revision wins over response order. Equal revisions can refresh availability,
    // but only from the newest request, and can never flip the switch.
    if (seq !== readSeq && (view.unconfirmed || (prev && next.rev <= prev.rev))) return;
    if (prev && (next.rev < prev.rev || (next.rev === prev.rev && next.enabled !== prev.enabled))) {
      update({ reading: false, ...(view.unconfirmed ? { error: unknownRead } : {}) });
      return;
    }
    const reason = reconcile;
    const changed = prev !== null && prev.rev !== next.rev;
    // The first read after a timeout may have raced the original write. Don't
    // treat an unchanged snapshot as proof the write was rejected.
    if (reason === "lost" && verifyWrite && !changed) {
      update({ reading: false, error: unknownWrite });
      return;
    }
    reconcile = null;
    const status = next.enabled ? "已开启" : "已关闭";
    const different = prev && next.enabled !== prev.enabled;
    const message = reason === "conflict"
      ? `完全权限刚刚有变动，已重新读取，目前${status}。${different ? "" : "请核对后再试一次。"}`
      : reason === "lost" ? `已重新读取，完全权限目前${status}。没有重复提交。` : null;
    update({
      full: next, reading: seq !== readSeq, unconfirmed: false,
      error: reason ? (different ? null : message) : (view.unconfirmed || changed ? null : view.error),
    });
    if (message) effects().showToast(message);
    if (changed) void refreshTools(next.rev);
  }

  async function setFull(enabled: boolean): Promise<boolean> {
    const prev = view.full;
    if (!active || !api || !prev || view.busy || view.unconfirmed || enabled === prev.enabled) return false;
    // Invalidate pre-write reads, including reads still in flight when the user clicked.
    const epoch = ++generation;
    queued = view.reading;
    update({ busy: true, reading: false, error: null });
    let saved: FullAccessState;
    try {
      saved = await api.set(enabled, prev.rev);
      if (saved.enabled !== enabled || saved.rev <= prev.rev) throw new Error();
    } catch (err) {
      if (!active || epoch !== generation) return false;
      const code = isConsoleApiError(err) ? err.code : null;
      let error: string;
      if (code === "conflict" || code === "stale_version") {
        reconcile = "conflict";
        error = "完全权限刚刚有变动，正在重新读取。";
      } else if (code === "denied" || code === "bad_request" || code === "busy") {
        error = permissionErrorText(code);
      } else {
        reconcile = "lost";
        error = unknownWrite;
      }
      update({ busy: false, unconfirmed: reconcile !== null, error });
      effects().showToast(error);
      if (reconcile || queued) await refresh(true);
      return false;
    }
    if (!active || epoch !== generation) return false;
    update({ full: saved, busy: false });
    effects().showToast(saved.enabled
      ? "完全权限已开启。对外发送和向你提问，仍会先问你。"
      : "已关回，各项开关恢复到开启前的样子。");
    if (queued) void refresh();
    void refreshTools(saved.rev);
    return true;
  }

  function handleChanged(bootChanged = false) {
    if (active && bootChanged) {
      generation++;
      if (view.busy) reconcile = "lost";
      update({ busy: false, unconfirmed: true, error: reconcile === "lost" ? unknownWrite : unknownRead });
    }
    return refresh();
  }

  return {
    subscribe(notify: () => void) {
      listeners.add(notify);
      return () => { listeners.delete(notify); };
    },
    snapshot: () => view,
    start() {
      active = true;
      if (view.busy) {
        reconcile = "lost";
        update({ busy: false, unconfirmed: true, error: unknownWrite });
      }
      void refresh(reconcile === "lost");
      return () => {
        active = false;
        generation++;
      };
    },
    refresh: () => refresh(), handleChanged, setFull,
  };
}

export function usePermissionsActions(params: Params): PermissionsActions {
  const { transport, identity } = params;
  const effects = useRef<Effects>(params);
  useLayoutEffect(() => { effects.current = params; }, [params]);
  const api = transport?.permissions;
  const session = useMemo(
    () => createSession(api, () => effects.current),
    [transport, api, identity?.instanceId, identity?.bootId],
  );
  const view = useSyncExternalStore(session.subscribe, session.snapshot);
  useLayoutEffect(() => session.start(), [session]);
  return { ...view, refresh: session.refresh, handleChanged: session.handleChanged, setFull: session.setFull };
}
