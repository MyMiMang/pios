import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import type {
  ArtifactId, ArtifactSummary, CompanyId, ConsoleSnapshot, DepartmentId, DepartmentView, Id,
  IncidentId, IncidentRecord, Mission, MissionId, MissionTree, ModelPick, RoleId, RoleView,
  Run, RunId, SegmentId, Task, TaskId, VersionId,
} from "@pios/contracts";
import {
  buildArtifactShowcase, collectArtifactVersionChain, formatVerificationBadge,
} from "../apps/console/src/api/artifact-showcase-format.ts";
import { projectHostSnapshot } from "../apps/console/src/api/host-projection.ts";
import type { ConsoleProjection } from "../apps/console/src/api/types.ts";

interface Phase2cHarnessApi {
  readonly renderFilesView: (params: {
    readonly data: ConsoleProjection;
    readonly selectedArtifactId: ArtifactId | null;
    readonly showDiff?: boolean;
  }) => string;
}

const consoleRoot = fileURLToPath(new URL("../apps/console", import.meta.url));
const virtualId = "\0console-phase2c-harness.tsx";

const harnessSource = `
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { FilesView } from "/src/components/FilesView.tsx";

export const renderFilesView = ({ data, selectedArtifactId, showDiff = false }) =>
  renderToStaticMarkup(createElement(FilesView, {
    isDemo: false,
    data,
    filesTab: "artifacts",
    selectedArtifactId,
    selectedImportId: null,
    showDiff,
    mobileDetailOpen: false,
    busyKey: null,
    onChangeTab: () => {},
    onSelectArtifact: () => {},
    onSelectImport: () => {},
    onToggleDiff: () => {},
    onMobileBack: () => {},
    onOpenRevise: () => {},
    onExport: () => {},
    onReadArtifact: async () => null,
    onDiffArtifact: async () => null,
    onReadImport: async () => null,
    onImportLocalFile: async () => null,
    onRemoveImport: async () => true,
  }));
`;

let server: ViteDevServer;
let harness: Phase2cHarnessApi;

before(async () => {
  server = await createServer({
    root: consoleRoot,
    logLevel: "error",
    server: { middlewareMode: true, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true },
    plugins: [{
      name: "console-phase2c-harness",
      resolveId(id) {
        return id === virtualId ? virtualId : null;
      },
      load(id) {
        return id === virtualId ? harnessSource : null;
      },
    }],
  });
  harness = (await server.ssrLoadModule(virtualId)) as Phase2cHarnessApi;
});

after(async () => {
  await server?.close();
});

const PICK: ModelPick = { provider: "api", model: "claude-opus-4-6", thinking: "高", fast: false };
const CO = "co-showcase" as CompanyId;
const SEG = "seg-showcase" as SegmentId;
const EXEC_ROLE = "role-exec" as RoleId;
const HEAD_ROLE = "role-head" as RoleId;
const SP_FE = "role-fe" as RoleId;
const DEPT_ID = "dept-eng" as DepartmentId;
const MISSION_ID = "mission-showcase" as MissionId;
const TASK_ID = "task-doc" as TaskId;
const OTHER_TASK_ID = "task-other" as TaskId;
const RUN_ID = "run-fe-1" as RunId;
const ART_V1 = "art-v1" as ArtifactId;
const ART_V2 = "art-v2" as ArtifactId;
const ART_V3 = "art-v3" as ArtifactId;
const ART_OTHER = "art-other" as ArtifactId;

function makeRole(id: RoleId, kind: RoleView["kind"], title: string, deptId: DepartmentId | null): RoleView {
  const ver = `ver-${id}` as VersionId;
  const profile = {
    id: ver, roleId: id, kind, parentId: null, version: 1,
    authoredBy: "owner" as Id<"owner">, createdAt: 1000, title,
    responsibilities: [title], persona: "务实", modelRoute: PICK,
    skillRefs: [], toolCaps: [], workspaceTemplate: "default", hireReason: title,
  };
  if (kind === "executive") {
    return {
      companyId: CO, id, kind: "executive", departmentId: null,
      profileHead: ver, rev: 1, status: "active", profile,
    };
  }
  return {
    companyId: CO, id, kind, departmentId: deptId ?? DEPT_ID,
    profileHead: ver, rev: 1, status: "active", profile,
  };
}

