import type { HeadDecisionCommand, HeadDecisionReplies, HeadDecisionRecord } from "./head-decisions.ts";
import type { SystemLifecycleCommand, SystemLifecycleFrame, SystemLifecycleReplies } from "./system-lifecycle.ts";
import type { RemoteAndPeerCommand, RemoteAndPeerReplies } from "./remote.ts";
import type { VoiceModeFrame } from "./voice-control-mode.ts";
import type { CoordinationCommand, CoordinationReplies, WorkFrame } from "./coordination.ts";
import { PRODUCT_MANIFEST } from "./product.ts";
import type { HindsightCommand, HindsightReplies, LearningCommand, LearningReplies } from "./learning.ts";
import type { PermissionsCommand, PermissionsReplies } from "./permissions.ts";
import type {
  DesktopCommand, DesktopFilesCommand, DesktopFilesReplies, DesktopPrefsCommand, DesktopPrefsReplies, DesktopReplies, DesktopRuntimeCommand, DesktopRuntimeReplies,
} from "./desktop.ts";
import type { ToolsCommand, ToolsReplies } from "./tools.ts";
import type { ToolsAdminCommand, ToolsAdminReplies } from "./tools-admin.ts";
import type { PiFeaturesCommand, PiFeaturesReplies } from "./pi-features.ts";
import type { Phase3Command, Phase3Replies } from "./phase3.ts";
import type { AssistantVaultCommand, AssistantVaultReplies } from "./vault.ts";
import type { CompanyCommand } from "./commands.ts";
import type { StageCardCommand, StageCardFrame, StageCardReplies } from "./stage-cards.ts";
import type { ModelRouteSnapshot, Run } from "./work.ts";
import type { MessageId, MissionId, RoleId, RunId, SegmentId, UtcMillis } from "./organization.ts";

export type ChannelKind = "openai" | "openai-compatible" | "openai-responses" | "anthropic" | "gemini"
  | "antigravity" | "codex" | "claude-code" | "opencode" | "muse";
