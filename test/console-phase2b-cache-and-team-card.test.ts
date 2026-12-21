import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import type {
  CompanyId, DepartmentId, DepartmentView, Id, ModelPick, ModelReceipt, RoleId, RoleProfile,
  RoleView, VersionId,
} from "@pios/contracts";
import {
  CHANNEL_CATALOG, formatCacheHitBadge, formatReceiptSummary, formatUsageSummary,
  type ChannelOption, type UsageWithCache,
} from "../apps/console/src/api/catalog.ts";
import { emptyHostSnapshot, projectHostSnapshot } from "../apps/console/src/api/host-projection.ts";
import {
  addMemberDraft, buildHeadProfileFromDraft, buildMemberProfilesFromDraft, createDraftFromTemplate,
  executeTeamProvisioning, MAX_PROVISION_MEMBERS, removeMemberDraft, TEAM_TEMPLATES,
  toggleMemberToolCap, updateMemberDraft, validateTeamProvisionDraft, type TeamProvisionDraft,
} from "../apps/console/src/api/team-templates.ts";
import type { ConsoleProjection } from "../apps/console/src/api/types.ts";

interface Phase2bHarnessApi {
  readonly renderReceiptBar: (receipt: ModelReceipt, time: string) => string;
  readonly renderCreateDeptDialog: (params: {
    readonly data: ConsoleProjection;
    readonly channels: readonly ChannelOption[];
    readonly fullAccessEnabled: boolean;
  }) => string;
  readonly renderProvisionForm: (params: {
    readonly draft: TeamProvisionDraft;
    readonly channels: readonly ChannelOption[];
    readonly fullAccessEnabled: boolean;
    readonly lockedDepartment: DepartmentView | null;
    readonly createdMemberCount: number;
    readonly formErr: string | null;
  }) => string;
}

const consoleRoot = fileURLToPath(new URL("../apps/console", import.meta.url));
const virtualId = "\0console-phase2b-harness.tsx";

const harnessSource = `
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ModelReceiptBar } from "/src/components/ChatCards.tsx";
import { DepartmentManageDialogs } from "/src/components/DepartmentManageDialogs.tsx";
import { TeamProvisioningForm } from "/src/components/TeamProvisioningForm.tsx";

const noopAsync = async () => false;
const stubToolsAdmin = {
  busyKey: null, liveCapabilities: null, hostDriverStatus: null, policySavingKey: null,
  browserBusyRunId: null, browserReleaseNotice: null,
  toggleToolPolicySwitch: noopAsync, takeoverHostBrowser: noopAsync, releaseHostBrowser: noopAsync,
  getBrowserFrame: async () => null, refreshCapabilities: async () => null,
  refreshHostDriverStatus: async () => null, handleDriverChanged: async () => {},
  installHostDriver: noopAsync, cancelHostDriver: noopAsync, uninstallHostDriver: noopAsync,
  readArtifactPreview: async () => null, importLocalFile: async () => null,
  readImportPreview: async () => null, removeImportFile: noopAsync,
  getSkillDetail: async () => null, publishSkill: noopAsync, importSkill: async () => null,
  refreshSkillCatalog: async () => null, testMcpConnection: async () => null,
  saveMcpExtension: noopAsync, removeMcpExtension: noopAsync,
  createDepartment: noopAsync,
  provisionDepartment: async () => ({
    ok: false, department: null, createdMemberCount: 0,
    failedMemberIndex: null, failedMemberTitle: null, errorMessage: null,
  }),
  hireRole: noopAsync, updateRole: noopAsync, retireRole: noopAsync, archiveDepartment: noopAsync,
};

export const renderReceiptBar = (receipt, time) =>
  renderToStaticMarkup(createElement(ModelReceiptBar, { receipt, time }));

export const renderCreateDeptDialog = ({ data, channels, fullAccessEnabled }) =>
  renderToStaticMarkup(createElement(DepartmentManageDialogs, {
    data, channels, modal: { kind: "createDept" }, toolsAdmin: stubToolsAdmin,
    fullAccessEnabled, onCloseModal: () => {},
  }));

export const renderProvisionForm = ({
  draft, channels, fullAccessEnabled, lockedDepartment, createdMemberCount, formErr,
}) =>
  renderToStaticMarkup(createElement(TeamProvisioningForm, {
    draft, channels, skills: [], mcpExtensions: [], fullAccessEnabled, submitting: false,
    lockedDepartment, createdMemberCount, formErr,
    onSelectTemplate: () => {}, onChangeDraft: () => {}, onAddMember: () => {},
    onRemoveMember: () => {}, onUpdateMember: () => {}, onToggleMemberTool: () => {},
  }));
`;

