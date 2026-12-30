import { useCallback, useEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { DesktopRuntimeStatusView, DesktopStatus, Identity } from "@pios/contracts";
import { desktopError, validDesktopStatus, validRegistryPrefix } from "../api/desktop-format.ts";
import { ConsoleApiError, isConsoleApiError } from "../api/ipc-errors.ts";
import type { ConsoleTransport, DesktopAction, DesktopTransport } from "../api/types.ts";

export type DesktopRuntimeBusy = "refresh" | "install" | "cancel" | "open";

type Snapshot = {
  readonly status: DesktopStatus | null;
  readonly pending: DesktopAction["kind"] | null;
  readonly uncertain: boolean;
  readonly error: string;
  readonly screen: number;
};

const INITIAL: Snapshot = { status: null, pending: null, uncertain: false, error: "", screen: 0 };
const UNKNOWN = "结果还没确认，正在重新读取状态。不会重复执行。";

async function bounded<T>(task: Promise<T>, ms: number, onLate?: () => void): Promise<T> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      task,
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => {
          // The first reconciliation can precede a slow write. Its late reply
          // is only a prompt to read again, never a reason to replay the write.
          if (onLate) void task.then(onLate, onLate);
          reject(new ConsoleApiError("request_timeout"));
        }, ms);
      }),
    ]);
  } finally {
    clearTimeout(timeout);
  }
}

// One state owner per host boot. Pushes/polls queue one trailing cache read, not another write.
export function createDesktopSession(
  api: DesktopTransport | undefined,
  onAvailability: () => Promise<void>,
  allowAutoCheck = true,
) {
  let snapshot = INITIAL;
  let epoch = 0;
  let active = false;
  let reading = false;
  let queued = false;
  let autoChecked = false;
  const listeners = new Set<() => void>();
  const publish = (patch: Partial<Snapshot>) => {
    snapshot = { ...snapshot, ...patch };
    listeners.forEach(notify => notify());
  };

  function accept(next: DesktopStatus) {
    const { status, uncertain, error, screen } = snapshot;
    const changed = status?.state !== next.state;
    const invalidate = changed || status?.takenOver !== next.takenOver;
    publish({ status: next, pending: null, uncertain: false, screen: screen + Number(invalidate),
      error: uncertain ? "已重新读取，请以当前状态为准。" : error });
    if (changed && (status || next.state !== "unchecked")) void onAvailability().catch(() => {});
  }

  const runSilentAutoCheck = async (own: number) => {
    if (!active || !api || own !== epoch) return;
    try {
      const checked = await bounded(api.execute({ kind: "desktop.status", check: true }), 8000);
      if (!active || own !== epoch || snapshot.pending) return;
      if (validDesktopStatus(checked)) accept(checked);
    } catch {
      // Silent auto-check never surfaces an error banner or blocks manual inspection.
    }
  };

  const refresh = async () => {
    if (!active || !api) return;
    if (reading || snapshot.pending) { queued = true; return; }
    const own = epoch;
    reading = true;
    queued = false;
    let triggerAutoCheck = false;
    try {
      const value = await bounded(api.execute({ kind: "desktop.status" }), 8000);
      if (!active || own !== epoch) return;
      if (!validDesktopStatus(value)) throw new ConsoleApiError("identity_mismatch");
      accept(value);
      if (allowAutoCheck && !autoChecked && value.state === "unchecked"
        && !value.operation && !value.error && !snapshot.error) {
        autoChecked = true;
        triggerAutoCheck = true;
      }
    } catch {
      if (!active || own !== epoch) return;
      publish({ uncertain: true, screen: snapshot.screen + 1,
        error: "还没确认当前状态，请重新读取。不会重复执行操作。" });
    } finally {
      if (active && own === epoch) {
        reading = false;
        if (queued) void refresh();
        else if (triggerAutoCheck) void runSilentAutoCheck(own);
      }
    }
  };

  async function run(command: DesktopAction) {
    const { status, pending, uncertain } = snapshot;
    if (!active || !api || pending || uncertain) return;
    if (status?.operation && !(command.kind === "desktop.cancel" && status.operation === "prepare")) return;
    if (command.kind === "desktop.control"
      && (status?.state !== "running" || command.takenOver === status.takenOver)) return;
    if (command.kind === "desktop.prepare" && !validRegistryPrefix(command.mirror ?? "")) return;
    const own = ++epoch; // invalidate pre-write reads
    reading = false;
    publish({ pending: command.kind, error: "" });
    try {
      const result = await bounded(api.execute(command), command.kind === "desktop.control" ? 65000 : 45000, () => {
        if (active && own === epoch) void refresh();
      });
      if (!active || own !== epoch) return;
      if (!validDesktopStatus(result) || (command.kind === "desktop.control"
        && (result.state !== "running" || result.takenOver !== command.takenOver))) {
        throw new ConsoleApiError("identity_mismatch");
      }
      accept(result);
    } catch (err) {
      if (!active || own !== epoch) return;
      const code = isConsoleApiError(err) ? err.code : "transport_error";
      const unknown = ["transport_error", "request_timeout", "identity_mismatch", "transport_failed"].includes(code);
      publish({ pending: null, uncertain: unknown, screen: snapshot.screen + Number(unknown),
        error: unknown ? UNKNOWN : desktopError(code) });
      queued = true;
    }
    if (queued && active && own === epoch) await refresh();
  }

  function invalidate() {
    ++epoch;
    queued = false;
    reading = false;
  }

  return {
    subscribe(notify: () => void) { listeners.add(notify); return () => { listeners.delete(notify); }; },
    read: () => snapshot,
    mount() {
      active = true;
      if (api) void refresh();
      else publish({ error: "当前版本还不能管理助理电脑。", uncertain: true });
      return () => { active = false; invalidate(); };
    },
    handleChanged(boot = false) {
      if (boot && active) {
        autoChecked = false;
        invalidate();
        publish({ ...INITIAL, screen: snapshot.screen + 1 });
      }
      return refresh();
    },
    async view() {
      if (!api || !active || snapshot.uncertain || snapshot.pending || snapshot.status?.state !== "running"
        || snapshot.status.operation) throw new ConsoleApiError("unavailable");
      const generation = snapshot.screen;
      const ticket = await bounded(api.view(), 7000);
      if (!active || generation !== snapshot.screen || snapshot.status?.takenOver !== ticket.takenOver) {
        if (active && generation === snapshot.screen) void refresh();
        throw new ConsoleApiError("conflict");
      }
      return ticket;
    },
    run, refresh,
  };
}

