import { createConnection } from "node:net";
import { statSync, renameSync } from "node:fs";
import { commandClient, readPrivateJson, writePrivateJsonAtomic } from "@pios/platform";
import { type MessageInput, type ReleaseTrialLease, type ReleaseTrialProbeReply, type ReleaseTrialCommitReply } from "@pios/contracts";
import { createReleaseBridge, createReleaseManager } from "../apps/desktop/release-manager.ts";
import { startReleaseProbeSidecar } from "../apps/desktop/release-probe.ts";

import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { commandProof } from "../packages/platform/src/business.ts";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { openCompany, openCompanyWithWriter } from "@pios/company";
import { BUSINESS_PATH, PRODUCT_MANIFEST, type PrivateBootstrap } from "@pios/contracts";
import { acquireWriter, companyFile, computeBundleDigest, computeBundleDigestFromEntries } from "@pios/platform";
import { action, binding, brief, chat, first, formation, omitSixteenth, pool, profile, start } from "./company-support.ts";
import { fixture as makeFixture } from "./support.ts";

test("V4 包摘要：磁盘和内存共同匹配固定 UTF-8 黄金向量，拒绝符号链接", t => {
  const dir = join(makeFixture(t).testBase, "bundle");
  mkdirSync(join(dir, "资料"), { recursive: true });
  const input = [["🚀", "v4"], ["资料/说明.txt", "派司🌊\n"], ["a", ""]] as const;
  const entries = input.map(([relPath, text]) => ({ relPath, bytes: Buffer.from(text, "utf8") }));
  for (const { relPath, bytes } of entries) writeFileSync(join(dir, relPath), bytes);
  const hex = "c8930f66a8bf38fbb64a8385c3b54e44eadf2599d8d2e6f364ca654689aa8027";
  t.diagnostic(JSON.stringify({ input, hex }));
  assert.equal(computeBundleDigestFromEntries(entries), hex);
  assert.equal(computeBundleDigest(dir), hex);
  symlinkSync("a", join(dir, "link"));
  assert.throws(() => computeBundleDigest(dir), /Unsafe bundle entry/);
});

test("V4 试开库：同版只读通过，缺库、未迁移和旧版拒绝且不写库", t => {
  for (const mode of ["missing", "empty", "previous", "current"] as const) {
    const fixture = makeFixture(t);
    if (mode === "current" || mode === "previous") {
      const store = openCompany(fixture);
      try { if (mode === "previous") omitSixteenth(store.db); } finally { store.close(); }
    }
    const writer = acquireWriter(fixture);
    try {
      const path = join(writer.root, PRODUCT_MANIFEST.dbFileName);
      if (mode === "empty") companyFile(writer);
      // SQLite 只读打开 WAL 库也可能创建空 WAL；比较主库存在性、内容及所有日志字节。
      const snapshot = () => ({ main: existsSync(path) ? readFileSync(path) : null,
        logs: [path + "-wal", path + "-journal"].map(file => existsSync(file) ? readFileSync(file) : Buffer.alloc(0)) });
      const before = snapshot();
      const trial = () => openCompanyWithWriter(writer, { allowMigration: false });
      if (mode === "current") {
        const handle = trial();
        try { assert.equal(handle.instanceId, writer.info.instanceId); } finally { handle.close(); }
      } else assert.throws(trial, { code: "conflict", message: "schema_mismatch" });
      assert.deepEqual(snapshot(), before, mode);
    } finally { writer.close(); }
  }
});

