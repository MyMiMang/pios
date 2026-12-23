import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import type {
  ApprovalId, CompanyId, DepartmentId, Id, IncidentId, MessageId, MissionId, ModelPick,
  RoleId, RoleView, RoutineHistoryEntry, RoutineView, RunId, TaskId, VersionId,
} from "@pios/contracts";
import type { RoleWorklogModel, RoleWorklogTaskItem } from "../apps/console/src/api/role-worklog.ts";
import {
  DEFAULT_STEP_PREVIEW_LIMIT,
  formatStepCollapseLabel,
  formatStepExpandLabel,
  normalizeStepLimit,
  sliceDisclosureItems,
} from "../apps/console/src/api/step-disclosure.ts";
import type { ClosedApprovalRecord, FormattedIncident } from "../apps/console/src/api/supervision-types.ts";
import { formatToolDisplayName, formatTraceDuration, sanitizeTraceText } from "../apps/console/src/api/tool-trace-format.ts";
import type { SpecialistScene, ToolTraceEntry } from "../apps/console/src/api/types.ts";

interface StepDisclosureHarnessApi {
  readonly renderToolTrace: (
    traces: readonly ToolTraceEntry[],
    opts?: { readonly defaultExpanded?: boolean; readonly defaultShowAll?: boolean },
  ) => string;
  readonly renderRoleWorklog: (worklog: RoleWorklogModel) => string;
  readonly renderAgentDetail: (opts: {
    readonly role: RoleView;
    readonly scene: SpecialistScene;
    readonly toolTraces: readonly ToolTraceEntry[];
    readonly defaultStepsExpanded?: boolean;
    readonly defaultStepsShowAll?: boolean;
  }) => string;
  readonly renderRoutines: (opts: {
    readonly routines: readonly RoutineView[];
    readonly defaultHistoryExpanded?: boolean;
    readonly defaultHistoryShowAll?: boolean;
  }) => string;
  readonly renderClosedCards: (opts: {
    readonly resolvedIncidents: readonly FormattedIncident[];
    readonly closedApprovals: readonly ClosedApprovalRecord[];
    readonly defaultShowAll?: boolean;
  }) => string;
}

const consoleRoot = fileURLToPath(new URL("../apps/console", import.meta.url));
const virtualId = "\0console-step-disclosure-harness.tsx";

const harnessSource = `
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ClosedCardsHistoryDisclosure } from "/src/components/ClosedCardsHistoryDisclosure.tsx";
import { DepartmentAgentDetail } from "/src/components/DepartmentAgentDetail.tsx";
import { RoleWorklogPanel } from "/src/components/RoleWorklogPanel.tsx";
import { RoutinesSection } from "/src/components/RoutinesSection.tsx";
import { ToolTraceBlock } from "/src/components/ToolTraceBlock.tsx";

const noop = () => {};
const noopAsync = async () => false;

const makePhase3 = (routines) => ({
  routines, routineBusyKey: null, refreshRoutines: async () => routines,
  saveRoutine: async () => ({ ok: false, message: "" }), toggleRoutine: noopAsync,
  removeRoutine: noopAsync, runRoutineNow: noopAsync,
  voiceConfig: null, voiceBusyKey: null, speakingId: null, refreshVoiceConfig: async () => null,
  saveVoiceConfig: async () => ({ ok: false, message: "" }), speakText: noopAsync,
  stopAudio: noop, transcribeAudio: async () => null,
  extChannels: [], channelBusyKey: null, refreshExtChannels: async () => [],
  saveExtChannel: async () => ({ ok: false, message: "" }), removeExtChannel: noopAsync,
  testExtChannel: async () => null, sendExtChannelMessage: noopAsync,
  vaultEntries: [], vaultBusyKey: null, refreshVaultEntries: async () => [],
  saveVaultEntry: async () => ({ ok: false, message: "" }), removeVaultEntry: noopAsync,
  testVaultEntry: async () => null,
  evolutionEffects: [], reflectBusy: false, refreshEvolutionEffects: async () => [],
  runEvolutionReflect: async () => {},
  directTurns: [], directSendingKeys: new Set(), sendDirectRoleMessage: noopAsync,
});

export const renderToolTrace = (traces, opts = {}) =>
  renderToStaticMarkup(createElement(ToolTraceBlock, {
    traces,
    defaultExpanded: opts.defaultExpanded,
    defaultShowAll: opts.defaultShowAll,
  }));

export const renderRoleWorklog = (worklog) =>
  renderToStaticMarkup(createElement(RoleWorklogPanel, {
    worklog, displayName: "前端与交互体验研发专员", onSelectRole: noop, onGoFiles: noop,
  }));

export const renderAgentDetail = ({
  role, scene, toolTraces, defaultStepsExpanded, defaultStepsShowAll,
}) =>
  renderToStaticMarkup(createElement(DepartmentAgentDetail, {
    isDemo: false, role, scene, activeStreams: [], toolTraces,
    roleSupervision: null, missionSupervision: null, browserBusyRunId: null,
    browserReleaseNotice: null, onTakeover: noop, onHostTakeover: noop,
    onHostRelease: noop, onUpdateBrowser: noop,
    defaultStepsExpanded, defaultStepsShowAll,
  }));

export const renderRoutines = ({ routines, defaultHistoryExpanded, defaultHistoryShowAll }) =>
  renderToStaticMarkup(createElement(RoutinesSection, {
    phase3: makePhase3(routines),
    roleOptions: [{ id: "role-fe", label: "前端专员" }],
    defaultHistoryExpanded,
    defaultHistoryShowAll,
  }));

export const renderClosedCards = ({ resolvedIncidents, closedApprovals, defaultShowAll }) =>
  renderToStaticMarkup(createElement(ClosedCardsHistoryDisclosure, {
    resolvedIncidents, closedApprovals, auditCursor: 1, defaultShowAll,
  }));
`;

