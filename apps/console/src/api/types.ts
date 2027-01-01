import type {
  ApiDiscoveryInput, ApprovalId, ApprovalKind, ArtifactId, ArtifactPreview, ArtifactSummary,
  BrowserLiveFrame, BrowserSessionView, BrowserTarget, ChannelTestResult, ChatLane, CliChannelKind, CliStatus, CompanyCommand, CompanyKind,
  CompanySetup, ConsoleSnapshot, DepartmentId, DepartmentMemoryView, DepartmentView, DiscoveryResult, EventPage,
  DesktopCommand, DesktopExchangeFile, DesktopFileList, DesktopFilePull, DesktopFileRemove, DesktopRuntimeStatusView, DesktopStatus, DesktopView, EvolutionView, FullAccessState, HindsightPatch, HindsightStatus, HostDriverStatus, Identity, ImportBatchNormalizeReply, ImportedFileChunk, ImportedFileRef, ImportedFileSummary, ImportInput, ImportUploadBeginReply, ImportUploadChunkReply, ImportUploadCommitReply, InboxMessage, InTurnMessageReceipt, McpExtensionView,
  McpProbe, McpToolBinding, MemoryId, MemoryPartition, MemoryView, MessageId, MessageInput,
  MessageResult, MissionId, MissionTree, ModelPick, ModelReceipt, ModelRef, PageSummary,
  PiSkillCatalog, PrivateScope, PromotionView, ProposalId, ProposalInput, ProposalView, RoleId,
  RoleProfile, RoleView, RuleBook, RunId, RuntimeQuotaRefreshResult, RuntimeView, SegmentId, SettingsChange, SkillImportInput,
  SkillImportResult, SkillSummary, SkillVersion, StreamPage, SystemLifecycleState, TextPreview, ToolCapabilities,
  ToolPolicy, ToolSwitches, VideoFramesResult, WorkerScene,
} from "@pios/contracts";
import type { CoordinationTransport } from "./coordination-client.ts";
import type { HeadDecisionsTransport } from "./host-head-decisions.ts";
import type { RemotePeerTransport } from "./host-remote.ts";
import type { ConsoleErrorCode } from "./ipc-errors.ts";
import type { PrivateScopeOption } from "./learning-format.ts";
import type { Phase3Transport } from "./phase3-types.ts";
import type { PiExtrasTransport } from "./pi-extras-types.ts";
import type { RemoteWebInfo, RemoteWebSession } from "./remote-web-client.ts";
import type { ExecutionHealthBadge, SelfHealSignal } from "./self-heal-format.ts";
import type { StageCardsTransport } from "./stage-cards-client.ts";

export type NavView = "chat" | "departments" | "files" | "growth";
export type SettingsTab = "general" | "models" | "proxies" | "tools" | "computer" | "skills" | "memory" | "about";
export type ThemePref = "light" | "dark" | "system";
export type TakeoverState = "idle" | "taking" | "taken" | "returning" | "returned";
export type OptimisticSendStatus = "sending" | "confirmed" | "failed";

export interface ChatItem {
  readonly id: string;
  readonly role: "user" | "gm" | "divider";
  readonly time: string;
  readonly createdAt?: number;
  readonly text: string;
  readonly messageId?: MessageId;
  readonly clientId?: string;
  readonly sendStatus?: OptimisticSendStatus;
  readonly sendErrorText?: string;
  readonly inTurnMode?: InTurnMessageReceipt["mode"];
  readonly chatLane?: ChatLane;
  readonly files?: readonly string[];
  readonly importedFileNames?: readonly string[];
  readonly importedFiles?: readonly ImportedFileRef[];
  readonly gmModelLabel?: string;
  readonly receipt?: ModelReceipt;
  readonly missionId?: MissionId;
  readonly approvalId?: ApprovalId;
  readonly isSystemNotice?: boolean;
  readonly isVoiceReply?: boolean;
  readonly proactiveKind?: "reminder" | "ack";
  readonly proactiveTone?: "ok" | "warn";
  readonly isCompletionReceipt?: boolean;
  readonly receiptStatusHint?: string;
  readonly supplementMissionId?: MissionId;
  readonly isPending?: boolean;
  readonly isError?: boolean;
  readonly failureKey?: string;
  readonly diagnosticSummary?: {
    readonly stage: string;
    readonly code: string;
    readonly copyText: string;
  };
}

