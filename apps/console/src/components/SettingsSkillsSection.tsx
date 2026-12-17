import { useState } from "react";
import type { SkillSummary, SkillVersion } from "@pios/contracts";
import { isValidSkillId } from "../api/tools-admin-format.ts";

interface SettingsSkillsSectionProps {
  readonly skills: readonly SkillSummary[];
  readonly busyKey: string | null;
  readonly onGetSkill: (id: string, version?: number) => Promise<SkillVersion | null>;
  readonly onPublishSkill: (id: string, body: string, expectedVersion: number) => Promise<SkillVersion | null>;
}

const MAX_SKILL_BODY_LEN = 32_768;

export function SettingsSkillsSection({
  skills,
  busyKey,
  onGetSkill,
  onPublishSkill,
}: SettingsSkillsSectionProps) {
  const [creating, setCreating] = useState(false);
  const [newId, setNewId] = useState("");
  const [newBody, setNewBody] = useState("");
  const [createErr, setCreateErr] = useState<string | null>(null);

  const [viewingId, setViewingId] = useState<string | null>(null);
  const [viewingBody, setViewingBody] = useState<string>("");
  const [viewingLoading, setViewingLoading] = useState(false);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editBody, setEditBody] = useState("");
  const [editErr, setEditErr] = useState<string | null>(null);

  const handleToggleView = async (sk: SkillSummary) => {
    if (viewingId === sk.id) {
      setViewingId(null);
      return;
    }
    setEditingId(null);
    setViewingId(sk.id);
    setViewingBody(sk.body);
    setViewingLoading(true);
    try {
      const fresh = await onGetSkill(sk.id);
      if (fresh) setViewingBody(fresh.body);
    } finally {
      setViewingLoading(false);
    }
  };

  const handleOpenEdit = (sk: SkillSummary) => {
    if (editingId === sk.id) {
      setEditingId(null);
      return;
    }
    setViewingId(null);
    setEditingId(sk.id);
    setEditBody(sk.body);
    setEditErr(null);
  };

  const handleCreate = async () => {
    const cleanId = newId.trim();
    const cleanBody = newBody.trim();
    if (!isValidSkillId(cleanId)) {
      setCreateErr("技能标识需以小写字母开头，只能用小写字母、数字和单个短横线（最长 32 位，如 weekly-report）。");
      return;
    }
    if (skills.some(s => s.id === cleanId)) {
      setCreateErr("这个技能标识已经存在，请直接点下方卡片里的「发布新版」升级。");
      return;
    }
    if (!cleanBody || cleanBody.length > MAX_SKILL_BODY_LEN) {
      setCreateErr("请填写技能操作规范正文（不能为空，且不超过 32000 字）。");
      return;
    }
    setCreateErr(null);
    const created = await onPublishSkill(cleanId, cleanBody, 0);
    if (created) {
      setCreating(false);
      setNewId("");
      setNewBody("");
    }
  };

  const handlePublishNewVersion = async (sk: SkillSummary) => {
    const cleanBody = editBody.trim();
    if (!cleanBody || cleanBody.length > MAX_SKILL_BODY_LEN) {
      setEditErr("技能正文不能为空，且不能超过 32000 字。");
      return;
    }
    setEditErr(null);
    const published = await onPublishSkill(sk.id, cleanBody, sk.version);
    if (published) {
      setEditingId(null);
      setViewingId(sk.id);
      setViewingBody(published.body);
    }
  };

  return (
    <section className="set-card" id="settings-skills-section">
      <div className="set-card-title">
        <span>技能库（{skills.length} 项已登记）</span>
        <button
          type="button"
          id="btn-skill-new-toggle"
          className={`btn btn-sm${creating ? "" : " btn-soft"}`}
          onClick={() => {
            setCreating(prev => !prev);
            setCreateErr(null);
          }}
        >
          {creating ? "收起表单" : "+ 新建技能"}
        </button>
      </div>
      <div className="set-row-desc" style={{ marginTop: -4 }}>
        把部门反复要用的标准做法写进技能库，再在「部门」页按版本分配给员工。每次升级都会保留旧版，已分配旧版的员工不会被暗中改动。
      </div>

      {creating && (
        <div className="inline-form-box" data-skill-create-form="true">
          <label className="field-label">
            <span>技能标识（英文小写、数字和短横线，如 weekly-report）</span>
            <input
              type="text"
              id="input-skill-id"
              className="text-input"
              value={newId}
              placeholder="例如：weekly-report 或 contract-review"
              onChange={e => setNewId(e.target.value)}
            />
          </label>
          <label className="field-label">
            <span>操作规范正文</span>
            <textarea
              id="input-skill-body"
              className="text-input text-area"
              rows={4}
              value={newBody}
              placeholder="写清楚员工拿到这项技能后要按哪几步检查、注意哪些红线和输出格式…"
              onChange={e => setNewBody(e.target.value)}
            />
          </label>
          {createErr && <div className="release-warn-box">{createErr}</div>}
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
            <button type="button" className="btn btn-sm" onClick={() => setCreating(false)}>取消</button>
            <button
              type="button"
              id="btn-skill-create-submit"
              className="btn btn-sm btn-primary"
              disabled={busyKey !== null}
              onClick={() => void handleCreate()}
            >
              {busyKey === `skill-${newId.trim() || "new"}` ? "发布中…" : "发布第 1 版"}
            </button>
          </div>
        </div>
      )}

      {skills.length === 0 ? (
        <div className="notice-box" style={{ textAlign: "center" }}>
          还没有登记任何技能。点右上角「+ 新建技能」把常用核对清单或写作标准存进来。
        </div>
      ) : (
        <div className="admin-item-list">
          {skills.map(sk => {
            const isViewing = viewingId === sk.id;
            const isEditing = editingId === sk.id;
            const savingThis = busyKey === `skill-${sk.id}`;
            return (
              <div key={sk.id} className="admin-item-card" data-skill-card={sk.id}>
                <div className="admin-item-head">
                  <div className="admin-item-title">
                    <strong>{sk.id}</strong>
                    <span className="tag tag-ok">v{sk.version} · 共 {sk.totalVersions} 版</span>
                  </div>
                  <div className="admin-item-actions">
                    <button
                      type="button"
                      className={`btn btn-sm${isViewing ? " btn-soft" : ""}`}
                      onClick={() => void handleToggleView(sk)}
                    >
                      {isViewing ? "收起正文" : "查看正文"}
                    </button>
                    <button
                      type="button"
                      className={`btn btn-sm${isEditing ? " btn-soft" : ""}`}
                      onClick={() => handleOpenEdit(sk)}
                    >
                      {isEditing ? "取消编辑" : "发布新版"}
                    </button>
                  </div>
                </div>
                {!isViewing && !isEditing && (
                  <div className="admin-item-preview">{sk.preview}</div>
                )}

                {isViewing && (
                  <div className="doc-preview-card">
                    <div className="doc-preview-bar">
                      <span>当前最新版本（第 {sk.version} 版）</span>
                      <span>{viewingLoading ? "正在核对最新正文…" : "纯文本只读展示"}</span>
                    </div>
                    <pre className="doc-preview-pre compact">{viewingBody}</pre>
                  </div>
                )}

                {isEditing && (
                  <div className="inline-form-box">
                    <div className="notice-box">
                      本次将发布 <strong>第 {sk.version + 1} 版</strong>。旧版会完整保留不变，已分配旧版技能的员工不会被暗中改动。
                    </div>
                    <label className="field-label">
                      <span>新版技能正文</span>
                      <textarea
                        className="text-input text-area"
                        rows={5}
                        value={editBody}
                        onChange={e => setEditBody(e.target.value)}
                      />
                    </label>
                    {editErr && <div className="release-warn-box">{editErr}</div>}
                    <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
                      <button type="button" className="btn btn-sm" onClick={() => setEditingId(null)}>取消</button>
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        disabled={savingThis}
                        onClick={() => void handlePublishNewVersion(sk)}
                      >
                        {savingThis ? "发布中…" : `发布第 ${sk.version + 1} 版`}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
