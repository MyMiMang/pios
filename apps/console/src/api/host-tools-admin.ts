import type {
  ArtifactId, ArtifactPreview, BusinessCommand, BusinessReply, DepartmentId, DepartmentView,
  HostDriverStatus, ImportBatchNormalizeReply, ImportedFileChunk, ImportedFileRef, ImportedFileSummary,
  ImportInput, ImportUploadBeginReply, ImportUploadChunkReply, ImportUploadCommitReply, McpExtensionView,
  McpProbe, McpToolBinding, PiSkillCatalog, RoleId, RoleProfile, RoleView, SkillImportInput,
  SkillImportResult, SkillSummary, SkillVersion, TextPreview, ToolCapabilities, VideoFramesResult,
} from "@pios/contracts";
import { LOW_FREQ_ADMIN_TTL_MS } from "./host-sync-coalescer.ts";
import { ConsoleApiError, type CommandErrorContext } from "./ipc-errors.ts";
import { isSafeServiceAddress } from "./tools-admin-format.ts";
import type { ConsoleProjection } from "./types.ts";

export type CallBusinessFn = <C extends BusinessCommand>(
  command: C,
  context?: CommandErrorContext,
) => Promise<BusinessReply<C>>;

export interface HostToolsAdminState {
  toolCapabilities: ToolCapabilities | null;
  hostDriverStatus: HostDriverStatus | null;
  importedFiles: readonly ImportedFileSummary[];
  skills: readonly SkillSummary[];
  skillCatalog: PiSkillCatalog | null;
  mcpExtensions: readonly McpExtensionView[];
}