let server: ViteDevServer;
let harness: Phase2bHarnessApi;

before(async () => {
  server = await createServer({
    root: consoleRoot,
    logLevel: "error",
    server: { middlewareMode: true, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true },
    plugins: [{
      name: "console-phase2b-harness",
      resolveId(id) {
        return id === virtualId ? virtualId : null;
      },
      load(id) {
        return id === virtualId ? harnessSource : null;
      },
    }],
  });
  harness = (await server.ssrLoadModule(virtualId)) as Phase2bHarnessApi;
});

after(async () => {
  await server?.close();
});

const PICK_PRIMARY: ModelPick = { provider: "api", model: "claude-opus-4-6", thinking: "高", fast: false };

function makeBaseProjection(): ConsoleProjection {
  return projectHostSnapshot({
    initialized: true,
    snapshot: emptyHostSnapshot(),
    runtimeView: null,
    cliStatus: null,
    toolPolicy: null,
    toolCapabilities: null,
    hostDriverStatus: null,
    importedFiles: [],
    skills: [],
    skillCatalog: null,
    mcpExtensions: [],
    ruleBook: null,
    evolution: null,
    workerScenes: [],
    releasedSummaries: {},
    artifacts: [],
    missionTrees: {},
    completedTrees: {},
    messageResults: {},
  });
}

function makeReceiptWithUsage(usage: UsageWithCache): ModelReceipt {
  return {
    route: {
      selected: PICK_PRIMARY,
      sent: PICK_PRIMARY,
      transport: "anthropic",
      providerReportedModel: "claude-opus-4-6",
      fast: { requested: false, dispatched: false, observed: "standard" },
      accountScope: "prof-1" as Id<"profile">,
      accountGeneration: 1,
      endpointRef: "ep-1" as Id<"endpoint">,
    },
    usage,
    calls: 1,
    observations: [{
      reportedModel: "claude-opus-4-6",
      fast: { requested: false, dispatched: false, observed: "standard" },
      usage,
    }],
  };
}

test("formatUsageSummary and formatReceiptSummary handle cache hits, cache writes, zero hits, and legacy receipts", () => {
  const highHit: UsageWithCache = { inputTokens: 12400, outputTokens: 318, cachedInputTokens: 10800 };
  assert.equal(formatUsageSummary(highHit), "输入 12,400（缓存命中 10,800 · 87%） / 输出 318");
  assert.equal(formatCacheHitBadge(highHit), "缓存命中 87%");

  const withWrite: UsageWithCache = {
    inputTokens: 12400, outputTokens: 318, cachedInputTokens: 10800, cacheWriteTokens: 1600,
  };
  assert.equal(formatUsageSummary(withWrite), "输入 12,400（缓存命中 10,800 · 87%，写入缓存 1,600） / 输出 318");

  const clampedHit: UsageWithCache = { inputTokens: 1000, outputTokens: 50, cachedInputTokens: 1350 };
  assert.equal(formatUsageSummary(clampedHit), "输入 1,000（缓存命中 1,350 · 100%） / 输出 50");
  assert.equal(formatCacheHitBadge(clampedHit), "缓存命中 100%");

  const zeroHit: UsageWithCache = { inputTokens: 12400, outputTokens: 318, cachedInputTokens: 0 };
  assert.equal(formatUsageSummary(zeroHit), "输入 12,400（未命中缓存） / 输出 318");
  assert.equal(formatCacheHitBadge(zeroHit), null);

  const zeroHitWithWrite: UsageWithCache = {
    inputTokens: 12400, outputTokens: 318, cachedInputTokens: 0, cacheWriteTokens: 12400,
  };
  assert.equal(formatUsageSummary(zeroHitWithWrite), "输入 12,400（未命中缓存，写入缓存 12,400） / 输出 318");

  // Backward compatibility when cache fields are undefined or null
  const legacyUndef: UsageWithCache = { inputTokens: 820, outputTokens: 215 };
  assert.equal(formatUsageSummary(legacyUndef), "输入 820 / 输出 215");
  assert.equal(formatCacheHitBadge(legacyUndef), null);

  const legacyNull: UsageWithCache = {
    inputTokens: 1200, outputTokens: 300, cachedInputTokens: null, cacheWriteTokens: null,
  };
  assert.equal(formatUsageSummary(legacyNull), "输入 1,200 / 输出 300");

  const unknownUsage: UsageWithCache = { inputTokens: null, outputTokens: null };
  assert.equal(formatUsageSummary(unknownUsage), "用量未知");

  const summary = formatReceiptSummary(makeReceiptWithUsage(withWrite));
  assert.equal(summary.cacheHitLabel, "缓存命中 87%");
  assert.equal(summary.hasCacheDetails, true);
  assert.equal(summary.usageLabel, "输入 12,400（缓存命中 10,800 · 87%，写入缓存 1,600） / 输出 318");

  const legacySummary = formatReceiptSummary(makeReceiptWithUsage(legacyUndef));
  assert.equal(legacySummary.cacheHitLabel, null);
  assert.equal(legacySummary.hasCacheDetails, false);
  assert.equal(legacySummary.usageLabel, "输入 820 / 输出 215");

  const receiptHtml = harness.renderReceiptBar(makeReceiptWithUsage(withWrite), "10:25");
  assert.match(receiptHtml, /data-receipt-cache-hit="缓存命中 87%"/);
  assert.match(receiptHtml, /输入 12,400（缓存命中 10,800 · 87%，写入缓存 1,600） \/ 输出 318/);
  assert.doesNotMatch(receiptHtml, /预算|限额|花销/);
});

