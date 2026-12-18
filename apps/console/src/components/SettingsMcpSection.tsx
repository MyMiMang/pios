import { useState } from "react";
import type { McpExtensionView, McpProbe, McpToolBinding } from "@pios/contracts";
import {
  formatMcpRiskBadge, isValidLoopbackEndpoint, isValidMcpSlug, isValidMcpToken, suggestMcpAlias,
} from "../api/tools-admin-format.ts";
import type { PiSettingsActions } from "../state/usePiSettingsActions.ts";
import { McpStdioSection } from "./McpStdioSection.tsx";

interface DraftToolRow {
  readonly key: string;
  readonly selected: boolean;
  readonly alias: string;
  readonly remote: string;
  readonly risk: McpToolBinding["risk"] | "";
  readonly description: string;
  readonly isManual: boolean;
}

interface SettingsMcpSectionProps {
  readonly extensions: readonly McpExtensionView[];
  readonly busyKey: string | null;
  readonly piSettings?: PiSettingsActions;
  readonly onTestMcp: (input: { readonly id?: string; readonly endpoint: string; readonly token?: string }) => Promise<McpProbe | null>;
  readonly onSaveMcp: (input: {
    readonly id: string;
    readonly endpoint: string;
    readonly token?: string;
    readonly tools: readonly McpToolBinding[];
  }) => Promise<boolean>;
  readonly onRemoveMcp: (id: string) => Promise<boolean>;
}

const RISK_OPTIONS: readonly { readonly value: McpToolBinding["risk"]; readonly label: string }[] = [
  { value: "read", label: "只读" },
  { value: "write", label: "写入需确认" },
  { value: "outbound", label: "外发需确认" },
];

let rowSeq = 1;
function nextRowKey(): string {
  rowSeq += 1;
  return `mcp-row-${rowSeq}`;
}

