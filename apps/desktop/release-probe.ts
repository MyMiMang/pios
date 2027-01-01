import { randomBytes } from "node:crypto";
import { accessSync, constants } from "node:fs";
import { join } from "node:path";
import { CURRENT_SCHEMA_VERSION, openCompanyWithWriter, readReleaseRecoveryPlanReadOnly } from "../../packages/company/src/index.ts";
import { BUNDLE_DIGEST_FORMAT, isValidUpdateTxId, validPort, PRODUCT_MANIFEST as product, UPDATE_DIR_NAME, UPDATE_TRIAL_LEASE_FILE,
  updateDecisionFileName, updateSealedFileName, type ReleaseDecisionRecord, type ReleaseSealedRecord, type ReleaseTrialLease,
  type ReleaseTrialProbeReply, type ReleaseTrialPrepareReply, type ReleaseTrialCommitReply, type ReleaseTrialAbortReply } from "../../packages/contracts/src/index.ts";
import { computeBundleDigest, acquireWriter, readPrivateJson, readRootIdentityReadOnly, routeInternalCommands, startIpc, type CommandHandler, type Fixture, type Writer } from "../../packages/platform/src/index.ts";
import { startHost } from "./host.ts";
import { resolveTargetMacApp } from "./app-restart.ts";
import { startOwnerSocket } from "./owner-socket.ts";
import { releaseManifest, validCommit } from "./release-manager.ts";

