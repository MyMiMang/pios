export type OriginRecord = Readonly<{
  id: string; channel: string; peerScope: string; inboundId: string;
  rawRef: string; rawHash: string; attachmentsJson: string; createdAt: number;
}>;
export type OriginInput = Omit<OriginRecord, "id" | "createdAt">;
export type OriginLinkRecord = Readonly<{ targetKind: string; targetId: string; seq: number; originId: string }>;
export type ProgressCheckpointRecord = Readonly<{
  targetId: string; epoch: number; seq: number; runId: string; rev: number; checkpointJson: string; digest: string;
}>;
/** Empty head = (0,0,0). Revision increases across epochs; sequence restarts at one per epoch. */
export type CommitStepInput = ProgressCheckpointRecord & Readonly<{
  expectedEpoch: number; expectedRev: number; prevSeq: number;
  effect?: EffectReceiptRecord; watch?: WatchStateRecord & { expectedRev: number };
}>;
export type EffectReceiptState = "planned" | "sent" | "confirmed" | "unknown";
export type EffectReceiptRecord = Readonly<{
  actionKey: string; targetId: string; epoch: number; state: EffectReceiptState;
  requestHash: string; resultRef: string | null; updatedAt: number;
}>;
export type ReleaseAttemptPhase = "staged" | "fencing" | "sealed" | "trial" | "committed" | "rolling_back" | "restored" | "aborted";
export type ReleaseAttemptRecord = Readonly<{
  id: string; oldBuild: string; newBuild: string; phase: ReleaseAttemptPhase;
  manifestHash: string; barrierJson: string; deadline: number; rev: number;
}>;
export type WatchStateRecord = Readonly<{
  scope: string; cursor: string; failures: number; nextAt: number; leaseUntil: number; rev: number;
}>;
export type DefectState = "healthy" | "suspect" | "confirmed" | "filed" | "verifying" | "closed";
export type DefectRecord = Readonly<{
  fp: string; state: DefectState; count: number; firstAt: number; lastAt: number;
  nextAt: number; evidenceRef: string; missionId: string | null; rev: number;
}>;
export type QaBuildSource = "bundle" | "staged_runtime" | "git_head";
export type QaTargetIdentity = Readonly<{ buildHash: string; codeHead: string; bundleDigest?: string; buildSource: QaBuildSource; bundleRelPath?: string }>;
export type QaCompletionRequirement = Readonly<{ expectedBuildHash: string; expectedCodeHead?: string; expectedBundleDigest?: string;
  expectedBuildSource?: QaBuildSource; expectedQaRoleIds?: readonly string[] }>;
export type QaReceiptState = "pending" | "testing" | "rejected" | "passed";
export type QaReceiptRecord = Readonly<{
  missionId: string; rev: number; buildHash: string; round: number; departmentId: string;
  actorId: string; state: QaReceiptState; evidenceJson: string;
}>;