export const CLI_KINDS = Object.freeze(["antigravity", "codex", "claude-code", "opencode", "muse"] as const);
export type CliChannelKind = typeof CLI_KINDS[number];
export type ApiChannelKind = Exclude<ChannelKind, CliChannelKind>;
export function isCliKind(kind: unknown): kind is CliChannelKind {
  return CLI_KINDS.some(k => k === kind);
}
export function isSettingsCommandName(name: string) {
  return /^(?:cli|account|runtime|channel|proxy)(?:\.|__)/i.test(name.normalize("NFKC"));
}
export type RuntimePlatform = "linux" | "darwin" | "win32";
export type ChannelCapabilities = Readonly<{
  supportsTools: boolean; supportsStreaming: boolean; exactThinkingLevels: readonly string[];
  supportsFast: boolean; nativeExecution: boolean; requiresIsolatedHome: boolean;
  supportsAbort: boolean; supportsImageInput: boolean;
  /** A capability of this particular route, never a promise about remote retention. */
  history: "ephemeral" | "retained" | "unknown";
}>;
export type ModelDefinition = Readonly<{
  id: string; platform: RuntimePlatform; capabilities: ChannelCapabilities;
  contextLimit?: number; defaultReasoningEffort?: string;
  /** Only catalog-confirmed Antigravity family members. No suffix parsing. */
  family?: Readonly<{ base: string | null; variants: Readonly<Record<string, string>> }>;
}>;
export type PromptCacheKeyMode = "auto" | "enabled" | "disabled";
export type ChannelDefinition = Readonly<{
  id: string; title?: string; kind: ChannelKind; models: readonly ModelDefinition[];
  /** Complete POST resource. For Gemini use the literal {model} in the path. */
  endpoint?: string;
  /** User-declared per-model fast/priority support overrides (only valid on fast-capable channel kinds). */
  readonly fastOverrides?: Readonly<Record<string, boolean>>;
  readonly promptCacheKeyMode?: PromptCacheKeyMode;
}>;
export type AccountProfile = Readonly<{
  channel: string; id: string; auth: "google_official" | "managed" | "api_key" | "anonymous";
  proxyId: string | null;
}>;
export type ProxyProfile = Readonly<{ id: string; url: string }>;
export type AccountCooldownReason = "quota_exhausted" | "rate_limited" | "upstream_unavailable";
export type QuotaState = "available" | "exhausted" | "probe_failed" | "unsupported" | "logged_out" | "unchecked";
export type QuotaSource = "active_probe" | "response_header" | "cache";
export type AccountHealth = "healthy" | "cooldown" | "exhausted" | "logged_out" | "error" | "unchecked";
export type AccountBalance = Readonly<{ currency: string; amount: number | null; granted?: number | null; toppedUp?: number | null; label?: string | null }>;
export type UnifiedAccountQuota = Readonly<{
  state: QuotaState; reason: string | null; source: QuotaSource; tier: string | null;
  fetchedAt: number | null; groups: readonly UnifiedQuotaGroup[]; balance: AccountBalance | null;
}>;
export type RuntimeView = Readonly<{
  revision: number; channels: readonly ChannelDefinition[];
  failover: Readonly<Record<string, boolean>>;
  accounts: readonly (AccountProfile & Readonly<{
    active: boolean; generation: number; configured: boolean; profileRef: string;
    priority?: number; health?: AccountHealth; quota?: UnifiedAccountQuota;
    readonly identity?: string | null;
    cooldownUntil: number | null; cooldownReason: AccountCooldownReason | null;
  }>)[];
  proxies: readonly ProxyProfile[];
}>;
/** Host projections always include these fields; older demo/snapshot inputs may omit them. */
export type LiveRuntimeView = Omit<RuntimeView, "accounts"> & Readonly<{
  accounts: readonly (RuntimeView["accounts"][number] & Readonly<{
    priority: number; health: AccountHealth; quota: UnifiedAccountQuota;
  }>)[];
}>;
export type SettingsChange = Readonly<{ expectedRevision: number } & (
  | { kind: "channel.failover.set"; channel: string; autoFailover: boolean; order?: readonly string[] }
  | { kind: "channel.put"; channel: ChannelDefinition }
  | {
      kind: "channel.update"; channelId: string; channel: ChannelDefinition;
      confirmEndpointChange?: boolean;
      accountUpdates?: readonly Readonly<{
        id: string; auth: "api_key" | "anonymous"; proxyId: string | null; secret?: string;
      }>[];
    }
  | { kind: "channel.remove"; channelId: string }
  | { kind: "account.put"; account: AccountProfile; secret?: string }
  | { kind: "account.select"; channel: string; accountId: string; drain: "wait" | "cancel" }
  | { kind: "account.remove"; channel: string; accountId: string }
  | { kind: "proxy.put"; proxy: ProxyProfile }
  | { kind: "proxy.remove"; proxyId: string }
)>;
export type ApiDiscoveryInput = Readonly<{
  channelKind: ApiChannelKind; endpoint: string; channelId?: string; accountId?: string;
  secret?: string; anonymous?: boolean; proxyId?: string | null; confirmEndpointChange?: boolean;
}>;
export type DiscoveredModel = Readonly<{
  id: string; displayName?: string; supportsImageInput?: boolean;
  exactThinkingLevels?: readonly string[]; supportsFast?: boolean;
}>;
export type DiscoveryResult = Readonly<{
  resolvedEndpoint: string; modelsUrl: string; models: readonly DiscoveredModel[];
}>;
export type ChannelTestResult = Readonly<{
  ok: true; latencyMs: number; modelCount: number; resolvedEndpoint: string;
}>;
export type DiscoveryCommand = ApiDiscoveryInput & Readonly<
  | { kind: "channel.models.discover" }
  | { kind: "channel.test"; modelId?: string }
>;
export type InstallProgress = Readonly<{
  phase: "downloading" | "verifying" | "extracting" | "ready" | "error";
  downloadedBytes: number; totalBytes: number | null;
}>;
export type CliQuotaWindow = "5h" | "weekly" | "daily" | "other";
export type CliQuotaBucket = Readonly<{
  id: string;
  window: CliQuotaWindow;
  label: string;
  remainingPercent: number;
  resetAt: string | null;
}>;
export type CliQuotaGroup = Readonly<{
  name: string;
  buckets: readonly CliQuotaBucket[];
}>;
export type UnifiedQuotaGroup = Readonly<{
  name: string; buckets: readonly (Omit<CliQuotaBucket, "remainingPercent"> & Readonly<{
    remainingPercent: number | null; remaining?: number; limit?: number;
  }>)[];
}>;
export type CliAccountQuota = Readonly<{
  tier: string | null;
  fetchedAt: number;
  groups: readonly CliQuotaGroup[];
}>;
export type CliAccountStatus = Readonly<{
  loggedIn: boolean; state: "unknown" | "logging_in" | "probing" | "logged_in" | "logged_out" | "error";
  lastCheckedAt: number | null; modelCount: number; error: import("./ipc.ts").ErrorCode | null;
  readonly identity?: string | null; readonly quota?: CliAccountQuota | null;
  quotaState?: QuotaState; quotaReason?: string | null; quotaSource?: QuotaSource; unifiedQuota?: UnifiedAccountQuota;
  credentialsPresent?: boolean; models: readonly ModelDefinition[];
}>;
export type CliChannelStatus = Readonly<{
  installed: boolean; version: string | null; availableVersion: string | null;
  operation: "install" | "login" | "probe" | null; channel: string | null; accountId: string | null;
  progress: InstallProgress | null; error: import("./ipc.ts").ErrorCode | null;
  accounts: Readonly<Record<string, CliAccountStatus>>;
}>;
export type CliStatus = Readonly<Record<CliChannelKind, CliChannelStatus>>;
export type CliTarget = Readonly<{ channel: string; accountId: string }>;
export type CliCommand = Readonly<
  | { kind: "cli.status" }
  | { kind: "cli.install"; channelKind: CliChannelKind; proxyId?: string | null }
  | { kind: "cli.cancel"; channelKind: CliChannelKind; accountId?: string }
  | ({ kind: "cli.login.start" | "cli.login.cancel" | "cli.logout" } & CliTarget)
  | ({ kind: "cli.probe"; syncChannel?: boolean } & CliTarget)
