import type { ApprovalId, ArtifactId, MissionId, ModelPick, RoleId, RunId, TaskId, UtcMillis } from "./organization.ts";
import type { InboxMessage, Run } from "./work.ts";

/** Opt-in switches do not grant a role a capability or replace single-use authorization. */
export type ToolSwitches = Readonly<{
  builtinBrowser: boolean; assistantDesktop: boolean; hostControl: boolean;
  askBeforeOutbound: boolean; askBeforeEditFile: boolean;
}>;
export type ToolPolicy = ToolSwitches & Readonly<{ rev: number; conflictWarning: string }>;
export type BrowserState = "idle" | "agent_active" | "takeover_requested" | "human_control" | "returning" | "closed";
export type TakeoverReason = "owner" | "login" | "mfa" | "captcha" | "challenge";
export type PageSummary = Readonly<{
  title: string; url: string; elements: readonly Readonly<{ ref: string; role: string; label: string }>[];
}>;
export type BrowserSessionView = Readonly<{
  runId: RunId; missionId: MissionId; state: BrowserState; currentUrl: string; title: string;
  takeoverReason: TakeoverReason | null; updatedAt: UtcMillis;
}>;
export type BrowserTarget = Readonly<{ runId: RunId; missionId: MissionId; expectedEpoch: number }>;
export type BrowserLiveFrame = Readonly<{
  screenshotIndex: number; mediaType: "image/jpeg"; dataBase64: string;
}>;
export type ToolOutcome = "waiting" | "started" | "succeeded" | "denied" | "failed" | "unknown";
export type ToolAuditEntry = Readonly<{
  seq: number; runId: RunId; toolName: string; approvalId: ApprovalId | null; outcome: ToolOutcome; createdAt: UtcMillis;
}>;
export type WorkerScene = Readonly<{
  runId: RunId; missionId: MissionId; missionEpoch: number; taskId: TaskId; roleId: RoleId;
  roleTitle: string; model: ModelPick; state: Run["state"]; step: string; lastTool: ToolAuditEntry | null;
  browser: BrowserSessionView | null; awaitingTakeover: boolean; screenshotIndex: number | null;
}>;
export type SceneList = Readonly<{ cursor: number; policy: ToolPolicy; scenes: readonly WorkerScene[] }>;
export type RevisionRequest = Readonly<{ id: ArtifactId; clientId: string; instruction: string }>;

export type ToolsCommand = Readonly<
  | { kind: "tools.policy.get" }
  | { kind: "scene.list" }
  | { kind: "tools.policy.set"; expectedRev: number; patch: Partial<ToolSwitches> }
  | ({ kind: "browser.takeover" } & BrowserTarget)
  | ({ kind: "browser.release" } & BrowserTarget)
  | ({ kind: "browser.frame" } & BrowserTarget)
  | ({ kind: "artifact.revise.request" } & RevisionRequest)
>;
export type ToolsReplies = {
  "tools.policy.get": ToolPolicy;
  "tools.policy.set": ToolPolicy;
  "scene.list": SceneList;
  "browser.takeover": BrowserSessionView;
  "browser.release": PageSummary;
  "browser.frame": BrowserLiveFrame | null;
  "artifact.revise.request": InboxMessage;
};
