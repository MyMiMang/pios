import { HEAD_DECISION_FIELDS, createRemotePeerHandlers, REMOTE_PEER_FIELDS, isRemotePeerCommand } from "./remote-commands.ts";
import { parseChineseTimeExpression } from "./proactive-nlp.ts";
import { randomUUID } from "node:crypto";
import { CompanyError, type CompanyStore } from "../../packages/company/src/index.ts";
import { defaultSystemLifecycleState, isMcpInvocation, isToolsAdminCommandName, type BusinessCommand, type BusinessReplies,
  type HostDriverStatus, type IpcResult, type MessageResult, type ModelRef, type RoleProfile, type SegmentId, type TaskId } from "../../packages/contracts/src/index.ts";
import { DesktopError, extractImportVideoFrames, imagePreviewDataUrl, ImportError, textPreview, type DesktopLifecycle } from "../../packages/platform/src/index.ts";
import { requireTools } from "./gateway.ts";
import { subscription } from "./subscription.ts";
import { ToolError, type ToolKit } from "../../packages/tools/src/index.ts";
import { RuntimeError, type DirectDialogCache, type Runtime } from "../../packages/runtime/src/index.ts";
import type {
  PiMcpHub, PiPromptsStore, PiSessionStore, PiSkillsAdapter, PiWorkspaceConfig,
} from "../../packages/pi-adapter/src/index.ts";
import type { AssistantVaultService } from "./assistant-vault.ts";
import { createAsyncWork, readOnlyWork } from "./async-work.ts";
import { respondWithTrust, type ChatApprovals } from "./chat-approvals.ts";
import {
  COORDINATION_FIELDS, createCoordinationHandlers, isCoordinationCommand, type AsyncWorkService,
} from "./coordination-commands.ts";
import { artifactDiff } from "./diff.ts";
import type { DockerHelper } from "./docker-helper.ts";
import type { DesktopPrefsService } from "./desktop-prefs.ts";
import type { ExtChannelsService } from "./ext-channels.ts";
import type { ManagedHindsight } from "./hindsight.ts";
import type { RoleAvatarsService } from "./role-avatars.ts";
import type { MissionWorkspacesService } from "./mission-workspaces.ts";
import type { CompanyOrchestrator } from "./orchestrator.ts";
import { projectChatHistory, projectConsoleSnapshot, projectMessageResult } from "./public-projection.ts";
import type { RepoQueueService } from "./repo-queue.ts";
import type { RoutinesService } from "./routines.ts";
import { STAGE_CARD_ID, type StageCardsService } from "./stage-cards.ts";
import type { createStageSandbox } from "./stage-sandbox.ts";
import type { VoiceService } from "./voice.ts";
import type { ProactiveEngine } from "./proactive-engine.ts";
import type { WorkerWorktreesService } from "./worker-worktree.ts";

export function decorateDriverStatus(status: HostDriverStatus, platform: NodeJS.Platform = process.platform): HostDriverStatus {
  if (platform === "win32") return { ...status, engineKind: "native_windows", nativeReady: true,
    permissionsGuide: "Windows 原生操控仅支持已解锁的当前用户桌面；UAC、安全桌面、锁屏、密码框和提权窗口不可操作。" };
  return platform === "darwin" ? { ...status, engineKind: "native_macos", nativeReady: true } : status;
}

export type PiCommandServices = Readonly<{
  skills: PiSkillsAdapter;
  sessions: PiSessionStore;
  dialogCache?: DirectDialogCache;
  workspace: PiWorkspaceConfig;
  missionWorkspaces: MissionWorkspacesService;
  dockerHelper: DockerHelper;
  roleAvatars?: RoleAvatarsService;
  desktopPrefs: DesktopPrefsService;
  mcp: PiMcpHub;
  prompts: PiPromptsStore;
  approvals: ChatApprovals;
  routines: RoutinesService;
  proactiveEngine?: Pick<ProactiveEngine, "nudge">;
  voice: VoiceService;
  localAsr?: import("./local-asr.ts").LocalAsrService;
  localTts?: import("./local-tts.ts").LocalTtsService;
  localKws?: import("./local-kws.ts").LocalKwsService;
  voiceMode?: ReturnType<typeof import("./voice-mode.ts").createVoiceMode>;
  remoteGateway?: import("./remote-gateway.ts").RemoteGateway;
  extChannels: ExtChannelsService;
  vault: AssistantVaultService;
  asyncWork?: AsyncWorkService;
  worktrees?: WorkerWorktreesService;
  repoQueue?: RepoQueueService;
  stageCards: StageCardsService;
  stageSandbox: ReturnType<typeof createStageSandbox>;
  lifecycleStatus?: () => import("../../packages/contracts/src/index.ts").SystemLifecycleState;
}>;

