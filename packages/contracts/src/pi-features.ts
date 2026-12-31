import type { ArtifactId, DepartmentId, MissionId, MessageId, RoleId, RunId, SegmentId, UtcMillis } from "./organization.ts";
import type { ImportedFileRef } from "./tools-admin.ts";

export type SkillBundleFile = Readonly<{
  path: string; content: string; encoding?: "utf8" | "base64";
}>;
export type SkillBundleImportInput = Readonly<{
  id?: string; files: readonly SkillBundleFile[]; overwrite?: boolean;
}>;
export type SkillZipImportInput = Readonly<{
  id?: string; dataBase64: string; overwrite?: boolean;
}>;
export type SkillDirectoryImportResult = Readonly<{
  name: string; description: string; files: readonly string[]; location: string;
}>;
export type SkillFilesResult = Readonly<{
  name: string; source: "registry" | "directory"; files: readonly string[];
}>;
export type SkillFileContent = Readonly<{
  name: string; path: string; content: string; sizeBytes: number;
}>;
export type SkillRemoveResult = Readonly<{ name: string; removed: true }>;

export type SegmentSummary = Readonly<{
  id: SegmentId; title: string; createdAt: number; updatedAt: number;
  messageCount: number; lastPreview: string; active: boolean;
}>;
export type RunControlAction = "aborted" | "steered" | "followed_up" | "restarted" | "queued" | "submitted" | "idle";
export type RunControlResult = Readonly<{
  ok: true; runId: RunId | null; action: RunControlAction; messageId?: MessageId;
}>;
export type RunTextControlInput = Readonly<{
  runId: RunId; text: string; clientId?: string; attachments?: readonly ArtifactId[]; importedFiles?: readonly ImportedFileRef[];
}>;

export type ProjectFolderSummary = Readonly<{
  name: string;
  path: string;
  isGitRepo: boolean;
  agentsFiles: readonly string[];
  updatedAt: number;
}>;

export type WorkspaceDirView = Readonly<{
  path: string;
  defaultPath: string;
  isCustom: boolean;
  agentsFiles: readonly string[];
  readonly isGitRepo?: boolean;
  readonly projects?: readonly ProjectFolderSummary[];
}>;

export type DepartmentWorkspaceEntry = Readonly<{
  departmentId: DepartmentId;
  projectDir: string;
  autoCreated: boolean;
  updatedAt: UtcMillis;
}>;

export type ApprovalTrustCategory = "workspace_edit" | "workspace_shell" | "browser_action" | "mcp_call" | "app_manage";
export type ApprovalTrustGrantView = Readonly<{
  scope: "session" | "mission"; category: ApprovalTrustCategory; label: string; grantedAt: number; missionId?: MissionId;
}>;
export type ApprovalTrustSnapshot = Readonly<{
  grants: readonly ApprovalTrustGrantView[];
  missionTrustable: Readonly<Record<string, Readonly<{ category: ApprovalTrustCategory; label: string }>>>;
}>;
export type ChatApprovalCard = Readonly<{
  trustCategory?: ApprovalTrustCategory;
  trustLabel?: string;
  id: string; runId: RunId; tool: string; summary: string;
  parameters: Readonly<Record<string, string>>;
  createdAt: number; expiresAt: number;
  state: "pending" | "approved" | "denied" | "expired";
}>;

export type PiMcpExposure = "direct" | "deferred";
export type PiMcpServerView = Readonly<{
  id: string; transport: "stdio" | "http";
  command?: string; args?: readonly string[]; envKeys?: readonly string[];
  url?: string; headerKeys?: readonly string[]; exposure: PiMcpExposure; enabled: boolean; description?: string;
}>;
export type PiMcpServerInput = Readonly<{
  id: string; transport: "stdio" | "http";
  command?: string; args?: readonly string[]; env?: Readonly<Record<string, string>>;
  url?: string; headers?: Readonly<Record<string, string>>;
  exposure?: PiMcpExposure; enabled?: boolean; description?: string;
}>;
export type PiMcpTestInput = Readonly<Omit<PiMcpServerInput, "id"> & { id?: string }>;
export type PiMcpTestResult = Readonly<{
  ok: true; latencyMs: number;
  tools: readonly Readonly<{ name: string; description: string }>[];
}>;

export type PromptTemplateView = Readonly<{
  name: string; description: string; argumentHint?: string; content: string; filePath: string;
}>;
export type PromptTemplateInput = Readonly<{
  name: string; description?: string; argumentHint?: string; content: string;
}>;
export type PromptTemplateRemoveResult = Readonly<{ name: string; removed: true }>;

