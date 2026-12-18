import { useId, useMemo, useRef, useState, type ChangeEvent } from "react";
import type { SkillImportInput, SkillSummary } from "@pios/contracts";
import {
  MAX_SKILL_IMPORT_BYTES, parseSkillFrontmatterPreview, readLocalSkillMarkdownFile, utf8ByteLength,
} from "../api/skill-catalog-helpers.ts";
import { isValidSkillId } from "../api/tools-admin-format.ts";
import type { SkillImportOutcome } from "../state/useSkillActions.ts";

interface SkillImportFormProps {
  readonly existingSkills: readonly SkillSummary[];
  readonly busy: boolean;
  readonly onImport: (input: SkillImportInput) => Promise<SkillImportOutcome>;
  readonly onCancel: () => void;
  readonly onImported: (name: string) => void;
}

export function SkillImportForm({
  existingSkills,
  busy,
  onImport,
  onCancel,
  onImported,
}: SkillImportFormProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const idInputRef = useRef<HTMLInputElement | null>(null);
  const contentInputRef = useRef<HTMLTextAreaElement | null>(null);
  const errId = useId();

  const [content, setContent] = useState("");
  const [skillId, setSkillId] = useState("");
  const [pickedFile, setPickedFile] = useState<string | null>(null);
  const [formErr, setFormErr] = useState<string | null>(null);
  const [invalidField, setInvalidField] = useState<"id" | "content" | null>(null);

  const bytes = useMemo(() => utf8ByteLength(content.trim()), [content]);
  const overLimit = bytes > MAX_SKILL_IMPORT_BYTES;
  const fm = useMemo(() => parseSkillFrontmatterPreview(content), [content]);
  const cleanId = skillId.trim();
  const resolvedId = cleanId || (fm.name && isValidSkillId(fm.name) ? fm.name : "");
  const existingMatch = useMemo(
    () => (resolvedId ? existingSkills.find(s => s.id === resolvedId) ?? null : null),
    [existingSkills, resolvedId],
  );

  const handleFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    const loaded = await readLocalSkillMarkdownFile(file);
    if (!loaded.ok) {
      setFormErr(loaded.error);
      setInvalidField("content");
      return;
    }
    setContent(loaded.text);
    setPickedFile(loaded.fileName);
    setFormErr(null);
    setInvalidField(null);
  };

  const handleSubmit = async () => {
    const trimmed = content.trim();
    if (!trimmed) {
      setFormErr("请先选择本地 SKILL.md 文件，或在下方粘贴技能正文。");
      setInvalidField("content");
      contentInputRef.current?.focus();
      return;
    }
    if (utf8ByteLength(trimmed) > MAX_SKILL_IMPORT_BYTES) {
      setFormErr("技能内容超过 32 KB 上限，请精简后再导入。");
      setInvalidField("content");
      contentInputRef.current?.focus();
      return;
    }
    if (cleanId && !isValidSkillId(cleanId)) {
      setFormErr("技能标识需以小写字母开头，只能用小写字母、数字和单个短横线（最长 32 位，如 weekly-report）。");
      setInvalidField("id");
      idInputRef.current?.focus();
      return;
    }
    if (fm.name && !isValidSkillId(fm.name)) {
      setFormErr("文件头部的 name 格式不合规（需以小写字母开头，仅含小写字母、数字和单个短横线，最长 32 位）。");
      setInvalidField("content");
      contentInputRef.current?.focus();
      return;
    }
    if (cleanId && fm.name && cleanId !== fm.name) {
      setFormErr(`填写的技能标识与文件头部的 name（${fm.name}）不一致，请留空标识或改成一致。`);
      setInvalidField("id");
      idInputRef.current?.focus();
      return;
    }
    if (!cleanId && !fm.name) {
      setFormErr("文件头部未检测到 name，请在下方填写「技能标识」，或在正文开头补充 YAML 头部。");
      setInvalidField("id");
      idInputRef.current?.focus();
      return;
    }
    if (fm.hasFrontmatter && !fm.description) {
      setFormErr("标准 SKILL.md 头部需要包含 description 说明（不能为空），补充后再导入。");
      setInvalidField("content");
      contentInputRef.current?.focus();
      return;
    }

    setFormErr(null);
    setInvalidField(null);
    const payload: SkillImportInput = {
      content: trimmed,
      ...(cleanId ? { id: cleanId } : {}),
      ...(existingMatch ? { expectedVersion: existingMatch.version } : {}),
    };
    const outcome = await onImport(payload);
    if (outcome.ok) {
      onImported(outcome.result.name);
      return;
    }
    setFormErr(outcome.message);
    setInvalidField("content");
  };

  const showPreview = fm.hasFrontmatter && (Boolean(fm.name) || Boolean(fm.description) || fm.disableModelInvocation);

  return (
    <div className="inline-form-box" data-skill-import-form="true">
      <div className="skill-import-file-row">
        <div className="skill-import-file-pick">
          <input
            ref={fileInputRef}
            id="input-skill-import-file"
            type="file"
            accept=".md,.markdown,.txt,text/markdown,text/plain"
            style={{ display: "none" }}
            onChange={e => void handleFileChange(e)}
          />
          <button
            type="button"
            id="btn-skill-import-pick-file"
            className="btn btn-sm btn-soft"
            disabled={busy}
            onClick={() => fileInputRef.current?.click()}
          >
            选择本地 SKILL.md 文件（≤ 32 KB）
          </button>
          {pickedFile && <span className="tag tag-ok">已载入：{pickedFile}</span>}
        </div>
        <span className={`skill-byte-counter tabular${overLimit ? " is-over" : ""}`}>
          {(bytes / 1024).toFixed(1)} / 32.0 KB
        </span>
      </div>

      <label className="field-label">
        <span>技能标识（可选，留空自动读取文件头部的 name）</span>
        <input
          ref={idInputRef}
          type="text"
          id="input-skill-import-id"
          className="text-input"
          value={skillId}
          disabled={busy}
          aria-invalid={invalidField === "id"}
          aria-describedby={invalidField === "id" && formErr ? errId : undefined}
          placeholder={fm.name ? `留空将自动使用：${fm.name}` : "例如：weekly-report（已写 name 时可留空）"}
          onChange={e => {
            setSkillId(e.target.value);
            if (invalidField === "id") { setFormErr(null); setInvalidField(null); }
          }}
        />
      </label>

      <label className="field-label">
        <span>SKILL.md 正文（支持粘贴标准带头部 Markdown 或纯文本规范）</span>
        <textarea
          ref={contentInputRef}
          id="input-skill-import-content"
          className="text-input text-area"
          rows={6}
          value={content}
          disabled={busy}
          aria-invalid={invalidField === "content"}
          aria-describedby={invalidField === "content" && formErr ? errId : undefined}
          placeholder={"---\nname: weekly-report\ndescription: 把本周进展整理成简明周报\n---\n\n1. 先用三句话总结结果…"}
          onChange={e => {
            setContent(e.target.value);
            if (invalidField === "content") { setFormErr(null); setInvalidField(null); }
          }}
        />
      </label>

      {showPreview && (
        <div className="skill-fm-preview" data-skill-fm-preview="true">
          <div className="skill-fm-tags">
            <span className="skill-fm-caption">已识别头部信息</span>
            {fm.name && (
              <span className={`tag ${isValidSkillId(fm.name) ? "tag-ok" : "tag-warn"}`}>
                名称：{fm.name}
              </span>
            )}
            {fm.disableModelInvocation && <span className="tag tag-warn">仅手动触发</span>}
          </div>
          {fm.description ? (
            <div className="skill-fm-desc">{fm.description}</div>
          ) : (
            <div className="skill-fm-desc is-missing">缺少 description 说明，请在头部补充后再导入。</div>
          )}
        </div>
      )}

      {existingMatch && !formErr && (
        <div className="notice-box">
          已存在同名技能「{existingMatch.id}」，本次导入将发布为 <strong>第 {existingMatch.version + 1} 版</strong>，旧版保留不变。
        </div>
      )}

      {formErr && (
        <div id={errId} className="release-warn-box" role="alert" data-skill-import-error="true">
          {formErr}
        </div>
      )}

      <div className="skill-form-foot">
        <button type="button" className="btn btn-sm" disabled={busy} onClick={onCancel}>
          取消
        </button>
        <button
          type="button"
          id="btn-skill-import-submit"
          className="btn btn-sm btn-primary"
          disabled={busy || overLimit}
          onClick={() => void handleSubmit()}
        >
          {busy ? "导入中…" : (existingMatch ? `导入为第 ${existingMatch.version + 1} 版` : "导入技能")}
        </button>
      </div>
    </div>
  );
}