let server: ViteDevServer;
let harness: StepDisclosureHarnessApi;

before(async () => {
  server = await createServer({
    root: consoleRoot,
    logLevel: "error",
    server: { middlewareMode: true, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true },
    plugins: [{
      name: "console-step-disclosure-harness",
      resolveId(id) { return id === virtualId ? virtualId : null; },
      load(id) { return id === virtualId ? harnessSource : null; },
    }],
  });
  harness = (await server.ssrLoadModule(virtualId)) as StepDisclosureHarnessApi;
});

after(async () => {
  await server?.close();
});

const PICK: ModelPick = { provider: "antigravity", model: "gemini-4-neon", thinking: "high", fast: false };
const ROLE_ID = "role-fe" as RoleId;
const MISSION_ID = "mission-sd" as MissionId;
const RUN_ID = "run-sd-1" as RunId;

const SAMPLE_TOOLS = [
  "pi.read", "pi.bash", "pi.edit", "pi.grep", "pi.find",
  "pi.ls", "pi.write", "task.git_diff", "mcp.github.search",
] as const;

const SYNTHETIC_TOKEN = ["sk", "redactFixture987654321"].join("-");
const SYNTHETIC_BEARER = ["Bear", "er ", SYNTHETIC_TOKEN].join("");
const SYNTHETIC_PEM_BODY = "MIIEowIBAAKCAQEAfixture";
const SYNTHETIC_PEM = [
  ["-----BEG", "IN RSA PRIVATE KEY-----"].join(""),
  SYNTHETIC_PEM_BODY,
  ["-----EN", "D RSA PRIVATE KEY-----"].join(""),
].join("\n");