function makeArtifact(params: {
  readonly id: ArtifactId;
  readonly version: number;
  readonly parentArtifactId: ArtifactId | null;
  readonly logicalId: string;
  readonly title: string;
  readonly taskId: TaskId | null;
  readonly kind?: ArtifactSummary["kind"];
  readonly verificationLevel: ArtifactSummary["verificationLevel"];
  readonly contentHash: string;
  readonly checks?: ArtifactSummary["checks"];
  readonly createdAt: number;
}): ArtifactSummary {
  return {
    id: params.id,
    missionId: MISSION_ID,
    taskId: params.taskId,
    runId: RUN_ID,
    logicalId: params.logicalId as Id<"asset">,
    version: params.version,
    parentArtifactId: params.parentArtifactId,
    title: params.title,
    kind: params.kind ?? "deliverable",
    mediaType: "text/markdown",
    contentHash: params.contentHash,
    sizeBytes: 4096 * params.version,
    checks: params.checks ?? [],
    verificationLevel: params.verificationLevel,
    createdAt: params.createdAt,
  };
}

function makeShowcaseFixture(options?: {
  readonly withMissionTree?: boolean;
  readonly missionState?: Mission["controlState"];
}): {
  readonly projection: ConsoleProjection;
  readonly v1: ArtifactSummary;
  readonly v2: ArtifactSummary;
  readonly v3: ArtifactSummary;
  readonly other: ArtifactSummary;
} {
  const executive = makeRole(EXEC_ROLE, "executive", "派司", null);
  const head = makeRole(HEAD_ROLE, "head", "研发组长", DEPT_ID);
  const spFe = makeRole(SP_FE, "specialist", "前端开发工程师", DEPT_ID);
  const dept: DepartmentView = {
    companyId: CO, id: DEPT_ID, name: "研发工程组", charter: "交付可验证成果",
    headRoleId: HEAD_ROLE, kind: "standing", missionId: MISSION_ID, lifecycle: "active", rev: 1,
    head, specialists: [spFe], activeTasks: 1, liveRuns: 0, waiting: 0,
  };
  const missionState = options?.missionState ?? "active";
  const mission: Mission = {
    id: MISSION_ID, depth: 0, companyId: CO, executiveRoleId: EXEC_ROLE,
    sourceMessageId: "msg-1" as Id<"message">,
    title: "春季发布会成果包",
    goal: "交付经过内部复核与测试验证的正式方案",
    acceptance: [
      { id: "c1", requirement: "正文结构清晰无遗漏", check: "通读确认" },
      { id: "c2", requirement: "排期表无时间冲突", check: "核对时间轴" },
      { id: "c3", requirement: "其他无关分支要求", check: "另案核对" },
    ],
    hardConstraints: ["仅内部查看"],
    rev: 2, epoch: 1, controlState: missionState,
    resultArtifactId: missionState === "completed" ? ART_V3 : null,
  };

  const v1 = makeArtifact({
    id: ART_V1, version: 1, parentArtifactId: null, logicalId: "asset-plan",
    title: "发布会主方案.md", taskId: TASK_ID, kind: "draft",
    verificationLevel: "checked", contentHash: "1111222233334444aaaa",
    checks: [{ level: "checked", actor: "system", reviewerRunId: null, note: "自动校验格式通过", at: 2000 }],
    createdAt: 2000,
  });
  const v2 = makeArtifact({
    id: ART_V2, version: 2, parentArtifactId: ART_V1, logicalId: "asset-plan",
    title: "发布会主方案.md", taskId: TASK_ID, kind: "deliverable",
    verificationLevel: "checked", contentHash: "5555666677778888bbbb",
    checks: [{ level: "checked", actor: "system", reviewerRunId: null, note: "补充场馆备选时间", at: 3000 }],
    createdAt: 3000,
  });
  const v3 = makeArtifact({
    id: ART_V3, version: 3, parentArtifactId: ART_V2, logicalId: "asset-plan",
    title: "发布会主方案.md", taskId: TASK_ID, kind: "deliverable",
    verificationLevel: "peer_reviewed", contentHash: "abcdef1234567890fedc",
    checks: [
      { level: "checked", actor: "system", reviewerRunId: null, note: "自动核验无断链与空项", at: 4000 },
      { level: "peer_reviewed", actor: HEAD_ROLE, reviewerRunId: "run-head-rev" as RunId, note: "组长复核通过，逻辑与排期全部对齐", at: 4100 },
    ],
    createdAt: 4100,
  });
  const other = makeArtifact({
    id: ART_OTHER, version: 1, parentArtifactId: null, logicalId: "asset-budget-sheet",
    title: "物料清单.csv", taskId: OTHER_TASK_ID, kind: "deliverable",
    verificationLevel: "unverified", contentHash: "9999000011112222cccc",
    createdAt: 2500,
  });

  const task: Task = {
    id: TASK_ID, missionId: MISSION_ID, departmentId: DEPT_ID,
    ownerRoleId: SP_FE, effectiveOwnerRoleId: SP_FE, assignedByRunId: "run-head" as RunId,
    spec: { title: "撰写发布会主方案", instructions: "起草并校对方案", hardConstraints: [] },
    criteriaIds: ["c1", "c2"], rev: 2, resultArtifactId: ART_V3,
    reviewNote: "已完成终稿核查，可直接交付老板", state: "passed", depth: 2, parentTaskId: "task-p" as TaskId,
  };
  const run: Run = {
    id: RUN_ID, target: { kind: "task", taskId: TASK_ID }, targetRev: 2,
    missionId: MISSION_ID, missionEpoch: 1, roleId: SP_FE, roleVersionId: spFe.profileHead,
    attempt: 1, execSessionId: "sess-1" as Id<"session">, workspace: "ws-1" as Id<"workspace">,
    modelSnapshot: PICK, state: "succeeded", checkpoint: null, pendingUnknownEffects: [],
    reconciliation: null, failureKey: null, consecutiveFailures: 0, createdAt: 1800,
  };
  const resolvedInc: IncidentRecord = {
    id: "inc-resolved-1" as IncidentId, missionId: MISSION_ID, taskId: TASK_ID, runId: RUN_ID,
    ownerRoleId: SP_FE, supervisorRoleId: HEAD_ROLE, kind: "timeout", severity: "warning",
    failureKey: "socket_timeout", detail: {}, state: "resolved",
    resolutionNote: "重试后已完成", escalatedTo: null, createdAt: 1900, updatedAt: 1950, resolvedAt: 1960,
  };

  // Deliberately unsorted artifacts list to verify ascending version ordering
  const artifacts = [v3, other, v1, v2];
  const snapshot: ConsoleSnapshot = {
    snapshotSeq: 9, cursor: 9,
    company: {
      id: CO, ownerPrincipal: "owner" as Id<"owner">, executiveRoleId: EXEC_ROLE, segmentId: SEG,
      allowedModels: [{ provider: "api", model: "claude-opus-4-6" }], orgRev: 1, rulesEpoch: 1,
    },
    executive, departments: [dept], missions: [mission], tasks: [task],
    replies: [], messages: [], running: [], waiting: [], recent: artifacts,
  };

  const tree: MissionTree = {
    outputs: [], root: mission, tasks: [task], dependencies: [], runs: [run],
    approvals: [], artifacts, cursor: 9,
    incidents: [resolvedInc], heartbeats: [], unresolvedEffects: [],
    reviews: [{
      taskId: TASK_ID, targetRev: 2, reviewer: "run-head-rev" as RunId,
      decision: "pass", note: "组长复核通过，逻辑与排期全部对齐", artifactId: ART_V3, createdAt: 4100,
    }],
  };

  const withTree = options?.withMissionTree ?? true;
  const projection = projectHostSnapshot({
    initialized: true, snapshot, runtimeView: null, cliStatus: null, toolPolicy: null,
    toolCapabilities: null, hostDriverStatus: null, importedFiles: [], skills: [],
    skillCatalog: null, mcpExtensions: [], ruleBook: null, evolution: null, workerScenes: [],
    releasedSummaries: {}, artifacts,
    missionTrees: withTree ? { [MISSION_ID]: tree } : {},
    completedTrees: withTree && missionState === "completed" ? { [MISSION_ID]: tree } : {},
    messageResults: {},
  });

  return { projection, v1, v2, v3, other };
}

