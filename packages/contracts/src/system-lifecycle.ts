import type { MissionId, RunId, TaskId } from "./organization.ts";

export type SystemLifecyclePhase =
  | "idle"
  | "draining"
  | "restarting"
  | "recovering"
  | "rolled_back"
  | "recovered";

export type UpdateRecordOutcome = "committed" | "rolled_back" | "deferred" | "aborted";

export type UpdateHistoryRecord = Readonly<{
  txId: string;
  outcome: UpdateRecordOutcome;
  oldBuild: string;
  newBuild: string;
  reason: string;
  failureReason: string | null;
  quarantinedFingerprint: string | null;
  resumedMissions: number;
  startedAt: number;
  finishedAt: number;
}>;

export type SystemLifecyclePolicy = Readonly<{
  mode: "safe_autonomous";
  supported: boolean;
  rollbackProtected: boolean;
  quarantinedBuilds: readonly string[];
}>;

export type SystemLifecycleState = Readonly<{
  phase: SystemLifecyclePhase;
  txId: string | null;
  reason: string | null;
  detail: string | null;
  expectedRestart: boolean;
  inFlightMissions: number;
  sealedCheckpoints: number;
  resumedMissions: number;
  updatedAt: number;
  policy: SystemLifecyclePolicy;
  lastUpdate: UpdateHistoryRecord | null;
  recentUpdates: readonly UpdateHistoryRecord[];
}>;

export type SystemLifecycleFrame = Readonly<{
  seq: number;
  kind: "system.lifecycle";
  lifecycle: SystemLifecycleState;
  runId: null;
  attempt: 0;
  missionId: null;
  messageId: null;
  text: "";
}>;

/**
 * Staged runtime release manifest (`<runtimeDir>/release-manifest.json`).
 * Distinguishes builds sharing the same semver `buildId` across old/new bundles.
 */
/** V4.1: recursively include regular files only (omit directories, reject links and special files).
 * Relative POSIX / paths, UTF-8 without normalization, ascending Buffer.compare / Rust as_bytes().cmp.
 * One SHA-256 stream of u64BE(pathBytes.length) || pathBytes || u64BE(fileBytes.length) || fileBytes
 * per file, lowercase 64-character hex output for both oldBundleDigest and newBundleDigest.
 */
export const BUNDLE_DIGEST_FORMAT = "pios-bundle-sha256-v1";
/** Reject candidate.schemaVersion !== currentSchemaVersion before draining (schema_migration_unsupported).
 * Probe and prepare: allowMigration=false, no DDL or business writes. Only watchdog's committed
 * decision-<txId>.json AND internal.release.commit unlock the live candidate. */
export type ReleaseManifestRecord = Readonly<{
  schemaVersion: number;
  version: 1;
  buildId: string;
  fingerprint: string;
}>;

export type ReleaseTrialLease = Readonly<{
  expectedSchemaVersion?: number;
  version: 1;
  txId: string;
  challenge: string;
  swapBundle: boolean;
  expectedBuild: string;
  oldBuild: string;
  expectedFingerprint: string;
  oldFingerprint: string;
  previousBootId: string;
  expectedInstanceId: string;
  expectedCheckpointCount: number;
  sealedManifestHash: string;
  deadline: number;
  createdAt: number;
}>;

export type ReleaseRecoveryPlanItem = Readonly<{
  missionId: MissionId;
  taskId: TaskId | null;
  runId: RunId;
  epoch: number;
  seq: number;
  rev: number;
  targetKind: "mission" | "task";
  previousRunState: "running" | "queued" | "waiting_approval";
  worktreePath: string | null;
  sessionId: string | null;
  originId: string | null;
  pendingApprovals: number;
  queuedInputs: number;
  unknownEffects: number;
  confirmedEffects: number;
  requiredToolsReady: boolean;
}>;

export type ReleaseTrialProbeReply = Readonly<{
  ok: true;
  txId: string;
  challengeEcho: string;
  trialMode: true;
  sideEffectsBlocked: true;
  productId: string;
  instanceId: string;
  bootId: string;
  previousBootId: string;
  buildId: string;
  buildFingerprint: string;
  version: string;
  schemaVersion: number;
  ledgerCompatible: boolean;
  ipcHealthy: boolean;
  toolBridgeReady: boolean;
  toolBridgeDetail: string;
  sealedManifestHash: string;
  expectedCheckpointCount: number;
  recoveryPlan: readonly ReleaseRecoveryPlanItem[];
}>;

export type ReleaseTrialPrepareReply = Readonly<{
  ok: true;
  txId: string;
  bootId: string;
  readyForCommit: true;
  writerAcquired: true;
  sideEffectsBlocked: true;
  expectedCheckpointCount: number;
  sealedManifestHash: string;
}>;

export type ReleaseTrialCommitReply = Readonly<{
  ok: true;
  txId: string;
  bootId: string;
  resumedMissions: number;
  preservedApprovals: number;
  replayedInputs: number;
}>;

