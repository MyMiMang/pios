import { useCallback, useEffect, useRef, useState } from "react";
import type { HindsightPatch, HindsightStatus } from "@pios/contracts";
import { applyPatchOptimistically, hindsightIsBusy } from "../api/hindsight-format.ts";
import { isConsoleApiError } from "../api/ipc-errors.ts";
import type { ConsoleTransport } from "../api/types.ts";

export interface HindsightActions {
  readonly status: HindsightStatus | null;
  /** True once a status read failed and nothing has been loaded yet. */
  readonly loadFailed: boolean;
  readonly busyKey: string | null;
  /** Plain-words reason the last command was refused (cleared by the next command). */
  readonly actionError: string | null;
  readonly refresh: () => Promise<void>;
  readonly handleChanged: () => Promise<void>;
  readonly configure: (patch: HindsightPatch) => Promise<boolean>;
  readonly install: () => Promise<boolean>;
  readonly cancel: () => Promise<boolean>;
  readonly start: () => Promise<boolean>;
  readonly stop: () => Promise<boolean>;
  readonly rebuild: () => Promise<boolean>;
}

interface Params {
  readonly transport: ConsoleTransport | null;
  readonly showToast: (msg: string) => void;
}

type Simple = "install" | "cancel" | "start" | "stop" | "rebuild";

const POLL_MS = 900;

export function useHindsightActions({ transport, showToast }: Params): HindsightActions {
  const [status, setStatus] = useState<HindsightStatus | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const statusRef = useRef<HindsightStatus | null>(null);
  const inflight = useRef(0);
  const api = transport?.hindsight ?? null;

  const apply = useCallback((next: HindsightStatus | null) => {
    statusRef.current = next;
    setStatus(next);
  }, []);

  const refresh = useCallback(async () => {
    if (!api) return;
    try {
      const next = await api.status();
      // A settings change in flight owns the screen; its own answer will land right after.
      if (inflight.current === 0) apply(next);
      setLoadFailed(false);
    } catch {
      if (statusRef.current === null) setLoadFailed(true);
    }
  }, [api, apply]);

  useEffect(() => {
    apply(null);
    setLoadFailed(false);
    setActionError(null);
  }, [api, apply]);

  const running = hindsightIsBusy(status);
  useEffect(() => {
    if (!api || !running) return;
    const timer = window.setInterval(() => { void refresh(); }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [api, running, refresh]);

  const reason = (err: unknown, fallback: string): string => (isConsoleApiError(err) ? err.userMessage : fallback);

  const configure = useCallback(async (patch: HindsightPatch): Promise<boolean> => {
    const prev = statusRef.current;
    if (!api || !prev) return false;
    setActionError(null);
    inflight.current += 1;
    setBusyKey("configure");
    apply(applyPatchOptimistically(prev, patch));
    try {
      apply(await api.configure(patch));
      return true;
    } catch (err) {
      apply(prev);
      const text = `${reason(err, "保存设置失败")}已恢复为原来的设置。`;
      setActionError(text);
      showToast(text);
      return false;
    } finally {
      inflight.current -= 1;
      setBusyKey(null);
    }
  }, [api, apply, showToast]);

  const run = useCallback(async (kind: Simple, okMsg?: string): Promise<boolean> => {
    if (!api) return false;
    setActionError(null);
    setBusyKey(kind);
    try {
      apply(await api[kind]());
      if (okMsg) showToast(okMsg);
      return true;
    } catch (err) {
      const text = reason(err, "操作没有成功，请稍后再试。");
      setActionError(text);
      showToast(text);
      await refresh();
      return false;
    } finally {
      setBusyKey(null);
    }
  }, [api, apply, refresh, showToast]);

  return {
    status,
    loadFailed,
    busyKey,
    actionError,
    refresh,
    handleChanged: refresh,
    configure,
    install: () => run("install"),
    cancel: () => run("cancel", "已取消安装"),
    start: () => run("start"),
    stop: () => run("stop", "已停止，记忆暂时用本机检索"),
    rebuild: () => run("rebuild", "已开始重新整理索引，你的记忆不会丢"),
  };
}