test("team-templates presets, member add/remove/edit helpers, and validation enforce 0-4 members and distinct models", () => {
  assert.equal(TEAM_TEMPLATES.length, 3);
  assert.deepEqual(TEAM_TEMPLATES.map(t => t.id), ["engineering", "research_writing", "blank"]);

  const eng = createDraftFromTemplate("engineering", CHANNEL_CATALOG, PICK_PRIMARY);
  assert.equal(eng.deptName, "研发工程组");
  assert.equal(eng.members.length, 2);
  // Multi-model catalog assigns primary to member 1 and secondary to member 2 by default
  assert.notEqual(eng.members[0]!.modelRoute.model, eng.members[1]!.modelRoute.model);
  assert.equal(validateTeamProvisionDraft(eng, true), null);

  const rw = createDraftFromTemplate("research_writing", CHANNEL_CATALOG, PICK_PRIMARY);
  assert.equal(rw.deptName, "调研写作组");
  assert.equal(rw.members.length, 2);
  assert.equal(validateTeamProvisionDraft(rw, true), null);

  const blank = createDraftFromTemplate("blank", CHANNEL_CATALOG, PICK_PRIMARY);
  assert.equal(blank.members.length, 0);
  assert.match(validateTeamProvisionDraft(blank, true) ?? "", /请填写小组名称/);

  // Adding up to MAX_PROVISION_MEMBERS (4) works, and extra adds are capped
  let expanded = addMemberDraft(eng, CHANNEL_CATALOG, PICK_PRIMARY);
  expanded = addMemberDraft(expanded, CHANNEL_CATALOG, PICK_PRIMARY);
  assert.equal(expanded.members.length, MAX_PROVISION_MEMBERS);
  const capped = addMemberDraft(expanded, CHANNEL_CATALOG, PICK_PRIMARY);
  assert.equal(capped.members.length, MAX_PROVISION_MEMBERS);

  // Edit, toggle tool cap (default full tools includes browser.open), and remove member
  const targetId = expanded.members[0]!.draftId;
  const edited = updateMemberDraft(expanded, targetId, { title: "平台架构师" });
  assert.equal(edited.members[0]!.title, "平台架构师");
  assert.ok(edited.members[0]!.toolCaps.includes("browser.open"));
  const toggledOff = toggleMemberToolCap(edited, targetId, "browser.open");
  assert.ok(!toggledOff.members[0]!.toolCaps.includes("browser.open"));
  const toggled = toggleMemberToolCap(toggledOff, targetId, "browser.open");
  assert.ok(toggled.members[0]!.toolCaps.includes("browser.open"));
  const removed = removeMemberDraft(toggled, targetId);
  assert.equal(removed.members.length, 3);

  // Member field validation catches empty title or responsibilities
  const badTitle = updateMemberDraft(eng, eng.members[1]!.draftId, { title: "   " });
  assert.match(validateTeamProvisionDraft(badTitle, true) ?? "", /第 2 位初始成员的岗位职称/);
  const badResp = updateMemberDraft(eng, eng.members[0]!.draftId, { responsibilities: "" });
  assert.match(validateTeamProvisionDraft(badResp, true) ?? "", /第 1 位初始成员.*职责描述/);
  assert.match(validateTeamProvisionDraft(eng, false) ?? "", /设置 › 模型与连接/);

  const headProfile = buildHeadProfileFromDraft(eng);
  const memberProfiles = buildMemberProfilesFromDraft(eng);
  assert.equal(headProfile.title, "研发组长");
  assert.equal(memberProfiles.length, 2);
  assert.equal(memberProfiles[0]!.workspaceTemplate, "specialist");
});

