import type { WorktreeMergeView, WorktreeSummary } from "@pios/contracts";

export type UnifiedDiffLineKind = "add" | "del" | "hunk" | "meta" | "ctx";

export interface ParsedDiffLine {
  readonly kind: UnifiedDiffLineKind;
  readonly sign: string;
  readonly text: string;
  readonly lineNo: number;
}

export interface WorktreeStatusBadge {
  readonly label: string;
  readonly tone: "ok" | "accent" | "muted";
}

export interface WorktreeMergeNotice {
  readonly kind: "ok" | "warn";
  readonly message: string;
  readonly conflicts: readonly string[];
  readonly recoveryRef?: string | undefined;
}

const META_PREFIXES = [
  "diff --git ",
  "index ",
  "--- ",
  "+++ ",
  "new file mode ",
  "deleted file mode ",
  "old mode ",
  "new mode ",
  "rename from ",
  "rename to ",
  "similarity index ",
  "Binary files ",
];

export function parseUnifiedDiffLines(diff: string): readonly ParsedDiffLine[] {
  if (!diff) return [];
  const rawLines = diff.split(/\r?\n/);
  if (rawLines.length > 0 && rawLines[rawLines.length - 1] === "") {
    rawLines.pop();
  }
  return rawLines.map((line, idx) => {
    const lineNo = idx + 1;
    if (line.startsWith("@@")) {
      return { kind: "hunk", sign: "@@", text: line, lineNo };
    }
    if (META_PREFIXES.some(prefix => line.startsWith(prefix))) {
      return { kind: "meta", sign: "·", text: line, lineNo };
    }
    if (line.startsWith("+")) {
      return { kind: "add", sign: "+", text: line.slice(1), lineNo };
    }
    if (line.startsWith("-")) {
      return { kind: "del", sign: "-", text: line.slice(1), lineNo };
    }
    if (line.startsWith(" ")) {
      return { kind: "ctx", sign: " ", text: line.slice(1), lineNo };
    }
    return { kind: "ctx", sign: " ", text: line, lineNo };
  });
}

export function formatWorktreeStatus(wt: Pick<WorktreeSummary, "merged" | "hasWorktree">): WorktreeStatusBadge {
  if (wt.merged) return { label: "已合入", tone: "ok" };
  if (wt.hasWorktree) return { label: "待合入", tone: "accent" };
  return { label: "目录已清理", tone: "muted" };
}

export function describeWorktreeMergeResult(res: WorktreeMergeView): WorktreeMergeNotice {
  if (res.merged) {
    if (res.alreadyMerged) {
      return {
        kind: "ok",
        message: "该分支此前已合入主分支，无需重复合并。",
        conflicts: [],
      };
    }
    if (res.noChanges) {
      return {
        kind: "ok",
        message: "该分支没有新的代码改动，已自动清理临时工作区。",
        conflicts: [],
      };
    }
    if (res.reason === "stash_restore_conflict") {
      return {
        kind: "warn",
        message: "分支改动已合入主分支，但恢复你原先未提交的本地修改时发生冲突，请对照冲突文件处理。",
        conflicts: res.conflicts,
        ...(res.recoveryRef ? { recoveryRef: res.recoveryRef } : {}),
      };
    }
    const count = res.changedFiles?.length ?? 0;
    return {
      kind: "ok",
      message: count > 0
        ? `已安全合入主分支（涉及 ${count} 个文件），如需撤回可随时点「安全回滚」。`
        : "已安全合入主分支，如需撤回可随时点「安全回滚」。",
      conflicts: [],
    };
  }

  if (res.reason === "dirty_worktree_overlap") {
    return {
      kind: "warn",
      message: "主工作区有未提交的本地改动，且与该分支修改了同一批文件，请先提交或暂存后再安全合并。",
      conflicts: res.conflicts,
    };
  }
  if (res.reason === "dirty_worktree") {
    return {
      kind: "warn",
      message: "主工作区存在未提交或未解决的本地改动，请先提交或清理后再执行安全合并。",
      conflicts: res.conflicts,
    };
  }
  if (res.reason === "stash_failed") {
    return {
      kind: "warn",
      message: "自动暂存主工作区未提交改动失败，已取消合并以保护你的本地修改。",
      conflicts: res.conflicts,
    };
  }
  if (res.conflicts.length > 0) {
    return {
      kind: "warn",
      message: `合并遇到 ${res.conflicts.length} 个文件冲突，已停止合入以保护主分支，请核对下方冲突文件。`,
      conflicts: res.conflicts,
    };
  }
  return {
    kind: "warn",
    message: "暂时无法安全合入该分支，请检查本地 Git 工作区状态后再试。",
    conflicts: res.conflicts,
  };
}

export function shortCommit(hash: string | null | undefined): string {
  if (!hash) return "";
  return hash.trim().slice(0, 7);
}
