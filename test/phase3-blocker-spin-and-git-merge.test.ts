import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BlockerReportedError } from "../apps/desktop/gateway.ts";
import { createBridgeState, enforceReadOnlySpin, recordReadOnlyTools } from "../packages/pi-adapter/src/stream-bridge.ts";
import { RuntimeError } from "../packages/runtime/src/index.ts";
import {
  inspectWorkerBranch, isGitRepo, mergeWorkerBranch, partitionNonGitScopes, prepareWorkerBranch, rollbackBranchMerge,
} from "../packages/platform/src/index.ts";
import type { ApiTurn } from "../packages/runtime/src/index.ts";

function call(name: string, index: number, args: Record<string, unknown>): ApiTurn["calls"][number] {
  return { id: `call-${index}`, name, args };
}

function git(cwd: string, args: readonly string[]): string {
  return execFileSync("git", args, {
    cwd, encoding: "utf8", env: {
      PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: process.env.HOME ?? "/tmp",
      GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0", LC_ALL: "C",
    },
  }).trim();
}

test("blocker 控制异常携带完整求助信息且不会伪装成策略违规", () => {
  const error = new BlockerReportedError("scope_request", "需要读取接口目录", "packages/api");
  assert.equal(error.message, "blocker_scope_request");
  assert.equal(error.blockerKind, "scope_request");
  assert.equal(error.reason, "需要读取接口目录");
  assert.equal(error.requestedPath, "packages/api");
});

test("只读空转先提醒，提醒后达到硬阈值才终止；写入动作清零", () => {
  const state = createBridgeState();
  const reads = Array.from({ length: 64 }, (_, index) => call("read", index, { path: `src/${index}.ts` }));
  recordReadOnlyTools(state, reads.slice(0, 31));
  assert.equal(state.readOnlySteps, 31);
  assert.equal(state.reminderPending, false);
  recordReadOnlyTools(state, reads.slice(31, 32));
  assert.equal(state.readOnlySteps, 32);
  assert.equal(state.reminderPending, true);
  enforceReadOnlySpin(state);
  recordReadOnlyTools(state, reads.slice(32, 63));
  state.reminderCount = 1;
  enforceReadOnlySpin(state);
  recordReadOnlyTools(state, reads.slice(63));
  assert.equal(state.readOnlySteps, 64);
  assert.throws(() => enforceReadOnlySpin(state), (error: unknown) =>
    error instanceof RuntimeError && error.reason === "read_only_spin" && error.code === "conflict");
  recordReadOnlyTools(state, [call("workspace.write", 99, { path: "src/main.ts" })]);
  assert.equal(state.readOnlySteps, 0);
  assert.equal(state.repeatedReadOnly, 0);
  assert.equal(state.reminderCount, 0);
  enforceReadOnlySpin(state);

  const repeated = createBridgeState();
  const repeats = Array.from({ length: 5 }, (_, index) => call("ls", index, { path: "src" }));
  recordReadOnlyTools(repeated, repeats.slice(0, 2));
  assert.equal(repeated.reminderPending, false);
  recordReadOnlyTools(repeated, repeats.slice(2, 3));
  assert.equal(repeated.repeatedReadOnly, 3);
  assert.equal(repeated.reminderPending, true);
  repeated.reminderCount = 1;
  recordReadOnlyTools(repeated, repeats.slice(3, 4));
  enforceReadOnlySpin(repeated);
  recordReadOnlyTools(repeated, repeats.slice(4));
  assert.equal(repeated.repeatedReadOnly, 5);
  assert.throws(() => enforceReadOnlySpin(repeated), (error: unknown) =>
    error instanceof RuntimeError && error.reason === "read_only_spin" && error.code === "conflict");
});

