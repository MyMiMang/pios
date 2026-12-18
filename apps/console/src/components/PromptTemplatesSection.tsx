import { useEffect, useRef, useState } from "react";
import type { PromptTemplateInput, PromptTemplateView } from "@pios/contracts";
import { copyTextWithFallback, isValidPromptName } from "../api/skill-bundle-helpers.ts";
import { MAX_SKILL_IMPORT_BYTES, utf8ByteLength } from "../api/skill-catalog-helpers.ts";
import type { ActionResult } from "../state/usePiSettingsActions.ts";

interface PromptTemplatesSectionProps {
  readonly prompts: readonly PromptTemplateView[];
  readonly busyKey: string | null;
  readonly onRefresh: () => Promise<readonly PromptTemplateView[]>;
  readonly onSave: (input: PromptTemplateInput) => Promise<ActionResult<PromptTemplateView>>;
  readonly onRemove: (name: string) => Promise<boolean>;
}

export function PromptTemplatesSection({
  prompts,
  busyKey,
  onRefresh,
  onSave,
  onRemove,
}: PromptTemplatesSectionProps) {
  const [formOpen, setFormOpen] = useState(false);
  const [editingName, setEditingName] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [argumentHint, setArgumentHint] = useState("");
  const [content, setContent] = useState("");
  const [formErr, setFormErr] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);

  const [copyFeedback, setCopyFeedback] = useState<{ readonly name: string; readonly ok: boolean } | null>(null);
  const [liveStatus, setLiveStatus] = useState("");
  const copyTimerRef = useRef<number | null>(null);
  const lastAnnouncementRef = useRef("");

  useEffect(() => {
    void onRefresh();
  }, [onRefresh]);

  useEffect(() => () => {
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
  }, []);

  const openCreate = () => {
    setEditingName(null);
    setName("");
    setDescription("");
    setArgumentHint("");
    setContent("");
    setFormErr(null);
    setFormOpen(true);
  };

  const openEdit = (tpl: PromptTemplateView) => {
    setEditingName(tpl.name);
    setName(tpl.name);
    setDescription(tpl.description);
    setArgumentHint(tpl.argumentHint ?? "");
    setContent(tpl.content);
    setFormErr(null);
    setFormOpen(true);
  };

  const handleCopy = async (tplName: string) => {
    const cmd = `/${tplName}`;
    const ok = await copyTextWithFallback(cmd);
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    setCopyFeedback({ name: tplName, ok });
    let msg = ok ? `已复制 ${cmd}` : `复制 ${cmd} 失败`;
    if (msg === lastAnnouncementRef.current) msg += "\u00A0";
    lastAnnouncementRef.current = msg;
    setLiveStatus(msg);
    copyTimerRef.current = window.setTimeout(() => {
      setCopyFeedback(null);
      setLiveStatus("");
      copyTimerRef.current = null;
    }, 2000);
  };

  const handleSave = async () => {
    const cleanName = name.trim();
    const cleanBody = content.trim();
    if (!isValidPromptName(cleanName)) {
      setFormErr("模板名需以小写字母开头，仅含小写字母、数字和单个短横线（最长 48 位，如 weekly-brief）。");
      return;
    }
    if (!cleanBody || utf8ByteLength(cleanBody) > MAX_SKILL_IMPORT_BYTES) {
      setFormErr("模板正文不能为空，且不能超过 32 KB。");
      return;
    }
    setFormErr(null);
    const res = await onSave({
      name: cleanName,
      content: cleanBody,
      ...(description.trim() ? { description: description.trim() } : {}),
      ...(argumentHint.trim() ? { argumentHint: argumentHint.trim() } : {}),
    });
    if (res.ok) {
      setFormOpen(false);
      setEditingName(null);
    } else {
      setFormErr(res.message);
    }
  };

  const saving = Boolean(busyKey?.startsWith("save:"));

  return (
    <section className="set-card" id="settings-prompts-section" data-prompts-section="true">
      <div className="set-card-title">
        <span>提示词模板（{prompts.length} 项）</span>
        <div className="skill-toolbar-actions">
          <button
            type="button"
            id="btn-prompt-new"
            className={`btn btn-sm${formOpen ? "" : " btn-primary"}`}
            onClick={() => (formOpen ? setFormOpen(false) : openCreate())}
          >
            {formOpen ? "收起表单" : "+ 新建模板"}
          </button>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            disabled={busyKey === "list"}
            onClick={() => void onRefresh()}
          >
            {busyKey === "list" ? "刷新中…" : "刷新"}
          </button>
        </div>
      </div>

      <div className="set-row-desc" style={{ marginTop: -4 }}>
        把常用的提问套路存成快捷模板，在聊天框输入 <code>/模板名 内容</code> 就能一键展开，正文里可用 <code>$ARGUMENTS</code> 或 <code>$1</code> 承接你输入的文字。
      </div>

      <span className="sr-only-live" role="status">{liveStatus}</span>

      {formOpen && (
        <div className="inline-form-box" data-prompt-form="true">
          <div className="prompt-form-grid">
            <label className="field-label">
              <span>模板名称（对应 /名称）</span>
              <input
                type="text"
                id="input-prompt-name"
                className="text-input"
                value={name}
                disabled={saving || editingName !== null}
                placeholder="例如：weekly-brief"
                onChange={e => setName(e.target.value)}
              />
            </label>
            <label className="field-label">
              <span>参数提示（选填）</span>
              <input
                type="text"
                id="input-prompt-hint"
                className="text-input"
                value={argumentHint}
                disabled={saving}
                placeholder="例如：<本周重点>"
                onChange={e => setArgumentHint(e.target.value)}
              />
            </label>
          </div>
          <label className="field-label">
            <span>一句话说明（选填）</span>
            <input
              type="text"
              id="input-prompt-desc"
              className="text-input"
              value={description}
              disabled={saving}
              placeholder="例如：把本周零散进展整理成三段式周报"
              onChange={e => setDescription(e.target.value)}
            />
          </label>
          <label className="field-label">
            <span>模板正文</span>
            <textarea
              id="input-prompt-content"
              className="text-input text-area"
              rows={5}
              value={content}
              disabled={saving}
              placeholder="写清楚每次调用时要自动展开的指令内容，可用 $ARGUMENTS 代表你跟在斜杠后面的话…"
              onChange={e => setContent(e.target.value)}
            />
          </label>
          {formErr && <div className="release-warn-box" role="alert">{formErr}</div>}
          <div className="skill-form-foot">
            <button type="button" className="btn btn-sm" disabled={saving} onClick={() => setFormOpen(false)}>取消</button>
            <button
              type="button"
              id="btn-prompt-save"
              className="btn btn-sm btn-primary"
              disabled={saving}
              onClick={() => void handleSave()}
            >
              {saving ? "保存中…" : (editingName ? "保存修改" : "保存模板")}
            </button>
          </div>
        </div>
      )}

      {prompts.length === 0 ? (
        <div className="notice-box" style={{ textAlign: "center" }}>
          还没有创建提示词模板。点右上角「+ 新建模板」，把常用指令做成 <code>/快捷口令</code>。
        </div>
      ) : (
        <div className="admin-item-list">
          {prompts.map(tpl => {
            const copiedState = copyFeedback?.name === tpl.name ? copyFeedback : null;
            const removing = busyKey === `rm:${tpl.name}`;
            return (
              <div key={tpl.name} className="admin-item-card" data-prompt-card={tpl.name}>
                <div className="admin-item-head">
                  <div className="admin-item-title">
                    <strong>/{tpl.name}</strong>
                    {tpl.argumentHint && <span className="tag">{tpl.argumentHint}</span>}
                  </div>
                  <div className="admin-item-actions">
                    <button
                      type="button"
                      className={`btn btn-sm${copiedState?.ok ? " btn-soft" : ""}`}
                      onClick={() => void handleCopy(tpl.name)}
                    >
                      {copiedState ? (copiedState.ok ? "已复制" : "复制失败") : `复制 /${tpl.name}`}
                    </button>
                    <button type="button" className="btn btn-sm" onClick={() => openEdit(tpl)}>编辑</button>
                    {confirmRemove === tpl.name ? (
                      <>
                        <button
                          type="button"
                          className="btn btn-sm btn-danger"
                          disabled={removing}
                          onClick={() => {
                            void onRemove(tpl.name).then(ok => {
                              if (ok) setConfirmRemove(null);
                            });
                          }}
                        >
                          {removing ? "删除中…" : "确认删除"}
                        </button>
                        <button type="button" className="btn btn-sm" onClick={() => setConfirmRemove(null)}>取消</button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-sm btn-danger-ghost"
                        onClick={() => setConfirmRemove(tpl.name)}
                      >
                        删除
                      </button>
                    )}
                  </div>
                </div>
                {tpl.description && <div className="admin-item-preview">{tpl.description}</div>}
                <pre className="doc-preview-pre compact prompt-snippet-pre">{tpl.content}</pre>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