const apiFields = "channelKind endpoint channelId? accountId? secret? anonymous? proxyId? confirmEndpointChange?";
const fields: Readonly<Record<BusinessCommand["kind"], string>> = {
  "tools.capabilities": "", "artifact.read": "id", "artifact.diff": "id compareToId?", "system.lifecycle.status": "",
  "permissions.full.get": "", "permissions.full.set": "enabled expectedRev",
  "desktop.runtime.status": "", "desktop.runtime.install": "proxyId?", "desktop.runtime.cancel": "", "desktop.runtime.open": "",
  "desktop.status": "check?", "desktop.prepare": "proxyId? mirror?", "desktop.cancel": "",
  "desktop.start": "", "desktop.stop": "", "desktop.reset": "confirm", "desktop.remove": "confirm",
  "desktop.view": "", "desktop.control": "takenOver",
  "desktop.autostart.get": "", "desktop.autostart.set": "enabled",
  "desktop.files.list": "", "desktop.files.push": "name dataBase64",
  "desktop.files.pull": "name", "desktop.files.remove": "name",
  "host.driver.status": "", "host.driver.install": "proxyId? mirror?", "host.driver.cancel": "", "host.driver.uninstall": "",
  "import.put": "name mediaType encoding data autoTransform?", "import.list": "", "import.read": "id", "import.remove": "id",
  "import.read_chunk": "id offsetBytes? maxBytes?", "import.upload.begin": "name mediaType totalBytes",
  "import.upload.chunk": "uploadId offsetBytes dataBase64", "import.upload.commit": "uploadId autoTransform?",
  "import.batch_normalize": "items", "import.video_frames": "id maxFrames?",
  "skills.list": "", "skills.get": "id version?", "skills.publish": "id body expectedVersion",
  "skills.catalog": "", "skills.import": "content id? expectedVersion?",
  "skills.import.bundle": "id? files overwrite?", "skills.import.zip": "id? dataBase64 overwrite?",
  "skills.files": "name", "skills.file.read": "name path", "skills.remove": "name",
  "run.abort": "runId?", "run.steer": "runId text clientId? attachments? importedFiles?", "run.follow_up": "runId text clientId? attachments? importedFiles?",
  "segment.list": "", "segment.select": "segmentId", "segment.create": "title?",
  "segment.rename": "segmentId title", "segment.remove": "segmentId",
  "workspace.dir.get": "", "workspace.dir.set": "path",
  "department.workspace.list": "", "department.workspace.set": "departmentId path?",
  "chat.approvals.list": "", "chat.approval.respond": "id decision note? scope?",
  "chat.approval.grants.list": "", "chat.approval.grants.clear": "scope? category? missionId?",
  "mcp.list": "", "mcp.put": "id endpoint token? tools", "mcp.remove": "id", "mcp.test": "id? endpoint token?",
  "mcp.stdio.list": "", "mcp.stdio.put": "id transport command? args? env? url? headers? exposure? enabled? description?",
  "mcp.stdio.remove": "id", "mcp.stdio.test": "id? transport command? args? env? url? headers? exposure? enabled? description?",
  "prompts.list": "", "prompts.put": "name description? argumentHint? content", "prompts.remove": "name",
  "department.create": "name charter head", "department.update": "departmentId expectedRev name charter",
  "department.archive": "departmentId expectedRev",
  "role.avatar.list": "", "role.avatar.set": "roleId avatarId",
  "role.hire": "departmentId expectedDepartmentRev profile", "role.update": "roleId expectedRev profile",
  "role.retire": "roleId expectedRev",
  "memory.hindsight.status": "", "memory.hindsight.configure": "patch", "memory.hindsight.install": "",
  "memory.hindsight.cancel": "", "memory.hindsight.start": "", "memory.hindsight.stop": "", "memory.hindsight.rebuild": "",
  "memory.hindsight.consolidate": "",
  "rule.list": "", "rule.put": "expectedRulesEpoch id? expectedRev? companyKind title content",
  "rule.toggle": "id expectedRev expectedRulesEpoch enabled", "rule.revoke": "id expectedRev expectedRulesEpoch",
  "memory.search": "query layer? runId? scope? limit?", "memory.promote": "id expectedRev title content",
  "memory.department.list": "departmentId? query? limit? includeDisabled?", "memory.department.toggle": "id departmentId enabled",
  "memory.department.revoke": "id departmentId",
  "evolution.list": "", "evolution.propose": "clientId proposal", "evolution.verify": "id expectedRev",
  "evolution.trial": "id expectedRev limit expiresAt", "evolution.adopt": "id expectedRev",
  "evolution.revert": "id expectedRev", "evolution.dismiss": "id expectedRev",
  "evolution.reflect": "", "evolution.effects": "",
  "proactive.list": "status? includeFinished?", "proactive.create": "title body segmentId? sourceMessageId? dedupeKey? notifyChannelId? trigger? whenText?",
  "proactive.reschedule": "id expectedRev? fireAt? whenText? reason?", "proactive.cancel": "id expectedRev? reason?",
  "proactive.policy.get": "", "proactive.policy.set": "expectedRev patch", "proactive.deliveries": "itemId? limit?",
  "routine.list": "", "routine.put": "id? name prompt enabled? schedule targetRoleId? notifyChannelId?",
  "routine.toggle": "id enabled", "routine.remove": "id", "routine.run_now": "id",
  "voice.mode.start": "segmentId stt send", "voice.mode.keepalive": "modeId generation",
  "voice.mode.capture": "modeId generation phase utteranceId", "voice.mode.transcribe": "modeId generation purpose utteranceId audioBase64 mediaType",
  "voice.mode.submit": "modeId generation utteranceId text", "voice.mode.stop": "modeId generation why", "voice.mode.status": "modeId generation",
  "voice.config.get": "", "voice.config.set": "patch",
  "voice.asr.status": "", "voice.asr.install": "model proxyId? mirror?", "voice.asr.cancel": "", "voice.asr.uninstall": "model?",
  "voice.tts.status": "", "voice.tts.install": "model proxyId? mirror?", "voice.tts.cancel": "", "voice.tts.uninstall": "model?",
  "voice.kws.status": "", "voice.kws.install": "proxyId? mirror?", "voice.kws.cancel": "", "voice.kws.uninstall": "",
  "voice.speak": "text", "voice.stop": "", "voice.transcribe": "audioBase64 mediaType",
  "ext.channels.list": "", "ext.channels.put": "channel",
  "ext.channels.remove": "id", "ext.channels.test": "id", "ext.channels.send": "id text",
  "ext.channels.weixin.qr_start": "endpoint? proxyId?",
  "ext.channels.weixin.qr_poll": "qrcode channelId? name? endpoint? proxyId? voiceReplyMode?",
  "vault.list": "", "vault.put": "entry", "vault.remove": "id", "vault.test": "id",
  "console.snapshot": "", "department.view": "", "segment.turn": "", "runtime.view": "", "runtime.quota.refresh": "channel? accountId?",
  "company.initialize": "setup", "message.submit": "message", "message.result": "messageId",
  "executive.configure": "expectedRev selection", "company.models": "models expectedRulesEpoch",
  "mission.tree": "missionId", "mission.pause": "missionId expectedEpoch", "mission.resume": "missionId expectedEpoch",
  "mission.restore": "missionId expectedEpoch note?", "mission.cancel": "missionId expectedEpoch", "decision.respond": "response trustScope?",
  "effects.confirm": "runId missionId expectedEpoch note",
  "artifact.accept": "id note", "artifact.export": "id", "artifact.list": "missionId?",
  "tools.policy.get": "", "tools.policy.set": "expectedRev patch", "scene.list": "",
  "browser.takeover": "runId missionId expectedEpoch", "browser.release": "runId missionId expectedEpoch",
  "browser.frame": "runId missionId expectedEpoch",
  "artifact.revise.request": "id clientId instruction",
  "events.after": "cursor limit? waitMs?", "stream.after": "cursor limit? waitMs? bootId?",
  "stage.cards.list": "segmentId? missionId? limit?", "stage.cards.remove": "cardId", "stage.card.sandbox": "cardId theme?",
  "channel.models.discover": apiFields, "channel.test": apiFields + " modelId?",
  "channel.remove": "channelId expectedRevision",
  "channel.update": "expectedRevision channelId channel confirmEndpointChange? accountUpdates?",
  "channel.failover.set": "expectedRevision channel autoFailover order?",
  "account.cooldown.clear": "channel accountId?",
  "cli.status": "", "cli.install": "channelKind proxyId?", "cli.cancel": "channelKind accountId?",
  "cli.login.start": "channel accountId", "cli.login.cancel": "channel accountId",
  "cli.probe": "channel accountId syncChannel?", "cli.logout": "channel accountId",
  "channel.put": "channel expectedRevision", "account.put": "account expectedRevision secret?",
  "account.select": "channel accountId drain expectedRevision", "account.remove": "channel accountId expectedRevision",
  "proxy.put": "proxy expectedRevision", "proxy.remove": "proxyId expectedRevision",
  ...COORDINATION_FIELDS, ...REMOTE_PEER_FIELDS, ...HEAD_DECISION_FIELDS,
};

