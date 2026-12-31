import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import type {
  CompanyId, MessageId, Mission, MissionId, ModelPick, Run, RunId, Task,
  TaskId, VersionId,
} from "@pios/contracts";
import { createDefaultDemoProjection } from "../apps/console/src/api/demo-data.ts";
import { createDemoPiExtras } from "../apps/console/src/api/demo-pi-extras.ts";
import { createHostPiExtras } from "../apps/console/src/api/host-pi-extras.ts";
import {
  buildMissionBoardData, filterMissionBoardCards,
} from "../apps/console/src/api/mission-board-format.ts";
import {
  buildDepartmentRoleIndexMap, isValidRoleAvatarId, MEMBER_AVATAR_PRESETS, resolveRoleAvatar,
  ROLE_AVATAR_ID_RE, ROLE_AVATAR_PRESETS,
} from "../apps/console/src/api/role-avatars.ts";
import { isWideWorkbenchTab } from "../apps/console/src/api/stage-tabs.ts";
import { aggregateRoleSupervision, buildRoleNameMap } from "../apps/console/src/api/supervision-format.ts";
import type { ConsoleProjection } from "../apps/console/src/api/types.ts";

const guardModuleUrl = new URL("../scripts/css-motion-guard.mjs", import.meta.url).href;

interface AvatarsBoardHarness {
  readonly renderAvatarSuite: (overrides: Readonly<Record<string, string>>) => {
    readonly avatarHtml: string; readonly stackHtml: string; readonly pickerHtml: string;
    readonly stripHtml: string; readonly pillHtml: string; readonly welcomeHtml: string;
    readonly streamHtml: string;
  };
  readonly renderKanban: (data: ConsoleProjection, mode?: "kanban" | "list") => string;
  readonly renderGlobalBoardWithLink: (data: ConsoleProjection) => string;
  readonly renderSidebarWithBoard: (data: ConsoleProjection) => string;
}

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const consoleRoot = join(repoRoot, "apps/console");
const virtualId = "\0console-avatars-and-mission-board-harness.tsx";