export type DiffLine = Readonly<{ kind: "same" | "add" | "del"; text: string }>;
export type ArtifactDiff = Readonly<{
  fromId: ArtifactId | null; fromVersion: number;
  toId: ArtifactId; toVersion: number;
  added: number; removed: number; hunks: readonly DiffLine[];
}>;

export type PiFeaturesCommand = Readonly<
  | { kind: "role.avatar.list" }
  | { kind: "role.avatar.set"; roleId: RoleId; avatarId: string | null }
  | ({ kind: "skills.import.bundle" } & SkillBundleImportInput)
  | ({ kind: "skills.import.zip" } & SkillZipImportInput)
  | { kind: "skills.files"; name: string }
  | { kind: "skills.file.read"; name: string; path: string }
  | { kind: "skills.remove"; name: string }
  | { kind: "run.abort"; runId?: RunId }
  | ({ kind: "run.steer" } & RunTextControlInput)
  | ({ kind: "run.follow_up" } & RunTextControlInput)
  | { kind: "segment.list" }
  | { kind: "segment.select"; segmentId: SegmentId }
  | { kind: "segment.create"; title?: string }
  | { kind: "segment.rename"; segmentId: SegmentId; title: string }
  | { kind: "segment.remove"; segmentId: SegmentId }
  | { kind: "workspace.dir.get" }
  | { kind: "workspace.dir.set"; path: string | null }
  | { kind: "department.workspace.list" }
  | { kind: "department.workspace.set"; departmentId: DepartmentId; path?: string | null }
  | { kind: "chat.approvals.list" }
  | { kind: "chat.approval.respond"; id: string; decision: "approved" | "denied"; note?: string; scope?: "once" | "session" }
  | { kind: "chat.approval.grants.list" }
  | { kind: "chat.approval.grants.clear"; scope?: "session" | "mission" | "all"; category?: ApprovalTrustCategory; missionId?: MissionId }
  | { kind: "mcp.stdio.list" }
  | ({ kind: "mcp.stdio.put" } & PiMcpServerInput)
  | { kind: "mcp.stdio.remove"; id: string }
  | ({ kind: "mcp.stdio.test" } & PiMcpTestInput)
  | { kind: "prompts.list" }
  | ({ kind: "prompts.put" } & PromptTemplateInput)
  | { kind: "prompts.remove"; name: string }
  | { kind: "artifact.diff"; id: ArtifactId; compareToId?: ArtifactId }
>;

export type PiFeaturesReplies = {
  "role.avatar.list": Readonly<Record<string, string>>;
  "role.avatar.set": Readonly<{ roleId: RoleId; avatarId: string | null }>;
  "skills.import.bundle": SkillDirectoryImportResult;
  "skills.import.zip": SkillDirectoryImportResult;
  "skills.files": SkillFilesResult;
  "skills.file.read": SkillFileContent;
  "skills.remove": SkillRemoveResult;
  "run.abort": RunControlResult;
  "run.steer": RunControlResult;
  "run.follow_up": RunControlResult;
  "segment.list": readonly SegmentSummary[];
  "segment.select": SegmentSummary;
  "segment.create": SegmentSummary;
  "segment.rename": SegmentSummary;
  "segment.remove": Readonly<{ id: SegmentId; removed: true }>;
  "workspace.dir.get": WorkspaceDirView;
  "workspace.dir.set": WorkspaceDirView;
  "department.workspace.list": Readonly<Record<string, string>>;
  "department.workspace.set": DepartmentWorkspaceEntry;
  "chat.approvals.list": readonly ChatApprovalCard[];
  "chat.approval.respond": ChatApprovalCard;
  "chat.approval.grants.list": ApprovalTrustSnapshot;
  "chat.approval.grants.clear": ApprovalTrustSnapshot;
  "mcp.stdio.list": readonly PiMcpServerView[];
  "mcp.stdio.put": PiMcpServerView;
  "mcp.stdio.remove": Readonly<{ id: string; removed: true }>;
  "mcp.stdio.test": PiMcpTestResult;
  "prompts.list": readonly PromptTemplateView[];
  "prompts.put": PromptTemplateView;
  "prompts.remove": PromptTemplateRemoveResult;
  "artifact.diff": ArtifactDiff;
};

export function isPiAdminCommandName(name: string) {
  const normalized = name.normalize("NFKC").replaceAll("__", ".").toLowerCase();
  return /^(?:role\.avatar|workspace\.dir|department\.workspace|chat\.approval(?:s)?|prompts|segment|run)(?:\.|$)|^artifact\.diff(?:\.|$)|^mcp\.stdio(?:\.|$)/.test(normalized);
}
