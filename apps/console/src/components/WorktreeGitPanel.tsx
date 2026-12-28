import { useEffect, useRef, useState } from "react";
import type {
  TaskId, WorktreeDiffView, WorktreeMergeView, WorktreeRollbackView, WorktreeSummary,
} from "@pios/contracts";
import {
  describeWorktreeMergeResult, formatWorktreeStatus, parseUnifiedDiffLines, shortCommit,
} from "../api/worktree-format.ts";
import { CloseIcon } from "./Icons.tsx";

export interface WorktreeGitPanelProps {
  readonly worktrees: readonly WorktreeSummary[];
  readonly busyTaskId: TaskId | null;
  readonly onRefresh: () => Promise<readonly WorktreeSummary[]>;
  readonly onLoadDiff: (taskId: TaskId, maxDiffBytes?: number) => Promise<WorktreeDiffView | null>;
  readonly onMerge: (taskId: TaskId) => Promise<WorktreeMergeView | null>;
  readonly onRollback: (taskId: TaskId) => Promise<WorktreeRollbackView | null>;
  readonly initialDiffByTask?: Readonly<Record<string, WorktreeDiffView>> | undefined;
  readonly initialMergeNoticeByTask?: Readonly<Record<string, WorktreeMergeView>> | undefined;
  readonly initialConfirmRollbackTaskId?: TaskId | null | undefined;
}

function omitRecordKey<T>(prev: Readonly<Record<string, T>>, key: string): Readonly<Record<string, T>> {
  if (!(key in prev)) return prev;
  const next = { ...prev };
  delete next[key];
  return next;
}

