import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { CompanyError } from "../../packages/company/src/index.ts";
import type { DepartmentId, MissionId, RoleId, RoleVersion, Run, RunId, TaskId } from "../../packages/contracts/src/index.ts";
import type { PiWorkspaceConfig } from "../../packages/pi-adapter/src/index.ts";
import { linkWorkerDependencies, reattachWorkerWorktree, workerBranchHasCommits } from "../../packages/platform/src/git-collab.ts";
import type { MissionWorkspacesService } from "./mission-workspaces.ts";
import {
  batchBranchHeads, commitWorkerBranch, inspectWorkerBranch, isGitRepo, mergeWorkerBranch, prepareWorkerBranch,
  removeWorkerWorktree, rollbackBranchMerge, verifyChain, type BranchInspection, type MergeResult,
  type RollbackResult, type WorkerCommitResult,
} from "../../packages/platform/src/index.ts";

const CODE_TOOL_CAPS = new Set([
  "pi.ls", "pi.find", "pi.grep", "pi.read", "pi.edit", "pi.write", "pi.patch", "pi.bash", "pi.terminal",
]);

export type WorktreeEntry = Readonly<{
  taskId: TaskId;
  missionId: MissionId;
  repoRoot: string;
  branch: string;
  baseCommit: string;
  worktreePath: string;
  merged: boolean;
  mergeCommit: string | null;
  rollbackRef: string | null;
}>;

export type TaskBranchView = BranchInspection & Readonly<{
  merged: boolean;
  mergeCommit: string | null;
  rollbackRef: string | null;
}>;

export type TaskMergeOutcome = MergeResult & Readonly<{
  alreadyMerged?: boolean;
  noChanges?: boolean;
  reason?: string;
}>;

export type WorktreeWip = Readonly<{
  branch: string;
  dirtyFiles: readonly string[];
  aheadCommits: number;
}>;

function readWorktreeWip(entry: WorktreeEntry): WorktreeWip {
  const { worktreePath, baseCommit } = entry;
  if (!isAbsolute(worktreePath) || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(baseCommit)) throw new Error("Invalid worktree WIP entry");
  // Do not let Git discover the main repository when this worktree has vanished or been replaced.
  const gitFile = join(worktreePath, ".git");
  verifyChain(gitFile);
  if (!lstatSync(gitFile).isFile()) throw new Error("Missing linked worktree metadata");
  const env = {
    PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: process.env.HOME ?? "/tmp",
    GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0",
    GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C",
  };
  const git = (args: readonly string[]) => execFileSync("git", args, {
    cwd: worktreePath, env, encoding: "utf8", timeout: 2_000,
    stdio: ["ignore", "pipe", "pipe"], maxBuffer: 1024 * 1024,
  });
  const status = git(["-c", "core.fsmonitor=false", "status", "--porcelain", "-z", "--untracked-files=all", "--no-renames"]);
  const dirtyFiles = status.split("\0").filter(Boolean).slice(0, 20).map(line => line.slice(3));
  const count = git(["rev-list", "--count", `${baseCommit}..HEAD`]).trim();
  const aheadCommits = Number(count);
  if (!/^\d+$/.test(count) || !Number.isSafeInteger(aheadCommits)) throw new Error("Invalid worktree commit count");
  return Object.freeze({ branch: entry.branch, dirtyFiles: Object.freeze(dirtyFiles), aheadCommits });
}

export interface WorkerWorktreesService {
  prepareForRun(run: Run, role: RoleVersion, prerequisiteTaskIds?: readonly TaskId[]): WorktreeEntry | null;
  unmergedTaskIds(missionId: MissionId, taskIds?: ReadonlySet<TaskId>): readonly TaskId[];
  releaseRun(runId: RunId, syncBranch?: boolean): void;
  worktreePathForRun(runId: RunId): string | null;
  forRun(runId: RunId): WorktreeEntry | null;
  forTask(taskId: TaskId): WorktreeEntry | null;
  forMission(missionId: MissionId): readonly WorktreeEntry[];
  listAll(missionId?: MissionId): readonly WorktreeEntry[];
  syncTaskBranch(taskId: TaskId, message?: string): WorkerCommitResult | null;
  inspectTask(taskId: TaskId, maxDiffBytes?: number): TaskBranchView;
  /** Inspect the committed branch without staging or snapshotting the specialist's worktree. */
  inspectTaskReadOnly(taskId: TaskId, maxDiffBytes?: number): TaskBranchView;
  inspectWorktreeWip(taskId: TaskId): WorktreeWip | null;
  mergeTask(taskId: TaskId): Promise<TaskMergeOutcome>;
  rollbackTask(taskId: TaskId): RollbackResult;
  cleanupTask(taskId: TaskId): void;
  cleanupMission(missionId: MissionId, options?: Readonly<{ keepBranches?: boolean }>): void;
}

