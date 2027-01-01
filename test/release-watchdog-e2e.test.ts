import { DatabaseSync } from "node:sqlite";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync,
  renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { CURRENT_SCHEMA_VERSION, openCompany } from "@pios/company";
import { PRODUCT_MANIFEST as product, type MessageInput, type ReleaseDecisionRecord,
  type ReleaseHandbackRecord } from "@pios/contracts";
import { computeBundleDigest, readPrivateJson } from "@pios/platform";
import { createReleaseManager } from "../apps/desktop/release-manager.ts";
import { action, brief, chat, first, formation, pool, profile, start } from "./company-support.ts";
import { dataKey, repo } from "./support.ts";

const watchdog = join(repo, "apps/desktop/src-tauri/target/debug/pios_watchdog");
const hooks = new URL("../scripts/test-workspaces.mjs", import.meta.url).href;
const input = { clientId: "during-watchdog", content: "排空时提交" };
const fixtureFor = (testBase: string) => {
  const root = join(testBase, "store");
  return { testBase, root, env: { [dataKey]: root } };
};

function bundle(dir: string, fingerprint: string, script: string, buildId: string = product.buildId) {
  const contents = join(dir, "Contents"), runtime = join(contents, "Resources/runtime");
  mkdirSync(join(contents, "MacOS"), { recursive: true });
  mkdirSync(join(runtime, "apps/desktop"), { recursive: true });
  writeFileSync(join(contents, "Info.plist"), `<key>CFBundleIdentifier</key><string>${product.bundleId}</string>` +
    `<key>CFBundleExecutable</key><string>${product.desktopBin}</string>`);
  writeFileSync(join(contents, "MacOS", product.desktopBin), `#!/bin/sh\nset -eu\n${script}\n`, { mode: 0o700 });
  copyFileSync(process.execPath, join(runtime, "node"));
  // Homebrew Node links libnode relative to its executable; standalone Node has no sibling library.
  const lib = `libnode.${process.versions.modules}.dylib`;
  for (const file of [join(dirname(process.execPath), lib), join(dirname(process.execPath), "../lib", lib)]) {
    if (existsSync(file)) { copyFileSync(file, join(runtime, lib)); break; }
  }
  chmodSync(join(runtime, "node"), 0o700);
  writeFileSync(join(runtime, "apps/desktop/sidecar.ts"), `
    import { existsSync, writeFileSync } from 'node:fs';
    import { startReleaseProbeSidecar } from ${JSON.stringify(new URL("../apps/desktop/release-probe.ts", import.meta.url).href)};
    import { DatabaseSync } from 'node:sqlite';
    const fixture = JSON.parse(process.env.TEST_FIXTURE);
    // Sample committed state before the next event-loop turn dispatches offline work.
    const exec = DatabaseSync.prototype.exec;
    DatabaseSync.prototype.exec = function(sql) {
      const value = exec.call(this, sql);
      if (sql === 'COMMIT' && !existsSync('requeued') && this.prepare("SELECT 1 FROM sqlite_schema WHERE name='runs'").get()) {
        const row = this.prepare("SELECT state FROM runs WHERE id=?").get(process.env.TEST_RUN);
        if (row?.state === 'queued') writeFileSync('requeued', row.state);
      }
      return value;
    };
    const stop = () => process.exit(0);
    const service = await startReleaseProbeSidecar(process.env.PIOS_RELEASE_TRIAL_TX, fixture, stop, process.env.TEST_TARGET);
    const timer = setInterval(async () => {
      if (!existsSync('stop')) return;
      clearInterval(timer);
      await service.close();
      writeFileSync('closed', 'ok');
      stop();
    }, 40);
    setTimeout(() => process.exit(2), 90000).unref();
  `);
  writeFileSync(join(runtime, "release-manifest.json"), JSON.stringify({ version: 1, buildId,
    fingerprint, schemaVersion: CURRENT_SCHEMA_VERSION }));
}

