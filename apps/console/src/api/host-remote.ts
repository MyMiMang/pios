import type {
  PeerExchangeRecord, PeerNodeView, PeerPairingTicket, RemoteGatewayConfig,
  RemoteGatewayStatus, RemotePairingTicket, TailscaleStatusView,
} from "@pios/contracts";
import type { CallBusinessFn } from "./host-tools-admin.ts";

export interface PeerConnectInput {
  readonly inviteBundle?: string;
  readonly endpoint?: string;
  readonly code?: string;
  readonly name?: string;
  readonly autoApproveOutgoing?: boolean;
}

export interface PeerUpdateInput {
  readonly peerId: string;
  readonly name?: string;
  readonly enabled?: boolean;
  readonly allowInbound?: boolean;
  readonly autoApproveOutgoing?: boolean;
}

export interface PeerAskInput {
  readonly peerId: string;
  readonly prompt: string;
  readonly timeoutSec?: number;
}

export interface RemotePeerTransport {
  getRemoteStatus(): Promise<RemoteGatewayStatus>;
  configureRemote(patch: Partial<RemoteGatewayConfig>): Promise<RemoteGatewayStatus>;
  createMobilePair(): Promise<RemotePairingTicket>;
  cancelMobilePair(): Promise<RemoteGatewayStatus>;
  revokeRemoteDevice(deviceId: string): Promise<RemoteGatewayStatus>;
  revokeAllRemoteDevices(): Promise<RemoteGatewayStatus>;
  getTailscaleStatus(): Promise<TailscaleStatusView>;
  installTailscale(proxyId?: string | null): Promise<TailscaleStatusView>;
  cancelTailscale(): Promise<TailscaleStatusView>;
  loginTailscale(): Promise<TailscaleStatusView>;
  listPeers(): Promise<Readonly<{ peers: readonly PeerNodeView[]; history: readonly PeerExchangeRecord[] }>>;
  createPeerPair(): Promise<PeerPairingTicket>;
  cancelPeerPair(): Promise<RemoteGatewayStatus>;
  connectPeer(input: PeerConnectInput): Promise<PeerNodeView>;
  updatePeer(input: PeerUpdateInput): Promise<PeerNodeView>;
  removePeer(peerId: string): Promise<Readonly<{ ok: true }>>;
  pingPeer(peerId: string): Promise<Readonly<{ peer: PeerNodeView; ok: boolean; rttMs: number | null; detail: string }>>;
  askPeer(input: PeerAskInput): Promise<Readonly<{ record: PeerExchangeRecord; reply: string; peerName: string; latencyMs: number }>>;
}

export function createHostRemote(callBusiness: CallBusinessFn): RemotePeerTransport {
  return {
    getRemoteStatus() {
      return callBusiness({ kind: "remote.status" }, "general");
    },
    configureRemote(patch) {
      return callBusiness({ kind: "remote.configure", patch }, "general");
    },
    createMobilePair() {
      return callBusiness({ kind: "remote.pair.create" }, "general");
    },
    cancelMobilePair() {
      return callBusiness({ kind: "remote.pair.cancel" }, "general");
    },
    revokeRemoteDevice(deviceId) {
      return callBusiness({ kind: "remote.device.revoke", deviceId }, "general");
    },
    revokeAllRemoteDevices() {
      return callBusiness({ kind: "remote.device.revoke_all" }, "general");
    },
    getTailscaleStatus() {
      return callBusiness({ kind: "remote.tailscale.status" }, "general");
    },
    installTailscale(proxyId) {
      return callBusiness(
        {
          kind: "remote.tailscale.install",
          ...(proxyId !== undefined ? { proxyId } : {}),
        },
        "general",
      );
    },
    cancelTailscale() {
      return callBusiness({ kind: "remote.tailscale.cancel" }, "general");
    },
    loginTailscale() {
      return callBusiness({ kind: "remote.tailscale.login" }, "general");
    },
    listPeers() {
      return callBusiness({ kind: "peer.list" }, "general");
    },
    createPeerPair() {
      return callBusiness({ kind: "peer.pair.create" }, "general");
    },
    cancelPeerPair() {
      return callBusiness({ kind: "peer.pair.cancel" }, "general");
    },
    connectPeer(input) {
      return callBusiness(
        {
          kind: "peer.connect",
          ...(input.inviteBundle !== undefined ? { inviteBundle: input.inviteBundle } : {}),
          ...(input.endpoint !== undefined ? { endpoint: input.endpoint } : {}),
          ...(input.code !== undefined ? { code: input.code } : {}),
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.autoApproveOutgoing !== undefined ? { autoApproveOutgoing: input.autoApproveOutgoing } : {}),
        },
        "general",
      );
    },
    updatePeer(input) {
      return callBusiness(
        {
          kind: "peer.update",
          peerId: input.peerId,
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
          ...(input.allowInbound !== undefined ? { allowInbound: input.allowInbound } : {}),
          ...(input.autoApproveOutgoing !== undefined ? { autoApproveOutgoing: input.autoApproveOutgoing } : {}),
        },
        "general",
      );
    },
    removePeer(peerId) {
      return callBusiness({ kind: "peer.remove", peerId }, "general");
    },
    pingPeer(peerId) {
      return callBusiness({ kind: "peer.ping", peerId }, "general");
    },
    askPeer(input) {
      return callBusiness(
        {
          kind: "peer.ask",
          peerId: input.peerId,
          prompt: input.prompt,
          ...(input.timeoutSec !== undefined ? { timeoutSec: input.timeoutSec } : {}),
        },
        "general",
      );
    },
  };
}

