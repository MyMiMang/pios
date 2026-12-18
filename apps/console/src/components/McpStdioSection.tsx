import { useEffect, useState } from "react";
import type {
  McpExtensionView, PiMcpExposure, PiMcpServerInput, PiMcpServerView, PiMcpTestResult,
} from "@pios/contracts";
import type { ActionResult } from "../state/usePiSettingsActions.ts";

interface McpStdioSectionProps {
  readonly servers: readonly PiMcpServerView[];
  readonly legacyExtensions?: readonly McpExtensionView[];
  readonly busyKey: string | null;
  readonly onRefresh: () => Promise<readonly PiMcpServerView[]>;
  readonly onSave: (input: PiMcpServerInput) => Promise<ActionResult<PiMcpServerView>>;
  readonly onRemove: (id: string) => Promise<boolean>;
  readonly onRemoveLegacy?: (id: string) => Promise<boolean>;
  readonly onTest: (input: PiMcpServerInput) => Promise<ActionResult<PiMcpTestResult>>;
}

interface KvRow {
  readonly rowId: number;
  readonly key: string;
  readonly value: string;
}

const SERVER_ID_RE = /^[a-z][a-z0-9-]{0,31}$/;
const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const HEADER_KEY_RE = /^[A-Za-z0-9-]{1,64}$/;

function parseArgsLines(raw: string): readonly string[] {
  return raw
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean);
}