export interface StreamDraft {
  readonly key: string;
  readonly runId: RunId;
  readonly attempt: number;
  readonly messageId: MessageId | null;
  readonly missionId: MissionId | null;
  readonly roleId?: RoleId;
  readonly roleTitle?: string;
  readonly segmentId?: SegmentId | null;
  readonly chatLane?: ChatLane;
  readonly text: string;
}

export interface ToolTraceEntry {
  readonly callId: string;
  readonly runId: RunId;
  readonly attempt: number;
  readonly roleId: RoleId;
  readonly roleTitle?: string;
  readonly segmentId?: SegmentId | null;
  readonly chatLane?: ChatLane;
  readonly messageId: MessageId | null;
  readonly missionId: MissionId | null;
  readonly tool: string;
  readonly argsSummary: string;
  readonly status: "running" | "ok" | "error";
  readonly outputPreview?: string;
  readonly durationMs?: number;
  readonly startedAt: number;
}

export interface MissionProgressNote {
  readonly missionId: MissionId;
  readonly latestUpdate: string;
  readonly updatedAt: string;
  readonly gmSnapshotLabel: string;
  readonly executionHealth?: ExecutionHealthBadge | null;
  readonly selfHealSignal?: SelfHealSignal | null;
}

export interface ApprovalDisplay {
  readonly id: ApprovalId;
  readonly kind: ApprovalKind;
  readonly missionId: MissionId;
  readonly missionEpoch: number;
  readonly targetRev: number;
  readonly actionDigest: string;
  readonly who: string;
  readonly what: string;
  readonly yesText: string;
  readonly noText: string;
  readonly state: "pending" | "approved" | "rejected" | "cancelled";
  readonly note: string;
}

export interface UnresolvedEffectItem {
  readonly missionId: MissionId;
  readonly missionTitle: string;
  readonly missionEpoch: number;
  readonly runId: RunId;
  readonly effects: readonly string[];
}

export interface TableRowItem {
  readonly cells: readonly [string, string, string];
  readonly tone: "normal" | "warn" | "ok";
}

export interface SpecialistScene {
  readonly roleId: RoleId;
  readonly status: "working" | "done" | "paused";
  readonly statusLabel: string;
  readonly task: string;
  readonly hasBrowser: boolean;
  readonly browserUrl?: string;
  readonly selectedSlot?: string;
  readonly rehearsalIncluded?: boolean;
  readonly takeover: TakeoverState;
  readonly tableRows?: readonly TableRowItem[];
  readonly docPreview?: readonly string[];
  readonly steps: readonly string[];
  readonly liveWorker?: WorkerScene;
  readonly liveBrowser?: BrowserSessionView | null;
  readonly lastPageSummary?: PageSummary | null;
  readonly awaitingTakeover?: boolean;
  readonly screenshotIndex?: number | null;
}

export interface DiffEntry {
  readonly label: string;
  readonly text: string;
  readonly changed: boolean;
}

export interface FileDetail {
  readonly artifactId: ArtifactId;
  readonly projectTitle: string;
  readonly author: string;
  readonly modelUsed: string;
  readonly updatedAt: string;
  readonly summary: string;
  readonly rows: readonly (readonly [string, string, string])[];
  readonly diffV1?: readonly DiffEntry[];
  readonly diffV2?: readonly DiffEntry[];
}

export interface GrowthLearning {
  readonly id: string;
  readonly title: string;
  readonly status: "pending" | "active" | "reverted";
  readonly problem: string;
  readonly solution: string;
  readonly testResult: string | null;
}

export interface BossRule {
  readonly id: string;
  readonly text: string;
  readonly enabled: boolean;
}

export interface AgyAccountItem {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly note: string;
}

export interface ConsoleSettings {
  readonly agyActive: string;
  readonly agyAccounts: readonly AgyAccountItem[];
  readonly proxyOn: boolean;
  readonly proxyText: string;
  readonly builtinBrowser: boolean;
  readonly assistantDesktop: boolean;
  readonly hostControl: boolean;
  readonly askBeforeOutbound: boolean;
  readonly askBeforeEditFile: boolean;
  readonly deptMemoryOn: boolean;
  readonly sharedExpOn: boolean;
}