function makeTraces(count: number, opts?: { readonly includeRunningLast?: boolean; readonly includeSecrets?: boolean }): ToolTraceEntry[] {
  return Array.from({ length: count }, (_, idx) => {
    const n = idx + 1;
    const isLastRunning = Boolean(opts?.includeRunningLast && idx === count - 1);
    const isError = !isLastRunning && n % 11 === 0;
    const tool = SAMPLE_TOOLS[idx % SAMPLE_TOOLS.length]!;
    let argsSummary = `path: apps/console/src/mod-${String(n).padStart(2, "0")}.ts --step=${n}`;
    let outputPreview = `步骤 #${n} 输出摘要：已核对文件 mod-${String(n).padStart(2, "0")}.ts`;
    if (opts?.includeSecrets && n === 2) {
      argsSummary = `curl -H "${SYNTHETIC_BEARER}" path/step-${n}`;
      outputPreview = `${SYNTHETIC_PEM}\n完成`;
    }
    return {
      callId: `call-sd-${String(n).padStart(2, "0")}`,
      runId: RUN_ID,
      attempt: 1,
      roleId: ROLE_ID,
      messageId: "msg-sd-1" as MessageId,
      missionId: MISSION_ID,
      tool,
      argsSummary,
      status: isLastRunning ? "running" : (isError ? "error" : "ok"),
      ...(isLastRunning ? {} : { durationMs: 25 + idx * 17 }),
      outputPreview,
      startedAt: 1_700_000_000_000 + idx * 1_000,
    };
  });
}

function makeRole(): RoleView {
  const ver = "ver-fe" as VersionId;
  return {
    companyId: "co-sd" as CompanyId,
    id: ROLE_ID,
    kind: "specialist",
    departmentId: "dept-sd" as DepartmentId,
    profileHead: ver,
    rev: 1,
    status: "active",
    profile: {
      id: ver, roleId: ROLE_ID, kind: "specialist", parentId: null, version: 1,
      authoredBy: "owner" as Id<"owner">, createdAt: 1000, title: "前端与交互体验研发专员",
      responsibilities: ["控制台交互打磨"], persona: "克制精准", modelRoute: PICK,
      skillRefs: [], toolCaps: ["workspace"], workspaceTemplate: "specialist", hireReason: "前端研发",
    },
  };
}

function makeWorklogTask(id: string, traces: readonly ToolTraceEntry[], opts?: { readonly rich?: boolean }): RoleWorklogTaskItem {
  const rich = Boolean(opts?.rich);
  return {
    taskId: id as TaskId,
    missionId: MISSION_ID,
    missionTitle: "工具调用收敛治理项目",
    missionGoal: "默认折叠所有执行轨迹并统一受控展开",
    missionControlState: "active",
    missionControlLabel: "推进中",
    taskTitle: `任务 ${id}`,
    state: "running",
    stateLabel: "进行中",
    rev: 1,
    depth: rich ? 1 : 2,
    isActive: true,
    isLive: true,
    instructions: "按统一规则治理所有长步骤列表",
    hardConstraints: rich ? Array.from({ length: 5 }, (_, i) => `硬约束 ${i + 1}`) : [],
    acceptance: rich
      ? Array.from({ length: 7 }, (_, i) => ({ id: `ac-${i + 1}`, requirement: `验收项 ${i + 1}`, check: `检查项 ${i + 1}` }))
      : [],
    reviewNote: null,
    reassignment: null,
    childTasks: rich
      ? Array.from({ length: 12 }, (_, i) => ({
        taskId: `child-${i + 1}` as TaskId, roleId: `role-child-${i + 1}` as RoleId,
        roleTitle: `专员 ${i + 1}`, title: `子任务 ${i + 1}`,
        state: i < 4 ? "passed" : "running", stateLabel: i < 4 ? "已通过" : "进行中",
        isRunning: i >= 4, heartbeatLabel: i >= 4 ? "执行中" : null,
      }))
      : [],
    liveStatus: {
      phase: "tool", phaseLabel: "调用工具", headline: "正在读取文件", detail: "核对长列表折叠边界",
      tone: "accent", updatedAt: 1_700_000_050_000, heartbeat: null, liveStreamText: null, activeRunId: RUN_ID,
    },
    traces,
    hasRunningTrace: traces.some(t => t.status === "running"),
    runSummaries: rich
      ? Array.from({ length: 5 }, (_, i) => ({
        runId: `run-hist-${i + 1}` as RunId, attempt: i + 1, state: "succeeded", stateLabel: "本轮已完成",
        createdAt: 1_700_000_000_000 + i * 1000, outputText: `第 ${i + 1} 轮阶段汇报`,
        outputCreatedAt: 1_700_000_000_500 + i * 1000, failureText: null,
      }))
      : [],
    reviews: rich
      ? Array.from({ length: 11 }, (_, i) => ({
        taskId: id as TaskId, targetRev: i + 1, decision: i % 2 === 0 ? "pass" : "return",
        decisionLabel: i % 2 === 0 ? "验收通过" : "退回修改", note: `审核记录 #${i + 1}`,
        artifactId: null, createdAt: 1_700_000_000_000 + i * 1000,
      }))
      : [],
    incidents: rich
      ? Array.from({ length: 10 }, (_, i) => ({
        id: `inc-${i + 1}` as IncidentId, missionId: MISSION_ID, taskId: id as TaskId, taskTitle: `任务 ${id}`,
        runId: RUN_ID, ownerRoleId: ROLE_ID, ownerRoleName: "前端专员", supervisorRoleId: null,
        handlerLabel: "组长", kind: "timeout", kindLabel: "执行超时", severity: "warning",
        state: "resolved", stateLabel: "已解决", escalatedTo: null, escalationLabel: null,
        level: "normal", isActive: false, autoClosed: false, summaryText: `异常记录 #${i + 1}`,
        resolutionNote: `处理完成 #${i + 1}`, createdAt: 1_700_000_000_000 + i * 1000,
        updatedAt: 1_700_000_000_500 + i * 1000, resolvedAt: 1_700_000_000_500 + i * 1000,
      }))
      : [],
    artifacts: [],
    latestActivityAt: 1_700_000_050_000,
  };
}

