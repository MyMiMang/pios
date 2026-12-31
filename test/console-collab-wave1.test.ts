import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import type {
  ApprovalId, ApprovalTrustGrantView, ApprovalTrustSnapshot, ChatApprovalCard, MissionId, RunId,
  SegmentId, SegmentSummary,
} from "@pios/contracts";
import { buildCommandPaletteItems, filterCommandPaletteItems } from "../apps/console/src/api/command-palette.ts";
import { createDefaultDemoProjection } from "../apps/console/src/api/demo-data.ts";
import { createDemoPiExtras } from "../apps/console/src/api/demo-pi-extras.ts";
import { createHostPiExtras } from "../apps/console/src/api/host-pi-extras.ts";
import { sendNativeDesktopNotification, setNativeAppBadge } from "../apps/console/src/api/native-bridge.ts";
import type { ApprovalDisplay, ChatItem } from "../apps/console/src/api/types.ts";
import {
  createInitialAlertTracker, evaluateDesktopAlerts, formatWindowTitle,
} from "../apps/console/src/state/useDesktopAlerts.ts";
import { isEditableEventTarget, matchGlobalShortcut } from "../apps/console/src/state/useGlobalShortcuts.ts";

const guardModuleUrl = new URL("../scripts/css-motion-guard.mjs", import.meta.url).href;
const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const consoleRoot = join(repoRoot, "apps/console");
const virtualId = "\0console-collab-wave1-harness.tsx";

interface CollabWave1Harness {
  readonly renderTrustSuite: (input: {
    readonly chatApprovals: readonly ChatApprovalCard[]; readonly approval: ApprovalDisplay;
    readonly highRiskApproval: ApprovalDisplay; readonly questionApproval: ApprovalDisplay;
    readonly trust: ApprovalTrustSnapshot;
  }) => {
    readonly chatInlineHtml: string; readonly safeConfirmHtml: string; readonly highRiskConfirmHtml: string;
    readonly questionConfirmHtml: string; readonly emptyStripHtml: string; readonly activeStripHtml: string;
    readonly pendingPanelHtml: string;
  };
  readonly renderPaletteAndTopbar: (trustGrantCount: number) => { readonly paletteHtml: string; readonly topbarHtml: string };
  readonly renderMentionAndChat: (input: { readonly items: readonly ChatItem[]; readonly streaming: boolean }) => {
    readonly mentionHtml: string; readonly chatListHtml: string;
  };
  readonly testMentionAndPromptHelpers: (items: readonly ChatItem[]) => {
    readonly detected: { readonly start: number; readonly end: number; readonly query: string } | null;
    readonly emailIgnored: unknown; readonly applied: { readonly nextText: string; readonly nextCaret: number };
    readonly firstId: string | undefined; readonly lastId: string | undefined;
    readonly promptForReply: string | null; readonly promptAfterDivider: string | null;
  };
}

