import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { HindsightPatch, HindsightStatus } from "@pios/contracts";
import { applyPatchOptimistically, changesDestination, hindsightIsBusy } from "../api/hindsight-format.ts";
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
  readonly consolidate: () => Promise<boolean>;
}

interface Params {
  readonly transport: ConsoleTransport | null;
  readonly showToast: (msg: string) => void;
}

type Simple = "install" | "cancel" | "start" | "stop" | "rebuild" | "consolidate";

const POLL_MS = 900;

export function useHindsightActions({ transport, showToast }: Params): HindsightActions {
  const [status, setStatus] = useState<HindsightStatus | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const statusRef = useRef<HindsightStatus | null>(null);
  const sequence = useRef(0);
  const reading = useRef(false);
  const writing = useRef(false);
  const pending = useRef(false);
  const api = transport?.hindsight ?? null;

  const apply = useCallback((next: HindsightStatus | null) => {
    statusRef.current = next;
    setStatus(next);
  }, []);

  const refresh = useCallback(async function read(): Promise<void> {
    if (!api) return;
    if (writing.current || reading.current) { pending.current = true; return; }
    const ticket = ++sequence.current;
    reading.current = true;
    try {
      const next = await api.status();
      if (ticket !== sequence.current) return;
      apply(next);
      setLoadFailed(false);
    } catch {
      if (ticket !== sequence.current) return;
      if (statusRef.current === null) setLoadFailed(true);
      else setActionError("暂时读不到最新设置，仍显示上次读取的内容。");
    } finally {
      if (ticket === sequence.current) {
        reading.current = false;
        if (pending.current) {
          pending.current = false;
          void read();
        }
      }
    }
  }, [api, apply]);

  useLayoutEffect(() => {
    apply(null);
    reading.current = false;
    writing.current = false;
    pending.current = false;
    setBusyKey(null);
    setLoadFailed(false);
    setActionError(null);
    return () => { sequence.current += 1; };
  }, [api, apply]);

  const running = hindsightIsBusy(status);
  useEffect(() => {
    if (!api || !running) return;
    const timer = window.setInterval(() => { void refresh(); }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [api, running, refresh]);

  const reason = (err: unknown, fallback: string): string => (isConsoleApiError(err) ? err.userMessage : fallback);

  const write = useCallback(async (
    action: Simple | HindsightPatch, okMsg?: string,
  ): Promise<boolean> => {
    const prev = statusRef.current;
    if (!api || !prev || writing.current) return false;
    const ticket = ++sequence.current;
    writing.current = true;
    reading.current = false;
    setActionError(null);
    setBusyKey(typeof action === "string" ? action : "configure");
    if (typeof action !== "string") apply(applyPatchOptimistically(prev, action));
    try {
      const reply = typeof action === "string" ? await api[action]() : await api.configure(action);
      if (ticket !== sequence.current) return false;
      let next = reply;
      let warning: string | null = null;
      if (typeof action !== "string" && changesDestination(action)) {
        // One read after a sensitive save. Never infer hasRemoteKey from the submitted text.
        pending.current = false;
        try { next = await api.status(); }
        catch { warning = "暂时无法复核，先显示保存时返回的设置，请重新读取。"; }
        if (ticket !== sequence.current) return false;
        const cfg = next.config;
        if ((action.remoteKey !== undefined && cfg.hasRemoteKey !== (action.remoteKey !== ""))
          || (action.remoteUrl !== undefined && action.remoteUrl !== cfg.remoteUrl)
          || (action.mode !== undefined && action.mode !== cfg.mode)
          || reply.state === "error") {
          warning = "没有确认这次更改，请核对当前设置后再试。";
        }
      }
      apply(next);
      if (warning) {
        setActionError(warning);
        showToast(warning);
        return false;
      }
      const toastMsg = action === "consolidate" ? (next.detail.trim() || okMsg) : okMsg;
      if (toastMsg) showToast(toastMsg);
      return true;
    } catch (err) {
      if (ticket !== sequence.current) return false;
      apply(prev);
      const text = typeof action === "string"
        ? reason(err, "操作没有成功，请稍后再试。")
        : reason(err, "未能确认保存结果。") + " 仍显示上次读取的设置。";
      setActionError(text);
      showToast(text);
      if (typeof action === "string") pending.current = true;
      return false;
    } finally {
      if (ticket === sequence.current) {
        writing.current = false;
        setBusyKey(null);
        if (pending.current) {
          pending.current = false;
          void refresh();
        }
      }
    }
  }, [api, apply, refresh, showToast]);

  const configure = useCallback((patch: HindsightPatch) => write(patch, patch.remoteKey === ""
    ? "已清除保存的密钥" : changesDestination(patch) ? "已保存记忆服务设置" : undefined), [write]);
  const reload = useCallback(() => {
    setActionError(null);
    return refresh();
  }, [refresh]);

  return {
    status,
    loadFailed,
    busyKey,
    actionError,
    refresh: reload,
    handleChanged: refresh,
    configure,
    install: () => write("install"),
    cancel: () => write("cancel", "已取消安装"),
    start: () => write("start"),
    stop: () => write("stop", "已停止，记忆暂时用本机检索"),
    rebuild: () => write("rebuild", "已开始重新整理索引，你的记忆不会丢"),
    consolidate: () => write("consolidate", "已开始整理记忆，最新结论会在后台更新"),
  };
}