export function seedRelease(t: TestContext) {
  const fixture = makeFixture(t);
  assert(Buffer.byteLength(join(fixture.root, "ctl", "ctl.sock")) < 100);
  const store = openCompany(fixture);
  t.after(() => store.close());
  store.initializeCompany({ executive: profile("总经理"), allowedModels: pool });
  function mission(title: string) {
    return store.openMission(chat(store, title).id, brief(title, [formation(title)]));
  }
  const root = mission("本地写入");
  const task = first(store.getMissionTree(root.id).tasks);
  const run = start(store, root, task);
  store.markRecoveryTracking(run.id);
  const file = join(fixture.testBase, "result.txt"), content = "只写一次\n";
  const actionKey = `pi.write:${task.id}:1`;
  const effect = { actionKey, targetId: task.id, epoch: root.epoch, resultRef: null,
    requestHash: createHash("sha256").update(JSON.stringify({ file, content })).digest("hex"), updatedAt: Date.now() };
  store.upsertEffectReceipt({ ...effect, state: "planned" });
  store.upsertEffectReceipt({ ...effect, state: "sent" });
  writeFileSync(file, content, { flag: "wx" });
  assert.equal(readFileSync(file, "utf8"), content);
  const receipt = store.upsertEffectReceipt({ ...effect, state: "confirmed", resultRef: file });
  store.saveCheckpoint(run.id, { step: "本地写入完成", actionKey });
  const waiting = mission("待审批");
  const waitTask = first(store.getMissionTree(waiting.id).tasks);
  const waitRun = start(store, waiting, waitTask);
  store.markRecoveryTracking(waitRun.id);
  const card = store.createApproval({ runId: waitRun.id, kind: "tool", action, expiresAt: Date.now() + 3_600_000 });
  const third = mission("保持暂停");
  const pause = store.pauseMission(third.id, third.epoch).mission;
  assert.equal(pause.controlState, "paused");
  assert.equal(store.getRun(run.id).state, "running");
  assert.equal(store.getRun(waitRun.id).state, "waiting_approval");
  return { fixture, store, root, task, run, file, content, actionKey, receipt, waiting, waitTask, waitRun, card, pause };
}

