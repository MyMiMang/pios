import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import type {
  CompanyId, ConsoleSnapshot, DepartmentId, DepartmentView, Id, InboxMessage, MessageId,
  MessageResult, Mission, MissionId, ModelPick, PiMcpServerView, PiSkillView, PromptTemplateView,
  RoleId, RoleView, Run, RunId, SegmentId, VersionId, VoiceConfigView,
} from "@pios/contracts";
import {
  applySlashSelection, buildSlashCandidates, detectSlashQuery, filterSlashCandidates,
  formatRunFailureText, isCancelledRun, isDirectDepartmentMessage, normalizeAudioMime,
  normalizeClipboardFile, resolveAttachmentFallbackPrompt, resolveMessageOwnerRoleId,
  splitDroppedFiles,
} from "../apps/console/src/api/chat-format.ts";
import { projectHostSnapshot } from "../apps/console/src/api/host-projection.ts";
import { buildMcpSaveInput, buildMcpTestInput } from "../apps/console/src/api/mcp-form-helpers.ts";
import {
  buildSafeDownloadName, openExternalUrl, pickNativeDirectory, saveBase64File,
} from "../apps/console/src/api/native-bridge.ts";
import { inferSafeMimeType } from "../apps/console/src/api/tools-admin-format.ts";
import type { ConsoleProjection, StreamDraft } from "../apps/console/src/api/types.ts";

interface ComponentHarnessApi {
  readonly renderDeptDirectChat: (params: {
    readonly role: RoleView;
    readonly snapshot: ConsoleSnapshot;
    readonly messageResults?: Readonly<Record<string, MessageResult>>;
    readonly streams?: readonly StreamDraft[];
  }) => string;
  readonly renderDeptLiveStream: (role: RoleView, streams: readonly StreamDraft[]) => string;
  readonly renderVoiceCard: (cfg: VoiceConfigView, speakingId: string | null, voiceBusyKey: string | null) => string;
  readonly renderChatView: (params: {
    readonly data: ConsoleProjection;
    readonly streams: readonly StreamDraft[];
    readonly voiceConfig: VoiceConfigView | null;
    readonly speakingId: string | null;
    readonly voiceBusyKey: string | null;
  }) => string;
  readonly renderMcpSection: (servers: readonly PiMcpServerView[]) => string;
  readonly renderWorkspaceDirCard: (withNativeShell: boolean) => string;
}

const consoleRoot = fileURLToPath(new URL("../apps/console", import.meta.url));
const virtualId = "\0console-deep-audit-harness.tsx";