export function WorktreeGitPanel({
  worktrees,
  busyTaskId,
  onRefresh,
  onLoadDiff,
  onMerge,
  onRollback,
  initialDiffByTask,
  initialMergeNoticeByTask,
  initialConfirmRollbackTaskId = null,
}: WorktreeGitPanelProps) {
  const [refreshing, setRefreshing] = useState(false);
  const [loadingDiffId, setLoadingDiffId] = useState<TaskId | null>(null);
  const [diffsByTask, setDiffsByTask] = useState<Readonly<Record<string, WorktreeDiffView>>>(
    () => initialDiffByTask ?? {},
  );
  const [mergeNotices, setMergeNotices] = useState<Readonly<Record<string, WorktreeMergeView>>>(
    () => initialMergeNoticeByTask ?? {},
  );
  const [confirmRollbackId, setConfirmRollbackId] = useState<TaskId | null>(initialConfirmRollbackTaskId);
  const [dialogTaskId, setDialogTaskId] = useState<TaskId | null>(null);
  const dlgRef = useRef<HTMLDialogElement | null>(null);

  const dialogDiff = dialogTaskId ? (diffsByTask[dialogTaskId] ?? null) : null;
  const dialogEntry = dialogTaskId ? (worktrees.find(w => w.taskId === dialogTaskId) ?? null) : null;

  useEffect(() => {
    const dlg = dlgRef.current;
    if (!dlg) return;
    if (dialogDiff) {
      if (!dlg.open) dlg.showModal();
    } else if (dlg.open) {
      dlg.close();
    }
  }, [dialogDiff]);

  const handleRefresh = async () => {
    setRefreshing(true);
    try { await onRefresh(); } finally { setRefreshing(false); }
  };

  const handleToggleDiff = async (taskId: TaskId) => {
    if (diffsByTask[taskId]) {
      setDiffsByTask(prev => omitRecordKey(prev, taskId));
      if (dialogTaskId === taskId) setDialogTaskId(null);
      return;
    }
    setLoadingDiffId(taskId);
    try {
      const view = await onLoadDiff(taskId);
      if (view) setDiffsByTask(prev => ({ ...prev, [taskId]: view }));
    } finally {
      setLoadingDiffId(null);
    }
  };

  const handleMerge = async (taskId: TaskId) => {
    const res = await onMerge(taskId);
    if (!res) return;
    if (!res.merged || res.conflicts.length > 0 || res.reason === "stash_restore_conflict") {
      setMergeNotices(prev => ({ ...prev, [taskId]: res }));
      return;
    }
    setMergeNotices(prev => omitRecordKey(prev, taskId));
  };

  const handleRollbackConfirm = async (taskId: TaskId) => {
    const res = await onRollback(taskId);
    if (res) setConfirmRollbackId(null);
  };

  const renderDiffBody = (diff: WorktreeDiffView, taskId: TaskId, isDialog: boolean) => {
    const lines = parseUnifiedDiffLines(diff.diff);
    return (
      <div className="unified-diff-card wt-diff-card" data-worktree-diff-panel={taskId}>
        <div className="doc-preview-bar wt-diff-bar">
          <span className="wt-diff-branch" title={diff.branch}>
            {diff.branch} · {diff.changedFiles.length} 个文件
          </span>
          <div className="wt-diff-bar-actions">
            {!isDialog && (
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                data-worktree-diff-expand={taskId}
                onClick={() => setDialogTaskId(taskId)}
              >
                宽屏查看
              </button>
            )}
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              onClick={() => (isDialog ? setDialogTaskId(null) : setDiffsByTask(prev => omitRecordKey(prev, taskId)))}
            >
              {isDialog ? "关闭" : "收起"}
            </button>
          </div>
        </div>

        {diff.changedFiles.length > 0 && (
          <div className="wt-changed-files" data-worktree-changed-files="true">
            {diff.changedFiles.map(file => (
              <span key={file} className="wt-file-pill" title={file}>{file}</span>
            ))}
          </div>
        )}

        {diff.diffStat.trim() && (
          <pre className="wt-diff-stat" data-worktree-diff-stat="true">{diff.diffStat.trim()}</pre>
        )}

        {diff.truncated && (
          <div className="notice-box warn wt-diff-truncated" data-worktree-diff-truncated="true">
            差异内容较长，仅展示前段变更（已截断），完整改动请在本地 Git 工具中查看。
          </div>
        )}

        {lines.length === 0 ? (
          <div className="notice-box" style={{ margin: 10 }}>
            当前分支与基准提交之间暂无可展示的文本差异。
          </div>
        ) : (
          <div
            className={`unified-diff-body scroller${isDialog ? " is-dialog" : " is-compact"}`}
            tabIndex={0}
            role="region"
            aria-label={`分支 ${diff.branch} 代码差异`}
          >
            {lines.map(line => (
              <div key={line.lineNo} className={`udiff-line is-${line.kind}`}>
                <span className="udiff-lineno tabular" aria-hidden="true">{line.lineNo}</span>
                <span className="udiff-sign" aria-hidden="true">{line.sign}</span>
                <span className="udiff-text">{line.text || " "}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="orca-insp-card" data-worktree-git-panel="true">
      <div className="wt-panel-head">
        <span className="orca-insp-label">
          代码分支与变更（Git）{worktrees.length > 0 ? `（${worktrees.length}）` : ""}
        </span>
        <button
          type="button"
          className="btn btn-sm btn-ghost"
          data-worktree-refresh="true"
          disabled={refreshing}
          onClick={() => void handleRefresh()}
        >
          {refreshing ? "刷新中…" : "刷新"}
        </button>
      </div>

      {worktrees.length === 0 ? (
        <div className="wt-empty" data-worktree-empty="true">
          尚无隔离代码分支；在绑定 Git 仓库的工作区里派发代码任务后，分支变更会自动出现在这里。
        </div>
      ) : (
        <div className="wt-list">
          {worktrees.map(wt => {
            const status = formatWorktreeStatus(wt);
            const tagCls = status.tone === "ok" ? "tag-ok" : (status.tone === "accent" ? "tag-accent" : "");
            const isBusy = busyTaskId === wt.taskId;
            const isDiffLoading = loadingDiffId === wt.taskId;
            const diffView = diffsByTask[wt.taskId] ?? null;
            const mergeNoticeRaw = mergeNotices[wt.taskId] ?? null;
            const mergeNotice = mergeNoticeRaw ? describeWorktreeMergeResult(mergeNoticeRaw) : null;
            const isConfirmingRollback = confirmRollbackId === wt.taskId;

            return (
              <article key={wt.taskId} className="wt-item" data-worktree-task={wt.taskId}>
                <div className="wt-item-head">
                  <strong className="wt-item-title" title={wt.taskTitle}>{wt.taskTitle}</strong>
                  <span className={`tag ${tagCls}`} data-worktree-status={wt.taskId}>{status.label}</span>
                </div>

                <div className="wt-item-meta">
                  {wt.departmentName && <span>{wt.departmentName}</span>}
                  {wt.departmentName && <span aria-hidden="true">·</span>}
                  <code className="wt-branch-name" title={wt.branch}>{wt.branch}</code>
                  {wt.merged && wt.mergeCommit && (
                    <span className="tabular wt-commit-ref">@{shortCommit(wt.mergeCommit)}</span>
                  )}
                </div>

                <div className="wt-item-actions">
                  <button
                    type="button"
                    className="btn btn-sm btn-soft"
                    data-worktree-diff-btn={wt.taskId}
                    disabled={isDiffLoading || isBusy}
                    onClick={() => void handleToggleDiff(wt.taskId)}
                  >
                    {isDiffLoading ? "读取中…" : (diffView ? "收起 Diff" : "查看 Diff")}
                  </button>

                  {!wt.merged && wt.hasWorktree && (
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      data-worktree-merge-btn={wt.taskId}
                      disabled={isBusy}
                      onClick={() => void handleMerge(wt.taskId)}
                    >
                      {isBusy ? "合并中…" : "安全合并"}
                    </button>
                  )}

                  {wt.merged && wt.rollbackRef && (
                    <button
                      type="button"
                      className="btn btn-sm btn-ghost"
                      style={{ color: "var(--danger)" }}
                      data-worktree-rollback-ask={wt.taskId}
                      disabled={isBusy}
                      onClick={() => setConfirmRollbackId(isConfirmingRollback ? null : wt.taskId)}
                    >
                      安全回滚
                    </button>
                  )}
                </div>

                {isConfirmingRollback && (
                  <div className="revoke-confirm-bar wt-confirm-bar" data-worktree-rollback-confirm={wt.taskId}>
                    <span>将撤销本次分支合入并恢复合并前的主分支提交。确定回滚吗？</span>
                    <div className="learning-inline-actions">
                      <button type="button" className="btn btn-sm" data-worktree-rollback-cancel={wt.taskId} onClick={() => setConfirmRollbackId(null)}>
                        取消
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-danger"
                        data-worktree-rollback-do={wt.taskId}
                        disabled={isBusy}
                        onClick={() => void handleRollbackConfirm(wt.taskId)}
                      >
                        {isBusy ? "回滚中…" : "确认回滚"}
                      </button>
                    </div>
                  </div>
                )}

                {mergeNotice && (
                  <div className="release-warn-box wt-merge-notice" role="alert" data-worktree-merge-notice={wt.taskId}>
                    <div className="wt-merge-notice-head">
                      <span>{mergeNotice.message}</span>
                      <button type="button" className="btn btn-sm btn-ghost" onClick={() => setMergeNotices(prev => omitRecordKey(prev, wt.taskId))}>
                        关闭
                      </button>
                    </div>
                    {mergeNotice.conflicts.length > 0 && (
                      <ul className="wt-conflict-list" data-worktree-conflict-list={wt.taskId}>
                        {mergeNotice.conflicts.map(file => (
                          <li key={file} data-worktree-conflict-file={file}>{file}</li>
                        ))}
                      </ul>
                    )}
                    {mergeNotice.recoveryRef && (
                      <div className="wt-recovery-ref">已自动保留恢复点：{mergeNotice.recoveryRef}</div>
                    )}
                  </div>
                )}

                {diffView && renderDiffBody(diffView, wt.taskId, false)}
              </article>
            );
          })}
        </div>
      )}

      <dialog ref={dlgRef} className="wt-diff-dialog" aria-labelledby="dlg-wt-diff-title" onClose={() => setDialogTaskId(null)}>
        {dialogDiff && dialogTaskId && (
          <>
            <div className="dlg-head">
              <h1 id="dlg-wt-diff-title">{dialogEntry?.taskTitle ?? "代码分支差异"}</h1>
              <button type="button" className="pios-icon-close" aria-label="关闭" title="关闭" onClick={() => setDialogTaskId(null)}>
                <CloseIcon />
              </button>
            </div>
            <div className="dlg-body scroller">{renderDiffBody(dialogDiff, dialogTaskId, true)}</div>
          </>
        )}
      </dialog>
    </div>
  );
}
