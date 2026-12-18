import { useEffect, useState } from "react";
import type { ExtChannelInput, ExtChannelKind, ExtChannelView, ProxyProfile } from "@pios/contracts";
import type { Phase3Actions } from "../state/usePhase3Actions.ts";
import { CustomProxyPicker } from "./CustomProxyPicker.tsx";

interface ExtChannelsSectionProps {
  readonly phase3: Phase3Actions;
  readonly proxies: readonly ProxyProfile[];
}

const KIND_LABELS: Record<ExtChannelKind, string> = {
  feishu: "飞书机器人",
  telegram: "Telegram",
  webhook: "通用 Webhook",
};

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
  const [kind, setKind] = useState<ExtChannelKind>("feishu");
  const [name, setName] = useState("");
  const [endpoint, setEndpoint] = useState("");
  const [chatId, setChatId] = useState("");
  const [secret, setSecret] = useState("");
  const [clearSecret, setClearSecret] = useState(false);
  const [proxyId, setProxyId] = useState<string | null>(null);
  const [enabled, setEnabled] = useState(true);
  const [formErr, setFormErr] = useState<string | null>(null);
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);

  useEffect(() => {
    void refreshExtChannels();
  }, [refreshExtChannels]);

  const openCreate = () => {
    setEditing(null);
    setKind("feishu");
    setName("");
    setEndpoint("");
    setChatId("");
    setSecret("");
    setClearSecret(false);
    setProxyId(null);
    setEnabled(true);
    setFormErr(null);
    setFormOpen(true);
  };

  const openEdit = (ch: ExtChannelView) => {
    setEditing(ch);
    setKind(ch.kind);
    setName(ch.name);
    setEndpoint(ch.endpoint ?? "");
    setChatId(ch.chatId ?? "");
    setSecret("");
    setClearSecret(false);
    setProxyId(ch.proxyId);
    setEnabled(ch.enabled);
    setFormErr(null);
    setFormOpen(true);
  };

  const handleSave = async () => {
    const cleanName = name.trim();
    const cleanEndpoint = endpoint.trim();
    const cleanChatId = chatId.trim();
    const cleanSecret = secret.trim();

    if (!cleanName) {
      setFormErr("请填写渠道名称，方便识别。");
      return;
    }
    if ((kind === "feishu" || kind === "webhook") && !/^https?:\/\//i.test(cleanEndpoint)) {
      setFormErr("请填写完整的 Webhook 地址（须以 https:// 或 http:// 开头）。");
      return;
    }
    if (kind === "telegram") {
      if (!cleanChatId) {
        setFormErr("请填写 Telegram 的 Chat ID。");
        return;
      }
      if (!editing?.hasSecret && !cleanSecret) {
        setFormErr("新建 Telegram 渠道必须填写 Bot Token。");
        return;
      }
      if (cleanEndpoint && !/^https?:\/\//i.test(cleanEndpoint)) {
        setFormErr("自定义接口地址须以 https:// 或 http:// 开头，留空则走官方地址。");
        return;
      }
    }

    setFormErr(null);
    const payload: ExtChannelInput = {
      ...(editing ? { id: editing.id } : {}),
      name: cleanName,
      kind,
      enabled,
      endpoint: cleanEndpoint || null,
      chatId: kind === "telegram" ? cleanChatId : null,
      proxyId,
      ...(clearSecret ? { clearSecret: true } : cleanSecret ? { secret: cleanSecret } : {}),
    };
    const res = await phase3.saveExtChannel(payload);
    if (res.ok) {
      setFormOpen(false);
      setEditing(null);
      setSecret("");
    } else {
      setFormErr(res.message);
    }
  };

  const busy = phase3.channelBusyKey !== null;

  return (
    <section className="set-card" id="settings-ext-channels-card" data-ext-channels="true">
      <div className="set-card-title">
        <span>外部通知渠道（{phase3.extChannels.length}）</span>
        <div className="skill-toolbar-actions">
          <button
            type="button"
            id="btn-ext-channel-new"
            className={`btn btn-sm${formOpen ? "" : " btn-primary"}`}
            onClick={() => (formOpen ? setFormOpen(false) : openCreate())}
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

      <div className="set-row-desc" style={{ marginTop: -4 }}>
        配置飞书机器人、Telegram 或通用 Webhook，定时任务完成或需要通知时自动推送；所有令牌与签名密钥写入后均不回显。
      </div>

      {formOpen && (
        <div className="inline-form-box" data-ext-channel-form="true">
          <div className="mcp-form-top-row">
            <div className="seg-group" role="group" aria-label="外部渠道类型">
              {(["feishu", "telegram", "webhook"] as const).map(k => (
                <button
                  key={k}
                  type="button"
                  className="seg-btn"
                  aria-pressed={kind === k}
                  onClick={() => { setKind(k); setFormErr(null); }}
                >
                  {KIND_LABELS[k]}
                </button>
              ))}
            </div>
            <label className="inline-check">
              <input type="checkbox" checked={enabled} onChange={e => setEnabled(e.target.checked)} />
              <span>启用此渠道</span>
            </label>
          </div>

          <label className="field-label">
            <span>渠道名称</span>
            <input
              type="text"
              id="input-ext-ch-name"
              className="text-input"
              maxLength={120}
              value={name}
              placeholder={kind === "feishu" ? "例如：项目同步飞书群" : kind === "telegram" ? "例如：个人 Telegram 通知" : "例如：团队通知 Webhook"}
              onChange={e => setName(e.target.value)}
            />
          </label>

          {kind !== "telegram" ? (
            <>
              <label className="field-label">
                <span>{kind === "feishu" ? "飞书机器人 Webhook 地址" : "Webhook 地址"}</span>
                <input
                  type="url"
                  id="input-ext-ch-endpoint"
                  className="text-input"
                  value={endpoint}
                  placeholder={kind === "feishu" ? "https://open.feishu.cn/open-apis/bot/v2/hook/..." : "https://example.com/webhook"}
                  onChange={e => setEndpoint(e.target.value)}
                />
              </label>
              <label className="field-label">
                <span>
                  {kind === "feishu" ? "签名校验密钥（选填，不回显）" : "访问令牌 / Bearer Secret（选填，不回显）"}
                </span>
                <input
                  type="password"
                  className="text-input"
                  autoComplete="new-password"
                  value={secret}
                  disabled={clearSecret}
                  placeholder={editing?.hasSecret ? "已保存密钥，留空保留原值" : "若对端开启签名校验或鉴权则填写"}
                  onChange={e => setSecret(e.target.value)}
                />
              </label>
            </>
          ) : (
            <>
              <div className="p3-form-row">
                <label className="field-label" style={{ flex: 1 }}>
                  <span>Bot Token（{editing?.hasSecret ? "留空保留现有" : "必填"}）</span>
                  <input
                    type="password"
                    id="input-ext-ch-token"
                    className="text-input"
                    autoComplete="new-password"
                    value={secret}
                    disabled={clearSecret}
                    placeholder={editing?.hasSecret ? "已保存 Bot Token，留空保留" : "例如：123456:ABC-DEF..."}
                    onChange={e => setSecret(e.target.value)}
                  />
                </label>
                <label className="field-label" style={{ flex: 1 }}>
                  <span>Chat ID（必填）</span>
                  <input
                    type="text"
                    id="input-ext-ch-chatid"
                    className="text-input"
                    value={chatId}
                    placeholder="例如：-1001234567890"
                    onChange={e => setChatId(e.target.value)}
                  />
                </label>
              </div>
              <label className="field-label">
                <span>自定义接口地址（选填，留空默认官方 Telegram API）</span>
                <input
                  type="url"
                  className="text-input"
                  value={endpoint}
                  placeholder="https://api.telegram.org"
                  onChange={e => setEndpoint(e.target.value)}
                />
              </label>
            </>
          )}

          {editing?.hasSecret && (
            <label className="inline-check">
              <input type="checkbox" checked={clearSecret} onChange={e => setClearSecret(e.target.checked)} />
              <span>保存时清除已保存的密钥 / Token</span>
            </label>
          )}

          {proxies.length > 0 && (
            <div className="field-label">
              <span>固定代理（可选）</span>
              <CustomProxyPicker
                compact
                id="ext-channel-proxy-picker"
                proxies={proxies}
                value={proxyId}
                disabled={busy}
                placeholder="不设代理（直接连接）"
                onChange={setProxyId}
              />
            </div>
          )}

          {formErr && <div className="release-warn-box" role="alert">{formErr}</div>}

          <div className="skill-form-foot">
            <button type="button" className="btn btn-sm" onClick={() => setFormOpen(false)}>取消</button>
            <button
              type="button"
              id="btn-ext-channel-save"
              className="btn btn-sm btn-primary"
              disabled={busy}
              onClick={() => void handleSave()}
            >
              {phase3.channelBusyKey?.startsWith("save:") ? "保存中…" : "保存渠道"}
            </button>
          </div>
        </div>
      )}

      {phase3.extChannels.length === 0 ? (
        <div className="notice-box" style={{ textAlign: "center" }}>
          还没有配置外部渠道。添加飞书、Telegram 或 Webhook 后，可在定时任务里勾选自动推送通知。
        </div>
      ) : (
        <div className="p3-flat-list" data-ext-channels-list="true">
          {phase3.extChannels.map(ch => (
            <div key={ch.id} className="p3-flat-item" data-ext-channel-card={ch.id}>
              <div className="p3-item-top">
                <div className="p3-item-info">
                  <div className="p3-item-title-row">
                    <strong>{ch.name}</strong>
                    <span className="tag tag-accent">{KIND_LABELS[ch.kind]}</span>
                    <span className={`tag ${ch.enabled ? "tag-ok" : ""}`}>{ch.enabled ? "已启用" : "已停用"}</span>
                    {ch.hasSecret && <span className="tag">密钥已保存</span>}
                    {ch.lastTestOk === true && (
                      <span className="tag tag-ok">连通正常{ch.lastTestAt ? ` · ${fmtTime(ch.lastTestAt)}` : ""}</span>
                    )}
                    {ch.lastTestOk === false && (
                      <span className="tag tag-danger">测试失败{ch.lastTestAt ? ` · ${fmtTime(ch.lastTestAt)}` : ""}</span>
                    )}
                  </div>
                  <div className="set-row-desc" style={{ wordBreak: "break-all" }}>
                    {ch.kind === "telegram"
                      ? `Chat ID：${ch.chatId ?? "未填写"}${ch.endpoint ? ` · 自定义接口：${ch.endpoint}` : ""}`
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
                  <button type="button" className="btn btn-sm" disabled={busy} onClick={() => openEdit(ch)}>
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
          ))}
        </div>
      )}
    </section>
  );
}