const harnessSource = `
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DepartmentDirectChat, DepartmentLiveStream } from "/src/components/DepartmentDirectChat.tsx";
import { VoiceSettingsCard } from "/src/components/VoiceSettingsCard.tsx";
import { ChatView } from "/src/components/ChatView.tsx";
import { McpStdioSection } from "/src/components/McpStdioSection.tsx";
import { WorkspaceDirCard } from "/src/components/WorkspaceDirCard.tsx";

const noop = async () => false;
const makePhase3 = (overrides = {}) => ({
  routines: [], routineBusyKey: null, refreshRoutines: async () => [],
  saveRoutine: async () => ({ ok: false, message: "" }), toggleRoutine: noop, removeRoutine: noop, runRoutineNow: noop,
  voiceConfig: null, voiceBusyKey: null, speakingId: null, refreshVoiceConfig: async () => null,
  saveVoiceConfig: async () => ({ ok: false, message: "" }), speakText: noop, stopAudio: () => {},
  transcribeAudio: async () => null, extChannels: [], channelBusyKey: null, refreshExtChannels: async () => [],
  saveExtChannel: async () => ({ ok: false, message: "" }), removeExtChannel: noop, testExtChannel: async () => null,
  sendExtChannelMessage: noop, evolutionEffects: [], reflectBusy: false, refreshEvolutionEffects: async () => [],
  runEvolutionReflect: async () => {}, directTurns: [], directSendingKeys: new Set(), sendDirectRoleMessage: noop,
  ...overrides,
});
const makePiSession = () => ({
  segments: [], segmentsLoading: false, segmentBusy: false, refreshSegments: async () => [],
  selectSegment: noop, createSegment: noop, renameSegment: noop, removeSegment: noop,
  chatApprovals: [], approvalBusyId: null, refreshChatApprovals: async () => {}, respondChatApproval: noop,
  runControlBusy: false, abortActiveRun: noop, steerActiveRun: noop, followUpActiveRun: noop, diffArtifact: async () => null,
});

export const renderDeptDirectChat = ({ role, snapshot, messageResults, streams = [] }) =>
  renderToStaticMarkup(createElement(DepartmentDirectChat, {
    role, departmentArchived: false, snapshot, messageResults, streams, phase3: makePhase3(),
  }));

export const renderDeptLiveStream = (role, streams) =>
  renderToStaticMarkup(createElement(DepartmentLiveStream, { role, streams }));

export const renderVoiceCard = (cfg, speakingId, voiceBusyKey) =>
  renderToStaticMarkup(createElement(VoiceSettingsCard, {
    phase3: makePhase3({ voiceConfig: cfg, speakingId, voiceBusyKey }), proxies: [],
  }));

export const renderChatView = ({ data, streams, voiceConfig, speakingId, voiceBusyKey }) =>
  renderToStaticMarkup(createElement(ChatView, {
    isDemo: false, data, onOpenDesktop: () => {}, activeStreams: streams, piSession: makePiSession(),
    phase3: makePhase3({ voiceConfig, speakingId, voiceBusyKey }), channels: [], prompts: [],
    replyMissionId: null, importBusyKey: null, onSelectExecutiveModel: () => {}, onSend: async () => true,
    onImportLocalFile: async () => null, onRemoveImport: async () => true, onPreviewImport: () => {},
    onTurnTopic: () => {}, onPauseMission: () => {}, onResumeMission: () => {}, onCancelMission: () => {},
    onConfirmEffects: () => {}, onRespondApproval: () => {}, onPeekSpecialist: () => {}, onGoFiles: () => {},
    onSetReplyMission: () => {}, onOpenModelSettings: () => {}, onShowToast: () => {},
  }));

export const renderMcpSection = (servers) =>
  renderToStaticMarkup(createElement(McpStdioSection, {
    servers, busyKey: null, onRefresh: async () => servers, onSave: async () => ({ ok: false, message: "" }),
    onRemove: async () => true, onTest: async () => ({ ok: false, message: "" }),
  }));

export function renderWorkspaceDirCard(withNativeShell) {
  const prev = globalThis.window;
  globalThis.window = withNativeShell ? { __TAURI_INTERNALS__: { invoke: async () => null } } : undefined;
  try {
    const dir = { path: "/tmp/ws", defaultPath: "/tmp/ws", isCustom: false, agentsFiles: [] };
    return renderToStaticMarkup(createElement(WorkspaceDirCard, {
      workspaceDir: dir, busy: false, onRefresh: async () => null, onSave: async () => ({ ok: true, value: dir }),
    }));
  } finally {
    globalThis.window = prev;
  }
}
`;

let server: ViteDevServer | null = null;
let api: ComponentHarnessApi | null = null;
let viteCacheDir: string | null = null;

before(async () => {
  viteCacheDir = mkdtempSync(join(tmpdir(), "pios-deep-audit-vite-"));
  server = await createServer({
    root: consoleRoot,
    cacheDir: viteCacheDir,
    configFile: false,
    logLevel: "silent",
    appType: "custom",
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
    plugins: [{
      name: "console-deep-audit-harness",
      resolveId(id) { if (id === virtualId) return virtualId; },
      load(id) { if (id === virtualId) return harnessSource; },
    }],
  });
  api = await server.ssrLoadModule(virtualId) as ComponentHarnessApi;
});

after(async () => {
  if (server) { await server.close(); server = null; }
  if (viteCacheDir) { rmSync(viteCacheDir, { recursive: true, force: true }); viteCacheDir = null; }
});

const SAMPLE_PICK: ModelPick = { provider: "openai", model: "gpt-4o", thinking: null, fast: false };

function makeRole(id: string, ver: string, title: string, kind: "executive" | "head" | "specialist"): RoleView {
  const profile = {
    id: ver as VersionId, roleId: id as RoleId, kind, parentId: null, version: 2,
    authoredBy: "owner" as Id<"owner">, createdAt: 1000, title, responsibilities: ["核对资料"],
    persona: "严谨", modelRoute: SAMPLE_PICK, skillRefs: [], toolCaps: [], workspaceTemplate: kind, hireReason: "测试",
  };
  if (kind === "executive") {
    return {
      companyId: "co-1" as CompanyId, id: id as RoleId, kind: "executive", departmentId: null,
      profileHead: ver as VersionId, rev: 2, status: "active", profile,
    };
  }
  return {
    companyId: "co-1" as CompanyId, id: id as RoleId, kind, departmentId: "dept-1" as DepartmentId,
    profileHead: ver as VersionId, rev: 2, status: "active", profile,
  };
}