import { CURRENT_SCHEMA_VERSION } from "@pios/company";
function bundle(dir: string, fingerprint: string, schemaVersion = CURRENT_SCHEMA_VERSION) {
  const contents = join(dir, "Contents"), runtime = join(contents, "Resources", "runtime");
  mkdirSync(join(contents, "MacOS"), { recursive: true });
  mkdirSync(join(runtime, "apps", "desktop"), { recursive: true });
  writeFileSync(join(contents, "Info.plist"), `<key>CFBundleIdentifier</key><string>${PRODUCT_MANIFEST.bundleId}</string>` +
    `<key>CFBundleExecutable</key><string>${PRODUCT_MANIFEST.desktopBin}</string>`);
  writeFileSync(join(contents, "MacOS", PRODUCT_MANIFEST.desktopBin), "fixture", { mode: 0o700 });
  writeFileSync(join(runtime, "apps", "desktop", "sidecar.ts"), "offline");
  writeFileSync(join(runtime, "release-manifest.json"), JSON.stringify({ version: 1, buildId: PRODUCT_MANIFEST.buildId, fingerprint, schemaVersion }));
  return dir;
}
function setup(t: TestContext, fail = false) {
  const data = seedRelease(t), { store, fixture } = data;
  const targetApp = bundle(join(fixture.testBase, "old.app"), "a".repeat(64));
  const stagePath = bundle(join(fixture.testBase, "next.app"), "b".repeat(64));
  const plan = { appPid: 101, sidecarPid: 102, targetApp, stagePath, reason: "test", autoResume: false };
  let accept: ((input: MessageInput) => void) | null = null;
  const phases: string[] = [];
  const manager = createReleaseManager({ root: fixture.root, store, bundle: targetApp, offline: true,
    launcher: async () => { if (fail) throw Error("launch failed"); }, bridge: () => ({
      setBarrier(fn) { accept = fn; }, publish(state) { phases.push(state.phase); },
      async drainActiveRuns() {
        assert(accept);
        accept({ clientId: "during-release", content: "排空期间的新输入" });
        return { [data.run.id]: { sessionId: data.run.execSessionId, worktreePath: fixture.testBase } };
      }, resumeAfterRelease() { assert.equal(accept, null); },
    }) });
  return { ...data, manager, plan, phases, dir: join(fixture.root, "update") };
}
async function sealedFixture(t: TestContext) {
  const data = setup(t), { store, dir, plan, manager, phases } = data;
  const seal = await manager.beginRelease(plan), { txId } = seal;
  assert.equal(seal.expectedCheckpointCount, 2);
  assert.deepEqual(phases, ["draining", "restarting"]);
  assert.equal(seal.schemaVersion, CURRENT_SCHEMA_VERSION);
  assert.equal(seal.bundleDigestFormat, "pios-bundle-sha256-v1");
  assert.deepEqual(readPrivateJson(join(dir, `sealed-${txId}.json`)), seal);
  for (const name of ["journal.json", "trial-lease.json", `decision-${txId}.json`]) assert(!existsSync(join(dir, name)));
  assert.equal(store.getMission(data.pause.id).controlState, "paused");
  assert.equal(store.db.prepare("SELECT count(*) n FROM incidents WHERE kind='restart_interrupted'").get()?.n, 0);
  store.close();
  return { ...data, seal, txId };
}
function socket<T>(root: string, command: object, badToken = false) {
  const meta = readPrivateJson<{ socket: string; token: string }>(join(root, "ctl", "ctl.json"))!;
  return new Promise<{ok: boolean; value: T; code?: string}>((resolve, reject) => {
    const client = createConnection(meta.socket, () => client.write(JSON.stringify({ command, token: badToken ? "0".repeat(64) : meta.token }) + "\n"));
    let raw = "";
    client.setTimeout(8000, () => client.destroy(Error("socket timeout")));
    client.setEncoding("utf8").on("data", part => { raw += part; }).on("error", reject).on("end", () => {
      try { resolve(JSON.parse(raw)); } catch (err) { reject(err); }
    });
  });
}
async function bindWitness(boot: PrivateBootstrap, port: number | string) {
  const origin = PRODUCT_MANIFEST.desktopOrigin, nonce = randomBytes(32).toString("hex"), stamp = String(Date.now());
  const body = Buffer.from(JSON.stringify({ kind: "internal.host_witness.bind", port }));
  const res = await fetch(`http://${PRODUCT_MANIFEST.host}:${boot.port}${BUSINESS_PATH}`, {
    method: "POST", body, signal: AbortSignal.timeout(3000), headers: {
      Origin: origin, "Content-Type": "application/json", "X-Pios-Challenge": nonce, "X-Pios-Time": stamp,
      Authorization: "Pios-HMAC " + commandProof(boot, "command", origin, nonce, stamp, body),
    },
  });
  const raw = Buffer.from(await res.arrayBuffer());
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("x-pios-proof"), commandProof(boot, "result", origin, nonce, stamp, raw, res.status));
  return JSON.parse(raw.toString());
}
async function trial(t: TestContext, ttl = 60_000, stop?: () => void) {
  const data = await sealedFixture(t), { fixture, txId, seal, dir, plan } = data;
  const { root } = fixture, challenge = "challenge-" + txId;
  const lease: ReleaseTrialLease = { version: 1, txId, challenge, swapBundle: true, expectedBuild: seal.newBuild,
    expectedFingerprint: seal.newFingerprint, oldBuild: seal.oldBuild, oldFingerprint: seal.oldFingerprint,
    previousBootId: seal.previousBootId, expectedInstanceId: seal.expectedInstanceId, expectedCheckpointCount: 2,
    sealedManifestHash: seal.sealedManifestHash, deadline: Date.now() + ttl, createdAt: Date.now() };
  writePrivateJsonAtomic(join(dir, "trial-lease.json"), lease);
  renameSync(plan.targetApp, join(fixture.testBase, "slot")); renameSync(plan.stagePath, plan.targetApp);
  const lock = join(root, PRODUCT_MANIFEST.lockFile), original = readFileSync(lock);
  writePrivateJsonAtomic(join(dir, "trial-lease.json"), { ...lease, expectedSchemaVersion: CURRENT_SCHEMA_VERSION + 1 });
  await assert.rejects(startReleaseProbeSidecar(txId, fixture, undefined, plan.targetApp), /invalid_trial_lease/);
  writePrivateJsonAtomic(join(dir, "trial-lease.json"), { ...lease, expectedSchemaVersion: CURRENT_SCHEMA_VERSION });
  const service = await startReleaseProbeSidecar(txId, fixture, stop, plan.targetApp);
  t.after(() => service.close());
  const call = <T>(name: string) => socket<T>(root, { kind: "internal.release." + name, txId, challenge });
  assert.deepEqual(readFileSync(lock), original);
  const probe = await call<ReleaseTrialProbeReply>("probe");
  assert(probe.ok); assert.equal(probe.value.challengeEcho, challenge);
  assert.equal(probe.value.recoveryPlan.find(i => i.runId === data.run.id)?.confirmedEffects, 1);
  assert.equal(probe.value.recoveryPlan.find(i => i.runId === data.waitRun.id)?.pendingApprovals, 1);
  assert.equal((await socket(root, { kind: "company.snapshot" })).code, "denied");
  assert.equal((await socket(root, { kind: "internal.release.prepare", challenge: "wrong", txId })).code, "denied");
  assert.equal((await socket(root, { kind: "internal.release.prepare", challenge, txId }, true)).code, "unauthorized");
  assert.deepEqual(readFileSync(lock), original);
  const before = readFileSync(join(root, PRODUCT_MANIFEST.dbFileName));
  assert((await call("prepare")).ok);
  assert.throws(() => acquireWriter(fixture), /Writer unavailable/);
  assert.deepEqual(readFileSync(join(root, PRODUCT_MANIFEST.dbFileName)), before);
  return { ...data, service, call, bootId: probe.value.bootId };
}
test("V4.1 试启动独占准备，仅有效决定可提交；原 IPC 切换、排队重放和恢复幂等", { skip: process.platform === "win32" }, async t => {
  const { dir, txId, service, call, bootId, seal, fixture, file, receipt, actionKey } = await trial(t);
  const business = commandClient(service.bootstrap);
  const boot = service.bootstrap, port = boot.port === 41234 ? 41235 : 41234;
  for (const invalid of [0, 65536, 2.5, String(port), boot.port, first(PRODUCT_MANIFEST.forbiddenLegacyPorts)])
    assert.deepEqual(await bindWitness(boot, invalid), { ok: false, code: "bad_request" });
  assert.deepEqual(await bindWitness(boot, port), { ok: true });
  assert.deepEqual(await bindWitness(boot, port), { ok: false, code: "conflict" });
  assert.deepEqual(await business({ kind: "system.lifecycle.status" }), { ok: false, code: "ipc_restarting", retryAfterMs: 300 });
  assert.equal((await call("commit")).code, "denied");
  const decision = { version: 1, txId, outcome: "committed", decidedBy: "watchdog", bootId, reason: "ok",
    buildId: seal.newBuild, buildFingerprint: seal.newFingerprint, decidedAt: Date.now() };
  const path = join(dir, `decision-${txId}.json`);
  for (const bad of [{ decidedBy: "other" }, { txId: "different" }, { buildFingerprint: seal.oldFingerprint }, { bootId: "wrong" }]) {
    writePrivateJsonAtomic(path, { ...decision, ...bad }); assert.equal((await call("commit")).code, "denied");
  }
  const stamp = statSync(file).mtimeMs;
  writePrivateJsonAtomic(path, decision);
  const reply = await call<ReleaseTrialCommitReply>("commit");
  assert.deepEqual(reply.value, { ok: true, txId, bootId, resumedMissions: 2, preservedApprovals: 1, replayedInputs: 1 });
  assert.deepEqual(await bindWitness(boot, port), { ok: false, code: "conflict" });
  const state = await business({ kind: "system.lifecycle.status" });
  assert(state.ok); assert.equal(state.value.lastUpdate?.outcome, "committed");
  assert.equal(readPrivateJson<{bootId:string}>(join(fixture.root, "ctl", "ctl.json"))?.bootId, bootId);
  const page = await business({ kind: "stream.after", cursor: 0 });
  assert(page.ok && page.value.bootId === bootId && page.value.frames.some(f => f.kind === "system.lifecycle" && f.lifecycle.phase === "recovered"));
  await service.close();
  const s = openCompany(fixture);
  try {
    assert(s.resumeFromReleaseSeal(txId, "committed").alreadyApplied);
    assert.deepEqual(s.getEffectReceipt(actionKey), receipt); assert.equal(statSync(file).mtimeMs, stamp);
    assert.equal(s.db.prepare("SELECT count(*) n FROM inbox_messages WHERE client_id='during-release'").get()?.n, 1);
  } finally { s.close(); }
});
test("V4.1 abort 释放 prepare 写锁", { skip: process.platform === "win32" }, async t => {
  const { call, fixture } = await trial(t);
  assert((await call("abort")).ok); acquireWriter(fixture).close();
});
test("V4.1 回交恢复，保留原审批、暂停状态、隔离坏构建", async t => {
  const { seal, fixture, dir, txId, plan, run, waitRun, pause, card } = await sealedFixture(t);
  const store = openCompany(fixture);
  try {
    const manager = createReleaseManager({ root: fixture.root, store, bundle: plan.targetApp, offline: true,
      launcher: async () => {}, bridge: () => { throw Error("no dispatch before recovery"); } });
    assert.throws(manager.startupRecover, /decision_required/);
    writePrivateJsonAtomic(join(dir, `handback-${txId}.json`), { version: 1, txId, outcome: "rolled_back", reason: "test",
      authorizedBuild: seal.oldBuild, authorizedFingerprint: seal.oldFingerprint, failedBuild: seal.newBuild,
      failedFingerprint: seal.newFingerprint, quarantinedFingerprint: seal.newFingerprint, createdAt: Date.now() });
    assert.equal(manager.startupRecover().replayedInputs, 1);
    assert.equal(manager.startupRecover().replayedInputs, 0);
    assert.equal(manager.getStatus().lastUpdate?.outcome, "rolled_back");
    assert.throws(() => manager.preflight(plan), /build_quarantined/);
    assert.equal(store.getRun(run.id).state, "queued"); assert.equal(store.getRun(waitRun.id).state, "waiting_approval");
    assert.equal(store.db.prepare("SELECT state FROM approvals WHERE id=?").get(card.id)?.state, "pending");
    assert.equal(store.db.prepare("SELECT count(*) n FROM incidents WHERE kind='restart_interrupted'").get()?.n, 0);
    assert.equal(store.getMission(pause.id).controlState, "paused");
    store.respondApproval({ ...binding(card), decision: "approve" });
    assert.equal(store.requeueReleaseRuns([waitRun.id]), 1);
    store.dispatchRun(waitRun.id);
    const fresh = store.createApproval({ runId: waitRun.id, kind: "tool", action, expiresAt: Date.now() + 60_000 });
    assert.notEqual(fresh.id, card.id); assert.equal(fresh.state, "pending");
  } finally { store.close(); }
});
test("V4.1 不同 schema 不排空；启动器失败撤销封存", async t => {
  const { manager, plan, phases, store, run } = setup(t, true);
  bundle(plan.stagePath, "b".repeat(64), CURRENT_SCHEMA_VERSION + 1);
  await assert.rejects(manager.beginRelease(plan), /schema_migration_unsupported/); assert.deepEqual(phases, []);
  bundle(plan.stagePath, "b".repeat(64));
  await assert.rejects(manager.beginRelease(plan), /launch failed/);
  assert.equal(store.getRun(run.id).state, "queued"); assert.equal(manager.getStatus().lastUpdate?.outcome, "aborted");
  assert.equal(store.db.prepare("SELECT count(*) n FROM inbox_messages WHERE client_id='during-release'").get()?.n, 1);
});

