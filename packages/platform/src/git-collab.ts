import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { assertCleanSyntax, below, entry, verifyChain } from "./hard-guard/index.ts";

type GitEnv = Record<string, string>;

function environment(): GitEnv {
  return {
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    HOME: process.env.HOME ?? "/tmp",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_TERMINAL_PROMPT: "0",
    LC_ALL: "C",
  };
}

function git(cwd: string, args: readonly string[]): string {
  return execFileSync("git", [...args], { cwd, env: environment(), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function existingDirectory(raw: string): string {
  assertCleanSyntax(raw);
  if (!isAbsolute(raw)) throw new Error("Absolute path required");
  const canonical = realpathSync(raw);
  verifyChain(canonical);
  if (!entry(canonical)?.isDirectory()) throw new Error("Directory required");
  return canonical;
}

function safeBranch(branch: string): string {
  if (!/^pios\/[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(branch)) throw new Error("Invalid worker branch");
  return branch;
}

function slug(value: string): string {
  const result = value.normalize("NFKC").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48);
  return result || "task";
}

function utf8Prefix(value: string, maxBytes: number): string {
  const bytes = Buffer.from(value, "utf8");
  if (bytes.byteLength <= maxBytes) return value;
  let end = maxBytes;
  while (end > 0 && (bytes[end]! & 0xc0) === 0x80) end--;
  return bytes.subarray(0, end).toString("utf8");
}

function branchExists(repoRoot: string, branch: string): boolean {
  try {
    git(repoRoot, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`]);
    return true;
  } catch {
    return false;
  }
}

export type WorkerBranch = Readonly<{ branch: string; baseCommit: string; worktreePath: string }>;
export type WorkerCommitResult = Readonly<{ committed: boolean; commit: string; changedFiles: readonly string[] }>;
export type BranchInspection = Readonly<{
  branch: string; baseCommit: string; changedFiles: readonly string[]; diffStat: string; diff: string; truncated: boolean;
}>;
export type MergeResult = Readonly<{
  merged: boolean; mergeCommit?: string; rollbackRef: string | null; changedFiles?: readonly string[]; conflicts: readonly string[];
}>;
export type RollbackResult = Readonly<{ rolledBackTo: string; rollbackRef: string }>;
export type ScopeAssignment = Readonly<{ taskId: string; paths: readonly string[] }>;
export type ScopeConflict = Readonly<{ aTaskId: string; bTaskId: string; pathA: string; pathB: string }>;

export function isGitRepo(dir: string): boolean {
  try {
    const root = existingDirectory(dir);
    return git(root, ["rev-parse", "--is-inside-work-tree"]).trim() === "true";
  } catch { return false; }
}

export function prepareWorkerBranch(input: Readonly<{
  repoRoot: string; missionId: string; taskId: string; worktreeRoot: string;
}>): WorkerBranch {
  const repoRoot = existingDirectory(input.repoRoot);
  if (!isGitRepo(repoRoot)) throw new Error("Not a Git worktree");
  const baseCommit = git(repoRoot, ["rev-parse", "--verify", "HEAD"]).trim();
  const branch = `pios/${slug(input.missionId)}-${slug(input.taskId)}`;
  if (branchExists(repoRoot, branch)) throw new Error("Worker branch already exists");
  assertCleanSyntax(input.worktreeRoot);
  if (!isAbsolute(input.worktreeRoot)) throw new Error("Absolute worktree root required");
  if (!existsSync(input.worktreeRoot)) mkdirSync(input.worktreeRoot, { recursive: true, mode: 0o700 });
  const worktreeRoot = existingDirectory(input.worktreeRoot);
  const worktreePath = join(worktreeRoot, `${slug(input.missionId)}-${slug(input.taskId)}`);
  if (existsSync(worktreePath)) throw new Error("Worktree path already exists");
  git(repoRoot, ["worktree", "add", "-b", branch, worktreePath, baseCommit]);
  return { branch, baseCommit, worktreePath };
}

export function commitWorkerBranch(input: Readonly<{
  worktreePath: string; branch: string; message: string;
}>): WorkerCommitResult {
  const worktreePath = existingDirectory(input.worktreePath);
  const branch = safeBranch(input.branch);
  const current = git(worktreePath, ["rev-parse", "--abbrev-ref", "HEAD"]).trim();
  if (current !== branch) throw new Error("Worker branch mismatch");
  const head = git(worktreePath, ["rev-parse", "--verify", "HEAD"]).trim();
  if (!git(worktreePath, ["status", "--porcelain", "--untracked-files=all"]).trim()) {
    return { committed: false, commit: head, changedFiles: [] };
  }
  const cleanMsg = input.message.replace(/[\r\n\p{Cc}]+/gu, " ").trim().slice(0, 120) || `pios: ${branch}`;
  git(worktreePath, ["add", "-A"]);
  const staged = git(worktreePath, ["diff", "--cached", "--name-only", "--"]).trim().split(/\r?\n/).filter(Boolean);
  if (!staged.length) return { committed: false, commit: head, changedFiles: [] };
  git(worktreePath, [
    "-c", "user.name=PiOS Worker", "-c", "user.email=worker@pios.local", "-c", "commit.gpgsign=false",
    "commit", "-m", cleanMsg,
  ]);
  const commit = git(worktreePath, ["rev-parse", "--verify", "HEAD"]).trim();
  return { committed: true, commit, changedFiles: staged };
}

export function removeWorkerWorktree(input: Readonly<{
  repoRoot: string; worktreePath: string; branch?: string; deleteBranch?: boolean;
}>): void {
  const repoRoot = existingDirectory(input.repoRoot);
  if (existsSync(input.worktreePath)) {
    const worktreePath = existingDirectory(input.worktreePath);
    git(repoRoot, ["worktree", "remove", "--force", worktreePath]);
  }
  git(repoRoot, ["worktree", "prune"]);
  if (input.deleteBranch && input.branch) {
    const branch = safeBranch(input.branch);
    if (branchExists(repoRoot, branch)) git(repoRoot, ["branch", "-D", branch]);
  }
}

export function inspectWorkerBranch(input: Readonly<{
  repoRoot: string; branch: string; baseCommit: string; maxDiffBytes?: number;
}>): BranchInspection {
  const repoRoot = existingDirectory(input.repoRoot);
  const branch = safeBranch(input.branch);
  const maxDiffBytes = input.maxDiffBytes ?? 32_768;
  if (!Number.isSafeInteger(maxDiffBytes) || maxDiffBytes < 256 || maxDiffBytes > 1_048_576)
    throw new Error("Invalid diff limit");
  git(repoRoot, ["rev-parse", "--verify", branch]);
  git(repoRoot, ["rev-parse", "--verify", input.baseCommit]);
  const range = `${input.baseCommit}...${branch}`;
  const changedFiles = git(repoRoot, ["diff", "--name-only", range, "--"]).trim().split(/\r?\n/).filter(Boolean);
  const diffStat = git(repoRoot, ["diff", "--stat", range, "--"]).trim();
  const fullDiff = git(repoRoot, ["diff", "--no-ext-diff", "--binary", range, "--"]);
  const diff = utf8Prefix(fullDiff, maxDiffBytes);
  return { branch, baseCommit: input.baseCommit, changedFiles, diffStat, diff, truncated: diff.length < fullDiff.length };
}

export async function mergeWorkerBranch(input: Readonly<{
  repoRoot: string; branch: string; baseCommit: string; worktreePath?: string; gateCheck?: () => Promise<void>;
}>): Promise<MergeResult> {
  const repoRoot = existingDirectory(input.repoRoot);
  const branch = safeBranch(input.branch);
  if (git(repoRoot, ["status", "--porcelain", "--untracked-files=all"]).trim()) throw new Error("dirty_worktree");
  git(repoRoot, ["rev-parse", "--verify", input.baseCommit]);
  if (input.gateCheck) {
    try { await input.gateCheck(); } catch { return { merged: false, conflicts: [], rollbackRef: null }; }
  }
  const rollbackRef = `refs/pios/rollback/${Date.now()}-${slug(branch.replace("pios/", ""))}`;
  const head = git(repoRoot, ["rev-parse", "--verify", "HEAD"]).trim();
  git(repoRoot, ["update-ref", rollbackRef, head]);
  try {
    git(repoRoot, [
      "-c", "user.name=PiOS Merge", "-c", "user.email=merge@pios.local", "-c", "commit.gpgsign=false",
      "merge", "--no-ff", "--no-edit", branch,
    ]);
  } catch (error) {
    const conflicts = git(repoRoot, ["diff", "--name-only", "--diff-filter=U", "--"]).trim().split(/\r?\n/).filter(Boolean);
    try { git(repoRoot, ["merge", "--abort"]); } catch { /* preserve the original merge failure */ }
    if (!conflicts.length) conflicts.push(errorText(error));
    return { merged: false, conflicts, rollbackRef };
  }
  const mergeCommit = git(repoRoot, ["rev-parse", "--verify", "HEAD"]).trim();
  const changedFiles = git(repoRoot, ["diff-tree", "--no-commit-id", "--name-only", "-r", mergeCommit, "--"])
    .trim().split(/\r?\n/).filter(Boolean);
  if (input.worktreePath) {
    const worktreePath = existingDirectory(input.worktreePath);
    if (!below(repoRoot, worktreePath) && worktreePath !== repoRoot) {
      git(repoRoot, ["worktree", "remove", "--force", worktreePath]);
    } else git(repoRoot, ["worktree", "remove", "--force", worktreePath]);
  }
  return { merged: true, mergeCommit, rollbackRef, changedFiles, conflicts: [] };
}

export function rollbackBranchMerge(input: Readonly<{ repoRoot: string; rollbackRef: string }>): RollbackResult {
  const repoRoot = existingDirectory(input.repoRoot);
  if (!/^refs\/pios\/rollback\/[A-Za-z0-9._-]+$/.test(input.rollbackRef)) throw new Error("Invalid rollback ref");
  if (git(repoRoot, ["status", "--porcelain", "--untracked-files=all"]).trim()) throw new Error("dirty_worktree");
  const target = git(repoRoot, ["rev-parse", "--verify", input.rollbackRef]).trim();
  git(repoRoot, ["reset", "--hard", input.rollbackRef]);
  return { rolledBackTo: target, rollbackRef: input.rollbackRef };
}

function normalizedScope(raw: string): string {
  if (!raw || isAbsolute(raw)) throw new Error("Non-Git scope must be relative");
  const value = raw.replaceAll("\\", "/");
  assertCleanSyntax(value);
  const parts = value.split("/").filter(Boolean);
  if (!parts.length || parts.some(part => part === "." || part === "..")) throw new Error("Invalid non-Git scope");
  return parts.join("/");
}

export function partitionNonGitScopes(assignments: readonly ScopeAssignment[]):
  { ok: true } | { ok: false; conflicts: readonly ScopeConflict[] } {
  const entries = assignments.flatMap(item => item.paths.map(path => ({ taskId: item.taskId, path: normalizedScope(path) })));
  const conflicts: ScopeConflict[] = [];
  for (let i = 0; i < entries.length; i++) for (let j = i + 1; j < entries.length; j++) {
    const a = entries[i]!, b = entries[j]!;
    if (a.taskId === b.taskId) continue;
    if (a.path === b.path || a.path.startsWith(b.path + "/") || b.path.startsWith(a.path + "/"))
      conflicts.push({ aTaskId: a.taskId, bTaskId: b.taskId, pathA: a.path, pathB: b.path });
  }
  return conflicts.length ? { ok: false, conflicts } : { ok: true };
}
