import { useEffect, useState } from "react";
import type { ExtChannelConnectionState, ExtChannelView, ProxyProfile } from "@pios/contracts";
import type { Phase3Actions } from "../state/usePhase3Actions.ts";
import { EXT_KIND_LABELS, EXT_VOICE_MODE_LABELS, ExtChannelForm } from "./ExtChannelForm.tsx";
import { SettingHelpTip } from "./SettingHelpTip.tsx";

interface ExtChannelsSectionProps {
  readonly phase3: Phase3Actions;
  readonly proxies: readonly ProxyProfile[];
}

function connectionTag(ch: ExtChannelView): { label: string; cls: string } | null {
  if (!ch.bidirectional) return null;
  const st: ExtChannelConnectionState = ch.connectionState ?? "off";
  if (st === "connected") return { label: "双向已连接", cls: "tag-ok" };
  if (st === "connecting") return { label: "连接中…", cls: "tag-accent" };
  if (st === "session_expired") return { label: "微信会话过期，请重扫", cls: "tag-danger" };
  if (st === "error") return { label: "连接异常", cls: "tag-danger" };
  return { label: "双向未连接", cls: "" };
}

function fmtTime(ts: number | null): string {
  if (!ts) return "";
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function ExtChannelsSection({ phase3, proxies }: ExtChannelsSectionProps) {
  const { refreshExtChannels } = phase3;
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<ExtChannelView | null>(null);
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);

  useEffect(() => {
    void refreshExtChannels();
  }, [refreshExtChannels]);

  const busy = phase3.channelBusyKey !== null;

  return (
    <section className="set-card" id="settings-ext-channels-card" data-ext-channels="true">
      <div className="set-card-title">
        <span className="set-title-inline">
          <span>外部渠道与远程聊天（{phase3.extChannels.length}）</span>
          <SettingHelpTip
            label="外部渠道说明"
            text="支持微信 ClawBot 扫码、飞书应用长连接、Telegram 双向私聊与通用 Webhook。仅放行你绑定的单人主人账号，绝不响应陌生人或群聊；收到你的语音会自动转文字，默认回文字，只有当你明确要求时才附带语音回复。"
          />
        </span>
        <div className="skill-toolbar-actions">
          <button
            type="button"
            id="btn-ext-channel-new"
            className={`btn btn-sm${formOpen ? "" : " btn-primary"}`}
            onClick={() => {
              if (formOpen) {
                setFormOpen(false);
                setEditing(null);
              } else {
                setEditing(null);
                setFormOpen(true);
              }
            }}
          >
            {formOpen ? "收起表单" : "+ 添加渠道"}
          </button>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            disabled={busy}
            onClick={() => void refreshExtChannels()}
          >
            刷新
          </button>
        </div>
      </div>

      {formOpen && (
        <ExtChannelForm
          key={editing?.id ?? "__new__"}
          phase3={phase3}
          proxies={proxies}
          editing={editing}
          onDone={() => {
            setFormOpen(false);
            setEditing(null);
          }}
        />
      )}

      {phase3.extChannels.length === 0 ? (
        <div className="notice-box" style={{ textAlign: "center" }}>
          还没有配置外部渠道。添加微信 ClawBot、飞书、Telegram 或 Webhook 后，可在手机上直接发语音/文字遥控派司，或接收定时通知。
        </div>
      ) : (
        <div className="p3-flat-list" data-ext-channels-list="true">
          {phase3.extChannels.map(ch => {
            const conn = connectionTag(ch);
            return (
              <div key={ch.id} className="p3-flat-item" data-ext-channel-card={ch.id}>
                <div className="p3-item-top">
                  <div className="p3-item-info">
                    <div className="p3-item-title-row">
                      <strong>{ch.name}</strong>
                      <span className="tag tag-accent">{EXT_KIND_LABELS[ch.kind]}</span>
                      <span className={`tag ${ch.enabled ? "tag-ok" : ""}`}>{ch.enabled ? "已启用" : "已停用"}</span>
                      {conn && <span className={`tag ${conn.cls}`}>{conn.label}</span>}
                      {ch.bidirectional && (
                        <span className="tag">语音回复：{EXT_VOICE_MODE_LABELS[ch.voiceReplyMode ?? "on_request"]}</span>
                      )}
                      {ch.hasSecret && <span className="tag">凭据已加密</span>}
                      {ch.lastTestOk === true && (
                        <span className="tag tag-ok">连通正常{ch.lastTestAt ? ` · ${fmtTime(ch.lastTestAt)}` : ""}</span>
                      )}
                      {ch.lastTestOk === false && (
                        <span className="tag tag-danger">测试失败{ch.lastTestAt ? ` · ${fmtTime(ch.lastTestAt)}` : ""}</span>
                      )}
                    </div>
                    <div className="set-row-desc" style={{ wordBreak: "break-all" }}>
                      {ch.kind === "weixin"
                        ? `主人白名单：${ch.ownerPeerId ?? "未绑定"}${ch.accountId ? ` · Bot：${ch.accountId}` : ""}`
                        : ch.kind === "telegram"
                          ? `Chat ID：${ch.chatId ?? "未填写"}${ch.ownerPeerId ? ` · 主人 ID：${ch.ownerPeerId}` : ""}`
                          : ch.kind === "feishu" && ch.appId
                            ? `App ID：${ch.appId}${ch.ownerPeerId ? ` · 主人：${ch.ownerPeerId}` : ""}`
                            : (ch.endpoint ?? "未配置地址")}
                      {ch.proxyId ? ` · 固定代理：${ch.proxyId}` : ""}
                    </div>
                  </div>
                  <div className="p3-item-controls">
                    <button
                      type="button"
                      className="btn btn-sm btn-soft"
                      disabled={busy}
                      onClick={() => void phase3.testExtChannel(ch.id)}
                    >
                      {phase3.channelBusyKey === `test:${ch.id}` ? "测试中…" : "测试连通"}
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={busy}
                      onClick={() => void phase3.sendExtChannelMessage(ch.id, `【PiOS 测试消息】来自「${ch.name}」的连通确认。`)}
                    >
                      {phase3.channelBusyKey === `send:${ch.id}` ? "发送中…" : "发测试消息"}
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={busy}
                      onClick={() => { setEditing(ch); setFormOpen(true); }}
                    >
                      编辑
                    </button>
                    {confirmRemoveId === ch.id ? (
                      <>
                        <button
                          type="button"
                          className="btn btn-sm btn-danger"
                          disabled={busy}
                          onClick={() => {
                            void phase3.removeExtChannel(ch.id, ch.name).then(ok => {
                              if (ok) setConfirmRemoveId(null);
                            });
                          }}
                        >
                          确认删除
                        </button>
                        <button type="button" className="btn btn-sm" onClick={() => setConfirmRemoveId(null)}>取消</button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-sm btn-danger-ghost"
                        disabled={busy}
                        onClick={() => setConfirmRemoveId(ch.id)}
                      >
                        删除
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
