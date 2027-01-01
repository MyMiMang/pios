import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { classifyToolEffectTier as tier, formatTierCUnknownEffectHint } from "@pios/company";
import { prepareWorkerBranch } from "@pios/platform";
import { RuntimeError } from "@pios/runtime";
import { toolDispatcher } from "../apps/desktop/tool-dispatch.ts";
import { pendingEffect, reconcileLocalWriteViaGit, reconciledKey } from "../apps/desktop/local-write-reconcile.ts";
import { createSupervisor } from "../apps/desktop/supervisor.ts";
import { createSelfHealController } from "../apps/desktop/self-heal.ts";
import { lab, poll } from "./tools-support.ts";

test("读、受控本地写、外发和无保护写入严格分级", () => {
  for (const name of ["pi.read", "pi.attachment.read", "artifact.read", "pi.mail.read", "host.screen", "mission.origin_read"])
    assert.equal(tier(name), "A");
  assert.equal(tier("pi.terminal", { action: "read" }), "A");
  for (const name of ["pi.patch", "pi.write", "pi.edit"]) {
    assert.equal(tier(name), "C");
    assert.equal(tier(name, { hasWorktree: true }), "B");
  }
  for (const command of ["npm run typecheck", "cargo test --offline", "npm run build", "node --test"]) {
    assert.equal(tier("pi.bash", { hasGitWorkspace: true, command }), "B");
    assert.equal(tier("pi.terminal", { hasWorktree: true, command, action: "start" }), "B");
  }
  for (const command of ["git push", "gh release", "npm publish", "npm test && curl", "cargo test\nwget x", "cargo publish",
    "ssh", "scp", "rsync", "rm -rf /", "npm run test; git push", "npm test $(echo x)"])
    assert.equal(tier("pi.bash", { command, hasWorktree: true }), "C");
  for (const name of ["pi.mail.send", "pi.host.input", "pi.desktop.input", "pi.browser.act", "browser.click", "browser.type",
    "host.input", "desktop.input", "pi.peer.ask", "pi.app.restart", "pi.mcp.call", "unknown"])
    assert.equal(tier(name, { hasWorktree: true }), "C");
  assert.doesNotMatch(formatTierCUnknownEffectHint(["pi.mail.send", "unknown"]), /pi\.|unknown|[{}]/);
});

async function setup(t: TestContext) {
  const { s, open, f } = await lab(t);
  s.setFullAccess(s.fullAccessState().rev, true);
  const h = open("本地核实", ["pi.patch", "pi.write", "pi.bash"]);
  const repoRoot = join(realpathSync(f.testBase), "repo");
  mkdirSync(repoRoot);
  const git = (args: string[], input = "") => execFileSync("git", args, { cwd: repoRoot, input, encoding: "utf8", stdio: "pipe" }).trim();
  git(["init", "--initial-branch=main"]);
  const tree = git(["mktree"]), identity = "Fixture <test@example.invalid> 1700000000 +0000";
  git(["update-ref", "HEAD", git(["hash-object", "-w", "-t", "commit", "--stdin"],
    `tree ${tree}\nauthor ${identity}\ncommitter ${identity}\n\nfixture\n`)]);
  const taskId = h.child.id, missionId = h.root.id;
  const checkout = { ...prepareWorkerBranch({ repoRoot, missionId, taskId, worktreeRoot: join(f.testBase, "trees") }),
    taskId, missionId, repoRoot, merged: false, mergeCommit: null, rollbackRef: null };
  const dispatch = toolDispatcher(s, h.active, () => {}, async () => assert.fail(), undefined, undefined, () => checkout);
  async function interrupt(path = "partial.txt") {
    await assert.rejects(dispatch({ ...h.ctx, toolWhitelist: [...h.ctx.toolWhitelist, "pi.patch"] }, { name: "pi.patch", description: "patch", inputSchema: {},
      authorization: () => ({ kind: "tool", action: { summary: "批量写", parameters: {} } }),
      async execute() {
        writeFileSync(join(checkout.worktreePath, "partial.txt"), "saved");
        throw new RuntimeError("patch_commit_unconfirmed", "unavailable");
      } }, { operations: [{ action: "create", path, content: "saved" }] }), /patch_commit_unconfirmed/);
    assert.equal(h.active.pending.size, 1);
  }
  return { ...h, s, checkout, interrupt };
}

test("全权限补丁部分写入后失败，真实 Git 核验、保存现场并自动重排，不转老板", async t => {
  const { s, active, run, child, root, interrupt, checkout } = await setup(t);
  await interrupt();
  const healed = createSelfHealController(s, () => {}, { backoffMs: [0] });
  const supervisor = createSupervisor(s, () => assert.fail("unexpected pause"), () => {}, { onRunFailed: healed.handleL1Failure });
  supervisor.fail(run, { live: active, error: new RuntimeError("patch_commit_unconfirmed") });
  const failed = s.getRun(run.id);
  assert.equal(failed.failureKey, reconciledKey);
  assert.equal(failed.checkpoint?.kind, "local_write_reconciled");
  assert.equal(failed.checkpoint.branch, checkout.branch);
  assert.deepEqual(JSON.parse(failed.checkpoint.dirtyFiles!), ["partial.txt"]);
  assert.equal(active.pending.size, 0);
  await poll(async () => s.getTask(child.id).state === "queued" ? true : undefined, 2000);
  assert.equal(s.getMission(root.id).controlState, "active");
  assert(!s.getMissionTree(root.id).incidents.some(i => i.escalatedTo === "owner"));
  const next = s.startRun({ kind: "task", taskId: child.id, expectedRev: child.rev, expectedEpoch: root.epoch });
  assert.match(healed.buildRetryBriefAddon(next) ?? "", /partial\.txt/);
});

test("同一真实在途写入在全权限关机恢复时不记未知外部动作", async t => {
  const { s, active, run, root, interrupt } = await setup(t);
  await interrupt();
  s.interruptForShutdown([{ runId: run.id, pending: [...active.pending] }]);
  assert.deepEqual(s.getRun(run.id).pendingUnknownEffects, []);
  assert.equal(s.getMission(root.id).controlState, "active");
  assert(!s.getMissionTree(root.id).incidents.some(i => i.escalatedTo === "owner"));
});

test("越界写与混合外发不得靠 Git 核销，仍暂停并交老板核实", async t => {
  const { s, active, run, root, interrupt, checkout } = await setup(t);
  await interrupt();
  assert.equal(pendingEffect("outside", "pi.write", { path: "../outside" }, () => checkout).tier, "C");
  active.pending.add("mail");
  active.effects!.set("mail", pendingEffect("mail", "pi.mail.send", {}, () => checkout));
  assert.equal(reconcileLocalWriteViaGit(active), null);
  createSupervisor(s, (id, epoch) => { s.pauseMission(id, epoch); }, () => {}).fail(run, { live: active, stalled: true });
  const tree = s.getMissionTree(root.id);
  assert.equal(tree.root.controlState, "pausing");
  const incident = tree.incidents.find(i => i.kind === "unknown_effects");
  assert.equal(incident?.escalatedTo, "owner");
  assert.match(String(incident?.detail.reason), /邮件/);
});