const harnessSource = `
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CHANNEL_CATALOG } from "/src/api/catalog.ts";
import { buildCommandPaletteItems } from "/src/api/command-palette.ts";
import { createDefaultDemoProjection } from "/src/api/demo-data.ts";
import { collectOwnerPendingSummary } from "/src/api/pending-inbox-format.ts";
import { ApprovalTrustStrip } from "/src/components/ApprovalTrustStrip.tsx";
import { ChatApprovalInline } from "/src/components/ChatApprovalInline.tsx";
import { InlineConfirmCard } from "/src/components/ChatCards.tsx";
import {
  applyMentionSelection, buildMentionCandidates, ChatMentionMenu, detectMentionQuery,
  filterMentionCandidates,
} from "/src/components/ChatMentionMenu.tsx";
import { ChatMessageList, findPrecedingUserPrompt } from "/src/components/ChatMessageList.tsx";
import { CommandPalette } from "/src/components/CommandPalette.tsx";
import { OrcaTopBar } from "/src/components/OrcaTopBar.tsx";
import { OwnerPendingPanel } from "/src/components/OwnerPendingPanel.tsx";
import { RoleAvatarProvider } from "/src/components/RoleAvatarContext.tsx";

const noop = () => {};
const noopAsync = async () => false;
const baseProj = createDefaultDemoProjection();
const wrapAvatars = (node) => renderToStaticMarkup(createElement(RoleAvatarProvider, {
  departments: baseProj.snapshot.departments, executiveId: baseProj.snapshot.executive.id, overrides: {}, children: node,
}));

export const renderTrustSuite = ({ chatApprovals, approval, highRiskApproval, questionApproval, trust }) => {
  const summary = collectOwnerPendingSummary({
    snapshot: baseProj.snapshot, approvals: [approval, highRiskApproval, questionApproval],
    chatApprovals, scenes: {}, ownerEscalatedIncidents: [], unresolvedEffects: [],
  });
  const html = renderToStaticMarkup;
  return {
    chatInlineHtml: html(createElement(ChatApprovalInline, { approvals: chatApprovals, busyId: null, onRespond: noopAsync })),
    safeConfirmHtml: html(createElement(InlineConfirmCard, { approval, missionTrustable: trust.missionTrustable, onRespond: noop })),
    highRiskConfirmHtml: html(createElement(InlineConfirmCard, { approval: highRiskApproval, missionTrustable: trust.missionTrustable, onRespond: noop })),
    questionConfirmHtml: html(createElement(InlineConfirmCard, { approval: questionApproval, missionTrustable: trust.missionTrustable, onRespond: noop })),
    emptyStripHtml: html(createElement(ApprovalTrustStrip, { grants: [], onClear: noopAsync })),
    activeStripHtml: html(createElement(ApprovalTrustStrip, { grants: trust.grants, onClear: noopAsync })),
    pendingPanelHtml: html(createElement(OwnerPendingPanel, {
      focusSeq: 0, summary, snapshot: baseProj.snapshot, channels: CHANNEL_CATALOG, chatApprovalBusyId: null,
      approvalTrust: trust, trustGrantBusy: false, onClearApprovalGrants: noopAsync, onBackToScene: noop,
      onOpenTakeover: noop, onRespondChatApproval: noopAsync, onRespondApproval: noop, onConfirmEffects: noop,
      onOwnerRetryTask: noopAsync, onOwnerResolveIncident: noopAsync,
    })),
  };
};

export const renderPaletteAndTopbar = (trustGrantCount) => {
  const segments = [{ id: "seg-1", title: "Q2 产品评审", createdAt: 1, updatedAt: 2, messageCount: 4, lastPreview: "整理结论", active: true }];
  const items = buildCommandPaletteItems({
    platform: "macos", resolvedTheme: "dark", sidebarOpen: true, inspectorOpen: true,
    totalPending: 2, trustGrantCount, segments, departments: baseProj.snapshot.departments,
    onOpenMain: noop, onOpenBoard: noop, onOpenPending: noop, onOpenGrowth: noop, onOpenFiles: noop,
    onOpenAutomation: noop, onOpenBrain: noop, onOpenSettings: noop, onToggleTheme: noop,
    onToggleSidebar: noop, onToggleInspector: noop, onSelectSegment: noop, onOpenRole: noop,
    onNewTopic: noop, onCreateDept: noop, onPickWorkspaceDir: noop, onClearTrustGrants: noop,
  });
  return {
    paletteHtml: wrapAvatars(createElement(CommandPalette, { open: true, items, onClose: noop })),
    topbarHtml: renderToStaticMarkup(createElement(OrcaTopBar, {
      isDemo: true, tabs: [{ id: "chat:main", kind: "main", title: "派司" }], activeTabId: "chat:main",
      canBack: false, canForward: false, sidebarOpen: true, inspectorOpen: true, pendingCount: 0, awaitingTakeoverCount: 0,
      onToggleSidebar: noop, onBack: noop, onForward: noop, onSelectTab: noop, onCloseTab: noop,
      onOpenBrain: noop, onOpenCreateDept: noop, onOpenAutomation: noop, onOpenGrowth: noop, onOpenFiles: noop,
      onOpenCommandPalette: noop, onToggleInspector: noop,
    })),
  };
};

export const renderMentionAndChat = ({ items, streaming }) => {
  const mentionAll = buildMentionCandidates({
    importedFiles: [{ id: "imp-1", name: "需求清单.md", sizeBytes: 120, mediaType: "text/markdown", importedAt: 1 }],
    artifacts: baseProj.artifacts, departments: baseProj.snapshot.departments,
  });
  return {
    mentionHtml: wrapAvatars(createElement(ChatMentionMenu, { items: filterMentionCandidates(mentionAll, ""), activeIndex: 0, onHoverIndex: noop, onSelect: noop })),
    chatListHtml: wrapAvatars(createElement(ChatMessageList, {
      items, streamedMessageIds: new Set(), isDemo: true, data: baseProj, channels: CHANNEL_CATALOG,
      gmRoute: baseProj.snapshot.executive.profile.modelRoute, execRoleId: baseProj.snapshot.executive.id,
      roleNames: {}, toolTraces: [], voiceTtsEnabled: false, speakingId: null, voiceBusyKey: null,
      onSpeakText: noop, onCopyText: noopAsync, onQuoteText: noop, onEditResendText: noop,
      onRegenerateReply: noop, regenerateDisabled: streaming, onContextMenuText: noop,
      onPeekSpecialist: noop, onGoFiles: noop, onPauseMission: noop, onResumeMission: noop,
      onCancelMission: noop, onSetReplyMission: noop, onConfirmEffects: noop, onRespondApproval: noop,
    })),
  };
};

export const testMentionAndPromptHelpers = (items) => {
  const candidates = buildMentionCandidates({
    importedFiles: [{ id: "i1", name: "方案.md", sizeBytes: 10, mediaType: "text/markdown", importedAt: 1 }],
    artifacts: baseProj.artifacts, departments: baseProj.snapshot.departments,
  });
  const filtered = filterMentionCandidates(candidates, "方案");
  return {
    detected: detectMentionQuery("请看 @需求", 6), emailIgnored: detectMentionQuery("发给 user@example.com", 19),
    applied: applyMentionSelection("请看 @需求 吧", { start: 3, end: 6 }, "@需求清单.md "),
    firstId: filtered[0]?.id, lastId: filtered[filtered.length - 1]?.id,
    promptForReply: findPrecedingUserPrompt(items, 1), promptAfterDivider: findPrecedingUserPrompt(items, 5),
  };
};
`;

