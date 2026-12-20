import { useEffect, useState } from "react";
import type { AssistantVaultEntryInput, AssistantVaultEntryView, AssistantVaultKind } from "@pios/contracts";
import type { Phase3Actions } from "../state/usePhase3Actions.ts";

interface AssistantVaultSectionProps {
  readonly phase3: Phase3Actions;
}

interface MailPreset {
  readonly id: string;
  readonly label: string;
  readonly imapHost: string;
  readonly imapPort: number;
  readonly smtpHost: string;
  readonly smtpPort: number;
}

const MAIL_PRESETS: readonly MailPreset[] = [
  { id: "qq", label: "QQ 邮箱", imapHost: "imap.qq.com", imapPort: 993, smtpHost: "smtp.qq.com", smtpPort: 465 },
  { id: "163", label: "163 邮箱", imapHost: "imap.163.com", imapPort: 993, smtpHost: "smtp.163.com", smtpPort: 465 },
  { id: "gmail", label: "Gmail", imapHost: "imap.gmail.com", imapPort: 993, smtpHost: "smtp.gmail.com", smtpPort: 465 },
  { id: "outlook", label: "Outlook", imapHost: "outlook.office365.com", imapPort: 993, smtpHost: "smtp.office365.com", smtpPort: 587 },
];

