import { CompanyError } from "../../packages/company/src/index.ts";
import type { BusinessCommand, RemoteAndPeerCommand, RemoteAndPeerReplies } from "../../packages/contracts/src/index.ts";
import type { RemoteGateway } from "./remote-gateway.ts";

// Same authenticated command path as decision.respond, not gateway management.
export const HEAD_DECISION_FIELDS = { "head.decision.list": "", "head.decision.respond": "id expectedEpoch targetRev action optionId? answer?" } as const;
export const REMOTE_PEER_FIELDS: Readonly<Record<RemoteAndPeerCommand["kind"], string>> = {
  "remote.tailscale.status": "", "remote.tailscale.install": "proxyId?", "remote.tailscale.cancel": "", "remote.tailscale.login": "",
  "remote.status": "", "remote.configure": "patch", "remote.pair.create": "", "remote.pair.cancel": "",
  "remote.device.revoke": "deviceId", "remote.device.revoke_all": "", "peer.list": "",
  "peer.pair.create": "", "peer.pair.cancel": "", "peer.connect": "inviteBundle? endpoint? code? name? autoApproveOutgoing?",
  "peer.update": "peerId name? enabled? allowInbound? autoApproveOutgoing?", "peer.remove": "peerId",
  "peer.ping": "peerId", "peer.ask": "peerId prompt timeoutSec?",
};
export function isRemotePeerCommand(c: BusinessCommand): c is RemoteAndPeerCommand {
  return Object.hasOwn(REMOTE_PEER_FIELDS, c.kind);
}
export function createRemotePeerHandlers(g?: RemoteGateway) {
  return async (c: RemoteAndPeerCommand, signal?: AbortSignal): Promise<RemoteAndPeerReplies[RemoteAndPeerCommand["kind"]]> => {
    if (!g) throw new CompanyError("unavailable", "远程服务尚未就绪");
    for (const k of ["autoApproveOutgoing", "allowInbound", "enabled"] as const)
      if (Object.hasOwn(c, k) && typeof Reflect.get(c, k) !== "boolean") throw new CompanyError("bad_request", "开关应为布尔值");
    switch (c.kind) {
      case "remote.tailscale.status": return g.tailscaleStatus();
      case "remote.tailscale.install": return g.tailscaleInstall(c.proxyId);
      case "remote.tailscale.cancel": return g.tailscaleCancel();
      case "remote.tailscale.login": return g.tailscaleLogin();
      case "remote.status": return g.status();
      case "remote.configure": return g.configure(c.patch);
      case "remote.pair.create": return g.createMobileTicket();
      case "remote.pair.cancel": return g.cancelTicket("mobile");
      case "remote.device.revoke": return g.revoke(c.deviceId);
      case "remote.device.revoke_all": return g.revoke();
      case "peer.list": return g.listPeers();
      case "peer.pair.create": return g.createPeerTicket();
      case "peer.pair.cancel": return g.cancelTicket("peer");
      case "peer.connect": return g.connectPeer(c, signal);
      case "peer.update": return g.updatePeer(c);
      case "peer.remove": return g.removePeer(c.peerId);
      case "peer.ping": return g.pingPeer(c.peerId, signal);
      case "peer.ask": return g.askPeer(c.peerId, c.prompt, c.timeoutSec, signal);
    }
  };
}
