import type {
  ApprovalTrustSnapshot, ArtifactDiff, ArtifactId, ChatApprovalCard, DepartmentId,
  DepartmentWorkspaceEntry, PiMcpServerInput, PiMcpServerView, PiMcpTestInput, PiMcpTestResult,
  PromptTemplateInput, PromptTemplateRemoveResult, PromptTemplateView, RoleId, RunControlResult,
  RunId, RunTextControlInput, SegmentId, SegmentSummary, SkillBundleImportInput,
  SkillDirectoryImportResult, SkillFileContent, SkillFilesResult, SkillRemoveResult,
  SkillZipImportInput, WorkspaceDirView,
} from "@pios/contracts";
import type { CallBusinessFn } from "./host-tools-admin.ts";
import type { ApprovalGrantClearFilter, PiExtrasTransport } from "./pi-extras-types.ts";
import type { ConsoleProjection } from "./types.ts";

function sanitizeMcpInput(input: PiMcpServerInput): PiMcpServerInput {
  return {
    id: input.id.trim(),
    transport: input.transport,
    ...(input.command !== undefined ? { command: input.command } : {}),
    ...(input.args !== undefined ? { args: input.args } : {}),
    ...(input.env !== undefined ? { env: input.env } : {}),
    ...(input.url !== undefined ? { url: input.url } : {}),
    ...(input.headers !== undefined ? { headers: input.headers } : {}),
    ...(input.exposure !== undefined ? { exposure: input.exposure } : {}),
    ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
    ...(input.description !== undefined && input.description.trim() ? { description: input.description.trim() } : {}),
  };
}

function sanitizeMcpTestInput(input: PiMcpTestInput): PiMcpTestInput {
  const cleanId = input.id?.trim();
  return {
    ...(cleanId ? { id: cleanId } : {}),
    transport: input.transport,
    ...(input.command !== undefined ? { command: input.command } : {}),
    ...(input.args !== undefined ? { args: input.args } : {}),
    ...(input.env !== undefined ? { env: input.env } : {}),
    ...(input.url !== undefined ? { url: input.url } : {}),
    ...(input.headers !== undefined ? { headers: input.headers } : {}),
    ...(input.exposure !== undefined ? { exposure: input.exposure } : {}),
    ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
    ...(input.description !== undefined && input.description.trim() ? { description: input.description.trim() } : {}),
  };
}

