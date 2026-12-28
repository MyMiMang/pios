import type { ApiChannelKind, PromptCacheKeyMode, ProxyProfile } from "@pios/contracts";
import { CHANNEL_KIND_LABELS } from "../api/catalog.ts";
import type { EditAccountDraft, EditAuth, EndpointChangeInfo } from "../api/channel-edit.ts";
import { API_PROTOCOL_OPTIONS, apiProtocolHelpText, channelSupportsPromptCacheKey } from "../api/model-presets.ts";
import { CustomProxyPicker } from "./CustomProxyPicker.tsx";

export const OPENAI_PROTOCOL_OPTIONS = API_PROTOCOL_OPTIONS.filter(
  o => o.kind === "openai" || o.kind === "openai-responses",
);

interface ApiProtocolSelectorProps {
  readonly value: ApiChannelKind;
  readonly options: readonly { readonly kind: ApiChannelKind; readonly label: string }[];
  readonly disabled?: boolean | undefined;
  readonly editMode?: boolean | undefined;
  readonly extraHelp?: string | undefined;
  readonly onChange: (next: ApiChannelKind) => void;
}

export function ApiProtocolSelector({
  value, options, disabled = false, editMode = false, extraHelp, onChange,
}: ApiProtocolSelectorProps) {
  return (
    <div className="field-label">
      <span>接口协议类型</span>
      <div className="seg-group" style={{ flexWrap: "wrap" }} role="group" aria-label="接口协议类型">
        {options.map(opt => (
          <button
            key={opt.kind}
            type="button"
            className="seg-btn"
            {...(editMode ? { "data-edit-protocol": opt.kind } : { "data-composer-protocol": opt.kind })}
            aria-pressed={value === opt.kind}
            disabled={disabled}
            onClick={() => onChange(opt.kind)}
          >
            {opt.label}
          </button>
        ))}
      </div>
      <span className="field-help">{apiProtocolHelpText(value)}</span>
      {extraHelp && <span className="field-help">{extraHelp}</span>}
    </div>
  );
}

const PROMPT_CACHE_KEY_OPTIONS: readonly {
  readonly mode: PromptCacheKeyMode;
  readonly label: string;
  readonly help: string;
}[] = [
  {
    mode: "auto",
    label: "自动（推荐）",
    help: "自动：按接口与模型安全启用会话前缀缓存粘性键，并自动避开不兼容网关。",
  },
  {
    mode: "enabled",
    label: "强制开启",
    help: "强制开启：所有请求均附带会话缓存键，适合确认支持该字段的自定义中转站。",
  },
  {
    mode: "disabled",
    label: "关闭",
    help: "关闭：不附带会话缓存键，用于兼容会拒绝未知字段的特殊网关。",
  },
];

interface PromptCacheKeyFieldProps {
  readonly kind: ApiChannelKind;
  readonly value: PromptCacheKeyMode;
  readonly disabled?: boolean | undefined;
  readonly onChange: (next: PromptCacheKeyMode) => void;
}

export function PromptCacheKeyField({
  kind, value, disabled = false, onChange,
}: PromptCacheKeyFieldProps) {
  if (!channelSupportsPromptCacheKey(kind)) return null;
  const activeHelp = PROMPT_CACHE_KEY_OPTIONS.find(o => o.mode === value)?.help
    ?? PROMPT_CACHE_KEY_OPTIONS[0]!.help;
  return (
    <div className="field-label" data-prompt-cache-key-field="true">
      <span>会话前缀缓存粘性键</span>
      <div className="seg-group" style={{ flexWrap: "wrap" }} role="group" aria-label="会话前缀缓存粘性键">
        {PROMPT_CACHE_KEY_OPTIONS.map(opt => (
          <button
            key={opt.mode}
            type="button"
            className="seg-btn"
            data-cache-key-mode={opt.mode}
            aria-pressed={value === opt.mode}
            disabled={disabled}
            onClick={() => onChange(opt.mode)}
          >
            {opt.label}
          </button>
        ))}
      </div>
      <span className="field-help">{activeHelp}</span>
    </div>
  );
}

interface EditAccountRowsProps {
  readonly kind: ApiChannelKind;
  readonly drafts: readonly EditAccountDraft[];
  readonly proxies: readonly ProxyProfile[];
  readonly disabled: boolean;
  readonly onPatch: (id: string, patch: Partial<Pick<EditAccountDraft, "auth" | "proxyId" | "secret">>) => void;
}