test("step-disclosure pure logic slices deterministically without mutating or dropping source items", () => {
  assert.equal(DEFAULT_STEP_PREVIEW_LIMIT, 8);
  assert.equal(normalizeStepLimit(undefined), 8);
  assert.equal(normalizeStepLimit(0), 8);
  assert.equal(normalizeStepLimit(-3), 8);
  assert.equal(normalizeStepLimit(Number.NaN), 8);
  assert.equal(normalizeStepLimit(Number.POSITIVE_INFINITY), 8);
  assert.equal(normalizeStepLimit(5.9), 5);

  const shortList = [1, 2, 3, 4, 5, 6, 7, 8];
  const shortSlice = sliceDisclosureItems(shortList, false);
  assert.equal(shortSlice.visible.length, 8);
  assert.equal(shortSlice.hiddenCount, 0);
  assert.equal(shortSlice.isTruncated, false);
  assert.equal(shortSlice.isExpandedAll, false);

  const longList = Array.from({ length: 45 }, (_, i) => ({ id: i + 1 }));
  const previewSlice = sliceDisclosureItems(longList, false);
  assert.equal(previewSlice.totalCount, 45);
  assert.equal(previewSlice.visibleCount, 8);
  assert.equal(previewSlice.hiddenCount, 37);
  assert.equal(previewSlice.isTruncated, true);
  assert.equal(previewSlice.isExpandedAll, false);
  assert.deepEqual(previewSlice.visible.map(x => x.id), [1, 2, 3, 4, 5, 6, 7, 8]);

  const fullSlice = sliceDisclosureItems(longList, true);
  assert.equal(fullSlice.totalCount, 45);
  assert.equal(fullSlice.visibleCount, 45);
  assert.equal(fullSlice.hiddenCount, 0);
  assert.equal(fullSlice.isTruncated, false);
  assert.equal(fullSlice.isExpandedAll, true);
  assert.equal(fullSlice.visible, longList);

  assert.equal(formatStepExpandLabel(37, 45), "展开其余 37 步（共 45 步）");
  assert.equal(formatStepCollapseLabel(8), "收起至前 8 步");
  assert.equal(formatStepExpandLabel(7, 15, "条"), "展开其余 7 条（共 15 条）");
});

