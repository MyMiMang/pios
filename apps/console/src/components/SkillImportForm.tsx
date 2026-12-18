import { useId, useMemo, useRef, useState, type ChangeEvent } from "react";
import type {
  SkillBundleImportInput, SkillDirectoryImportResult, SkillImportInput, SkillSummary, SkillZipImportInput,
} from "@pios/contracts";
import {
  readSkillFolderFiles, readSkillZipFile, type ParsedSkillFolder,
} from "../api/skill-bundle-helpers.ts";
import {
  MAX_SKILL_IMPORT_BYTES, parseSkillFrontmatterPreview, readLocalSkillMarkdownFile, utf8ByteLength,
} from "../api/skill-catalog-helpers.ts";
import { formatFileSize, isValidSkillId } from "../api/tools-admin-format.ts";
import type { ActionResult } from "../state/usePiSettingsActions.ts";
import type { SkillImportOutcome } from "../state/useSkillActions.ts";

type ImportMode = "bundle" | "zip" | "single";

interface SkillImportFormProps {
  readonly existingSkills: readonly SkillSummary[];
  readonly busy: boolean;
  readonly onImport: (input: SkillImportInput) => Promise<SkillImportOutcome>;
  readonly onImportBundle: (input: SkillBundleImportInput) => Promise<ActionResult<SkillDirectoryImportResult>>;
  readonly onImportZip: (input: SkillZipImportInput) => Promise<ActionResult<SkillDirectoryImportResult>>;
  readonly onCancel: () => void;
  readonly onImported: (name: string) => void;
}

const FOLDER_INPUT_ATTRS: Readonly<Record<string, string>> = {
  webkitdirectory: "",
  directory: "",
};

