import { useState } from "react";
import type {
  PeerExchangeRecord, PeerNodeView, PeerPairingTicket, RemoteGatewayStatus,
} from "@pios/contracts";
import type { PeerConnectInput, PeerUpdateInput } from "../api/host-remote.ts";
import { formatPlatformLabel, normalizePairingCodeInput } from "../api/remote-web-client.ts";
import { formatShortDateTime } from "../api/tools-admin-format.ts";
import type { PeerAskPreviewResult } from "../state/useRemotePeerActions.ts";
import { SettingHelpTip } from "./SettingHelpTip.tsx";

export interface PeerConnectPanelProps {
  readonly status: RemoteGatewayStatus | null;
  readonly peers: readonly PeerNodeView[];
  readonly history: readonly PeerExchangeRecord[];
  readonly peerTicket: PeerPairingTicket | null;
  readonly peerRemainingSec: number;
  readonly busyKey: string | null;
  readonly askResults: Readonly<Record<string, PeerAskPreviewResult>>;
  readonly disabled?: boolean | undefined;
  readonly onCreatePeerPair: () => Promise<boolean>;
  readonly onCancelPeerPair: () => Promise<boolean>;
  readonly onConnectPeer: (input: PeerConnectInput) => Promise<boolean>;
  readonly onUpdatePeer: (input: PeerUpdateInput, toast?: string) => Promise<boolean>;
  readonly onRemovePeer: (peerId: string) => Promise<boolean>;
  readonly onPingPeer: (peerId: string) => Promise<boolean>;
  readonly onAskPeer: (peerId: string, prompt: string) => Promise<boolean>;
  readonly onCopy: (text: string, label: string) => void;
}

function formatCountdown(sec: number): string {
  const safe = Math.max(0, Math.floor(sec));
  return `${String(Math.floor(safe / 60)).padStart(2, "0")}:${String(safe % 60).padStart(2, "0")}`;
}

function peerStatusBadge(peer: PeerNodeView): { readonly label: string; readonly cls: string } {
  if (peer.status === "online") {
    return {
      label: peer.lastRttMs !== null ? `在线 · ${peer.lastRttMs}ms` : "在线",
      cls: "tag tag-ok",
    };
  }
  if (peer.status === "auth_failed") return { label: "认证失败", cls: "tag tag-warn" };
  if (peer.status === "offline") return { label: "离线", cls: "tag" };
  return { label: "未检测", cls: "tag" };
}

function exchangeStatusBadge(st: PeerExchangeRecord["status"]): { readonly label: string; readonly cls: string } {
  switch (st) {
    case "ok": return { label: "成功", cls: "tag tag-ok" };
    case "loop_blocked": return { label: "已拦循环", cls: "tag tag-warn" };
    case "denied": return { label: "需审批/拒绝", cls: "tag tag-warn" };
    case "timeout": return { label: "超时", cls: "tag tag-warn" };
    default: return { label: "失败", cls: "tag" };
  }
}