>;
export type ProbeResult = Readonly<{ status: CliStatus; runtimeView: RuntimeView }>;
export type RuntimeQuotaRefreshResult = Readonly<{ runtimeView: LiveRuntimeView; cliStatus: CliStatus; refreshedCount: number; failedCount: number }>;
export type RuntimeCommand = SettingsChange | DiscoveryCommand | CliCommand | Readonly<
  | { kind: "runtime.view" }
  | { kind: "runtime.quota.refresh"; channel?: string; accountId?: string }
  | { kind: "account.cooldown.clear"; channel: string; accountId?: string }
  | { kind: "stream.after"; cursor: number; limit?: number; waitMs?: number; bootId?: string }
  | { kind: "message.result"; messageId: MessageId }
>;
export type BusinessCommand = CompanyCommand | RuntimeCommand | ToolsCommand | LearningCommand | HindsightCommand | PermissionsCommand
  | ToolsAdminCommand | DesktopCommand | DesktopFilesCommand | DesktopPrefsCommand | DesktopRuntimeCommand | PiFeaturesCommand | Phase3Command
  | AssistantVaultCommand | CoordinationCommand | StageCardCommand | RemoteAndPeerCommand | HeadDecisionCommand | SystemLifecycleCommand;
export const BUSINESS_PATH = PRODUCT_MANIFEST.commandPath;
export type FastState = Readonly<{
  requested: boolean; dispatched: boolean; observed: "fast" | "standard" | "unconfirmed";
}>;
export type Usage = Readonly<{
  inputTokens: number | null; outputTokens: number | null;
  cachedInputTokens?: number | null; cacheWriteTokens?: number | null;
}>;
export const MAX_MODEL_CALLS = 256;
export type CallObservation = Readonly<{ reportedModel: string | null; fast: FastState; usage: Usage }>;
export type ModelReceipt = Readonly<{
  route: ModelRouteSnapshot; usage: Usage; calls: number; observations: readonly CallObservation[];
}>;
export type RunOutput = Readonly<{
  runId: RunId; messageId: MessageId | null; missionId: MissionId | null; text: string;
  receipt: ModelReceipt; createdAt: number;
}>;
/** Short-lived, boot-local deltas; durable reconciliation uses console.snapshot + events.after. */
export type RunFrame = Readonly<{
  seq: number; runId: RunId; attempt: number; missionId: MissionId | null; messageId: MessageId | null;
  kind: "started" | "delta" | "settled"; text: string;
  readonly roleId?: RoleId; readonly roleTitle?: string; readonly segmentId?: SegmentId | null;
  readonly chatLane?: import("./coordination.ts").ChatLane;
}>;
export type ToolTraceFrame = Readonly<{
  seq: number; kind: "tool.start" | "tool.end";
  runId: RunId; attempt: number; missionId: MissionId | null; messageId: MessageId | null;
  roleId: RoleId; readonly roleTitle?: string; readonly segmentId?: SegmentId | null;
  readonly chatLane?: import("./coordination.ts").ChatLane;
  callId: string; tool: string; argsSummary: string; status: "running" | "ok" | "error";
  readonly outputPreview?: string; readonly durationMs?: number; text: "";
}>;
export type HostActionFrame = Readonly<{
  seq: number; kind: "host.action"; runId: RunId; attempt: number; missionId: MissionId | null;
  messageId: MessageId | null; callId: string; phase: "started" | "ended"; text: "";
}>;
export type StreamFrame = VoiceModeFrame | HostActionFrame | RunFrame | ToolTraceFrame | WorkFrame | StageCardFrame | SystemLifecycleFrame | Readonly<{
  seq: number; kind: "head.decision.changed"; id: string; missionId: MissionId; state: HeadDecisionRecord["state"];
  runId: null; attempt: 0; messageId: null; text: "";
}> | Readonly<{
  seq: number; kind: "runtime.changed"; channel: string;
  runId: null; attempt: 0; missionId: null; messageId: null; text: "";
}> | Readonly<{
  seq: number; kind: "hindsight.changed" | "desktop.changed" | "voice.asr.changed" | "voice.tts.changed" | "voice.kws.changed";
  runId: null; attempt: 0; missionId: null; messageId: null; text: "";
}> | Readonly<{
  seq: number; kind: "permissions.changed";
  runId: null; attempt: 0; missionId: null; messageId: null; text: "";
}> | Readonly<{
  seq: number; kind: "driver.changed";
  runId: null; attempt: 0; missionId: null; messageId: null; text: "";
}> | Readonly<{
  seq: number; kind: "cli.changed"; channelKind: CliChannelKind;
  runId: null; attempt: 0; missionId: null; messageId: null; text: "";
}> | Readonly<{
  seq: number; kind: "chat.approval"; approvalId: string; tool: string; summary: string;
  runId: RunId; attempt: number; missionId: null; messageId: MessageId | null; text: string;
}>;
export type StreamPage = Readonly<{
  bootId: string; frames: readonly StreamFrame[]; nextCursor: number; gap: boolean; watermark: number;
}>;
/** A ledger acknowledgment, not a model receipt or a run. */
export type MissionSupplementReceipt = Readonly<{
  messageId: MessageId; missionId: MissionId; cursor: number;
  epoch: number; revision: number; text: string; createdAt: number;
}>;
export type InTurnMessageReceipt = Readonly<{
  messageId: MessageId; parentMessageId: MessageId; runId: RunId; mode: "steer" | "follow_up"; createdAt: UtcMillis;
}>;
export type MessageResult = Readonly<{
  runs: readonly Run[]; outputs: readonly RunOutput[]; supplementReceipt?: MissionSupplementReceipt;
}>;