test("formatVerificationBadge maps all 4 verification levels to clear read-only Chinese badges", () => {
  assert.equal(formatVerificationBadge("peer_reviewed").label, "内部已复核");
  assert.equal(formatVerificationBadge("peer_reviewed").tone, "ok");
  assert.equal(formatVerificationBadge("owner_accepted").label, "已归档确认");
  assert.equal(formatVerificationBadge("owner_accepted").tone, "ok");
  assert.equal(formatVerificationBadge("checked").label, "已自动校验");
  assert.equal(formatVerificationBadge("checked").tone, "accent");
  assert.equal(formatVerificationBadge("unverified").label, "待内部校验");
  assert.equal(formatVerificationBadge("unverified").tone, "warn");
});

test("buildArtifactShowcase builds version lineage, review evidence, criteria, and degrades cleanly without missionTree", () => {
  const { projection, v1, v2, v3, other } = makeShowcaseFixture({ withMissionTree: true });

  // Chain traversal works regardless of starting version and excludes unrelated artifacts
  const chainFromV1 = collectArtifactVersionChain(v1, projection.artifacts);
  assert.deepEqual(chainFromV1.map(a => a.id), [ART_V1, ART_V2, ART_V3]);
  assert.equal(chainFromV1.some(a => a.id === other.id), false);

  const latestModel = buildArtifactShowcase(v3, projection);
  assert.equal(latestModel.verification.label, "内部已复核");
  assert.equal(latestModel.hashShort, "abcdef123456");
  assert.equal(latestModel.hashFull, "abcdef1234567890fedc");
  assert.equal(latestModel.producerLabel, "前端开发工程师");
  assert.equal(latestModel.projectTitle, "春季发布会成果包");
  assert.equal(latestModel.isViewingHistory, false);
  assert.equal(latestModel.latestVersionId, ART_V3);
  assert.equal(latestModel.latestVersionNumber, 3);
  assert.deepEqual(latestModel.versions.map(v => v.version), [1, 2, 3]);
  assert.equal(latestModel.versions[2]?.isCurrent, true);
  assert.equal(latestModel.versions[2]?.isLatest, true);

  // Deduplicates identical review note across checks and tree.reviews while keeping task.reviewNote
  assert.equal(latestModel.reviewNotes.length, 3);
  assert.ok(latestModel.reviewNotes.some(n => n.note.includes("组长复核通过")));
  assert.ok(latestModel.reviewNotes.some(n => n.note.includes("已完成终稿核查")));

  // Filters mission acceptance criteria by task.criteriaIds
  assert.deepEqual(latestModel.missionContext?.criteria.map(c => c.id), ["c1", "c2"]);
  assert.equal(latestModel.missionContext?.activeIncidentCount, 0);
  assert.equal(latestModel.missionContext?.resolvedIncidentCount, 1);

  // Selecting v2 flags history viewing and points to latest v3
  const historyModel = buildArtifactShowcase(v2, projection);
  assert.equal(historyModel.isViewingHistory, true);
  assert.equal(historyModel.latestVersionId, ART_V3);
  assert.equal(historyModel.latestVersionNumber, 3);
  assert.equal(historyModel.versions[1]?.isCurrent, true);
  assert.equal(historyModel.versions[1]?.isLatest, false);

  // Graceful degradation when missionTree is missing (no crash, no fabricated notes)
  const noTree = makeShowcaseFixture({ withMissionTree: false });
  const degraded = buildArtifactShowcase(noTree.other, noTree.projection);
  assert.equal(degraded.verification.label, "待内部校验");
  assert.equal(degraded.versions.length, 1);
  assert.equal(degraded.isViewingHistory, false);
  assert.equal(degraded.reviewNotes.length, 0);
});