function makeSnapshot(overrides: Partial<ConsoleSnapshot> = {}): ConsoleSnapshot {
  const exec = makeRole("role-exec", "ver-exec-1", "派司", "executive");
  const head = makeRole("role-head", "ver-head-1", "研究组长", "head");
  const spec = makeRole("role-spec", "ver-spec-2", "资料员", "specialist");
  const dept: DepartmentView = {
    companyId: "co-1" as CompanyId, id: "dept-1" as DepartmentId, name: "产品研究组", charter: "研究与核对",
    kind: "standing", missionId: null, headRoleId: head.id, lifecycle: "active", rev: 1,
    head, specialists: [spec], activeTasks: 0, liveRuns: 0, waiting: 0,
  };
  return {
    snapshotSeq: 1, cursor: 1,
    company: {
      id: "co-1" as CompanyId, ownerPrincipal: "owner" as Id<"owner">, executiveRoleId: exec.id,
      segmentId: "seg-current" as SegmentId, allowedModels: [], orgRev: 1, rulesEpoch: 1,
    },
    executive: exec, departments: [dept], missions: [], tasks: [], replies: [], messages: [],
    running: [], waiting: [], recent: [],
    roleVersionOwners: {
      "ver-exec-1": exec.id, "ver-head-1": head.id, "ver-spec-1": spec.id, "ver-spec-2": spec.id,
    },
    ...overrides,
  };
}

function makeProj(snapshot: ConsoleSnapshot, messageResults: Readonly<Record<string, MessageResult>> = {}): ConsoleProjection {
  return projectHostSnapshot({
    initialized: true, snapshot, runtimeView: null, cliStatus: null, toolPolicy: null, toolCapabilities: null,
    hostDriverStatus: null, importedFiles: [], skills: [], skillCatalog: null, mcpExtensions: [], ruleBook: null,
    evolution: null, workerScenes: [], releasedSummaries: {}, artifacts: [], missionTrees: {}, completedTrees: {},
    messageResults,
  });
}

function makeRun(id: string, msgId: string, state: Run["state"], failureKey: string | null): Run {
  return {
    id: id as RunId, target: { kind: "chat", messageId: msgId as MessageId }, targetRev: 1,
    missionId: null, missionEpoch: null, roleId: "role-exec" as RoleId, roleVersionId: "ver-exec-1" as VersionId,
    attempt: 1, execSessionId: "sess-1" as Id<"session">, workspace: "ws-1" as Id<"workspace">,
    modelSnapshot: SAMPLE_PICK, state, checkpoint: null, pendingUnknownEffects: [], reconciliation: null,
    failureKey, consecutiveFailures: state === "failed" ? 1 : 0, createdAt: 2000,
  };
}

function makeInboxMsg(id: string, content: string, roleVer: string, segId = "seg-current"): InboxMessage {
  return {
    id: id as MessageId, clientId: `cid-${id}`, requestHash: `hash-${id}`, segmentId: segId as SegmentId,
    ephemeral: false, replyToId: null, targetMissionId: null, targetEpoch: null,
    executiveRoleVersionId: roleVer as VersionId, executiveModelSnapshot: SAMPLE_PICK,
    content, attachments: [], createdAt: 1500,
  };
}