test("executeTeamProvisioning advances department rev sequentially and recovers cleanly from partial member failure", async () => {
  const baseProj = makeBaseProjection();
  const eng = createDraftFromTemplate("engineering", CHANNEL_CATALOG, PICK_PRIMARY);
  const head = buildHeadProfileFromDraft(eng);
  const members = buildMemberProfilesFromDraft(eng);

  const deptId = "dept-new-1" as DepartmentId;
  const headId = "role-head-1" as RoleId;
  const coId = baseProj.snapshot.company.id as CompanyId;
  let createCalls = 0;
  const hiredRevs: number[] = [];
  let failSecond = true;

  const makeDeptView = (rev: number, specialists: readonly RoleView[]): DepartmentView => {
    const headRole: RoleView = {
      companyId: coId, id: headId, kind: "head", departmentId: deptId,
      profileHead: "ver-h1" as VersionId, rev: 1, status: "active",
      profile: {
        ...head, id: "ver-h1" as VersionId, roleId: headId, kind: "head",
        parentId: null, version: 1, authoredBy: "owner" as Id<"owner">, createdAt: 1000,
      },
    };
    return {
      companyId: coId, id: deptId, name: eng.deptName, charter: eng.deptCharter,
      headRoleId: headId, kind: "standing", missionId: null, lifecycle: "active", rev,
      head: headRole, specialists, activeTasks: 0, liveRuns: 0, waiting: 0,
    };
  };

  let currentSpecialists: RoleView[] = [];
  let currentRev = 1;
  const appliedCounts: number[] = [];

  const createDepartment = async (_name: string, _charter: string, _head: RoleProfile) => {
    createCalls += 1;
    const dept = makeDeptView(currentRev, []);
    const projection: ConsoleProjection = {
      ...baseProj,
      snapshot: { ...baseProj.snapshot, departments: [dept] },
    };
    return { department: dept, projection };
  };

  const hireRole = async (_departmentId: DepartmentId, expectedRev: number, profile: RoleProfile) => {
    hiredRevs.push(expectedRev);
    assert.equal(expectedRev, currentRev);
    if (hiredRevs.length === 2 && failSecond) {
      throw new Error("模拟额度不足");
    }
    const roleId = (`role-sp-${currentSpecialists.length + 1}`) as RoleId;
    const role: RoleView = {
      companyId: coId, id: roleId, kind: "specialist", departmentId: deptId,
      profileHead: (`ver-${roleId}`) as VersionId, rev: 1, status: "active",
      profile: {
        ...profile, id: (`ver-${roleId}`) as VersionId, roleId, kind: "specialist",
        parentId: null, version: 1, authoredBy: "owner" as Id<"owner">, createdAt: 1100,
      },
    };
    currentRev += 1;
    currentSpecialists = [...currentSpecialists, role];
    const dept = makeDeptView(currentRev, currentSpecialists);
    const projection: ConsoleProjection = {
      ...baseProj,
      snapshot: { ...baseProj.snapshot, departments: [dept] },
    };
    return { role, projection };
  };

  // First attempt: dept + member 1 succeed, member 2 fails
  const partial = await executeTeamProvisioning({
    name: eng.deptName, charter: eng.deptCharter, head, members,
    createDepartment, hireRole,
    onStepApplied: (_proj, dept) => { appliedCounts.push(dept.specialists.length); },
    formatError: err => (err instanceof Error ? err.message : "失败"),
  });
  assert.equal(partial.ok, false);
  assert.equal(createCalls, 1);
  assert.equal(partial.department?.id, deptId);
  assert.equal(partial.department?.rev, 2);
  assert.equal(partial.createdMemberCount, 1);
  assert.equal(partial.failedMemberIndex, 2);
  assert.match(partial.errorMessage ?? "", /小组与组长已建好，第 2 位成员「前端开发工程师」创建失败（模拟额度不足）/);
  assert.deepEqual(appliedCounts, [0, 1]);

  // Retry remaining members against existingDepartment without recreating department
  failSecond = false;
  const resumed = await executeTeamProvisioning({
    name: eng.deptName, charter: eng.deptCharter, head, members,
    existingDepartment: partial.department,
    startMemberIndex: partial.createdMemberCount,
    createDepartment, hireRole,
    onStepApplied: (_proj, dept) => { appliedCounts.push(dept.specialists.length); },
    formatError: err => (err instanceof Error ? err.message : "失败"),
  });
  assert.equal(resumed.ok, true);
  assert.equal(createCalls, 1);
  assert.equal(resumed.createdMemberCount, 2);
  assert.equal(resumed.department?.rev, 3);
  assert.deepEqual(hiredRevs, [1, 2, 2]);
  assert.deepEqual(appliedCounts, [0, 1, 2]);
});

