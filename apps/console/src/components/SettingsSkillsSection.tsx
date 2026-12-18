import { useEffect, useMemo, useRef, useState } from "react";
import type {
  PiSkillCatalog, SkillBundleImportInput, SkillDirectoryImportResult, SkillFileContent,
  SkillFilesResult, SkillImportInput, SkillSummary, SkillVersion, SkillZipImportInput,
} from "@pios/contracts";
import { copyTextWithFallback } from "../api/skill-bundle-helpers.ts";
import {
  MAX_SKILL_IMPORT_BYTES, mergeSkillCatalogEntries, utf8ByteLength,
} from "../api/skill-catalog-helpers.ts";
import { isValidSkillId } from "../api/tools-admin-format.ts";
import type { ActionResult } from "../state/usePiSettingsActions.ts";
import type { SkillImportOutcome } from "../state/useSkillActions.ts";
import { SkillFilesBrowser } from "./SkillFilesBrowser.tsx";
import { SkillImportForm } from "./SkillImportForm.tsx";

interface SettingsSkillsSectionProps {
  readonly skills: readonly SkillSummary[];
  readonly skillCatalog: PiSkillCatalog | null;
  readonly busyKey: string | null;
  readonly onGetSkill: (id: string, version?: number) => Promise<SkillVersion | null>;
  readonly onPublishSkill: (id: string, body: string, expectedVersion: number) => Promise<SkillVersion | null>;
  readonly onImportSkill: (input: SkillImportInput) => Promise<SkillImportOutcome>;
  readonly onImportBundle: (input: SkillBundleImportInput) => Promise<ActionResult<SkillDirectoryImportResult>>;
  readonly onImportZip: (input: SkillZipImportInput) => Promise<ActionResult<SkillDirectoryImportResult>>;
  readonly onListSkillFiles: (name: string) => Promise<SkillFilesResult | null>;
  readonly onReadSkillFile: (name: string, path: string) => Promise<SkillFileContent | null>;
  readonly onRemoveDirectorySkill: (name: string) => Promise<boolean>;
  readonly onRefreshCatalog: () => Promise<PiSkillCatalog | null>;
}