export function McpStdioSection({
  servers,
  legacyExtensions = [],
  busyKey,
  onRefresh,
  onSave,
  onRemove,
  onRemoveLegacy,
  onTest,
}: McpStdioSectionProps) {
  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingEnvKeys, setEditingEnvKeys] = useState<readonly string[]>([]);
  const [id, setId] = useState("");
  const [transport, setTransport] = useState<"stdio" | "http">("stdio");
  const [command, setCommand] = useState("");
  const [argsText, setArgsText] = useState("");
  const [url, setUrl] = useState("");
  const [exposure, setExposure] = useState<PiMcpExposure>("deferred");
  const [enabled, setEnabled] = useState(true);
  const [description, setDescription] = useState("");
  const [kvRows, setKvRows] = useState<readonly KvRow[]>([]);
  const [nextRowId, setNextRowId] = useState(1);

  const [formErr, setFormErr] = useState<string | null>(null);
  const [probeResult, setProbeResult] = useState<PiMcpTestResult | null>(null);
  const [rowProbes, setRowProbes] = useState<Readonly<Record<string, { readonly ok: boolean; readonly text: string }>>>({});
  const [rowTestingId, setRowTestingId] = useState<string | null>(null);
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);

  useEffect(() => {
    void onRefresh();
  }, [onRefresh]);

  const openCreate = () => {
    setEditingId(null);
    setEditingEnvKeys([]);
    setId("");
    setTransport("stdio");
    setCommand("");
    setArgsText("");
    setUrl("");
    setExposure("deferred");
    setEnabled(true);
    setDescription("");
    setKvRows([]);
    setProbeResult(null);
    setFormErr(null);
    setFormOpen(true);
  };

  const openEdit = (srv: PiMcpServerView) => {
    setEditingId(srv.id);
    setEditingEnvKeys(srv.envKeys ?? []);
    setId(srv.id);
    setTransport(srv.transport);
    setCommand(srv.command ?? "");
    setArgsText((srv.args ?? []).join("\n"));
    setUrl(srv.url ?? "");
    setExposure(srv.exposure);
    setEnabled(srv.enabled);
    setDescription(srv.description ?? "");
    setKvRows([]);
    setProbeResult(null);
    setFormErr(null);
    setFormOpen(true);
  };

  const addKvRow = () => {
    setKvRows(prev => [...prev, { rowId: nextRowId, key: "", value: "" }]);
    setNextRowId(n => n + 1);
  };

  const updateKvRow = (rowId: number, patch: Partial<Pick<KvRow, "key" | "value">>) => {
    setKvRows(prev => prev.map(r => (r.rowId === rowId ? { ...r, ...patch } : r)));
  };

  const removeKvRow = (rowId: number) => {
    setKvRows(prev => prev.filter(r => r.rowId !== rowId));
  };

  const buildInput = (): { readonly ok: true; readonly input: PiMcpServerInput } | { readonly ok: false; readonly error: string } => {
    const cleanId = id.trim();
    if (!SERVER_ID_RE.test(cleanId)) {
      return { ok: false, error: "扩展名称需以小写字母开头，仅含小写字母、数字和短横线（最长 32 位）。" };
    }
    const kvMap: Record<string, string> = {};
    for (const row of kvRows) {
      const k = row.key.trim();
      if (!k && !row.value) continue;
      if (transport === "stdio" && !ENV_KEY_RE.test(k)) {
        return { ok: false, error: `环境变量名「${k || "空"}」不合法，只能包含字母、数字和下划线。` };
      }
      if (transport === "http" && !HEADER_KEY_RE.test(k)) {
        return { ok: false, error: `请求头名称「${k || "空"}」不合法，只能包含字母、数字和短横线。` };
      }
      kvMap[k] = row.value;
    }
    const hasKv = Object.keys(kvMap).length > 0;

    if (transport === "stdio") {
      const cleanCmd = command.trim();
      if (!cleanCmd) return { ok: false, error: "请填写要启动的本地命令（例如 npx、node 或 python3）。" };
      const args = parseArgsLines(argsText);
      return {
        ok: true,
        input: {
          id: cleanId,
          transport: "stdio",
          command: cleanCmd,
          ...(args.length > 0 ? { args } : {}),
          ...(hasKv ? { env: kvMap } : {}),
          exposure,
          enabled,
          ...(description.trim() ? { description: description.trim() } : {}),
        },
      };
    }

    const cleanUrl = url.trim();
    if (!/^https?:\/\//i.test(cleanUrl)) {
      return { ok: false, error: "远程接口地址须以 https:// 或 http:// 开头。" };
    }
    return {
      ok: true,
      input: {
        id: cleanId,
        transport: "http",
        url: cleanUrl,
        ...(hasKv ? { headers: kvMap } : {}),
        exposure,
        enabled,
        ...(description.trim() ? { description: description.trim() } : {}),
      },
    };
  };

  const handleTest = async () => {
    const built = buildInput();
    if (!built.ok) {
      setFormErr(built.error);
      return;
    }
    setFormErr(null);
    setProbeResult(null);
    const res = await onTest(built.input);
    if (res.ok) setProbeResult(res.value);
    else setFormErr(res.message);
  };

  const handleSave = async () => {
    const built = buildInput();
    if (!built.ok) {
      setFormErr(built.error);
      return;
    }
    setFormErr(null);
    const res = await onSave(built.input);
    if (res.ok) {
      setFormOpen(false);
      setEditingId(null);
      setProbeResult(null);
    } else {
      setFormErr(res.message);
    }
  };

  const handleRowTest = async (srv: PiMcpServerView) => {
    setRowTestingId(srv.id);
    try {
      const input: PiMcpServerInput = srv.transport === "stdio"
        ? {
            id: srv.id,
            transport: "stdio",
            command: srv.command ?? "",
            ...(srv.args && srv.args.length > 0 ? { args: srv.args } : {}),
            exposure: srv.exposure,
            enabled: srv.enabled,
            ...(srv.description ? { description: srv.description } : {}),
          }
        : {
            id: srv.id,
            transport: "http",
            url: srv.url ?? "",
            exposure: srv.exposure,
            enabled: srv.enabled,
            ...(srv.description ? { description: srv.description } : {}),
          };
      const res = await onTest(input);
      setRowProbes(prev => ({
        ...prev,
        [srv.id]: res.ok
          ? { ok: true, text: `连接正常（${res.value.latencyMs}ms · ${res.value.tools.length} 个工具）` }
          : { ok: false, text: res.message },
      }));
    } finally {
      setRowTestingId(null);
    }
  };

  const testing = busyKey === "test";
  const saving = Boolean(busyKey?.startsWith("save:"));
  const totalCount = servers.length + legacyExtensions.length;

  return (
    <div className="mcp-stdio-block" data-mcp-stdio-section="true">
      <div className="set-card-title">
        <span>外部扩展（MCP · {totalCount} 项）</span>
        <div className="skill-toolbar-actions">
          <button
            type="button"
            id="btn-mcp-stdio-new"
            className={`btn btn-sm${formOpen ? "" : " btn-primary"}`}
            onClick={() => (formOpen ? setFormOpen(false) : openCreate())}
          >
            {formOpen ? "收起表单" : "+ 添加扩展"}
          </button>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            disabled={busyKey === "list"}
            onClick={() => void onRefresh()}
          >
            刷新
          </button>
        </div>
      </div>

      <div className="set-row-desc" style={{ marginTop: -4 }}>
        统一接入本地命令行（stdio）或远程 HTTP 接口型 MCP 扩展。默认「按需搜索」，需要时由派司自动启用，不占用日常对话空间。
      </div>

      {formOpen && (
        <div className="inline-form-box" data-mcp-stdio-form="true">
          <div className="mcp-form-top-row">
            <div className="seg-group" role="group" aria-label="连接方式">
              <button
                type="button"
                className="seg-btn"
                aria-pressed={transport === "stdio"}
                onClick={() => { setTransport("stdio"); setProbeResult(null); setFormErr(null); }}
              >
                本地命令 (stdio)
              </button>
              <button
                type="button"
                className="seg-btn"
                aria-pressed={transport === "http"}
                onClick={() => { setTransport("http"); setProbeResult(null); setFormErr(null); }}
              >
                远程地址 (HTTP)
              </button>
            </div>
            <label className="inline-check">
              <input
                type="checkbox"
                checked={enabled}
                onChange={e => setEnabled(e.target.checked)}
              />
              <span>启用此扩展</span>
            </label>
          </div>

          <div className="prompt-form-grid">
            <label className="field-label">
              <span>扩展标识（英文小写与短横线）</span>
              <input
                type="text"
                id="input-mcp-stdio-id"
                className="text-input"
                value={id}
                disabled={saving || editingId !== null}
                placeholder="例如：local-docs 或 github-mcp"
                onChange={e => setId(e.target.value)}
              />
            </label>
            <div className="field-label">
              <span>暴露方式</span>
              <div className="seg-group" role="group" aria-label="工具暴露方式">
                <button
                  type="button"
                  className="seg-btn"
                  aria-pressed={exposure === "direct"}
                  onClick={() => setExposure("direct")}
                >
                  直接可用
                </button>
                <button
                  type="button"
                  className="seg-btn"
                  aria-pressed={exposure === "deferred"}
                  onClick={() => setExposure("deferred")}
                >
                  按需搜索
                </button>
              </div>
            </div>
          </div>

          {transport === "stdio" ? (
            <>
              <label className="field-label">
                <span>启动命令</span>
                <input
                  type="text"
                  id="input-mcp-stdio-cmd"
                  className="text-input"
                  value={command}
                  placeholder="例如：npx、node 或 /usr/local/bin/my-mcp"
                  onChange={e => setCommand(e.target.value)}
                />
              </label>
              <label className="field-label">
                <span>启动参数（每行一个参数，选填）</span>
                <textarea
                  id="input-mcp-stdio-args"
                  className="text-input text-area"
                  rows={3}
                  value={argsText}
                  placeholder={"-y\n@modelcontextprotocol/server-filesystem\n./docs"}
                  onChange={e => setArgsText(e.target.value)}
                />
              </label>
            </>
          ) : (
            <label className="field-label">
              <span>远程接口地址（HTTP / HTTPS）</span>
              <input
                type="url"
                id="input-mcp-stdio-url"
                className="text-input"
                value={url}
                placeholder="https://example.com/mcp 或 http://127.0.0.1:8080/mcp"
                onChange={e => setUrl(e.target.value)}
              />
            </label>
          )}

          <label className="field-label">
            <span>一句话用途说明（选填）</span>
            <input
              type="text"
              className="text-input"
              value={description}
              placeholder="例如：只读检索本地知识库文档"
              onChange={e => setDescription(e.target.value)}
            />
          </label>

          <div className="mcp-kv-box">
            <div className="mcp-kv-head">
              <span>{transport === "stdio" ? "环境变量（选填，不回显旧密钥）" : "自定义请求头（选填，不回显旧密钥）"}</span>
              <button type="button" className="btn btn-sm btn-soft" onClick={addKvRow}>
                + 添加一项
              </button>
            </div>
            {editingId && editingEnvKeys.length > 0 && kvRows.length === 0 && (
              <div className="field-help">
                已安全保存：{editingEnvKeys.join("、")}。留空将保留原配置，填写新项将覆盖。
              </div>
            )}
            {kvRows.map(row => (
              <div key={row.rowId} className="mcp-kv-row">
                <input
                  type="text"
                  className="text-input"
                  value={row.key}
                  placeholder={transport === "stdio" ? "变量名如 API_KEY" : "请求头如 Authorization"}
                  onChange={e => updateKvRow(row.rowId, { key: e.target.value })}
                />
                <input
                  type="password"
                  className="text-input"
                  autoComplete="off"
                  value={row.value}
                  placeholder="填写对应值"
                  onChange={e => updateKvRow(row.rowId, { value: e.target.value })}
                />
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => removeKvRow(row.rowId)}>删</button>
              </div>
            ))}
          </div>

          {probeResult && (
            <div className="notice-box" data-mcp-stdio-probe="true">
              <strong>连接成功（延迟 {probeResult.latencyMs} 毫秒）</strong>，发现 {probeResult.tools.length} 个工具：
              {probeResult.tools.length > 0 && (
                <div className="mcp-tools-chips" style={{ marginTop: 6 }}>
                  {probeResult.tools.slice(0, 12).map(t => (
                    <span key={t.name} className="mcp-tool-pill">
                      <strong>{t.name}</strong>
                      {t.description && <span className="mcp-tool-remote">{t.description}</span>}
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}

          {formErr && <div className="release-warn-box" role="alert">{formErr}</div>}

          <div className="skill-form-foot">
            <button type="button" className="btn btn-sm" disabled={testing || saving} onClick={() => setFormOpen(false)}>
              取消
            </button>
            <button
              type="button"
              id="btn-mcp-stdio-test"
              className="btn btn-sm btn-soft"
              disabled={testing || saving}
              onClick={() => void handleTest()}
            >
              {testing ? "测试连接中…" : "测试连接"}
            </button>
            <button
              type="button"
              id="btn-mcp-stdio-save"
              className="btn btn-sm btn-primary"
              disabled={testing || saving}
              onClick={() => void handleSave()}
            >
              {saving ? "保存中…" : "保存扩展"}
            </button>
          </div>
        </div>
      )}

      {totalCount === 0 ? (
        <div className="notice-box" style={{ textAlign: "center" }}>
          还没有配置外部 MCP 扩展。点右上角「+ 添加扩展」即可接入本地命令或远程 HTTP 服务。
        </div>
      ) : (
        <div className="admin-item-list" data-mcp-unified-list="true">
          {servers.map(srv => {
            const rowProbe = rowProbes[srv.id];
            return (
              <div key={srv.id} className="admin-item-card" data-mcp-stdio-card={srv.id}>
                <div className="admin-item-head">
                  <div className="admin-item-title">
                    <strong>{srv.id}</strong>
                    <span className="tag tag-accent">{srv.transport === "stdio" ? "本地命令" : "HTTP"}</span>
                    <span className="tag">{srv.exposure === "direct" ? "直接可用" : "按需搜索"}</span>
                    <span className={`tag ${srv.enabled ? "tag-ok" : ""}`}>{srv.enabled ? "已启用" : "已停用"}</span>
                  </div>
                  <div className="admin-item-actions">
                    <button
                      type="button"
                      className="btn btn-sm btn-soft"
                      disabled={rowTestingId !== null || busyKey === "test"}
                      onClick={() => void handleRowTest(srv)}
                    >
                      {rowTestingId === srv.id ? "测试中…" : "测试连接"}
                    </button>
                    <button type="button" className="btn btn-sm" onClick={() => openEdit(srv)}>编辑</button>
                    {confirmRemoveId === srv.id ? (
                      <>
                        <button
                          type="button"
                          className="btn btn-sm btn-danger"
                          disabled={busyKey === `rm:${srv.id}`}
                          onClick={() => {
                            void onRemove(srv.id).then(ok => {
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
                        onClick={() => setConfirmRemoveId(srv.id)}
                      >
                        删除
                      </button>
                    )}
                  </div>
                </div>

                {srv.description && <div className="admin-item-preview">{srv.description}</div>}

                <code className="skill-path-code">
                  {srv.transport === "stdio"
                    ? [srv.command ?? "", ...(srv.args ?? [])].filter(Boolean).join(" ")
                    : (srv.url ?? "")}
                </code>

                {srv.envKeys && srv.envKeys.length > 0 && (
                  <div className="skill-fm-tags">
                    <span className="field-help">已配凭据键：</span>
                    {srv.envKeys.map(k => <span key={k} className="tag">{k}</span>)}
                  </div>
                )}

                {rowProbe && (
                  <div className={`mcp-unified-probe${rowProbe.ok ? " is-ok" : " is-err"}`} role="status">
                    {rowProbe.text}
                  </div>
                )}
              </div>
            );
          })}

          {legacyExtensions.map(ext => {
            const rmKey = `legacy:${ext.id}`;
            return (
              <div key={rmKey} className="admin-item-card" data-mcp-card={ext.id}>
                <div className="admin-item-head">
                  <div className="admin-item-title">
                    <strong>{ext.id}</strong>
                    <span className="tag tag-accent">HTTP</span>
                    <span className="tag">本机回环</span>
                    <span className="tag tag-ok">{ext.tools.length} 个工具</span>
                  </div>
                  <div className="admin-item-actions">
                    {onRemoveLegacy && (confirmRemoveId === rmKey ? (
                      <>
                        <button
                          type="button"
                          className="btn btn-sm btn-danger"
                          disabled={busyKey === `mcp-rm-${ext.id}`}
                          onClick={() => {
                            void onRemoveLegacy(ext.id).then(ok => {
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
                        onClick={() => setConfirmRemoveId(rmKey)}
                      >
                        删除
                      </button>
                    ))}
                  </div>
                </div>
                <code className="skill-path-code">{ext.endpoint}</code>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
