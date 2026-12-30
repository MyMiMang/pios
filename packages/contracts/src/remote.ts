export type RemoteBindMode = "loopback" | "tailscale" | "lan";
export type RemoteGatewayConfig = Readonly<{
  enabled: boolean; bindMode: RemoteBindMode; port: number; nodeName: string; allowMobileWeb: boolean; allowPeerInbound: boolean;
}>;
export type RemoteAddressHint = Readonly<{ kind: RemoteBindMode; label: string; url: string; host: string }>;
export type RemoteDeviceView = Readonly<{
  id: string; name: string; userAgent: string; createdAt: number; lastSeenAt: number; lastIp: string | null;
}>;
export type RemotePairingTicket = Readonly<{
  code: string; expiresAt: number; urls: readonly RemoteAddressHint[]; primaryUrl: string | null;
}>;
export type PeerPairingTicket = Readonly<{
  code: string; expiresAt: number; nodeId: string; nodeName: string; inviteBundle: string; urls: readonly RemoteAddressHint[];
}>;
export type RemoteGatewayStatus = Readonly<{
  config: RemoteGatewayConfig; nodeId: string; platform: string; running: boolean; boundHost: string | null; boundPort: number | null;
  addresses: readonly RemoteAddressHint[]; consoleAssetsReady: boolean; lastError: string | null; devices: readonly RemoteDeviceView[];
  activeMobilePairing: Readonly<{ expiresAt: number; primaryUrl: string | null }> | null;
  activePeerPairing: Readonly<{ expiresAt: number }> | null;
}>;
export type PeerNodeStatus = "unknown" | "online" | "offline" | "auth_failed";
export type PeerNodeView = Readonly<{
  id: string; remoteNodeId: string; name: string; endpoint: string; platform: string | null; enabled: boolean;
  allowInbound: boolean; autoApproveOutgoing: boolean; status: PeerNodeStatus; lastSeenAt: number | null;
  lastRttMs: number | null; lastError: string | null; createdAt: number;
}>;
export type PeerExchangeRecord = Readonly<{
  id: string; peerId: string; peerName: string; direction: "outbound" | "inbound"; promptSnippet: string;
  replySnippet: string | null; status: "ok" | "timeout" | "denied" | "loop_blocked" | "error"; latencyMs: number; createdAt: number;
}>;
export type TailscaleSetupState = "not_installed" | "installing" | "needs_login" | "connected" | "unsupported";
export type TailscaleInstallPhase = "downloading" | "launching" | "launched" | "error";
export type TailscaleStatusView = Readonly<{
  platform: string; state: TailscaleSetupState; installed: boolean; running: boolean;
  ipv4: string | null; version: string | null; authUrl: string | null; downloadPageUrl: string;
  installPhase: TailscaleInstallPhase | null; downloadedBytes: number; totalBytes: number | null;
  detail: string; lastError: string | null;
}>;
export type RemoteAndPeerCommand = Readonly<
  | { kind: "remote.tailscale.status" } | { kind: "remote.tailscale.install"; proxyId?: string | null }
  | { kind: "remote.tailscale.cancel" } | { kind: "remote.tailscale.login" }
  | { kind: "remote.status" } | { kind: "remote.configure"; patch: Partial<RemoteGatewayConfig> }
  | { kind: "remote.pair.create" } | { kind: "remote.pair.cancel" }
  | { kind: "remote.device.revoke"; deviceId: string } | { kind: "remote.device.revoke_all" }
  | { kind: "peer.list" } | { kind: "peer.pair.create" } | { kind: "peer.pair.cancel" }
  | { kind: "peer.connect"; inviteBundle?: string; endpoint?: string; code?: string; name?: string; autoApproveOutgoing?: boolean }
  | { kind: "peer.update"; peerId: string; name?: string; enabled?: boolean; allowInbound?: boolean; autoApproveOutgoing?: boolean }
  | { kind: "peer.remove"; peerId: string } | { kind: "peer.ping"; peerId: string }
  | { kind: "peer.ask"; peerId: string; prompt: string; timeoutSec?: number }
>;
export type RemoteAndPeerReplies = {
  "remote.tailscale.status": TailscaleStatusView; "remote.tailscale.install": TailscaleStatusView;
  "remote.tailscale.cancel": TailscaleStatusView; "remote.tailscale.login": TailscaleStatusView;
  "remote.status": RemoteGatewayStatus; "remote.configure": RemoteGatewayStatus;
  "remote.pair.create": RemotePairingTicket; "remote.pair.cancel": RemoteGatewayStatus;
  "remote.device.revoke": RemoteGatewayStatus; "remote.device.revoke_all": RemoteGatewayStatus;
  "peer.list": Readonly<{ peers: readonly PeerNodeView[]; history: readonly PeerExchangeRecord[] }>;
  "peer.pair.create": PeerPairingTicket; "peer.pair.cancel": RemoteGatewayStatus;
  "peer.connect": PeerNodeView; "peer.update": PeerNodeView; "peer.remove": Readonly<{ ok: true }>;
  "peer.ping": Readonly<{ peer: PeerNodeView; ok: boolean; rttMs: number | null; detail: string }>;
  "peer.ask": Readonly<{ record: PeerExchangeRecord; reply: string; peerName: string; latencyMs: number }>;
};

export function isRemotePeerCommandName(name: string): boolean {
  const normalized = name.normalize("NFKC").replaceAll("__", ".").toLowerCase();
  return /^(?:remote|peer)(?:\.|$)/.test(normalized);
}
