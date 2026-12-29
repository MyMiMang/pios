import { useState } from "react";
import type {
  ExtChannelInput, ExtChannelKind, ExtChannelView, ExtVoiceReplyMode, ProxyProfile,
} from "@pios/contracts";
import type { Phase3Actions } from "../state/usePhase3Actions.ts";
import { CustomProxyPicker } from "./CustomProxyPicker.tsx";
import { SettingHelpTip } from "./SettingHelpTip.tsx";
import { WeixinQrBindBox } from "./WeixinQrBindBox.tsx";

export const EXT_KIND_LABELS: Record<ExtChannelKind, string> = {
  weixin: "微信 ClawBot",
  feishu: "飞书机器人",
  telegram: "Telegram",
  webhook: "通用 Webhook",
};

export const EXT_VOICE_MODE_LABELS: Record<ExtVoiceReplyMode, string> = {
  on_request: "按需（仅我要求时）",
  always: "总是附带语音",
  off: "仅文字",
};

interface ExtChannelFormProps {
  readonly phase3: Phase3Actions;
  readonly proxies: readonly ProxyProfile[];
  readonly editing: ExtChannelView | null;
  readonly onDone: () => void;
}

export function ExtChannelForm({ phase3, proxies, editing, onDone }: ExtChannelFormProps) {
  const [kind, setKind] = useState<ExtChannelKind>(editing?.kind ?? "weixin");
  const [feishuMode, setFeishuMode] = useState<"app" | "webhook">(
    editing && editing.kind === "feishu" && !editing.appId ? "webhook" : "app",
  );
  const [name, setName] = useState(editing?.name ?? "");
  const [endpoint, setEndpoint] = useState(editing?.endpoint ?? "");
  const [chatId, setChatId] = useState(editing?.chatId ?? "");
  const [appId, setAppId] = useState(editing?.appId ?? "");
  const [ownerPeerId, setOwnerPeerId] = useState(editing?.ownerPeerId ?? "");
  const [bidirectional, setBidirectional] = useState(editing ? Boolean(editing.bidirectional) : true);
  const [voiceReplyMode, setVoiceReplyMode] = useState<ExtVoiceReplyMode>(editing?.voiceReplyMode ?? "on_request");
  const [secret, setSecret] = useState("");
  const [clearSecret, setClearSecret] = useState(false);
  const [proxyId, setProxyId] = useState<string | null>(editing?.proxyId ?? null);
  const [enabled, setEnabled] = useState(editing?.enabled ?? true);
  const [formErr, setFormErr] = useState<string | null>(null);

  const busy = phase3.channelBusyKey !== null;
  const isFeishuApp = kind === "feishu" && feishuMode === "app";
  const showBidirectionalControls = kind === "weixin" || kind === "telegram" || isFeishuApp;

  const handleSave = async () => {
    const cleanName = name.trim();
    const cleanEndpoint = endpoint.trim();
    const cleanChatId = chatId.trim();
    const cleanAppId = appId.trim();
    const cleanOwner = ownerPeerId.trim();
    const cleanSecret = secret.trim();

    if (!cleanName) { setFormErr("请填写渠道名称，方便识别。"); return; }
    if (kind === "webhook" && !/^https?:\/\//i.test(cleanEndpoint)) {
      setFormErr("请填写完整的 Webhook 地址（须以 https:// 或 http:// 开头）。");
      return;
    }
    if (kind === "feishu") {
      if (feishuMode === "webhook") {
        if (!/^https?:\/\//i.test(cleanEndpoint)) {
          setFormErr("请填写完整的飞书群机器人 Webhook 地址（须以 https:// 或 http:// 开头）。");
          return;
        }
      } else {
        if (!cleanAppId) { setFormErr("飞书应用长连接模式必须填写 App ID。"); return; }
        if (!editing?.hasSecret && !cleanSecret) { setFormErr("新建飞书应用渠道必须填写 App Secret。"); return; }
        if (cleanEndpoint && !/^https?:\/\//i.test(cleanEndpoint)) {
          setFormErr("自定义飞书接口地址须以 https:// 或 http:// 开头，留空默认官方地址。");
          return;
        }
      }
    }
    if (kind === "telegram") {
      if (!cleanChatId && !(bidirectional && cleanOwner)) { setFormErr("请填写 Telegram 的 Chat ID 或主人 User ID。"); return; }
      if (!editing?.hasSecret && !cleanSecret) { setFormErr("新建 Telegram 渠道必须填写 Bot Token。"); return; }
      if (cleanEndpoint && !/^https?:\/\//i.test(cleanEndpoint)) {
        setFormErr("自定义接口地址须以 https:// 或 http:// 开头，留空默认官方地址。");
        return;
      }
    }
    if (kind === "weixin" && !editing?.hasSecret && !cleanSecret) {
      setFormErr("请先点击上方「生成微信登录二维码」并用手机微信扫码确认完成绑定。");
      return;
    }

    setFormErr(null);
    const payload: ExtChannelInput = {
      ...(editing ? { id: editing.id } : {}),
      name: cleanName,
      kind,
      enabled,
      endpoint: cleanEndpoint || null,
      chatId: kind === "telegram" ? (cleanChatId || cleanOwner || null) : null,
      appId: isFeishuApp ? cleanAppId : null,
      ownerPeerId: showBidirectionalControls ? (cleanOwner || null) : null,
      bidirectional: showBidirectionalControls ? bidirectional : false,
      voiceReplyMode: showBidirectionalControls ? voiceReplyMode : "on_request",
      proxyId,
      ...(clearSecret ? { clearSecret: true } : cleanSecret ? { secret: cleanSecret } : {}),
    };
    const res = await phase3.saveExtChannel(payload);
    if (res.ok) onDone();
    else setFormErr(res.message);
  };

  return (
    <div className="inline-form-box" data-ext-channel-form="true">
      <div className="mcp-form-top-row">
        <div className="seg-group" role="group" aria-label="外部渠道类型">
          {(["weixin", "feishu", "telegram", "webhook"] as const).map(k => (
            <button
              key={k}
              type="button"
              className="seg-btn"
              data-ext-kind={k}
              aria-pressed={kind === k}
              onClick={() => {
                setKind(k);
                if (k === "weixin") setBidirectional(true);
                setFormErr(null);
              }}
            >
              {EXT_KIND_LABELS[k]}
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
          placeholder={
            kind === "weixin" ? "例如：我的微信 ClawBot"
              : kind === "feishu" ? "例如：飞书双向助手"
                : kind === "telegram" ? "例如：我的 Telegram 机器人"
                  : "例如：团队通知 Webhook"
          }
          onChange={e => setName(e.target.value)}
        />
      </label>

      {kind === "weixin" && (
        <>
          <WeixinQrBindBox
            phase3={phase3}
            channelId={editing?.id}
            name={name}
            endpoint={endpoint}
            proxyId={proxyId}
            voiceReplyMode={voiceReplyMode}
            onBound={() => onDone()}
          />
          <label className="field-label">
            <span className="set-title-inline">
              <span>主人微信白名单 ID（扫码自动写入）</span>
              <SettingHelpTip
                label="微信白名单说明"
                text="严格单人私聊白名单：仅处理该微信账号发来的消息，任何陌生人或群消息一律丢弃且不消耗模型。"
              />
            </span>
            <input
              type="text"
              id="input-ext-ch-owner"
              className="text-input"
              value={ownerPeerId}
              placeholder="扫码确认后自动填充，如 xxx@im.wechat"
              onChange={e => setOwnerPeerId(e.target.value)}
            />
          </label>
        </>
      )}

      {kind === "feishu" && (
        <>
          <div className="field-label">
            <span>接入方式</span>
            <div className="seg-group" role="group" aria-label="飞书接入方式">
              <button
                type="button"
                className="seg-btn"
                data-feishu-mode="app"
                aria-pressed={feishuMode === "app"}
                onClick={() => { setFeishuMode("app"); setBidirectional(true); setFormErr(null); }}
              >
                应用长连接（双向聊天）
              </button>
              <button
                type="button"
                className="seg-btn"
                data-feishu-mode="webhook"
                aria-pressed={feishuMode === "webhook"}
                onClick={() => { setFeishuMode("webhook"); setBidirectional(false); setFormErr(null); }}
              >
                群机器人 Webhook（仅推送）
              </button>
            </div>
          </div>

          {feishuMode === "app" ? (
            <>
              <div className="p3-form-row">
                <label className="field-label" style={{ flex: 1 }}>
                  <span>App ID（必填）</span>
                  <input
                    type="text"
                    id="input-ext-ch-appid"
                    className="text-input"
                    value={appId}
                    placeholder="cli_a1b2c3d4..."
                    onChange={e => setAppId(e.target.value)}
                  />
                </label>
                <label className="field-label" style={{ flex: 1 }}>
                  <span>App Secret（{editing?.hasSecret ? "留空保留" : "必填"}）</span>
                  <input
                    type="password"
                    id="input-ext-ch-secret"
                    className="text-input"
                    autoComplete="new-password"
                    value={secret}
                    disabled={clearSecret}
                    placeholder={editing?.hasSecret ? "已保存密钥，留空保留原值" : "飞书开放平台应用密钥"}
                    onChange={e => setSecret(e.target.value)}
                  />
                </label>
              </div>
              <label className="field-label">
                <span className="set-title-inline">
                  <span>主人飞书 Open ID（单人私聊白名单）</span>
                  <SettingHelpTip
                    label="飞书 Open ID 白名单说明"
                    text="仅处理该 Open ID 发来的单聊（p2p）消息与语音，群聊和陌生人消息直接忽略。需在飞书开放平台开启「使用长连接接收事件」并订阅 im.message.receive_v1。"
                  />
                </span>
                <input
                  type="text"
                  id="input-ext-ch-owner"
                  className="text-input"
                  value={ownerPeerId}
                  placeholder="ou_xxxxxxxxxxxxxxxx"
                  onChange={e => setOwnerPeerId(e.target.value)}
                />
              </label>
              <label className="field-label">
                <span>自定义接口地址（选填，国际版 Lark 可填 https://open.larksuite.com）</span>
                <input
                  type="url"
                  className="text-input"
                  value={endpoint}
                  placeholder="https://open.feishu.cn"
                  onChange={e => setEndpoint(e.target.value)}
                />
              </label>
            </>
          ) : (
            <>
              <label className="field-label">
                <span>飞书机器人 Webhook 地址</span>
                <input
                  type="url"
                  id="input-ext-ch-endpoint"
                  className="text-input"
                  value={endpoint}
                  placeholder="https://open.feishu.cn/open-apis/bot/v2/hook/..."
                  onChange={e => setEndpoint(e.target.value)}
                />
              </label>
              <label className="field-label">
                <span>签名校验密钥（选填，不回显）</span>
                <input
                  type="password"
                  className="text-input"
                  autoComplete="new-password"
                  value={secret}
                  disabled={clearSecret}
                  placeholder={editing?.hasSecret ? "已保存密钥，留空保留原值" : "若对端开启签名校验则填写"}
                  onChange={e => setSecret(e.target.value)}
                />
              </label>
            </>
          )}
        </>
      )}

      {kind === "webhook" && (
        <>
          <label className="field-label">
            <span>Webhook 地址</span>
            <input
              type="url"
              id="input-ext-ch-endpoint"
              className="text-input"
              value={endpoint}
              placeholder="https://example.com/webhook"
              onChange={e => setEndpoint(e.target.value)}
            />
          </label>
          <label className="field-label">
            <span>访问令牌 / Bearer Secret（选填，不回显）</span>
            <input
              type="password"
              className="text-input"
              autoComplete="new-password"
              value={secret}
              disabled={clearSecret}
              placeholder={editing?.hasSecret ? "已保存密钥，留空保留原值" : "若对端开启鉴权或签名校验则填写"}
              onChange={e => setSecret(e.target.value)}
            />
          </label>
        </>
      )}

      {kind === "telegram" && (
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
              <span>Chat ID（推送目标）</span>
              <input
                type="text"
                id="input-ext-ch-chatid"
                className="text-input"
                value={chatId}
                placeholder="例如：123456789"
                onChange={e => setChatId(e.target.value)}
              />
            </label>
          </div>
          <label className="field-label">
            <span className="set-title-inline">
              <span>主人 Telegram User ID（双向单人白名单）</span>
              <SettingHelpTip
                label="Telegram 白名单说明"
                text="开启双向聊天后，只处理该 User ID 发来的私聊消息与语音；群消息和陌生人一律丢弃。留空时若 Chat ID 为正数私聊 ID 将自动沿用。"
              />
            </span>
            <input
              type="text"
              id="input-ext-ch-owner"
              className="text-input"
              value={ownerPeerId}
              placeholder="例如：123456789（留空默认复用私聊 Chat ID）"
              onChange={e => setOwnerPeerId(e.target.value)}
            />
          </label>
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

      {showBidirectionalControls && (
        <>
          <label className="inline-check">
            <input
              type="checkbox"
              id="chk-ext-bidirectional"
              checked={bidirectional}
              onChange={e => setBidirectional(e.target.checked)}
            />
            <span>开启双向聊天（接收你的文字 / 语音消息并自动回复）</span>
          </label>

          <div className="field-label">
            <span className="set-title-inline">
              <span>语音回复策略</span>
              <SettingHelpTip
                label="语音回复策略说明"
                text="默认「按需」：无论你发文字还是发语音，派司都先用文字回复；只有当你明确说出「回语音 / 用语音说 / 念给我听」时才额外发一条语音。高风险操作绝不自动放行，会推送 6 位编号等你回复「确认 编号」。"
              />
            </span>
            <div className="seg-group" role="group" aria-label="语音回复策略" data-voice-reply-mode="true">
              {(["on_request", "always", "off"] as const).map(mode => (
                <button
                  key={mode}
                  type="button"
                  className="seg-btn"
                  data-voice-reply-option={mode}
                  aria-pressed={voiceReplyMode === mode}
                  onClick={() => setVoiceReplyMode(mode)}
                >
                  {EXT_VOICE_MODE_LABELS[mode]}
                </button>
              ))}
            </div>
          </div>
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
        <button type="button" className="btn btn-sm" onClick={onDone}>取消</button>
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
  );
}