test("native-bridge 与 DesktopExchangeCard：文件名补全、正确参数保存与原生文件夹选择", async () => {
  assert.equal(buildSafeDownloadName("发布会方案", "text/markdown"), "发布会方案.md");
  assert.equal(buildSafeDownloadName("notes.markdown", "text/markdown"), "notes.markdown");
  assert.equal(buildSafeDownloadName("清单", "text/csv"), "清单.csv");
  assert.equal(buildSafeDownloadName("配置", "application/json"), "配置.json");
  assert.equal(buildSafeDownloadName("截图", "image/png"), "截图.png");
  assert.equal(buildSafeDownloadName("照片.jpeg", "image/jpeg"), "照片.jpeg");
  assert.equal(buildSafeDownloadName("海报", "image/webp"), "海报.webp");
  assert.equal(buildSafeDownloadName("动图", "image/gif"), "动图.gif");
  assert.equal(buildSafeDownloadName("手册", "application/pdf"), "手册.pdf");
  assert.equal(buildSafeDownloadName("技能包", "application/zip"), "技能包.zip");
  assert.equal(buildSafeDownloadName("页面", "text/html"), "页面.html");
  assert.equal(buildSafeDownloadName("../bad:name?.txt", "text/plain"), "badname.txt");

  // Guard against parameter-order regression in DesktopExchangeCard.
  const exchangeSrc = readFileSync(join(consoleRoot, "src/components/DesktopExchangeCard.tsx"), "utf8");
  assert.match(exchangeSrc, /saveBase64File\(preview\.name,\s*preview\.mediaType,\s*preview\.dataBase64\)/);
  assert.match(exchangeSrc, /SAFE_IMG_DATA_URL_RE\s*=\s*\/\^data:image\\\/.+\$\/i;/);

  const calls: { readonly cmd: string; readonly args?: Readonly<Record<string, unknown>> | undefined }[] = [];
  const holder = globalThis as unknown as { window?: unknown };
  const prevWin = holder.window;
  holder.window = {
    __TAURI_INTERNALS__: {
      invoke: async (cmd: string, args?: Readonly<Record<string, unknown>>) => {
        calls.push({ cmd, args });
        if (cmd === "save_base64_file") return { saved: true, cancelled: false, path: "/Users/demo/Desktop/report.md" };
        if (cmd === "pick_directory") return "/Users/demo/Projects/app";
        return null;
      },
    },
  };
  try {
    const saved = await saveBase64File("report", "text/markdown", "SGVsbG8=");
    assert.deepEqual(saved, { saved: true, cancelled: false, path: "/Users/demo/Desktop/report.md" });
    assert.deepEqual(calls[0], { cmd: "save_base64_file", args: { defaultName: "report.md", base64: "SGVsbG8=" } });
    assert.equal(await pickNativeDirectory(), "/Users/demo/Projects/app");
    assert.equal(await openExternalUrl("https://example.com/docs"), true);
    assert.equal(await openExternalUrl("javascript:alert(1)"), false);
    assert.equal(calls.filter(c => c.cmd === "open_external_url").length, 1);
  } finally {
    holder.window = prevWin;
  }

  assert(api);
  assert.match(api.renderWorkspaceDirCard(true), /id="btn-workspace-dir-pick"[^>]*>选择文件夹…<\/button>/);
  assert.doesNotMatch(api.renderWorkspaceDirCard(false), /btn-workspace-dir-pick/);
});

test("拖拽文件+图片分流、无名截图重命名与仅附件占位文案", () => {
  const png = new File([new Uint8Array([1, 2, 3])], "pic.png", { type: "image/png" });
  const md = new File(["# hi"], "notes.md", { type: "text/markdown" });
  const rs = new File(["fn main() {}"], "main.rs", { type: "" });
  const split = splitDroppedFiles([png, md, rs]);
  assert.equal(split.images.length, 1);
  assert.equal(split.images[0]?.name, "pic.png");
  assert.deepEqual(split.documents.map(f => f.name), ["notes.md", "main.rs"]);

  const unnamedShot = new File([new Uint8Array([1, 2])], "", { type: "image/png" });
  assert.equal(normalizeClipboardFile(unnamedShot, 1700000000000).name, "screenshot-1700000000000.png");

  assert.equal(resolveAttachmentFallbackPrompt({ imageCount: 2, fileCount: 0 }), "请查看我发送的图片");
  assert.equal(resolveAttachmentFallbackPrompt({ imageCount: 0, fileCount: 1 }), "请查看我附带的文件");
  assert.equal(resolveAttachmentFallbackPrompt({ imageCount: 1, fileCount: 1 }), "请查看我发送的图片和附带的文件");
});

