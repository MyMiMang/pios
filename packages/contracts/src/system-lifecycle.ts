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
