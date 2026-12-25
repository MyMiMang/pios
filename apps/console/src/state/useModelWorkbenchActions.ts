import { useCallback, useEffect, useRef, useState } from "react";
import {
  CLI_KINDS, type ApiDiscoveryInput, type ChannelTestResult, type CliChannelKind, type CliStatus,
  type DiscoveryResult, type ModelRef, type RuntimeView, type SettingsChange,
} from "@pios/contracts";
import { isConsoleApiError, persistentFailureCode } from "../api/ipc-errors.ts";
import { channelName, resolveAccountLabel } from "../api/catalog.ts";
import type { ChannelUpdateChange, ConsoleProjection, ConsoleTransport } from "../api/types.ts";

export type ApiCallOutcome<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly message: string };

export type ChannelUpdateOutcome =
  | { readonly ok: true }
  | { readonly ok: false; readonly message: string };

export interface ModelWorkbenchActions {
  readonly cliStatus: CliStatus | null;
  readonly cliBusyKey: string | null;
  readonly quotaRefreshing: boolean;
  readonly discoverModels: (input: ApiDiscoveryInput) => Promise<ApiCallOutcome<DiscoveryResult>>;
  readonly testChannel: (input: ApiDiscoveryInput & { readonly modelId?: string }) => Promise<ApiCallOutcome<ChannelTestResult>>;
  readonly removeChannel: (channelId: string) => Promise<{ readonly ok: boolean; readonly message?: string }>;
  readonly updateChannel: (change: ChannelUpdateChange) => Promise<ChannelUpdateOutcome>;
  readonly changeSettings: (change: SettingsChange, successMsg?: string) => Promise<RuntimeView | null>;
  readonly setChannelFailover: (
    channel: string,
    autoFailover: boolean,
    order?: readonly string[],
  ) => Promise<boolean>;
  readonly clearAccountCooldown: (channel: string, accountId?: string) => Promise<boolean>;
  readonly refreshRuntimeView: () => Promise<void>;
  readonly handleRuntimeChanged: () => Promise<void>;
  readonly enableModelsForCompany: (refs: readonly ModelRef[]) => Promise<boolean>;
  readonly updateAllowedModels: (models: readonly ModelRef[]) => Promise<boolean>;
  readonly refreshCliStatus: (syncRuntime?: boolean) => Promise<void>;
  readonly installCli: (kind: CliChannelKind, proxyId?: string | null) => Promise<boolean>;
  readonly cancelCliInstall: (kind: CliChannelKind) => Promise<boolean>;
  readonly quickAddCliAccount: (
    kind: CliChannelKind,
    accountId: string,
    proxyId: string | null,
    startLogin: boolean,
  ) => Promise<boolean>;
  readonly startCliLogin: (channel: string, accountId: string) => Promise<boolean>;
  readonly cancelCliLogin: (channel: string, accountId: string) => Promise<boolean>;
  readonly probeCli: (channel: string, accountId: string, syncChannel?: boolean) => Promise<boolean>;
  readonly refreshRuntimeQuota: (channel?: string, accountId?: string) => Promise<boolean>;
  readonly logoutCli: (channel: string, accountId: string) => Promise<boolean>;
  readonly handleCliChanged: () => Promise<void>;
}

interface Params {
  readonly transport: ConsoleTransport | null;
  readonly data: ConsoleProjection | null;
  readonly setData: React.Dispatch<React.SetStateAction<ConsoleProjection | null>>;
  readonly changeRuntimeSettings: (change: SettingsChange, successMsg?: string) => Promise<RuntimeView | null>;
  readonly updateAllowedModels: (models: readonly ModelRef[]) => Promise<boolean>;
  readonly showToast: (msg: string) => void;
  readonly handleApiError: (err: unknown) => Promise<void>;
}

function hasActiveCliJob(status: CliStatus | null): boolean {
  if (!status) return false;
  return CLI_KINDS.some(k => status[k].operation !== null);
}