// 这个分支在独立 Node 进程运行；Rust 启动前父进程必须已收到其退出状态。
async function oldSide(testBase: string, fail: boolean) {
  const fixture = fixtureFor(testBase), store = openCompany(fixture);
  try {
    store.initializeCompany({ executive: profile("总经理"), allowedModels: pool });
    function active(title: string) {
      const mission = store.openMission(chat(store, title).id, brief(title, [formation(title)]));
      const task = first(store.getMissionTree(mission.id).tasks), run = start(store, mission, task);
      store.markRecoveryTracking(run.id);
      return { mission, task, run };
    }
    const { mission, task, run } = active("写入一次"), file = join(testBase, "result.txt"), content = "已写入\n";
    const actionKey = `pi.write:${task.id}:1`;
    const effect = { actionKey, targetId: task.id, epoch: mission.epoch, resultRef: null, updatedAt: Date.now(),
      requestHash: createHash("sha256").update(JSON.stringify({ file, content })).digest("hex") };
    for (const state of ["planned", "sent"] as const) store.upsertEffectReceipt({ ...effect, state });
    writeFileSync(file, content, { flag: "wx" });
    const receipt = store.upsertEffectReceipt({ ...effect, state: "confirmed", resultRef: file });
    store.saveCheckpoint(run.id, { step: "文件已落盘", actionKey });
    const waiting = active("等待审批").run;
    const card = store.createApproval({ runId: waiting.id, kind: "tool", action, expiresAt: Date.now() + 3_600_000 });
    assert.equal(store.getRun(run.id).state, "running");
    assert.equal(store.getRun(waiting.id).state, "waiting_approval");
    const targetApp = join(testBase, "old.app");
    bundle(targetApp, "a".repeat(64), 'test -z "${PIOS_RELEASE_TRIAL_TX:-}"\nprintf restored > restored');
    const runtime = join(targetApp, "Contents/Resources/runtime");
    const shell = spawnSync(join(runtime, "node"), ["-e", "process.exit(0)"], { timeout: 5000 });
    assert.equal(shell.status, 0, shell.error?.message ?? shell.stderr.toString());
    const plan = { targetApp, stagePath: join(testBase, ".old.app.pios-stage-pending"), appPid: shell.pid,
      sidecarPid: process.pid, reason: "watchdog-e2e", autoResume: false };
    bundle(plan.stagePath, "b".repeat(64), 'printf %s "$PIOS_RELEASE_TRIAL_TX" > attempted\n' +
      'exec "$TEST_RUNTIME/node" --import "$TEST_HOOKS" "$TEST_RUNTIME/apps/desktop/sidecar.ts" 2>probe.err', fail ? 'incompatible-build' : product.buildId);
    let accept: ((value: MessageInput) => void) | null = null;
    const manager = createReleaseManager({ root: fixture.root, store, bundle: targetApp, offline: true,
      launcher: async () => {}, bridge: () => ({
        setBarrier(fn) { accept = fn; }, resumeAfterRelease() {},
        publish(state) {
          if (state.phase !== "draining") return;
          // txId 在预检后才分配；只重命名同级目录，不改包内容或已封存的记录。
          assert(state.txId);
          const slot = join(testBase, `.old.app.pios-stage-${state.txId}`);
          renameSync(plan.stagePath, slot); plan.stagePath = slot;
        },
        async drainActiveRuns() {
          assert(accept); accept(input);
          return { [run.id]: { sessionId: run.execSessionId, worktreePath: testBase } };
        },
      }) });
    const seal = await manager.beginRelease(plan);
    assert.equal(seal.expectedCheckpointCount, 2);
    assert.equal(seal.stageApp, plan.stagePath);
    assert.equal(store.db.prepare("SELECT count(*) n FROM inbox_messages WHERE client_id=?").get(input.clientId)?.n, 0);
    return { seal, plan, runId: run.id, waitId: waiting.id, cardId: card.id, file, content, receipt, stamp: statSync(file).mtimeMs };
  } finally { store.close(); }
}

async function waitFile(path: string) {
  for (let i = 0; i < 200 && !existsSync(path); i++) await delay(40);
  assert(existsSync(path), `未收到子进程标记 ${path}`);
}