test("failureKey 精准中文映射、cancelled 中性展示与空白新话题隔离旧项目", () => {
  const keys = [
    "empty_response", "context_too_long", "quota_exhausted", "rate_limited", "login_required",
    "unauthorized", "unsupported_option", "stale_thinking", "model_unavailable", "proxy_unavailable",
    "request_timeout", "upstream_unavailable", "transport_failed", "acp_incomplete",
    "execution_failed", "role_requires_tools",
  ] as const;
  const fallback = formatRunFailureText("unknown_error_xyz");
  for (const key of keys) {
    const text = formatRunFailureText(key);
    assert.notEqual(text, fallback, `${key} 应有专属中文说明`);
    assert(text.length >= 12);
  }
  assert.equal(isCancelledRun({ state: "cancelled", failureKey: null }), true);
  assert.equal(isCancelledRun({ state: "failed", failureKey: "cancelled" }), true);
  assert.equal(isCancelledRun({ state: "failed", failureKey: "quota_exhausted" }), false);

  const m1 = makeInboxMsg("m-cancel", "写一段话", "ver-exec-1");
  const m2 = makeInboxMsg("m-quota", "再写一段", "ver-exec-1");
  const proj = makeProj(makeSnapshot({ messages: [m1, m2] }), {
    [m1.id]: { runs: [makeRun("r-1", m1.id, "cancelled", null)], outputs: [] },
    [m2.id]: { runs: [makeRun("r-2", m2.id, "failed", "quota_exhausted")], outputs: [] },
  });
  const cancelBubble = proj.chat.find(c => c.id === `err-${m1.id}`);
  assert(cancelBubble);
  assert.equal(cancelBubble.isError, false);
  assert.equal(cancelBubble.text, "这条回复已中途停下。");

  const quotaBubble = proj.chat.find(c => c.id === `err-${m2.id}`);
  assert(quotaBubble);
  assert.equal(quotaBubble.isError, true);
  assert.match(quotaBubble.text, /额度已用完/);

  const oldMission: Mission = {
    id: "mis-old" as MissionId, depth: 0, companyId: "co-1" as CompanyId, executiveRoleId: "role-exec" as RoleId,
    sourceMessageId: "m-old-topic" as MessageId, title: "旧话题里的项目", goal: "测试", acceptance: [],
    hardConstraints: [], rev: 1, epoch: 1, controlState: "active", resultArtifactId: null,
  };
  assert.equal(makeProj(makeSnapshot({ messages: [], missions: [oldMission] })).chat.length, 0);
});

test("小组直聊通过 roleVersionOwners 稳定归属、展示失败原因且不与项目流重复渲染", () => {
  assert(api);
  const directMsg = makeInboxMsg("m-direct-1", "核对一下数据", "ver-spec-1");
  const snap = makeSnapshot({ messages: [directMsg] });
  const specRole = snap.departments[0]!.specialists[0]!;

  assert.equal(resolveMessageOwnerRoleId(directMsg, snap), specRole.id);
  assert.equal(isDirectDepartmentMessage(directMsg, snap), true);
  assert.equal(makeProj(snap).chat.length, 0);

  const html = api.renderDeptDirectChat({
    role: specRole,
    snapshot: snap,
    messageResults: {
      [directMsg.id]: { runs: [makeRun("r-d1", directMsg.id, "failed", "rate_limited")], outputs: [] },
    },
  });
  assert.match(html, /核对一下数据/);
  assert.match(html, /dept-direct-a is-error/);
  assert.match(html, /频率限制/);

  const directStream: StreamDraft = {
    key: "r-direct:1", runId: "r-direct" as RunId, attempt: 1, messageId: directMsg.id,
    missionId: null, roleId: specRole.id, roleTitle: "资料员", text: "正在直接回复…",
  };
  const missionStream: StreamDraft = {
    key: "r-mission:1", runId: "r-mission" as RunId, attempt: 1, messageId: null,
    missionId: "mis-1" as MissionId, roleId: specRole.id, roleTitle: "资料员", text: "正在推进项目任务…",
  };
  assert.equal(api.renderDeptLiveStream(specRole, [directStream]), "");
  assert.match(api.renderDeptLiveStream(specRole, [directStream, missionStream]), /正在推进项目任务…/);
  assert.doesNotMatch(api.renderDeptLiveStream(specRole, [directStream, missionStream]), /正在直接回复…/);
});