export type QuarantinedBuildEntry = Readonly<{
  fingerprint: string;
  buildId: string;
  txId: string;
  reason: string;
  quarantinedAt: number;
}>;

export type UpdateQuarantineStore = Readonly<{
  version: 1;
  entries: readonly QuarantinedBuildEntry[];
}>;

export const UPDATE_DIR_NAME = "update";
export const UPDATE_WATCHDOG_LOCK_FILE = "watchdog.lock";
export const UPDATE_JOURNAL_FILE = "journal.json";
export const UPDATE_TRIAL_LEASE_FILE = "trial-lease.json";
export const UPDATE_QUARANTINE_FILE = "quarantine.json";
export const UPDATE_HISTORY_FILE = "history.json";
export const UPDATE_LAST_RESULT_FILE = "last-result.json";
export const RELEASE_MANIFEST_FILE = "release-manifest.json";
export const UPDATE_SEALED_PREFIX = "sealed-";
export const UPDATE_DECISION_PREFIX = "decision-";
export const UPDATE_HANDBACK_PREFIX = "handback-";
export const UPDATE_CANDIDATE_SHELL_PREFIX = "candidate-shell-";

export const UPDATE_TX_ID_RE = /^[a-zA-Z0-9_-]{8,80}$/;

export function isValidUpdateTxId(txId: string): boolean {
  return UPDATE_TX_ID_RE.test(txId);
}

export function updateSealedFileName(txId: string): string {
  if (!isValidUpdateTxId(txId)) throw new Error("Invalid update txId");
  return `${UPDATE_SEALED_PREFIX}${txId}.json`;
}

export function updateDecisionFileName(txId: string): string {
  if (!isValidUpdateTxId(txId)) throw new Error("Invalid update txId");
  return `${UPDATE_DECISION_PREFIX}${txId}.json`;
}

export function updateHandbackFileName(txId: string): string {
  if (!isValidUpdateTxId(txId)) throw new Error("Invalid update txId");
  return `${UPDATE_HANDBACK_PREFIX}${txId}.json`;
}

export function updateCandidateShellFileName(txId: string): string {
  if (!isValidUpdateTxId(txId)) throw new Error("Invalid update txId");
  return `${UPDATE_CANDIDATE_SHELL_PREFIX}${txId}.json`;
}

/**
 * Written once by the old live instance right after Draining -> Sealed completes
 * (atomic 0600 temp+fsync+rename+dir-fsync), before spawning `pios_watchdog`.
 * Sole authoritative input for transaction parameters and sealed checkpoint expectations;
 * old instance never writes `journal.json` or `trial-lease.json`.
 */
export type ReleaseSealedRecord = Readonly<{
  schemaVersion?: number;
  bundleDigestFormat?: typeof BUNDLE_DIGEST_FORMAT;
  version: 1;
  txId: string;
  swapBundle: boolean;
  targetApp: string;
  stageApp: string | null;
  rollbackSlot: string | null;
  oldBuild: string;
  newBuild: string;
  oldFingerprint: string;
  newFingerprint: string;
  oldBundleDigest: string;
  newBundleDigest: string | null;
  previousBootId: string;
  expectedInstanceId: string;
  expectedCheckpointCount: number;
  sealedManifestHash: string;
  oldAppPid: number | null;
  oldAppStartTimeMs?: number | null;
  oldSidecarPid: number | null;
  oldSidecarStartTimeMs?: number | null;
  reason: string;
  createdAt: number;
}>;

/**
 * Metadata published at `<dataRoot>/ctl/ctl.json` (0600) by both normal and trial sidecars.
 * Watchdog uses `socket`/`token` for UDS release commands and `pid`/`startedAt`/`execPath`/`txId`
 * to identify and safely stop a trial sidecar during rollback or `--recover` without PID reuse hazards.
 */
export type OwnerSocketMetaRecord = Readonly<{
  version: 1;
  socket: string;
  token: string;
  instanceId: string;
  bootId: string;
  pid: number;
  startedAt?: number;
  execPath?: string;
  trialMode?: boolean;
  txId?: string;
}>;

export type ReleaseDecisionOutcome = "committed" | "rollback";

/**
 * Single-writer commit/rollback decision published exclusively by `pios_watchdog`
 * (serialized via OS `flock` on `watchdog.lock`) using standard atomic
 * 0600 temp -> fsync -> rename -> dir-fsync. Candidate shells and sidecars are strictly read-only.
 */
export type ReleaseDecisionRecord = Readonly<{
  version: 1;
  txId: string;
  outcome: ReleaseDecisionOutcome;
  decidedBy: "watchdog";
  buildId: string;
  buildFingerprint: string;
  bootId: string | null;
  reason: string;
  decidedAt: number;
}>;

/**
 * Written by watchdog only after candidate shell + sidecar exit, writer.lock release,
 * reverse atomic RENAME_SWAP, and old-bundle digest verification. Authorizes oldBuild to restore.
 */
