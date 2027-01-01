import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { lstatSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { CompanyError, CURRENT_SCHEMA_VERSION, type CompanyStore } from "../../packages/company/src/index.ts";
import { BUNDLE_DIGEST_FORMAT, defaultSystemLifecycleState, RELEASE_MANIFEST_FILE, UPDATE_DIR_NAME, UPDATE_HISTORY_FILE,
  UPDATE_LAST_RESULT_FILE, UPDATE_QUARANTINE_FILE, updateDecisionFileName, updateHandbackFileName, updateSealedFileName,
  type ReleaseDecisionRecord, type ReleaseHandbackRecord, type ReleaseLastResultRecord, type ReleaseManifestRecord,
  type ReleaseSealedRecord, type SystemLifecycleState, type UpdateHistoryRecord, type UpdateQuarantineStore,
  type MessageInput } from "../../packages/contracts/src/index.ts";
import { computeBundleDigest, readPrivateJson, verifyChain, writePrivateJsonAtomic } from "../../packages/platform/src/index.ts";
import { privateDirectory } from "../../packages/platform/src/root.ts";
import { checkBundleCoreFiles, resolveTargetMacApp, type AppRestartPlan } from "./app-restart.ts";

export type ReleaseBridge = {
  setBarrier(callback: ((input: MessageInput) => void) | null): void;
  drainActiveRuns(): Promise<Record<string, {worktreePath: string | null; sessionId: string | null}>>;
  resumeAfterRelease(): void;
  publish(state: SystemLifecycleState): void;
};
type Options = { root: string; store: CompanyStore; bridge: () => ReleaseBridge; bundle?: string; offline?: boolean;
  launcher?: (seal: ReleaseSealedRecord) => Promise<void>; requestExit?: () => void };
function requireRelease(ok: unknown, message: string): asserts ok {
  if (!ok) throw new CompanyError("conflict", message);
}
export function releaseManifest(bundle: string): ReleaseManifestRecord {
  const path = join(bundle, "Contents", "Resources", "runtime", RELEASE_MANIFEST_FILE);
  verifyChain(path);
  const st = lstatSync(path);
  requireRelease(st.isFile() && st.size <= 8192, "invalid_manifest");
  const manifest = JSON.parse(readFileSync(path, "utf8")) as ReleaseManifestRecord;
  requireRelease(manifest.schemaVersion === CURRENT_SCHEMA_VERSION, "schema_migration_unsupported");
  requireRelease(manifest.version === 1 && typeof manifest.buildId === "string" && manifest.buildId.length &&
    /^[a-f0-9]{64}$/.test(manifest.fingerprint), "invalid_manifest");
  return manifest;
}
export function validCommit(d: ReleaseDecisionRecord | null, txId: string, manifest: ReleaseManifestRecord) {
  return d?.version === 1 && d.txId === txId && d.decidedBy === "watchdog" && d.outcome === "committed" &&
    d.buildFingerprint === manifest.fingerprint && d.buildId === manifest.buildId && Number.isSafeInteger(d.decidedAt);
}
function launch(path: string, sealed: string) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(path, ["--sealed", sealed], { shell: false, detached: true, stdio: "ignore" });
    // A stub, failed exec or immediately rejected seal is not a running watchdog.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const failed = () => { clearTimeout(timer); reject(Error("watchdog_unavailable")); };
    child.once("error", failed).once("exit", failed);
    child.once("spawn", () => {
      timer = setTimeout(() => {
        if (child.exitCode !== null || child.signalCode !== null) return failed();
        child.off("exit", failed); child.unref(); resolve();
      }, 500);
    });
  });
}
export function createReleaseManager(opts: Options) {
  const { root, store } = opts;
  const bundle = opts.bundle ?? (!opts.offline && process.platform === "darwin" ? resolveTargetMacApp(process.execPath, "") : null);
  const watchdog = bundle && join(bundle, "Contents", "MacOS", "pios_watchdog");
  const supported = !!bundle && (!!opts.launcher || (!opts.offline && process.platform === "darwin" && !!opts.requestExit &&
    !!watchdog && !!lstatSync(watchdog, { throwIfNoEntry: false })?.isFile()));
  const dir = join(root, UPDATE_DIR_NAME), file = (name: string) => join(dir, name);
  const queueFile = (tx: string) => file(`queued-inputs-${tx}.json`);
  const read = <T>(name: string) => readPrivateJson<T>(file(name));
  let history = read<UpdateHistoryRecord[]>(UPDATE_HISTORY_FILE) ?? [];
  let quarantine = read<UpdateQuarantineStore>(UPDATE_QUARANTINE_FILE)?.entries ?? [];
  let state = defaultSystemLifecycleState(supported);
  let busy = false;
  function getStatus(): SystemLifecycleState {
    return { ...state, policy: { ...state.policy, quarantinedBuilds: quarantine.map(e => e.fingerprint) },
      lastUpdate: history[0] ?? null, recentUpdates: history.slice(0, 20) };
  }
  function update(patch: Partial<SystemLifecycleState>, publish = true) {
    state = { ...state, ...patch, updatedAt: Date.now() };
    if (publish) opts.bridge().publish(getStatus());
  }
  function preflight(plan: AppRestartPlan) {
    requireRelease(supported && bundle && plan.targetApp === bundle, "unsupported_platform");
    const next = plan.stagePath ?? bundle;
    verifyChain(bundle); verifyChain(next);
    requireRelease(!plan.stagePath || (next !== bundle && dirname(next) === dirname(bundle) &&
      lstatSync(next).dev === lstatSync(bundle).dev), "cross_volume");
    requireRelease(checkBundleCoreFiles(bundle) && checkBundleCoreFiles(next), "invalid_pios_bundle");
    const old = releaseManifest(bundle), candidate = releaseManifest(next);
    requireRelease(!quarantine.some(e => e.fingerprint === candidate.fingerprint), "build_quarantined");
    return { old, candidate, oldBundleDigest: computeBundleDigest(bundle), newBundleDigest: plan.stagePath ? computeBundleDigest(next) : null };
  }
  function record(seal: ReleaseSealedRecord, outcome: ReleaseLastResultRecord["outcome"], resumedMissions: number,
    failureReason: string | null, quarantinedFingerprint: string | null) {
    const { txId, oldBuild, newBuild, reason, oldFingerprint, newFingerprint } = seal;
    const result: ReleaseLastResultRecord = { version: 1, txId, oldBuild, newBuild, oldFingerprint, newFingerprint, reason,
      outcome, failureReason, quarantinedFingerprint, resumedMissions, startedAt: seal.createdAt, finishedAt: Date.now() };
    if (quarantinedFingerprint) {
      quarantine = [{ fingerprint: quarantinedFingerprint, buildId: newBuild, txId, reason: failureReason ?? "rollback",
        quarantinedAt: Date.now() }, ...quarantine.filter(e => e.fingerprint !== quarantinedFingerprint)];
      writePrivateJsonAtomic(file(UPDATE_QUARANTINE_FILE), { version: 1, entries: quarantine });
    }
    writePrivateJsonAtomic(file(UPDATE_LAST_RESULT_FILE), result);
    history = [result, ...history.filter(e => e.txId !== txId)].slice(0, 40);
    writePrivateJsonAtomic(file(UPDATE_HISTORY_FILE), history);
  }
  async function beginRelease(plan: AppRestartPlan) {
    requireRelease(!busy, "release_busy");
    const { old, candidate, oldBundleDigest, newBundleDigest } = preflight(plan);
    const txId = randomBytes(16).toString("hex"), createdAt = Date.now(), bridge = opts.bridge();
    privateDirectory(dir);
    const path = file(updateSealedFileName(txId));
    requireRelease(!lstatSync(path, { throwIfNoEntry: false }), "release_exists");
    let sealed: ReleaseSealedRecord | undefined;
    const inputs: MessageInput[] = [];
    const replay = () => {
      for (const input of inputs) store.acceptMessage(input);
      if (inputs.length) writePrivateJsonAtomic(queueFile(txId), []);
    };
    busy = true;
    try {
      bridge.setBarrier(input => {
        if (inputs.some(e => e.clientId === input.clientId)) return;
        const next = [...inputs, input];
        requireRelease(Buffer.byteLength(JSON.stringify(next)) < 16 * 1024 * 1024, "queue_full");
        writePrivateJsonAtomic(queueFile(txId), next);
        inputs.push(input);
      });
      update({ phase: "draining", txId, reason: plan.reason, expectedRestart: true, inFlightMissions: store.schedulingWork().missions.length });
      const runs = await bridge.drainActiveRuns();
      const { expectedCheckpointCount, sealedManifestHash } = store.sealForRelease(txId, {
        oldBuild: old.buildId, newBuild: candidate.buildId, deadline: Date.now() + 120_000, runs });
      sealed = { version: 1, schemaVersion: CURRENT_SCHEMA_VERSION, txId, createdAt, expectedInstanceId: store.instanceId, previousBootId: store.bootId,
        bundleDigestFormat: BUNDLE_DIGEST_FORMAT, oldBundleDigest, newBundleDigest, expectedCheckpointCount, sealedManifestHash,
        targetApp: plan.targetApp, stageApp: plan.stagePath, rollbackSlot: plan.stagePath, swapBundle: !!plan.stagePath,
        oldBuild: old.buildId, newBuild: candidate.buildId, oldFingerprint: old.fingerprint, newFingerprint: candidate.fingerprint,
        oldAppPid: plan.appPid, oldSidecarPid: plan.sidecarPid, reason: plan.reason };
      writePrivateJsonAtomic(queueFile(txId), inputs);
      writePrivateJsonAtomic(path, sealed);
      update({ phase: "restarting", sealedCheckpoints: expectedCheckpointCount });
      if (opts.launcher) await opts.launcher(sealed); else await launch(watchdog!, path);
      opts.requestExit?.();
      return sealed;
    } catch (err) {
      busy = false;
      try {
        if (sealed) {
          const result = store.abortReleaseSeal(txId, "launcher_failed");
          record(sealed, "aborted", result.resumedMissions, "launcher_failed", null);
        }
      } finally {
        bridge.setBarrier(null);
        try { replay(); } finally { bridge.resumeAfterRelease(); }
        update({ phase: "idle", expectedRestart: false, detail: "更新中止，已恢复原版本。" });
      }
      throw err;
    }
  }
  function startupRecover() {
    const ids = new Set(store.pendingReleaseIds());
    // If the process died after the SQLite CAS but before the history write, replay only
    // the most recent transaction. Older history may already have aged out of the UI.
    const latest = store.latestReleaseRecovery();
    if (!ids.size && latest) ids.add(latest);
    let counts = { resumedMissions: 0, preservedApprovals: 0, replayedInputs: 0 };
    for (const txId of ids) {
      const seal = read<ReleaseSealedRecord>(updateSealedFileName(txId)), attempt = store.getReleaseAttempt(txId);
      requireRelease(bundle && seal?.version === 1 && (seal.schemaVersion === undefined || seal.schemaVersion === CURRENT_SCHEMA_VERSION) && seal.txId === txId && seal.expectedInstanceId === store.instanceId &&
        attempt?.manifestHash === seal.sealedManifestHash, "seal_mismatch");
      const current = releaseManifest(bundle), decision = read<ReleaseDecisionRecord>(updateDecisionFileName(txId));
      const back = read<ReleaseHandbackRecord>(updateHandbackFileName(txId));
      if (back) {
        requireRelease(back.version === 1 && back.txId === txId && ["rolled_back", "aborted"].includes(back.outcome) &&
          back.authorizedBuild === current.buildId && back.authorizedFingerprint === current.fingerprint &&
          current.fingerprint === seal.oldFingerprint && back.failedFingerprint === seal.newFingerprint &&
          back.failedBuild === seal.newBuild && (!decision || (decision.outcome === "rollback" && decision.txId === txId &&
          decision.decidedBy === "watchdog")), "invalid_handback");
      } else requireRelease(current.fingerprint === seal.newFingerprint && validCommit(decision, txId, current), "decision_required");
      update({ phase: "recovering", txId, reason: seal.reason, sealedCheckpoints: seal.expectedCheckpointCount }, false);
      const inputs = readPrivateJson<MessageInput[]>(queueFile(txId), 16 * 1024 * 1024) ?? [];
      requireRelease(Array.isArray(inputs), "invalid_release_inputs");
      const result = store.resumeFromReleaseSeal(txId, back ? "restored" : "committed");
      for (const input of inputs) store.acceptMessage(input);
      counts = { resumedMissions: result.resumedMissions, preservedApprovals: result.preservedApprovals, replayedInputs: inputs.length };
      record(seal, back?.outcome ?? "committed", result.resumedMissions, back?.reason ?? null,
        back && seal.swapBundle ? seal.newFingerprint : null);
      if (inputs.length) writePrivateJsonAtomic(queueFile(txId), []);
      store.finishReleaseRecovery(txId);
      update({ phase: back ? "rolled_back" : "recovered", resumedMissions: result.resumedMissions }, false);
    }
    return counts;
  }
  return { supported, getStatus, preflight, beginRelease, startupRecover };
}