test("FilesView SSR renders read-only showcase without any blocking owner acceptance buttons", () => {
  // Even when mission is active and verificationLevel is peer_reviewed, ZERO owner acceptance buttons appear
  const activeFixture = makeShowcaseFixture({ withMissionTree: true, missionState: "active" });
  const activeHtml = harness.renderFilesView({
    data: activeFixture.projection,
    selectedArtifactId: ART_V3,
  });

  assert.match(activeHtml, /data-artifact-showcase="art-v3"/);
  assert.match(activeHtml, /data-showcase-verification="peer_reviewed"/);
  assert.match(activeHtml, /data-showcase-toggle="true"[^>]*aria-expanded="false"/);
  assert.match(activeHtml, /data-showcase-drawer="true"[^>]*hidden=""/);
  assert.match(activeHtml, /内部已复核/);
  assert.match(activeHtml, /data-showcase-hash="abcdef123456"/);
  assert.match(activeHtml, /abcdef1234567890fedc/);
  assert.match(activeHtml, /data-showcase-copy-hash="true"/);
  assert.match(activeHtml, /前端开发工程师/);
  assert.match(activeHtml, /data-showcase-reviews="true"/);
  assert.match(activeHtml, /组长复核通过，逻辑与排期全部对齐/);
  assert.match(activeHtml, /data-showcase-criteria="true"/);
  assert.match(activeHtml, /正文结构清晰无遗漏/);
  assert.match(activeHtml, /data-showcase-versions="true"/);
  assert.match(activeHtml, /第 1 版/);
  assert.match(activeHtml, /第 2 版/);
  assert.match(activeHtml, /第 3 版/);
  assert.match(activeHtml, /查看前后版本对比（第 3 版）/);
  assert.match(activeHtml, /导出保存到本地/);
  assert.doesNotMatch(activeHtml, /直接回「聊天」告诉派司即可|showcase-foot-note|showcase-card|showcase-evidence/);
  assert.doesNotMatch(activeHtml, /data-showcase-history-notice="true"/);
  assert.doesNotMatch(activeHtml, /确认验收|验收通过|打回|dangerouslySetInnerHTML|<select\b/);

  // Selecting historical version v2 shows rollback history notice and jump-to-latest button
  const historyHtml = harness.renderFilesView({
    data: activeFixture.projection,
    selectedArtifactId: ART_V2,
  });
  assert.match(historyHtml, /data-showcase-history-notice="true"/);
  assert.match(historyHtml, /当前正在查看历史版本（第 2 版）/);
  assert.match(historyHtml, /切回最新版（第 3 版）/);
  assert.match(historyHtml, /查看前后版本对比（第 2 版）/);
  assert.doesNotMatch(historyHtml, /确认验收|验收通过|打回/);

  // Completed final deliverable shows non-blocking revise entry alongside export and diff
  const completedFixture = makeShowcaseFixture({ withMissionTree: true, missionState: "completed" });
  const completedHtml = harness.renderFilesView({
    data: completedFixture.projection,
    selectedArtifactId: ART_V3,
  });
  assert.match(completedHtml, /基于此版发起续改/);
  assert.match(completedHtml, /导出保存到本地/);
  assert.doesNotMatch(completedHtml, /确认验收|验收通过|打回/);
});
