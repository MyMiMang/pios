import { useEffect, useState } from "react";
import type { SkillFileContent, SkillFilesResult } from "@pios/contracts";
import { formatFileSize } from "../api/tools-admin-format.ts";

interface SkillFilesBrowserProps {
  readonly skillName: string;
  readonly onListFiles: (name: string) => Promise<SkillFilesResult | null>;
  readonly onReadFile: (name: string, path: string) => Promise<SkillFileContent | null>;
}

export function SkillFilesBrowser({
  skillName,
  onListFiles,
  onReadFile,
}: SkillFilesBrowserProps) {
  const [files, setFiles] = useState<readonly string[]>([]);
  const [loadingList, setLoadingList] = useState(true);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [fileContent, setFileContent] = useState<SkillFileContent | null>(null);
  const [loadingFile, setLoadingFile] = useState(false);

  useEffect(() => {
    let active = true;
    setLoadingList(true);
    setFiles([]);
    setSelectedPath(null);
    setFileContent(null);
    void onListFiles(skillName).then(res => {
      if (!active) return;
      const list = res?.files ?? [];
      setFiles(list);
      setLoadingList(false);
      const initial = list.includes("SKILL.md") ? "SKILL.md" : (list[0] ?? null);
      if (initial) {
        setSelectedPath(initial);
        setLoadingFile(true);
        void onReadFile(skillName, initial).then(doc => {
          if (!active) return;
          setFileContent(doc);
          setLoadingFile(false);
        });
      }
    });
    return () => { active = false; };
  }, [skillName, onListFiles, onReadFile]);

  const handleSelectFile = async (relPath: string) => {
    setSelectedPath(relPath);
    setLoadingFile(true);
    setFileContent(null);
    const doc = await onReadFile(skillName, relPath);
    setFileContent(doc);
    setLoadingFile(false);
  };

  if (loadingList) {
    return <div className="notice-box">正在读取技能目录文件列表…</div>;
  }
  if (files.length === 0) {
    return <div className="notice-box">未在该技能目录下找到可读取的附属文件。</div>;
  }

  return (
    <div className="skill-tree-box" data-skill-files-browser={skillName}>
      <div className="skill-tree-list" role="list" aria-label="附属文件列表">
        {files.map(relPath => (
          <button
            key={relPath}
            type="button"
            className={`skill-tree-item${selectedPath === relPath ? " is-active" : ""}`}
            aria-current={selectedPath === relPath ? "true" : undefined}
            onClick={() => void handleSelectFile(relPath)}
          >
            {relPath}
          </button>
        ))}
      </div>

      {selectedPath && (
        <div className="doc-preview-card">
          <div className="doc-preview-bar">
            <span>{selectedPath}</span>
            <span>
              {loadingFile
                ? "正在读取只读内容…"
                : (fileContent ? `${formatFileSize(fileContent.sizeBytes)} · 只读预览` : "暂时无法读取该文件")}
            </span>
          </div>
          {fileContent && <pre className="doc-preview-pre compact">{fileContent.content}</pre>}
        </div>
      )}
    </div>
  );
}