export function createReleaseBridge(store: CompanyStore, live: Map<string, import("./gateway.ts").ActiveAttempt>,
  path: (id: import("../../packages/contracts/src/index.ts").RunId) => string | null, hooks: Omit<ReleaseBridge,"drainActiveRuns">): ReleaseBridge {
  const interrupted = new Set<import("../../packages/contracts/src/index.ts").RunId>();
  return { ...hooks, async drainActiveRuns() {
    const deadline = Date.now() + 15_000;
    while ([...live.values()].some(a => !a.run.missionId || a.pending.size)) {
      requireRelease(Date.now() < deadline, "release_not_drained");
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    store.checkReleaseEffects();
    const attempts = [...live.values()];
    const runs = Object.fromEntries(attempts.map(({ run }) => [run.id, { worktreePath: path(run.id), sessionId: run.execSessionId }]));
    for (const a of attempts) { interrupted.add(a.run.id); a.controller.abort(); }
    await Promise.all(attempts.map(a => a.ended));
    requireRelease(!attempts.some(a => a.pending.size), "unknown_effects");
    return runs;
  }, resumeAfterRelease() {
    if (interrupted.size) store.requeueReleaseRuns([...interrupted]);
    interrupted.clear(); hooks.resumeAfterRelease();
  } };
}