export function SettingsSkillsSection({
  skills,
  skillCatalog,
  busyKey,
  onGetSkill,
  onPublishSkill,
  onImportSkill,
  onImportBundle,
  onImportZip,
  onListSkillFiles,
  onReadSkillFile,
  onRemoveDirectorySkill,
  onRefreshCatalog,
}: SettingsSkillsSectionProps) {
  const [activeForm, setActiveForm] = useState<"none" | "import" | "create">("none");
  const [newId, setNewId] = useState("");
  const [newBody, setNewBody] = useState("");
  const [createErr, setCreateErr] = useState<string | null>(null);

  const [viewingId, setViewingId] = useState<string | null>(null);
  const [viewingBody, setViewingBody] = useState("");
  const [viewingLoading, setViewingLoading] = useState(false);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editBody, setEditBody] = useState("");
  const [editErr, setEditErr] = useState<string | null>(null);

  const [browsingFilesName, setBrowsingFilesName] = useState<string | null>(null);
  const [confirmRemoveName, setConfirmRemoveName] = useState<string | null>(null);

  const [copyFeedback, setCopyFeedback] = useState<{ readonly key: string; readonly ok: boolean } | null>(null);
  const [liveStatus, setLiveStatus] = useState("");
  const copyTimerRef = useRef<number | null>(null);
  const lastAnnouncementRef = useRef("");

  useEffect(() => () => {
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
  }, []);

  const unifiedItems = useMemo(
    () => mergeSkillCatalogEntries(skills, skillCatalog),
    [skills, skillCatalog],
  );
  const diagnostics = skillCatalog?.diagnostics ?? [];
  const refreshing = busyKey === "skill-catalog";

  const handleCopyCommand = async (itemKey: string, skillName: string) => {
    const cmd = `/skill:${skillName}`;
    const ok = await copyTextWithFallback(cmd);
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    setCopyFeedback({ key: itemKey, ok });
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
    if (!cleanBody || utf8ByteLength(cleanBody) > MAX_SKILL_IMPORT_BYTES) {
      setCreateErr("请填写技能操作规范正文（不能为空，且不超过 32 KB）。");
      return;
    }
    setCreateErr(null);
    const created = await onPublishSkill(cleanId, cleanBody, 0);
    if (created) {
      setActiveForm("none");
      setNewId("");
      setNewBody("");
    }
  };

  const handlePublishNewVersion = async (sk: SkillSummary) => {
    const cleanBody = editBody.trim();
    if (!cleanBody || utf8ByteLength(cleanBody) > MAX_SKILL_IMPORT_BYTES) {
      setEditErr("技能正文不能为空，且不能超过 32 KB。");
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
        <span>技能库（{unifiedItems.length} 项可用）</span>
        <div className="skill-toolbar-actions">
          <button
            type="button"
            id="btn-skill-import-toggle"
            className={`btn btn-sm${activeForm === "import" ? "" : " btn-primary"}`}
            onClick={() => {
              setActiveForm(prev => (prev === "import" ? "none" : "import"));
              setCreateErr(null);
            }}
          >
            {activeForm === "import" ? "收起导入" : "导入技能"}
          </button>
          <button
            type="button"
            id="btn-skill-new-toggle"
            className={`btn btn-sm${activeForm === "create" ? "" : " btn-soft"}`}
            onClick={() => {
              setActiveForm(prev => (prev === "create" ? "none" : "create"));
              setCreateErr(null);
            }}
          >
            {activeForm === "create" ? "收起表单" : "+ 新建技能"}
          </button>
          <button
            type="button"
            id="btn-skill-catalog-refresh"
            className="btn btn-sm btn-ghost"
            disabled={refreshing}
            onClick={() => void onRefreshCatalog()}
          >
            {refreshing ? "刷新中…" : "刷新目录"}
          </button>
        </div>
      </div>

      <div className="set-row-desc" style={{ marginTop: -4 }}>
        支持导入整个技能文件夹、.zip 技能包或单个 SKILL.md。派司和小组会自动识别并在需要时按需读取，你也可以在聊天框输入 <code>/skill:技能名</code> 直接调用。
      </div>

      <span className="sr-only-live" role="status">{liveStatus}</span>

      {activeForm === "import" && (
        <SkillImportForm
          existingSkills={skills}
          busy={busyKey === "skill-import"}
          onImport={onImportSkill}
          onImportBundle={onImportBundle}
          onImportZip={onImportZip}
          onCancel={() => setActiveForm("none")}
          onImported={() => setActiveForm("none")}
        />
      )}

      {activeForm === "create" && (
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
              placeholder="写清楚派司或成员拿到这项技能后要按哪几步检查、注意哪些红线和输出格式…"
              onChange={e => setNewBody(e.target.value)}
            />
          </label>
          {createErr && <div className="release-warn-box" role="alert">{createErr}</div>}
          <div className="skill-form-foot">
            <button type="button" className="btn btn-sm" onClick={() => setActiveForm("none")}>取消</button>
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

      {unifiedItems.length === 0 ? (
        <div className="notice-box" style={{ textAlign: "center" }}>
          还没有任何技能。点上方「导入技能」导入文件夹 / .zip / SKILL.md，或点「+ 新建技能」写下常用标准做法。
        </div>
      ) : (
        <div className="admin-item-list">
          {unifiedItems.map(item => {
            const sk = item.summary;
            const isViewing = Boolean(sk && viewingId === sk.id);
            const isEditing = Boolean(sk && editingId === sk.id);
            const isBrowsingFiles = item.source === "directory" && browsingFilesName === item.name;
            const isConfirmRemove = item.source === "directory" && confirmRemoveName === item.name;
            const savingThis = Boolean(sk && busyKey === `skill-${sk.id}`);
            const removingThis = busyKey === `skill-rm:${item.name}`;
            const copiedState = copyFeedback?.key === item.key ? copyFeedback : null;
            const slashText = `/skill:${item.name}`;

            return (
              <div
                key={item.key}
                className="admin-item-card"
                data-skill-card={item.name}
                data-skill-source={item.source}
              >
                <div className="admin-item-head">
                  <div className="admin-item-title">
                    <strong>{item.name}</strong>
                    {item.source === "registry" ? (
                      <span className="tag tag-ok">
                        版本库 v{item.version ?? 1}
                        {item.totalVersions && item.totalVersions > 1 ? ` · 共 ${item.totalVersions} 版` : ""}
                      </span>
                    ) : (
                      <span className="tag tag-accent">目录 SKILL.md</span>
                    )}
                    {item.disableModelInvocation && <span className="tag tag-warn">仅手动触发</span>}
                  </div>
                  <div className="admin-item-actions">
                    <button
                      type="button"
                      className={`btn btn-sm${copiedState?.ok ? " btn-soft" : ""}`}
                      data-skill-copy={item.name}
                      data-copied={copiedState?.ok ? "" : undefined}
                      data-failed={copiedState && !copiedState.ok ? "" : undefined}
                      onClick={() => void handleCopyCommand(item.key, item.name)}
                    >
                      {copiedState ? (copiedState.ok ? "已复制" : "复制失败") : `复制 ${slashText}`}
                    </button>

                    {sk && (
                      <>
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
                      </>
                    )}

                    {item.source === "directory" && (
                      <>
                        <button
                          type="button"
                          className={`btn btn-sm${isBrowsingFiles ? " btn-soft" : ""}`}
                          data-skill-files-toggle={item.name}
                          onClick={() => setBrowsingFilesName(prev => (prev === item.name ? null : item.name))}
                        >
                          {isBrowsingFiles ? "收起文件" : "查看附属文件"}
                        </button>
                        {isConfirmRemove ? (
                          <>
                            <button
                              type="button"
                              className="btn btn-sm btn-danger"
                              disabled={removingThis}
                              onClick={() => {
                                void onRemoveDirectorySkill(item.name).then(ok => {
                                  if (ok) {
                                    setConfirmRemoveName(null);
                                    if (browsingFilesName === item.name) setBrowsingFilesName(null);
                                  }
                                });
                              }}
                            >
                              {removingThis ? "删除中…" : "确认删除"}
                            </button>
                            <button type="button" className="btn btn-sm" onClick={() => setConfirmRemoveName(null)}>
                              取消
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            className="btn btn-sm btn-danger-ghost"
                            data-skill-remove={item.name}
                            onClick={() => setConfirmRemoveName(item.name)}
                          >
                            删除技能
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </div>

                {!isViewing && !isEditing && item.description && (
                  <div className="admin-item-preview">{item.description}</div>
                )}

                {item.source === "directory" && (
                  <div className="skill-dir-readonly">
                    <span>独立目录技能：支持多文件结构，派司按需查阅附属文件。</span>
                    {item.location && <code className="skill-path-code">{item.location}</code>}
                  </div>
                )}

                {isBrowsingFiles && (
                  <SkillFilesBrowser
                    skillName={item.name}
                    onListFiles={onListSkillFiles}
                    onReadFile={onReadSkillFile}
                  />
                )}

                {sk && isViewing && (
                  <div className="doc-preview-card">
                    <div className="doc-preview-bar">
                      <span>当前最新版本（第 {sk.version} 版）</span>
                      <span>{viewingLoading ? "正在核对最新正文…" : "纯文本只读展示"}</span>
                    </div>
                    <pre className="doc-preview-pre compact">{viewingBody}</pre>
                  </div>
                )}

                {sk && isEditing && (
                  <div className="inline-form-box">
                    <div className="notice-box">
                      本次将发布 <strong>第 {sk.version + 1} 版</strong>。旧版会完整保留不变，已分配旧版技能的成员不会被暗中改动。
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
                    {editErr && <div className="release-warn-box" role="alert">{editErr}</div>}
                    <div className="skill-form-foot">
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

      {skillCatalog?.skillsDir && (
        <div className="skill-dir-footer" data-skill-dir-box="true">
          <div className="skill-dir-label">PiOS 独立技能目录</div>
          <code className="skill-path-code">{skillCatalog.skillsDir}</code>
          <div className="field-help">
            放入包含 SKILL.md 的文件夹后点右上角「刷新目录」即可生效，不读写电脑全局配置。
          </div>
        </div>
      )}

      {diagnostics.length > 0 && (
        <details className="fold-steps" data-skill-diagnostics="true">
          <summary>发现 {diagnostics.length} 条目录诊断告警</summary>
          <div className="skill-diag-list">
            {diagnostics.map((d, idx) => (
              <div key={`${d.type}-${idx}-${d.path}`} className="skill-diag-row">
                <div className="skill-diag-head">
                  <span className={`tag ${d.type === "collision" ? "tag-warn" : ""}`}>
                    {d.type === "collision" ? "同名覆盖" : "跳过告警"}
                  </span>
                  <span className="skill-diag-msg">{d.message}</span>
                </div>
                {d.path && <code className="skill-path-code">{d.path}</code>}
              </div>
            ))}
          </div>
        </details>
      )}
    </section>
  );
}