function formatRuntimeErr(err: unknown, fallback: string): string {
  return isConsoleApiError(err) ? err.userMessage : fallback;
}

export function useDesktopActions(transport: ConsoleTransport | null, identity: Identity | null,
  onAvailability: () => Promise<void>) {
  const api = transport?.desktop;
  const allowAutoCheck = Boolean(transport && transport.mode !== "demo");
  const [autoStart, setAutoStartState] = useState(false);
  const [autoStartBusy, setAutoStartBusy] = useState(false);
  const [runtimeSetup, setRuntimeSetup] = useState<DesktopRuntimeStatusView | null>(null);
  const [runtimeBusy, setRuntimeBusy] = useState<DesktopRuntimeBusy | null>(null);
  const [runtimeError, setRuntimeError] = useState("");
  const session = useMemo(() => createDesktopSession(api, onAvailability, allowAutoCheck),
    [transport, api, allowAutoCheck, identity?.instanceId, identity?.bootId, onAvailability]);
  const snapshot = useSyncExternalStore(session.subscribe, session.read);
  useLayoutEffect(session.mount, [session]);
  const operation = snapshot.status?.operation;
  useEffect(() => {
    if (!operation || snapshot.uncertain) return;
    const timer = setInterval(() => void session.refresh(), 600);
    return () => clearInterval(timer);
  }, [session, operation, snapshot.uncertain]);
  useEffect(() => {
    let cancelled = false;
    if (!api?.getAutoStart) {
      setAutoStartState(false);
      return;
    }
    void api.getAutoStart().then(res => {
      if (!cancelled) setAutoStartState(Boolean(res.enabled));
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [api, identity?.instanceId, identity?.bootId]);
  const desktopState = snapshot.status?.state ?? null;
  const needsRuntimeSetup = desktopState === "runtime_missing"
    || desktopState === "daemon_unavailable"
    || runtimeSetup?.state === "installing";
  useEffect(() => {
    if (!api?.runtimeStatus) {
      setRuntimeSetup(null);
      setRuntimeError("");
      return;
    }
    if (!needsRuntimeSetup) return;
    let cancelled = false;
    void api.runtimeStatus()
      .then(next => { if (!cancelled) setRuntimeSetup(next); })
      .catch(() => { if (!cancelled) setRuntimeSetup(null); });
    return () => { cancelled = true; };
  }, [api, identity?.instanceId, identity?.bootId, desktopState, needsRuntimeSetup]);
  const pollingRuntime = Boolean(
    api?.runtimeStatus
    && runtimeSetup?.state === "installing"
    && (runtimeSetup.installPhase === "downloading" || runtimeSetup.installPhase === "launching"),
  );
  useEffect(() => {
    if (!api?.runtimeStatus || !pollingRuntime) return;
    let cancelled = false;
    let inFlight = false;
    const timer = setInterval(() => {
      if (cancelled || inFlight) return;
      inFlight = true;
      void api.runtimeStatus!()
        .then(next => { if (!cancelled) setRuntimeSetup(next); })
        .catch(() => { /* Keep background progress polling quiet on transient errors. */ })
        .finally(() => { inFlight = false; });
    }, 600);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [api, pollingRuntime]);
  const refreshRuntimeSetup = useCallback(async (): Promise<DesktopRuntimeStatusView | null> => {
    if (!api?.runtimeStatus) {
      setRuntimeSetup(null);
      return null;
    }
    setRuntimeBusy(prev => prev ?? "refresh");
    try {
      const next = await api.runtimeStatus();
      setRuntimeSetup(next);
      setRuntimeError("");
      return next;
    } catch {
      setRuntimeSetup(null);
      return null;
    } finally {
      setRuntimeBusy(prev => (prev === "refresh" ? null : prev));
    }
  }, [api]);
  const installRuntime = useCallback(async (proxyId?: string | null): Promise<boolean> => {
    if (!api?.runtimeInstall) return false;
    setRuntimeBusy("install");
    setRuntimeError("");
    try {
      const next = await api.runtimeInstall(proxyId);
      setRuntimeSetup(next);
      return true;
    } catch (err) {
      setRuntimeError(formatRuntimeErr(err, "启动 Docker Desktop 安装失败，请检查网络或前往官网下载。"));
      return false;
    } finally {
      setRuntimeBusy(null);
    }
  }, [api]);
  const cancelRuntimeInstall = useCallback(async (): Promise<boolean> => {
    if (!api?.runtimeCancel) return false;
    setRuntimeBusy("cancel");
    setRuntimeError("");
    try {
      const next = await api.runtimeCancel();
      setRuntimeSetup(next);
      return true;
    } catch (err) {
      setRuntimeError(formatRuntimeErr(err, "取消下载失败，请稍后重试。"));
      return false;
    } finally {
      setRuntimeBusy(null);
    }
  }, [api]);
  const openRuntimeApp = useCallback(async (): Promise<boolean> => {
    if (!api?.runtimeOpen) return false;
    setRuntimeBusy("open");
    setRuntimeError("");
    try {
      const next = await api.runtimeOpen();
      setRuntimeSetup(next);
      return true;
    } catch (err) {
      setRuntimeError(formatRuntimeErr(err, "未能打开容器客户端，请手动启动后点击「重新检查」。"));
      return false;
    } finally {
      setRuntimeBusy(null);
    }
  }, [api]);
  const setAutoStart = useCallback(async (enabled: boolean) => {
    if (!api?.setAutoStart) return;
    setAutoStartBusy(true);
    setAutoStartState(enabled);
    try {
      const res = await api.setAutoStart(enabled);
      setAutoStartState(Boolean(res.enabled));
    } catch {
      try {
        const res = await api.getAutoStart?.();
        if (res) setAutoStartState(Boolean(res.enabled));
        else setAutoStartState(!enabled);
      } catch {
        setAutoStartState(!enabled);
      }
    } finally {
      setAutoStartBusy(false);
    }
  }, [api]);
  return {
    ...snapshot, run: session.run, refresh: session.refresh, handleChanged: session.handleChanged,
    view: session.view, demo: transport?.mode === "demo",
    autoStart,
    autoStartBusy,
    setAutoStart,
    runtimeSetup,
    runtimeBusy,
    runtimeError,
    refreshRuntimeSetup,
    installRuntime,
    cancelRuntimeInstall,
    openRuntimeApp,
    listFiles: api?.listFiles,
    pushFile: api?.pushFile,
    pullFile: api?.pullFile,
    removeFile: api?.removeFile,
  };
}

export type DesktopActions = ReturnType<typeof useDesktopActions>;
