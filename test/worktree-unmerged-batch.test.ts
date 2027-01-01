import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { MissionId, TaskId } from "@pios/contracts";
import { createPiWorkspaceConfig } from "@pios/pi-adapter";
import { acquireWriter, batchBranchHeads } from "@pios/platform";
import { createWorkerWorktrees, type WorktreeEntry } from "../apps/desktop/worker-worktree.ts";
import { fixture } from "./support.ts";

function repository(t: TestContext) {
  const f = fixture(t), repoRoot = join(f.testBase, "repo");
  mkdirSync(repoRoot);
  const git = (args: string[], input = "") => childProcess.execFileSync("git", args, {
    cwd: repoRoot, input, encoding: "utf8", stdio: "pipe",
    env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
  }).trim();
  git(["init", "--initial-branch=main"]);
  const tree = git(["mktree"]);
  const identity = "Fixture <test@example.invalid> 1700000000 +0000";
  const object = (parent = "") => git(["hash-object", "-w", "-t", "commit", "--stdin"],
    `tree ${tree}\n${parent}author ${identity}\ncommitter ${identity}\n\nfixture\n`);
  const base = object(), tip = object(`parent ${base}\n`);
  const branches = Array.from({ length: 15 }, (_, i) => `pios/task-${i}`);
  git(["update-ref", "--stdin"], branches.map((b, i) => `create refs/heads/${b} ${i % 2 ? tip : base}\n`).join(""));
  return { f, repoRoot, git, base, tip, branches };
}

test("分支头按请求去重，缺失保留 null；空请求跳过仓库，非法输入拒绝", t => {
  const { f, repoRoot, base, tip } = repository(t);
  assert.deepEqual(batchBranchHeads("", []), new Map());
  const names = ["pios/task-1", "pios/task-0", "pios/absent", "pios/task-1"];
  assert.deepEqual([...batchBranchHeads(repoRoot, names)], [[names[0], tip], [names[1], base], [names[2], null]]);
  assert.throws(() => batchBranchHeads(join(f.testBase, "missing"), names));
  // Stop Git discovery at this fixture instead of finding the enclosing development repo.
  writeFileSync(join(f.testBase, ".git"), "invalid Git metadata\n");
  assert.throws(() => batchBranchHeads(f.testBase, names));
  for (const bad of ["--help", "pios/*", "main", "pios/a\nb"]) {
    assert.throws(() => batchBranchHeads(repoRoot, [...names, bad]), /Invalid worker branch/);
  }
  const many = Array.from({ length: 200 }, (_, i) => `pios/missing-${i}`);
  assert.equal(batchBranchHeads(repoRoot, [...many, "pios/task-1"]).get("pios/task-1"), tip);
});

test("15 个分支仅一次定位与一次批查，不生成 diff；失联仓库与被删分支按原序阻塞", t => {
  const { f, repoRoot, git, base, branches } = repository(t);
  const writer = acquireWriter(f);
  try {
    const missionId = "mission" as MissionId;
    const id = (n: number) => `task-${n}` as TaskId;
    const entries: WorktreeEntry[] = branches.map((branch, i) => ({ taskId: id(i), missionId, repoRoot, branch,
      baseCommit: base, worktreePath: join(repoRoot, String(i)), merged: false, mergeCommit: null, rollbackRef: null }));
    const open = (rows: WorktreeEntry[]) => {
      mkdirSync(join(writer.root, "run"), { recursive: true });
      writeFileSync(join(writer.root, "run", "worktrees.json"), JSON.stringify(rows), { mode: 0o600 });
      return createWorkerWorktrees(writer.root, createPiWorkspaceConfig(writer));
    };
    const workers = open(entries);
    const spy = t.mock.method(childProcess, "execFileSync");
    syncBuiltinESMExports();
    try {
      assert.deepEqual(workers.unmergedTaskIds(missionId, new Set()), []);
      assert.equal(spy.mock.callCount(), 0);
      const start = performance.now();
      const pending = workers.unmergedTaskIds(missionId);
      const elapsed = performance.now() - start;
      t.diagnostic(`15 branches: ${elapsed.toFixed(1)} ms`);
      assert.deepEqual(pending, [1, 3, 5, 7, 9, 11, 13].map(id));
      assert(Object.isFrozen(pending));
      assert.deepEqual(spy.mock.calls.map(c => c.arguments[1]?.[0]), ["rev-parse", "for-each-ref"]);
      assert(elapsed < 500, `${elapsed} ms`);
    } finally { spy.mock.restore(); syncBuiltinESMExports(); }
    git(["update-ref", "-d", "refs/heads/pios/task-0"]);
    assert.deepEqual(workers.unmergedTaskIds(missionId, new Set([id(0), id(2)])), [id(0)]);
    const missing = join(f.testBase, "missing");
    const mixed = open([entries[0]!, { ...entries[2]!, repoRoot: missing }, entries[1]!,
      { ...entries[3]!, merged: true }, { ...entries[4]!, repoRoot: missing },
      { ...entries[5]!, missionId: "other" as MissionId }, entries[6]!]);
    assert.deepEqual(mixed.unmergedTaskIds(missionId), [0, 2, 1, 4].map(id));
    assert.deepEqual(mixed.unmergedTaskIds(missionId, new Set([id(1), id(3), id(5)])), [id(1)]);
  } finally { writer.close(); }
});
