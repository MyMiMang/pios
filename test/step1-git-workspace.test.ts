import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { createMissionWorkspaces } from "../apps/desktop/mission-workspaces.ts";
import { createWorkerWorktrees } from "../apps/desktop/worker-worktree.ts";
import type { DepartmentId, RoleVersion, Run } from "../packages/contracts/src/index.ts";
import { createPiWorkspaceConfig } from "../packages/pi-adapter/src/index.ts";
import { commitWorkerBranch, mergeWorkerBranch, prepareWorkerBranch, removeWorkerWorktree } from "../packages/platform/src/git-collab.ts";

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: cwd, LC_ALL: "C", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
  });
}

function put(root: string, path: string, contents: string, mode?: number): void {
  const target = join(root, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, contents, { mode });
}

function fixture(t: TestContext, files: Record<string, string> = {}) {
  const tmp = fileURLToPath(new URL("../.local/tmp", import.meta.url));
  mkdirSync(tmp, { recursive: true, mode: 0o700 });
  const base = mkdtempSync(join(tmp, "step1-git-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const repoRoot = join(base, "repo");
  mkdirSync(repoRoot);
  git(repoRoot, "init", "--initial-branch=main");
  git(repoRoot, "config", "user.name", "Git fixture");
  git(repoRoot, "config", "user.email", "fixture@example.invalid");
  for (const [path, contents] of Object.entries({ "worker.txt": "base\n", ...files })) put(repoRoot, path, contents);
  git(repoRoot, "add", "--force", "--all");
  git(repoRoot, "commit", "-m", "base");
  const worker = () => prepareWorkerBranch({ repoRoot, missionId: "mission", taskId: "task", worktreeRoot: join(base, "worktrees") });
  return { base, repoRoot, worker };
}

function snapshot(worktree: ReturnType<ReturnType<typeof fixture>["worker"]>) {
  return commitWorkerBranch({ ...worktree, message: "worker snapshot" });
}

for (const ignored of [false, true]) test(`依赖路径保护（忽略=${ignored}）：快照过滤显式暂存链接，清理不触碰主仓`, t => {
  const { repoRoot, worker, base } = fixture(t, {
    ".gitignore": ignored ? "node_modules\n" : "# no dependency ignores\n",
    "apps/[one]/index.js": "app\n", "packages/two/index.js": "package\n", "apps/kept/node_modules": "owned by Git\n",
    "packages/owned/node_modules/file": "owned directory\n", "apps/no-link/index.js": "app\n",
  });
  const slots = ["node_modules", "apps/[one]/node_modules", "packages/two/node_modules"];
  for (const slot of slots) put(repoRoot, `${slot}/dep.js`, `from ${slot}\n`);
  put(base, "external/dep.js", "not in repo\n");
  symlinkSync(join(base, "external"), join(repoRoot, "apps/no-link/node_modules"), "dir");
  // Git-owned slots must neither be replaced nor excluded wholesale.
  const worktree = worker();
  const { worktreePath } = worktree;
  for (const slot of slots) {
    assert.equal(lstatSync(join(worktreePath, slot)).isSymbolicLink(), true);
    assert.equal(readlinkSync(join(worktreePath, slot)), join(repoRoot, slot));
    assert.equal(readFileSync(join(worktreePath, slot, "dep.js"), "utf8"), `from ${slot}\n`);
    git(worktreePath, "add", "-f", "--", `:(literal)${slot}`);
  }
  assert.ok(git(worktreePath, "diff", "--cached", "--name-only").includes("node_modules"));
  assert.equal(snapshot(worktree).committed, false);
  assert.equal(git(worktreePath, "diff", "--cached", "--name-only"), "");
  assert.equal(readFileSync(join(worktreePath, "apps/kept/node_modules"), "utf8"), "owned by Git\n");
  assert.equal(existsSync(join(worktreePath, "apps/no-link/node_modules")), false);
  git(worktreePath, "add", "-f", "--", "node_modules");
  rmSync(join(worktreePath, "node_modules"));
  put(worktreePath, "packages/owned/node_modules/file", "legitimate tracked edit\n");
  put(worktreePath, "node_modules-notes.md", "keep\n");
  put(worktreePath, "tools/node_modules/fixture.txt", "outside linked slots\n");
  if (ignored) git(worktreePath, "add", "-f", "--", "tools/node_modules/fixture.txt");
  assert.deepEqual(snapshot(worktree).changedFiles, ["node_modules-notes.md", "packages/owned/node_modules/file", "tools/node_modules/fixture.txt"]);
  symlinkSync(join(repoRoot, "node_modules"), join(worktreePath, "node_modules"), "dir");
  const fake = join(base, "fake-worktree");
  mkdirSync(fake);
  symlinkSync(join(repoRoot, "node_modules"), join(fake, "node_modules"), "dir");
  assert.throws(() => removeWorkerWorktree({ repoRoot, worktreePath: fake, branch: worktree.branch }), /registered/);
  assert.equal(lstatSync(join(fake, "node_modules")).isSymbolicLink(), true);
  removeWorkerWorktree({ repoRoot, worktreePath, branch: worktree.branch, deleteBranch: true });
  assert.equal(existsSync(worktreePath), false);
  for (const slot of slots) assert.equal(readFileSync(join(repoRoot, slot, "dep.js"), "utf8"), `from ${slot}\n`);
  assert.equal(readFileSync(join(base, "external/dep.js"), "utf8"), "not in repo\n");
});

test("专员工位回退到所属小组；只读审查不暂存或提交工位内容", t => {
  const { base, repoRoot } = fixture(t);
  const writerRoot = join(base, "writer");
  const workspace = createPiWorkspaceConfig({ root: writerRoot });
  const missionWorkspaces = createMissionWorkspaces(writerRoot, workspace);
  const dept = "test-department" as DepartmentId;
  missionWorkspaces.bindForDepartment(dept, "开发组", repoRoot, true);
  const run = { id: "run", missionId: "mission", roleId: "role", target: { kind: "task", taskId: "task" } } as Run;
  const role: RoleVersion = {
    id: "version" as RoleVersion["id"], roleId: run.roleId, authoredBy: run.roleId, parentId: null, version: 1,
    createdAt: 0 as RoleVersion["createdAt"], kind: "specialist", title: "开发专员", responsibilities: [], persona: "测试",
    modelRoute: { provider: "test", model: "test", thinking: "medium", fast: false },
    skillRefs: [], toolCaps: ["pi.write"], workspaceTemplate: "test", hireReason: "test",
  };
  assert.ok(run.target.kind === "task");
  const service = createWorkerWorktrees(writerRoot, workspace, missionWorkspaces, roleId => {
    assert.equal(roleId, run.roleId);
    return dept;
  });
  const entry = service.prepareForRun(run, role);
  assert.ok(entry);
  assert.equal(entry.repoRoot, repoRoot);
  put(entry.worktreePath, "worker.txt", "unstaged\n");
  put(entry.worktreePath, "draft.txt", "staged\n");
  git(entry.worktreePath, "add", "draft.txt");
  const index = git(entry.worktreePath, "rev-parse", "--path-format=absolute", "--git-path", "index").trim();
  const indexBefore = readFileSync(index);
  const before = service.inspectTaskReadOnly(run.target.taskId);
  assert.deepEqual(before.changedFiles, []);
  assert.equal(before.branchHead, before.baseCommit);
  assert.equal(git(entry.worktreePath, "rev-parse", "HEAD").trim(), entry.baseCommit);
  assert.deepEqual(readFileSync(index), indexBefore);
  git(entry.worktreePath, "commit", "--allow-empty", "--only", "-m", "empty branch commit");
  const withCommit = service.inspectTaskReadOnly(run.target.taskId);
  assert.deepEqual(withCommit.changedFiles, []);
  assert.notEqual(withCommit.branchHead, withCommit.baseCommit);
  assert.equal(withCommit.branchHead, git(entry.worktreePath, "rev-parse", "HEAD").trim());
  assert.deepEqual(service.inspectTask(run.target.taskId).changedFiles, ["draft.txt", "worker.txt"]);
});

test("互不相交时 no-ff 合并后恢复混合脏树及原暂存态，不应用旧 stash", async t => {
  const { repoRoot, worker } = fixture(t, { "main.txt": "base\n", "old.txt": "rename me\n" });
  put(repoRoot, "old-stash.txt", "old stash only\n");
  git(repoRoot, "stash", "push", "--include-untracked", "-m", "old");
  const stashBefore = git(repoRoot, "stash", "list", "--format=%H");
  put(repoRoot, "node_modules/main.js", "live dependency\n");
  const branch = worker();
  put(branch.worktreePath, "worker.txt", "worker edit\n");
  const snapshotResult = snapshot(branch);
  git(repoRoot, "mv", "old.txt", "renamed.txt");
  put(repoRoot, "main.txt", "staged edit\n");
  git(repoRoot, "add", "main.txt");
  put(repoRoot, "main.txt", "later unstaged edit\n");
  put(repoRoot, "untracked.txt", "untracked payload\n");
  const status = git(repoRoot, "status", "--porcelain", "-z", "-uall");
  const staged = git(repoRoot, "diff", "--cached", "--binary");
  const unstaged = git(repoRoot, "diff", "--binary");
  const outcome = await mergeWorkerBranch({ repoRoot, ...branch });
  assert.equal(outcome.merged, true, JSON.stringify(outcome));
  assert.deepEqual(outcome.changedFiles, ["worker.txt"]);
  assert.deepEqual(git(repoRoot, "show", "-s", "--format=%P", "HEAD").trim().split(" "), [branch.baseCommit, snapshotResult.commit]);
  assert.equal(git(repoRoot, "status", "--porcelain", "-z", "-uall"), status);
  assert.equal(git(repoRoot, "diff", "--cached", "--binary"), staged);
  assert.equal(git(repoRoot, "diff", "--binary"), unstaged);
  assert.equal(git(repoRoot, "stash", "list", "--format=%H"), stashBefore);
  assert.equal(readFileSync(join(repoRoot, "untracked.txt"), "utf8"), "untracked payload\n");
  assert.equal(readFileSync(join(repoRoot, "node_modules/main.js"), "utf8"), "live dependency\n");
  assert.equal(existsSync(branch.worktreePath), false);
});

test("暂存重命名和未暂存、未跟踪、目录边界相交时，主仓与索引零改动", async t => {
  const { repoRoot, worker } = fixture(t, { "rename\nold.txt": "base rename\n", "pending.txt": "base pending\n", "removed.txt": "base removed\n" });
  const branch = worker();
  git(branch.worktreePath, "mv", "removed.txt", "untracked.txt");
  put(branch.worktreePath, "rename\nold.txt", "old path edited\n");
  put(branch.worktreePath, "rename-new.txt", "colliding destination\n");
  put(branch.worktreePath, "pending.txt", "other pending\n");
  put(branch.worktreePath, "dir/child.txt", "branch child\n");
  snapshot(branch);
  git(repoRoot, "mv", "rename\nold.txt", "rename-new.txt");
  put(repoRoot, "pending.txt", "unstaged\n");
  put(repoRoot, "untracked.txt", "user data\n");
  put(repoRoot, "dir", "user file at parent path\n");
  const status = git(repoRoot, "status", "--porcelain", "-z", "-uall");
  const refs = git(repoRoot, "show-ref");
  const index = git(repoRoot, "rev-parse", "--path-format=absolute", "--git-path", "index").trim();
  const indexBefore = readFileSync(index);
  assert.deepEqual(await mergeWorkerBranch({ repoRoot, ...branch }), {
    merged: false, conflicts: ["dir", "pending.txt", "rename\nold.txt", "rename-new.txt", "untracked.txt"],
    rollbackRef: null, reason: "dirty_worktree_overlap",
  });
  assert.deepEqual(readFileSync(index), indexBefore);
  assert.equal(git(repoRoot, "show-ref"), refs);
  assert.equal(git(repoRoot, "status", "--porcelain", "-z", "-uall"), status);
  assert.equal(readFileSync(join(repoRoot, "untracked.txt"), "utf8"), "user data\n");
  assert.ok(existsSync(branch.worktreePath));
});

test("恢复冲突回退本次合并，只保留可恢复的原 stash，不删除冲突文件或旧 stash", async t => {
  const { repoRoot, worker } = fixture(t);
  put(repoRoot, "prior.txt", "prior stash\n");
  git(repoRoot, "stash", "push", "-u", "-m", "prior");
  const prior = git(repoRoot, "rev-parse", "refs/stash").trim();
  const branch = worker();
  put(branch.worktreePath, "worker.txt", "merged change\n");
  snapshot(branch);
  put(repoRoot, "unsaved.txt", "original untracked\n");
  // A fixture hook introduces a colliding file after the overlap check and during the merge.
  put(repoRoot, ".git/hooks/post-merge", "#!/bin/sh\nprintf 'late local file\\n' > unsaved.txt\n", 0o700);
  const outcome = await mergeWorkerBranch({ repoRoot, ...branch });
  assert.equal(outcome.merged, false);
  assert.equal(outcome.reason, "stash_restore_conflict", JSON.stringify(outcome));
  assert.ok(outcome.rollbackRef && outcome.recoveryRef);
  assert.match(outcome.conflicts.join("\n"), /unsaved\.txt|untracked files/);
  assert.equal(git(repoRoot, "rev-parse", "HEAD").trim(), branch.baseCommit);
  assert.equal(git(repoRoot, "rev-parse", outcome.rollbackRef).trim(), branch.baseCommit);
  assert.equal(git(repoRoot, "show", `${outcome.recoveryRef}^3:unsaved.txt`), "original untracked\n");
  assert.ok(git(repoRoot, "stash", "list", "--format=%H").includes(prior));
  assert.equal(readFileSync(join(repoRoot, "worker.txt"), "utf8"), "base\n");
  assert.equal(readFileSync(join(repoRoot, "unsaved.txt"), "utf8"), "late local file\n");
  assert.ok(existsSync(branch.worktreePath));
});

test("合并不会覆盖 ignored 的主仓文件，也不会动用户原有 stash", async t => {
  const { repoRoot, worker } = fixture(t, { ".gitignore": "ignored.txt\n" });
  const branch = worker();
  put(branch.worktreePath, "ignored.txt", "worker edit\n");
  git(branch.worktreePath, "add", "-f", "ignored.txt");
  snapshot(branch);
  put(repoRoot, "ignored.txt", "ignored local data\n");
  put(repoRoot, "old-stash.txt", "prior stash\n");
  git(repoRoot, "stash", "push", "-u", "-m", "prior");
  const stashBefore = git(repoRoot, "stash", "list", "--format=%H");
  git(repoRoot, "config", "merge.autostash", "true");
  put(repoRoot, "untracked.txt", "current untracked data\n");
  const result = await mergeWorkerBranch({ repoRoot, ...branch });
  assert.equal(result.merged, false);
  assert.match(result.conflicts.join("\n"), /ignored\.txt/);
  assert.equal(git(repoRoot, "rev-parse", "HEAD").trim(), branch.baseCommit);
  assert.equal(readFileSync(join(repoRoot, "ignored.txt"), "utf8"), "ignored local data\n");
  assert.equal(readFileSync(join(repoRoot, "untracked.txt"), "utf8"), "current untracked data\n");
  assert.equal(git(repoRoot, "stash", "list", "--format=%H"), stashBefore);
});

test("暂存删除后在原路径放入忽略文件，合并不得 stash 覆盖本地内容", async t => {
  const { repoRoot, worker } = fixture(t, { ".gitignore": "private.txt\n", "private.txt": "tracked base\n" });
  const branch = worker();
  put(branch.worktreePath, "worker.txt", "branch edit\n");
  snapshot(branch);
  git(repoRoot, "rm", "--cached", "private.txt");
  put(repoRoot, "private.txt", "ignored replacement\n");
  const status = git(repoRoot, "status", "--porcelain", "--ignored");
  const refs = git(repoRoot, "show-ref");
  assert.deepEqual(await mergeWorkerBranch({ repoRoot, ...branch }), {
    merged: false, conflicts: ["private.txt"], rollbackRef: null, reason: "dirty_worktree_overlap",
  });
  assert.equal(git(repoRoot, "status", "--porcelain", "--ignored"), status);
  assert.equal(git(repoRoot, "show-ref"), refs);
  assert.equal(readFileSync(join(repoRoot, "private.txt"), "utf8"), "ignored replacement\n");
});

test("Git 内容冲突中止本次合并，finally 恢复主仓暂存和未跟踪文件", async t => {
  const { repoRoot, worker } = fixture(t, { "main.txt": "base\n" });
  const branch = worker();
  put(branch.worktreePath, "worker.txt", "worker commit\n");
  snapshot(branch);
  put(repoRoot, "worker.txt", "main commit\n");
  git(repoRoot, "commit", "-am", "main edit");
  const head = git(repoRoot, "rev-parse", "HEAD").trim();
  put(repoRoot, "main.txt", "stage me\n");
  git(repoRoot, "add", "main.txt");
  put(repoRoot, "untracked.txt", "preserve me\n");
  const originalStatus = git(repoRoot, "status", "--porcelain", "-z", "-uall");
  const result = await mergeWorkerBranch({ repoRoot, ...branch });
  assert.equal(result.merged, false);
  assert.deepEqual(result.conflicts, ["worker.txt"]);
  assert.ok(result.rollbackRef);
  assert.equal(git(repoRoot, "rev-parse", result.rollbackRef).trim(), head);
  assert.equal(git(repoRoot, "rev-parse", "HEAD").trim(), head);
  assert.equal(git(repoRoot, "status", "--porcelain", "-z", "-uall"), originalStatus);
  assert.equal(git(repoRoot, "show", ":main.txt"), "stage me\n");
  assert.equal(readFileSync(join(repoRoot, "untracked.txt"), "utf8"), "preserve me\n");
  assert.equal(git(repoRoot, "stash", "list"), "");
  assert.equal(existsSync(join(repoRoot, ".git/MERGE_HEAD")), false);
});