test("本地 Git worktree 分支可审验、门禁拒合并、合并冲突可清理并回退", async t => {
  const root = mkdtempSync(join(tmpdir(), "pios-git-collab-"));
  const worktrees = mkdtempSync(join(tmpdir(), "pios-git-worktrees-"));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(worktrees, { recursive: true, force: true });
  });
  git(tmpdir(), ["init", "--", root]);
  git(root, ["config", "user.name", "PiOS Test"]);
  git(root, ["config", "user.email", "pios@example.invalid"]);
  writeFileSync(join(root, "README.md"), "base\n");
  git(root, ["add", "--", "README.md"]);
  git(root, ["commit", "-m", "base"]);
  assert.equal(isGitRepo(root), true);

  const first = prepareWorkerBranch({ repoRoot: root, missionId: "mission-1", taskId: "task-a", worktreeRoot: worktrees });
  const second = prepareWorkerBranch({ repoRoot: root, missionId: "mission-1", taskId: "task-b", worktreeRoot: worktrees });
  writeFileSync(join(first.worktreePath, "a.txt"), "A\n");
  writeFileSync(join(second.worktreePath, "b.txt"), "B\n");
  git(first.worktreePath, ["add", "--", "a.txt"]);
  git(first.worktreePath, ["commit", "-m", "A"]);
  git(second.worktreePath, ["add", "--", "b.txt"]);
  git(second.worktreePath, ["commit", "-m", "B"]);
  const inspected = inspectWorkerBranch({ repoRoot: root, branch: first.branch, baseCommit: first.baseCommit });
  assert.deepEqual(inspected.changedFiles, ["a.txt"]);
  assert.match(inspected.diff, /a\.txt/);
  const rejected = await mergeWorkerBranch({ repoRoot: root, branch: first.branch, baseCommit: first.baseCommit,
    gateCheck: async () => { throw new Error("gate failed"); } });
  assert.equal(rejected.merged, false);
  assert.equal(git(root, ["status", "--porcelain"]), "");
  const mergedA = await mergeWorkerBranch({ repoRoot: root, branch: first.branch, baseCommit: first.baseCommit, worktreePath: first.worktreePath,
    gateCheck: async () => {} });
  assert.equal(mergedA.merged, true);
  assert(mergedA.rollbackRef?.startsWith("refs/pios/rollback/") === true);
  const mergedB = await mergeWorkerBranch({ repoRoot: root, branch: second.branch, baseCommit: second.baseCommit, worktreePath: second.worktreePath,
    gateCheck: async () => {} });
  assert.equal(mergedB.merged, true);
  assert.equal(readFileSync(join(root, "a.txt"), "utf8"), "A\n");
  assert.equal(readFileSync(join(root, "b.txt"), "utf8"), "B\n");
  const rollback = rollbackBranchMerge({ repoRoot: root, rollbackRef: mergedB.rollbackRef! });
  assert.equal(rollback.rollbackRef, mergedB.rollbackRef);
  assert.equal(readFileSync(join(root, "a.txt"), "utf8"), "A\n");
  assert.throws(() => rollbackBranchMerge({ repoRoot: root, rollbackRef: "HEAD~1" }));
  assert.throws(() => rollbackBranchMerge({ repoRoot: root, rollbackRef: "refs/heads/main" }));

  const conflictA = prepareWorkerBranch({ repoRoot: root, missionId: "mission-2", taskId: "task-c", worktreeRoot: worktrees });
  const conflictB = prepareWorkerBranch({ repoRoot: root, missionId: "mission-2", taskId: "task-d", worktreeRoot: worktrees });
  writeFileSync(join(conflictA.worktreePath, "README.md"), "from C\n");
  writeFileSync(join(conflictB.worktreePath, "README.md"), "from D\n");
  for (const branch of [conflictA, conflictB]) {
    git(branch.worktreePath, ["add", "--", "README.md"]);
    git(branch.worktreePath, ["commit", "-m", branch.branch]);
  }
  assert.equal((await mergeWorkerBranch({ repoRoot: root, branch: conflictA.branch, baseCommit: conflictA.baseCommit,
    worktreePath: conflictA.worktreePath })).merged, true);
  const conflict = await mergeWorkerBranch({ repoRoot: root, branch: conflictB.branch, baseCommit: conflictB.baseCommit,
    worktreePath: conflictB.worktreePath });
  assert.equal(conflict.merged, false);
  assert(conflict.conflicts.some(file => file === "README.md"));
  assert.equal(git(root, ["status", "--porcelain"]), "");
  git(root, ["worktree", "remove", "--force", "--", conflictB.worktreePath]);

  assert.deepEqual(partitionNonGitScopes([
    { taskId: "one", paths: ["docs/a"] }, { taskId: "two", paths: ["docs/b"] },
  ]), { ok: true });
  const overlap = partitionNonGitScopes([
    { taskId: "one", paths: ["docs"] }, { taskId: "two", paths: ["docs/a"] },
  ]);
  assert.equal(overlap.ok, false);
  if (!overlap.ok) assert.equal(overlap.conflicts[0]?.pathB, "docs/a");
  assert.throws(() => partitionNonGitScopes([{ taskId: "bad", paths: ["../escape"] }]));
});