export function createHostPiExtras(deps: {
  readonly callBusiness: CallBusinessFn;
  readonly syncAll: () => Promise<ConsoleProjection>;
  readonly buildProjection: () => ConsoleProjection;
  readonly isInitialized: () => boolean;
  readonly refreshSkills: () => Promise<void>;
}): PiExtrasTransport {
  const sendRunText = (
    kind: "run.steer" | "run.follow_up",
    runId: RunId,
    text: string,
    extra?: Omit<RunTextControlInput, "runId" | "text">,
  ): Promise<RunControlResult> => deps.callBusiness(
    {
      kind,
      runId,
      text,
      ...(extra?.clientId ? { clientId: extra.clientId } : {}),
      ...(extra?.attachments?.length ? { attachments: extra.attachments } : {}),
      ...(extra?.importedFiles?.length ? { importedFiles: extra.importedFiles } : {}),
    },
    "run_control",
  );

  return {
    async importSkillBundle(
      input: SkillBundleImportInput,
    ): Promise<{ readonly result: SkillDirectoryImportResult; readonly projection: ConsoleProjection }> {
      const result = await deps.callBusiness(
        {
          kind: "skills.import.bundle",
          files: input.files,
          ...(input.id !== undefined && input.id.trim() ? { id: input.id.trim() } : {}),
          ...(input.overwrite !== undefined ? { overwrite: input.overwrite } : {}),
        },
        "tools_skills",
      );
      await deps.refreshSkills();
      const projection = deps.isInitialized() ? await deps.syncAll() : deps.buildProjection();
      return { result, projection };
    },

    async importSkillZip(
      input: SkillZipImportInput,
    ): Promise<{ readonly result: SkillDirectoryImportResult; readonly projection: ConsoleProjection }> {
      const result = await deps.callBusiness(
        {
          kind: "skills.import.zip",
          dataBase64: input.dataBase64,
          ...(input.id !== undefined && input.id.trim() ? { id: input.id.trim() } : {}),
          ...(input.overwrite !== undefined ? { overwrite: input.overwrite } : {}),
        },
        "tools_skills",
      );
      await deps.refreshSkills();
      const projection = deps.isInitialized() ? await deps.syncAll() : deps.buildProjection();
      return { result, projection };
    },

    async listSkillFiles(name: string): Promise<SkillFilesResult> {
      return deps.callBusiness({ kind: "skills.files", name }, "tools_skills");
    },

    async readSkillFile(name: string, path: string): Promise<SkillFileContent> {
      return deps.callBusiness({ kind: "skills.file.read", name, path }, "tools_skills");
    },

    async removeSkill(
      name: string,
    ): Promise<{ readonly result: SkillRemoveResult; readonly projection: ConsoleProjection }> {
      const result = await deps.callBusiness({ kind: "skills.remove", name }, "tools_skills");
      await deps.refreshSkills();
      const projection = deps.isInitialized() ? await deps.syncAll() : deps.buildProjection();
      return { result, projection };
    },

    async listPrompts(): Promise<readonly PromptTemplateView[]> {
      return deps.callBusiness({ kind: "prompts.list" }, "pi_prompts");
    },

    async putPrompt(input: PromptTemplateInput): Promise<PromptTemplateView> {
      return deps.callBusiness(
        {
          kind: "prompts.put",
          name: input.name.trim(),
          content: input.content,
          ...(input.description !== undefined && input.description.trim() ? { description: input.description.trim() } : {}),
          ...(input.argumentHint !== undefined && input.argumentHint.trim() ? { argumentHint: input.argumentHint.trim() } : {}),
        },
        "pi_prompts",
      );
    },

    async removePrompt(name: string): Promise<PromptTemplateRemoveResult> {
      return deps.callBusiness({ kind: "prompts.remove", name }, "pi_prompts");
    },

    async abortRun(runId?: RunId): Promise<RunControlResult> {
      return deps.callBusiness(
        runId !== undefined ? { kind: "run.abort", runId } : { kind: "run.abort" },
        "general",
      );
    },

    steerRun(runId: RunId, text: string, extra?: Omit<RunTextControlInput, "runId" | "text">): Promise<RunControlResult> {
      return sendRunText("run.steer", runId, text, extra);
    },

    followUpRun(runId: RunId, text: string, extra?: Omit<RunTextControlInput, "runId" | "text">): Promise<RunControlResult> {
      return sendRunText("run.follow_up", runId, text, extra);
    },

    async listSegments(): Promise<readonly SegmentSummary[]> {
      return deps.callBusiness({ kind: "segment.list" }, "general");
    },

    async selectSegment(
      segmentId: SegmentId,
    ): Promise<{ readonly segment: SegmentSummary; readonly projection: ConsoleProjection }> {
      const segment = await deps.callBusiness({ kind: "segment.select", segmentId }, "general");
      const projection = deps.isInitialized() ? await deps.syncAll() : deps.buildProjection();
      return { segment, projection };
    },

    async createSegment(
      title?: string,
    ): Promise<{ readonly segment: SegmentSummary; readonly projection: ConsoleProjection }> {
      const clean = title?.trim();
      const segment = await deps.callBusiness(
        clean ? { kind: "segment.create", title: clean } : { kind: "segment.create" },
        "general",
      );
      const projection = deps.isInitialized() ? await deps.syncAll() : deps.buildProjection();
      return { segment, projection };
    },

    async renameSegment(segmentId: SegmentId, title: string): Promise<SegmentSummary> {
      return deps.callBusiness({ kind: "segment.rename", segmentId, title: title.trim() }, "general");
    },

    async removeSegment(
      segmentId: SegmentId,
    ): Promise<{ readonly id: SegmentId; readonly removed: true; readonly projection: ConsoleProjection }> {
      const res = await deps.callBusiness({ kind: "segment.remove", segmentId }, "general");
      const projection = deps.isInitialized() ? await deps.syncAll() : deps.buildProjection();
      return { id: res.id, removed: res.removed, projection };
    },

    async getWorkspaceDir(): Promise<WorkspaceDirView> {
      return deps.callBusiness({ kind: "workspace.dir.get" }, "workspace_dir");
    },

    async setWorkspaceDir(path: string | null): Promise<WorkspaceDirView> {
      return deps.callBusiness({ kind: "workspace.dir.set", path }, "workspace_dir");
    },

    async listDepartmentWorkspaces(): Promise<Readonly<Record<string, string>>> {
      return deps.callBusiness({ kind: "department.workspace.list" }, "workspace_dir");
    },

    async setDepartmentWorkspace(
      departmentId: DepartmentId,
      path?: string | null,
    ): Promise<DepartmentWorkspaceEntry> {
      return deps.callBusiness(
        path !== undefined
          ? { kind: "department.workspace.set", departmentId, path }
          : { kind: "department.workspace.set", departmentId },
        "workspace_dir",
      );
    },

    async listChatApprovals(): Promise<readonly ChatApprovalCard[]> {
      return deps.callBusiness({ kind: "chat.approvals.list" }, "approval");
    },

    async respondChatApproval(
      id: string,
      decision: "approved" | "denied",
      note?: string,
      scope?: "once" | "session",
    ): Promise<ChatApprovalCard> {
      const cleanNote = note?.trim();
      return deps.callBusiness(
        {
          kind: "chat.approval.respond",
          id,
          decision,
          ...(cleanNote ? { note: cleanNote } : {}),
          ...(scope ? { scope } : {}),
        },
        "approval",
      );
    },

    async listApprovalGrants(): Promise<ApprovalTrustSnapshot> {
      return deps.callBusiness({ kind: "chat.approval.grants.list" }, "approval");
    },

    async clearApprovalGrants(filter?: ApprovalGrantClearFilter): Promise<ApprovalTrustSnapshot> {
      return deps.callBusiness(
        {
          kind: "chat.approval.grants.clear",
          ...(filter?.scope ? { scope: filter.scope } : {}),
          ...(filter?.category ? { category: filter.category } : {}),
          ...(filter?.missionId ? { missionId: filter.missionId } : {}),
        },
        "approval",
      );
    },

    async listPiMcp(): Promise<readonly PiMcpServerView[]> {
      return deps.callBusiness({ kind: "mcp.stdio.list" }, "pi_mcp");
    },

    async putPiMcp(input: PiMcpServerInput): Promise<PiMcpServerView> {
      return deps.callBusiness({ kind: "mcp.stdio.put", ...sanitizeMcpInput(input) }, "pi_mcp");
    },

    async removePiMcp(id: string): Promise<Readonly<{ id: string; removed: true }>> {
      return deps.callBusiness({ kind: "mcp.stdio.remove", id }, "pi_mcp");
    },

    async testPiMcp(input: PiMcpTestInput): Promise<PiMcpTestResult> {
      return deps.callBusiness({ kind: "mcp.stdio.test", ...sanitizeMcpTestInput(input) }, "pi_mcp");
    },

    async diffArtifact(id: ArtifactId, compareToId?: ArtifactId): Promise<ArtifactDiff> {
      return deps.callBusiness(
        compareToId ? { kind: "artifact.diff", id, compareToId } : { kind: "artifact.diff", id },
        "artifact_read",
      );
    },

    async listRoleAvatars(): Promise<Readonly<Record<string, string>>> {
      return deps.callBusiness({ kind: "role.avatar.list" }, "general");
    },

    async setRoleAvatar(
      roleId: RoleId,
      avatarId: string | null,
    ): Promise<Readonly<{ roleId: RoleId; avatarId: string | null }>> {
      return deps.callBusiness({ kind: "role.avatar.set", roleId, avatarId }, "general");
    },
  };
}