test("ac1 默认折叠: 45 步工具调用与 RoleWorklogPanel 活跃/实时动态均只展示一行汇总，绝不铺开逐条卡片", () => {
  const traces45 = makeTraces(45);
  const doneHtml = harness.renderToolTrace(traces45);
  assert.match(doneHtml, /data-tool-trace-block="true"/);
  assert.match(doneHtml, /data-tool-trace-count="45"/);
  assert.match(doneHtml, /data-step-list-expanded="false"/);
  assert.match(doneHtml, /data-step-list-visible="0"/);
  assert.match(doneHtml, /aria-expanded="false"/);
  assert.match(doneHtml, /已执行 45 步工具/);
  assert.match(doneHtml, /总耗时 /);
  assert.doesNotMatch(doneHtml, /data-tool-step-id=/);
  assert.doesNotMatch(doneHtml, /data-tool-step-status=/);
  assert.doesNotMatch(doneHtml, /查看结果预览/);
  assert.doesNotMatch(doneHtml, /data-step-list-viewport="true"/);

  // Running trace also stays collapsed by default.
  const runningHtml = harness.renderToolTrace(makeTraces(41, { includeRunningLast: true }));
  assert.match(runningHtml, /data-tool-trace-state="running"/);
  assert.match(runningHtml, /data-step-list-expanded="false"/);
  assert.match(runningHtml, /共 41 步/);
  assert.doesNotMatch(runningHtml, /data-tool-step-id=/);
  assert.doesNotMatch(runningHtml, /查看结果预览/);

  // RoleWorklogPanel with isLive=true, hasRunningTrace=true and 42 orphanTraces stays collapsed.
  const liveTask = makeWorklogTask("t-live", makeTraces(41, { includeRunningLast: true }));
  const worklog: RoleWorklogModel = {
    roleId: ROLE_ID,
    tasks: [liveTask],
    activeTasks: [liveTask],
    pastTasks: [],
    orphanLiveStreams: [],
    orphanTraces: makeTraces(42, { includeRunningLast: true }),
    hasContent: true,
  };
  const worklogHtml = harness.renderRoleWorklog(worklog);
  const collapsedMatches = worklogHtml.match(/data-tool-trace-block="true"/g) ?? [];
  assert.equal(collapsedMatches.length, 2, "活跃任务轨迹与实时动态轨迹都应渲染汇总条");
  assert.doesNotMatch(worklogHtml, /data-step-list-expanded="true"/);
  assert.doesNotMatch(worklogHtml, /data-tool-step-id=/);
  assert.doesNotMatch(worklogHtml, /查看结果预览/);

  // Static audit: no production component passes defaultExpanded={true} or bare defaultExpanded to ToolTraceBlock/ControlledStepList,
  // and ControlledStepList/ToolTraceBlock have no useEffect that auto-opens when items grow dynamically.
  const componentsDir = join(consoleRoot, "src/components");
  for (const name of readdirSync(componentsDir)) {
    if (!name.endsWith(".tsx")) continue;
    const src = readFileSync(join(componentsDir, name), "utf8");
    assert.doesNotMatch(src, /<ToolTraceBlock[^>]*defaultExpanded/, `${name} must not pass defaultExpanded to ToolTraceBlock`);
    assert.doesNotMatch(src, /<ControlledStepList[^>]*defaultExpanded=\{\s*true\s*\}/, `${name} must not hardcode defaultExpanded={true}`);
  }
  const cslSrc = readFileSync(join(componentsDir, "ControlledStepList.tsx"), "utf8");
  assert.doesNotMatch(cslSrc, /useEffect/, "ControlledStepList must not auto-expand via useEffect when steps grow");
});