test("V4.1 未知副作用拒绝封存，未生成半份检查点", async t => {
  const { store, task, receipt, manager, plan } = setup(t);
  const next = { ...receipt, actionKey: "uncertain", targetId: task.id, resultRef: null, updatedAt: Date.now() };
  for (const state of ["planned", "sent", "unknown"] as const) store.upsertEffectReceipt({ ...next, state });
  await assert.rejects(manager.beginRelease(plan), /unknown_effects/);
  assert.deepEqual(store.pendingReleaseIds(), []);
  assert.equal(store.db.prepare("SELECT COUNT(*) n FROM progress").get()?.n, 0);
  assert.equal(manager.getStatus().expectedRestart, false);
});

test("V4.1 账本恢复后历史写入前崩溃，重新打开按原事务补齐一次", async t => {
  const { fixture, dir, txId, seal, plan, waitRun, card } = await sealedFixture(t);
  writePrivateJsonAtomic(join(dir, `handback-${txId}.json`), { version: 1, txId, outcome: "rolled_back", reason: "test",
    authorizedBuild: seal.oldBuild, authorizedFingerprint: seal.oldFingerprint, failedBuild: seal.newBuild,
    failedFingerprint: seal.newFingerprint, quarantinedFingerprint: seal.newFingerprint, createdAt: Date.now() });
  const before = openCompany(fixture);
  try { assert(!before.resumeFromReleaseSeal(txId, "restored").alreadyApplied); } finally { before.close(); }
  const store = openCompany(fixture);
  try {
    const manager = createReleaseManager({ root: fixture.root, store, bundle: plan.targetApp, offline: true,
      bridge: () => { throw Error("no dispatch"); } });
    assert.equal(manager.startupRecover().replayedInputs, 1);
    assert.equal(manager.startupRecover().replayedInputs, 0);
    assert.equal(manager.getStatus().recentUpdates.length, 1);
    assert.equal(store.getRun(waitRun.id).state, "waiting_approval");
    assert.equal(store.db.prepare("SELECT state FROM approvals WHERE id=?").get(card.id)?.state, "pending");
    assert.equal(store.db.prepare("SELECT count(*) n FROM incidents WHERE kind='restart_interrupted'").get()?.n, 0);
  } finally { store.close(); }
});