function hasCodeToolCap(role: RoleVersion): boolean {
  return role.kind === "specialist" && role.toolCaps.some(cap => CODE_TOOL_CAPS.has(cap));
}

function isValidEntry(value: unknown): value is WorktreeEntry {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const r = value as Record<string, unknown>;
  return typeof r.taskId === "string" && typeof r.missionId === "string" &&
    typeof r.repoRoot === "string" && typeof r.branch === "string" &&
    typeof r.baseCommit === "string" && typeof r.worktreePath === "string" &&
    typeof r.merged === "boolean" &&
    (r.mergeCommit === null || typeof r.mergeCommit === "string") &&
    (r.rollbackRef === null || typeof r.rollbackRef === "string");
}

export function createWorkerWorktrees(
  writerRoot: string,
  workspaceConfig: PiWorkspaceConfig,
  missionWorkspaces?: MissionWorkspacesService,
  departmentForRole?: (roleId: RoleId) => DepartmentId | null,
): WorkerWorktreesService {
  const indexPath = join(writerRoot, "run", "worktrees.json");
  const worktreeRoot = join(writerRoot, "pi-tmp", "worktrees");
  const runToTask = new Map<RunId, TaskId>();
  let loaded = false;
  const entries = new Map<TaskId, WorktreeEntry>();

  function ensureLoaded() {
    if (loaded) return;
    loaded = true;
    if (!existsSync(indexPath)) return;
    try {
      verifyChain(indexPath);
      const st = lstatSync(indexPath);
      if (st.isSymbolicLink() || !st.isFile() || st.size > 1_048_576) return;
      const parsed: unknown = JSON.parse(readFileSync(indexPath, "utf8"));
      if (!Array.isArray(parsed)) return;
      for (const item of parsed) {
        if (isValidEntry(item)) entries.set(item.taskId, Object.freeze({ ...item }));
      }
    } catch {
      /* ignore corrupt or absent worktree registry */
    }
  }

  function save() {
    const dir = join(writerRoot, "run");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    verifyChain(dir);
    const tmp = join(dir, `.worktrees-${randomBytes(6).toString("hex")}.tmp`);
    verifyChain(tmp);
    writeFileSync(tmp, JSON.stringify([...entries.values()], null, 2), { mode: 0o600 });
    try {
      renameSync(tmp, indexPath);
    } catch (error) {
      try { unlinkSync(tmp); } catch { /* ignore */ }
      throw error;
    }
  }

  function prepareForRun(run: Run, role: RoleVersion, prerequisiteTaskIds?: readonly TaskId[]): WorktreeEntry | null {
    ensureLoaded();
    if (run.target.kind !== "task" || !run.missionId || !hasCodeToolCap(role)) return null;
    if (prerequisiteTaskIds?.length && unmergedTaskIds(run.missionId, new Set(prerequisiteTaskIds)).length > 0) {
      throw new CompanyError("conflict", "Prerequisite task worktree is not merged into main workspace");
    }
    const taskId = run.target.taskId;
    const existing = entries.get(taskId);
    if (existing && !existing.merged) {
      if (existing.missionId !== run.missionId) throw new CompanyError("conflict", "Worktree belongs to another project");
      if (existsSync(existing.worktreePath)) linkWorkerDependencies(existing);
      else reattachWorkerWorktree({ ...existing, worktreeRoot });
      runToTask.set(run.id, taskId);
      return existing;
    }
    const missionDir = missionWorkspaces?.dirForMission(run.missionId);
    const departmentDir = !missionDir && departmentForRole
      ? missionWorkspaces?.dirForDepartment(departmentForRole(run.roleId)) : null;
    const ws = workspaceConfig.get();
    const candidateRepo = missionDir ?? departmentDir ?? (ws.isCustom ? ws.path : null);
    if (!candidateRepo || !isGitRepo(candidateRepo)) return null;
    if (existing) {
      try {
        removeWorkerWorktree({
          repoRoot: existing.repoRoot, worktreePath: existing.worktreePath,
          branch: existing.branch,
        });
      } catch { /* best-effort stale cleanup */ }
      entries.delete(taskId);
    }
    const created = prepareWorkerBranch({
      repoRoot: candidateRepo,
      missionId: run.missionId,
      taskId,
      worktreeRoot,
    });
    const entry: WorktreeEntry = Object.freeze({
      taskId,
      missionId: run.missionId,
      repoRoot: candidateRepo,
      branch: created.branch,
      baseCommit: created.baseCommit,
      worktreePath: created.worktreePath,
      merged: false,
      mergeCommit: null,
      rollbackRef: null,
    });
    entries.set(taskId, entry);
    save();
    runToTask.set(run.id, taskId);
    return entry;
  }

  function syncTaskBranch(taskId: TaskId, message?: string): WorkerCommitResult | null {
    ensureLoaded();
    const entry = entries.get(taskId);
    if (!entry || entry.merged || !existsSync(entry.worktreePath)) return null;
    return commitWorkerBranch({
      repoRoot: entry.repoRoot, worktreePath: entry.worktreePath, branch: entry.branch,
      message: message ?? `pios(task): ${taskId}`,
    });
  }

  function releaseRun(runId: RunId, syncBranch = false) {
    const taskId = runToTask.get(runId);
    if (!taskId) return;
    if (syncBranch) {
      try { syncTaskBranch(taskId); } catch { /* best-effort snapshot */ }
    }
    runToTask.delete(runId);
  }

  function forTask(taskId: TaskId): WorktreeEntry | null {
    ensureLoaded();
    return entries.get(taskId) ?? null;
  }

  function forRun(runId: RunId): WorktreeEntry | null {
    const taskId = runToTask.get(runId);
    return taskId ? forTask(taskId) : null;
  }

  function worktreePathForRun(runId: RunId): string | null {
    return forRun(runId)?.worktreePath ?? null;
  }

  function listAll(missionId?: MissionId): readonly WorktreeEntry[] {
    ensureLoaded();
    const items = [...entries.values()];
    return Object.freeze(missionId === undefined ? items : items.filter(item => item.missionId === missionId));
  }

  function forMission(missionId: MissionId): readonly WorktreeEntry[] {
    return listAll(missionId);
  }

  function inspectTask(taskId: TaskId, maxDiffBytes?: number): TaskBranchView {
    ensureLoaded();
    const entry = entries.get(taskId);
    if (!entry) throw new CompanyError("not_found", "Task has no Git worktree");
    if (!entry.merged && existsSync(entry.worktreePath)) syncTaskBranch(taskId);
    return inspectTaskReadOnly(taskId, maxDiffBytes);
  }

  function inspectWorktreeWip(taskId: TaskId): WorktreeWip | null {
    const entry = forTask(taskId);
    if (!entry || entry.merged || !existsSync(entry.worktreePath)) return null;
    return readWorktreeWip(entry);
  }

  function inspectTaskReadOnly(taskId: TaskId, maxDiffBytes?: number): TaskBranchView {
    const entry = forTask(taskId);
    if (!entry) throw new CompanyError("not_found", "Task has no Git worktree");
    const inspection = inspectWorkerBranch({
      repoRoot: entry.repoRoot,
      branch: entry.branch,
      baseCommit: entry.baseCommit,
      ...(maxDiffBytes !== undefined ? { maxDiffBytes } : {}),
    });
    return Object.freeze({
      ...inspection,
      merged: entry.merged,
      mergeCommit: entry.mergeCommit,
      rollbackRef: entry.rollbackRef,
    });
  }

  function unmergedTaskIds(missionId: MissionId, taskIds?: ReadonlySet<TaskId>): readonly TaskId[] {
    ensureLoaded();
    const candidates = [...entries.values()].filter(e => e.missionId === missionId && !e.merged && (!taskIds || taskIds.has(e.taskId)));
    if (!candidates.length) return Object.freeze([]);
    const groups = new Map<string, WorktreeEntry[]>();
    for (const entry of candidates) {
      const group = groups.get(entry.repoRoot);
      if (group) group.push(entry);
      else groups.set(entry.repoRoot, [entry]);
    }
    const unchanged = new Set<TaskId>();
    for (const [root, group] of groups) {
      let heads: ReadonlyMap<string, string | null>;
      try { heads = batchBranchHeads(root, group.map(e => e.branch)); }
      catch { continue; } // An inaccessible repository must block every candidate in it.
      for (const entry of group) {
        const tip = heads.get(entry.branch);
        if (tip && tip === entry.baseCommit) unchanged.add(entry.taskId);
      }
    }
    const unmerged = candidates.filter(e => !unchanged.has(e.taskId)).map(e => e.taskId);
    return Object.freeze(unmerged);
  }

  async function mergeTask(taskId: TaskId): Promise<TaskMergeOutcome> {
    ensureLoaded();
    const entry = entries.get(taskId);
    if (!entry) throw new CompanyError("not_found", "Task has no Git worktree");
    if (entry.merged) {
      return Object.freeze({
        merged: true,
        alreadyMerged: true,
        ...(entry.mergeCommit ? { mergeCommit: entry.mergeCommit } : {}),
        rollbackRef: entry.rollbackRef,
        conflicts: [],
      });
    }
    if (existsSync(entry.worktreePath)) syncTaskBranch(taskId);
    const diff = inspectWorkerBranch({
      repoRoot: entry.repoRoot, branch: entry.branch, baseCommit: entry.baseCommit, maxDiffBytes: 1024,
    });
    if (!diff.changedFiles.length) {
      try {
        removeWorkerWorktree({
          repoRoot: entry.repoRoot, worktreePath: entry.worktreePath,
          branch: entry.branch, deleteBranch: true,
        });
      } catch { /* ignore cleanup error */ }
      const updated: WorktreeEntry = Object.freeze({ ...entry, merged: true, mergeCommit: null, rollbackRef: null });
      entries.set(taskId, updated);
      save();
      return Object.freeze({ merged: true, noChanges: true, changedFiles: [], rollbackRef: null, conflicts: [] });
    }
    try {
      const merged = await mergeWorkerBranch({
        repoRoot: entry.repoRoot,
        branch: entry.branch,
        baseCommit: entry.baseCommit,
        ...(existsSync(entry.worktreePath) ? { worktreePath: entry.worktreePath } : {}),
      });
      if (merged.merged) {
        const updated: WorktreeEntry = Object.freeze({
          ...entry,
          merged: true,
          mergeCommit: merged.mergeCommit ?? null,
          rollbackRef: merged.rollbackRef,
        });
        entries.set(taskId, updated);
        save();
      }
      return merged;
    } catch (error) {
      if (error instanceof Error && error.message === "dirty_worktree") {
        return Object.freeze({ merged: false, reason: "dirty_worktree", rollbackRef: null, conflicts: [] });
      }
      throw error;
    }
  }

  function rollbackTask(taskId: TaskId): RollbackResult {
    ensureLoaded();
    const entry = entries.get(taskId);
    if (!entry || !entry.merged || !entry.rollbackRef || !entry.mergeCommit) {
      throw new CompanyError("conflict", "Task has no recorded merge rollback ref");
    }
    let result: RollbackResult;
    try {
      result = rollbackBranchMerge({ repoRoot: entry.repoRoot, rollbackRef: entry.rollbackRef, expectedHead: entry.mergeCommit });
    } catch (error) {
      if (error instanceof Error && ["dirty_worktree", "merge_head_changed"].includes(error.message))
        throw new CompanyError("conflict", error.message);
      throw error;
    }
    const updated: WorktreeEntry = Object.freeze({ ...entry, merged: false, mergeCommit: null });
    entries.set(taskId, updated);
    save();
    return result;
  }

  function cleanupTask(taskId: TaskId) {
    ensureLoaded();
    const entry = entries.get(taskId);
    if (!entry || entry.merged) return;
    try {
      removeWorkerWorktree({
        repoRoot: entry.repoRoot, worktreePath: entry.worktreePath,
        branch: entry.branch, deleteBranch: true,
      });
    } catch { /* ignore best-effort cleanup */ }
    entries.delete(taskId);
    save();
  }

  function cleanupMission(missionId: MissionId, options?: Readonly<{ keepBranches?: boolean }>): void {
    const activeTasks = new Set(runToTask.values());
    let changed = false;
    for (const entry of forMission(missionId)) {
      if (activeTasks.has(entry.taskId)) continue;
      try {
        // If saving or inspecting fails, leave this checkout and ref intact for recovery.
        if (options?.keepBranches && !entry.merged) syncTaskBranch(entry.taskId);
        const retain = entry.merged || (options?.keepBranches === true && workerBranchHasCommits(entry));
        if (existsSync(entry.worktreePath) || !retain) removeWorkerWorktree({ ...entry, deleteBranch: !retain });
        if (!retain) { entries.delete(entry.taskId); changed = true; }
      } catch { /* best effort per entry; continue with the rest of the project */ }
    }
    if (changed) try { save(); } catch { /* best-effort index update */ }
  }

  return Object.freeze({
    prepareForRun,
    unmergedTaskIds,
    releaseRun,
    worktreePathForRun,
    forRun,
    forTask,
    forMission,
    listAll,
    syncTaskBranch,
    inspectTask,
    inspectTaskReadOnly,
    inspectWorktreeWip,
    mergeTask,
    rollbackTask,
    cleanupTask,
    cleanupMission,
  });
}
