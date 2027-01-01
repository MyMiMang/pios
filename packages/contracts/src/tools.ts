export type * from "./remote.ts";
import type { ApprovalId, ArtifactId, MissionId, ModelPick, RoleId, RunId, TaskId, UtcMillis } from "./organization.ts";
import type { InboxMessage, Run } from "./work.ts";

/** These local reads may share the tool lane; unknown tools are exclusive by default. */
export const PARALLEL_READ_ONLY_TOOLS: ReadonlySet<string> = new Set([
  "pi.peer.list", "pi.peer.ping",
  "pi.read", "pi.ls", "pi.find", "pi.grep", "workspace.list", "workspace.read", "workspace.diff", "text.count",
  "pi.attachment.read", "skill.read", "artifact.read", "department.view", "mission.view", "task.view", "mission.origin_read",
  "pi.missions.list", "pi.mission.inspect", "pi.team.status", "pi.team.inspect", "pi.runtime.status", "pi.diagnostics.recent",
  "pi.memory_recall", "pi.memory_reflect", "pi.vault.list", "pi.async_task.list",
]);
export function isParallelReadOnlyTool(name: string): boolean {
  return PARALLEL_READ_ONLY_TOOLS.has(name.replaceAll("__", "."));
}

export function isParallelReadOnlyCall(name: string, args: unknown): boolean {
  if (name.replaceAll("__", ".") === "pi.terminal")
    return !!args && typeof args === "object" && "action" in args && args.action === "list";
  // A file-picker import spends a one-use selection and may require approval, unlike a local path read.
  return isParallelReadOnlyTool(name) && !(name.replaceAll("__", ".") === "workspace.read" &&
    args !== null && typeof args === "object" && Object.hasOwn(args, "selection"));
}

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