const harnessSource = `
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CHANNEL_CATALOG } from "/src/api/catalog.ts";
import { ChatWelcomeEmpty, StreamingReplyCard } from "/src/components/ChatCards.tsx";
import { GlobalMissionsBoard } from "/src/components/GlobalMissionsBoard.tsx";
import { LiveActivityPill } from "/src/components/LiveActivityPill.tsx";
import { MemberAvatarStrip } from "/src/components/MemberAvatarStrip.tsx";
import { MissionKanbanView } from "/src/components/MissionKanbanView.tsx";
import { OrcaSidebar } from "/src/components/OrcaSidebar.tsx";
import { AvatarStack, RoleAvatar, RoleAvatarPicker } from "/src/components/RoleAvatar.tsx";
import { RoleAvatarProvider } from "/src/components/RoleAvatarContext.tsx";

const noop = () => {};
const noopAsync = async () => false;

const dummyPiSession = {
  segments: [], activeSegmentId: null, segmentBusy: false, exportPreview: null, exportBusy: false,
  refreshSegments: async () => [], createNewTopic: async () => null, switchTopic: noopAsync,
  renameTopic: noopAsync, deleteTopic: noopAsync, exportCurrentSession: async () => null,
  clearExportPreview: noop, closeExportPreview: noop,
};

export const renderAvatarSuite = (overrides) => {
  const wrap = (node) => renderToStaticMarkup(createElement(RoleAvatarProvider, {
    departments: [], executiveId: "role-exec", overrides,
    children: node,
  }));
  return {
    avatarHtml: wrap(createElement(RoleAvatar, {
      roleId: "role-a", roleKind: "specialist", departmentId: "dept-1", indexInDept: 1,
      size: "sm", statusBadge: "working", title: "前端专员",
    })),
    stackHtml: wrap(createElement(AvatarStack, {
      maxVisible: 3, size: "xs",
      items: [
        { roleId: "r1", title: "成员1", roleKind: "head", departmentId: "dept-1", indexInDept: 0 },
        { roleId: "r2", title: "成员2", roleKind: "specialist", departmentId: "dept-1", indexInDept: 1 },
        { roleId: "r3", title: "成员3", roleKind: "specialist", departmentId: "dept-1", indexInDept: 2 },
        { roleId: "r4", title: "成员4", roleKind: "specialist", departmentId: "dept-1", indexInDept: 3 },
      ],
    })),
    pickerHtml: wrap(createElement(RoleAvatarPicker, {
      roleId: "role-a", value: "fox-amber", hasOverride: true, onSelect: noop, onReset: noop,
    })),
    stripHtml: wrap(createElement(MemberAvatarStrip, {
      currentRoleId: "role-a", roleDataAttr: "dept-mission-role", onSelectRole: noop,
      items: [
        { key: "k1", roleId: "role-a", roleTitle: "前端专员", roleKind: "specialist", departmentId: "dept-1", indexInDept: 1, statusBadge: "working", statusLabel: "执行中", taskTitle: "实现独立头像", detail: "编写 SVG 组件" },
        { key: "k2", roleId: "role-b", roleTitle: "架构组长", roleKind: "head", departmentId: "dept-1", indexInDept: 0, statusBadge: "done", statusLabel: "已完成", taskTitle: "评审设计稿" },
      ],
    })),
    pillHtml: wrap(createElement(LiveActivityPill, {
      tone: "working", roleId: "role-a", roleKind: "specialist", departmentId: "dept-1",
      roleName: "前端专员", phaseLabel: "写代码", phaseAttr: "running",
      text: "前端专员 写代码 · 正在收敛看板样式",
      fullText: "前端专员 · 写代码：正在收敛四栏看板样式与零重排过渡动画",
    })),
    welcomeHtml: wrap(createElement(ChatWelcomeEmpty, { onQuickSend: noop })),
    streamHtml: wrap(createElement(StreamingReplyCard, {
      draft: { runId: "run-s", text: "正在整理方案", startedAt: 1, chatLane: "executive" },
    })),
  };
};

export const renderKanban = (data, mode = "kanban") =>
  renderToStaticMarkup(createElement(RoleAvatarProvider, {
    departments: data.snapshot.departments, executiveId: data.snapshot.executive.id, overrides: {},
    children: createElement(MissionKanbanView, {
      isDemo: true, data, initialMode: mode,
      onSelectRole: noop, onPauseMission: noop, onResumeMission: noop,
      onRestoreMission: noop, onGoFiles: noop,
    }),
  }));

export const renderGlobalBoardWithLink = (data) =>
  renderToStaticMarkup(createElement(GlobalMissionsBoard, {
    isDemo: true, data, onSelectRole: noop, onPauseMission: noop,
    onResumeMission: noop, onGoFiles: noop, onOpenBoard: noop,
  }));

export const renderSidebarWithBoard = (data) =>
  renderToStaticMarkup(createElement(OrcaSidebar, {
    open: true, data, cliStatus: null, channels: CHANNEL_CATALOG, piSession: dummyPiSession,
    workProgress: [], dismissedWorkKeys: new Set(), activeTabId: "view:board", resolvedTheme: "dark",
    pendingCount: 0, routinesCount: 0, pendingLearnCount: 0,
    onSelectMain: noop, onSelectBrain: noop, onSelectRole: noop,
    onOpenPending: noop, onOpenBoard: noop, onOpenAutomation: noop, onOpenGrowth: noop,
    onOpenFiles: noop, onOpenCreateDept: noop, onCancelAsyncTask: async () => {},
    onToggleTheme: noop, onOpenSettings: noop, onRefreshQuota: noop,
  }));
`;

let vite: ViteDevServer | null = null;
let api: AvatarsBoardHarness | null = null;

before(async () => {
  vite = await createServer({
    root: consoleRoot, appType: "custom", logLevel: "error",
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false, ws: false },
    plugins: [{
      name: "avatars-mission-board-harness",
      resolveId(id) { return id === virtualId ? virtualId : null; },
      load(id) { return id === virtualId ? harnessSource : null; },
    }],
  });
  api = await vite.ssrLoadModule(virtualId) as AvatarsBoardHarness;
});