export async function startReleaseProbeSidecar(txId: string, fixture?: Fixture, stop?: () => void, fixtureBundle?: string) {
  if (!isValidUpdateTxId(txId) || (fixtureBundle && (!fixture || process.env.PIOS_OFFLINE !== "1"))) throw Error("invalid_trial");
  const identity = readRootIdentityReadOnly(fixture), { root, instanceId, dbFile } = identity;
  const dir = join(root, UPDATE_DIR_NAME);
  const bundle = fixture ? fixtureBundle : resolveTargetMacApp(process.execPath, "");
  if (!bundle) throw Error("missing_bundle");
  const manifest = releaseManifest(bundle), bootId = randomBytes(32).toString("hex");
  const lease = readPrivateJson<ReleaseTrialLease>(join(dir, UPDATE_TRIAL_LEASE_FILE));
  const seal = readPrivateJson<ReleaseSealedRecord>(join(dir, updateSealedFileName(txId)));
  const decision = () => readPrivateJson<ReleaseDecisionRecord>(join(dir, updateDecisionFileName(txId)));
  if (!lease || !seal || [lease.expectedSchemaVersion, seal.schemaVersion].some(v => v !== undefined &&
      (!Number.isSafeInteger(v) || v <= 0 || v !== CURRENT_SCHEMA_VERSION || v !== manifest.schemaVersion)) || seal.version !== 1 || seal.bundleDigestFormat !== BUNDLE_DIGEST_FORMAT || seal.txId !== txId ||
      lease.version !== 1 || lease.txId !== txId || typeof lease.challenge !== "string" || !lease.challenge ||
      !Number.isSafeInteger(lease.deadline) || lease.deadline <= Date.now() || lease.expectedBuild !== manifest.buildId ||
      manifest.buildId !== product.buildId || lease.expectedFingerprint !== manifest.fingerprint || lease.expectedInstanceId !== instanceId ||
      lease.oldBuild !== seal.oldBuild || lease.oldFingerprint !== seal.oldFingerprint || lease.swapBundle !== seal.swapBundle ||
      lease.expectedBuild !== seal.newBuild || lease.expectedFingerprint !== seal.newFingerprint || seal.expectedInstanceId !== instanceId ||
      lease.previousBootId !== seal.previousBootId || lease.sealedManifestHash !== seal.sealedManifestHash ||
      lease.expectedCheckpointCount !== seal.expectedCheckpointCount || decision()?.outcome === "rollback") throw Error("invalid_trial_lease");
  if (seal.targetApp !== bundle || computeBundleDigest(bundle) !== (seal.swapBundle ? seal.newBundleDigest : seal.oldBundleDigest))
    throw Error("bundle_digest_mismatch");
  function verify() {
    const plan = readReleaseRecoveryPlanReadOnly(dbFile, txId);
    if (plan.instanceId !== instanceId || plan.sealedManifestHash !== lease!.sealedManifestHash ||
        plan.expectedCheckpointCount !== lease!.expectedCheckpointCount) throw Error("invalid_seal");
    return plan;
  }
  const { recoveryPlan, expectedCheckpointCount, sealedManifestHash } = verify();
  const probe: ReleaseTrialProbeReply = { ok: true, txId, challengeEcho: lease.challenge, trialMode: true, sideEffectsBlocked: true,
    productId: product.productId, instanceId, bootId, previousBootId: lease.previousBootId, buildId: manifest.buildId,
    buildFingerprint: manifest.fingerprint, version: product.buildId, schemaVersion: CURRENT_SCHEMA_VERSION, ledgerCompatible: true,
    ipcHealthy: true, toolBridgeReady: recoveryPlan.every(i => i.requiredToolsReady), toolBridgeDetail: "offline", sealedManifestHash,
    expectedCheckpointCount, recoveryPlan };
  let router: CommandHandler | undefined, writer: Writer | undefined;
  let host: Awaited<ReturnType<typeof startHost>> | undefined, owner: Awaited<ReturnType<typeof startOwnerSocket>> | undefined;
  let closing = false, promoting = false, pending: Promise<Awaited<ReturnType<typeof startHost>>> | undefined;
  let witnessPort: number | undefined;
  const trialRouter = routeInternalCommands(async () => ({ ok: false, code: "ipc_restarting", retryAfterMs: 300 }), (boot, port) => {
    if (!validPort(port) || port === boot.port) return "bad_request";
    if (witnessPort !== undefined) return "conflict";
    witnessPort = port;
    return "bound";
  });
  const ipc = await startIpc(instanceId, bootId, (...args) => (router ?? trialRouter)(...args));
  let expiry: NodeJS.Timeout | undefined, cleanup: Promise<void> | undefined;
  function close() { return cleanup ??= dispose(); }
  async function dispose() {
    clearTimeout(expiry);
    closing = true;
    if (pending) await pending.catch(() => {});
    try { if (host) await host.close(); else writer?.close(); }
    finally { await Promise.all([owner?.close(), ipc.close()]); }
  }
  function shutdown() {
    void close().catch(() => process.emitWarning("Trial cleanup failed")).finally(stop);
  }
  // A vanished watchdog cannot send abort. Never retain the prepared writer past expiry.
  const deadline = lease.deadline;
  function armExpiry() {
    if (closing || promoting) return;
    const remaining = deadline - Date.now();
    if (remaining <= 0) return shutdown();
    expiry = setTimeout(armExpiry, Math.min(remaining, 2_147_483_647));
    expiry.unref();
  }
  try {
    owner = await startOwnerSocket({ root, info: { instanceId, bootNonce: bootId, startedAt: Date.now() } },
      async () => ({ ok: false, code: "denied" }), async c => {
        if (closing || promoting || c.txId !== txId || c.challenge !== lease.challenge) return { ok: false, code: "denied" };
        if (c.kind === "internal.release.abort") {
          if (decision()?.outcome === "committed") return { ok: false, code: "denied" };
          closing = true; writer?.close();
          setImmediate(shutdown);
          return { ok: true, value: { ok: true, txId, aborted: true } satisfies ReleaseTrialAbortReply };
        }
        if (Date.now() >= lease.deadline || decision()?.outcome === "rollback" ||
          JSON.stringify(readPrivateJson(join(dir, UPDATE_TRIAL_LEASE_FILE))) !== JSON.stringify(lease)) return { ok: false, code: "denied" };
        if (c.kind === "internal.release.probe") return { ok: true, value: probe };
        if (c.kind === "internal.release.prepare") {
          if (!writer) {
            const locked = acquireWriter(fixture);
            try {
              if (locked.info.instanceId !== instanceId) throw Error("instance_mismatch");
              accessSync(dbFile, constants.R_OK | constants.W_OK);
              const handle = openCompanyWithWriter(locked, { allowMigration: false });
              handle.detach(); verify(); writer = locked;
            } catch (error) { locked.close(); throw error; }
          }
          return { ok: true, value: { ok: true, txId, bootId, readyForCommit: true, writerAcquired: true,
            sideEffectsBlocked: true, expectedCheckpointCount, sealedManifestHash } satisfies ReleaseTrialPrepareReply };
        }
        const d = decision();
        if (c.kind !== "internal.release.commit" || !writer || !validCommit(d, txId, manifest) || d?.bootId !== bootId)
          return { ok: false, code: "denied" };
        verify();
        if (Date.now() >= deadline) return { ok: false, code: "denied" };
        promoting = true; clearTimeout(expiry);
        try {
          let binding: ReturnType<CommandHandler> | undefined;
          pending = startHost(fixture, undefined, undefined, undefined, undefined, undefined, undefined,
            { nativeWitness: true, ...(stop ? { requestExit: stop } : {}), trial: { writer, bundle, ipc, bind(fn) {
              router = fn;
              if (witnessPort === undefined) return;
              const port = witnessPort;
              witnessPort = undefined;
              binding = fn({ kind: "internal.host_witness.bind", port }, new AbortController().signal, ipc.bootstrap);
            } } });
          host = await pending;
          if (binding && !(await binding).ok) throw Error("witness_bind_failed");
          setImmediate(() => { void owner?.close(); });
          return { ok: true, value: { ok: true, txId, bootId, ...host.recovery } satisfies ReleaseTrialCommitReply };
        } catch (error) { setImmediate(shutdown); throw error; }
      }, { trialTx: txId, requireSocket: true });
  } catch (error) { await close(); throw error; }
  armExpiry();
  return { bootstrap: ipc.bootstrap, close };
}