let vite: ViteDevServer | null = null;
let api: CollabWave1Harness | null = null;

before(async () => {
  vite = await createServer({
    root: consoleRoot, appType: "custom", logLevel: "error",
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false, ws: false },
    plugins: [{
      name: "collab-wave1-harness",
      resolveId(id) { return id === virtualId ? virtualId : null; },
      load(id) { return id === virtualId ? harnessSource : null; },
    }],
  });
  api = await vite.ssrLoadModule(virtualId) as CollabWave1Harness;
});

after(async () => { await vite?.close(); vite = null; api = null; });

test("1. Tiered approval trust transports, safety redlines (high-risk never shows batch allow), revocable strip & pending triage bar", async () => {
  const sent: unknown[] = [];
  const proj = createDefaultDemoProjection();
  const hostPi = createHostPiExtras({
    callBusiness: async <T,>(cmd: unknown): Promise<T> => { sent.push(cmd); return { grants: [], missionTrustable: {} } as T; },
    syncAll: async () => proj, buildProjection: () => proj, isInitialized: () => true, refreshSkills: async () => {},
  });
  await hostPi.respondChatApproval("ca-1", "approved", undefined, "session");
  await hostPi.listApprovalGrants!();
  await hostPi.clearApprovalGrants!({ scope: "session", category: "workspace_edit" });
  assert.deepEqual(sent, [
    { kind: "chat.approval.respond", id: "ca-1", decision: "approved", scope: "session" },
    { kind: "chat.approval.grants.list" },
    { kind: "chat.approval.grants.clear", scope: "session", category: "workspace_edit" },
  ]);

  let demoProj = proj;
  const demoPi = createDemoPiExtras({ get: () => demoProj, set: next => { demoProj = next; }, nextId: p => `${p}-1`, nowHHMM: () => "10:00" });
  demoPi.recordMissionTrust("m-1" as MissionId);
  assert.equal((await demoPi.listApprovalGrants!()).grants.length, 1);
  assert.equal((await demoPi.clearApprovalGrants!({ scope: "all" })).grants.length, 0);

  assert.ok(api);
  const safeChat: ChatApprovalCard = {
    id: "ca-safe", runId: "r-1" as RunId, tool: "pi.edit", summary: "更新 README 文案",
    parameters: { path: "README.md" }, createdAt: 1, expiresAt: Date.now() + 60_000, state: "pending",
    trustCategory: "workspace_edit", trustLabel: "工作区文件修改",
  };
  const riskyChat: ChatApprovalCard = {
    id: "ca-mail", runId: "r-2" as RunId, tool: "pi.mail.send", summary: "向外部客户发送报价邮件",
    parameters: { to: "client@example.com" }, createdAt: 1, expiresAt: Date.now() + 60_000, state: "pending",
  };
  const safeAppr: ApprovalDisplay = {
    id: "ap-safe" as ApprovalId, kind: "tool", missionId: "m-1" as MissionId, missionEpoch: 1, targetRev: 1,
    actionDigest: "d1", who: "研发专员", what: "修改构建配置文件", yesText: "允许这一次", noText: "拒绝", state: "pending", note: "",
  };
  const riskyAppr: ApprovalDisplay = { ...safeAppr, id: "ap-risk" as ApprovalId, what: "对外发送客户邮件" };
  const qAppr: ApprovalDisplay = { ...safeAppr, id: "ap-q" as ApprovalId, kind: "question", what: "是否附带价格表？", yesText: "发送回复" };
  const grants: readonly ApprovalTrustGrantView[] = [{ scope: "session", category: "workspace_edit", label: "工作区文件修改", grantedAt: 100 }];
  const trust: ApprovalTrustSnapshot = { grants, missionTrustable: { "ap-safe": { category: "workspace_edit", label: "工作区文件修改" } } };

  const suite = api.renderTrustSuite({
    chatApprovals: [safeChat, riskyChat], approval: safeAppr, highRiskApproval: riskyAppr, questionApproval: qAppr, trust,
  });
  assert.match(suite.chatInlineHtml, /data-chat-approval-allow-session="ca-safe"/);
  assert.doesNotMatch(suite.chatInlineHtml, /data-chat-approval-allow-session="ca-mail"/);
  assert.match(suite.safeConfirmHtml, /data-approval-allow-mission="ap-safe"/);
  assert.doesNotMatch(suite.highRiskConfirmHtml, /data-approval-allow-mission/);
  assert.doesNotMatch(suite.questionConfirmHtml, /data-approval-allow-mission/);
  assert.equal(suite.emptyStripHtml, "");
  assert.match(suite.activeStripHtml, /data-trust-grant-strip="true"/);
  assert.match(suite.activeStripHtml, /data-trust-grant-clear="all"/);
  assert.match(suite.activeStripHtml, /本会话 · 工作区文件修改/);
  assert.match(suite.pendingPanelHtml, /data-pending-triage-bar="true"/);
  assert.match(suite.pendingPanelHtml, /请你拍板/);
  assert.match(suite.pendingPanelHtml, /请你放行/);
  assert.match(suite.pendingPanelHtml, /请你动手/);
  assert.match(suite.pendingPanelHtml, /data-pending-group="chat-approval"/);
  assert.match(suite.pendingPanelHtml, /data-pending-group="approval"/);
  assert.match(suite.pendingPanelHtml, /data-pending-approval-mission="ap-safe"/);
  assert.doesNotMatch(suite.pendingPanelHtml, /data-pending-approval-mission="ap-risk"/);
  assert.doesNotMatch(suite.pendingPanelHtml, /data-chat-approval-allow-session="ca-mail"/);
});