export function SettingsMcpSection({
  extensions,
  busyKey,
  piSettings,
  onTestMcp,
  onSaveMcp,
  onRemoveMcp,
}: SettingsMcpSectionProps) {
  const [formOpen, setFormOpen] = useState(false);
  const [editingExt, setEditingExt] = useState<McpExtensionView | null>(null);
  const [slug, setSlug] = useState("");
  const [endpoint, setEndpoint] = useState("http://127.0.0.1:19800/mcp");
  const [token, setToken] = useState("");
  const [rows, setRows] = useState<readonly DraftToolRow[]>([]);
  const [probeBanner, setProbeBanner] = useState<string | null>(null);
  const [formErr, setFormErr] = useState<string | null>(null);
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);

  const endpointChanged = Boolean(editingExt && endpoint.trim() !== editingExt.endpoint);
  const tokenRequired = !editingExt || endpointChanged;

  const openCreateForm = () => {
    setEditingExt(null);
    setSlug("");
    setEndpoint("http://127.0.0.1:19800/mcp");
    setToken("");
    setRows([]);
    setProbeBanner(null);
    setFormErr(null);
    setFormOpen(true);
  };

  const openEditForm = (ext: McpExtensionView) => {
    setEditingExt(ext);
    setSlug(ext.id);
    setEndpoint(ext.endpoint);
    setToken("");
    setRows(ext.tools.map(t => ({
      key: nextRowKey(),
      selected: true,
      alias: t.alias,
      remote: t.remote,
      risk: t.risk,
      description: "",
      isManual: false,
    })));
    setProbeBanner(null);
    setFormErr(null);
    setFormOpen(true);
  };

  const handleProbe = async () => {
    const cleanEndpoint = endpoint.trim();
    if (!isValidLoopbackEndpoint(cleanEndpoint)) {
      setFormErr("仅限本机回环地址，例如 http://127.0.0.1:19800/mcp（不能填公网域名或带查询参数）。");
      return;
    }
    if (tokenRequired && !isValidMcpToken(token)) {
      setFormErr(
        endpointChanged
          ? "更换地址必须重新填写访问令牌（至少 16 位可见英文字符，不含空格），绝不把旧令牌发给新地址。"
          : "请先填写 16 位以上的访问令牌（可见字符，不含空格），再测试连接。",
      );
      return;
    }
    if (!tokenRequired && token && !isValidMcpToken(token)) {
      setFormErr("新填写的访问令牌需为 16 位以上的可见字符（不含空格）。");
      return;
    }
    setFormErr(null);
    const probe = await onTestMcp({
      ...(editingExt ? { id: editingExt.id } : {}),
      endpoint: cleanEndpoint,
      ...(token ? { token } : {}),
    });
    if (!probe) return;
    setProbeBanner(`连接成功 · 延迟 ${probe.latencyMs} 毫秒 · 发现 ${probe.remoteTools.length} 个工具`);

    setRows(prev => {
      const byRemote = new Map(prev.map(r => [r.remote, r]));
      const usedAliases = new Set(prev.map(r => r.alias).filter(Boolean));
      const merged: DraftToolRow[] = [];
      for (const rt of probe.remoteTools) {
        const existing = byRemote.get(rt.name);
        if (existing) {
          merged.push({ ...existing, description: rt.description });
          byRemote.delete(rt.name);
        } else {
          const alias = suggestMcpAlias(rt.name, usedAliases);
          usedAliases.add(alias);
          merged.push({
            key: nextRowKey(),
            selected: false,
            alias,
            remote: rt.name,
            risk: "",
            description: rt.description,
            isManual: false,
          });
        }
      }
      for (const leftover of byRemote.values()) merged.push(leftover);
      return merged;
    });
  };

  const addManualRow = () => {
    setRows(prev => [
      ...prev,
      { key: nextRowKey(), selected: true, alias: "", remote: "", risk: "", description: "", isManual: true },
    ]);
  };

  const updateRow = (key: string, patch: Partial<DraftToolRow>) => {
    setRows(prev => prev.map(r => (r.key === key ? { ...r, ...patch } : r)));
  };

  const removeRow = (key: string) => {
    setRows(prev => prev.filter(r => r.key !== key));
  };

  const handleSave = async () => {
    const cleanId = slug.trim();
    const cleanEndpoint = endpoint.trim();
    if (!isValidMcpSlug(cleanId)) {
      setFormErr("扩展标识需以小写字母开头，最多 24 位小写字母、数字或短横线（如 crm-local）。");
      return;
    }
    if (!editingExt && extensions.some(e => e.id === cleanId)) {
      setFormErr("这个扩展标识已经存在，请点下方卡片的「编辑」按钮修改。");
      return;
    }
    if (!isValidLoopbackEndpoint(cleanEndpoint)) {
      setFormErr("仅限本机地址，如 http://127.0.0.1:19800/mcp，不能带账号密码或查询参数。");
      return;
    }
    if (tokenRequired && !isValidMcpToken(token)) {
      setFormErr(
        endpointChanged
          ? "更换地址后必须重新填写访问令牌（16 位以上可见字符，不含空格），绝不把旧令牌发给新地址。"
          : "新建私有扩展必须填写 16 位以上的访问令牌（可见字符，不含空格）。",
      );
      return;
    }
    if (!tokenRequired && token && !isValidMcpToken(token)) {
      setFormErr("访问令牌需为 16 位以上可见字符（不含空格），若不更换请留空。");
      return;
    }

    const picked = rows.filter(r => r.selected);
    if (picked.length === 0 || picked.length > 48) {
      setFormErr("请至少勾选 1 个（最多 48 个）要开放的工具，并为每个工具选定风险档位。");
      return;
    }

    const aliases = new Set<string>();
    const remotes = new Set<string>();
    const bindings: McpToolBinding[] = [];
    for (const r of picked) {
      const a = r.alias.trim();
      const rm = r.remote.trim();
      if (!isValidMcpSlug(a)) {
        setFormErr(`工具别名「${a || "空白"}」格式不对：需小写字母开头，最多 24 位小写字母、数字或短横线。`);
        return;
      }
      if (!rm) {
        setFormErr(`工具「${a}」的远端方法名不能为空。`);
        return;
      }
      if (!r.risk) {
        setFormErr(`请为工具「${a}」明确选择风险档位（只读 / 写入需确认 / 外发需确认）。`);
        return;
      }
      if (aliases.has(a)) {
        setFormErr(`工具别名「${a}」重复了，每个工具需要不同的别名。`);
        return;
      }
      if (remotes.has(rm)) {
        setFormErr(`远端方法「${rm}」重复绑定了，请取消重复勾选。`);
        return;
      }
      aliases.add(a);
      remotes.add(rm);
      bindings.push({ alias: a, remote: rm, risk: r.risk });
    }

    setFormErr(null);
    const ok = await onSaveMcp({
      id: cleanId,
      endpoint: cleanEndpoint,
      ...(token ? { token } : {}),
      tools: bindings,
    });
    if (ok) {
      setFormOpen(false);
      setEditingExt(null);
      setToken("");
    }
  };

  return (
    <section className="set-card" id="settings-mcp-section">
      {piSettings && (
        <McpStdioSection
          servers={piSettings.piMcpServers}
          busyKey={piSettings.piMcpBusyKey}
          onRefresh={piSettings.refreshPiMcp}
          onSave={piSettings.savePiMcp}
          onRemove={piSettings.removePiMcp}
          onTest={piSettings.testPiMcp}
        />
      )}
      <div className="set-card-title" style={piSettings ? { marginTop: 14, paddingTop: 14, borderTop: "1px solid var(--line-subtle)" } : undefined}>
        <span>私有扩展（本机回环 MCP · {extensions.length} 个已登记）</span>
        <button
          type="button"
          id="btn-mcp-new-toggle"
          className={`btn btn-sm${formOpen && !editingExt ? "" : " btn-soft"}`}
          onClick={() => (formOpen ? setFormOpen(false) : openCreateForm())}
        >
          {formOpen ? "收起表单" : "+ 新增私有扩展"}
        </button>
      </div>
      <div className="set-row-desc" style={{ marginTop: -4 }}>
        只允许连接运行在你自己电脑上的本地扩展服务，按工具逐项标清风险档位后再开放给指定员工。访问令牌单独加密存放，绝不回显明文。
      </div>

      {formOpen && (
        <div className="inline-form-box" data-mcp-form="true">
          <strong style={{ fontSize: 13.5 }}>
            {editingExt ? `编辑私有扩展「${editingExt.id}」` : "新增本机私有扩展"}
          </strong>

          <div className="form-grid-2">
            <label className="field-label">
              <span>扩展标识（小写字母、数字和短横线）</span>
              <input
                type="text"
                id="input-mcp-slug"
                className="text-input"
                value={slug}
                disabled={Boolean(editingExt)}
                placeholder="例如：crm-local"
                onChange={e => setSlug(e.target.value)}
              />
            </label>
            <label className="field-label">
              <span>本机回环地址</span>
              <input
                type="text"
                id="input-mcp-endpoint"
                className="text-input"
                value={endpoint}
                placeholder="http://127.0.0.1:19800/mcp"
                onChange={e => setEndpoint(e.target.value)}
              />
            </label>
          </div>
          <div className="set-row-desc" style={{ marginTop: -6 }}>
            仅限本机地址，如 http://127.0.0.1:端口/路径（不支持公网地址、重定向或带查询参数）。
          </div>

          <label className="field-label">
            <span>
              访问令牌{editingExt && !endpointChanged ? "（留空则沿用已保存的访问令牌）" : "（必填，至少 16 位可见字符）"}
            </span>
            <input
              type="password"
              id="input-mcp-token"
              className="text-input"
              autoComplete="new-password"
              value={token}
              placeholder={editingExt && !endpointChanged ? "不修改令牌请直接留空" : "请输入本机扩展的访问令牌（至少 16 位）"}
              onChange={e => setToken(e.target.value)}
            />
          </label>

          {endpointChanged && (
            <div className="notice-box warn" data-mcp-rebind-warning="true">
              <strong>更换地址必须重新填写访问令牌：</strong>为了防止凭据外泄，绝不会把原来地址的旧令牌自动发给新地址。
            </div>
          )}

          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <button
              type="button"
              id="btn-mcp-test"
              className="btn btn-sm btn-soft"
              disabled={busyKey === "mcp-test"}
              onClick={() => void handleProbe()}
            >
              {busyKey === "mcp-test" ? "正在连接并拉取…" : "测试连接并拉取工具"}
            </button>
            <button type="button" className="btn btn-sm" onClick={addManualRow}>
              + 手动添加工具映射
            </button>
          </div>

          {probeBanner && (
            <div className="notice-box ok" data-mcp-probe-ok="true">{probeBanner}</div>
          )}

          {rows.length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <div className="set-row-desc">
                勾选要开放的工具，确认别名并<strong>明确选定每项风险档位</strong>（下方说明来自对端返回，仅作参考，未勾选的工具不会开放）：
              </div>
              {rows.map(row => (
                <div key={row.key} className="mcp-binding-row" data-mcp-tool-row={row.remote || row.key}>
                  <input
                    type="checkbox"
                    aria-label={`启用工具 ${row.remote || row.alias}`}
                    checked={row.selected}
                    onChange={e => updateRow(row.key, { selected: e.target.checked })}
                  />
                  <input
                    type="text"
                    className="text-input"
                    value={row.alias}
                    placeholder="工具别名（如 lookup-client）"
                    onChange={e => updateRow(row.key, { alias: e.target.value })}
                  />
                  <input
                    type="text"
                    className="text-input"
                    value={row.remote}
                    placeholder="远端方法名"
                    disabled={!row.isManual && Boolean(row.remote)}
                    onChange={e => updateRow(row.key, { remote: e.target.value })}
                  />
                  <div className="seg-group" role="group" aria-label="选择风险档位">
                    {RISK_OPTIONS.map(opt => (
                      <button
                        key={opt.value}
                        type="button"
                        className="seg-btn"
                        aria-pressed={row.risk === opt.value}
                        onClick={() => updateRow(row.key, { risk: opt.value, selected: true })}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                  {row.isManual && (
                    <button type="button" className="btn btn-sm btn-ghost" onClick={() => removeRow(row.key)}>删</button>
                  )}
                  {row.description && (
                    <div className="mcp-binding-desc">对端说明：{row.description}</div>
                  )}
                </div>
              ))}
            </div>
          )}

          {formErr && <div className="release-warn-box">{formErr}</div>}

          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
            <button type="button" className="btn btn-sm" onClick={() => setFormOpen(false)}>取消</button>
            <button
              type="button"
              id="btn-mcp-save"
              className="btn btn-sm btn-primary"
              disabled={busyKey !== null}
              onClick={() => void handleSave()}
            >
              {busyKey?.startsWith("mcp-save") ? "保存中…" : "保存私有扩展"}
            </button>
          </div>
        </div>
      )}

      {extensions.length === 0 ? (
        <div className="notice-box" style={{ textAlign: "center" }}>
          还没有登记本机私有扩展。需要让小组读取本地业务系统数据时，点右上角「+ 新增私有扩展」即可接入。
        </div>
      ) : (
        <div className="admin-item-list">
          {extensions.map(ext => (
            <div key={ext.id} className="admin-item-card" data-mcp-card={ext.id}>
              <div className="admin-item-head">
                <div className="admin-item-title">
                  <strong>{ext.id}</strong>
                  <span className="tag tag-ok">访问令牌已安全保存</span>
                  <span className="tag">{ext.tools.length} 个工具</span>
                </div>
                <div className="admin-item-actions">
                  <button type="button" className="btn btn-sm" onClick={() => openEditForm(ext)}>编辑</button>
                  {confirmRemoveId === ext.id ? (
                    <>
                      <button
                        type="button"
                        className="btn btn-sm btn-danger"
                        disabled={busyKey === `mcp-rm-${ext.id}`}
                        onClick={() => {
                          void onRemoveMcp(ext.id).then(ok => {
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
                      onClick={() => setConfirmRemoveId(ext.id)}
                    >
                      删除
                    </button>
                  )}
                </div>
              </div>

              <div className="set-row-desc" style={{ wordBreak: "break-all" }}>
                本机地址：{ext.endpoint}
              </div>

              <div className="mcp-tools-chips">
                {ext.tools.map(t => {
                  const badge = formatMcpRiskBadge(t.risk);
                  const cls = badge.tone === "ok" ? "tag-ok" : (badge.tone === "warn" ? "tag-warn" : "tag-danger");
                  return (
                    <span key={t.alias} className="mcp-tool-pill">
                      <strong>{t.alias}</strong>
                      <span className="mcp-tool-remote">→ {t.remote}</span>
                      <span className={`tag ${cls}`}>{badge.label}</span>
                    </span>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