export function createDemoRemote(): RemotePeerTransport {
  let cfg: RemoteGatewayConfig = {
    enabled: false,
    bindMode: "tailscale",
    port: 18421,
    nodeName: "MacBook-Pro",
    allowMobileWeb: true,
    allowPeerInbound: true,
  };
  let devices: RemoteGatewayStatus["devices"] = [];
  let peers: PeerNodeView[] = [];
  let history: PeerExchangeRecord[] = [];
  let mobileExpires: number | null = null;
  let peerExpires: number | null = null;
  let tailscale: TailscaleStatusView = {
    platform: "darwin",
    state: "not_installed",
    installed: false,
    running: false,
    ipv4: null,
    version: null,
    authUrl: null,
    downloadPageUrl: "https://tailscale.com/download/mac",
    installPhase: null,
    downloadedBytes: 0,
    totalBytes: null,
    detail: "未检测到 Tailscale，请先安装。",
    lastError: null,
  };

  const currentStatus = (): RemoteGatewayStatus => {
    const primaryUrl = cfg.enabled ? `http://100.64.0.12:${cfg.port}` : null;
    return {
      config: cfg,
      nodeId: "demo000011112222",
      platform: "darwin",
      running: cfg.enabled,
      boundHost: cfg.enabled ? "100.64.0.12" : null,
      boundPort: cfg.enabled ? cfg.port : null,
      addresses: primaryUrl ? [{ kind: cfg.bindMode, label: "Tailscale（示例）", url: primaryUrl, host: "100.64.0.12" }] : [],
      consoleAssetsReady: true,
      lastError: null,
      devices,
      activeMobilePairing: mobileExpires ? { expiresAt: mobileExpires, primaryUrl } : null,
      activePeerPairing: peerExpires ? { expiresAt: peerExpires } : null,
    };
  };

  return {
    async getRemoteStatus() { return currentStatus(); },
    async configureRemote(patch) {
      cfg = { ...cfg, ...patch };
      if (!cfg.enabled) { mobileExpires = null; peerExpires = null; }
      return currentStatus();
    },
    async createMobilePair() {
      mobileExpires = Date.now() + 300_000;
      const st = currentStatus();
      return { code: "DEMO-2345", expiresAt: mobileExpires, urls: st.addresses, primaryUrl: st.addresses[0]?.url ?? null };
    },
    async cancelMobilePair() { mobileExpires = null; return currentStatus(); },
    async revokeRemoteDevice(id) { devices = devices.filter(d => d.id !== id); return currentStatus(); },
    async revokeAllRemoteDevices() { devices = []; return currentStatus(); },
    async getTailscaleStatus() { return tailscale; },
    async installTailscale() {
      if (tailscale.state === "connected") return tailscale;
      tailscale = {
        ...tailscale,
        state: "needs_login",
        installed: true,
        running: false,
        installPhase: "launched",
        downloadedBytes: 24 * 1024 * 1024,
        totalBytes: 24 * 1024 * 1024,
        lastError: null,
        detail: "已打开 Tailscale 官方安装向导，请按系统提示完成安装与账号登录，完成后点击「重新检测」。（演示模式）",
      };
      return tailscale;
    },
    async cancelTailscale() {
      if (tailscale.state !== "installing" || tailscale.installPhase !== "downloading") return tailscale;
      tailscale = {
        ...tailscale,
        state: tailscale.installed ? "needs_login" : "not_installed",
        installPhase: null,
        downloadedBytes: 0,
        totalBytes: null,
        lastError: null,
        detail: "已取消下载，需要时可重新点击安装。",
      };
      return tailscale;
    },
    async loginTailscale() {
      tailscale = {
        ...tailscale,
        state: "connected",
        installed: true,
        running: true,
        ipv4: "100.64.0.12",
        version: "1.82.0",
        authUrl: null,
        installPhase: null,
        lastError: null,
        detail: "Tailscale 已连接。",
      };
      return tailscale;
    },
    async listPeers() { return { peers, history }; },
    async createPeerPair() {
      peerExpires = Date.now() + 300_000;
      const st = currentStatus();
      return {
        code: "PEER-6789", expiresAt: peerExpires, nodeId: st.nodeId, nodeName: cfg.nodeName,
        inviteBundle: "pios-peer://v1/demo-invite", urls: st.addresses,
      };
    },
    async cancelPeerPair() { peerExpires = null; return currentStatus(); },
    async connectPeer(input) {
      const node: PeerNodeView = {
        id: `demo-peer-${peers.length + 1}`,
        remoteNodeId: "abcd1234ef567890",
        name: input.name?.trim() || "演示电脑",
        endpoint: input.endpoint?.trim() || "http://100.64.0.28:18421",
        platform: "darwin",
        enabled: true,
        allowInbound: false,
        autoApproveOutgoing: input.autoApproveOutgoing === true,
        status: "online",
        lastSeenAt: Date.now(),
        lastRttMs: 14,
        lastError: null,
        createdAt: Date.now(),
      };
      peers = [...peers, node];
      return node;
    },
    async updatePeer(input) {
      let target: PeerNodeView | undefined;
      peers = peers.map(p => {
        if (p.id !== input.peerId) return p;
        target = {
          ...p,
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
          ...(input.allowInbound !== undefined ? { allowInbound: input.allowInbound } : {}),
          ...(input.autoApproveOutgoing !== undefined ? { autoApproveOutgoing: input.autoApproveOutgoing } : {}),
        };
        return target;
      });
      return target ?? peers[0]!;
    },
    async removePeer(peerId) { peers = peers.filter(p => p.id !== peerId); return { ok: true }; },
    async pingPeer(peerId) {
      const found = peers.find(p => p.id === peerId) ?? peers[0]!;
      const updated: PeerNodeView = { ...found, status: "online", lastRttMs: 12, lastSeenAt: Date.now(), lastError: null };
      peers = peers.map(p => (p.id === peerId ? updated : p));
      return { peer: updated, ok: true, rttMs: 12, detail: "互联电脑在线" };
    },
    async askPeer(input) {
      const found = peers.find(p => p.id === input.peerId);
      const peerName = found?.name ?? "演示电脑";
      const reply = `【演示回复】${peerName} 已收到：${input.prompt.slice(0, 60)}`;
      const rec: PeerExchangeRecord = {
        id: `demo-ex-${history.length + 1}`,
        peerId: input.peerId,
        peerName,
        direction: "outbound",
        promptSnippet: input.prompt.slice(0, 120),
        replySnippet: reply,
        status: "ok",
        latencyMs: 128,
        createdAt: Date.now(),
      };
      history = [rec, ...history].slice(0, 50);
      return { record: rec, reply, peerName, latencyMs: 128 };
    },
  };
}