export type BusinessReplies = {
  "console.snapshot": import("./views.ts").ConsoleSnapshot;
  "events.after": import("./views.ts").EventPage;
  "company.initialize": import("./organization.ts").Company;
  "message.submit": import("./work.ts").InboxMessage;
  "executive.configure": import("./organization.ts").RoleView;
  "company.models": import("./organization.ts").Company;
  "segment.turn": import("./organization.ts").SegmentId;
  "department.view": readonly import("./organization.ts").DepartmentView[];
  "mission.tree": import("./views.ts").MissionTree;
  "mission.pause": import("./work.ts").PauseResult;
  "mission.restore": import("./work.ts").Mission;
  "mission.resume": import("./work.ts").Mission;
  "mission.cancel": import("./work.ts").Mission;
  "decision.respond": import("./work.ts").ApprovalCard;
  "effects.confirm": Run;
  "artifact.accept": import("./work.ts").ArtifactSummary;
  "artifact.export": Readonly<{ encoding: "base64"; data: string }>;
  "artifact.list": readonly import("./work.ts").ArtifactSummary[];
  "runtime.view": LiveRuntimeView;
  "runtime.quota.refresh": RuntimeQuotaRefreshResult;
  "account.cooldown.clear": RuntimeView;
  "channel.models.discover": DiscoveryResult;
  "channel.test": ChannelTestResult;
  "cli.probe": ProbeResult;
  "message.result": MessageResult;
  "stream.after": StreamPage;
} & Record<SettingsChange["kind"], LiveRuntimeView> & Record<Exclude<CliCommand["kind"], "cli.probe">, CliStatus>
  & ToolsReplies & LearningReplies & HindsightReplies & PermissionsReplies & ToolsAdminReplies & DesktopReplies & DesktopFilesReplies
  & DesktopPrefsReplies & DesktopRuntimeReplies & PiFeaturesReplies & Phase3Replies & AssistantVaultReplies & CoordinationReplies & StageCardReplies & RemoteAndPeerReplies & HeadDecisionReplies & SystemLifecycleReplies;
export type BusinessReply<T extends BusinessCommand> = BusinessReplies[T["kind"]];