export interface ConsoleProjection {
  readonly initialized: boolean;
  readonly runtimeView: RuntimeView | null;
  readonly cliStatus: CliStatus | null;
  readonly toolPolicy: ToolPolicy | null;
  readonly toolCapabilities: ToolCapabilities | null;
  readonly hostDriverStatus: HostDriverStatus | null;
  readonly importedFiles: readonly ImportedFileSummary[];
  readonly skills: readonly SkillSummary[];
  readonly skillCatalog: PiSkillCatalog | null;
  readonly mcpExtensions: readonly McpExtensionView[];
  readonly ruleBook: RuleBook | null;
  readonly evolution: EvolutionView | null;
  readonly privateScopes: readonly PrivateScopeOption[];
  readonly workerScenes: readonly WorkerScene[];
  readonly completedFinalArtifactIds: readonly ArtifactId[];
  readonly snapshot: ConsoleSnapshot;
  readonly messageResults?: Readonly<Record<string, MessageResult>>;
  readonly artifacts: readonly ArtifactSummary[];
  readonly missionTrees: Readonly<Record<string, MissionTree>>;
  readonly completedMissionTrees?: Readonly<Record<string, MissionTree>>;
  readonly unresolvedEffects: readonly UnresolvedEffectItem[];
  readonly chat: readonly ChatItem[];
  readonly missionNotes: Readonly<Record<string, MissionProgressNote>>;
  readonly approvals: readonly ApprovalDisplay[];
  readonly scenes: Readonly<Record<string, SpecialistScene>>;
  readonly fileDetails: Readonly<Record<string, FileDetail>>;
  readonly learnings: readonly GrowthLearning[];
  readonly rules: readonly BossRule[];
  readonly settings: ConsoleSettings;
  readonly allPaused: boolean;
}

export interface HireInput {
  readonly departmentId: DepartmentId;
  readonly name: string;
  readonly model: ModelPick;
  readonly task: string;
}

export type DesktopAction = DesktopCommand & { kind: Exclude<DesktopCommand["kind"], "desktop.view"> };
export interface DesktopTransport {
  execute(command: DesktopAction): Promise<DesktopStatus>;
  view(): Promise<DesktopView>;
  listFiles?(): Promise<DesktopFileList>;
  pushFile?(name: string, dataBase64: string): Promise<DesktopExchangeFile>;
  pullFile?(name: string): Promise<DesktopFilePull>;
  removeFile?(name: string): Promise<DesktopFileRemove>;
  getAutoStart?(): Promise<Readonly<{ enabled: boolean }>>;
  setAutoStart?(enabled: boolean): Promise<Readonly<{ enabled: boolean }>>;
  runtimeStatus?(): Promise<DesktopRuntimeStatusView>;
  runtimeInstall?(proxyId?: string | null): Promise<DesktopRuntimeStatusView>;
  runtimeCancel?(): Promise<DesktopRuntimeStatusView>;
  runtimeOpen?(): Promise<DesktopRuntimeStatusView>;
}

export interface HindsightTransport {
  status(): Promise<HindsightStatus>;
  configure(patch: HindsightPatch): Promise<HindsightStatus>;
  install(): Promise<HindsightStatus>;
  cancel(): Promise<HindsightStatus>;
  start(): Promise<HindsightStatus>;
  stop(): Promise<HindsightStatus>;
  rebuild(): Promise<HindsightStatus>;
  consolidate(): Promise<HindsightStatus>;
}

export interface PermissionsTransport {
  get(): Promise<FullAccessState>;
  set(enabled: boolean, expectedRev: number): Promise<FullAccessState>;
}

export type ChannelUpdateChange = Extract<SettingsChange, { kind: "channel.update" }>;

