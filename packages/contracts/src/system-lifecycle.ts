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

export type ReleaseTrialLease = Readonly<{
  version: 1;
  txId: string;
  challenge: string;
  expectedBuild: string;
  oldBuild: string;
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
export const UPDATE_JOURNAL_FILE = "journal.json";
export const UPDATE_TRIAL_LEASE_FILE = "trial-lease.json";
export const UPDATE_QUARANTINE_FILE = "quarantine.json";
export const UPDATE_HISTORY_FILE = "history.json";
export const UPDATE_DECISION_PREFIX = "decision-";
export const UPDATE_HANDBACK_PREFIX = "handback-";
export const UPDATE_CANDIDATE_SHELL_PREFIX = "candidate-shell-";

export const UPDATE_TX_ID_RE = /^[a-zA-Z0-9_-]{8,80}$/;

export function isValidUpdateTxId(txId: string): boolean {
  return UPDATE_TX_ID_RE.test(txId);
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

export type ReleaseDecisionOutcome = "committed" | "rollback";

/**
 * Single linearizable commit/rollback arbitration record created atomically via O_CREAT|O_EXCL.
 * Never overwritten once created; EEXIST readers must honor the existing winner.
 */
export type ReleaseDecisionRecord = Readonly<{
  version: 1;
  txId: string;
  outcome: ReleaseDecisionOutcome;
  decidedBy: "candidate" | "watchdog";
  buildId: string;
  bootId: string | null;
  reason: string;
  decidedAt: number;
}>;

/**
 * Written by watchdog only after candidate shell + sidecar exit, writer lock release,
 * reverse atomic RENAME_SWAP, and old-bundle digest verification. Authorizes oldBuild to restore.
 */
export type ReleaseHandbackRecord = Readonly<{
  version: 1;
  txId: string;
  outcome: "rolled_back" | "aborted";
  authorizedBuild: string;
  failedBuild: string;
  quarantinedFingerprint: string | null;
  reason: string;
  createdAt: number;
}>;

/**
 * Written by candidate desktop shell during early startup gate (before spawning sidecar)
 * so watchdog can locate and stop an unready candidate shell even when launched via /usr/bin/open.
 */
export type ReleaseCandidateShellRecord = Readonly<{
  version: 1;
  txId: string;
  pid: number;
  startedAt: number;
  buildId: string;
  bundlePath: string;
}>;

export const OWNER_SOCKET_RELEASE_COMMANDS = Object.freeze([
  "internal.release.probe",
  "internal.release.commit",
  "internal.release.abort",
] as const);

export type OwnerSocketReleaseCommandKind = (typeof OWNER_SOCKET_RELEASE_COMMANDS)[number];

export function isOwnerSocketReleaseCommandKind(kind: string): kind is OwnerSocketReleaseCommandKind {
  return kind === "internal.release.probe" || kind === "internal.release.commit" || kind === "internal.release.abort";
}

export type ReleaseOwnerSocketCommand = Readonly<
  | { kind: "internal.release.probe"; txId: string; challenge: string }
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