async function exercise(testBase: string, fail: boolean) {
  const fixture = fixtureFor(testBase), dir = join(fixture.root, "update"), target = join(testBase, "old.app");
  assert(Buffer.byteLength(join(fixture.root, "ctl/ctl.sock")) < 100);
  const env = { ...fixture.env, HOME: testBase, TMPDIR: testBase, PIOS_OFFLINE: "1", NODE_DISABLE_COMPILE_CACHE: "1",
    TEST_FIXTURE: JSON.stringify(fixture), TEST_TARGET: target, TEST_HOOKS: hooks, TEST_RUNTIME: join(target, "Contents/Resources/runtime") };
  const old = spawnSync(process.execPath, ["--import", hooks, import.meta.filename, "--old-side", fail ? "fail" : "ok"],
    { cwd: testBase, env, encoding: "utf8", timeout: 30_000, killSignal: "SIGKILL" });
  assert.equal(old.status, 0, old.error?.message ?? old.stderr);
  const data: Awaited<ReturnType<typeof oldSide>> = JSON.parse(readFileSync(join(testBase, "old.json"), "utf8"));
  const { seal, plan, file, stamp, receipt } = data, { txId, oldBundleDigest, newBundleDigest } = seal;
  const path = join(dir, `sealed-${txId}.json`);
  assert.deepEqual(readPrivateJson(path), seal);
  assert.equal(old.pid, seal.oldSidecarPid);
  assert.deepEqual(readPrivateJson(join(dir, `queued-inputs-${txId}.json`)), [input]);
  assert.equal(computeBundleDigest(target), oldBundleDigest);
  assert.equal(computeBundleDigest(plan.stagePath), newBundleDigest);
  assert.notEqual(oldBundleDigest, newBundleDigest);
  // 只通过隔离目录的退出信号通知候选进程，不向已回收的 PID 或进程组发信号。
  const child = spawn(watchdog, ["--sealed", path], { cwd: testBase, env: { ...env, TEST_RUN: data.runId }, detached: true,
    stdio: ["ignore", "ignore", "pipe"], timeout: 80_000, killSignal: "SIGKILL" });
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", part => { stderr += part; });
  try {
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once("error", reject).once("close", resolve);
    });
    const log = join(testBase, "probe.err");
    assert.equal(code, fail ? 1 : 0, stderr + (existsSync(log) ? readFileSync(log, "utf8") : ""));
    assert.equal(readFileSync(join(testBase, "attempted"), "utf8"), txId);
    if (fail) {
      assert.match(stderr, /candidate_exited|trial_timeout/);
      assert.match(readFileSync(log, "utf8"), /Error: invalid_trial_lease/);
      await waitFile(join(testBase, "restored"));
    } else {
      // Inspect the live host before ordinary shutdown interrupts running tasks and recalls their cards.
      const live = new DatabaseSync(join(fixture.root, product.dbFileName), { readOnly: true, allowExtension: false });
      try {
        assert.equal(readFileSync(join(testBase, "requeued"), "utf8"), "queued");
        assert.equal(live.prepare("SELECT count(*) n FROM events WHERE kind='run.release_requeued' AND entity_id=?").get(data.runId)?.n, 1);
        assert.equal(live.prepare("SELECT count(*) n FROM inbox_messages WHERE client_id=?").get(input.clientId)?.n, 1);
        const effect = live.prepare(`SELECT action_key AS actionKey,target_id AS targetId,epoch,state,request_hash AS requestHash,
          result_ref AS resultRef,updated_at AS updatedAt FROM effect_receipt WHERE action_key=?`).get(receipt.actionKey);
        assert.deepEqual({ ...effect }, receipt);
        assert.equal(live.prepare("SELECT state FROM runs WHERE id=?").get(data.waitId)?.state, "waiting_approval");
        assert.equal(live.prepare("SELECT state FROM approvals WHERE id=?").get(data.cardId)?.state, "pending");
        assert.equal(live.prepare("SELECT count(*) n FROM incidents WHERE kind='restart_interrupted'").get()?.n, 0);
      } finally { live.close(); }
      writeFileSync(join(testBase, "stop"), "stop");
      await waitFile(join(testBase, "closed"));
    }
  } finally {
    if (!fail && !existsSync(join(testBase, "closed"))) {
      writeFileSync(join(testBase, "stop"), "stop");
    }
  }
  assert.equal(computeBundleDigest(target), fail ? oldBundleDigest : newBundleDigest);
  assert(!existsSync(plan.stagePath));
  const decision = readPrivateJson<ReleaseDecisionRecord>(join(dir, `decision-${txId}.json`));
  assert.equal(decision?.txId, txId);
  assert.equal(decision?.decidedBy, "watchdog");
  assert.equal(decision?.outcome, fail ? "rollback" : "committed");
  assert.equal(decision?.buildFingerprint, seal.newFingerprint);
  const journal = readPrivateJson<{ txId: string; phase: string }>(join(dir, "journal.json"));
  assert.equal(journal?.txId, txId);
  assert.equal(journal?.phase, fail ? "RolledBack" : "Resumed");
  assert(!existsSync(join(dir, "trial-lease.json")));
  const back = readPrivateJson<ReleaseHandbackRecord>(join(dir, `handback-${txId}.json`));
  if (!fail) {
    assert.equal(back, null);
    assert.deepEqual(readPrivateJson(join(dir, `queued-inputs-${txId}.json`)), []);
    assert.equal(readFileSync(file, "utf8"), data.content);
    assert.equal(statSync(file).mtimeMs, stamp);
    return;
  }
  const store = openCompany(fixture);
  try {
      assert.equal(back?.txId, txId);
      assert.equal(back?.outcome, "rolled_back");
      assert.equal(back?.authorizedFingerprint, seal.oldFingerprint);
      assert.equal(back?.quarantinedFingerprint, seal.newFingerprint);
      const manager = createReleaseManager({ root: fixture.root, store, bundle: target, offline: true,
        launcher: async () => {}, bridge: () => { throw Error("unexpected dispatch"); } });
      assert.equal(manager.startupRecover().replayedInputs, 1);
      assert.equal(manager.startupRecover().replayedInputs, 0);
      assert.equal(manager.getStatus().lastUpdate?.outcome, "rolled_back");
      assert.deepEqual(manager.getStatus().policy.quarantinedBuilds, [seal.newFingerprint]);
      const retryStage = join(testBase, ".old.app.pios-stage-retry");
      bundle(retryStage, seal.newFingerprint, "exit 0", "incompatible-build");
      assert.throws(() => manager.preflight({ ...plan, stagePath: retryStage }), /build_quarantined/);

    assert.equal(store.getRun(data.runId).state, "queued");
    assert.equal(store.db.prepare("SELECT count(*) n FROM events WHERE kind='run.release_requeued' AND entity_id=?").get(data.runId)?.n, 1);
    assert.equal(store.getRun(data.waitId).state, "waiting_approval");
    assert.equal(store.db.prepare("SELECT state FROM approvals WHERE id=?").get(data.cardId)?.state, "pending");
    assert.equal(store.db.prepare("SELECT count(*) n FROM inbox_messages WHERE client_id=?").get(input.clientId)?.n, 1);
    assert.equal(store.db.prepare("SELECT count(*) n FROM incidents WHERE kind='restart_interrupted'").get()?.n, 0);
    assert.deepEqual(readPrivateJson(join(dir, `queued-inputs-${txId}.json`)), []);
    assert.deepEqual(store.getEffectReceipt(receipt.actionKey), receipt);
    assert.equal(readFileSync(file, "utf8"), data.content);
    assert.equal(statSync(file).mtimeMs, stamp);
  } finally { store.close(); }
}

if (process.argv[2] === "--old-side") {
  const data = await oldSide(process.cwd(), process.argv[3] === "fail");
  writeFileSync("old.json", JSON.stringify(data), { flag: "wx" });
} else for (const fail of [false, true]) {
  test(`macOS watchdog × TS UDS：${fail ? "试启动失败后逆向交换并回交" : "双摘要交换、提交并恢复"}`,
    { skip: process.platform !== "darwin" }, async () => {
      assert(existsSync(watchdog), `缺少 ${watchdog}，请在主仓 apps/desktop/src-tauri 执行 cargo build --bin pios_watchdog --offline`);
      const base = join(repo, ".local");
      mkdirSync(base, { recursive: true, mode: 0o700 });
      const testBase = mkdtempSync(join(realpathSync.native(base), "wd-"));
      try { await exercise(testBase, fail); }
      finally { rmSync(testBase, { recursive: true, force: true }); }
    });
}
