import { useCallback, useEffect } from "react";
import type { ProxyProfile } from "@pios/contracts";
import type { RemotePeerTransport } from "../api/host-remote.ts";
import { useRemotePeerActions } from "../state/useRemotePeerActions.ts";
import { PeerConnectPanel } from "./PeerConnectPanel.tsx";
import { RemoteGatewayCard } from "./RemoteGatewayCard.tsx";

export interface RemoteAndPeersSectionProps {
  readonly remoteTransport: RemotePeerTransport | null;
  readonly proxies?: readonly ProxyProfile[] | undefined;
  readonly isRemoteSession?: boolean | undefined;
  readonly onShowToast?: ((msg: string) => void) | undefined;
}

export function RemoteAndPeersSection({
  remoteTransport,
  proxies = [],
  isRemoteSession = false,
  onShowToast,
}: RemoteAndPeersSectionProps) {
  const actions = useRemotePeerActions(remoteTransport, onShowToast, isRemoteSession);
  const { refreshAll } = actions;

  useEffect(() => {
    void refreshAll();
  }, [refreshAll]);

  const handleCopy = useCallback((text: string, label: string) => {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(text).then(
        () => onShowToast?.(`已复制${label}`),
        () => onShowToast?.(`未能自动复制${label}，请手动选中复制`),
      );
      return;
    }
    onShowToast?.(`请手动复制${label}`);
  }, [onShowToast]);

  return (
    <div role="tabpanel" className="models-tabpanel" data-models-panel="remote" data-remote-and-peers="true">
      {isRemoteSession && (
        <div className="remote-settings-banner" role="status" data-remote-readonly-notice="true">
          当前通过手机/远程网页连接，远程开关、手机配对码生成与双机互联配置仅限在本机电脑桌面端修改。
        </div>
      )}

      {!remoteTransport && (
        <div className="notice-box" role="status">
          当前运行环境未连接远程与互联服务，请在 PiOS 桌面端打开此页面进行配置。
        </div>
      )}

      {actions.errorMsg && (
        <div className="release-warn-box" role="alert">
          {actions.errorMsg}
        </div>
      )}

      <RemoteGatewayCard
        status={actions.status}
        tailscale={actions.tailscale}
        proxies={proxies}
        isRemoteSession={isRemoteSession}
        mobileTicket={actions.mobileTicket}
        mobileRemainingSec={actions.mobileRemainingSec}
        busyKey={actions.busyKey}
        disabled={!remoteTransport || isRemoteSession}
        onConfigure={actions.configure}
        onCreatePair={actions.createMobilePair}
        onCancelPair={actions.cancelMobilePair}
        onRevokeDevice={actions.revokeDevice}
        onRevokeAll={actions.revokeAllDevices}
        onRefreshTailscale={actions.refreshTailscale}
        onInstallTailscale={actions.installTailscale}
        onLoginTailscale={actions.loginTailscale}
        onCopy={handleCopy}
      />

      <PeerConnectPanel
        status={actions.status}
        peers={actions.peers}
        history={actions.history}
        peerTicket={actions.peerTicket}
        peerRemainingSec={actions.peerRemainingSec}
        busyKey={actions.busyKey}
        askResults={actions.askResults}
        disabled={!remoteTransport || isRemoteSession}
        onCreatePeerPair={actions.createPeerPair}
        onCancelPeerPair={actions.cancelPeerPair}
        onConnectPeer={actions.connectPeer}
        onUpdatePeer={actions.updatePeer}
        onRemovePeer={actions.removePeer}
        onPingPeer={actions.pingPeer}
        onAskPeer={actions.askPeer}
        onCopy={handleCopy}
      />
    </div>
  );
}
