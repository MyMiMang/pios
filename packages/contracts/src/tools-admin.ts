import type { AttachmentTransformInfo, ImportedFileChunk, ImportUploadBeginReply, ImportUploadChunkReply,
  ImportUploadCommitReply, ImportBatchNormalizeReply, VideoFramesResult } from "./attachments.ts";
import type { ArtifactId, DepartmentId, DepartmentView, RoleId, RoleProfile, RoleView, UtcMillis } from "./organization.ts";
import type { ErrorCode } from "./ipc.ts";
import type { InstallProgress } from "./runtime.ts";

export type HostDriverStatus = Readonly<{
  installed: boolean; version: string | null; availableVersion: string | null;
  operation: "install" | "uninstall" | null; progress: InstallProgress | null;
  error: ErrorCode | null; daemonRunning: boolean; permissionsGuide: string;
  engineKind?: "native_macos" | "native_windows" | "cua" | "win32" | "unsupported"; nativeReady?: boolean;
}>;

export type EngineCapability = Readonly<{ available: boolean; detail: string; reason: string | null }>;
export type ToolCapabilities = Readonly<{
  builtinBrowser: EngineCapability; assistantDesktop: EngineCapability; hostControl: EngineCapability;
}>;
export type TextPreview = Readonly<{
  isText: boolean; content: string | null; truncated: boolean; readonly imageDataUrl?: string | null;
}>;
export type ArtifactPreview = TextPreview & Readonly<{
  id: ArtifactId; title: string; mediaType: string; sizeBytes: number; contentHash: string;
}>;
export type ImportedFileRef = Readonly<{
  id: string; name: string; mediaType: string; sizeBytes: number; sha256: string;
}>;
export type ImportedFileSummary = ImportedFileRef & Readonly<{ isText: boolean; createdAt: UtcMillis; transform?: AttachmentTransformInfo }>;
export type ImportInput = Readonly<{ name: string; mediaType: string; encoding: "utf8" | "base64"; data: string; autoTransform?: boolean }>;

export type SkillVersion = Readonly<{
  id: string; version: number; previous: string | null; body: string; sha256: string; ref: string;
}>;
export type SkillSummary = Omit<SkillVersion, "previous"> & Readonly<{ preview: string; totalVersions: number }>;
export type PiSkillView = Readonly<{
  name: string; description: string; source: "registry" | "directory";
  disableModelInvocation: boolean; version: number | null; ref: string | null; location: string;
}>;
export type PiSkillDiagnostic = Readonly<{
  type: "warning" | "collision"; message: string; path: string;
}>;
export type PiSkillCatalog = Readonly<{
  skills: readonly PiSkillView[]; diagnostics: readonly PiSkillDiagnostic[]; skillsDir: string;
}>;
export type SkillImportInput = Readonly<{ content: string; id?: string; expectedVersion?: number }>;
export type SkillImportResult = Readonly<{ skill: SkillVersion; name: string; description: string }>;
export type McpToolBinding = Readonly<{ alias: string; remote: string; risk: "read" | "write" | "outbound" }>;
export type McpExtensionView = Readonly<{
  id: string; endpoint: string; tokenConfigured: true; tools: readonly McpToolBinding[];
}>;
export type McpProbe = Readonly<{
  ok: true; latencyMs: number; protocolVersion: string;
  remoteTools: readonly Readonly<{ name: string; description: string }>[];
}>;