/** Every registered account of the channel, editable in place. Secret fields are always blank. */
export function EditAccountRows({ kind, drafts, proxies, disabled, onPatch }: EditAccountRowsProps) {
  const canAnon = kind === "openai-compatible";

  if (drafts.length === 0) {
    return (
      <div className="notice-box">
        这个渠道还没有绑定账号。请先收起编辑面板，在「管理账号」里添加一个访问账号。
      </div>
    );
  }

  return (
    <div className="edit-acc-list">
      {drafts.map(d => {
        const backToKey = d.originalAuth === "anonymous" && d.auth === "api_key";
        const brokenAnon = d.auth === "anonymous" && !canAnon;
        const setAuth = (auth: EditAuth) => onPatch(d.id, { auth, ...(auth === "anonymous" ? { secret: "" } : {}) });
        return (
          <div key={d.id} className="edit-acc-row" data-edit-account={d.id}>
            <div className="saved-channel-title-row">
              <strong>{d.id}</strong>
              {d.active && <span className="tag tag-ok">当前首选</span>}
              <span className="tag">{d.originalAuth === "anonymous" ? "原先：免密钥" : "原先：密钥已安全保存"}</span>
            </div>

            <div className="edit-acc-grid">
              <div className="field-label">
                <span>认证方式</span>
                <div className="seg-group" role="group" aria-label={`账号 ${d.id} 的认证方式`}>
                  <button
                    type="button"
                    className="seg-btn"
                    aria-pressed={d.auth === "api_key"}
                    disabled={disabled}
                    onClick={() => setAuth("api_key")}
                  >
                    使用访问密钥
                  </button>
                  <button
                    type="button"
                    className="seg-btn"
                    aria-pressed={d.auth === "anonymous"}
                    disabled={disabled || !canAnon}
                    title={canAnon ? undefined : "只有「OpenAI 兼容」协议可以免密钥"}
                    onClick={() => setAuth("anonymous")}
                  >
                    本地免密钥
                  </button>
                </div>
              </div>

              <div className="field-label">
                <span>固定出口代理</span>
                <CustomProxyPicker
                  compact
                  id={`edit-proxy-${d.id}`}
                  proxies={proxies}
                  value={d.proxyId}
                  disabled={disabled}
                  onChange={proxyId => onPatch(d.id, { proxyId })}
                />
              </div>
            </div>

            {d.auth === "api_key" ? (
              <label className="field-label">
                <span>{backToKey ? "新的访问密钥（必填）" : "访问密钥（可不填）"}</span>
                <input
                  type="password"
                  autoComplete="new-password"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  className="text-input"
                  data-edit-secret={d.id}
                  disabled={disabled}
                  value={d.secret}
                  onChange={e => onPatch(d.id, { secret: e.target.value })}
                />
                <span className="field-help">
                  {backToKey
                    ? "这个账号原来是免密钥的，改成使用密钥必须填写。"
                    : "留空则继续保留原密钥；填写新密钥将替换旧密钥。密钥写入后不会再显示出来。"}
                </span>
              </label>
            ) : (
              <div className="notice-box" style={{ padding: "8px 12px" }}>本地免密钥访问，不会保存任何密钥。</div>
            )}
            {brokenAnon && (
              <div className="notice-box warn" role="alert">
                免密钥只适用于「OpenAI 兼容」协议。换成其它协议前，请先把这个账号改成使用访问密钥。
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

interface EndpointChangeConfirmProps {
  readonly originalKind: ApiChannelKind;
  readonly originalEndpoint: string;
  readonly kind: ApiChannelKind;
  readonly endpoint: string;
  readonly info: EndpointChangeInfo;
  readonly confirmed: boolean;
  readonly disabled: boolean;
  readonly onChange: (next: boolean) => void;
}

/** Only shown when saved keys would be sent to a different protocol or address. */
export function EndpointChangeConfirm({
  originalKind, originalEndpoint, kind, endpoint, info, confirmed, disabled, onChange,
}: EndpointChangeConfirmProps) {
  return (
    <div className="endpoint-confirm" role="group" aria-label="更换地址的安全确认" data-endpoint-confirm="true">
      <strong>安全确认：旧密钥将被发往新地址</strong>
      <p>你修改了协议或服务地址，下面这些账号还在沿用原来保存的密钥。为避免密钥被误发给陌生服务，需要你亲口确认。</p>
      <div className="endpoint-confirm-route">
        <div>
          <span className="endpoint-confirm-tag">原来</span>
          <div>{CHANNEL_KIND_LABELS[originalKind].replace("直连 API · ", "")}</div>
          <code>{originalEndpoint}</code>
        </div>
        <div aria-hidden="true" className="endpoint-confirm-arrow">→</div>
        <div>
          <span className="endpoint-confirm-tag is-new">改成</span>
          <div>{CHANNEL_KIND_LABELS[kind].replace("直连 API · ", "")}</div>
          <code>{endpoint}</code>
        </div>
      </div>
      <div className="endpoint-confirm-accounts">
        将继续使用旧密钥的账号：
        {info.oldKeyAccounts.map(id => <span key={id} className="tag tag-warn">{id}</span>)}
      </div>
      <p className="field-help">不想发送旧密钥？给这些账号填上新密钥，或改成免密钥，就不用确认。</p>
      <label className="inline-check">
        <input
          type="checkbox"
          data-confirm-endpoint-change="true"
          checked={confirmed}
          disabled={disabled}
          onChange={e => onChange(e.target.checked)}
        />
        <span>我已确认将以上账号的已有密钥发往新地址</span>
      </label>
    </div>
  );
}
