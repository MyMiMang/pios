import { useEffect, useMemo, useState } from "react";
import type {
  ProxyProfile, RemoteBindMode, RemoteGatewayConfig, RemoteGatewayStatus,
  RemotePairingTicket, TailscaleStatusView,
} from "@pios/contracts";
import { formatShortDateTime } from "../api/tools-admin-format.ts";
import { buildQrSvgPayload } from "../utils/qr-svg.ts";
import { SettingHelpTip } from "./SettingHelpTip.tsx";
import { TailscaleSetupRow } from "./TailscaleSetupRow.tsx";

const NOOP_ASYNC = async (): Promise<boolean> => false;

export interface RemoteGatewayCardProps {
  readonly status: RemoteGatewayStatus | null;
  readonly tailscale?: TailscaleStatusView | null | undefined;
  readonly proxies?: readonly ProxyProfile[] | undefined;
  readonly isRemoteSession?: boolean | undefined;
  readonly mobileTicket: RemotePairingTicket | null;
  readonly mobileRemainingSec: number;
  readonly busyKey: string | null;
  readonly disabled?: boolean | undefined;
  readonly onConfigure: (patch: Partial<RemoteGatewayConfig>, toast?: string) => Promise<boolean>;
  readonly onCreatePair: () => Promise<boolean>;
  readonly onCancelPair: () => Promise<boolean>;
  readonly onRevokeDevice: (deviceId: string) => Promise<boolean>;
  readonly onRevokeAll: () => Promise<boolean>;
  readonly onRefreshTailscale?: (() => Promise<boolean>) | undefined;
  readonly onInstallTailscale?: ((proxyId?: string | null) => Promise<boolean>) | undefined;
  readonly onCancelTailscale?: (() => Promise<boolean>) | undefined;
  readonly onLoginTailscale?: (() => Promise<boolean>) | undefined;
  readonly onCopy: (text: string, label: string) => void;
}

const BIND_MODES: readonly (readonly [RemoteBindMode, string])[] = [
  ["tailscale", "Tailscale 优先（推荐）"],
  ["lan", "局域网"],
  ["loopback", "仅本机"],
];

function formatCountdown(sec: number): string {
  const safe = Math.max(0, Math.floor(sec));
  const mm = String(Math.floor(safe / 60)).padStart(2, "0");
  const ss = String(safe % 60).padStart(2, "0");
  return `${mm}:${ss}`;
}