export function SkillImportForm({
  existingSkills,
  busy,
  onImport,
  onImportBundle,
  onImportZip,
  onCancel,
  onImported,
}: SkillImportFormProps) {
  const singleFileRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const zipInputRef = useRef<HTMLInputElement | null>(null);
  const idInputRef = useRef<HTMLInputElement | null>(null);
  const contentInputRef = useRef<HTMLTextAreaElement | null>(null);
  const errId = useId();

  const [mode, setMode] = useState<ImportMode>("bundle");
  const [skillId, setSkillId] = useState("");
  const [overwrite, setOverwrite] = useState(false);
  const [canQuickOverwrite, setCanQuickOverwrite] = useState(false);

  const [folderData, setFolderData] = useState<ParsedSkillFolder | null>(null);
  const [zipData, setZipData] = useState<{
    readonly fileName: string; readonly sizeBytes: number; readonly dataBase64: string;
  } | null>(null);

  const [content, setContent] = useState("");
  const [pickedFile, setPickedFile] = useState<string | null>(null);
  const [formErr, setFormErr] = useState<string | null>(null);
  const [invalidField, setInvalidField] = useState<"id" | "content" | null>(null);

  const bytes = useMemo(() => utf8ByteLength(content.trim()), [content]);
  const overLimit = mode === "single" && bytes > MAX_SKILL_IMPORT_BYTES;
  const activeFm = useMemo(
    () => (mode === "single" ? parseSkillFrontmatterPreview(content) : (folderData?.frontmatter ?? null)),
    [mode, content, folderData],
  );
  const cleanId = skillId.trim();
  const resolvedId = cleanId || (activeFm?.name && isValidSkillId(activeFm.name) ? activeFm.name : "");
  const existingMatch = useMemo(
    () => (mode === "single" && resolvedId ? existingSkills.find(s => s.id === resolvedId) ?? null : null),
    [mode, existingSkills, resolvedId],
  );

  const clearError = () => {
    setFormErr(null);
    setInvalidField(null);
    setCanQuickOverwrite(false);
  };

  const handleFolderPick = async (e: ChangeEvent<HTMLInputElement>) => {
    const list = e.target.files;
    if (!list || list.length === 0) return;
    const loaded = await readSkillFolderFiles(list);
    e.target.value = "";
    if (!loaded.ok) {
      setFolderData(null);
      setFormErr(loaded.error);
      setInvalidField("content");
      return;
    }
    setFolderData(loaded.value);
    clearError();
  };

  const handleZipPick = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    const loaded = await readSkillZipFile(file);
    if (!loaded.ok) {
      setZipData(null);
      setFormErr(loaded.error);
      setInvalidField("content");
      return;
    }
    setZipData({ fileName: loaded.fileName, sizeBytes: loaded.sizeBytes, dataBase64: loaded.dataBase64 });
    clearError();
  };

  const handleSingleFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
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
    clearError();
  };

  const submitFolderOrZip = async (forceOverwrite: boolean) => {
    if (cleanId && !isValidSkillId(cleanId)) {
      setFormErr("技能标识需以小写字母开头，只能用小写字母、数字和单个短横线（最长 32 位，如 weekly-report）。");
      setInvalidField("id");
      idInputRef.current?.focus();
      return;
    }
    const useOverwrite = forceOverwrite || overwrite;
    clearError();

    if (mode === "bundle") {
      if (!folderData) {
        setFormErr("请先选择一个包含 SKILL.md 的技能文件夹。");
        return;
      }
      const outcome = await onImportBundle({
        files: folderData.files,
        ...(cleanId ? { id: cleanId } : {}),
        ...(useOverwrite ? { overwrite: true } : {}),
      });
      if (outcome.ok) {
        onImported(outcome.value.name);
        return;
      }
      setFormErr(outcome.message);
      setCanQuickOverwrite(outcome.code === "conflict" && !useOverwrite);
      return;
    }

    if (!zipData) {
      setFormErr("请先选择一个 .zip 技能压缩包。");
      return;
    }
    const outcome = await onImportZip({
      dataBase64: zipData.dataBase64,
      ...(cleanId ? { id: cleanId } : {}),
      ...(useOverwrite ? { overwrite: true } : {}),
    });
    if (outcome.ok) {
      onImported(outcome.value.name);
      return;
    }
    setFormErr(outcome.message);
    setCanQuickOverwrite(outcome.code === "conflict" && !useOverwrite);
  };

  const handleSubmitSingle = async () => {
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
    const fm = parseSkillFrontmatterPreview(trimmed);
    if (cleanId && !isValidSkillId(cleanId)) {
      setFormErr("技能标识需以小写字母开头，只能用小写字母、数字和单个短横线（最长 32 位）。");
      setInvalidField("id");
      idInputRef.current?.focus();
      return;
    }
    if (fm.name && !isValidSkillId(fm.name)) {
      setFormErr("文件头部的 name 格式不合规（需小写字母开头，仅含小写字母、数字和单个短横线，最长 32 位）。");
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
      setFormErr("文件头部未检测到 name，请填写上方的「技能标识」，或在正文开头补充 YAML 头部。");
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
    clearError();
    const outcome = await onImport({
      content: trimmed,
      ...(cleanId ? { id: cleanId } : {}),
      ...(existingMatch ? { expectedVersion: existingMatch.version } : {}),
    });
    if (outcome.ok) {
      onImported(outcome.result.name);
      return;
    }
    setFormErr(outcome.message);
    setInvalidField("content");
  };

  const showPreview = Boolean(
    activeFm?.hasFrontmatter && (activeFm.name || activeFm.description || activeFm.disableModelInvocation),
  );

  return (
    <div className="inline-form-box" data-skill-import-form="true">
      <div className="seg-group" role="tablist" aria-label="选择技能导入方式">
        {([
          { id: "bundle", label: "导入整个文件夹" },
          { id: "zip", label: "导入 .zip 技能包" },
          { id: "single", label: "导入单个 SKILL.md" },
        ] as const).map(tab => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            className="seg-btn"
            aria-selected={mode === tab.id}
            aria-pressed={mode === tab.id}
            data-skill-import-mode={tab.id}
            onClick={() => { setMode(tab.id); clearError(); }}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {mode === "bundle" && (
        <div className="skill-bundle-pick">
          <div className="skill-import-file-row">
            <div className="skill-import-file-pick">
              <input
                ref={folderInputRef}
                id="input-skill-import-folder"
                type="file"
                multiple
                style={{ display: "none" }}
                {...FOLDER_INPUT_ATTRS}
                onChange={e => void handleFolderPick(e)}
              />
              <button
                type="button"
                id="btn-skill-import-pick-folder"
                className="btn btn-sm btn-soft"
                disabled={busy}
                onClick={() => folderInputRef.current?.click()}
              >
                选择技能文件夹（含 SKILL.md 与附属文件）
              </button>
              {folderData && (
                <span className="tag tag-ok">
                  {folderData.folderName} · {folderData.files.length} 个文件 · {formatFileSize(folderData.totalBytes)}
                </span>
              )}
            </div>
          </div>
          <div className="field-help">
            自动识别整个技能目录（含 references/、assets/、scripts/），自动忽略 .DS_Store 与 __MACOSX，最多 128 个文件、总计不超过 8 MB。
          </div>
          {folderData && (
            <details className="fold-steps">
              <summary>查看即将导入的 {folderData.files.length} 个文件</summary>
              <div className="skill-bundle-files">
                {folderData.files.map(f => (
                  <code key={f.path} className="skill-path-code">{f.path}</code>
                ))}
              </div>
            </details>
          )}
        </div>
      )}

      {mode === "zip" && (
        <div className="skill-bundle-pick">
          <div className="skill-import-file-row">
            <div className="skill-import-file-pick">
              <input
                ref={zipInputRef}
                id="input-skill-import-zip"
                type="file"
                accept=".zip,application/zip"
                style={{ display: "none" }}
                onChange={e => void handleZipPick(e)}
              />
              <button
                type="button"
                id="btn-skill-import-pick-zip"
                className="btn btn-sm btn-soft"
                disabled={busy}
                onClick={() => zipInputRef.current?.click()}
              >
                选择 .zip 技能包（≤ 4 MB）
              </button>
              {zipData && (
                <span className="tag tag-ok">{zipData.fileName} · {formatFileSize(zipData.sizeBytes)}</span>
              )}
            </div>
          </div>
          <div className="field-help">
            兼容直接压缩的技能文件夹，自动解包单层顶层目录并校验安全边界，拒绝符号链接和异常路径。
          </div>
        </div>
      )}

      <label className="field-label">
        <span>技能标识（可选，留空自动读取 SKILL.md 头部的 name）</span>
        <input
          ref={idInputRef}
          type="text"
          id="input-skill-import-id"
          className="text-input"
          value={skillId}
          disabled={busy}
          aria-invalid={invalidField === "id"}
          aria-describedby={invalidField === "id" && formErr ? errId : undefined}
          placeholder={activeFm?.name ? `留空将自动使用：${activeFm.name}` : "例如：weekly-report（已写 name 时可留空）"}
          onChange={e => {
            setSkillId(e.target.value);
            if (invalidField === "id") clearError();
          }}
        />
      </label>

      {mode !== "single" && (
        <label className="inline-check">
          <input
            type="checkbox"
            checked={overwrite}
            disabled={busy}
            onChange={e => { setOverwrite(e.target.checked); setCanQuickOverwrite(false); }}
          />
          <span>若存在同名目录技能，直接覆盖更新</span>
        </label>
      )}

      {mode === "single" && (
        <>
          <div className="skill-import-file-row">
            <div className="skill-import-file-pick">
              <input
                ref={singleFileRef}
                id="input-skill-import-file"
                type="file"
                accept=".md,.markdown,.txt,text/markdown,text/plain"
                style={{ display: "none" }}
                onChange={e => void handleSingleFileChange(e)}
              />
              <button
                type="button"
                id="btn-skill-import-pick-file"
                className="btn btn-sm btn-soft"
                disabled={busy}
                onClick={() => singleFileRef.current?.click()}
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
                if (invalidField === "content") clearError();
              }}
            />
          </label>
        </>
      )}

      {showPreview && activeFm && (
        <div className="skill-fm-preview" data-skill-fm-preview="true">
          <div className="skill-fm-tags">
            <span className="skill-fm-caption">已识别头部信息</span>
            {activeFm.name && (
              <span className={`tag ${isValidSkillId(activeFm.name) ? "tag-ok" : "tag-warn"}`}>
                名称：{activeFm.name}
              </span>
            )}
            {activeFm.disableModelInvocation && <span className="tag tag-warn">仅手动触发</span>}
          </div>
          {activeFm.description ? (
            <div className="skill-fm-desc">{activeFm.description}</div>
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
          <div>{formErr}</div>
          {canQuickOverwrite && (
            <div style={{ marginTop: 8 }}>
              <button
                type="button"
                className="btn btn-sm btn-primary"
                disabled={busy}
                onClick={() => void submitFolderOrZip(true)}
              >
                确认覆盖更新
              </button>
            </div>
          )}
        </div>
      )}

      <div className="skill-form-foot">
        <button type="button" className="btn btn-sm" disabled={busy} onClick={onCancel}>取消</button>
        <button
          type="button"
          id="btn-skill-import-submit"
          className="btn btn-sm btn-primary"
          disabled={busy || overLimit}
          onClick={() => void (mode === "single" ? handleSubmitSingle() : submitFolderOrZip(false))}
        >
          {busy
            ? "导入中…"
            : mode === "bundle"
              ? "导入技能文件夹"
              : mode === "zip"
                ? "导入 .zip 技能包"
                : (existingMatch ? `导入为第 ${existingMatch.version + 1} 版` : "导入技能")}
        </button>
      </div>
    </div>
  );
}