test("SSR renders editable team provisioning card with Full Access and Standard mode banners cleanly", () => {
  const demo = makeBaseProjection();

  const fullOnHtml = harness.renderCreateDeptDialog({
    data: demo, channels: CHANNEL_CATALOG, fullAccessEnabled: true,
  });
  assert.match(fullOnHtml, /data-team-full-access="enabled"/);
  assert.match(fullOnHtml, /完全权限/);
  assert.match(fullOnHtml, /默认配齐全部常用工具/);
  assert.doesNotMatch(fullOnHtml, /完全权限 · 默认配齐/);
  assert.match(fullOnHtml, /外发、提问与凭据锁屏底线仍受保护/);
  assert.match(fullOnHtml, /data-team-template="engineering"/);
  assert.match(fullOnHtml, /data-team-template="research_writing"/);
  assert.match(fullOnHtml, /data-team-template="blank"/);
  assert.match(fullOnHtml, /后端开发工程师/);
  assert.match(fullOnHtml, /前端开发工程师/);
  assert.match(fullOnHtml, /创建小组并预配 2 位成员/);
  assert.doesNotMatch(fullOnHtml, /<select\b|dangerouslySetInnerHTML|验收通过|打回重写|审批通过/);

  const standardHtml = harness.renderCreateDeptDialog({
    data: demo, channels: CHANNEL_CATALOG, fullAccessEnabled: false,
  });
  assert.match(standardHtml, /data-team-full-access="standard"/);
  assert.match(standardHtml, /标准确认/);
  assert.match(standardHtml, /默认配齐全部常用工具/);
  assert.doesNotMatch(standardHtml, /标准确认 · 默认配齐/);
  assert.match(standardHtml, /设置 › 常规/);
  assert.doesNotMatch(standardHtml, /<select\b|验收通过|打回重写|审批通过/);

  // Partial-failure recovery state marks created member and shows clear error notice
  const eng = createDraftFromTemplate("engineering", CHANNEL_CATALOG, PICK_PRIMARY);
  const partialDept: DepartmentView = {
    companyId: demo.snapshot.company.id, id: "dept-partial" as DepartmentId,
    name: eng.deptName, charter: eng.deptCharter, headRoleId: "role-h" as RoleId,
    kind: "standing", missionId: null, lifecycle: "active", rev: 2,
    head: demo.snapshot.executive, specialists: [], activeTasks: 0, liveRuns: 0, waiting: 0,
  };
  const partialHtml = harness.renderProvisionForm({
    draft: eng, channels: CHANNEL_CATALOG, fullAccessEnabled: true,
    lockedDepartment: partialDept, createdMemberCount: 1,
    formErr: "小组与组长已建好，第 2 位成员「前端开发工程师」创建失败（额度用完）。",
  });
  assert.match(partialHtml, /data-team-partial-notice="true"/);
  assert.match(partialHtml, /已加入小组/);
  assert.match(partialHtml, /小组与组长已建好，第 2 位成员「前端开发工程师」创建失败/);
});
