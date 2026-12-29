import { isImeEvent } from "../utils/ime.ts";
import { useEffect, useState } from "react";
import type { WorkspaceDirView } from "@pios/contracts";
import { hasNativeShell, pickNativeDirectory } from "../api/native-bridge.ts";
import type { ActionResult } from "../state/usePiSettingsActions.ts";
import { SettingHelpTip } from "./SettingHelpTip.tsx";

interface WorkspaceDirCardProps {
  readonly workspaceDir: WorkspaceDirView | null;
  readonly busy: boolean;
  readonly onRefresh: () => Promise<WorkspaceDirView | null>;
  readonly onSave: (path: string | null) => Promise<ActionResult<WorkspaceDirView>>;
}

export function WorkspaceDirCard({
  workspaceDir,
  busy,
  onRefresh,
  onSave,
}: WorkspaceDirCardProps) {
  const [pathDraft, setPathDraft] = useState("");
  const [picking, setPicking] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const nativeShell = hasNativeShell();

  useEffect(() => {
    void onRefresh();
  }, [onRefresh]);

  useEffect(() => {
    if (workspaceDir) {
      setPathDraft(workspaceDir.isCustom ? workspaceDir.path : "");
    }
  }, [workspaceDir]);

  const handleSave = async () => {
    const trimmed = pathDraft.trim();
    if (!trimmed) {
      setErrorMsg("请先输入完整的本机文件夹绝对路径，或点「恢复默认总目录」。");
      return;
    }
    setErrorMsg(null);
    const res = await onSave(trimmed);
    if (!res.ok) setErrorMsg(res.message);
  };

  const handleReset = async () => {
    setErrorMsg(null);
    const res = await onSave(null);
    if (res.ok) setPathDraft("");
    else setErrorMsg(res.message);
  };

  const handlePickDirectory = async () => {
    if (busy || picking) return;
    setPicking(true);
    try {
      const picked = await pickNativeDirectory();
      if (!picked) return;
      setPathDraft(picked);
      setErrorMsg(null);
      const res = await onSave(picked);
      if (!res.ok) setErrorMsg(res.message);
    } finally {
      setPicking(false);
    }
  };

  const isGitRepo = workspaceDir?.isGitRepo === true;
  const projects = workspaceDir?.projects ?? [];

  return (
    <section className="set-card" id="settings-workspace-dir" data-workspace-dir-card="true">
      <div className="set-card-title">
        <span className="set-title-inline">
          <span>默认总文件夹</span>
          <SettingHelpTip
            label="默认总文件夹说明"
            text="新项目会自动在下方总文件夹里各建独立子文件夹，不用每次来设置切目录；若直接绑定某个 Git 代码仓，小组成员会自动开独立分支并行协作。开启「完全权限」后，也可直接指定本机任意已有项目文件夹开工。"
          />
        </span>
        {workspaceDir && (
          <span className={`tag${workspaceDir.isCustom ? " tag-accent" : " tag-ok"}`}>
            {isGitRepo ? "单项目代码仓" : workspaceDir.isCustom ? "自定义总目录" : "默认总目录"}
          </span>
        )}
      </div>

      <div className="set-row-desc" style={{ marginTop: -2 }}>
        新项目自动在此目录下建独立子文件夹
      </div>

      {workspaceDir ? (
        <div className="ws-dir-body">
          <div className="ws-dir-current">
            <span className="ws-dir-label">当前总目录</span>
            <code className="skill-path-code">{workspaceDir.path}</code>
          </div>

          {projects.length > 0 && (
            <div className="ws-agents-row" data-workspace-projects="true">
              <span className="ws-dir-label">已有项目（{projects.length}）</span>
              <div className="skill-fm-tags">
                {projects.slice(0, 12).map(proj => (
                  <span key={proj.path} className={`tag${proj.isGitRepo ? " tag-accent" : ""}`} title={proj.path}>
                    {proj.name}{proj.isGitRepo ? " · Git" : ""}
                  </span>
                ))}
                {projects.length > 12 && <span className="tag">+{projects.length - 12}</span>}
              </div>
            </div>
          )}

          {workspaceDir.agentsFiles.length > 0 && (
            <div className="ws-agents-row" data-ws-agents="true">
              <span className="ws-dir-label">已识别项目规范</span>
              <div className="skill-fm-tags">
                {workspaceDir.agentsFiles.map(file => (
                  <span key={file} className="tag tag-ok">{file}</span>
                ))}
              </div>
            </div>
          )}

          <div className="ws-dir-input-row">
            <input
              type="text"
              id="input-workspace-dir"
              className="text-input"
              value={pathDraft}
              disabled={busy}
              placeholder="输入项目文件夹绝对路径，例如 /Users/你的名字/Projects/my-app"
              onChange={e => {
                setPathDraft(e.target.value);
                if (errorMsg) setErrorMsg(null);
              }}
              onKeyDown={e => {
                if (e.key === "Enter" && !isImeEvent(e)) {
                  e.preventDefault();
                  void handleSave();
                }
              }}
            />
            {nativeShell && (
              <button
                type="button"
                id="btn-workspace-dir-pick"
                className="btn btn-sm btn-soft"
                disabled={busy || picking}
                onClick={() => void handlePickDirectory()}
              >
                {picking ? "选择中…" : "选择文件夹…"}
              </button>
            )}
            <button
              type="button"
              id="btn-workspace-dir-save"
              className="btn btn-sm btn-primary"
              disabled={busy || picking || !pathDraft.trim()}
              onClick={() => void handleSave()}
            >
              {busy ? "保存中…" : "保存目录"}
            </button>
            {workspaceDir.isCustom && (
              <button
                type="button"
                id="btn-workspace-dir-reset"
                className="btn btn-sm"
                disabled={busy}
                onClick={() => void handleReset()}
              >
                恢复默认总目录
              </button>
            )}
          </div>

          {errorMsg && (
            <div className="release-warn-box" role="alert" data-workspace-dir-error="true">
              {errorMsg}
            </div>
          )}
        </div>
      ) : (
        <div className="notice-box">正在读取当前工作目录配置…</div>
      )}
    </section>
  );
}