test("2. Desktop alerts baseline/background/cooldown/dedupe rules & native badge/notification bridge", async () => {
  assert.equal(formatWindowTitle(0), "PiOS");
  assert.equal(formatWindowTitle(4), "(4) PiOS");

  let st = createInitialAlertTracker();
  const baseSnap = {
    totalPending: 1, pendingIds: ["ap:1"], pendingSummary: "旧待办",
    completedMissions: [{ id: "m-old", title: "旧项目" }],
    latestReply: { id: "r-old", text: "旧回复", elapsedMs: 12000 },
  };
  let res = evaluateDesktopAlerts(st, baseSnap, { now: 10_000, windowInactive: true });
  assert.equal(res.alerts.length, 0, "initial baseline must never trigger alerts");
  st = res.next;

  // Window active suppresses alert while recording seen IDs
  res = evaluateDesktopAlerts(st, { ...baseSnap, pendingIds: ["ap:1", "ap:2"], pendingSummary: "前台新待办" }, { now: 15_000, windowInactive: false });
  assert.equal(res.alerts.length, 0);
  st = res.next;

  // Window inactive + new pending -> urgent alert
  res = evaluateDesktopAlerts(st, { ...baseSnap, totalPending: 2, pendingIds: ["ap:1", "ap:2", "ap:3"], pendingSummary: "组长请你拍板" }, { now: 20_000, windowInactive: true });
  assert.equal(res.alerts.length, 1);
  assert.equal(res.alerts[0]?.title, "派司需要你确认");
  assert.equal(res.alerts[0]?.urgent, true);
  st = res.next;

  // Within 4s cooldown -> suppressed
  res = evaluateDesktopAlerts(st, { ...baseSnap, completedMissions: [{ id: "m-old", title: "旧项目" }, { id: "m-cool", title: "冷却期内完成" }] }, { now: 22_000, windowInactive: true });
  assert.equal(res.alerts.length, 0);
  st = res.next;

  // After cooldown -> completed mission fires non-urgent alert
  res = evaluateDesktopAlerts(st, { ...baseSnap, completedMissions: [{ id: "m-old", title: "旧项目" }, { id: "m-cool", title: "冷却期内完成" }, { id: "m-new", title: "春季发布" }] }, { now: 25_000, windowInactive: true });
  assert.equal(res.alerts[0]?.title, "项目已完成");
  assert.equal(res.alerts[0]?.urgent, false);
  st = res.next;

  // Short reply (<8s) suppressed; long reply (>=8s) fires non-urgent alert
  res = evaluateDesktopAlerts(st, { ...baseSnap, latestReply: { id: "r-fast", text: "快回复", elapsedMs: 2500 } }, { now: 30_000, windowInactive: true });
  assert.equal(res.alerts.length, 0);
  st = res.next;
  res = evaluateDesktopAlerts(st, { ...baseSnap, latestReply: { id: "r-long", text: "深度调研结论如下", elapsedMs: 9200 } }, { now: 35_000, windowInactive: true });
  assert.equal(res.alerts[0]?.title, "派司已回复");
  assert.equal(res.alerts[0]?.urgent, false);

  // Native bridge invoke contract (urgent is strict boolean)
  const calls: { cmd: string; args?: Record<string, unknown> | undefined }[] = [];
  const prevWin = (globalThis as Record<string, unknown>).window;
  (globalThis as Record<string, unknown>).window = {
    __TAURI__: { core: { invoke: async (cmd: string, args?: Record<string, unknown>) => { calls.push({ cmd, args }); return true; } } },
  };
  try {
    await setNativeAppBadge(5);
    const ok = await sendNativeDesktopNotification({ title: "派司需要你确认", body: "请放行", urgent: true });
    assert.equal(ok, true);
    assert.deepEqual(calls, [
      { cmd: "set_app_badge", args: { count: 5 } },
      { cmd: "send_native_notification", args: { title: "派司需要你确认", body: "请放行", subtitle: null, urgent: true } },
    ]);
  } finally {
    if (prevWin === undefined) delete (globalThis as Record<string, unknown>).window;
    else (globalThis as Record<string, unknown>).window = prevWin;
  }
});