const OMIT_IF_NULL = new Set([
  "compareToId", "runId", "id", "title", "accountId", "layer", "scope", "query", "limit",
  "targetRoleId", "notifyChannelId", "before", "segmentId", "roleId", "messageId", "missionId",
  "selection", "note",
]);

function decode(value: unknown): BusinessCommand {
  if (!value || typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype ||
    !("kind" in value) || typeof value.kind !== "string" || !Object.hasOwn(fields, value.kind))
    throw new CompanyError("bad_request", "Unknown command");
  const keys = fields[value.kind as BusinessCommand["kind"]].split(" ").filter(Boolean);
  for (const k of Object.keys(value)) if (k !== "kind" && (k.endsWith("?") || (!keys.includes(k) && !keys.includes(k + "?"))))
    throw new CompanyError("bad_request", "Unexpected field");
  const raw = value as Record<string, unknown>;
  let normalized: Record<string, unknown> | null = null;
  for (const key of keys) {
    const k = key.replace(/\?$/, "");
    const optional = key.endsWith("?");
    if (optional && !Object.hasOwn(raw, k)) continue;
    const v = raw[k];
    if (optional && (v === undefined || (v === null && (OMIT_IF_NULL.has(k) ||
      (raw.kind === "chat.history" && k === "segmentId") || raw.kind === "tool.traces" ||
      String(raw.kind).startsWith("ext.channels.weixin."))))) {
      if (!normalized) normalized = { ...raw };
      delete normalized[k];
      continue;
    }
    if (raw.kind === "role.avatar.set" && k === "avatarId" && v === null) continue;
    if ((key === "proxyId?" || key === "mirror?") && v === null) continue;
    if ((raw.kind === "workspace.dir.set" || raw.kind === "department.workspace.set") && k === "path" && v === null) continue;
    const channelObject = k === "channel" && ["channel.put", "channel.update", "ext.channels.put"].includes(String(raw.kind));
    if (channelObject && (!v || typeof v !== "object" || Object.getPrototypeOf(v) !== Object.prototype))
      throw new CompanyError("bad_request", "Malformed channel");
    if (raw.kind === "voice.mode.capture" && k === "utteranceId" && v === null) continue;
    if (v == null || (k === "confirm" && v !== true) || (k === "mirror" && typeof v !== "string") ||
      ((k === "check" || k === "takenOver" || k === "enabled" || k === "overwrite" || k === "autoTransform" || k === "includeDisabled") && typeof v !== "boolean") ||
      (/^(id|.*Id|channel|name|note|content|text|prompt|dataBase64|audioBase64|mediaType|decision|title|qrcode|endpoint|voiceReplyMode)$/.test(k) &&
        !channelObject && typeof v !== "string") ||
      (k === "path" && typeof v !== "string") || (k === "cardId" && (typeof v !== "string" || !STAGE_CARD_ID.test(v))) ||
      (k === "theme" && v !== "dark" && v !== "light") ||
      (k === "bootId" && (typeof v !== "string" || !/^[0-9a-f]{64}$/.test(v))) ||
      (/^(expected.*|cursor|limit|waitMs|offsetBytes|maxBytes|totalBytes|maxFrames)$/.test(k) && !Number.isSafeInteger(v)))
      throw new CompanyError("bad_request", "Malformed command");
  }
  return (normalized ?? raw) as BusinessCommand;
}