export function useModelWorkbenchActions({
  transport,
  data,
  setData,
  changeRuntimeSettings,
  updateAllowedModels,
  showToast,
  handleApiError,
}: Params): ModelWorkbenchActions {
  const [cliStatus, setCliStatus] = useState<CliStatus | null>(null);
  const [cliBusyKey, setCliBusyKey] = useState<string | null>(null);
  const [quotaRefreshing, setQuotaRefreshing] = useState(false);
  const prevActiveRef = useRef(false);

  const effectiveCliStatus = cliStatus ?? data?.cliStatus ?? null;

  useEffect(() => {
    if (data?.cliStatus) {
      setCliStatus(data.cliStatus);
    }
  }, [data?.cliStatus]);

  const applyCliStatus = useCallback((next: CliStatus) => {
    setCliStatus(next);
    setData(prev => (prev ? { ...prev, cliStatus: next } : prev));
  }, [setData]);

  const refreshRuntimeAndProjection = useCallback(async () => {
    if (!transport) return;
    try {
      const fresh = transport.refreshRuntimeView ? await transport.refreshRuntimeView() : await transport.load();
      setData(fresh);
      if (fresh.cliStatus) setCliStatus(fresh.cliStatus);
    } catch {
      // Ignore transient refresh failures.
    }
  }, [transport, setData]);

  const refreshCliStatus = useCallback(async (syncRuntime = false) => {
    if (!transport?.getCliStatus) return;
    try {
      const next = await transport.getCliStatus();
      const nowActive = hasActiveCliJob(next);
      const justFinished = prevActiveRef.current && !nowActive;
      prevActiveRef.current = nowActive;
      applyCliStatus(next);
      if (syncRuntime || justFinished) {
        await refreshRuntimeAndProjection();
      }
    } catch {
      // Preserve prior status if transient poll fails.
    }
  }, [transport, applyCliStatus, refreshRuntimeAndProjection]);

  const handleCliChanged = useCallback(async () => {
    await refreshCliStatus(false);
  }, [refreshCliStatus]);

  const handleRuntimeChanged = useCallback(async () => {
    await refreshRuntimeAndProjection();
  }, [refreshRuntimeAndProjection]);

  const setChannelFailover = useCallback(async (
    channel: string,
    autoFailover: boolean,
    order?: readonly string[],
  ): Promise<boolean> => {
    if (!data?.runtimeView) return false;
    setCliBusyKey(`failover:${channel}`);
    try {
      const name = channelName(data.runtimeView, channel);
      const msg = order
        ? `已更新「${name}」账号轮换优先级（新顺序从下次请求生效，不打断当前对话）`
        : (autoFailover
          ? `已开启「${name}」额度用完自动切换下一个账号`
          : `已关闭「${name}」自动切换，将严格只使用当前首选账号`);
      const next = await changeRuntimeSettings(
        {
          kind: "channel.failover.set",
          expectedRevision: data.runtimeView.revision,
          channel,
          autoFailover,
          ...(order !== undefined ? { order } : {}),
        },
        msg,
      );
      return Boolean(next);
    } finally {
      setCliBusyKey(null);
    }
  }, [data?.runtimeView, changeRuntimeSettings]);

  const clearAccountCooldown = useCallback(async (
    channel: string,
    accountId?: string,
  ): Promise<boolean> => {
    if (!transport?.clearAccountCooldown) return false;
    setCliBusyKey(`cooldown:${channel}:${accountId ?? "all"}`);
    try {
      const next = await transport.clearAccountCooldown(channel, accountId);
      setData(next);
      showToast(
        accountId
          ? `已清除账号「${resolveAccountLabel(next.runtimeView ?? data?.runtimeView, channel, accountId)}」的冷却状态（仅恢复尝试，不代表服务商额度已恢复）`
          : `已清除「${channelName(next.runtimeView, channel)}」全部账号的冷却状态（仅恢复尝试，不代表服务商额度已恢复）`,
      );
      return true;
    } catch (err) {
      await handleApiError(err);
      return false;
    } finally {
      setCliBusyKey(null);
    }
  }, [transport, data?.runtimeView, setData, showToast, handleApiError]);

  // Low-frequency 1.5s backup polling whenever any CLI install/login/probe job is active.
  const isJobRunning = hasActiveCliJob(effectiveCliStatus);
  useEffect(() => {
    prevActiveRef.current = isJobRunning;
    if (!isJobRunning || !transport?.getCliStatus) return;
    const timer = window.setInterval(() => {
      void refreshCliStatus(false);
    }, 1500);
    return () => window.clearInterval(timer);
  }, [isJobRunning, transport, refreshCliStatus]);

  const discoverModels = useCallback(async (input: ApiDiscoveryInput): Promise<ApiCallOutcome<DiscoveryResult>> => {
    if (!transport?.discoverChannelModels) {
      return { ok: false, message: "当前环境暂不支持自动拉取模型列表。" };
    }
    try {
      const value = await transport.discoverChannelModels(input);
      return { ok: true, value };
    } catch (err) {
      return {
        ok: false,
        message: isConsoleApiError(err) ? err.userMessage : "拉取模型列表失败，请检查地址、密钥或代理设置。",
      };
    }
  }, [transport]);

  const testChannel = useCallback(async (
    input: ApiDiscoveryInput & { readonly modelId?: string },
  ): Promise<ApiCallOutcome<ChannelTestResult>> => {
    if (!transport?.testChannel) {
      return { ok: false, message: "当前环境暂不支持连通测试。" };
    }
    try {
      const value = await transport.testChannel(input);
      return { ok: true, value };
    } catch (err) {
      return {
        ok: false,
        message: isConsoleApiError(err) ? err.userMessage : "连通测试未通过，请检查地址、密钥或代理设置。",
      };
    }
  }, [transport]);

  const removeChannel = useCallback(async (channelId: string): Promise<{ readonly ok: boolean; readonly message?: string }> => {
    if (!transport || !data?.runtimeView) return { ok: false, message: "配置尚未加载完成，请稍后重试。" };
    const revBefore = data.runtimeView.revision;
    try {
      const next = transport.removeChannel
        ? await transport.removeChannel(channelId, revBefore)
        : await transport.changeSettings?.({ kind: "channel.remove", channelId, expectedRevision: revBefore });
      if (next) {
        setData(next);
        if (next.cliStatus) setCliStatus(next.cliStatus);
      }
      showToast(`已删除渠道「${channelName(data.runtimeView, channelId)}」`);
      return { ok: true };
    } catch (err) {
      if (isConsoleApiError(err) && err.code === "conflict") {
        let stillSameRev = true;
        try {
          const fresh = transport.refreshRuntimeView ? await transport.refreshRuntimeView() : await transport.load();
          setData(fresh);
          if (fresh.cliStatus) setCliStatus(fresh.cliStatus);
          stillSameRev = fresh.runtimeView?.revision === revBefore;
        } catch {
          // Keep default conflict message.
        }
        const msg = stillSameRev
          ? "这个渠道的模型还有派司或成员在用，请先给他们换个模型、并取消启用后再删。"
          : "配置刚刚更新过，已为你刷新最新列表，请再次确认删除。";
        showToast(msg);
        return { ok: false, message: msg };
      }
      await handleApiError(err);
      return { ok: false, message: isConsoleApiError(err) ? err.userMessage : "删除渠道失败（连接本机服务异常），请稍等片刻后重试。" };
    }
  }, [transport, data?.runtimeView, setData, showToast, handleApiError]);

  const updateChannel = useCallback(async (change: ChannelUpdateChange): Promise<ChannelUpdateOutcome> => {
    if (!transport) return { ok: false, message: "配置尚未加载完成，请稍后重试。" };
    try {
      const next = transport.updateChannel
        ? await transport.updateChannel(change)
        : await transport.changeSettings?.(change);
      if (!next) return { ok: false, message: "当前环境暂不支持编辑渠道。" };
      setData(next);
      if (next.cliStatus) setCliStatus(next.cliStatus);
      showToast(`已保存渠道「${channelName(next.runtimeView, change.channelId)}」的修改（进行中的任务不受影响，下次发起生效）`);
      return { ok: true };
    } catch (err) {
      if (!isConsoleApiError(err)) return { ok: false, message: "保存渠道修改失败（连接本机服务异常），请稍等 1–2 秒后重试保存。" };
      // Never retry with a confirmation on the user's behalf; just show the newest settings.
      if (err.needsRefresh && err.code !== "busy") {
        try {
          const fresh = transport.refreshRuntimeView ? await transport.refreshRuntimeView() : await transport.load();
          setData(fresh);
          if (fresh.cliStatus) setCliStatus(fresh.cliStatus);
          if (fresh.runtimeView && fresh.runtimeView.revision !== change.expectedRevision) {
            return { ok: false, message: "配置刚刚更新过，已为你刷新到最新内容，请重新核对后再保存。" };
          }
        } catch {
          // Keep the original explanation below.
        }
      }
      return { ok: false, message: err.userMessage };
    }
  }, [transport, setData, showToast]);

  const enableModelsForCompany = useCallback(async (refs: readonly ModelRef[]): Promise<boolean> => {
    if (!data?.initialized || refs.length === 0) return false;
    const existing = new Set(data.snapshot.company.allowedModels.map(m => `${m.provider}\0${m.model}`));
    const merged: ModelRef[] = [...data.snapshot.company.allowedModels];
    for (const ref of refs) {
      const key = `${ref.provider}\0${ref.model}`;
      if (!existing.has(key)) {
        existing.add(key);
        merged.push(ref);
      }
    }
    if (merged.length === data.snapshot.company.allowedModels.length) return true;
    return updateAllowedModels(merged);
  }, [data, updateAllowedModels]);

  const installCli = useCallback(async (kind: CliChannelKind, proxyId?: string | null): Promise<boolean> => {
    if (!transport?.installCli) return false;
    setCliBusyKey(`install:${kind}`);
    try {
      const next = await transport.installCli(kind, proxyId);
      prevActiveRef.current = hasActiveCliJob(next);
      applyCliStatus(next);
      showToast("已开始安装官方组件，请留意进度条。");
      return true;
    } catch (err) {
      await handleApiError(err);
      // Keep the precise reason on the card instead of leaving only a passing toast.
      const failure = persistentFailureCode(err);
      if (failure && effectiveCliStatus) {
        applyCliStatus({
          ...effectiveCliStatus,
          [kind]: { ...effectiveCliStatus[kind], operation: null, progress: null, error: failure },
        });
      }
      return false;
    } finally {
      setCliBusyKey(null);
    }
  }, [transport, effectiveCliStatus, applyCliStatus, showToast, handleApiError]);

  const cancelCliInstall = useCallback(async (kind: CliChannelKind): Promise<boolean> => {
    if (!transport?.cancelCli) return false;
    setCliBusyKey(`cancel:${kind}`);
    try {
      const next = await transport.cancelCli(kind);
      prevActiveRef.current = hasActiveCliJob(next);
      applyCliStatus(next);
      showToast("已取消组件安装。");
      return true;
    } catch (err) {
      await handleApiError(err);
      return false;
    } finally {
      setCliBusyKey(null);
    }
  }, [transport, applyCliStatus, showToast, handleApiError]);

  const startCliLogin = useCallback(async (channel: string, accountId: string): Promise<boolean> => {
    if (!transport?.startCliLogin) return false;
    setCliBusyKey(`login:${channel}:${accountId}`);
    try {
      const next = await transport.startCliLogin(channel, accountId);
      prevActiveRef.current = hasActiveCliJob(next);
      applyCliStatus(next);
      return true;
    } catch (err) {
      await handleApiError(err);
      return false;
    } finally {
      setCliBusyKey(null);
    }
  }, [transport, applyCliStatus, handleApiError]);

  const cancelCliLogin = useCallback(async (channel: string, accountId: string): Promise<boolean> => {
    if (!transport?.cancelCliLogin) return false;
    setCliBusyKey(`cancel-login:${channel}:${accountId}`);
    try {
      const next = await transport.cancelCliLogin(channel, accountId);
      prevActiveRef.current = hasActiveCliJob(next);
      applyCliStatus(next);
      showToast("已取消本次登录。");
      return true;
    } catch (err) {
      await handleApiError(err);
      return false;
    } finally {
      setCliBusyKey(null);
    }
  }, [transport, applyCliStatus, showToast, handleApiError]);

  const quickAddCliAccount = useCallback(async (
    kind: CliChannelKind,
    accountId: string,
    proxyId: string | null,
    startLogin: boolean,
  ): Promise<boolean> => {
    if (!data?.runtimeView) return false;
    const cleanAcc = accountId.trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/.test(cleanAcc)) {
      showToast("账号备注请用英文字母或数字开头，例如 main 或 work-2。");
      return false;
    }
    const { CLI_TOOL_LIST, suggestUniqueChannelId } = await import("../api/model-presets.ts");
    const meta = CLI_TOOL_LIST.find(t => t.kind === kind)!;
    setCliBusyKey(`quick-add:${kind}`);
    try {
      let rv: RuntimeView = data.runtimeView;
      let targetChannel = rv.channels.find(c => c.kind === kind)?.id;
      if (!targetChannel) {
        const nextId = suggestUniqueChannelId(meta.defaultChannelId, rv.channels.map(c => c.id));
        const afterCh = await changeRuntimeSettings({
          kind: "channel.put",
          expectedRevision: rv.revision,
          channel: { id: nextId, kind, models: [] },
        });
        if (!afterCh) return false;
        rv = afterCh;
        targetChannel = nextId;
      }
      const existingLabel = resolveAccountLabel(rv, targetChannel, cleanAcc);
      const isDefaultSlot = cleanAcc === "main" || cleanAcc === "account" || cleanAcc.startsWith("account-");
      const toastLabel = existingLabel !== cleanAcc ? existingLabel : (isDefaultSlot ? null : cleanAcc);
      const afterAcc = await changeRuntimeSettings(
        {
          kind: "account.put",
          expectedRevision: rv.revision,
          account: { channel: targetChannel, id: cleanAcc, auth: meta.authType, proxyId },
        },
        startLogin ? undefined : (toastLabel ? `已添加独立账号「${toastLabel}」` : "已添加独立隔离账号"),
      );
      if (!afterAcc) return false;
      if (startLogin && effectiveCliStatus?.[kind].installed && transport?.startCliLogin) {
        const nextStatus = await transport.startCliLogin(targetChannel, cleanAcc);
        prevActiveRef.current = hasActiveCliJob(nextStatus);
        applyCliStatus(nextStatus);
        showToast(meta.loginGuide);
      } else {
        await refreshCliStatus(false);
      }
      return true;
    } catch (err) {
      await handleApiError(err);
      return false;
    } finally {
      setCliBusyKey(null);
    }
  }, [data?.runtimeView, changeRuntimeSettings, effectiveCliStatus, transport, applyCliStatus, refreshCliStatus, showToast, handleApiError]);

  const probeCli = useCallback(async (
    channel: string,
    accountId: string,
    syncChannel = true,
  ): Promise<boolean> => {
    if (!transport?.probeCli) return false;
    setCliBusyKey(`probe:${channel}:${accountId}`);
    try {
      const res = await transport.probeCli(channel, accountId, syncChannel);
      prevActiveRef.current = hasActiveCliJob(res.status);
      setData(res.projection);
      setCliStatus(res.status);
      const ch = res.projection.runtimeView?.channels.find(c => c.id === channel);
      const accEntry = ch && CLI_KINDS.includes(ch.kind as CliChannelKind)
        ? res.status[ch.kind as CliChannelKind].accounts[`${channel}:${accountId}`]
        : undefined;
      const probedIdentity = accEntry?.identity?.trim()
        || res.projection.runtimeView?.accounts.find(a => a.channel === channel && a.id === accountId)?.identity?.trim()
        || null;
      if (accEntry?.loggedIn) {
        showToast(
          probedIdentity
            ? `已核实账号「${probedIdentity}」，同步到 ${accEntry.modelCount} 个可用模型。`
            : `已核实登录，同步到 ${accEntry.modelCount} 个可用模型。`,
        );
      } else {
        showToast("当前账号尚未登录，请先点「登录」完成官方授权。");
      }
      return Boolean(accEntry?.loggedIn);
    } catch (err) {
      await handleApiError(err);
      return false;
    } finally {
      setCliBusyKey(null);
    }
  }, [transport, setData, showToast, handleApiError]);

  const refreshRuntimeQuota = useCallback(async (
    channel?: string,
    accountId?: string,
  ): Promise<boolean> => {
    if (quotaRefreshing) return false;
    setQuotaRefreshing(true);
    setCliBusyKey(`quota:${channel ?? "all"}:${accountId ?? "all"}`);
    try {
      if (transport?.refreshRuntimeQuota) {
        const res = await transport.refreshRuntimeQuota(channel, accountId);
        prevActiveRef.current = hasActiveCliJob(res.cliStatus);
        setData(res.projection);
        setCliStatus(res.cliStatus);
        if (res.failedCount > 0) {
          showToast(`已刷新 ${res.refreshedCount} 个账号额度，其中 ${res.failedCount} 个探测失败`);
        } else if (res.refreshedCount > 0) {
          showToast(`已刷新 ${res.refreshedCount} 个账号实时额度`);
        } else {
          showToast("当前暂无可刷新额度的账号");
        }
        return true;
      }
      await refreshRuntimeAndProjection();
      return true;
    } catch (err) {
      await handleApiError(err);
      return false;
    } finally {
      setQuotaRefreshing(false);
      setCliBusyKey(null);
    }
  }, [quotaRefreshing, transport, setData, showToast, refreshRuntimeAndProjection, handleApiError]);

  const logoutCli = useCallback(async (channel: string, accountId: string): Promise<boolean> => {
    if (!transport?.logoutCli) return false;
    const ch = data?.runtimeView?.channels.find(c => c.id === channel);
    const liveId = ch && CLI_KINDS.includes(ch.kind as CliChannelKind)
      ? effectiveCliStatus?.[ch.kind as CliChannelKind].accounts[`${channel}:${accountId}`]?.identity?.trim()
      : null;
    const resolved = resolveAccountLabel(data?.runtimeView, channel, accountId);
    const label = resolved !== accountId ? resolved : (liveId || accountId);
    setCliBusyKey(`logout:${channel}:${accountId}`);
    try {
      const next = await transport.logoutCli(channel, accountId);
      prevActiveRef.current = hasActiveCliJob(next);
      applyCliStatus(next);
      await refreshRuntimeAndProjection();
      showToast(`已退出账号「${label}」的独立登录，不影响电脑里的其它程序。`);
      return true;
    } catch (err) {
      await handleApiError(err);
      return false;
    } finally {
      setCliBusyKey(null);
    }
  }, [transport, data?.runtimeView, effectiveCliStatus, applyCliStatus, refreshRuntimeAndProjection, showToast, handleApiError]);

  return {
    cliStatus: effectiveCliStatus,
    cliBusyKey,
    quotaRefreshing,
    discoverModels,
    testChannel,
    removeChannel,
    updateChannel,
    changeSettings: changeRuntimeSettings,
    setChannelFailover,
    clearAccountCooldown,
    refreshRuntimeView: refreshRuntimeAndProjection,
    handleRuntimeChanged,
    enableModelsForCompany,
    updateAllowedModels,
    refreshCliStatus,
    installCli,
    cancelCliInstall,
    quickAddCliAccount,
    startCliLogin,
    cancelCliLogin,
    probeCli,
    refreshRuntimeQuota,
    logoutCli,
    handleCliChanged,
  };
}