export type ReleaseHandbackRecord = Readonly<{
  version: 1;
  txId: string;
  outcome: "rolled_back" | "aborted";
  authorizedBuild: string;
  authorizedFingerprint: string;
  failedBuild: string;
  failedFingerprint: string;
  quarantinedFingerprint: string | null;
  reason: string;
  createdAt: number;
}>;

/**
 * Written by candidate desktop shell during trial-mode startup (before spawning sidecar),
 * paired with a read-back of `decision-<txId>.json` (exit immediately if already `rollback`).
 * Enables watchdog rollback/recovery to identify and terminate the trial shell safely with
 * PID start-time / executable path verification against PID reuse.
 */
export type ReleaseCandidateShellRecord = Readonly<{
  version: 1;
  txId: string;
  pid: number;
  pidStartTimeMs?: number | null;
  startedAt: number;
  buildId: string;
  buildFingerprint: string;
  bundlePath: string;
}>;

export type ReleaseLastResultRecord = Readonly<{
  version: 1;
  txId: string;
  outcome: UpdateRecordOutcome;
  oldBuild: string;
  newBuild: string;
  oldFingerprint: string;
  newFingerprint: string;
  reason: string;
  failureReason: string | null;
  quarantinedFingerprint: string | null;
  resumedMissions: number;
  startedAt: number;
  finishedAt: number;
}>;

export type ReleaseJournalPhase =
  | "Preflight"
  | "Draining"
  | "Sealed"
  | "Exited"
  | "Swapped"
  | "Probing"
  | "Prepared"
  | "Committed"
  | "Resumed"
  | "RollbackIntent"
  | "RolledBack"
  | "Aborted";

export type ReleaseJournalRecord = Readonly<{
  version: 1;
  txId: string;
  phase: ReleaseJournalPhase;
  swapBundle: boolean;
  targetApp: string;
  stageApp: string | null;
  rollbackSlot: string | null;
  oldBuild: string;
  newBuild: string;
  oldFingerprint: string;
  newFingerprint: string;
  oldBundleDigest: string;
  newBundleDigest: string | null;
  previousBootId: string;
  expectedInstanceId: string;
  expectedCheckpointCount: number;
  sealedManifestHash: string;
  oldAppPid: number | null;
  oldSidecarPid: number | null;
  reason: string;
  failureReason: string | null;
  createdAt: number;
  updatedAt: number;
}>;

export const OWNER_SOCKET_RELEASE_COMMANDS = Object.freeze([
  "internal.release.probe",
  "internal.release.prepare",
  "internal.release.commit",
  "internal.release.abort",
] as const);

export type OwnerSocketReleaseCommandKind = (typeof OWNER_SOCKET_RELEASE_COMMANDS)[number];

export function isOwnerSocketReleaseCommandKind(kind: string): kind is OwnerSocketReleaseCommandKind {
  return kind === "internal.release.probe" ||
    kind === "internal.release.prepare" ||
    kind === "internal.release.commit" ||
    kind === "internal.release.abort";
}

/**
 * Wire protocol over `<dataRoot>/ctl/ctl.sock` (newline-delimited UTF-8 JSON):
 * Request:  `{"token":"<hex64 from ctl.json>","command":<ReleaseOwnerSocketCommand>}\n`
 * Response: `IpcResult<ReleaseTrialProbeReply | ReleaseTrialPrepareReply | ReleaseTrialCommitReply | ReleaseTrialAbortReply>\n`
 *           i.e. `{"ok":true,"value":{...}}\n` or `{"ok":false,"code":"..."}\n`.
 */
export type ReleaseOwnerSocketCommand = Readonly<
  | { kind: "internal.release.probe"; txId: string; challenge: string }
  | { kind: "internal.release.prepare"; txId: string; challenge: string }
  | { kind: "internal.release.commit"; txId: string; challenge: string }
  | { kind: "internal.release.abort"; txId: string; challenge: string; reason?: string }
>;

export type ReleaseTrialAbortReply = Readonly<{
  ok: true;
  txId: string;
  aborted: true;
}>;

export type SystemLifecycleCommand = Readonly<
  | { kind: "system.lifecycle.status" }
>;

export type SystemLifecycleReplies = {
  "system.lifecycle.status": SystemLifecycleState;
};

export function defaultSystemLifecycleState(supported = false, now = Date.now()): SystemLifecycleState {
  return Object.freeze({
    phase: "idle",
    txId: null,
    reason: null,
    detail: null,
    expectedRestart: false,
    inFlightMissions: 0,
    sealedCheckpoints: 0,
    resumedMissions: 0,
    updatedAt: now,
    policy: Object.freeze({
      mode: "safe_autonomous",
      supported,
      rollbackProtected: supported,
      quarantinedBuilds: Object.freeze([]),
    }),
    lastUpdate: null,
    recentUpdates: Object.freeze([]),
  });
}