after(async () => { await vite?.close(); vite = null; api = null; });

test("1. 13 avatar presets validate against backend regex, guarantee zero in-dept collision, and support override/reset", async () => {
  assert.equal(ROLE_AVATAR_PRESETS.length, 13);
  assert.equal(MEMBER_AVATAR_PRESETS.length, 12);
  const idSet = new Set(ROLE_AVATAR_PRESETS.map(p => p.id));
  assert.equal(idSet.size, 13);
  for (const preset of ROLE_AVATAR_PRESETS) {
    assert.match(preset.id, ROLE_AVATAR_ID_RE);
    assert.equal(isValidRoleAvatarId(preset.id), true);
  }
  assert.equal(isValidRoleAvatarId("BAD_ID"), false);
  assert.equal(isValidRoleAvatarId("unknown-animal"), false);

  assert.equal(resolveRoleAvatar({ roleId: "role-exec", roleKind: "executive" }).id, "pios-cat");
  assert.equal(resolveRoleAvatar({ roleId: "role-exec", roleKind: "executive", overrides: { "role-exec": "owl-indigo" } }).id, "owl-indigo");

  const deptIds = new Set<string>();
  for (let i = 0; i < 12; i += 1) {
    const resolved = resolveRoleAvatar({ roleId: `r-${i}`, roleKind: i === 0 ? "head" : "specialist", departmentId: "dept-alpha", roleIndexInDept: i });
    assert.notEqual(resolved.id, "pios-cat");
    deptIds.add(resolved.id);
  }
  assert.equal(deptIds.size, 12);

  // Demo & host PiExtras transport round-trip for role.avatar.list / role.avatar.set
  const proj = createDefaultDemoProjection();
  let cur = proj;
  const demoPi = createDemoPiExtras({
    get: () => cur, set: next => { cur = next; }, nextId: p => `${p}-1`, nowHHMM: () => "10:00",
  });
  const targetRole = proj.snapshot.departments[0]!.head.id;
  assert.deepEqual(await demoPi.listRoleAvatars!(), {});
  assert.deepEqual(await demoPi.setRoleAvatar!(targetRole, "lynx-violet"), { roleId: targetRole, avatarId: "lynx-violet" });
  assert.deepEqual(await demoPi.listRoleAvatars!(), { [targetRole]: "lynx-violet" });
  assert.deepEqual(await demoPi.setRoleAvatar!(targetRole, null), { roleId: targetRole, avatarId: null });
  assert.deepEqual(await demoPi.listRoleAvatars!(), {});

  const sent: unknown[] = [];
  const hostPi = createHostPiExtras({
    callBusiness: async <T,>(cmd: unknown): Promise<T> => { sent.push(cmd); return {} as T; },
    syncAll: async () => cur, buildProjection: () => cur, isInitialized: () => true, refreshSkills: async () => {},
  });
  await hostPi.listRoleAvatars!();
  await hostPi.setRoleAvatar!(targetRole, "fox-amber");
  await hostPi.setRoleAvatar!(targetRole, null);
  assert.deepEqual(sent, [
    { kind: "role.avatar.list" },
    { kind: "role.avatar.set", roleId: targetRole, avatarId: "fox-amber" },
    { kind: "role.avatar.set", roleId: targetRole, avatarId: null },
  ]);

  const roleMap = buildDepartmentRoleIndexMap(proj.snapshot.departments, proj.snapshot.executive.id);
  assert.equal(roleMap[proj.snapshot.executive.id]?.roleKind, "executive");
  assert.equal(roleMap[targetRole]?.roleIndexInDept, 0);
});