export function createHostToolsAdmin(deps: {
  readonly callBusiness: CallBusinessFn;
  readonly syncAll: (opts?: { readonly full?: boolean }) => Promise<ConsoleProjection>;
  readonly buildProjection: () => ConsoleProjection;
  readonly isInitialized: () => boolean;
  readonly now?: () => number;
  readonly lowFreqTtlMs?: number;
}) {
  const state: HostToolsAdminState = {
    toolCapabilities: null,
    hostDriverStatus: null,
    importedFiles: [],
    skills: [],
    skillCatalog: null,
    mcpExtensions: [],
  };

  const nowFn = deps.now ?? (() => Date.now());
  const ttlMs = deps.lowFreqTtlMs ?? LOW_FREQ_ADMIN_TTL_MS;
  let lastLowFreqAt = 0;
  let lowFreqDirty = true;

  function invalidateLowFreq(): void {
    lowFreqDirty = true;
  }

  // A slow status poll must not put pre-cancel or pre-install data back into later projections.
  let driverVersion = 0;
  async function readDriver(): Promise<HostDriverStatus> {
    const before = driverVersion;
    const next = await deps.callBusiness({ kind: "host.driver.status" }, "host_driver");
    if (before === driverVersion) {
      state.hostDriverStatus = next;
      driverVersion += 1;
    }
    return state.hostDriverStatus ?? next;
  }

  async function hydrateAlways(force = false): Promise<void> {
    const currentNow = nowFn();
    const shouldFetchLowFreq = force || lowFreqDirty || lastLowFreqAt === 0 || (currentNow - lastLowFreqAt >= ttlMs);
    const jobs: Promise<unknown>[] = [
      deps.callBusiness({ kind: "import.list" }, "file_import").then(v => { state.importedFiles = v; }),
    ];
    if (shouldFetchLowFreq) {
      jobs.push(
        deps.callBusiness({ kind: "tools.capabilities" }, "tools_policy").then(v => { state.toolCapabilities = v; }),
        readDriver(),
        deps.callBusiness({ kind: "skills.list" }, "tools_skills").then(v => { state.skills = v; }),
        deps.callBusiness({ kind: "skills.catalog" }, "tools_skills").then(v => { state.skillCatalog = v; }),
        deps.callBusiness({ kind: "mcp.list" }, "tools_mcp").then(v => { state.mcpExtensions = v; }),
      );
    }
    await Promise.allSettled(jobs);
    if (shouldFetchLowFreq) {
      lastLowFreqAt = nowFn();
      lowFreqDirty = false;
    }
  }

  const methods = {
    async getToolCapabilities(): Promise<ToolCapabilities> {
      state.toolCapabilities = await deps.callBusiness({ kind: "tools.capabilities" }, "tools_policy");
      return state.toolCapabilities;
    },
    getHostDriverStatus: readDriver,
    async installHostDriver(proxyId?: string | null, mirror?: string | null): Promise<HostDriverStatus> {
      if (mirror && !isSafeServiceAddress(mirror, "driver")) throw new ConsoleApiError("bad_request", "host_driver");
      state.hostDriverStatus = await deps.callBusiness(
        { kind: "host.driver.install", ...(proxyId != null ? { proxyId } : {}), ...(mirror ? { mirror } : {}) },
        "host_driver",
      );
      driverVersion += 1;
      invalidateLowFreq();
      return state.hostDriverStatus;
    },
    async cancelHostDriver(): Promise<HostDriverStatus> {
      state.hostDriverStatus = await deps.callBusiness({ kind: "host.driver.cancel" }, "host_driver");
      driverVersion += 1;
      invalidateLowFreq();
      return state.hostDriverStatus;
    },
    async uninstallHostDriver(): Promise<HostDriverStatus> {
      state.hostDriverStatus = await deps.callBusiness({ kind: "host.driver.uninstall" }, "host_driver");
      driverVersion += 1;
      invalidateLowFreq();
      try {
        state.toolCapabilities = await deps.callBusiness({ kind: "tools.capabilities" }, "tools_policy");
      } catch { /* Preserve prior capabilities on transient poll error. */ }
      return state.hostDriverStatus;
    },
    async readArtifact(id: ArtifactId): Promise<ArtifactPreview> {
      return deps.callBusiness({ kind: "artifact.read", id }, "artifact_read");
    },
    async putImport(input: ImportInput): Promise<{ readonly item: ImportedFileSummary; readonly projection: ConsoleProjection }> {
      const item = await deps.callBusiness({ kind: "import.put", ...input }, "file_import");
      try {
        state.importedFiles = await deps.callBusiness({ kind: "import.list" }, "file_import");
      } catch {
        state.importedFiles = [item, ...state.importedFiles.filter(f => f.id !== item.id)];
      }
      const projection = deps.isInitialized() ? await deps.syncAll() : deps.buildProjection();
      return { item, projection };
    },
    async listImports(): Promise<readonly ImportedFileSummary[]> {
      state.importedFiles = await deps.callBusiness({ kind: "import.list" }, "file_import");
      return state.importedFiles;
    },
    async readImport(id: string): Promise<ImportedFileSummary & TextPreview> {
      return deps.callBusiness({ kind: "import.read", id }, "file_import");
    },
    async readImportChunk(id: string, offsetBytes?: number, maxBytes?: number): Promise<ImportedFileChunk> {
      return deps.callBusiness(
        {
          kind: "import.read_chunk",
          id,
          ...(offsetBytes !== undefined ? { offsetBytes } : {}),
          ...(maxBytes !== undefined ? { maxBytes } : {}),
        },
        "file_import",
      );
    },
    async beginImportUpload(input: {
      readonly name: string;
      readonly mediaType: string;
      readonly totalBytes: number;
    }): Promise<ImportUploadBeginReply> {
      return deps.callBusiness(
        { kind: "import.upload.begin", name: input.name, mediaType: input.mediaType, totalBytes: input.totalBytes },
        "file_import",
      );
    },
    async pushImportUploadChunk(input: {
      readonly uploadId: string;
      readonly offsetBytes: number;
      readonly dataBase64: string;
    }): Promise<ImportUploadChunkReply> {
      return deps.callBusiness(
        {
          kind: "import.upload.chunk",
          uploadId: input.uploadId,
          offsetBytes: input.offsetBytes,
          dataBase64: input.dataBase64,
        },
        "file_import",
      );
    },
    async commitImportUpload(input: {
      readonly uploadId: string;
      readonly autoTransform?: boolean;
    }): Promise<{ readonly reply: ImportUploadCommitReply; readonly projection?: ConsoleProjection }> {
      const reply = await deps.callBusiness(
        {
          kind: "import.upload.commit",
          uploadId: input.uploadId,
          ...(input.autoTransform !== undefined ? { autoTransform: input.autoTransform } : {}),
        },
        "file_import",
      );
      if (!reply.ok) return { reply };
      try {
        state.importedFiles = await deps.callBusiness({ kind: "import.list" }, "file_import");
      } catch {
        state.importedFiles = [reply.file, ...state.importedFiles.filter(f => f.id !== reply.file.id)];
      }
      const projection = deps.isInitialized() ? await deps.syncAll() : deps.buildProjection();
      return { reply, projection };
    },
    async normalizeImportBatch(items: readonly ImportedFileRef[]): Promise<ImportBatchNormalizeReply> {
      const reply = await deps.callBusiness({ kind: "import.batch_normalize", items }, "file_import");
      if (reply.ok && reply.transform?.transformed) {
        try {
          state.importedFiles = await deps.callBusiness({ kind: "import.list" }, "file_import");
        } catch { /* Preserve prior import cache until next sync. */ }
      }
      return reply;
    },
    async readVideoFrames(id: string, maxFrames?: number): Promise<VideoFramesResult> {
      return deps.callBusiness(
        { kind: "import.video_frames", id, ...(maxFrames !== undefined ? { maxFrames } : {}) },
        "file_import",
      );
    },
    async removeImport(id: string): Promise<ConsoleProjection> {
      await deps.callBusiness({ kind: "import.remove", id }, "file_import");
      state.importedFiles = state.importedFiles.filter(f => f.id !== id);
      return deps.isInitialized() ? deps.syncAll() : deps.buildProjection();
    },
    async listSkills(): Promise<readonly SkillSummary[]> {
      state.skills = await deps.callBusiness({ kind: "skills.list" }, "tools_skills");
      return state.skills;
    },
    async getSkill(id: string, version?: number): Promise<SkillVersion> {
      return deps.callBusiness(
        version !== undefined ? { kind: "skills.get", id, version } : { kind: "skills.get", id },
        "tools_skills",
      );
    },
    async publishSkill(
      id: string,
      body: string,
      expectedVersion: number,
    ): Promise<{ readonly version: SkillVersion; readonly projection: ConsoleProjection }> {
      const version = await deps.callBusiness({ kind: "skills.publish", id, body, expectedVersion }, "tools_skills");
      state.skills = await deps.callBusiness({ kind: "skills.list" }, "tools_skills");
      try {
        state.skillCatalog = await deps.callBusiness({ kind: "skills.catalog" }, "tools_skills");
      } catch { /* Preserve prior skill catalog. */ }
      const projection = deps.isInitialized() ? await deps.syncAll() : deps.buildProjection();
      return { version, projection };
    },
    async getSkillCatalog(): Promise<PiSkillCatalog> {
      state.skillCatalog = await deps.callBusiness({ kind: "skills.catalog" }, "tools_skills");
      return state.skillCatalog;
    },
    async importSkill(
      input: SkillImportInput,
    ): Promise<{ readonly result: SkillImportResult; readonly projection: ConsoleProjection }> {
      const result = await deps.callBusiness(
        {
          kind: "skills.import",
          content: input.content,
          ...(input.id !== undefined ? { id: input.id } : {}),
          ...(input.expectedVersion !== undefined ? { expectedVersion: input.expectedVersion } : {}),
        },
        "tools_skills",
      );
      state.skills = await deps.callBusiness({ kind: "skills.list" }, "tools_skills");
      try {
        state.skillCatalog = await deps.callBusiness({ kind: "skills.catalog" }, "tools_skills");
      } catch { /* Preserve prior skill catalog. */ }
      const projection = deps.isInitialized() ? await deps.syncAll() : deps.buildProjection();
      return { result, projection };
    },
    async listMcp(): Promise<readonly McpExtensionView[]> {
      state.mcpExtensions = await deps.callBusiness({ kind: "mcp.list" }, "tools_mcp");
      return state.mcpExtensions;
    },
    async putMcp(input: {
      readonly id: string;
      readonly endpoint: string;
      readonly token?: string;
      readonly tools: readonly McpToolBinding[];
    }): Promise<{ readonly extension: McpExtensionView; readonly projection: ConsoleProjection }> {
      const extension = await deps.callBusiness(
        {
          kind: "mcp.put",
          id: input.id,
          endpoint: input.endpoint,
          ...(input.token !== undefined ? { token: input.token } : {}),
          tools: input.tools,
        },
        "tools_mcp",
      );
      state.mcpExtensions = await deps.callBusiness({ kind: "mcp.list" }, "tools_mcp");
      const projection = deps.isInitialized() ? await deps.syncAll() : deps.buildProjection();
      return { extension, projection };
    },
    async removeMcp(id: string): Promise<ConsoleProjection> {
      await deps.callBusiness({ kind: "mcp.remove", id }, "tools_mcp");
      state.mcpExtensions = state.mcpExtensions.filter(m => m.id !== id);
      return deps.isInitialized() ? deps.syncAll() : deps.buildProjection();
    },
    async testMcp(input: { readonly id?: string; readonly endpoint: string; readonly token?: string }): Promise<McpProbe> {
      return deps.callBusiness(
        {
          kind: "mcp.test",
          ...(input.id ? { id: input.id } : {}),
          endpoint: input.endpoint,
          ...(input.token !== undefined ? { token: input.token } : {}),
        },
        "tools_mcp",
      );
    },
    async createDepartment(
      name: string,
      charter: string,
      head: RoleProfile,
    ): Promise<{ readonly department: DepartmentView; readonly projection: ConsoleProjection }> {
      const department = await deps.callBusiness({ kind: "department.create", name, charter, head }, "owner_org");
      const projection = await deps.syncAll();
      return { department, projection };
    },
    async updateDepartment(
      departmentId: DepartmentId,
      expectedRev: number,
      name: string,
      charter: string,
    ): Promise<{ readonly department: DepartmentView; readonly projection: ConsoleProjection }> {
      const department = await deps.callBusiness(
        { kind: "department.update", departmentId, expectedRev, name, charter },
        "owner_org",
      );
      const projection = await deps.syncAll();
      return { department, projection };
    },
    async hireRole(
      departmentId: DepartmentId,
      expectedDepartmentRev: number,
      profile: RoleProfile,
    ): Promise<{ readonly role: RoleView; readonly projection: ConsoleProjection }> {
      const role = await deps.callBusiness(
        { kind: "role.hire", departmentId, expectedDepartmentRev, profile },
        "owner_org",
      );
      const projection = await deps.syncAll();
      return { role, projection };
    },
    async updateRole(
      roleId: RoleId,
      expectedRev: number,
      profile: RoleProfile,
    ): Promise<{ readonly role: RoleView; readonly projection: ConsoleProjection }> {
      const role = await deps.callBusiness({ kind: "role.update", roleId, expectedRev, profile }, "owner_org");
      const projection = await deps.syncAll();
      return { role, projection };
    },
    async retireRole(
      roleId: RoleId,
      expectedRev: number,
    ): Promise<{ readonly role: RoleView; readonly projection: ConsoleProjection }> {
      const role = await deps.callBusiness({ kind: "role.retire", roleId, expectedRev }, "owner_org");
      const projection = await deps.syncAll();
      return { role, projection };
    },
    async archiveDepartment(
      departmentId: DepartmentId,
      expectedRev: number,
    ): Promise<{ readonly department: DepartmentView; readonly projection: ConsoleProjection }> {
      const department = await deps.callBusiness({ kind: "department.archive", departmentId, expectedRev }, "owner_org");
      const projection = await deps.syncAll();
      return { department, projection };
    },
  };

  async function refreshSkills(): Promise<void> {
    invalidateLowFreq();
    await Promise.allSettled([
      deps.callBusiness({ kind: "skills.list" }, "tools_skills").then(v => { state.skills = v; }),
      deps.callBusiness({ kind: "skills.catalog" }, "tools_skills").then(v => { state.skillCatalog = v; }),
    ]);
  }

  return { state, hydrateAlways, invalidateLowFreq, refreshSkills, methods };
}