export function RemoteGatewayCard({
  status,
  tailscale = null,
  proxies = [],
  isRemoteSession = false,
  mobileTicket,
  mobileRemainingSec,
  busyKey,
  disabled = false,
  onConfigure,
  onCreatePair,
  onCancelPair,
  onRevokeDevice,
  onRevokeAll,
  onRefreshTailscale,
  onInstallTailscale,
  onCancelTailscale,
  onLoginTailscale,
  onCopy,
}: RemoteGatewayCardProps) {
  const cfg = status?.config ?? null;
  const [nodeName, setNodeName] = useState(() => cfg?.nodeName ?? "PiOS");
  const [portText, setPortText] = useState(() => String(cfg?.port ?? 18421));
  const [bindMode, setBindMode] = useState<RemoteBindMode>(() => cfg?.bindMode ?? "tailscale");
  const [allowMobileWeb, setAllowMobileWeb] = useState(() => cfg?.allowMobileWeb ?? true);
  const [allowPeerInbound, setAllowPeerInbound] = useState(() => cfg?.allowPeerInbound ?? true);
  const [portErr, setPortErr] = useState<string | null>(null);

  useEffect(() => {
    if (!cfg) return;
    setNodeName(cfg.nodeName);
    setPortText(String(cfg.port));
    setBindMode(cfg.bindMode);
    setAllowMobileWeb(cfg.allowMobileWeb);
    setAllowPeerInbound(cfg.allowPeerInbound);
  }, [cfg]);

  const enabled = cfg?.enabled === true;
  const running = status?.running === true;
  const locked = disabled || busyKey !== null;

  const mobileQrUrl = useMemo(() => {
    if (!mobileTicket?.primaryUrl) return null;
    return `${mobileTicket.primaryUrl.replace(/\/+$/, "")}/#code=${mobileTicket.code}`;
  }, [mobileTicket]);
  const qrPayload = useMemo(() => (mobileQrUrl ? buildQrSvgPayload(mobileQrUrl) : null), [mobileQrUrl]);

  const handleSaveConfig = () => {
    setPortErr(null);
    const cleanName = nodeName.trim();
    if (!cleanName || cleanName.length > 48) {
      setPortErr("节点名称不能为空且不超过 48 个字符。");
      return;
    }
    const parsedPort = Number(portText.trim());
    if (!Number.isInteger(parsedPort) || (parsedPort !== 0 && (parsedPort < 1024 || parsedPort > 65535))) {
      setPortErr("端口请填写 1024–65535 之间的整数（默认 18421）。");
      return;
    }
    void onConfigure({
      nodeName: cleanName,
      port: parsedPort,
      bindMode,
      allowMobileWeb,
      allowPeerInbound,
    });
  };

  return (
    <section className="set-card" id="settings-remote-gateway-card" data-remote-gateway-card="true">
      <div className="set-card-title">
        <span>手机与网页远程访问</span>
        <span className={`tag ${running ? "tag-ok" : ""}`} data-remote-gateway-state={running ? "running" : "off"}>
          {running ? "监听中" : enabled ? "待就绪" : "未开启"}
        </span>
      </div>

      <div className="set-row">
        <div>
          <div className="set-row-name">
            <span>开启远程接入服务</span>
            <SettingHelpTip
              label="远程接入服务说明"
              text="默认关闭，按需开启。开启后可通过 Tailscale 或局域网在手机浏览器打开完整 PiOS，或与另一台电脑互联协作；高危安全配置仍仅限本机桌面端修改。"
            />
          </div>
          <div className="set-row-desc">默认关闭，按需开启后支持手机浏览器接入与双机互联</div>
        </div>
        <button
          type="button"
          className="switch-btn"
          role="switch"
          aria-checked={enabled}
          aria-label="开启远程接入服务"
          data-remote-gateway-toggle="true"
          disabled={locked || !cfg}
          onClick={() => void onConfigure(
            { enabled: !enabled },
            !enabled ? "已开启远程接入服务" : "已关闭远程接入服务并停止监听",
          )}
        />
      </div>

      <div className="set-row">
        <div>
          <div className="set-row-name">
            <span>网络监听范围</span>
            <SettingHelpTip
              label="网络监听范围说明"
              text="推荐「Tailscale 优先」：仅监听本机 Tailscale 虚拟网卡，外出也能点对点加密直连；「局域网」监听本地 Wi-Fi/以太网；「仅本机」只接受本机回环访问。"
            />
          </div>
          <div className="set-row-desc">优先走 Tailscale 加密私网，局域网仅建议可信环境使用</div>
        </div>
        <div className="seg-group" role="group" aria-label="远程网络绑定模式" style={{ flexWrap: "wrap" }}>
          {BIND_MODES.map(([mode, label]) => (
            <button
              key={mode}
              type="button"
              className="seg-btn"
              data-remote-bind-mode={mode}
              aria-pressed={bindMode === mode}
              disabled={locked}
              onClick={() => setBindMode(mode)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {bindMode === "lan" && (
        <div className="notice-box" role="status" data-remote-lan-warning="true">
          仅建议在可信家庭或办公局域网使用；跨网远程推荐安装 Tailscale 并切换回「Tailscale 优先」。
        </div>
      )}

      {!isRemoteSession && tailscale && (
        <TailscaleSetupRow
          tailscale={tailscale}
          proxies={proxies}
          busyKey={busyKey}
          disabled={disabled}
          onRefresh={onRefreshTailscale ?? NOOP_ASYNC}
          onInstall={onInstallTailscale ?? NOOP_ASYNC}
          onCancel={onCancelTailscale}
          onLogin={onLoginTailscale ?? NOOP_ASYNC}
        />
      )}

      <div className="remote-form-grid">
        <label className="field-label">
          <span>本机节点名称</span>
          <input
            type="text"
            className="text-input"
            data-remote-node-name="true"
            maxLength={48}
            disabled={locked}
            value={nodeName}
            placeholder="例如：公司 MacBook"
            onChange={e => setNodeName(e.target.value)}
          />
        </label>
        <label className="field-label">
          <span>服务端口</span>
          <input
            type="number"
            className="text-input"
            data-remote-port="true"
            min={1024}
            max={65535}
            disabled={locked}
            value={portText}
            onChange={e => setPortText(e.target.value)}
          />
        </label>
      </div>

      <div className="set-row">
        <div>
          <div className="set-row-name">允许手机网页访问</div>
          <div className="set-row-desc">允许通过配对码在手机或平板浏览器打开 PiOS</div>
        </div>
        <button
          type="button"
          className="switch-btn"
          role="switch"
          aria-checked={allowMobileWeb}
          aria-label="允许手机网页访问"
          data-remote-allow-mobile="true"
          disabled={locked}
          onClick={() => setAllowMobileWeb(v => !v)}
        />
      </div>

      <div className="set-row">
        <div>
          <div className="set-row-name">允许互联电脑接入</div>
          <div className="set-row-desc">允许已配对的另一台 PiOS 电脑向本机发消息或检测在线</div>
        </div>
        <button
          type="button"
          className="switch-btn"
          role="switch"
          aria-checked={allowPeerInbound}
          aria-label="允许互联电脑接入"
          data-remote-allow-peer="true"
          disabled={locked}
          onClick={() => setAllowPeerInbound(v => !v)}
        />
      </div>

      {portErr && <div className="release-warn-box" role="alert">{portErr}</div>}

      <div className="remote-action-row">
        <button
          type="button"
          className="btn btn-sm btn-primary"
          data-remote-save-config="true"
          disabled={locked || !cfg}
          onClick={handleSaveConfig}
        >
          {busyKey === "configure" ? "保存中…" : "保存远程配置"}
        </button>
      </div>

      {status?.lastError && (
        <div className="release-warn-box" role="alert" data-remote-last-error="true">
          {status.lastError}
        </div>
      )}

      {running && !status.consoleAssetsReady && (
        <div className="notice-box" role="status">
          远程网页静态资源尚未构建，手机浏览器暂无法加载界面（仅双机接口可用）。
        </div>
      )}

      {status && status.addresses.length > 0 && (
        <div className="remote-addr-list" data-remote-addresses="true">
          <div className="set-row-name">当前可用访问地址</div>
          {status.addresses.map(addr => (
            <div key={addr.url} className="remote-addr-row" data-remote-addr-kind={addr.kind}>
              <div className="remote-addr-meta">
                <span className="set-row-desc">{addr.label}</span>
                <span className="remote-addr-url">{addr.url}</span>
              </div>
              <button
                type="button"
                className="btn btn-sm btn-soft"
                onClick={() => onCopy(addr.url, "访问地址")}
              >
                复制地址
              </button>
            </div>
          ))}
        </div>
      )}

      <div className="set-row" data-remote-mobile-pair="true">
        <div>
          <div className="set-row-name">手机端配对登录</div>
          <div className="set-row-desc">生成一次性 8 位配对码与二维码，5 分钟内有效</div>
        </div>
        <div className="remote-action-row">
          <button
            type="button"
            className="btn btn-sm btn-primary"
            data-remote-create-mobile-pair="true"
            disabled={locked || !running || !cfg?.allowMobileWeb}
            onClick={() => void onCreatePair()}
          >
            {busyKey === "mobile-pair" ? "生成中…" : "生成手机配对码"}
          </button>
          {(mobileTicket || status?.activeMobilePairing) && (
            <button
              type="button"
              className="btn btn-sm"
              data-remote-cancel-mobile-pair="true"
              disabled={locked}
              onClick={() => void onCancelPair()}
            >
              取消配对
            </button>
          )}
        </div>
      </div>

      {mobileTicket && mobileRemainingSec > 0 && (
        <div className="remote-pair-ticket" data-remote-mobile-ticket="true">
          {qrPayload && (
            <div className="remote-qr-box" aria-label="手机扫码配对二维码" data-remote-mobile-qr="true">
              <svg
                className="remote-qr-svg"
                viewBox={qrPayload.viewBox}
                width={168}
                height={168}
                role="img"
                aria-label="手机扫码直连二维码"
                shapeRendering="crispEdges"
              >
                <rect
                  x={-qrPayload.quietZone}
                  y={-qrPayload.quietZone}
                  width={qrPayload.size + qrPayload.quietZone * 2}
                  height={qrPayload.size + qrPayload.quietZone * 2}
                  fill="#ffffff"
                />
                <path d={qrPayload.path} fill="#111111" />
              </svg>
            </div>
          )}
          <div className="remote-ticket-info">
            <div className="set-row-desc">一次性配对码（剩余 {formatCountdown(mobileRemainingSec)}）</div>
            <div className="remote-code-display" data-remote-mobile-code="true">{mobileTicket.code}</div>
            {mobileQrUrl && (
              <div className="remote-invite-box">{mobileQrUrl}</div>
            )}
            <div className="remote-action-row">
              <button
                type="button"
                className="btn btn-sm btn-soft"
                onClick={() => onCopy(mobileTicket.code, "配对码")}
              >
                复制配对码
              </button>
              {mobileQrUrl && (
                <button
                  type="button"
                  className="btn btn-sm btn-soft"
                  data-remote-copy-mobile-link="true"
                  onClick={() => onCopy(mobileQrUrl, "手机访问链接")}
                >
                  复制手机访问链接
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {!mobileTicket && status?.activeMobilePairing && mobileRemainingSec > 0 && (
        <div className="notice-box" role="status">
          当前有一个生效中的手机配对码（剩余 {formatCountdown(mobileRemainingSec)}），如需查看新二维码请点击「生成手机配对码」覆盖刷新。
        </div>
      )}

      <div className="set-row">
        <div>
          <div className="set-row-name">已登录手机 / 网页设备</div>
          <div className="set-row-desc">
            {status && status.devices.length > 0
              ? `共 ${status.devices.length} 台已授权设备，可随时单独踢下线`
              : "暂无已登录的远程网页设备"}
          </div>
        </div>
        {status && status.devices.length > 0 && (
          <button
            type="button"
            className="btn btn-sm btn-danger-ghost"
            data-remote-revoke-all="true"
            disabled={locked}
            onClick={() => void onRevokeAll()}
          >
            全部踢出
          </button>
        )}
      </div>

      {status && status.devices.length > 0 && (
        <div className="remote-device-list" data-remote-devices-list="true">
          {status.devices.map(dev => (
            <div key={dev.id} className="remote-device-row" data-remote-device-id={dev.id}>
              <div>
                <div className="set-row-name">{dev.name}</div>
                <div className="set-row-desc">
                  最近活跃：{formatShortDateTime(dev.lastSeenAt)}
                  {dev.lastIp ? ` · IP ${dev.lastIp}` : ""}
                </div>
              </div>
              <button
                type="button"
                className="btn btn-sm btn-danger-ghost"
                data-remote-revoke-device={dev.id}
                disabled={locked}
                onClick={() => void onRevokeDevice(dev.id)}
              >
                踢下线
              </button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
