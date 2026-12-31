import type {
  ApprovalTrustCategory, ApprovalTrustSnapshot, ArtifactDiff, ArtifactId, ChatApprovalCard,
  DepartmentId, DepartmentWorkspaceEntry, MissionId, PiMcpServerInput, PiMcpServerView,
  PiMcpTestInput, PiMcpTestResult, PromptTemplateInput, PromptTemplateRemoveResult,
  PromptTemplateView, RoleId, RunControlResult, RunId, RunTextControlInput, SegmentId,
  SegmentSummary, SkillBundleImportInput, SkillDirectoryImportResult, SkillFileContent,
  SkillFilesResult, SkillRemoveResult, SkillZipImportInput, WorkspaceDirView,
} from "@pios/contracts";
import type { ConsoleProjection } from "./types.ts";

export type ApprovalGrantClearFilter = Readonly<{
  scope?: "session" | "mission" | "all";
  category?: ApprovalTrustCategory;
  missionId?: MissionId;
}>;

export interface PiExtrasTransport {
  importSkillBundle(
    input: SkillBundleImportInput,
  ): Promise<{ readonly result: SkillDirectoryImportResult; readonly projection: ConsoleProjection }>;
  importSkillZip(
    input: SkillZipImportInput,
  ): Promise<{ readonly result: SkillDirectoryImportResult; readonly projection: ConsoleProjection }>;
  listSkillFiles(name: string): Promise<SkillFilesResult>;
  readSkillFile(name: string, path: string): Promise<SkillFileContent>;
  removeSkill(
    name: string,
  ): Promise<{ readonly result: SkillRemoveResult; readonly projection: ConsoleProjection }>;

  listPrompts(): Promise<readonly PromptTemplateView[]>;
  putPrompt(input: PromptTemplateInput): Promise<PromptTemplateView>;
  removePrompt(name: string): Promise<PromptTemplateRemoveResult>;

  abortRun(runId?: RunId): Promise<RunControlResult>;
  steerRun(runId: RunId, text: string, extra?: Omit<RunTextControlInput, "runId" | "text">): Promise<RunControlResult>;
  followUpRun(runId: RunId, text: string, extra?: Omit<RunTextControlInput, "runId" | "text">): Promise<RunControlResult>;

  listSegments(): Promise<readonly SegmentSummary[]>;
  selectSegment(
    segmentId: SegmentId,
  ): Promise<{ readonly segment: SegmentSummary; readonly projection: ConsoleProjection }>;
  createSegment(
    title?: string,
  ): Promise<{ readonly segment: SegmentSummary; readonly projection: ConsoleProjection }>;
  renameSegment(segmentId: SegmentId, title: string): Promise<SegmentSummary>;
  removeSegment(
    segmentId: SegmentId,
  ): Promise<{ readonly id: SegmentId; readonly removed: true; readonly projection: ConsoleProjection }>;

  getWorkspaceDir(): Promise<WorkspaceDirView>;
  setWorkspaceDir(path: string | null): Promise<WorkspaceDirView>;
  listDepartmentWorkspaces(): Promise<Readonly<Record<string, string>>>;
  setDepartmentWorkspace(departmentId: DepartmentId, path?: string | null): Promise<DepartmentWorkspaceEntry>;

  listChatApprovals(): Promise<readonly ChatApprovalCard[]>;
  respondChatApproval(
    id: string,
    decision: "approved" | "denied",
    note?: string,
    scope?: "once" | "session",
  ): Promise<ChatApprovalCard>;
  listApprovalGrants?(): Promise<ApprovalTrustSnapshot>;
  clearApprovalGrants?(filter?: ApprovalGrantClearFilter): Promise<ApprovalTrustSnapshot>;

  listPiMcp(): Promise<readonly PiMcpServerView[]>;
  putPiMcp(input: PiMcpServerInput): Promise<PiMcpServerView>;
  removePiMcp(id: string): Promise<Readonly<{ id: string; removed: true }>>;
  testPiMcp(input: PiMcpTestInput): Promise<PiMcpTestResult>;

  diffArtifact(id: ArtifactId, compareToId?: ArtifactId): Promise<ArtifactDiff>;

  listRoleAvatars?(): Promise<Readonly<Record<string, string>>>;
  setRoleAvatar?(roleId: RoleId, avatarId: string | null): Promise<Readonly<{ roleId: RoleId; avatarId: string | null }>>;
}
