import { useCallback, useEffect, useState } from "react";
import type {
  PeerExchangeRecord, PeerNodeView, PeerPairingTicket, RemoteGatewayConfig,
  RemoteGatewayStatus, RemotePairingTicket, TailscaleStatusView,
} from "@pios/contracts";
import type {
  PeerConnectInput, PeerUpdateInput, RemotePeerTransport,
} from "../api/host-remote.ts";
import { isConsoleApiError } from "../api/ipc-errors.ts";

export interface PeerAskPreviewResult {
  readonly reply: string;
  readonly latencyMs: number;
  readonly peerName: string;
  readonly at: number;
}

export interface RemotePeerActions {
  readonly status: RemoteGatewayStatus | null;
  readonly tailscale: TailscaleStatusView | null;
  readonly peers: readonly PeerNodeView[];
  readonly history: readonly PeerExchangeRecord[];
  readonly mobileTicket: RemotePairingTicket | null;
  readonly peerTicket: PeerPairingTicket | null;
  readonly mobileRemainingSec: number;
  readonly peerRemainingSec: number;
  readonly busyKey: string | null;
  readonly errorMsg: string | null;
  readonly askResults: Readonly<Record<string, PeerAskPreviewResult>>;
  readonly refreshAll: () => Promise<void>;
  readonly configure: (patch: Partial<RemoteGatewayConfig>, toast?: string) => Promise<boolean>;
  readonly createMobilePair: () => Promise<boolean>;
  readonly cancelMobilePair: () => Promise<boolean>;
  readonly revokeDevice: (deviceId: string) => Promise<boolean>;
  readonly revokeAllDevices: () => Promise<boolean>;
  readonly refreshTailscale: () => Promise<boolean>;
  readonly installTailscale: (proxyId?: string | null) => Promise<boolean>;
  readonly cancelTailscale: () => Promise<boolean>;
  readonly loginTailscale: () => Promise<boolean>;
  readonly createPeerPair: () => Promise<boolean>;
  readonly cancelPeerPair: () => Promise<boolean>;
  readonly connectPeer: (input: PeerConnectInput) => Promise<boolean>;
  readonly updatePeer: (input: PeerUpdateInput, toast?: string) => Promise<boolean>;
  readonly removePeer: (peerId: string) => Promise<boolean>;
  readonly pingPeer: (peerId: string) => Promise<boolean>;
  readonly askPeer: (peerId: string, prompt: string) => Promise<boolean>;
}

function toRemainingSec(expiresAt: number | null | undefined, nowMs: number): number {
  if (!expiresAt || expiresAt <= nowMs) return 0;
  return Math.ceil((expiresAt - nowMs) / 1000);
}

function formatErr(err: unknown, fallback: string): string {
  return isConsoleApiError(err) ? err.userMessage : fallback;
}