test("2. RoleAvatar, AvatarStack, RoleAvatarPicker, MemberAvatarStrip, LiveActivityPill, and executive chat cards SSR cleanly", () => {
  assert.ok(api);
  const suite = api.renderAvatarSuite({ "role-a": "fox-amber", "role-exec": "owl-indigo" });

  assert.match(suite.avatarHtml, /data-role-avatar="fox-amber"/);
  assert.match(suite.avatarHtml, /data-avatar-badge="working"/);
  assert.doesNotMatch(suite.avatarHtml, /\sstyle="/);
  assert.match(suite.welcomeHtml, /data-role-avatar="owl-indigo"/);
  assert.match(suite.streamHtml, /data-role-avatar="owl-indigo"/);
  assert.doesNotMatch(suite.welcomeHtml + suite.streamHtml, /\sstyle="/);
  assert.match(api.renderAvatarSuite({}).welcomeHtml, /data-role-avatar="pios-cat"/);

  assert.match(suite.stackHtml, /data-avatar-stack="true"/);
  assert.match(suite.stackHtml, /\+1/);
  assert.match(suite.stackHtml, /title="成员1"/);

  assert.match(suite.pickerHtml, /data-role-avatar-picker="role-a"/);
  assert.match(suite.pickerHtml, /data-avatar-option="fox-amber"[^>]*aria-pressed="true"/);
  assert.match(suite.pickerHtml, /data-avatar-reset="role-a"/);
  assert.match(suite.pickerHtml, /恢复自动分配/);
  assert.doesNotMatch(suite.pickerHtml, /<select\b/i);

  assert.match(suite.stripHtml, /data-member-avatar-strip="true"/);
  assert.match(suite.stripHtml, /data-dept-mission-role="role-a"/);
  assert.match(suite.stripHtml, /aria-pressed="true"/);
  assert.match(suite.stripHtml, /data-member-strip-tip="true"/);
  assert.match(suite.stripHtml, /编写 SVG 组件/);

  assert.match(suite.pillHtml, /data-live-activity-pill="working"/);
  assert.match(suite.pillHtml, /data-live-activity-pop="true"/);
  assert.match(suite.pillHtml, /正在收敛四栏看板样式与零重排过渡动画/);
  assert.match(suite.pillHtml, /title="前端专员 · 写代码：正在收敛四栏看板样式与零重排过渡动画"/);
  assert.doesNotMatch(suite.pillHtml, /前端专员 · 写代码：前端专员 · 写代码/);
});

test("3. mission-board-format classifies 4 lanes accurately, excludes casual chat runs, and filters by dept/query", () => {
  const base = createDefaultDemoProjection();
  const deptA = base.snapshot.departments[0]!;
  const deptB = base.snapshot.departments[1] ?? deptA;
  const co = base.snapshot.company.id as CompanyId;
  const pick: ModelPick = { provider: "api", model: "gpt-5", thinking: "medium", fast: false };
  const mkMission = (id: string, title: string, state: Mission["controlState"]): Mission => ({
    id: id as MissionId, depth: 0, companyId: co, executiveRoleId: base.snapshot.executive.id,
    sourceMessageId: (`msg-${id}`) as MessageId, title, goal: title,
    acceptance: [], hardConstraints: [], rev: 1, epoch: 1, controlState: state, resultArtifactId: null,
  });
  const mRun = mkMission("m-run", "跨小组看板研发", "active");
  const mQueue = mkMission("m-queue", "排队重构任务", "paused");
  const mAttn = mkMission("m-attn", "待拍板方案", "active");
  const mDone = mkMission("m-done", "完成交付文档", "completed");

  const runTask: Task = {
    id: "t-run" as TaskId, missionId: mRun.id, departmentId: deptA.id, depth: 2,
    parentTaskId: "t-head" as TaskId, ownerRoleId: deptA.head.id, effectiveOwnerRoleId: deptA.head.id,
    assignedByRunId: "run-0" as RunId, spec: { title: "开发四栏看板", instructions: "", hardConstraints: [] },
    criteriaIds: [], rev: 1, resultArtifactId: null, reviewNote: null, state: "running",
  };
  const queueTask: Task = {
    ...runTask, id: "t-q" as TaskId, missionId: mQueue.id, departmentId: deptB.id,
    ownerRoleId: deptB.head.id, effectiveOwnerRoleId: deptB.head.id, state: "queued",
    spec: { title: "等待前置合入", instructions: "", hardConstraints: [] },
  };
  const casualRun: Run = {
    id: "run-casual" as RunId, target: { kind: "chat", messageId: "msg-hi" as MessageId }, targetRev: 1,
    missionId: null, missionEpoch: null, roleId: base.snapshot.executive.id,
    roleVersionId: "v-1" as VersionId, attempt: 1, execSessionId: "s-c" as never, workspace: "w-c" as never,
    modelSnapshot: pick, state: "running", checkpoint: null, pendingUnknownEffects: [],
    reconciliation: null, failureKey: null, consecutiveFailures: 0, createdAt: 1000,
  };
  const missionRun: Run = {
    ...casualRun, id: "run-m" as RunId, target: { kind: "task", taskId: runTask.id },
    missionId: mRun.id, missionEpoch: 1, roleId: deptA.head.id,
  };

  const proj: ConsoleProjection = {
    ...base,
    approvals: [{
      id: "ap-attn" as never, kind: "question", missionId: mAttn.id, missionEpoch: 1, targetRev: 1,
      actionDigest: "d", who: "组长", what: "确认接口", yesText: "确认", noText: "取消", state: "pending", note: "",
    }],
    missionTrees: {},
    completedMissionTrees: {},
    missionNotes: {
      [mRun.id]: { missionId: mRun.id, latestUpdate: "当前有 1 个执行步骤正在推进中。", updatedAt: "10:00", gmSnapshotLabel: "派司" },
    },
    snapshot: {
      ...base.snapshot,
      missions: [mRun, mQueue, mAttn],
      completedMissions: [mDone],
      tasks: [runTask, queueTask],
      running: [casualRun, missionRun],
      missionQueue: { [mQueue.id]: { repoRoot: "/repo", position: 1, waitingOnMissionId: mRun.id, waitingOnTitle: mRun.title, queuedAt: 1000 } },
    },
  };

  const sup = aggregateRoleSupervision(proj.missionTrees, buildRoleNameMap(proj.snapshot));
  const board = buildMissionBoardData(proj, sup);
  assert.equal(board.counts.total, 4, "casual chat runs must never enter mission board");
  assert.deepEqual(board.byLane.running.map(c => c.mission.id), [mRun.id]);
  assert.deepEqual(board.byLane.queued.map(c => c.mission.id), [mQueue.id]);
  assert.deepEqual(board.byLane.attention.map(c => c.mission.id), [mAttn.id]);
  assert.deepEqual(board.byLane.done.map(c => c.mission.id), [mDone.id]);
  assert.equal(board.byLane.running[0]?.liveActivity, null, "boilerplate update must be filtered out");

  assert.equal(filterMissionBoardCards(board.cards, { query: "四栏看板" }).length, 1);
  assert.equal(filterMissionBoardCards(board.cards, { departmentId: deptB.id }).some(c => c.mission.id === mQueue.id), true);
  assert.equal(isWideWorkbenchTab("board"), true);
});

test("4. MissionKanbanView SSR (kanban & list), sidebar/inspector entry hooks, and CSS zero-reflow + coverage guards pass", async () => {
  assert.ok(api);
  const proj = createDefaultDemoProjection();

  const kanbanHtml = api.renderKanban(proj, "kanban");
  assert.match(kanbanHtml, /data-mission-board="true"/);
  assert.match(kanbanHtml, /data-mission-board-mode="kanban"/);
  assert.match(kanbanHtml, /data-board-column="running"/);
  assert.match(kanbanHtml, /data-board-column="attention"/);
  assert.match(kanbanHtml, /data-board-column="queued"/);
  assert.match(kanbanHtml, /data-board-column="done"/);
  assert.doesNotMatch(kanbanHtml, /<select\b/i);
  assert.doesNotMatch(kanbanHtml, /\sstyle="/);

  const listHtml = api.renderKanban(proj, "list");
  assert.match(listHtml, /data-mission-board-mode="list"/);
  assert.match(listHtml, /data-board-list="true"/);

  const emptyHtml = api.renderKanban({ ...proj, snapshot: { ...proj.snapshot, missions: [], completedMissions: [] } }, "kanban");
  assert.match(emptyHtml, /data-board-empty="true"/);
  assert.match(emptyHtml, /日常闲聊留在对话里/);

  const sidebarHtml = api.renderSidebarWithBoard(proj);
  assert.match(sidebarHtml, /data-side-entry="board"/);
  assert.match(sidebarHtml, /任务看板/);

  const firstMission = proj.snapshot.missions[0];
  const globalProj: ConsoleProjection = firstMission ? {
    ...proj,
    missionNotes: { ...proj.missionNotes, [firstMission.id]: { missionId: firstMission.id, latestUpdate: "正在核对发布清单与接口字段", updatedAt: "10:15", gmSnapshotLabel: "派司" } },
  } : proj;
  const globalHtml = api.renderGlobalBoardWithLink(globalProj);
  assert.match(globalHtml, /data-global-open-board="true"/);
  assert.match(globalHtml, /class="global-mission-pill-wrap"[^>]*><span[^>]*data-live-activity-pill=/);
  assert.doesNotMatch(globalHtml, /class="global-mission-note"/);
  assert.doesNotMatch(globalHtml, />看看现场</);

  // CSS imports, zero-reflow guard, tooltip unclip rules, and full class definition coverage
  const styleEntry = readFileSync(join(consoleRoot, "src/style.css"), "utf8");
  assert.match(styleEntry, /@import\s+["']\.\/styles\/role-avatars\.css["'];/);
  assert.match(styleEntry, /@import\s+["']\.\/styles\/mission-board\.css["'];/);

  const { scanCssMotionViolations } = (await import(guardModuleUrl)) as {
    readonly scanCssMotionViolations: (css: string, file: string) => readonly unknown[];
  };
  const cssDir = join(consoleRoot, "src/styles");
  for (const name of ["role-avatars.css", "mission-board.css"]) {
    assert.deepEqual(scanCssMotionViolations(readFileSync(join(cssDir, name), "utf8"), name), []);
  }
  const boardCss = readFileSync(join(cssDir, "mission-board.css"), "utf8");
  assert.match(boardCss, /\.global-mission-pill-wrap\s*\{[^}]*overflow:\s*visible/);
  assert.match(boardCss, /\.mb-lane:last-child\s+\.la-pill-pop\s*\{[^}]*left:\s*auto;\s*right:\s*0/);
  assert.match(boardCss, /\.mb-lane:nth-child\(even\)\s+\.la-pill-pop\s*\{[^}]*left:\s*auto;\s*right:\s*0/);
  for (const chatFile of ["src/components/ChatMessageList.tsx", "src/components/ChatCards.tsx"]) {
    const src = readFileSync(join(consoleRoot, chatFile), "utf8");
    assert.match(src, /<RoleAvatar\s+roleKind="executive"/);
    assert.doesNotMatch(src, /PixelCatAvatar/);
  }

  const allCss = readdirSync(cssDir).filter(f => f.endsWith(".css")).map(f => readFileSync(join(cssDir, f), "utf8")).join("\n");
  for (const rel of ["src/components/RoleAvatar.tsx", "src/components/MemberAvatarStrip.tsx", "src/components/LiveActivityPill.tsx", "src/components/MissionKanbanView.tsx"]) {
    const src = readFileSync(join(consoleRoot, rel), "utf8");
    assert.doesNotMatch(src, /style=\{\{/, `${rel} must not contain inline styles`);
    assert.doesNotMatch(src, /<select\b|dangerouslySetInnerHTML/, `${rel} security guard`);
    for (const m of src.matchAll(/className=(?:"([^"]+)"|\{`([^`]+)`\})/g)) {
      const raw = (m[1] ?? m[2] ?? "").replace(/\$\{[^}]+\}/g, " ");
      for (const cls of raw.split(/\s+/).filter(Boolean)) {
        if (cls.startsWith("tone-") || cls.startsWith("is-") || cls.startsWith("ra-preset-") || cls.startsWith("ra-size-") || cls.startsWith("ra-stack-")) continue;
        const escaped = cls.replace(/[-/\\^$*+?.()|[\]{}]/g, "\\$&");
        assert.match(allCss, new RegExp(`\\.${escaped}(?![a-zA-Z0-9_-])`), `${rel} references undefined class .${cls}`);
      }
    }
  }
});
