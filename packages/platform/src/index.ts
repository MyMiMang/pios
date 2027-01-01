export { computeBundleDigest, computeBundleDigestFromEntries } from "./bundle-digest.ts";
export { readPrivateJson, writePrivateJsonAtomic, readRootIdentityReadOnly } from "./writer-lease.ts";
export { windowsSystemEnv } from "./ownership.ts";
export { resolveDataRoot, type Fixture } from "./root.ts";
export { acquireWriter, assertWriter, companyFile, writerFixtureBase, type Writer, type WriterInfo } from "./writer.ts";
export {
  assertCleanSyntax, assertNamesAllowed, below, controlConflictWarning, entry, guardPath, isForeignProductName, verifyChain,
  type GuardContext,
} from "./hard-guard/index.ts";
export { createHousekeeping } from "./housekeeping.ts";
export { startIpc } from "./ipc.ts";
export { verifySidecar } from "./client.ts";
export { artifactStorage, type ArtifactStorage } from "./artifact-storage.ts";

export { runtimeFiles } from "./runtime-files.ts";
export { pinnedRelease, type ManagedRelease, type MirrorFixtures } from "./managed-install.ts";

export { commandClient, routeInternalCommands, type CommandHandler } from "./business.ts";

export { toolFiles, ImportError, type ToolFiles, type AttemptPaths, type SelectedFile } from "./tool-files.ts";
export { extractVideoFrames, extractImportVideoFrames, VIDEO_FRAME_TIMEOUT_MS, type VideoFrameExtractor } from "./video-frames.ts";
export { imagePreviewDataUrl, textPreview } from "./preview.ts";
export { chromiumLauncher, type ChromiumFixture, type ChromiumChild } from "./chromium.ts";
export { cuaInstaller, cuaRelease, type CuaAsset, type CuaDownload } from "./cua-install.ts";
export { missingDesktop } from "./containers.ts";
export { createDesktopGuestClient, guestTools, type DesktopGuestClient, type DesktopGuestConfig,
  type DesktopGuestFixture, type DesktopGuestRecord, type DesktopGuestTool } from "./desktop-guest.ts";
export { createDesktopLifecycle, type DesktopBootCredentials, type DesktopGuestBridge, type DesktopLifecycle,
  type DesktopLifecycleFixture, type DesktopViewerFixture } from "./desktop-lifecycle.ts";
export { DesktopError, type DesktopCli } from "./desktop-cli.ts";
export { createSecretBox, type SecretBox } from "./secret-box.ts";
export { cuaSystem, type CuaFixture, type CuaSession } from "./cua-session.ts";
export type { Foreground } from "./cua-focus.ts";
export type { CuaMethod, CuaRecord } from "./cua-channel.ts";

export { batchBranchHeads, commitWorkerBranch, isGitRepo, inspectWorkerBranch, mergeWorkerBranch, partitionNonGitScopes, prepareWorkerBranch, removeWorkerWorktree, rollbackBranchMerge, type BranchInspection, type MergeResult, type RollbackResult, type ScopeAssignment, type ScopeConflict, type WorkerBranch, type WorkerCommitResult } from "./git-collab.ts";

export { createHostWitness, hostPlatform, hostPermissionsGuide, parseHostWitness } from "./host-witness.ts";
export {
  computeHostNativeActionDigest, createHostNativeClient, HOST_NATIVE_MAX_REQUEST_BYTES,
  HOST_NATIVE_MAX_RESPONSE_BYTES, HOST_NATIVE_PATH, HOST_NATIVE_TIMEOUT_MS, HostNativeError,
  hostNativeProof, mapHostNativePoint, normalizeHostNativeAction,
  type HostNativeClient, type HostNativeClientOptions, type HostNativeFrameSize, type HostNativePoint,
} from "./host-native-client.ts";
export { miniSkydiveInstaller, miniSkydiveRelease, verifyMiniSkydiveManifest,
  type MiniSkydiveInstaller, type MiniSkydiveAsset } from "./miniskydive-install.ts";
export { createMiniSkydiveMcpClient, type MiniSkydiveMcpClient, type MiniSkydiveTransport,
  type MiniSkydiveFrame, type MiniSkydiveCommand, type MiniSkydiveArgs } from "./miniskydive-mcp.ts";

export { localAttachmentAdapters, normalizeAttachmentBatch, transformOversizedAttachment,
  type AttachmentBytes, type AttachmentTransformAdapters } from "./attachment-transform.ts";
export { createImportUpload } from "./import-upload.ts";

export { createLocalAsrInstaller, type LocalAsrFixture } from "./local-asr-install.ts";
export { createLocalTtsInstaller, createLocalKwsInstaller, localSpeakerIds, type LocalVoiceFixture } from "./local-voice-assets.ts";