test("V4.1 排空桥等待在途动作结算及执行器退出，启动失败后原任务重新入队", async t => {
  const { store, run, waitRun, fixture, plan } = setup(t);
  const pending = new Set(["local-write"]), controller = new AbortController();
  let exited = false, blocked = false, resumed = false;
  const ended = new Promise<void>(resolve => controller.signal.addEventListener("abort", () => {
    setImmediate(() => { exited = true; resolve(); });
  }));
  const live = new Map([[run.execSessionId, { run, controller, pending, ended }]]);
  const bridge = createReleaseBridge(store, live, () => fixture.testBase, {
    setBarrier(fn) { blocked = !!fn; }, publish() {}, resumeAfterRelease() { resumed = true; },
  });
  let launched = false;
  const manager = createReleaseManager({ root: fixture.root, store, bundle: plan.targetApp, offline: true,
    bridge: () => bridge, launcher: async seal => {
      assert(blocked && exited); assert.equal(seal.expectedCheckpointCount, 2);
      launched = true; throw Error("unavailable watchdog");
    } });
  const release = manager.beginRelease(plan);
  assert(blocked && !controller.signal.aborted); pending.clear();
  await assert.rejects(release, /unavailable watchdog/);
  assert(launched && resumed && !blocked);
  assert.equal(store.getRun(run.id).state, "queued");
  assert.equal(store.getRun(waitRun.id).state, "waiting_approval");
});

test("试启动准备后 watchdog 失联，租约到期自动释放写锁且保留封印", { skip: process.platform === "win32", timeout: 8000 }, async t => {
  const stopped = Promise.withResolvers<void>();
  const { fixture, txId, service } = await trial(t, 2000, stopped.resolve);
  await stopped.promise;
  await service.close();
  const store = openCompany(fixture);
  try { assert.deepEqual(store.pendingReleaseIds(), [txId]); } finally { store.close(); }
});

test("封存期间拒绝审批变更，但持久收件箱仍可幂等接收", async t => {
  const { manager, plan, store, card } = setup(t);
  const { txId } = await manager.beginRelease(plan);
  assert.throws(() => store.respondApproval({ ...binding(card), decision: "approve" }), /release_already_sealed/);
  const input = { clientId: "sealed-inbox", content: "重启后处理" };
  assert(store.acceptMessage(input).queued);
  assert(!store.acceptMessage(input).queued);
  assert.equal(store.abortReleaseSeal(txId, "test").preservedApprovals, 1);
  store.respondApproval({ ...binding(card), decision: "approve" });
});