test("ac2 & ac3 展开受控与数据零丢失: 45 步展开默认仅显前 8 步，展开全部核对 45/45 步零丢失且脱敏，滚动与 L1 样式合规", () => {
  const traces45 = makeTraces(45, { includeSecrets: true });

  // Expanded initial window: strictly first 8 steps + toggle-all button.
  const previewHtml = harness.renderToolTrace(traces45, { defaultExpanded: true, defaultShowAll: false });
  assert.match(previewHtml, /data-step-list-expanded="true"/);
  assert.match(previewHtml, /data-step-list-visible="8"/);
  assert.match(previewHtml, /data-step-list-total="45"/);
  assert.match(previewHtml, /data-step-list-show-all="false"/);
  assert.match(previewHtml, /class="csl-list scroller tool-trace-list"/);
  assert.equal((previewHtml.match(/data-tool-step-id="/g) ?? []).length, 8);
  assert.match(previewHtml, /data-tool-step-id="call-sd-01"/);
  assert.match(previewHtml, /data-tool-step-id="call-sd-08"/);
  assert.doesNotMatch(previewHtml, /data-tool-step-id="call-sd-09"/);
  assert.match(previewHtml, /当前显示 8 \/ 45 步/);
  assert.match(previewHtml, /data-step-list-toggle-all="expand"/);
  assert.match(previewHtml, /展开其余 37 步（共 45 步）/);

  // Expanded all: every single one of 45 steps preserved with tool name, args, duration, status, preview toggle, and redaction.
  const fullHtml = harness.renderToolTrace(traces45, { defaultExpanded: true, defaultShowAll: true });
  assert.match(fullHtml, /data-step-list-visible="45"/);
  assert.match(fullHtml, /data-step-list-show-all="true"/);
  assert.equal((fullHtml.match(/data-tool-step-id="/g) ?? []).length, 45);
  assert.equal((fullHtml.match(/查看结果预览/g) ?? []).length, 45);
  assert.match(fullHtml, /当前显示 45 \/ 45 步/);
  assert.match(fullHtml, /data-step-list-toggle-all="collapse"/);
  assert.match(fullHtml, /收起至前 8 步/);

  for (const step of traces45) {
    assert.ok(fullHtml.includes(`data-tool-step-id="${step.callId}"`), `missing step ${step.callId}`);
    assert.ok(fullHtml.includes(`data-tool-step-status="${step.status}"`), `missing status for ${step.callId}`);
    assert.ok(fullHtml.includes(formatToolDisplayName(step.tool)), `missing tool label for ${step.callId}`);
    const sanitizedArgs = sanitizeTraceText(step.argsSummary, 110);
    assert.ok(
      fullHtml.includes(sanitizedArgs.replaceAll("\"", "&quot;")),
      `missing sanitized args for ${step.callId}`,
    );
    const dur = formatTraceDuration(step.durationMs);
    if (dur) assert.ok(fullHtml.includes(dur), `missing duration ${dur} for ${step.callId}`);
  }
  // Secret redaction check on step 2 args & preview.
  assert.ok(!fullHtml.includes(SYNTHETIC_TOKEN));
  assert.ok(!fullHtml.includes(SYNTHETIC_PEM_BODY));
  assert.match(fullHtml, /\[已脱敏\]/);
  assert.match(sanitizeTraceText(traces45[1]!.outputPreview, 1200), /^\[已脱敏\]\s*完成$/);

  // CSS scroll constraint, mobile cap, L1 single-layer hairline, and zero-reflow transition checks.
  const motionCss = readFileSync(join(consoleRoot, "src/styles/motion-and-trace.css"), "utf8");
  assert.match(motionCss, /\.csl-list\s*\{[^}]*max-height:\s*280px;[^}]*overflow-y:\s*auto;[^}]*overscroll-behavior:\s*contain;/s);
  assert.match(motionCss, /@media\s*\(max-width:\s*768px\)\s*\{[\s\S]*?\.csl-list\s*\{\s*max-height:\s*240px;\s*\}/);
  const stepRule = motionCss.match(/\.tool-trace-step\s*\{([^}]*)\}/)?.[1] ?? "";
  assert.doesNotMatch(stepRule, /border-radius|border:/, ".tool-trace-step must stay flat without nested card border box");
  assert.match(motionCss, /\.tool-trace-step\s*\+\s*\.tool-trace-step\s*\{\s*border-top:\s*1px solid var\(--border-hairline\);/);
  assert.doesNotMatch(motionCss, /transition:[^;]*(max-height|height|width|margin|padding|\ball\b)/);
});

test("ac4 全同族入口统一覆盖: DepartmentAgentDetail、RoutinesSection、RoleWorklogPanel 与 ClosedCardsHistoryDisclosure 均受控无丢数", () => {
  // 1. DepartmentAgentDetail: 「刚才做了哪几步」22 步 + 12 步工具轨迹
  const role = makeRole();
  const scene: SpecialistScene = {
    roleId: ROLE_ID,
    status: "working",
    statusLabel: "进行中",
    task: "验证步骤列表统一收敛",
    hasBrowser: false,
    takeover: "idle",
    steps: Array.from({ length: 22 }, (_, i) => `执行步骤详情 #${i + 1}`),
  };
  const agentDefault = harness.renderAgentDetail({ role, scene, toolTraces: makeTraces(12) });
  assert.match(agentDefault, /data-agent-steps="22"/);
  assert.match(agentDefault, /刚才做了哪几步（22 步）/);
  assert.doesNotMatch(agentDefault, /data-agent-step-index=/, "默认折叠不应渲染步骤明细");
  assert.doesNotMatch(agentDefault, /data-tool-step-id=/, "详情内工具轨迹默认也应折叠");

  const agentPreview = harness.renderAgentDetail({ role, scene, toolTraces: [], defaultStepsExpanded: true });
  assert.equal((agentPreview.match(/data-agent-step-index="/g) ?? []).length, 8);
  assert.match(agentPreview, /展开其余 14 步（共 22 步）/);
  assert.doesNotMatch(agentPreview, /执行步骤详情 #9/);

  const agentFull = harness.renderAgentDetail({
    role, scene, toolTraces: [], defaultStepsExpanded: true, defaultStepsShowAll: true,
  });
  assert.equal((agentFull.match(/data-agent-step-index="/g) ?? []).length, 22);
  assert.match(agentFull, /执行步骤详情 #22/);
  assert.match(agentFull, /收起至前 8 步/);

  // 2. RoutinesSection: 「最近运行记录」15 条，确认彻底去除原 .slice(0, 6) 截断，第 7~15 条零丢失
  const routineHistory: RoutineHistoryEntry[] = Array.from({ length: 15 }, (_, i) => ({
    runAt: 1_700_000_000_000 + i * 60_000,
    status: i % 4 === 3 ? "error" : "ok",
    messageId: null,
    detail: `定时巡检记录 #${i + 1}`,
  }));
  const routine: RoutineView = {
    id: "rt-1",
    name: "每日巡检",
    prompt: "巡检系统状态",
    enabled: true,
    schedule: { kind: "daily", hour: 9, minute: 0 },
    targetRoleId: ROLE_ID,
    notifyChannelId: null,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    lastRunAt: 1_700_000_840_000,
    nextRunAt: 1_700_086_400_000,
    lastStatus: "ok",
    history: routineHistory,
  };
  const routineDefault = harness.renderRoutines({ routines: [routine] });
  assert.match(routineDefault, /data-routine-history="rt-1"/);
  assert.match(routineDefault, /最近运行记录（15 条）/);
  assert.doesNotMatch(routineDefault, /data-routine-history-index=/);

  const routinePreview = harness.renderRoutines({ routines: [routine], defaultHistoryExpanded: true });
  assert.equal((routinePreview.match(/data-routine-history-index="/g) ?? []).length, 8);
  assert.match(routinePreview, /定时巡检记录 #7/, "第 7 条不得再被旧 .slice(0, 6) 截断");
  assert.match(routinePreview, /定时巡检记录 #8/);
  assert.doesNotMatch(routinePreview, /定时巡检记录 #9/);
  assert.match(routinePreview, /展开其余 7 条（共 15 条）/);

  const routineFull = harness.renderRoutines({
    routines: [routine], defaultHistoryExpanded: true, defaultHistoryShowAll: true,
  });
  assert.equal((routineFull.match(/data-routine-history-index="/g) ?? []).length, 15);
  for (let n = 7; n <= 15; n += 1) {
    assert.ok(routineFull.includes(`定时巡检记录 #${n}`), `第 ${n} 条历史记录丢失`);
  }
  assert.match(routineFull, /收起至前 8 条/);

  // 3. RoleWorklogPanel: 验收项与硬约束、子任务、执行汇报、审核、异常、过往任务全部受控
  const richActive = makeWorklogTask("t-rich", makeTraces(20), { rich: true });
  const richPast = Array.from({ length: 12 }, (_, i) => ({
    ...makeWorklogTask(`t-arch-${i + 1}`, []),
    isActive: false, isLive: false, state: "passed" as const, stateLabel: "已通过",
  }));
  const richWorklog: RoleWorklogModel = {
    roleId: ROLE_ID,
    tasks: [richActive, ...richPast],
    activeTasks: [richActive],
    pastTasks: richPast,
    orphanLiveStreams: [],
    orphanTraces: [],
    hasContent: true,
  };
  const richHtml = harness.renderRoleWorklog(richWorklog);
  assert.match(richHtml, /data-worklog-criteria-count="12"/);
  assert.doesNotMatch(richHtml, /验收项 1/, "验收项与硬约束默认折叠");
  assert.match(richHtml, /data-worklog-past-count="12"/);
  assert.doesNotMatch(richHtml, /t-arch-1/, "过往任务默认折叠");
  assert.match(richHtml, /展开其余 4 项（共 12 项）/, "子任务默认仅显前 8 项");
  assert.match(richHtml, /展开其余 3 轮（共 5 轮）/, "执行汇报默认仅显前 2 轮");
  assert.match(richHtml, /展开其余 3 条（共 11 条）/, "审核记录默认仅显前 8 条");
  assert.match(richHtml, /展开其余 2 条（共 10 条）/, "异常记录默认仅显前 8 条");

  // 4. ClosedCardsHistoryDisclosure: 14 条历史关闭卡走 BoundedStepItems + .csl-list 受控滚动
  const resolvedIncidents: FormattedIncident[] = Array.from({ length: 8 }, (_, i) => ({
    id: `inc-closed-${i + 1}` as IncidentId,
    missionId: MISSION_ID,
    taskId: `task-c-${i + 1}` as TaskId,
    taskTitle: `已关异常任务 ${i + 1}`,
    runId: RUN_ID,
    ownerRoleId: ROLE_ID,
    ownerRoleName: "前端专员",
    supervisorRoleId: null,
    handlerLabel: "系统自动关闭",
    kind: "timeout",
    kindLabel: "执行超时",
    severity: "warning",
    state: "resolved",
    stateLabel: "已解决",
    escalatedTo: null,
    escalationLabel: null,
    level: "normal",
    isActive: false,
    autoClosed: true,
    summaryText: `已关异常摘要 #${i + 1}`,
    resolutionNote: `任务已通过，自动关闭 #${i + 1}`,
    createdAt: 1_700_000_000_000 + i * 1000,
    updatedAt: 1_700_000_010_000 + i * 1000,
    resolvedAt: 1_700_000_010_000 + i * 1000,
  }));
  const closedApprovals: ClosedApprovalRecord[] = Array.from({ length: 6 }, (_, i) => ({
    id: `apr-closed-${i + 1}` as ApprovalId,
    missionId: MISSION_ID,
    missionTitle: "历史项目",
    taskId: `task-a-${i + 1}` as TaskId,
    taskTitle: `已关审批任务 ${i + 1}`,
    kind: "outbound",
    kindLabel: "对外操作审批",
    requesterLabel: "前端专员",
    action: `已关审批动作 #${i + 1}`,
    state: "cancelled",
    stateLabel: "已取消",
    autoClosed: true,
    reasonText: `任务已取消，自动关闭 #${i + 1}`,
    closedAt: 1_700_000_020_000 + i * 1000,
    expiresAt: 1_700_000_090_000 + i * 1000,
  }));
  const closedPreview = harness.renderClosedCards({ resolvedIncidents, closedApprovals });
  assert.match(closedPreview, /class="csl-list scroller closed-history-list"/);
  assert.match(closedPreview, /data-step-list-visible="8"/);
  assert.match(closedPreview, /data-step-list-total="14"/);
  assert.match(closedPreview, /展开其余 6 条（共 14 条）/);

  const closedFull = harness.renderClosedCards({ resolvedIncidents, closedApprovals, defaultShowAll: true });
  assert.match(closedFull, /data-step-list-visible="14"/);
  assert.match(closedFull, /收起至前 8 条/);
  assert.match(closedFull, /已关异常摘要 #8/);
  assert.match(closedFull, /已关审批动作 #6/);
});