export type ToolsAdminCommand = Readonly<
  | { kind: "tools.capabilities" }
  | { kind: "host.driver.status" }
  | { kind: "host.driver.install"; proxyId?: string | null; mirror?: string | null }
  | { kind: "host.driver.cancel" }
  | { kind: "host.driver.uninstall" }
  | { kind: "artifact.read"; id: ArtifactId }
  | ({ kind: "import.put" } & ImportInput)
  | { kind: "import.list" }
  | { kind: "import.read"; id: string }
  | { kind: "import.read_chunk"; id: string; offsetBytes?: number; maxBytes?: number }
  | { kind: "import.upload.begin"; name: string; mediaType: string; totalBytes: number }
  | { kind: "import.upload.chunk"; uploadId: string; offsetBytes: number; dataBase64: string }
  | { kind: "import.upload.commit"; uploadId: string; autoTransform?: boolean }
  | { kind: "import.batch_normalize"; items: readonly ImportedFileRef[] }
  | { kind: "import.video_frames"; id: string; maxFrames?: number }
  | { kind: "import.remove"; id: string }
  | { kind: "skills.list" }
  | { kind: "skills.get"; id: string; version?: number }
  | { kind: "skills.publish"; id: string; body: string; expectedVersion: number }
  | { kind: "skills.catalog" }
  | ({ kind: "skills.import" } & SkillImportInput)
  | { kind: "mcp.list" }
  | { kind: "mcp.put"; id: string; endpoint: string; token?: string; tools: readonly McpToolBinding[] }
  | { kind: "mcp.remove"; id: string }
  | { kind: "mcp.test"; id?: string; endpoint: string; token?: string }
  | { kind: "department.create"; name: string; charter: string; head: RoleProfile }
  | { kind: "department.update"; departmentId: DepartmentId; expectedRev: number; name: string; charter: string }
  | { kind: "role.hire"; departmentId: DepartmentId; expectedDepartmentRev: number; profile: RoleProfile }
  | { kind: "role.update"; roleId: RoleId; expectedRev: number; profile: RoleProfile }
  | { kind: "role.retire"; roleId: RoleId; expectedRev: number }
  | { kind: "department.archive"; departmentId: DepartmentId; expectedRev: number }
>;
type Removed = Readonly<{ id: string; removed: true }>;
export type ToolsAdminReplies = {
  "tools.capabilities": ToolCapabilities;
  "host.driver.status": HostDriverStatus;
  "host.driver.install": HostDriverStatus;
  "host.driver.cancel": HostDriverStatus;
  "host.driver.uninstall": HostDriverStatus;
  "artifact.read": ArtifactPreview;
  "import.put": ImportedFileSummary;
  "import.list": readonly ImportedFileSummary[];
  "import.read": ImportedFileSummary & TextPreview;
  "import.read_chunk": ImportedFileChunk;
  "import.upload.begin": ImportUploadBeginReply;
  "import.upload.chunk": ImportUploadChunkReply;
  "import.upload.commit": ImportUploadCommitReply;
  "import.batch_normalize": ImportBatchNormalizeReply;
  "import.video_frames": VideoFramesResult;
  "import.remove": Removed;
  "skills.list": readonly SkillSummary[];
  "skills.get": SkillVersion;
  "skills.publish": SkillVersion;
  "skills.catalog": PiSkillCatalog;
  "skills.import": SkillImportResult;
  "mcp.list": readonly McpExtensionView[];
  "mcp.put": McpExtensionView;
  "mcp.remove": Removed;
  "mcp.test": McpProbe;
  "department.create": DepartmentView;
  "department.update": DepartmentView;
  "role.hire": RoleView;
  "role.update": RoleView;
  "role.retire": RoleView;
  "department.archive": DepartmentView;
};

import { isDesktopCommandName } from "./desktop.ts";
import { isPermissionsCommandName } from "./permissions.ts";
import { isPiAdminCommandName } from "./pi-features.ts";
import { isPhase3CommandName } from "./phase3.ts";
import { isVaultCommandName } from "./vault.ts";
import { isRemotePeerCommandName } from "./remote.ts";

export function isHostDriverCommandName(name: string) {
  return /^host\.driver(?:\.|$)/.test(name.normalize("NFKC").replaceAll("__", ".").toLowerCase());
}

/** Only a private registry binding may grant a three-part MCP invocation, never its management surface. */
export function isToolsAdminCommandName(name: string) {
  if (isHostDriverCommandName(name) || isDesktopCommandName(name) || isPermissionsCommandName(name) ||
    isPiAdminCommandName(name) || isPhase3CommandName(name) || isVaultCommandName(name) ||
    isRemotePeerCommandName(name)) return true;
  const normalized = name.normalize("NFKC").replaceAll("__", ".").toLowerCase();
  return /^(?:import|skills|mcp|tools|scene|worktree)\.|^(?:department\.(?:create|update|archive)|role\.(?:hire|update|retire)|artifact\.(?:read|revise\.request)|browser\.(?:takeover|release|frame))(?:\.|$)/.test(normalized);
}
export function isMcpInvocation(name: string) {
  return /^mcp\.[a-z][a-z0-9-]{0,23}\.[a-z][a-z0-9-]{0,23}$/.test(name);
}