export function useRemotePeerActions(
  transport: RemotePeerTransport | null,
  onToast?: (msg: string) => void,
  isRemoteSession = false,
): RemotePeerActions {
  const [status, setStatus] = useState<RemoteGatewayStatus | null>(null);
  const [tailscale, setTailscale] = useState<TailscaleStatusView | null>(null);
  const [peers, setPeers] = useState<readonly PeerNodeView[]>([]);
  const [history, setHistory] = useState<readonly PeerExchangeRecord[]>([]);
  const [mobileTicket, setMobileTicket] = useState<RemotePairingTicket | null>(null);
  const [peerTicket, setPeerTicket] = useState<PeerPairingTicket | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [askResults, setAskResults] = useState<Readonly<Record<string, PeerAskPreviewResult>>>({});

  const mobileExp = mobileTicket?.expiresAt ?? status?.activeMobilePairing?.expiresAt ?? null;
  const peerExp = peerTicket?.expiresAt ?? status?.activePeerPairing?.expiresAt ?? null;
  const hasCountdown = Boolean((mobileExp && mobileExp > nowMs) || (peerExp && peerExp > nowMs));

  useEffect(() => {
    if (!hasCountdown) return;
    const timer = window.setInterval(() => {
      const t = Date.now();
      setNowMs(t);
      setMobileTicket(prev => (prev && prev.expiresAt <= t ? null : prev));
      setPeerTicket(prev => (prev && prev.expiresAt <= t ? null : prev));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [hasCountdown]);

  const isInstallingTailscale = !isRemoteSession
    && tailscale?.state === "installing"
    && (tailscale.installPhase === "downloading" || tailscale.installPhase === "launching");

  useEffect(() => {
    if (!transport || !isInstallingTailscale) return;
    let cancelled = false;
    let inFlight = false;
    const timer = window.setInterval(() => {
      if (cancelled || inFlight) return;
      inFlight = true;
      void transport.getTailscaleStatus()
        .then(async next => {
          if (cancelled) return;
          setTailscale(next);
          if (next.state === "connected") {
            const st = await transport.getRemoteStatus().catch(() => null);
            if (!cancelled && st) setStatus(st);
          }
        })
        .catch(() => { /* Keep background progress polling quiet on transient errors. */ })
        .finally(() => { inFlight = false; });
    }, 900);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [transport, isInstallingTailscale]);

  const refreshAll = useCallback(async () => {
    if (!transport) return;
    setBusyKey(prev => prev ?? "refresh");
    setErrorMsg(null);
    try {
      const [st, pl, ts] = await Promise.all([
        transport.getRemoteStatus(),
        transport.listPeers(),
        isRemoteSession ? Promise.resolve(null) : transport.getTailscaleStatus().catch(() => null),
      ]);
      setStatus(st);
      setPeers(pl.peers);
      setHistory(pl.history);
      setTailscale(ts);
      setNowMs(Date.now());
      if (!st.activeMobilePairing) setMobileTicket(null);
      if (!st.activePeerPairing) setPeerTicket(null);
    } catch (err) {
      setErrorMsg(formatErr(err, "获取远程与互联状态失败，请稍后重试。"));
    } finally {
      setBusyKey(prev => (prev === "refresh" ? null : prev));
    }
  }, [transport, isRemoteSession]);

  const runAction = useCallback(async (
    key: string,
    fn: () => Promise<void>,
    fallbackErr: string,
  ): Promise<boolean> => {
    if (!transport) return false;
    setBusyKey(key);
    setErrorMsg(null);
    try {
      await fn();
      return true;
    } catch (err) {
      const msg = formatErr(err, fallbackErr);
      setErrorMsg(msg);
      onToast?.(msg);
      return false;
    } finally {
      setBusyKey(null);
    }
  }, [transport, onToast]);

  const configure = useCallback((patch: Partial<RemoteGatewayConfig>, toast?: string) => runAction(
    "configure",
    async () => {
      const next = await transport!.configureRemote(patch);
      setStatus(next);
      if (!next.activeMobilePairing) setMobileTicket(null);
      if (!next.activePeerPairing) setPeerTicket(null);
      onToast?.(toast ?? "远程网关配置已保存");
    },
    "保存远程网关配置失败，请检查端口或网络设置。",
  ), [transport, runAction, onToast]);

  const createMobilePair = useCallback(() => runAction(
    "mobile-pair",
    async () => {
      const ticket = await transport!.createMobilePair();
      setMobileTicket(ticket);
      setNowMs(Date.now());
      const st = await transport!.getRemoteStatus();
      setStatus(st);
      onToast?.("已生成手机配对码（5 分钟内有效）");
    },
    "生成手机配对码失败，请确认远程服务已启动并开启手机网页访问。",
  ), [transport, runAction, onToast]);

  const cancelMobilePair = useCallback(() => runAction(
    "mobile-cancel",
    async () => {
      const st = await transport!.cancelMobilePair();
      setMobileTicket(null);
      setStatus(st);
      onToast?.("已取消当前手机配对码");
    },
    "取消手机配对码失败。",
  ), [transport, runAction, onToast]);

  const revokeDevice = useCallback((deviceId: string) => runAction(
    `revoke:${deviceId}`,
    async () => {
      const st = await transport!.revokeRemoteDevice(deviceId);
      setStatus(st);
      onToast?.("已将该设备踢下线");
    },
    "移除设备失败。",
  ), [transport, runAction, onToast]);

  const revokeAllDevices = useCallback(() => runAction(
    "revoke-all",
    async () => {
      const st = await transport!.revokeAllRemoteDevices();
      setStatus(st);
      onToast?.("已踢出全部已登录远程设备");
    },
    "批量移除设备失败。",
  ), [transport, runAction, onToast]);

  const refreshTailscale = useCallback(() => runAction(
    "tailscale-refresh",
    async () => {
      const ts = await transport!.getTailscaleStatus();
      setTailscale(ts);
      if (ts.state === "connected") {
        const st = await transport!.getRemoteStatus();
        setStatus(st);
        onToast?.(ts.ipv4 ? `Tailscale 已就绪（${ts.ipv4}）` : "Tailscale 已就绪");
      } else {
        onToast?.(ts.detail || "已更新 Tailscale 状态");
      }
    },
    "检测 Tailscale 状态失败，请稍后重试。",
  ), [transport, runAction, onToast]);

  const installTailscale = useCallback((proxyId?: string | null) => runAction(
    "tailscale-install",
    async () => {
      const ts = await transport!.installTailscale(proxyId);
      setTailscale(ts);
      if (ts.state === "connected") {
        const st = await transport!.getRemoteStatus();
        setStatus(st);
      }
      onToast?.("已开始下载 Tailscale 官方安装包，下载完成后将自动打开安装向导");
    },
    "启动 Tailscale 安装失败，请检查网络或打开官方下载页。",
  ), [transport, runAction, onToast]);

  const cancelTailscale = useCallback(() => runAction(
    "tailscale-cancel",
    async () => {
      const ts = await transport!.cancelTailscale();
      setTailscale(ts);
      onToast?.(ts.detail || "已取消 Tailscale 下载");
    },
    "取消 Tailscale 下载失败。",
  ), [transport, runAction, onToast]);

  const loginTailscale = useCallback(() => runAction(
    "tailscale-login",
    async () => {
      const ts = await transport!.loginTailscale();
      setTailscale(ts);
      if (ts.state === "connected") {
        const st = await transport!.getRemoteStatus();
        setStatus(st);
      }
      onToast?.(ts.detail || "已打开 Tailscale 登录");
    },
    "打开 Tailscale 登录失败，请手动启动 Tailscale 客户端。",
  ), [transport, runAction, onToast]);

  const createPeerPair = useCallback(() => runAction(
    "peer-pair",
    async () => {
      const ticket = await transport!.createPeerPair();
      setPeerTicket(ticket);
      setNowMs(Date.now());
      const st = await transport!.getRemoteStatus();
      setStatus(st);
      onToast?.("已生成电脑互联邀请（5 分钟内有效）");
    },
    "生成互联邀请失败，请确认远程服务已启动并允许互联电脑接入。",
  ), [transport, runAction, onToast]);

  const cancelPeerPair = useCallback(() => runAction(
    "peer-cancel",
    async () => {
      const st = await transport!.cancelPeerPair();
      setPeerTicket(null);
      setStatus(st);
      onToast?.("已取消当前电脑互联邀请");
    },
    "取消互联邀请失败。",
  ), [transport, runAction, onToast]);

  const connectPeer = useCallback((input: PeerConnectInput) => runAction(
    "peer-connect",
    async () => {
      const node = await transport!.connectPeer(input);
      const pl = await transport!.listPeers();
      setPeers(pl.peers);
      setHistory(pl.history);
      onToast?.(`已成功互联「${node.name}」`);
    },
    "连接另一台电脑失败，请检查邀请串、地址与配对码。",
  ), [transport, runAction, onToast]);

  const updatePeer = useCallback((input: PeerUpdateInput, toast?: string) => runAction(
    `peer-update:${input.peerId}`,
    async () => {
      const updated = await transport!.updatePeer(input);
      setPeers(prev => prev.map(p => (p.id === updated.id ? updated : p)));
      onToast?.(toast ?? `已更新「${updated.name}」设置`);
    },
    "更新互联电脑设置失败。",
  ), [transport, runAction, onToast]);

  const removePeer = useCallback((peerId: string) => runAction(
    `peer-remove:${peerId}`,
    async () => {
      await transport!.removePeer(peerId);
      setPeers(prev => prev.filter(p => p.id !== peerId));
      onToast?.("已移除该互联电脑并销毁配对凭据");
    },
    "移除互联电脑失败。",
  ), [transport, runAction, onToast]);

  const pingPeer = useCallback((peerId: string) => runAction(
    `peer-ping:${peerId}`,
    async () => {
      const res = await transport!.pingPeer(peerId);
      setPeers(prev => prev.map(p => (p.id === res.peer.id ? res.peer : p)));
      onToast?.(res.ok ? `${res.peer.name} 在线${res.rttMs !== null ? `（${res.rttMs}ms）` : ""}` : res.detail);
    },
    "检测连通性失败。",
  ), [transport, runAction, onToast]);

  const askPeer = useCallback((peerId: string, prompt: string) => runAction(
    `peer-ask:${peerId}`,
    async () => {
      const res = await transport!.askPeer({ peerId, prompt });
      setAskResults(prev => ({
        ...prev,
        [peerId]: { reply: res.reply, latencyMs: res.latencyMs, peerName: res.peerName, at: Date.now() },
      }));
      setHistory(prev => [res.record, ...prev].slice(0, 50));
      onToast?.(`收到「${res.peerName}」回复（${res.latencyMs}ms）`);
    },
    "发送跨机协作消息失败。",
  ), [transport, runAction, onToast]);

  return {
    status,
    tailscale,
    peers,
    history,
    mobileTicket,
    peerTicket,
    mobileRemainingSec: toRemainingSec(mobileExp, nowMs),
    peerRemainingSec: toRemainingSec(peerExp, nowMs),
    busyKey,
    errorMsg,
    askResults,
    refreshAll,
    configure,
    createMobilePair,
    cancelMobilePair,
    revokeDevice,
    revokeAllDevices,
    refreshTailscale,
    installTailscale,
    cancelTailscale,
    loginTailscale,
    createPeerPair,
    cancelPeerPair,
    connectPeer,
    updatePeer,
    removePeer,
    pingPeer,
    askPeer,
  };
}