export interface ConsoleTransport {
  readonly mode: "host" | "demo";
  readonly topology?: "desktop" | "remote";
  readonly desktop?: DesktopTransport;
  readonly hindsight?: HindsightTransport;
  readonly permissions?: PermissionsTransport;
  readonly pi?: PiExtrasTransport;
  readonly phase3?: Phase3Transport;
  readonly coordination?: CoordinationTransport;
  readonly stageCards?: StageCardsTransport;
  readonly remote?: RemotePeerTransport;
  readonly headDecisions?: HeadDecisionsTransport;
  load(opts?: { readonly full?: boolean }): Promise<ConsoleProjection>;
  forceFullSync?(): Promise<ConsoleProjection>;
  invalidateToolsCache?(): void;
  refreshRuntimeView?(): Promise<ConsoleProjection>;
  refreshScenes?(): Promise<ConsoleProjection>;
  initializeCompany?(setup: CompanySetup): Promise<ConsoleProjection>;
  changeSettings?(change: SettingsChange): Promise<ConsoleProjection>;
  updateChannel?(change: ChannelUpdateChange): Promise<ConsoleProjection>;
  clearAccountCooldown?(channel: string, accountId?: string): Promise<ConsoleProjection>;
  discoverChannelModels?(input: ApiDiscoveryInput): Promise<DiscoveryResult>;
  testChannel?(input: ApiDiscoveryInput & { readonly modelId?: string }): Promise<ChannelTestResult>;
  removeChannel?(channelId: string, expectedRevision: number): Promise<ConsoleProjection>;
  getCliStatus?(): Promise<CliStatus>;
  installCli?(channelKind: CliChannelKind, proxyId?: string | null): Promise<CliStatus>;
  cancelCli?(channelKind: CliChannelKind, accountId?: string): Promise<CliStatus>;
  startCliLogin?(channel: string, accountId: string): Promise<CliStatus>;
  cancelCliLogin?(channel: string, accountId: string): Promise<CliStatus>;
  probeCli?(
    channel: string,
    accountId: string,
    syncChannel?: boolean,
  ): Promise<{ readonly status: CliStatus; readonly projection: ConsoleProjection }>;
  refreshRuntimeQuota?(
    channel?: string,
    accountId?: string,
  ): Promise<RuntimeQuotaRefreshResult & { readonly projection: ConsoleProjection }>;
  logoutCli?(channel: string, accountId: string): Promise<CliStatus>;
  setToolPolicy?(expectedRev: number, patch: Partial<ToolSwitches>): Promise<ConsoleProjection>;
  getToolCapabilities?(): Promise<ToolCapabilities>;
  getHostDriverStatus?(): Promise<HostDriverStatus>;
  installHostDriver?(proxyId?: string | null, mirror?: string | null): Promise<HostDriverStatus>;
  cancelHostDriver?(): Promise<HostDriverStatus>;
  uninstallHostDriver?(): Promise<HostDriverStatus>;
  readArtifact?(id: ArtifactId): Promise<ArtifactPreview>;
  putImport?(input: ImportInput): Promise<{ readonly item: ImportedFileSummary; readonly projection: ConsoleProjection }>;
  listImports?(): Promise<readonly ImportedFileSummary[]>;
  readImport?(id: string): Promise<ImportedFileSummary & TextPreview>;
  readImportChunk?(id: string, offsetBytes?: number, maxBytes?: number): Promise<ImportedFileChunk>;
  beginImportUpload?(input: {
    readonly name: string;
    readonly mediaType: string;
    readonly totalBytes: number;
  }): Promise<ImportUploadBeginReply>;
  pushImportUploadChunk?(input: {
    readonly uploadId: string;
    readonly offsetBytes: number;
    readonly dataBase64: string;
  }): Promise<ImportUploadChunkReply>;
  commitImportUpload?(input: {
    readonly uploadId: string;
    readonly autoTransform?: boolean;
  }): Promise<{ readonly reply: ImportUploadCommitReply; readonly projection?: ConsoleProjection }>;
  normalizeImportBatch?(items: readonly ImportedFileRef[]): Promise<ImportBatchNormalizeReply>;
  readVideoFrames?(id: string, maxFrames?: number): Promise<VideoFramesResult>;
  removeImport?(id: string): Promise<ConsoleProjection>;
  listSkills?(): Promise<readonly SkillSummary[]>;
  getSkill?(id: string, version?: number): Promise<SkillVersion>;
  publishSkill?(id: string, body: string, expectedVersion: number): Promise<{ readonly version: SkillVersion; readonly projection: ConsoleProjection }>;
  getSkillCatalog?(): Promise<PiSkillCatalog>;
  importSkill?(input: SkillImportInput): Promise<{ readonly result: SkillImportResult; readonly projection: ConsoleProjection }>;
  listMcp?(): Promise<readonly McpExtensionView[]>;
  putMcp?(input: {
    readonly id: string;
    readonly endpoint: string;
    readonly token?: string;
    readonly tools: readonly McpToolBinding[];
  }): Promise<{ readonly extension: McpExtensionView; readonly projection: ConsoleProjection }>;
  removeMcp?(id: string): Promise<ConsoleProjection>;
  testMcp?(input: { readonly id?: string; readonly endpoint: string; readonly token?: string }): Promise<McpProbe>;
  createDepartment?(name: string, charter: string, head: RoleProfile): Promise<{ readonly department: DepartmentView; readonly projection: ConsoleProjection }>;
  updateDepartment?(departmentId: DepartmentId, expectedRev: number, name: string, charter: string): Promise<{ readonly department: DepartmentView; readonly projection: ConsoleProjection }>;
  hireRole?(departmentId: DepartmentId, expectedDepartmentRev: number, profile: RoleProfile): Promise<{ readonly role: RoleView; readonly projection: ConsoleProjection }>;
  updateRole?(roleId: RoleId, expectedRev: number, profile: RoleProfile): Promise<{ readonly role: RoleView; readonly projection: ConsoleProjection }>;
  retireRole?(roleId: RoleId, expectedRev: number): Promise<{ readonly role: RoleView; readonly projection: ConsoleProjection }>;
  archiveDepartment?(departmentId: DepartmentId, expectedRev: number): Promise<{ readonly department: DepartmentView; readonly projection: ConsoleProjection }>;
  updateAllowedModels?(models: readonly ModelRef[], expectedRulesEpoch: number): Promise<ConsoleProjection>;
  submitMessage?(message: MessageInput): Promise<{ readonly projection: ConsoleProjection; readonly receipt: InboxMessage }>;
  submitMessageFast?(message: MessageInput): Promise<{ readonly projection: ConsoleProjection; readonly receipt: InboxMessage }>;
  dispatch(command: CompanyCommand): Promise<ConsoleProjection>;
  missionTree?(missionId: MissionId): Promise<MissionTree | null>;
  eventsAfter?(cursor: number, waitMs?: number): Promise<EventPage>;
  approvalAuditPage?(cursor: number): Promise<EventPage>;
  streamAfter?(cursor: number, bootId?: string, waitMs?: number): Promise<StreamPage>;
  messageResult?(messageId: MessageId): Promise<MessageResult>;
  listArtifacts?(missionId?: MissionId): Promise<readonly ArtifactSummary[]>;
  acceptArtifact?(id: ArtifactId, note: string): Promise<ConsoleProjection>;
  exportArtifact?(id: ArtifactId): Promise<{ readonly encoding: "base64"; readonly data: string }>;
  requestArtifactRevision?(
    id: ArtifactId,
    clientId: string,
    instruction: string,
  ): Promise<{ readonly projection: ConsoleProjection; readonly receipt: InboxMessage }>;
  takeoverBrowser?(
    runId: RunId,
    missionId: MissionId,
    expectedEpoch: number,
  ): Promise<{ readonly projection: ConsoleProjection; readonly session: BrowserSessionView }>;
  releaseBrowser?(
    runId: RunId,
    missionId: MissionId,
    expectedEpoch: number,
  ): Promise<{ readonly projection: ConsoleProjection; readonly summary: PageSummary }>;
  getBrowserFrame?(target: BrowserTarget): Promise<BrowserLiveFrame | null>;
  confirmEffects?(missionId: MissionId, runId: RunId, expectedEpoch: number, note: string): Promise<ConsoleProjection>;
  cancelMission?(missionId: MissionId, expectedEpoch: number): Promise<ConsoleProjection>;
  restoreMission?(missionId: MissionId, expectedEpoch: number, note?: string): Promise<ConsoleProjection>;
  putRule?(input: {
    readonly expectedRulesEpoch: number;
    readonly companyKind: CompanyKind;
    readonly title: string;
    readonly content: string;
    readonly id?: MemoryId;
    readonly expectedRev?: number;
  }): Promise<ConsoleProjection>;
  toggleRuleEntry?(input: {
    readonly id: MemoryId;
    readonly expectedRev: number;
    readonly expectedRulesEpoch: number;
    readonly enabled: boolean;
  }): Promise<ConsoleProjection>;
  revokeMemory?(input: {
    readonly id: MemoryId;
    readonly expectedRev: number;
    readonly expectedRulesEpoch: number;
  }): Promise<ConsoleProjection>;
  searchMemory?(input: {
    readonly query: string;
    readonly layer?: MemoryPartition["layer"];
    readonly scope?: PrivateScope;
    readonly limit?: number;
  }): Promise<readonly MemoryView[]>;
  promoteMemory?(input: {
    readonly id: MemoryId;
    readonly expectedRev: number;
    readonly title: string;
    readonly content: string;
  }): Promise<{ readonly projection: ConsoleProjection; readonly promotion: PromotionView }>;
  listDepartmentMemories?(input?: {
    readonly departmentId?: DepartmentId;
    readonly query?: string;
    readonly limit?: number;
    readonly includeDisabled?: boolean;
  }): Promise<readonly DepartmentMemoryView[]>;
  toggleDepartmentMemory?(input: {
    readonly id: MemoryId;
    readonly departmentId: DepartmentId;
    readonly enabled: boolean;
  }): Promise<DepartmentMemoryView>;
  revokeDepartmentMemory?(input: {
    readonly id: MemoryId;
    readonly departmentId: DepartmentId;
  }): Promise<Readonly<{ readonly id: MemoryId; readonly departmentId: DepartmentId; readonly revoked: true }>>;
  proposeEvolution?(
    clientId: string,
    proposal: ProposalInput,
  ): Promise<{ readonly projection: ConsoleProjection; readonly proposal: ProposalView }>;
  verifyEvolution?(
    id: ProposalId,
    expectedRev: number,
  ): Promise<{ readonly projection: ConsoleProjection; readonly proposal: ProposalView }>;
  trialEvolution?(
    id: ProposalId,
    expectedRev: number,
    limit: number,
    expiresAt: number,
  ): Promise<{ readonly projection: ConsoleProjection; readonly proposal: ProposalView }>;
  adoptEvolution?(
    id: ProposalId,
    expectedRev: number,
  ): Promise<{ readonly projection: ConsoleProjection; readonly proposal: ProposalView }>;
  revertEvolution?(
    id: ProposalId,
    expectedRev: number,
  ): Promise<{ readonly projection: ConsoleProjection; readonly proposal: ProposalView }>;
  dismissEvolution?(
    id: ProposalId,
    expectedRev: number,
  ): Promise<{ readonly projection: ConsoleProjection; readonly proposal: ProposalView }>;
  hireSpecialist(input: HireInput): Promise<{ projection: ConsoleProjection; newRoleId: RoleId }>;
  swapRoleModel(roleId: RoleId, model: ModelPick): Promise<ConsoleProjection>;
  setTakeover(roleId: RoleId, next: TakeoverState, stepNote?: string): Promise<ConsoleProjection>;
  updateBrowserScene(roleId: RoleId, patch: { selectedSlot?: string; rehearsalIncluded?: boolean }): Promise<ConsoleProjection>;
  reviseFile(artifactId: ArtifactId, instructions: string): Promise<{ projection: ConsoleProjection; newArtifactId: ArtifactId }>;
  setLearningStatus(id: string, status: GrowthLearning["status"]): Promise<ConsoleProjection>;
  testLearning(id: string): Promise<ConsoleProjection>;
  addRule(text: string): Promise<ConsoleProjection>;
  toggleRule(id: string): Promise<ConsoleProjection>;
  deleteRule(id: string): Promise<ConsoleProjection>;
  toggleSetting(key: keyof Pick<ConsoleSettings,
    "proxyOn" | "builtinBrowser" | "assistantDesktop" | "hostControl"
    | "askBeforeOutbound" | "askBeforeEditFile" | "deptMemoryOn" | "sharedExpOn"
  >): Promise<ConsoleProjection>;
  switchAgyAccount(accountId: string): Promise<ConsoleProjection>;
  pauseAll(): Promise<ConsoleProjection>;
  resumeAll(): Promise<ConsoleProjection>;
  getSystemLifecycleStatus?(): Promise<SystemLifecycleState>;
  loadScenario?(scenario: "default" | "empty" | "onboarding"): Promise<ConsoleProjection>;
}

export type HostGateStatus =
  | { readonly state: "checking"; readonly recoveringRestart?: boolean }
  | { readonly state: "external" }
  | { readonly state: "blocked"; readonly errorCode?: ConsoleErrorCode; readonly retryAfterMs?: number }
  | { readonly state: "remote_pair"; readonly remoteInfo: RemoteWebInfo; readonly reason?: string }
  | {
    readonly state: "ready";
    readonly identity: Identity | null;
    readonly transport: ConsoleTransport;
    readonly remoteSession?: RemoteWebSession;
  };