test("3. CommandPalette 4 groups, global shortcuts (macOS/Win + IME guard) & OrcaTopBar trigger", () => {
  assert.equal(matchGlobalShortcut({ key: "k", metaKey: true }, true), "palette");
  assert.equal(matchGlobalShortcut({ key: "k", ctrlKey: true }, false), "palette");
  assert.equal(matchGlobalShortcut({ key: "n", metaKey: true }, true), "new_topic");
  assert.equal(matchGlobalShortcut({ key: "j", metaKey: true }, true), "board");
  assert.equal(matchGlobalShortcut({ key: "b", metaKey: true }, true), "toggle_sidebar");
  assert.equal(matchGlobalShortcut({ key: ",", metaKey: true }, true), "toggle_settings");
  assert.equal(matchGlobalShortcut({ key: ".", metaKey: true }, true), "pending_or_inspector");
  assert.equal(matchGlobalShortcut({ key: "k", metaKey: true, isComposing: true }, true), null);
  assert.equal(matchGlobalShortcut({ key: "k" }, true), null);
  assert.equal(isEditableEventTarget({ tagName: "TEXTAREA" } as unknown as EventTarget), true);

  const proj = createDefaultDemoProjection();
  const segs: readonly SegmentSummary[] = [{ id: "s1" as SegmentId, title: "财务对账", createdAt: 1, updatedAt: 2, messageCount: 3, lastPreview: "完成", active: true }];
  const noop = () => {};
  const noTrustItems = buildCommandPaletteItems({
    platform: "windows", resolvedTheme: "dark", sidebarOpen: true, inspectorOpen: true, totalPending: 0, trustGrantCount: 0,
    segments: segs, departments: proj.snapshot.departments, onOpenMain: noop, onOpenBoard: noop, onOpenPending: noop,
    onOpenGrowth: noop, onOpenFiles: noop, onOpenAutomation: noop, onOpenBrain: noop, onOpenSettings: noop,
    onToggleTheme: noop, onToggleSidebar: noop, onToggleInspector: noop, onSelectSegment: noop, onOpenRole: noop,
    onNewTopic: noop, onCreateDept: noop, onPickWorkspaceDir: noop, onClearTrustGrants: noop,
  });
  assert.equal(noTrustItems.some(i => i.id === "act:clear-trust"), false);
  assert.equal(filterCommandPaletteItems(noTrustItems, "财务").some(i => i.id === "topic:s1"), true);

  assert.ok(api);
  const { paletteHtml, topbarHtml } = api.renderPaletteAndTopbar(2);
  assert.match(paletteHtml, /data-command-palette="true"/);
  assert.match(paletteHtml, /data-cmd-group="navigate"/);
  assert.match(paletteHtml, /data-cmd-group="topics"/);
  assert.match(paletteHtml, /data-cmd-group="roles"/);
  assert.match(paletteHtml, /data-cmd-group="actions"/);
  assert.match(paletteHtml, /data-cmd-item="act:clear-trust"/);
  assert.match(paletteHtml, /data-role-avatar=/);
  assert.doesNotMatch(paletteHtml, /<select\b|\sstyle="/i);
  assert.match(topbarHtml, /data-open-command-palette="true"/);
});

test("4. Chat edit-resend, regenerate, @ mention menu pure helpers + SSR, and CSS zero-reflow + token hygiene", async () => {
  const chatItems: readonly ChatItem[] = [
    { id: "u1", role: "user", time: "10:00", text: "帮我整理发布清单" },
    { id: "g1", role: "gm", time: "10:01", text: "好的，已整理完毕" },
    { id: "g-err", role: "gm", time: "10:02", text: "失败", isError: true },
    { id: "g-brain", role: "gm", time: "10:03", text: "大脑结论", chatLane: "brain" },
    { id: "div", role: "divider", time: "", text: "新话题" },
    { id: "g-orphan", role: "gm", time: "10:04", text: "独立问候" },
  ];
  assert.ok(api);
  const helpers = api.testMentionAndPromptHelpers(chatItems);
  assert.deepEqual(helpers.detected, { start: 3, end: 6, query: "需求" });
  assert.equal(helpers.emailIgnored, null);
  assert.deepEqual(helpers.applied, { nextText: "请看 @需求清单.md 吧", nextCaret: 11 });
  assert.equal(helpers.firstId, "import:i1");
  assert.equal(helpers.lastId, "mention:folder");
  assert.equal(helpers.promptForReply, "帮我整理发布清单");
  assert.equal(helpers.promptAfterDivider, null);

  const { mentionHtml, chatListHtml } = api.renderMentionAndChat({ items: chatItems, streaming: false });
  assert.match(mentionHtml, /data-mention-menu="true"/);
  assert.match(mentionHtml, /data-mention-option="mention:folder"/);
  assert.match(mentionHtml, /data-role-avatar=/);
  assert.doesNotMatch(mentionHtml, /<select\b|\sstyle="/i);
  assert.match(chatListHtml, /data-msg-action="edit-resend"/);
  assert.equal((chatListHtml.match(/data-msg-action="regenerate"/g) ?? []).length, 1);

  const streamingChat = api.renderMentionAndChat({ items: chatItems, streaming: true }).chatListHtml;
  assert.doesNotMatch(streamingChat, /data-msg-action="regenerate"/);

  // CSS zero-reflow, --dur-* tokens, zero hardcoded colors, and complete class coverage
  const styleEntry = readFileSync(join(consoleRoot, "src/style.css"), "utf8");
  assert.match(styleEntry, /@import\s+["']\.\/styles\/command-palette\.css["'];/);
  const { scanCssMotionViolations } = (await import(guardModuleUrl)) as { readonly scanCssMotionViolations: (css: string, file: string) => readonly unknown[] };
  const cssDir = join(consoleRoot, "src/styles");
  const cpCss = readFileSync(join(cssDir, "command-palette.css"), "utf8");
  assert.deepEqual(scanCssMotionViolations(cpCss, "command-palette.css"), []);
  assert.doesNotMatch(cpCss, /#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(/i);
  for (const line of cpCss.split("\n")) {
    if (/(transition|animation)\s*:/.test(line) && /\b\d+(?:\.\d+)?m?s\b/.test(line)) {
      assert.match(line, /var\(--dur-/);
    }
  }
  const allCss = readdirSync(cssDir).filter(f => f.endsWith(".css")).map(f => readFileSync(join(cssDir, f), "utf8")).join("\n");
  for (const rel of ["src/components/ApprovalTrustStrip.tsx", "src/components/CommandPalette.tsx", "src/components/ChatMentionMenu.tsx"]) {
    const src = readFileSync(join(consoleRoot, rel), "utf8");
    assert.doesNotMatch(src, /style=\{\{|<select\b|dangerouslySetInnerHTML/);
    for (const m of src.matchAll(/className=(?:"([^"]+)"|\{`([^`]+)`\})/g)) {
      for (const cls of (m[1] ?? m[2] ?? "").replace(/\$\{[^}]+\}/g, " ").split(/\s+/).filter(Boolean)) {
        if (cls.startsWith("is-") || cls.startsWith("tag")) continue;
        const escaped = cls.replace(/[-/\\^$*+?.()|[\]{}]/g, "\\$&");
        assert.match(allCss, new RegExp(`\\.${escaped}(?![a-zA-Z0-9_-])`), `${rel} references undefined class .${cls}`);
      }
    }
  }
});
