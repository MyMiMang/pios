import { PRODUCT_MANIFEST } from "./product.ts";
import type { LearningCommand, LearningReplies } from "./learning.ts";
import type { ToolsCommand, ToolsReplies } from "./tools.ts";
import type { CompanyCommand } from "./commands.ts";
import type { ModelRouteSnapshot, Run } from "./work.ts";
import type { MessageId, MissionId, RunId } from "./organization.ts";

export type ChannelKind = "openai" | "openai-compatible" | "openai-responses" | "anthropic" | "gemini"
  | "antigravity" | "codex" | "claude-code" | "opencode";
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
  /** Only catalog-confirmed Antigravity family members. No suffix parsing. */
  family?: Readonly<{ base: string | null; variants: Readonly<Record<string, string>> }>;
}>;
export type ChannelDefinition = Readonly<{
  id: string; kind: ChannelKind; models: readonly ModelDefinition[];
  /** Complete POST resource. For Gemini use the literal {model} in the path. */
  endpoint?: string;
}>;
export type AccountProfile = Readonly<{
  channel: string; id: string; auth: "google_official" | "managed" | "api_key" | "anonymous";
  proxyId: string | null;
}>;
export type ProxyProfile = Readonly<{ id: string; url: string }>;
export type RuntimeView = Readonly<{
  revision: number; channels: readonly ChannelDefinition[];
  accounts: readonly (AccountProfile & { active: boolean; generation: number; configured: boolean; profileRef: string })[];
  proxies: readonly ProxyProfile[];
}>;
export type SettingsChange = Readonly<{ expectedRevision: number } & (
  | { kind: "channel.put"; channel: ChannelDefinition }
  | { kind: "account.put"; account: AccountProfile; secret?: string }
  | { kind: "account.select"; channel: string; accountId: string; drain: "wait" | "cancel" }
  | { kind: "account.remove"; channel: string; accountId: string }
  | { kind: "proxy.put"; proxy: ProxyProfile }
  | { kind: "proxy.remove"; proxyId: string }
)>;
export type RuntimeCommand = SettingsChange | Readonly<
  | { kind: "runtime.view" }
  | { kind: "stream.after"; cursor: number; limit?: number; waitMs?: number; bootId?: string }
  | { kind: "message.result"; messageId: MessageId }
>;
export type BusinessCommand = CompanyCommand | RuntimeCommand | ToolsCommand | LearningCommand;
export const BUSINESS_PATH = PRODUCT_MANIFEST.commandPath;
export type FastState = Readonly<{
  requested: boolean; dispatched: boolean; observed: "fast" | "standard" | "unconfirmed";
}>;
export type Usage = Readonly<{ inputTokens: number | null; outputTokens: number | null }>;
export type CallObservation = Readonly<{ reportedModel: string | null; fast: FastState; usage: Usage }>;
export type ModelReceipt = Readonly<{
  route: ModelRouteSnapshot; usage: Usage; calls: number; observations: readonly CallObservation[];
}>;
export type RunOutput = Readonly<{
  runId: RunId; messageId: MessageId | null; missionId: MissionId | null; text: string;
  receipt: ModelReceipt; createdAt: number;
}>;
/** Short-lived, boot-local deltas; durable reconciliation uses console.snapshot + events.after. */
export type StreamFrame = Readonly<{
  seq: number; runId: RunId; attempt: number; missionId: MissionId | null; messageId: MessageId | null;
  kind: "started" | "delta" | "settled"; text: string;
}>;
export type StreamPage = Readonly<{
  bootId: string; frames: readonly StreamFrame[]; nextCursor: number; gap: boolean; watermark: number;
}>;
export type MessageResult = Readonly<{ runs: readonly Run[]; outputs: readonly RunOutput[] }>;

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
  "mission.resume": import("./work.ts").Mission;
  "mission.cancel": import("./work.ts").Mission;
  "decision.respond": import("./work.ts").ApprovalCard;
  "effects.confirm": Run;
  "artifact.accept": import("./work.ts").ArtifactSummary;
  "artifact.export": Readonly<{ encoding: "base64"; data: string }>;
  "artifact.list": readonly import("./work.ts").ArtifactSummary[];
  "runtime.view": RuntimeView;
  "message.result": MessageResult;
  "stream.after": StreamPage;
} & Record<SettingsChange["kind"], RuntimeView> & ToolsReplies & LearningReplies;
export type BusinessReply<T extends BusinessCommand> = BusinessReplies[T["kind"]];