export function AssistantVaultSection({ phase3 }: AssistantVaultSectionProps) {
  const { refreshVaultEntries } = phase3;
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<AssistantVaultEntryView | null>(null);
  const [kind, setKind] = useState<AssistantVaultKind>("mailbox");
  const [label, setLabel] = useState("");
  const [email, setEmail] = useState("");
  const [service, setService] = useState("");
  const [username, setUsername] = useState("");
  const [endpoint, setEndpoint] = useState("");
  const [imapHost, setImapHost] = useState("");
  const [imapPort, setImapPort] = useState("993");
  const [smtpHost, setSmtpHost] = useState("");
  const [smtpPort, setSmtpPort] = useState("465");
  const [notes, setNotes] = useState("");
  const [secret, setSecret] = useState("");
  const [clearSecret, setClearSecret] = useState(false);
  const [formErr, setFormErr] = useState<string | null>(null);
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);

  useEffect(() => {
    void refreshVaultEntries();
  }, [refreshVaultEntries]);

  const openCreate = (initialKind: AssistantVaultKind = "mailbox") => {
    setEditing(null);
    setKind(initialKind);
    setLabel("");
    setEmail("");
    setService("");
    setUsername("");
    setEndpoint("");
    setImapHost("");
    setImapPort("993");
    setSmtpHost("");
    setSmtpPort("465");
    setNotes("");
    setSecret("");
    setClearSecret(false);
    setFormErr(null);
    setFormOpen(true);
  };

  const openEdit = (item: AssistantVaultEntryView) => {
    setEditing(item);
    setKind(item.kind);
    setLabel(item.label);
    setEmail(item.email ?? "");
    setService(item.service ?? "");
    setUsername(item.username ?? "");
    setEndpoint(item.endpoint ?? "");
    setImapHost(item.imapHost ?? "");
    setImapPort(String(item.imapPort ?? 993));
    setSmtpHost(item.smtpHost ?? "");
    setSmtpPort(String(item.smtpPort ?? 465));
    setNotes(item.notes ?? "");
    setSecret("");
    setClearSecret(false);
    setFormErr(null);
    setFormOpen(true);
  };

  const applyPreset = (p: MailPreset) => {
    setImapHost(p.imapHost);
    setImapPort(String(p.imapPort));
    setSmtpHost(p.smtpHost);
    setSmtpPort(String(p.smtpPort));
    if (!label.trim()) setLabel(`派司工作邮箱（${p.label}）`);
  };

  const handleSave = async () => {
    const cleanLabel = label.trim();
    if (!cleanLabel) { setFormErr("请填写名称，方便识别。"); return; }
    if (kind === "mailbox") {
      if (!email.trim() || !email.includes("@")) { setFormErr("请填写派司独立工作邮箱地址。"); return; }
      if (!imapHost.trim() && !smtpHost.trim()) { setFormErr("请至少填写收信（IMAP）或发信（SMTP）服务器地址，或点上方预设一键填充。"); return; }
      if (!editing?.hasSecret && !secret.trim()) { setFormErr("新建邮箱需要填写邮箱授权码或专用密码。"); return; }
    } else if (!service.trim()) {
      setFormErr("请填写服务或平台名称（如 GitHub 工作号）。");
      return;
    }
    const parsedImap = Number.parseInt(imapPort.trim(), 10);
    const parsedSmtp = Number.parseInt(smtpPort.trim(), 10);
    if (kind === "mailbox" && imapHost.trim() && (!Number.isSafeInteger(parsedImap) || parsedImap < 1 || parsedImap > 65535)) {
      setFormErr("收信 IMAP 端口号须为 1–65535 的整数。");
      return;
    }
    if (kind === "mailbox" && smtpHost.trim() && (!Number.isSafeInteger(parsedSmtp) || parsedSmtp < 1 || parsedSmtp > 65535)) {
      setFormErr("发信 SMTP 端口号须为 1–65535 的整数。");
      return;
    }
    setFormErr(null);
    const payload: AssistantVaultEntryInput = {
      ...(editing ? { id: editing.id } : {}),
      label: cleanLabel,
      kind,
      ...(kind === "mailbox" ? {
        email: email.trim(),
        username: username.trim() || email.trim(),
        imapHost: imapHost.trim() || null,
        imapPort: imapHost.trim() ? parsedImap : null,
        imapTls: parsedImap !== 143,
        smtpHost: smtpHost.trim() || null,
        smtpPort: smtpHost.trim() ? parsedSmtp : null,
        smtpTls: parsedSmtp !== 587 && parsedSmtp !== 25,
      } : {
        service: service.trim(),
        username: username.trim() || null,
        endpoint: endpoint.trim() || null,
      }),
      notes: notes.trim() || null,
      ...(clearSecret ? { clearSecret: true } : secret.trim() ? { secret: secret.trim() } : {}),
    };
    const res = await phase3.saveVaultEntry(payload);
    if (res.ok) { setFormOpen(false); setEditing(null); setSecret(""); }
    else setFormErr(res.message);
  };

  const busy = phase3.vaultBusyKey !== null;

  return (
    <section className="set-card" id="settings-assistant-vault-card" data-assistant-vault="true">
      <div className="set-card-title">
        <span>派司专属加密密码箱（{phase3.vaultEntries.length}）</span>
        <div className="skill-toolbar-actions">
          <button
            type="button"
            id="btn-vault-new"
            className={`btn btn-sm${formOpen ? "" : " btn-primary"}`}
            onClick={() => (formOpen ? setFormOpen(false) : openCreate("mailbox"))}
          >
            {formOpen ? "收起表单" : "+ 添加工作邮箱 / 账号"}
          </button>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            disabled={busy}
            onClick={() => void refreshVaultEntries()}
          >
            刷新
          </button>
        </div>
      </div>

      <div className="set-row-desc" style={{ marginTop: -4 }}>
        专门给派司配独立工作邮箱和专用账号，使用 AES-256-GCM 单独加密，与你的个人账号和系统钥匙串彻底分开。授权码写入后永不回显；派司自动查收和读信免打扰，对外发邮件前仍必须等你点头确认。
      </div>

      {formOpen && (
        <div className="inline-form-box" data-vault-form="true">
          <div className="seg-group" role="group" aria-label="密码箱条目类型">
            <button type="button" className="seg-btn" aria-pressed={kind === "mailbox"} onClick={() => { setKind("mailbox"); setFormErr(null); }}>
              独立工作邮箱
            </button>
            <button type="button" className="seg-btn" aria-pressed={kind === "credential"} onClick={() => { setKind("credential"); setFormErr(null); }}>
              专用账号 / 密钥
            </button>
          </div>

          {kind === "mailbox" && (
            <div className="skill-toolbar-actions" style={{ flexWrap: "wrap" }}>
              <span className="set-row-desc">常用邮箱一键填服务器：</span>
              {MAIL_PRESETS.map(p => (
                <button key={p.id} type="button" className="btn btn-sm btn-soft" onClick={() => applyPreset(p)}>
                  {p.label}
                </button>
              ))}
            </div>
          )}

          <label className="field-label">
            <span>名称</span>
            <input
              type="text"
              id="input-vault-label"
              className="text-input"
              maxLength={120}
              value={label}
              placeholder={kind === "mailbox" ? "例如：派司独立工作邮箱" : "例如：GitHub 工作号"}
              onChange={e => setLabel(e.target.value)}
            />
          </label>

          {kind === "mailbox" ? (
            <>
              <label className="field-label">
                <span>工作邮箱地址</span>
                <input
                  type="email"
                  id="input-vault-email"
                  className="text-input"
                  value={email}
                  placeholder="assistant@example.com"
                  onChange={e => setEmail(e.target.value)}
                />
              </label>
              <div className="ws-dir-input-row">
                <input type="text" className="text-input" value={imapHost} placeholder="收信 IMAP 服务器（如 imap.qq.com）" onChange={e => setImapHost(e.target.value)} />
                <input type="text" className="text-input" style={{ maxWidth: 96 }} value={imapPort} placeholder="993" onChange={e => setImapPort(e.target.value)} />
              </div>
              <div className="ws-dir-input-row">
                <input type="text" className="text-input" value={smtpHost} placeholder="发信 SMTP 服务器（如 smtp.qq.com）" onChange={e => setSmtpHost(e.target.value)} />
                <input type="text" className="text-input" style={{ maxWidth: 96 }} value={smtpPort} placeholder="465" onChange={e => setSmtpPort(e.target.value)} />
              </div>
            </>
          ) : (
            <>
              <label className="field-label">
                <span>所属服务 / 平台</span>
                <input type="text" className="text-input" value={service} placeholder="例如：GitHub、Notion、企业内部平台" onChange={e => setService(e.target.value)} />
              </label>
              <label className="field-label">
                <span>服务地址（可选）</span>
                <input type="url" className="text-input" value={endpoint} placeholder="https://example.com" onChange={e => setEndpoint(e.target.value)} />
              </label>
            </>
          )}

          <label className="field-label">
            <span>登录用户名（邮箱默认同上，可留空）</span>
            <input type="text" className="text-input" value={username} placeholder="留空默认使用邮箱地址" onChange={e => setUsername(e.target.value)} />
          </label>

          <label className="field-label">
            <span>{kind === "mailbox" ? "邮箱授权码 / 专用密码（加密保存，永不回显）" : "专用密码 / Token / API Key（加密保存）"}</span>
            <input
              type="password"
              id="input-vault-secret"
              className="text-input"
              autoComplete="new-password"
              value={secret}
              disabled={clearSecret}
              placeholder={editing?.hasSecret ? "已加密保存，留空则保持不变" : "填入授权码或密码"}
              onChange={e => setSecret(e.target.value)}
            />
          </label>

          {editing?.hasSecret && (
            <label className="inline-check">
              <input type="checkbox" checked={clearSecret} onChange={e => setClearSecret(e.target.checked)} />
              <span>清除当前已保存的授权码 / 密钥</span>
            </label>
          )}

          <label className="field-label">
            <span>用途备注（可选，勿填密码）</span>
            <input type="text" className="text-input" maxLength={400} value={notes} placeholder="例如：用于接收订阅邮件、项目通知与客户资料" onChange={e => setNotes(e.target.value)} />
          </label>

          {formErr && <div className="release-warn-box" role="alert">{formErr}</div>}

          <div className="skill-toolbar-actions">
            <button type="button" id="btn-vault-save" className="btn btn-sm btn-primary" disabled={busy} onClick={() => void handleSave()}>
              {busy ? "加密保存中…" : "加密保存"}
            </button>
            <button type="button" className="btn btn-sm" onClick={() => { setFormOpen(false); setEditing(null); }}>
              取消
            </button>
          </div>
        </div>
      )}

      {phase3.vaultEntries.length === 0 ? (
        <div className="notice-box" data-vault-empty="true">
          还没有给派司配置独立工作邮箱或专用账号。点右上角「+ 添加工作邮箱 / 账号」即可安全存进专属密码箱。
        </div>
      ) : (
        <div className="engine-flat-list" data-vault-list="true">
          {phase3.vaultEntries.map(item => (
            <div key={item.id} className="engine-flat-row" data-vault-entry={item.id}>
              <div className="engine-flat-main">
                <div className="engine-flat-head">
                  <strong>{item.label}</strong>
                  <span className="tag">{item.kind === "mailbox" ? "独立工作邮箱" : "专用账号"}</span>
                  <span className={`tag${item.hasSecret ? " tag-ok" : " tag-warn"}`}>
                    {item.hasSecret ? "已加密托管" : "未填密钥"}
                  </span>
                  {item.lastTestOk !== null && (
                    <span className={`tag${item.lastTestOk ? " tag-ok" : " tag-warn"}`}>
                      {item.lastTestOk ? "连接正常" : "连接未通过"}
                    </span>
                  )}
                </div>
                <div className="set-row-desc">
                  {item.kind === "mailbox"
                    ? `${item.email ?? ""} · 收信 ${item.imapHost ?? "未配"}${item.imapPort ? `:${item.imapPort}` : ""} · 发信 ${item.smtpHost ?? "未配"}${item.smtpPort ? `:${item.smtpPort}` : ""}`
                    : `${item.service ?? ""}${item.username ? ` · 账号 ${item.username}` : ""}`}
                </div>
                {item.notes && <div className="set-row-desc">{item.notes}</div>}
              </div>
              <div className="skill-toolbar-actions">
                {item.kind === "mailbox" && item.imapHost && (
                  <button type="button" className="btn btn-sm btn-soft" disabled={busy} onClick={() => void phase3.testVaultEntry(item.id)}>
                    测试连接
                  </button>
                )}
                <button type="button" className="btn btn-sm" disabled={busy} onClick={() => openEdit(item)}>
                  编辑
                </button>
                {confirmRemoveId === item.id ? (
                  <button type="button" className="btn btn-sm btn-danger" disabled={busy} onClick={() => { setConfirmRemoveId(null); void phase3.removeVaultEntry(item.id); }}>
                    确认删除
                  </button>
                ) : (
                  <button type="button" className="btn btn-sm btn-ghost" disabled={busy} onClick={() => setConfirmRemoveId(item.id)}>
                    删除
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