export function PeerConnectPanel({
  status,
  peers,
  history,
  peerTicket,
  peerRemainingSec,
  busyKey,
  askResults,
  disabled = false,
  onCreatePeerPair,
  onCancelPeerPair,
  onConnectPeer,
  onUpdatePeer,
  onRemovePeer,
  onPingPeer,
  onAskPeer,
  onCopy,
}: PeerConnectPanelProps) {
  const [connectMode, setConnectMode] = useState<"invite" | "manual">("invite");
  const [inviteBundle, setInviteBundle] = useState("");
  const [endpoint, setEndpoint] = useState("");
  const [pairCode, setPairCode] = useState("");
  const [aliasName, setAliasName] = useState("");
  const [autoApprove, setAutoApprove] = useState(false);
  const [connectErr, setConnectErr] = useState<string | null>(null);
  const [askOpenId, setAskOpenId] = useState<string | null>(null);
  const [askDraft, setAskDraft] = useState("");
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);

  const running = status?.running === true;
  const allowInbound = status?.config.allowPeerInbound === true;
  const locked = disabled || busyKey !== null;

  const handleConnect = async () => {
    setConnectErr(null);
    const cleanName = aliasName.trim() || undefined;
    if (connectMode === "invite") {
      const cleanBundle = inviteBundle.trim();
      if (!cleanBundle) {
        setConnectErr("请粘贴另一台电脑生成的 pios-peer:// 邀请串。");
        return;
      }
      const ok = await onConnectPeer({
        inviteBundle: cleanBundle,
        ...(cleanName ? { name: cleanName } : {}),
        autoApproveOutgoing: autoApprove,
      });
      if (ok) { setInviteBundle(""); setAliasName(""); setAutoApprove(false); }
      return;
    }
    const cleanEp = endpoint.trim();
    const cleanCode = normalizePairingCodeInput(pairCode);
    if (!/^https?:\/\//i.test(cleanEp)) {
      setConnectErr("对方电脑地址须以 http:// 或 https:// 开头。");
      return;
    }
    if (cleanCode.replace(/[^a-z0-9]/gi, "").length !== 8) {
      setConnectErr("请输入 8 位配对码。");
      return;
    }
    const ok = await onConnectPeer({
      endpoint: cleanEp,
      code: cleanCode,
      ...(cleanName ? { name: cleanName } : {}),
      autoApproveOutgoing: autoApprove,
    });
    if (ok) { setEndpoint(""); setPairCode(""); setAliasName(""); setAutoApprove(false); }
  };

  const handleSendAsk = async (peerId: string) => {
    const cleanPrompt = askDraft.trim();
    if (!cleanPrompt) return;
    const ok = await onAskPeer(peerId, cleanPrompt);
    if (ok) setAskDraft("");
  };

  return (
    <section className="set-card" id="settings-peer-connect-card" data-peer-connect-panel="true">
      <div className="set-card-title">
        <span>双机 PiOS 互联互通</span>
        <span className="tag">{peers.length > 0 ? `${peers.length} 台已互联` : "未配对"}</span>
      </div>

      <div className="set-row" data-peer-invite-section="true">
        <div>
          <div className="set-row-name">
            <span>让另一台 PiOS 连我</span>
            <SettingHelpTip
              label="生成电脑互联邀请说明"
              text="生成一次性 5 分钟有效邀请串，复制到另一台电脑的 PiOS 里粘贴即可完成签名密钥交换，后续所有跨机通信自动 HMAC 签名防重放。"
            />
          </div>
          <div className="set-row-desc">生成一次性邀请串给另一台电脑粘贴接入</div>
        </div>
        <div className="remote-action-row">
          <button
            type="button"
            className="btn btn-sm btn-primary"
            data-peer-create-invite="true"
            disabled={locked || !running || !allowInbound}
            onClick={() => void onCreatePeerPair()}
          >
            {busyKey === "peer-pair" ? "生成中…" : "生成电脑互联邀请"}
          </button>
          {(peerTicket || status?.activePeerPairing) && (
            <button
              type="button"
              className="btn btn-sm"
              data-peer-cancel-invite="true"
              disabled={locked}
              onClick={() => void onCancelPeerPair()}
            >
              取消邀请
            </button>
          )}
        </div>
      </div>

      {peerTicket && peerRemainingSec > 0 && (
        <div className="remote-pair-ticket" data-peer-invite-ticket="true">
          <div className="remote-ticket-info">
            <div className="set-row-desc">
              一次性互联邀请（剩余 {formatCountdown(peerRemainingSec)}）· 配对码 {peerTicket.code}
            </div>
            <div className="remote-invite-box" data-peer-invite-bundle="true">{peerTicket.inviteBundle}</div>
            {peerTicket.urls.length > 0 && (
              <div className="set-row-desc">
                可用地址：{peerTicket.urls.map(u => u.url).join(" · ")}
              </div>
            )}
            <div className="remote-action-row">
              <button
                type="button"
                className="btn btn-sm btn-soft"
                data-peer-copy-invite="true"
                onClick={() => onCopy(peerTicket.inviteBundle, "电脑互联邀请串")}
              >
                一键复制邀请串
              </button>
              <button
                type="button"
                className="btn btn-sm btn-soft"
                onClick={() => onCopy(peerTicket.code, "互联配对码")}
              >
                复制配对码
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="set-row" data-peer-connect-section="true">
        <div>
          <div className="set-row-name">连接另一台电脑上的 PiOS</div>
          <div className="set-row-desc">单向配对后你可主动派活给对方；如需双方互派，请在另一台电脑也配对一次</div>
        </div>
        <div className="seg-group" role="group" aria-label="连接方式">
          <button
            type="button"
            className="seg-btn"
            data-peer-connect-mode="invite"
            aria-pressed={connectMode === "invite"}
            disabled={locked}
            onClick={() => { setConnectMode("invite"); setConnectErr(null); }}
          >
            粘贴邀请串（推荐）
          </button>
          <button
            type="button"
            className="seg-btn"
            data-peer-connect-mode="manual"
            aria-pressed={connectMode === "manual"}
            disabled={locked}
            onClick={() => { setConnectMode("manual"); setConnectErr(null); }}
          >
            手动填地址与配对码
          </button>
        </div>
      </div>

      <div className="inline-form-box" style={{ padding: 14, display: "flex", flexDirection: "column", gap: 10 }}>
        {connectMode === "invite" ? (
          <label className="field-label">
            <span>互联邀请串</span>
            <input
              type="text"
              className="text-input"
              data-peer-invite-input="true"
              disabled={locked}
              value={inviteBundle}
              placeholder="粘贴对方生成的 pios-peer://v1/..."
              onChange={e => setInviteBundle(e.target.value)}
            />
          </label>
        ) : (
          <div className="remote-form-grid">
            <label className="field-label">
              <span>对方电脑地址</span>
              <input
                type="url"
                className="text-input"
                data-peer-endpoint-input="true"
                disabled={locked}
                value={endpoint}
                placeholder="例如：http://100.64.0.28:18421"
                onChange={e => setEndpoint(e.target.value)}
              />
            </label>
            <label className="field-label">
              <span>8 位配对码</span>
              <input
                type="text"
                className="text-input"
                data-peer-code-input="true"
                maxLength={9}
                disabled={locked}
                value={pairCode}
                placeholder="ABCD-2345"
                onChange={e => setPairCode(normalizePairingCodeInput(e.target.value))}
              />
            </label>
          </div>
        )}

        <label className="field-label">
          <span>备注名（可选）</span>
          <input
            type="text"
            className="text-input"
            data-peer-alias-input="true"
            maxLength={48}
            disabled={locked}
            value={aliasName}
            placeholder="留空则使用对方电脑节点名"
            onChange={e => setAliasName(e.target.value)}
          />
        </label>

        <div className="set-row" style={{ paddingTop: 6, paddingBottom: 4 }}>
          <div>
            <div className="set-row-name">发任务时免弹确认卡</div>
            <div className="set-row-desc">默认关闭，开启后本机派司调用该电脑协作时无需每次确认</div>
          </div>
          <button
            type="button"
            className="switch-btn"
            role="switch"
            aria-checked={autoApprove}
            aria-label="发任务时免弹确认卡"
            data-peer-auto-approve="true"
            disabled={locked}
            onClick={() => setAutoApprove(v => !v)}
          />
        </div>

        {connectErr && <div className="release-warn-box" role="alert">{connectErr}</div>}

        <div className="remote-action-row">
          <button
            type="button"
            className="btn btn-sm btn-primary"
            data-peer-connect-submit="true"
            disabled={locked}
            onClick={() => void handleConnect()}
          >
            {busyKey === "peer-connect" ? "配对连接中…" : "配对并连接"}
          </button>
        </div>
      </div>

      <div className="set-row">
        <div>
          <div className="set-row-name">已互联电脑</div>
          <div className="set-row-desc">
            {peers.length > 0 ? "可随时测连通、发一条试协作或调整收发权限" : "暂未配对其他电脑上的 PiOS"}
          </div>
        </div>
      </div>

      {peers.length > 0 && (
        <div className="peer-node-list" data-peer-list="true">
          {peers.map(peer => {
            const st = peerStatusBadge(peer);
            const hasOutbound = Boolean(peer.endpoint);
            const askOpen = askOpenId === peer.id;
            const askRes = askResults[peer.id];
            const confirmingRemove = confirmRemoveId === peer.id;
            return (
              <div key={peer.id} className="peer-card" data-peer-item={peer.id}>
                <div className="peer-card-head">
                  <div className="peer-card-title">
                    <span>{peer.name}</span>
                    <span className="tag">{formatPlatformLabel(peer.platform)}</span>
                    <span className={st.cls} data-peer-status={peer.status}>{st.label}</span>
                    {hasOutbound && <span className="tag">可出站派活</span>}
                    {peer.allowInbound && <span className="tag">允许入站</span>}
                  </div>
                  <div className="remote-action-row">
                    {hasOutbound && (
                      <button
                        type="button"
                        className="btn btn-sm btn-soft"
                        data-peer-ping={peer.id}
                        disabled={locked || !peer.enabled}
                        onClick={() => void onPingPeer(peer.id)}
                      >
                        {busyKey === `peer-ping:${peer.id}` ? "检测中…" : "测连通"}
                      </button>
                    )}
                    {hasOutbound && (
                      <button
                        type="button"
                        className="btn btn-sm btn-soft"
                        data-peer-ask-toggle={peer.id}
                        disabled={locked || !peer.enabled}
                        onClick={() => { setAskOpenId(askOpen ? null : peer.id); setAskDraft(""); }}
                      >
                        {askOpen ? "收起试聊" : "发一条试试"}
                      </button>
                    )}
                    {confirmingRemove ? (
                      <>
                        <button
                          type="button"
                          className="btn btn-sm btn-danger-ghost"
                          data-peer-remove-confirm={peer.id}
                          disabled={locked}
                          onClick={() => { setConfirmRemoveId(null); void onRemovePeer(peer.id); }}
                        >
                          确认移除
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={locked}
                          onClick={() => setConfirmRemoveId(null)}
                        >
                          取消
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-sm btn-danger-ghost"
                        data-peer-remove={peer.id}
                        disabled={locked}
                        onClick={() => setConfirmRemoveId(peer.id)}
                      >
                        移除
                      </button>
                    )}
                  </div>
                </div>

                {peer.endpoint && <div className="set-row-desc">{peer.endpoint}</div>}
                {peer.lastError && <div className="set-row-desc" role="status">{peer.lastError}</div>}

                <div className="peer-card-switches">
                  <span className="peer-mini-switch">
                    <span>启用</span>
                    <button
                      type="button"
                      className="switch-btn"
                      role="switch"
                      aria-checked={peer.enabled}
                      aria-label={`启用 ${peer.name}`}
                      disabled={locked}
                      onClick={() => void onUpdatePeer({ peerId: peer.id, enabled: !peer.enabled })}
                    />
                  </span>
                  <span className="peer-mini-switch">
                    <span>允许对方来连我</span>
                    <button
                      type="button"
                      className="switch-btn"
                      role="switch"
                      aria-checked={peer.allowInbound}
                      aria-label={`允许 ${peer.name} 来连我`}
                      disabled={locked}
                      onClick={() => void onUpdatePeer({ peerId: peer.id, allowInbound: !peer.allowInbound })}
                    />
                  </span>
                  <span className="peer-mini-switch">
                    <span>发任务免确认</span>
                    <button
                      type="button"
                      className="switch-btn"
                      role="switch"
                      aria-checked={peer.autoApproveOutgoing}
                      aria-label={`向 ${peer.name} 发任务免确认`}
                      disabled={locked}
                      onClick={() => void onUpdatePeer({ peerId: peer.id, autoApproveOutgoing: !peer.autoApproveOutgoing })}
                    />
                  </span>
                </div>

                {askOpen && (
                  <div className="peer-ask-box" data-peer-ask-box={peer.id}>
                    <div className="peer-ask-row">
                      <input
                        type="text"
                        className="text-input"
                        data-peer-ask-input={peer.id}
                        disabled={locked}
                        value={askDraft}
                        placeholder={`给「${peer.name}」的派司发一句试试…`}
                        onChange={e => setAskDraft(e.target.value)}
                      />
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        data-peer-ask-send={peer.id}
                        disabled={locked || !askDraft.trim()}
                        onClick={() => void handleSendAsk(peer.id)}
                      >
                        {busyKey === `peer-ask:${peer.id}` ? "等待回复…" : "发送"}
                      </button>
                    </div>
                  </div>
                )}

                {askRes && (
                  <div className="peer-ask-reply" data-peer-ask-reply={peer.id}>
                    <div className="set-row-desc">{askRes.peerName} 回复（{askRes.latencyMs}ms）：</div>
                    <div>{askRes.reply}</div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      <div className="set-row">
        <div>
          <div className="set-row-name">最近跨机协作记录</div>
          <div className="set-row-desc">
            {history.length > 0 ? `保留最近 ${history.length} 条已脱敏协作摘录` : "暂无跨机协作记录"}
          </div>
        </div>
      </div>

      {history.length > 0 && (
        <div className="peer-history-list" data-peer-history="true">
          {history.map(item => {
            const st = exchangeStatusBadge(item.status);
            return (
              <div key={item.id} className="peer-history-row" data-peer-history-id={item.id}>
                <div className="peer-history-head">
                  <span>
                    {item.direction === "outbound" ? "发往对方" : "对方发来"} · {item.peerName}
                  </span>
                  <span className="remote-action-row">
                    <span className={st.cls}>{st.label}</span>
                    <span>{item.latencyMs}ms</span>
                    <span>{formatShortDateTime(item.createdAt)}</span>
                  </span>
                </div>
                <div className="peer-history-snippet">{item.promptSnippet}</div>
                {item.replySnippet && (
                  <div className="set-row-desc">回复：{item.replySnippet}</div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
