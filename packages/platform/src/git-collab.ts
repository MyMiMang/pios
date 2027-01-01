import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, symlinkSync, unlinkSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { assertCleanSyntax, entry, verifyChain } from "./hard-guard/index.ts";

type GitEnv = Record<string, string>;

function environment(): GitEnv {
  return {
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    HOME: process.env.HOME ?? "/tmp",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_TERMINAL_PROMPT: "0",
    GIT_OPTIONAL_LOCKS: "0",
    LC_ALL: "C",
  };
}

function git(cwd: string, args: readonly string[], input?: string): string {
  return execFileSync("git", [...args], {
    cwd, env: environment(), encoding: "utf8", input, stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    maxBuffer: 32 * 1024 * 1024,
  });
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
  branch: string; baseCommit: string; branchHead: string;
  changedFiles: readonly string[]; diffStat: string; diff: string; truncated: boolean;
}>;
export type MergeResult = Readonly<{
  merged: boolean; mergeCommit?: string; rollbackRef: string | null; changedFiles?: readonly string[]; conflicts: readonly string[];
  reason?: "dirty_worktree" | "dirty_worktree_overlap" | "stash_failed" | "stash_restore_conflict";
  recoveryRef?: string;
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

function repoTopLevel(path: string): string {
  return existingDirectory(git(path, ["rev-parse", "--show-toplevel"]).replace(/\n$/, ""));
}

function zlist(output: string): string[] { return output.split("\0").filter(Boolean); }
function dependencyPath(path: string): boolean {
  return /^(?:(?:apps|packages)\/[^/]+\/)?node_modules$/.test(path);
}
function literalPath(path: string): string { return `:(top,literal)${path}`; }
function stat(path: string) { return lstatSync(path, { throwIfNoEntry: false }); }

function dependencySlots(root: string): string[] {
  const slots = ["node_modules"];
  for (const group of ["apps", "packages"]) {
    const parent = join(root, group);
    if (!stat(parent)?.isDirectory()) continue;
    for (const child of readdirSync(parent, { withFileTypes: true })) {
      if (child.isDirectory()) slots.push(`${group}/${child.name}/node_modules`);
    }
  }
  return slots;
}

function workerRegistration(repoRoot: string, path: string): string[] | undefined {
  const rows = git(repoRoot, ["worktree", "list", "--porcelain", "-z"]).split("\0\0");
  return rows.slice(1).map(row => row.split("\0")).find(row => row[0] === `worktree ${path}`);
}

function registeredWorker(repoRoot: string, rawPath: string, branch?: string): string {
  assertCleanSyntax(rawPath);
  verifyChain(rawPath);
  const path = existingDirectory(rawPath);
  if (path === repoRoot) throw new Error("Not the registered worker worktree");
  const worker = workerRegistration(repoRoot, path);
  const ref = worker?.find(field => field.startsWith("branch refs/heads/"))?.slice("branch refs/heads/".length);
  if (!ref || !ref.startsWith("pios/") || safeBranch(ref) !== (branch === undefined ? ref : safeBranch(branch)))
    throw new Error("Not the registered worker worktree");
  return path;
}

function linkDependencies(repoRoot: string, worktreePath: string): void {
  const tracked = [...zlist(git(worktreePath, ["ls-files", "-z"])),
    ...zlist(git(worktreePath, ["ls-tree", "-r", "-z", "--name-only", "HEAD"]))];
  for (const slot of dependencySlots(worktreePath)) {
    const source = join(repoRoot, slot);
    const target = join(worktreePath, slot);
    if (stat(target) || tracked.some(path => overlapsPath(path, slot))) continue;
    // The source and destination must both have real parents, not repository-controlled links.
    try { verifyChain(source); verifyChain(target); } catch { continue; }
    if (!stat(source)?.isDirectory()) continue;
    try { symlinkSync(source, target, process.platform === "win32" ? "junction" : "dir"); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  }
}

export function linkWorkerDependencies(input: Readonly<{ repoRoot: string; worktreePath: string; branch: string }>): void {
  const repoRoot = repoTopLevel(input.repoRoot);
  linkDependencies(repoRoot, registeredWorker(repoRoot, input.worktreePath, input.branch));
}

export function prepareWorkerBranch(input: Readonly<{
  repoRoot: string; missionId: string; taskId: string; worktreeRoot: string;
}>): WorkerBranch {
  const repoRoot = repoTopLevel(existingDirectory(input.repoRoot));
  const baseCommit = git(repoRoot, ["rev-parse", "--verify", "HEAD"]).trim();
  const branch = `pios/${slug(input.missionId)}-${slug(input.taskId)}`;
  if (branchExists(repoRoot, branch)) throw new Error("Worker branch already exists");
  assertCleanSyntax(input.worktreeRoot);
  if (!isAbsolute(input.worktreeRoot)) throw new Error("Absolute worktree root required");
  if (!existsSync(input.worktreeRoot)) mkdirSync(input.worktreeRoot, { recursive: true, mode: 0o700 });
  const worktreeRoot = existingDirectory(input.worktreeRoot);
  const worktreePath = join(worktreeRoot, `${slug(input.missionId)}-${slug(input.taskId)}`);
  if (stat(worktreePath)) throw new Error("Worktree path already exists");
  git(repoRoot, ["worktree", "add", "-b", branch, worktreePath, baseCommit]);
  try { linkDependencies(repoRoot, worktreePath); }
  catch (error) {
    removeWorkerWorktree({ repoRoot, worktreePath, branch, deleteBranch: true });
    throw error;
  }
  return { branch, baseCommit, worktreePath };
}

export function reattachWorkerWorktree(input: Readonly<WorkerBranch & { repoRoot: string; worktreeRoot: string }>): void {
  const repoRoot = repoTopLevel(existingDirectory(input.repoRoot));
  const branch = safeBranch(input.branch);
  const path = join(input.worktreeRoot, branch.slice("pios/".length));
  if (path !== input.worktreePath) throw new Error("Invalid worker worktree path");
  assertCleanSyntax(path);
  verifyChain(path);
  if (stat(path)) throw new Error("Worktree path already exists");
  commitId(repoRoot, `refs/heads/${branch}`);
  const registration = workerRegistration(repoRoot, path);
  if (registration) {
    if (!registration.includes(`branch refs/heads/${branch}`) || !registration.some(field => field.startsWith("prunable ")))
      throw new Error("Worktree path is still registered");
    // Clear just this missing checkout's metadata; don't override a lock or another checkout.
    git(repoRoot, ["worktree", "remove", "--", path]);
  }
  mkdirSync(input.worktreeRoot, { recursive: true, mode: 0o700 });
  git(repoRoot, ["worktree", "add", "--no-guess-remote", "--", path, branch]);
  linkWorkerDependencies(input);
}

export function workerBranchHasCommits(input: Readonly<Pick<WorkerBranch, "branch" | "baseCommit"> & { repoRoot: string }>): boolean {
  const repoRoot = repoTopLevel(existingDirectory(input.repoRoot));
  const base = commitId(repoRoot, input.baseCommit), tip = commitId(repoRoot, `refs/heads/${safeBranch(input.branch)}`);
  return Boolean(git(repoRoot, ["rev-list", "-1", `${base}..${tip}`]).trim());
}

export function commitWorkerBranch(input: Readonly<{
  repoRoot?: string; worktreePath: string; branch: string; message: string;
}>): WorkerCommitResult {
  const branch = safeBranch(input.branch);
  const worktreePath = input.repoRoot === undefined ? existingDirectory(input.worktreePath)
    : registeredWorker(repoTopLevel(existingDirectory(input.repoRoot)), input.worktreePath, branch);
  const current = git(worktreePath, ["rev-parse", "--abbrev-ref", "HEAD"]).trim();
  if (current !== branch) throw new Error("Worker branch mismatch");
  const head = git(worktreePath, ["rev-parse", "--verify", "HEAD"]).trim();
  const protectedLinks = new Set(dependencySlots(worktreePath).filter(path => stat(join(worktreePath, path))?.isSymbolicLink()));
  for (const row of zlist(git(worktreePath, ["ls-files", "--stage", "-z"]))) {
    const path = row.slice(row.indexOf("\t") + 1);
    if (row.startsWith("120000 ") && dependencyPath(path)) protectedLinks.add(path);
  }
  if (protectedLinks.size) git(worktreePath, ["reset", "-q", "HEAD", "--", ...Array.from(protectedLinks, literalPath)]);
  const cleanMsg = input.message.replace(/[\r\n\p{Cc}]+/gu, " ").trim().slice(0, 120) || `pios: ${branch}`;
  // Enumerate untracked paths separately: git add -A with explicit pathspecs can reject even excluded ignored links.
  const exclusions = Array.from(protectedLinks, path => `:(top,literal,exclude)${path}`);
  git(worktreePath, ["add", "-u", "--", ...exclusions]);
  const untracked = git(worktreePath, ["ls-files", "--others", "--exclude-standard", "-z", "--", ...exclusions]);
  if (untracked) git(worktreePath, ["--literal-pathspecs", "add", "--pathspec-from-file=-", "--pathspec-file-nul"], untracked);
  const staged = zlist(git(worktreePath, ["diff", "--cached", "--name-only", "-z", "--"]));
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
  const repoRoot = repoTopLevel(existingDirectory(input.repoRoot));
  if (stat(input.worktreePath)) {
    const worktreePath = registeredWorker(repoRoot, input.worktreePath, input.branch);
    for (const slot of dependencySlots(worktreePath)) {
      const path = join(worktreePath, slot);
      verifyChain(resolve(path, ".."));
      if (stat(path)?.isSymbolicLink()) unlinkSync(path);
    }
    git(repoRoot, ["worktree", "remove", "--force", "--", worktreePath]);
  }
  git(repoRoot, ["worktree", "prune"]);
  if (input.deleteBranch && input.branch) {
    const branch = safeBranch(input.branch);
    if (branchExists(repoRoot, branch)) git(repoRoot, ["branch", "-D", branch]);
  }
}

/** Scheduling only needs tips, never a diff or a checkout. Missing refs stay unresolved. */
export function batchBranchHeads(repoRoot: string, branches: readonly string[]): ReadonlyMap<string, string | null> {
  const heads = new Map<string, string | null>();
  if (!branches.length) return heads;
  const unique = [...new Set(branches)].map(safeBranch);
  const top = repoTopLevel(existingDirectory(repoRoot));
  for (const branch of unique) heads.set(branch, null);
  for (let i = 0; i < unique.length; i += 200) {
    const refs = unique.slice(i, i + 200).map(branch => `refs/heads/${branch}`);
    const output = git(top, ["for-each-ref", "--format=%(refname:short)%00%(objectname)", "--", ...refs]);
    for (const line of output.split(/\r?\n/)) {
      const [branch, tip, extra] = line.split("\0");
      if (branch && heads.has(branch) && tip && extra === undefined && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(tip))
        heads.set(branch, tip);
    }
  }
  return heads;
}

export function inspectWorkerBranch(input: Readonly<{
  repoRoot: string; branch: string; baseCommit: string; maxDiffBytes?: number;
}>): BranchInspection {
  const repoRoot = repoTopLevel(existingDirectory(input.repoRoot));
  const branch = safeBranch(input.branch);
  const maxDiffBytes = input.maxDiffBytes ?? 32_768;
  if (!Number.isSafeInteger(maxDiffBytes) || maxDiffBytes < 256 || maxDiffBytes > 1_048_576)
    throw new Error("Invalid diff limit");
  const tip = commitId(repoRoot, `refs/heads/${branch}`);
  const base = commitId(repoRoot, input.baseCommit);
  const range = `${base}...${tip}`;
  const args = ["diff", "--no-ext-diff", "--no-textconv"];
  const changedFiles = zlist(git(repoRoot, [...args, "--name-only", "-z", range, "--"]));
  const diffStat = git(repoRoot, [...args, "--stat", range, "--"]).trim();
  const fullDiff = git(repoRoot, [...args, "--binary", range, "--"]);
  const diff = utf8Prefix(fullDiff, maxDiffBytes);
  return { branch, baseCommit: input.baseCommit, branchHead: tip, changedFiles, diffStat, diff, truncated: diff.length < fullDiff.length };
}

function commitId(repoRoot: string, revision: string): string {
  return git(repoRoot, ["rev-parse", "--verify", "--end-of-options", `${revision}^{commit}`]).trim();
}

function changedPaths(repoRoot: string, ...revisions: string[]): string[] {
  // No rename collapsing: both the source and the destination participate in overlap checks.
  return zlist(git(repoRoot, ["diff", "--no-ext-diff", "--no-renames", "--ignore-submodules=none", "--name-only", "-z", ...revisions, "--"]));
}

function overlapsPath(a: string, b: string): boolean {
  return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}

function overlappingPaths(repoRoot: string, branchPaths: string[], dirty: string[]): string[] {
  const ignoreCase = git(repoRoot, ["config", "--type=bool", "--default=false", "--get", "core.ignorecase"]).trim() === "true";
  const key = (path: string) => {
    const normalized = process.platform === "darwin" ? path.normalize("NFC") : path;
    return ignoreCase ? normalized.toLowerCase() : normalized;
  };
  const names = new Set(branchPaths.map(key));
  const parents = new Set<string>();
  for (const path of names) for (let i = path.indexOf("/"); i !== -1; i = path.indexOf("/", i + 1))
    parents.add(path.slice(0, i));
  return [...new Set(dirty)].filter(path => {
    const name = key(path);
    if (names.has(name) || parents.has(name)) return true;
    for (let i = name.indexOf("/"); i !== -1; i = name.indexOf("/", i + 1))
      if (names.has(name.slice(0, i))) return true;
    return false;
  }).sort();
}

function gitPath(repoRoot: string, name: string): string {
  return resolve(repoRoot, git(repoRoot, ["rev-parse", "--git-path", name]).replace(/\n$/, ""));
}

function conflictsOrError(repoRoot: string, error: unknown): string[] {
  try {
    const conflicts = changedPaths(repoRoot, "--diff-filter=U");
    if (conflicts.length) return conflicts;
  } catch { /* keep the original failure */ }
  return [errorText(error)];
}

function dirtyStatus(repoRoot: string): boolean {
  return Boolean(git(repoRoot, ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignore-submodules=none"]));
}

function ownStash(repoRoot: string, marker: string): string | undefined {
  const entries = git(repoRoot, ["stash", "list", "-z", "--format=%H%x00%gs"]).split("\0");
  for (let i = 0; i + 1 < entries.length; i += 2)
    if (entries[i + 1]?.endsWith(`: ${marker}`)) return entries[i];
  return undefined;
}

function rollbackAfterFailedRestore(repoRoot: string, head: string, mergeCommit: string, conflicts: string[]) {
  if (head === mergeCommit) return;
  try {
    if (commitId(repoRoot, "HEAD") !== mergeCommit) throw new Error("HEAD changed during merge recovery");
    // A two-tree checkout carries unrelated index/worktree edits and refuses to overwrite a collision.
    git(repoRoot, ["read-tree", "-m", "-u", mergeCommit, head]);
  } catch (error) { conflicts.push(errorText(error)); }
  // Restore the branch pointer even if uncertain files or index entries could not be rolled back.
  try { git(repoRoot, ["update-ref", "HEAD", head, mergeCommit]); }
  catch (error) { conflicts.push(errorText(error)); }
}

export async function mergeWorkerBranch(input: Readonly<{
  repoRoot: string; branch: string; baseCommit: string; worktreePath?: string; gateCheck?: () => Promise<void>;
}>): Promise<MergeResult> {
  const repoRoot = repoTopLevel(existingDirectory(input.repoRoot));
  const branch = safeBranch(input.branch);
  commitId(repoRoot, input.baseCommit);
  if (input.gateCheck) {
    try { await input.gateCheck(); } catch { return { merged: false, conflicts: [], rollbackRef: null }; }
  }
  const head = commitId(repoRoot, "HEAD");
  const tip = commitId(repoRoot, `refs/heads/${branch}`);
  const unmerged = changedPaths(repoRoot, "--diff-filter=U");
  if (unmerged.length || ["MERGE_HEAD", "MERGE_AUTOSTASH", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge", "rebase-apply", "sequencer"]
    .some(name => stat(gitPath(repoRoot, name))))
    return { merged: false, conflicts: unmerged, rollbackRef: null, reason: "dirty_worktree" };
  const staged = changedPaths(repoRoot, "--cached", head);
  const dirty = [...staged, ...changedPaths(repoRoot),
    ...zlist(git(repoRoot, ["ls-files", "--others", "--exclude-standard", "-z"]))];
  // Ignored files aren't stashed. Both the merge and stash's reset to HEAD can overwrite them.
  const ignored = zlist(git(repoRoot, ["ls-files", "--others", "--ignored", "--exclude-standard", "--directory", "-z"]))
    .map(path => path.replace(/\/$/, ""));
  const bases = git(repoRoot, ["merge-base", "--all", head, tip]).trim().split("\n");
  const branchPaths = bases.flatMap(base => changedPaths(repoRoot, base, tip));
  const overlap = [...new Set([
    ...overlappingPaths(repoRoot, branchPaths, [...dirty, ...ignored]),
    ...overlappingPaths(repoRoot, staged, ignored),
  ])].sort();
  if (overlap.length) return { merged: false, conflicts: overlap, rollbackRef: null, reason: "dirty_worktree_overlap" };
  const worktreePath = input.worktreePath === undefined ? undefined : registeredWorker(repoRoot, input.worktreePath, branch);
  const id = `${Date.now()}-${slug(branch.slice("pios/".length))}-${randomUUID()}`;
  const rollbackRef = `refs/pios/rollback/${id}`;
  const recoveryRef = `refs/pios/stash-recovery/${id}`;
  const marker = `PiOS merge ${id}`;
  let stash: string | undefined;
  let mergeCommit = head;
  let outcome: MergeResult = { merged: false, conflicts: [], rollbackRef: null };
  try {
    if (dirty.length) {
      try { git(repoRoot, ["stash", "push", "--include-untracked", "--message", marker]); }
      finally {
        stash = ownStash(repoRoot, marker);
        if (stash) git(repoRoot, ["update-ref", recoveryRef, stash]);
      }
      if (!stash || commitId(repoRoot, `${stash}^1`) !== head || dirtyStatus(repoRoot))
        throw new Error("Could not safely stash all main worktree changes");
    }
    git(repoRoot, ["update-ref", rollbackRef, head]);
    try {
      git(repoRoot, [
        "-c", "user.name=PiOS Merge", "-c", "user.email=merge@pios.local", "-c", "commit.gpgsign=false",
        "-c", "rerere.enabled=false", "merge", "--no-ff", "--no-edit", "--no-autostash", "--no-overwrite-ignore", tip,
      ]);
      mergeCommit = commitId(repoRoot, "HEAD");
      outcome = { merged: true, mergeCommit, rollbackRef, changedFiles: changedPaths(repoRoot, head, mergeCommit), conflicts: [] };
    } catch (error) {
      const conflicts = conflictsOrError(repoRoot, error);
      try {
        if (stat(gitPath(repoRoot, "MERGE_HEAD"))) git(repoRoot, ["merge", "--abort"]);
        else rollbackAfterFailedRestore(repoRoot, head, mergeCommit, conflicts);
      } catch (abortError) { conflicts.push(errorText(abortError)); }
      outcome = { merged: false, conflicts, rollbackRef };
    }
  } catch (error) {
    outcome = { merged: false, conflicts: [errorText(error)], rollbackRef: null, reason: "stash_failed" };
  } finally {
    if (stash) {
      try {
        // Resolve only the stash created by this operation, not the mutable stash stack position.
        if (outcome.reason === "stash_failed" && dirtyStatus(repoRoot))
          throw new Error("Stash creation left local changes; original stash retained for recovery");
        git(repoRoot, ["-c", "rerere.enabled=false", "stash", "apply", "--index", stash]);
        try {
          if (commitId(repoRoot, "refs/stash") === stash) git(repoRoot, ["stash", "drop", "stash@{0}"]);
          git(repoRoot, ["update-ref", "-d", recoveryRef, stash]);
        } catch { /* successful restore; leave any remaining safety copy alone */ }
      } catch (error) {
        const conflicts = conflictsOrError(repoRoot, error);
        rollbackAfterFailedRestore(repoRoot, head, mergeCommit, conflicts);
        outcome = { merged: false, conflicts, rollbackRef: outcome.rollbackRef, reason: "stash_restore_conflict", recoveryRef };
      }
    }
  }
  if (outcome.merged && worktreePath) removeWorkerWorktree({ repoRoot, worktreePath, branch });
  return outcome;
}

export function rollbackBranchMerge(input: Readonly<{ repoRoot: string; rollbackRef: string; expectedHead?: string }>): RollbackResult {
  const repoRoot = repoTopLevel(existingDirectory(input.repoRoot));
  if (!/^refs\/pios\/rollback\/[A-Za-z0-9._-]+$/.test(input.rollbackRef)) throw new Error("Invalid rollback ref");
  const head = commitId(repoRoot, "HEAD"), target = commitId(repoRoot, input.rollbackRef);
  const [, firstParent, secondParent] = git(repoRoot, ["rev-list", "--parents", "-1", head]).trim().split(" ");
  if ((input.expectedHead !== undefined && head !== input.expectedHead) || firstParent !== target || !secondParent)
    throw new Error("merge_head_changed");
  if (dirtyStatus(repoRoot) || ["MERGE_HEAD", "MERGE_AUTOSTASH", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge", "rebase-apply", "sequencer"]
    .some(name => stat(gitPath(repoRoot, name)))) throw new Error("dirty_worktree");
  const ignored = zlist(git(repoRoot, ["ls-files", "--others", "--ignored", "--exclude-standard", "--directory", "-z"]))
    .map(path => path.replace(/\/$/, ""));
  if (overlappingPaths(repoRoot, changedPaths(repoRoot, head, target), ignored).length) throw new Error("dirty_worktree");
  // A two-tree checkout refuses collisions; the compare-and-swap never rewinds an intervening commit.
  git(repoRoot, ["read-tree", "-m", "-u", head, target]);
  try { git(repoRoot, ["update-ref", "HEAD", target, head]); }
  catch (error) {
    try { git(repoRoot, ["read-tree", "-m", "-u", target, head]); } catch { /* preserve concurrent edits */ }
    throw error;
  }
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

/** Inspect only the registered checkout. Disable index refresh, external diff helpers and text conversions. */
export function localWriteSnapshot(input: { repoRoot: string; worktreePath: string; branch?: string }) {
  const root = repoTopLevel(existingDirectory(input.repoRoot));
  const path = input.branch ? registeredWorker(root, input.worktreePath, input.branch) : existingDirectory(input.worktreePath);
  if ((!input.branch && path !== root) || repoTopLevel(path) !== path) throw Error("Unexpected checkout");
  const read = (...args: string[]) => git(path, ["-c", "core.fsmonitor=false", ...args]);
  const branch = read("symbolic-ref", "--short", "HEAD").trim();
  if (!branch || (input.branch && branch !== input.branch)) throw Error("Unexpected branch");
  const dirtyFiles = zlist(read("status", "--porcelain", "-z", "--untracked-files=all", "--no-renames", "--"))
    .map(row => row.slice(3));
  const diffStat = read("diff", "--no-ext-diff", "--no-textconv", "--stat", "HEAD", "--").trim();
  return { branch, dirtyFiles, diffStat };
}