test("语音 MIME 映射保留 Safari/WKWebView 格式，朗读中停止按钮保持可点，流按话题隔离", () => {
  assert.equal(normalizeAudioMime("audio/mp4"), "audio/mp4");
  assert.equal(normalizeAudioMime("audio/mp4;codecs=mp4a.40.2"), "audio/mp4");
  assert.equal(normalizeAudioMime("audio/x-m4a"), "audio/x-m4a");
  assert.equal(normalizeAudioMime("audio/m4a"), "audio/m4a");
  assert.equal(normalizeAudioMime("audio/webm;codecs=opus"), "audio/webm");
  assert.equal(normalizeAudioMime("audio/ogg"), "audio/ogg");
  assert.equal(normalizeAudioMime("audio/wav"), "audio/wav");

  assert(api);
  const voiceCfg: VoiceConfigView = {
    enabled: true, ttsMode: "macos_say", ttsVoice: "Ting-Ting", sttMode: "off",
    endpoint: "https://api.openai.com/v1", ttsModel: "tts-1", sttModel: "whisper-1", proxyId: null, hasApiKey: false, controlModel: null,
  };
  const cardHtml = api.renderVoiceCard(voiceCfg, "settings-preview", "speak:settings-preview");
  const previewBtn = cardHtml.match(/<button[^>]*id="btn-voice-preview"[^>]*>停止试听<\/button>/);
  assert(previewBtn);
  assert.doesNotMatch(previewBtn[0], /\bdisabled=/);

  const snap = makeSnapshot();
  const chatHtml = api.renderChatView({
    data: makeProj(snap),
    streams: [
      {
        key: "r-other:1", runId: "r-other" as RunId, attempt: 1, messageId: "m-other" as MessageId,
        missionId: null, roleId: snap.executive.id, segmentId: "seg-other" as SegmentId, text: "旧话题残留输出",
      },
      {
        key: "r-cur:1", runId: "r-cur" as RunId, attempt: 1, messageId: "m-cur" as MessageId,
        missionId: null, roleId: snap.executive.id, segmentId: "seg-current" as SegmentId, text: "当前话题实时输出",
      },
    ],
    voiceConfig: voiceCfg,
    speakingId: null,
    voiceBusyKey: null,
  });
  assert.match(chatHtml, /当前话题实时输出/);
  assert.doesNotMatch(chatHtml, /旧话题残留输出/);
});

test("源码后缀 EXT_MIME_MAP、/ 斜杠补全过滤与 MCP 无 id 测试/headerKeys 展示", () => {
  for (const name of [
    "lib.rs", "main.go", "App.java", "a.c", "b.cpp", "c.h", "d.hpp", "run.sh", "env.zsh",
    "init.bash", "Cargo.toml", "View.swift", "Main.kt", "app.rb", "index.php", "Comp.vue",
    "Page.svelte", "query.sql", "config.ini", "app.cfg", "Dockerfile", "Makefile",
  ]) {
    assert.equal(inferSafeMimeType(name, ""), "text/plain");
    assert.equal(inferSafeMimeType(name, "application/octet-stream"), "text/plain");
  }
  assert.equal(inferSafeMimeType("config.yaml", ""), "application/yaml");
  assert.equal(inferSafeMimeType("config.yml", ""), "application/yaml");

  const skills: readonly PiSkillView[] = [{
    name: "meeting-notes", description: "整理会议纪要", source: "directory",
    disableModelInvocation: false, version: null, ref: null, location: "~/.pios/skills/meeting-notes/SKILL.md",
  }];
  const prompts: readonly PromptTemplateView[] = [{
    name: "weekly-brief", description: "生成三段式周报", argumentHint: "<本周重点>",
    content: "写周报 $ARGUMENTS", filePath: "~/.pios/prompts/weekly-brief.md",
  }];
  const all = buildSlashCandidates(skills, prompts);
  const input = "请帮我 /week";
  const range = detectSlashQuery(input, input.length);
  assert.deepEqual(range, { start: 4, end: 9, query: "week" });
  const filtered = filterSlashCandidates(all, range!.query);
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0]?.label, "/weekly-brief");

  const applied = applySlashSelection(input, range!, filtered[0]!);
  assert.equal(applied.nextText, "请帮我 /weekly-brief ");
  assert.equal(applied.nextCaret, "请帮我 /weekly-brief ".length);

  const testBuilt = buildMcpTestInput({
    id: "", transport: "http", command: "", argsText: "", url: "https://example.com/mcp",
    exposure: "deferred", enabled: true, description: "",
    kvRows: [{ rowId: 1, key: "Authorization", value: "Bearer secret" }],
  });
  assert.equal(testBuilt.ok, true);
  if (testBuilt.ok) assert.equal(testBuilt.input.id, undefined);
  assert.equal(buildMcpSaveInput({
    id: "", transport: "http", command: "", argsText: "", url: "https://example.com/mcp",
    exposure: "deferred", enabled: true, description: "", kvRows: [],
  }).ok, false);

  assert(api);
  const mcpHtml = api.renderMcpSection([{
    id: "remote-docs", transport: "http", url: "https://example.com/mcp",
    headerKeys: ["Authorization", "X-Team"], exposure: "deferred", enabled: true,
  }]);
  assert.match(mcpHtml, /已配请求头键/);
  assert.match(mcpHtml, /Authorization/);
  assert.match(mcpHtml, /X-Team/);
});