function checkUnused(store: CompanyStore, channelId: string, removed?: ReadonlySet<string>) {
  if (removed?.size === 0) return;
  let company;
  try { company = store.getCompany(); }
  catch (error) {
    if (error instanceof CompanyError && error.code === "not_found") return;
    throw error;
  }
  const executive = store.getRoleVersion(store.getRole(company.executiveRoleId).profileHead);
  const affected = (ref: ModelRef) => ref.provider === channelId && (!removed || removed.has(ref.model));
  const used = company.allowedModels.some(affected) || affected(executive.modelRoute) ||
    store.getDepartmentViews().some(d => d.lifecycle !== "archived" && [d.head, ...d.specialists]
      .some(r => r.status === "active" && affected(r.profile.modelRoute)));
  if (used) throw new CompanyError("conflict", "Channel models are still enabled or assigned to a role");
}

export function companyCommands(store: CompanyStore, runtime: Runtime, host: CompanyOrchestrator, kit: ToolKit,
  hindsight: ManagedHindsight, desktop: DesktopLifecycle, pi: PiCommandServices) {
  const wait = subscription();
  const asyncWork = pi.asyncWork ?? createAsyncWork(readOnlyWork(kit), task => {
    host.workProgress({ kind: "async", task }, task.segmentId, { messageId: task.messageId });
  });
  const handleRemote = createRemotePeerHandlers(pi.remoteGateway);
  const handleCoordination = createCoordinationHandlers(store, runtime, host, asyncWork, pi.missionWorkspaces, pi.worktrees);
  function currentCompanySegment(): SegmentId | null {
    try { return store.getCompany().segmentId; }
    catch { return null; }
  }
  function driver() {
    if (!kit.driverManager) throw new ToolError("unavailable", "missing_driver_manager");
    return kit.driverManager;
  }
  function requireAbort(route: RoleProfile["modelRoute"]) {
    if (!runtime.roleCapabilities(route).supportsAbort) throw new RuntimeError("cancellation_unavailable", "denied");
  }
  function validated(profile: RoleProfile) {
    const route = profile.modelRoute;
    if (!route || !Array.isArray(profile.toolCaps) || !Array.isArray(profile.skillRefs) ||
      !profile.skillRefs.every(ref => typeof ref === "string") || !profile.toolCaps.every(name => typeof name === "string"))
      throw new CompanyError("bad_request", "Invalid profile");
    if (!store.getCompany().allowedModels.some(ref => ref.provider === route.provider && ref.model === route.model))
      throw new CompanyError("denied", "Model not allowed");
    // The exact role capability resolves to the scoped, paginated gateway tool, not the owner's artifact preview command.
    if (profile.toolCaps.some(name => name !== "artifact.read" && isToolsAdminCommandName(name) && !isMcpInvocation(name)))
      throw new CompanyError("denied", "Owner-only tool");
    requireTools(runtime, route);
    kit.skills.freeze(profile.skillRefs);
    return profile;
  }
  function reminderTime(value: unknown) {
    const expression = typeof value === "string" ? value.trim().normalize("NFKC") : "";
    const time = parseChineseTimeExpression(expression, Date.now());
    if (!time || time.matchedText !== expression)
      throw new CompanyError("bad_request", "请说清楚提醒时间", { userDetail: "请说清楚提醒时间，例如明天下午3点。" });
    return time.fireAt;
  }
  async function execute(c: BusinessCommand, signal?: AbortSignal): Promise<BusinessReplies[BusinessCommand["kind"]]> {
    if (pi.lifecycleStatus?.().expectedRestart && !["message.submit", "system.lifecycle.status", "stream.after", "events.after"].includes(c.kind))
      throw new CompanyError("busy", "更新交接中，请稍后再试");
    if (isRemotePeerCommand(c)) return handleRemote(c, signal);
    if (isCoordinationCommand(c)) {
      const res = await handleCoordination(c);
      return c.kind === "chat.history" ? projectChatHistory(res as readonly Readonly<{ result: MessageResult }>[]) as BusinessReplies["chat.history"] : res;
    }
    switch (c.kind) {
      case "tools.capabilities": return kit.capabilities(desktop.capability);
      case "permissions.full.get": return host.getFullAccess(desktop.capability);
      case "permissions.full.set": return host.setFullAccess(c.expectedRev, c.enabled, desktop.capability);
      case "desktop.runtime.status": return pi.dockerHelper.status();
      case "desktop.runtime.install": return pi.dockerHelper.install(c.proxyId);
      case "desktop.runtime.cancel": return pi.dockerHelper.cancel();
      case "desktop.runtime.open": return pi.dockerHelper.open();
      case "desktop.autostart.get": return pi.desktopPrefs.get();
      case "desktop.autostart.set": return pi.desktopPrefs.set(c.enabled);
      case "desktop.status": case "desktop.prepare": case "desktop.cancel": case "desktop.start": case "desktop.stop":
      case "desktop.view": case "desktop.control": case "desktop.reset": case "desktop.remove":
      case "desktop.files.list": case "desktop.files.push": case "desktop.files.pull": case "desktop.files.remove":
        return desktop.execute(c);
      case "host.driver.status": return decorateDriverStatus(driver().status());
      case "host.driver.install": return decorateDriverStatus(driver().install(runtime.driverDownload(c.proxyId, c.mirror)));
      case "memory.hindsight.status": case "memory.hindsight.configure": case "memory.hindsight.install":
      case "memory.hindsight.cancel": case "memory.hindsight.start": case "memory.hindsight.stop":
      case "memory.hindsight.rebuild": case "memory.hindsight.consolidate": return hindsight.execute(c);
      case "host.driver.cancel": return decorateDriverStatus(await driver().cancel());
      case "host.driver.uninstall": return decorateDriverStatus(await driver().uninstall());
      case "artifact.read": {
        const { id, title, mediaType, sizeBytes, contentHash } = store.getArtifact(c.id);
        const raw = store.exportArtifact(id);
        const imageDataUrl = imagePreviewDataUrl(mediaType, raw);
        return {
          id, title, mediaType, sizeBytes, contentHash,
          ...textPreview(mediaType, raw, undefined, title),
          ...(imageDataUrl ? { imageDataUrl } : {}),
        };
      }
      case "artifact.diff": return artifactDiff(store, c.id, c.compareToId);
      case "import.put": return kit.imports.put(c);
      case "import.list": return kit.imports.list();
      case "import.read": return kit.imports.read(c.id);
      case "import.read_chunk": return kit.imports.readChunk(c.id, c.offsetBytes, c.maxBytes);
      case "import.upload.begin": return kit.imports.beginUpload(c.name, c.mediaType, c.totalBytes);
      case "import.upload.chunk": return kit.imports.appendUploadChunk(c.uploadId, c.offsetBytes, c.dataBase64);
      case "import.upload.commit": return kit.imports.commitUpload(c.uploadId, c.autoTransform);
      case "import.batch_normalize": return kit.imports.normalizeBatch(c.items);
      case "import.video_frames": return extractImportVideoFrames(kit.imports, c.id, c.maxFrames === undefined ? {} : { maxFrames: c.maxFrames });
      case "import.remove": return kit.imports.remove(c.id);
      case "skills.list": return kit.skills.list();
      case "skills.get": return kit.skills.get(c.id, c.version);
      case "skills.publish": return kit.skills.publish(c.id, c.body, c.expectedVersion);
      case "skills.catalog": return pi.skills.catalog();
      case "skills.import": return pi.skills.importMarkdown(c);
      case "skills.import.bundle": return pi.skills.importBundle(c);
      case "skills.import.zip": return pi.skills.importZip(c);
      case "skills.files": return pi.skills.listFiles(c.name);
      case "skills.file.read": return pi.skills.readFile(c.name, c.path);
      case "skills.remove": return pi.skills.removeSkill(c.name);
      case "run.abort": return host.abortRun(c.runId);
      case "run.steer": return host.steerRun(c.runId, c.text, c);
      case "run.follow_up": return host.followUpRun(c.runId, c.text, c);
      case "segment.list": return pi.sessions.list(currentCompanySegment());
      case "segment.create": {
        const segId = currentCompanySegment() !== null ? store.turnPage() : (randomUUID() as SegmentId);
        return pi.sessions.create(segId, c.title);
      }
      case "segment.select": {
        const companySeg = currentCompanySegment();
        const existsInDb = companySeg === c.segmentId || (companySeg !== null && store.hasSegment(c.segmentId));
        const selected = pi.sessions.select(c.segmentId, existsInDb);
        if (companySeg !== null) store.selectSegment(selected.id);
        return selected;
      }
      case "segment.rename": return pi.sessions.rename(c.segmentId, c.title);
      case "segment.remove": {
        const companySeg = currentCompanySegment();
        const allSegments = pi.sessions.list(companySeg);
        const currentActive = companySeg ?? pi.sessions.activeId();
        if (currentActive === c.segmentId && allSegments.length <= 1) {
          throw new CompanyError("conflict", "Cannot remove sole active segment");
        }
        if (companySeg !== null && store.hasRunningInSegment(c.segmentId)) {
          throw new CompanyError("busy", "Segment has active runs");
        }
        const removed = pi.sessions.remove(c.segmentId);
        if (companySeg !== null) {
          const companyId = store.getCompany().id;
          pi.dialogCache?.invalidateThread(companyId, c.segmentId);
          pi.dialogCache?.invalidateThread(companyId, `brain-${c.segmentId}`);
        }
        if (companySeg === c.segmentId) {
          const nextActive = pi.sessions.activeId();
          if (nextActive) store.selectSegment(nextActive);
        }
        return removed;
      }
      case "workspace.dir.get": return pi.workspace.get();
      case "workspace.dir.set": return pi.workspace.set(c.path);
      case "department.workspace.list": return pi.missionWorkspaces.listDepartments();
      case "department.workspace.set": {
        const dept = store.getDepartmentViews().find(d => d.id === c.departmentId);
        if (!dept) throw new CompanyError("not_found", "Unknown department");
        if (dept.lifecycle === "archived") throw new CompanyError("conflict", "Archived department cannot change workspace");
        return pi.missionWorkspaces.bindForDepartment(dept.id, dept.name, c.path ?? null, store.fullAccessState().enabled);
      }
      case "chat.approvals.list": return pi.approvals.list();
      case "chat.approval.respond": return pi.approvals.respond(c.id, c.decision, c.note, c.scope);
      case "chat.approval.grants.list": return pi.approvals.listGrants();
      case "chat.approval.grants.clear": return pi.approvals.clearGrants(c);
      case "mcp.list": return kit.mcp.list();
      case "mcp.put": return kit.mcp.put(c.id, c.endpoint, c.tools, c.token);
      case "mcp.remove": return kit.mcp.remove(c.id);
      case "mcp.test": return kit.mcp.test(c.id, c.endpoint, c.token, signal);
      case "mcp.stdio.list": return pi.mcp.list();
      case "mcp.stdio.put": return pi.mcp.put(c);
      case "mcp.stdio.remove": return pi.mcp.remove(c.id);
      case "mcp.stdio.test": return pi.mcp.test(c, signal);
      case "prompts.list": return pi.prompts.list();
      case "prompts.put": return pi.prompts.put(c);
      case "prompts.remove": return pi.prompts.remove(c.name);
      case "department.create": return store.ownerCreateDepartment(c.name, c.charter, validated(c.head));
      case "department.update": return store.ownerUpdateDepartment(c.departmentId, c.expectedRev, c.name, c.charter);
      case "department.archive": return store.ownerArchiveDepartment(c.departmentId, c.expectedRev);
      case "role.avatar.list": return pi.roleAvatars?.list() ?? Object.freeze({});
      case "role.avatar.set": {
        if (store.getCompany().executiveRoleId !== c.roleId) {
          try { store.getRole(c.roleId); }
          catch (error) {
            if (error instanceof CompanyError && error.code === "not_found") throw new CompanyError("not_found", "Unknown role");
            throw error;
          }
        }
        if (!pi.roleAvatars) throw new CompanyError("unavailable", "头像偏好服务不可用");
        return pi.roleAvatars.set(c.roleId, c.avatarId);
      }
      case "role.hire": return store.ownerHireRole(c.departmentId, c.expectedDepartmentRev, validated(c.profile));
      case "role.update": return store.ownerUpdateRole(c.roleId, c.expectedRev, validated(c.profile));
      case "role.retire": return store.ownerRetireRole(c.roleId, c.expectedRev);
      case "rule.list": case "rule.put": case "rule.toggle": case "rule.revoke":
      case "memory.search": case "memory.promote": case "memory.department.list": case "memory.department.toggle": case "memory.department.revoke":
      case "evolution.list": case "evolution.propose": case "evolution.verify": case "evolution.trial":
      case "evolution.adopt": case "evolution.revert": case "evolution.dismiss":
        return host.learn(c, signal);
      case "evolution.reflect": return await host.reflectEvolution(signal);
      case "evolution.effects": return host.evolutionEffects();
      case "proactive.list": { const { kind: _kind, ...filter } = c; return store.listProactiveItems(filter); }
      case "proactive.create": {
        const { kind: _kind, whenText, trigger, ...data } = c;
        if (trigger !== undefined && whenText !== undefined) throw new CompanyError("bad_request", "请只填写一种提醒时间");
        const item = store.createProactiveItem({ ...data, trigger: trigger === undefined ? { kind: "once", fireAt: reminderTime(whenText) } : trigger });
        void pi.proactiveEngine?.nudge();
        return item;
      }
      case "proactive.reschedule": {
        const { kind: _kind, whenText, fireAt, ...data } = c;
        if (fireAt !== undefined && whenText !== undefined) throw new CompanyError("bad_request", "请只填写一种提醒时间");
        const item = store.rescheduleProactiveItem({ ...data, fireAt: fireAt === undefined ? reminderTime(whenText) : fireAt });
        void pi.proactiveEngine?.nudge();
        return item;
      }
      case "proactive.cancel": return store.cancelProactiveItem(c.id, c.expectedRev, c.reason);
      case "proactive.policy.get": return store.getProactivePolicy();
      case "proactive.policy.set": {
        const policy = store.setProactivePolicy(c.expectedRev, c.patch);
        void pi.proactiveEngine?.nudge();
        return policy;
      }
      case "proactive.deliveries": { const { kind: _kind, ...filter } = c; return store.listProactiveDeliveries(filter); }
      case "routine.list": return pi.routines.list();
      case "routine.put": return pi.routines.put(c);
      case "routine.toggle": return pi.routines.toggle(c.id, c.enabled);
      case "routine.remove": return pi.routines.remove(c.id);
      case "routine.run_now": return pi.routines.runNow(c.id);
      case "voice.mode.start": case "voice.mode.keepalive": case "voice.mode.capture": case "voice.mode.transcribe":
      case "voice.mode.submit": case "voice.mode.stop": case "voice.mode.status": {
        if (!pi.voiceMode) throw new CompanyError("unavailable", "连续语音操控暂不可用");
        return pi.voiceMode.command(c, signal ?? new AbortController().signal);
      }
      case "voice.asr.status": case "voice.asr.install": case "voice.asr.cancel": case "voice.asr.uninstall": {
        if ("model" in c && c.model !== "sensevoice-small" && c.model !== "paraformer-zh")
          throw new CompanyError("bad_request", "无效的离线识别模型");
        if (pi.localAsr) {
          if (c.kind === "voice.asr.install") return pi.localAsr.install(c.model, { proxyId: c.proxyId ?? null, mirror: c.mirror ?? null });
          if (c.kind === "voice.asr.cancel") return pi.localAsr.cancel();
          if (c.kind === "voice.asr.uninstall") return pi.localAsr.uninstall(c.model);
          return pi.localAsr.status();
        }
        return { supported: false, state: "not_installed", runtimeInstalled: false, activeModel: null,
          installingModel: null, progress: null, error: null, models: [
          { id: "sensevoice-small", name: "SenseVoice Small", description: "本地识别不可用", sizeMb: 0, installed: false },
          { id: "paraformer-zh", name: "Paraformer 中文", description: "本地识别不可用", sizeMb: 0, installed: false },
        ] };
      }
      case "voice.tts.status": case "voice.tts.install": case "voice.tts.cancel": case "voice.tts.uninstall": {
        if ("model" in c && c.model !== "melo-zh-en" && c.model !== "kokoro-zh-v1_1")
          throw new CompanyError("bad_request", "无效的离线语音合成模型");
        if (!pi.localTts) throw new CompanyError("unavailable", "离线语音合成暂不可用");
        if (c.kind === "voice.tts.install") return pi.localTts.install(c.model, { proxyId: c.proxyId ?? null, mirror: c.mirror ?? null });
        if (c.kind === "voice.tts.cancel") return pi.localTts.cancel();
        if (c.kind === "voice.tts.uninstall") return pi.localTts.uninstall(c.model);
        return pi.localTts.status();
      }
      case "voice.kws.status": case "voice.kws.install": case "voice.kws.cancel": case "voice.kws.uninstall": {
        if (!pi.localKws) throw new CompanyError("unavailable", "离线唤醒暂不可用");
        if (c.kind === "voice.kws.install") return pi.localKws.install({ proxyId: c.proxyId ?? null, mirror: c.mirror ?? null });
        if (c.kind === "voice.kws.cancel") return pi.localKws.cancel();
        if (c.kind === "voice.kws.uninstall") return pi.localKws.uninstall();
        return pi.localKws.status();
      }
      case "voice.config.get": return pi.voice.getConfig(signal);
      case "voice.config.set": return pi.voice.setConfig(c.patch, signal);
      case "voice.speak": return pi.voice.speak(c.text, signal);
      case "voice.stop": return pi.voice.stop();
      case "voice.transcribe": return pi.voice.transcribe(c.audioBase64, c.mediaType, signal);
      case "ext.channels.list": return pi.extChannels.list(signal);
      case "ext.channels.put": return pi.extChannels.put(c.channel, signal);
      case "ext.channels.remove": return pi.extChannels.remove(c.id, signal);
      case "ext.channels.test": return pi.extChannels.test(c.id, signal);
      case "ext.channels.send": return pi.extChannels.send(c.id, c.text, signal);
      case "ext.channels.weixin.qr_start": return pi.extChannels.weixinQrStart(c, signal);
      case "ext.channels.weixin.qr_poll": return pi.extChannels.weixinQrPoll(c, signal);
      case "vault.list": return pi.vault.list(signal);
      case "vault.put": return pi.vault.put(c.entry, signal);
      case "vault.remove": return pi.vault.remove(c.id, signal);
      case "vault.test": return pi.vault.test(c.id, signal);
      case "company.initialize":
        for (const ref of c.setup.allowedModels) runtime.checkModel(ref);
        requireAbort(c.setup.executive.modelRoute);
        return store.initializeCompany(c.setup);
      case "executive.configure":
        requireAbort(c.selection);
        return store.configureExecutive(c.selection, c.expectedRev);
      case "company.models":
        for (const ref of c.models) runtime.checkModel(ref);
        return store.setAllowedModels(c.models, c.expectedRulesEpoch);
      case "console.snapshot": {
        const snapshot = projectConsoleSnapshot(store.getConsoleSnapshot()), missionQueue = pi?.repoQueue?.snapshot();
        return missionQueue && Object.keys(missionQueue).length ? { ...snapshot, missionQueue } : snapshot;
      }
      case "system.lifecycle.status":
        return pi.lifecycleStatus?.() ?? defaultSystemLifecycleState(process.platform === "darwin");
      case "department.view": return store.getDepartmentViews();
      case "segment.turn": {
        const next = store.turnPage();
        pi.sessions.create(next);
        return next;
      }
      case "message.submit": return host.submitMessage(c.message);
      case "message.result": return projectMessageResult(store.getMessageResult(c.messageId));
      case "mission.tree": return store.getMissionTree(c.missionId);
      case "mission.pause": return host.pauseMission(c.missionId, c.expectedEpoch);
      case "mission.resume": return host.resumeMission(c.missionId, c.expectedEpoch);
      case "mission.restore": return host.restoreMission(c.missionId, c.expectedEpoch, c.note);
      case "mission.cancel":
        if (store.hasTask(c.missionId as string as TaskId))
          throw new CompanyError("bad_request", "这是任务 ID；禁止用整盘取消操作任务，请使用 cancel_task");
        return host.cancelMission(c.missionId, c.expectedEpoch);
      case "effects.confirm": return store.confirmEffects(c.missionId, c.expectedEpoch, c.runId, c.note);
      case "head.decision.list": return { decisions: store.listHeadDecisions() };
      case "head.decision.respond": {
        const result = store.respondHeadDecision(c);
        if (result.missionCancelled) host.afterCancellation(result.decision.missionId);
        else if (result.decision.state === "answered") host.scheduleMission(result.decision.missionId);
        return result;
      }
      case "decision.respond": return respondWithTrust(store, pi.approvals?.trustStore, host.respondApproval, c.response, c.trustScope);
      case "artifact.accept": return store.verifyArtifact(c.id, { level: "owner_accepted", note: c.note });
      case "artifact.list": return store.listArtifacts(c.missionId);
      case "artifact.export": return { encoding: "base64", data: Buffer.from(store.exportArtifact(c.id)).toString("base64") };
      case "events.after": return wait(c.waitMs, signal, store.onCommit,
        () => store.getEventsAfter(c.cursor, c.limit), page => page.events.length > 0);
      case "stream.after": return wait(c.waitMs, signal, host.onFrame,
        () => host.streamAfter(c.cursor, c.limit, c.bootId), page => page.frames.length > 0 || page.gap);
      case "stage.cards.list": return pi.stageCards.list(c);
      case "stage.cards.remove": return pi.stageCards.remove(c.cardId);
      case "stage.card.sandbox": return pi.stageSandbox.issue(pi.stageCards.get(c.cardId), c.theme);
      case "tools.policy.get": return store.toolsPolicy();
      case "tools.policy.set": return host.setToolsPolicy(c.expectedRev, c.patch);
      case "scene.list": return host.scenes();
      case "browser.takeover": return host.takeover(c);
      case "browser.release": return host.release(c);
      case "browser.frame": return host.browserFrame(c);
      case "artifact.revise.request": return host.requestRevision({ id: c.id, clientId: c.clientId, instruction: c.instruction });
      case "runtime.view": return runtime.view();
      case "runtime.quota.refresh": return runtime.refreshQuota(c.channel, c.accountId, signal);
      case "account.cooldown.clear": return runtime.clearCooldown(c.channel, c.accountId);
      case "channel.failover.set": return runtime.change(c);
      case "channel.models.discover": case "channel.test":
        return runtime.discovery(c, signal ?? new AbortController().signal);
      case "channel.update": {
        if (c.channel.id !== c.channelId || !Array.isArray(c.channel.models))
          throw new CompanyError("bad_request", "Invalid channel");
        const old = runtime.view().channels.find(ch => ch.id === c.channelId);
        // Only actual removals on this platform can invalidate an existing company reference.
        const kept = new Set(c.channel.models.filter(m => m.platform === process.platform).map(m => m.id));
        const removed = old?.models.filter(m => m.platform === process.platform && !kept.has(m.id)).map(m => m.id);
        checkUnused(store, c.channelId, new Set(removed));
        return runtime.change(c);
      }
      case "channel.remove":
        checkUnused(store, c.channelId);
        return runtime.change(c);
      case "cli.install": case "cli.status": case "cli.login.start": case "cli.login.cancel":
      case "cli.cancel": case "cli.logout": case "cli.probe": return runtime.cli.execute(c, signal);
      case "channel.put": case "account.put": case "account.select": case "account.remove":
      case "proxy.put": case "proxy.remove": return runtime.change(c);
    }
  }
  return async (input: unknown, signal?: AbortSignal): Promise<IpcResult<unknown>> => {
    try { return { ok: true, value: await execute(decode(input), signal) }; }
    catch (error) {
      if (error instanceof CompanyError) {
        const { reason, userDetail } = error.presentation ?? {};
        return { ok: false, code: error.code, ...(reason ? { reason } : {}), ...(userDetail ? { detail: userDetail } : {}) };
      }
      if (error instanceof ImportError) return { ok: false, code: error.code, detail: error.userDetail };
      if (error instanceof RuntimeError || error instanceof ToolError ||
        error instanceof DesktopError) return { ok: false, code: error.code };
      return { ok: false, code: error instanceof TypeError ? "bad_request" : "unavailable" };
    }
  };
}
