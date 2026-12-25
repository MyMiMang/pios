import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import type { RoleId, RunId, SegmentId, StageCard, StageCardFrame, UtcMillis } from "@pios/contracts";
import { createDemoStageCards } from "../apps/console/src/api/demo-stage-cards.ts";
import {
  buildDemoPrototypeDoc, comparisonToMarkdown, evaluateStageFormula, formatInteractiveSubmission,
} from "../apps/console/src/api/stage-card-formula.ts";
import {
  createInitialStageState, makeCustomStageTab, openOrFocusStageTab,
  pruneCustomStageTabs, syncCustomStageTabTitles,
} from "../apps/console/src/api/stage-tabs.ts";
import type { StreamDraft } from "../apps/console/src/api/types.ts";
import { applyDraftStreamFrame } from "../apps/console/src/state/useHostLiveSync.ts";

interface CssMotionGuardModule {
  readonly scanCssMotionViolations: (
    cssText: string,
    file?: string,
  ) => readonly { readonly line: number; readonly property: string }[];
}

const guardModuleUrl = new URL("../scripts/css-motion-guard.mjs", import.meta.url).href;
const { scanCssMotionViolations } = (await import(guardModuleUrl)) as CssMotionGuardModule;

interface Wave2HarnessApi {
  readonly renderCardTab: (card: StageCard | null, isDemo?: boolean, theme?: "dark" | "light") => string;
  readonly renderFilesList: (cards: readonly StageCard[]) => string;
}

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const consoleRoot = join(repoRoot, "apps/console");
const virtualId = "\0console-wave2-stage-cards-harness.tsx";

const harnessSource = `
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { StageCustomCardTab } from "/src/components/StageCustomCardTab.tsx";
import { StageFilesList } from "/src/components/StageFilesList.tsx";

const noop = () => {};
const noopAsync = async () => true;

export const renderCardTab = (card, isDemo = true, theme = "dark") =>
  renderToStaticMarkup(createElement(StageCustomCardTab, {
    card,
    isDemo,
    resolvedTheme: theme,
    onSendFeedback: noopAsync,
    onRequestSandbox: async () => null,
    onRemoveCard: noopAsync,
  }));

export const renderFilesList = (stageCards) =>
  renderToStaticMarkup(createElement(StageFilesList, {
    stageCards,
    artifacts: [],
    importedFiles: [],
    onOpenCustomCard: noop,
    onRemoveStageCard: noopAsync,
    onOpenArtifactSplit: noop,
    onOpenImportSplit: noop,
    onOpenAllFiles: noop,
  }));
`;

let server: ViteDevServer;
let api: Wave2HarnessApi;

before(async () => {
  server = await createServer({
    root: consoleRoot, logLevel: "error", server: { middlewareMode: true, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true },
    plugins: [{
      name: "console-wave2-stage-cards-harness",
      resolveId(id) { return id === virtualId ? virtualId : null; },
      load(id) { return id === virtualId ? harnessSource : null; },
    }],
  });
  api = (await server.ssrLoadModule(virtualId)) as Wave2HarnessApi;
});
after(async () => { await server?.close(); });

test("1. evaluateStageFormula 支持标准四则、优先级、括号、一元符号、6 个内置函数并安全拦截非法表达式", () => {
  assert.equal(evaluateStageFormula("2 + 3 * 4", {}), 14);
  assert.equal(evaluateStageFormula("(2 + 3) * 4", {}), 20);
  assert.equal(evaluateStageFormula("-a + +5", { a: 3 }), 2);
  assert.equal(evaluateStageFormula("17 % 5", {}), 2);
  assert.equal(evaluateStageFormula("min(10, a, 7)", { a: 3 }), 3);
  assert.equal(evaluateStageFormula("max(2, b, 4)", { b: 9 }), 9);
  assert.equal(evaluateStageFormula("round(2.6)", {}), 3);
  assert.equal(evaluateStageFormula("floor(2.9)", {}), 2);
  assert.equal(evaluateStageFormula("ceil(2.1)", {}), 3);
  assert.equal(evaluateStageFormula("abs(-12.5)", {}), 12.5);
  assert.equal(
    evaluateStageFormula("round(budget_hours * 60 / max(1, concurrency))", { budget_hours: 6, concurrency: 3 }),
    120,
  );

  // Division / modulo by zero & missing vars -> null
  assert.equal(evaluateStageFormula("10 / 0", {}), null);
  assert.equal(evaluateStageFormula("10 % 0", {}), null);
  assert.equal(evaluateStageFormula("10 / (x - x)", { x: 4 }), null);
  assert.equal(evaluateStageFormula("unknown_var + 1", { a: 1 }), null);

  // Rejects property access, unsafe identifiers, unknown functions, extra tokens
  assert.equal(evaluateStageFormula("a.b + 1", { a: 1 }), null);
  assert.equal(evaluateStageFormula("Math.max(1, 2)", {}), null);
  assert.equal(evaluateStageFormula("alert(1)", {}), null);
  assert.equal(evaluateStageFormula("constructor", {}), null);
  assert.equal(evaluateStageFormula("__proto__", {}), null);
  assert.equal(evaluateStageFormula("round(1, 2)", {}), null);
  assert.equal(evaluateStageFormula("", {}), null);
  assert.equal(evaluateStageFormula("1 + 2 )", {}), null);
});

test("2. comparisonToMarkdown 与 formatInteractiveSubmission 输出清晰中文与结构化结果", () => {
  const cards = createDemoStageCards();
  const cmp = cards.find(c => c.kind === "comparison");
  const inter = cards.find(c => c.kind === "interactive");
  assert.ok(cmp && cmp.kind === "comparison");
  assert.ok(inter && inter.kind === "interactive");

  const md = comparisonToMarkdown(cmp);
  assert.match(md, /\| 对比项 \| 方案 A · 深度推理（推荐）/);
  assert.match(md, /\| :--- \| ---: \| ---: \| ---: \|/);
  assert.match(md, /94\.2%（多文件联动稳定）/);
  assert.match(md, /> 结论：/);

  const summary = formatInteractiveSubmission(
    inter,
    { canary_on: true, rollout_pace: "2", concurrency: 3, budget_hours: 6, release_gates: ["g_tests", "g_bundle"] },
    [{ id: "est_min", label: "预计验证耗时", formatted: "120 分钟" }],
  );
  assert.match(summary, /先走灰度放量：开启/);
  assert.match(summary, /放量节奏：稳健/);
  assert.match(summary, /并行验证通道：3 路/);
  assert.match(summary, /总工作量估算：6 小时/);
  assert.match(summary, /上线前必核项：2\/3（核心回归测试全绿、前端主包体积达标）/);
  assert.match(summary, /预计验证耗时 120 分钟/);
});

test("3. StageCustomCardTab 真实渲染 4 类 Demo 视图并严格遵守无障碍、SVG 图表、5 控件与沙箱隔离规范", () => {
  const cards = createDemoStageCards();
  assert.equal(cards.length, 4);

  const cmp = cards.find(c => c.kind === "comparison")!;
  const cmpHtml = api.renderCardTab(cmp);
  assert.match(cmpHtml, /data-stage-custom-card="demo-compare-models"/);
  assert.match(cmpHtml, /data-stage-card-kind="comparison"/);
  assert.match(cmpHtml, /data-stage-comparison-table="true"/);
  assert.match(cmpHtml, /role="region"[^>]*tabindex="0"/);
  assert.match(cmpHtml, /<caption[^>]*class="sr-only"/);
  assert.match(cmpHtml, /aria-description="可排序"/);
  assert.doesNotMatch(cmpHtml, /aria-sort=/, "unsorted columns must not set aria-sort");
  assert.match(cmpHtml, /data-stage-copy-table="true"/);
  assert.match(cmpHtml, /data-stage-verdict="true"/);
  assert.match(cmpHtml, /data-stage-diff-toggle="true"/);

  // Scattered duplicate groups merge stably into a single group header
  const scatteredCmp: StageCard = {
    ...cmp,
    id: "cmp-scattered",
    spec: {
      columns: [{ key: "a", label: "甲" }, { key: "b", label: "乙" }],
      rows: [
        { id: "r1", label: "项一", group: "安全", cells: { a: "通过", b: "通过" } },
        { id: "r2", label: "项二", group: "效率", cells: { a: "快", b: "中" } },
        { id: "r3", label: "项三", group: "安全", cells: { a: "强", b: "弱" } },
      ],
    },
  };
  const scatteredHtml = api.renderCardTab(scatteredCmp);
  const safetyHeaderCount = (scatteredHtml.match(/<tr class="stg-group-row"><th[^>]*>安全<\/th><\/tr>/g) ?? []).length;
  assert.equal(safetyHeaderCount, 1, "non-adjacent rows sharing a group must merge under one group header");

  const chart = cards.find(c => c.kind === "chart")!;
  const chartHtml = api.renderCardTab(chart);
  assert.match(chartHtml, /data-stage-chart="bar"/);
  assert.match(chartHtml, /data-stage-chart-metrics="true"/);
  assert.match(chartHtml, /<svg[^>]*viewBox="0 0 560 220"[^>]*role="img"/);
  assert.match(chartHtml, /data-stage-chart-table-tab="true"/);
  assert.match(chartHtml, /数据明细/);

  // Also verify line (with null gap), donut, and metric variants
  const now = 1_766_620_800_000 as UtcMillis;
  const baseMeta = {
    segmentId: "seg-1" as SegmentId, missionId: null, messageId: null,
    roleId: "role-gm" as RoleId, roleTitle: "派司", revision: 1,
    createdAt: now, updatedAt: now, focus: false,
  };
  const lineHtml = api.renderCardTab({
    ...baseMeta, id: "c-line", kind: "chart", title: "趋势折线",
    spec: { chartType: "line", categories: ["一", "二", "三", "四"], series: [{ id: "s1", label: "耗时", values: [10, null, 15, 12] }] },
  });
  assert.match(lineHtml, /data-stage-chart="line"/);
  assert.match(lineHtml, /<path /);

  const donutHtml = api.renderCardTab({
    ...baseMeta, id: "c-donut", kind: "chart", title: "占比环图",
    spec: { chartType: "donut", categories: ["研发", "测试"], series: [{ id: "s1", label: "占比", values: [60, 40] }] },
  });
  assert.match(donutHtml, /data-stage-chart="donut"/);
  assert.match(donutHtml, /60\.0%/);

  const metricHtml = api.renderCardTab({
    ...baseMeta, id: "c-metric", kind: "chart", title: "核心指标",
    spec: { chartType: "metric", metrics: [{ label: "在线率", value: "99.9%", tone: "good" }] },
  });
  assert.match(metricHtml, /data-stage-chart="metric"/);
  assert.match(metricHtml, /99\.9%/);

  const inter = cards.find(c => c.kind === "interactive")!;
  const interHtml = api.renderCardTab(inter);
  for (const kind of ["toggle", "segment", "slider", "number", "checklist"]) {
    assert.match(interHtml, new RegExp(`data-stage-control="${kind}"`), `missing interactive control: ${kind}`);
  }
  assert.doesNotMatch(interHtml, /<select[\s>]/i);
  assert.match(interHtml, /120 分钟/);
  assert.match(interHtml, /90 分/);
  assert.match(interHtml, /把发布方案发给对话/);

  const proto = cards.find(c => c.kind === "prototype")!;
  assert.equal(proto.kind, "prototype");
  const protoHtml = api.renderCardTab(proto, true, "light");
  assert.match(protoHtml, /data-stage-prototype="true"/);
  assert.match(protoHtml, /<iframe[^>]*sandbox="allow-scripts"/);
  assert.match(protoHtml, /referrerPolicy="no-referrer"|referrerpolicy="no-referrer"/);
  assert.doesNotMatch(protoHtml, /allow-same-origin|allow-top-navigation|allow-popups|allow-forms/);
  const demoDoc = buildDemoPrototypeDoc(proto, "light");
  assert.match(demoDoc, /data-theme="light"/);
  assert.match(demoDoc, /pios:stage:theme/);
  assert.match(demoDoc, /piosStage/);
});

test("4. StageFilesList 展示「工作台视图」入口列表并在空列表时自动隐藏", () => {
  const cards = createDemoStageCards();
  const html = api.renderFilesList(cards);
  assert.match(html, /data-stage-cards-list="true"/);
  assert.match(html, /工作台视图（4）/);
  for (const c of cards) {
    assert.match(html, new RegExp(`data-stage-card-item="${c.id}"`));
  }
  assert.match(html, /对比表/);
  assert.match(html, /数据图表/);
  assert.match(html, /交互推演/);
  assert.match(html, /界面原型/);

  const emptyHtml = api.renderFilesList([]);
  assert.doesNotMatch(emptyHtml, /data-stage-cards-list="true"/);
});

test("5. stage.card 实时流帧不污染聊天草稿，且 stage-tabs 自定义标签支持标题同步与删除清理", () => {
  const cards = createDemoStageCards();
  const drafts = new Map<string, StreamDraft>();
  const stageFrame: StageCardFrame = {
    seq: 42,
    kind: "stage.card",
    card: cards[0]!,
    runId: "run-1" as RunId,
    attempt: 1,
    missionId: null,
    messageId: null,
    segmentId: "seg-1" as SegmentId,
    text: "",
  };
  assert.equal(applyDraftStreamFrame(drafts, stageFrame), null);
  assert.equal(drafts.size, 0);

  const liveSyncSrc = readFileSync(join(consoleRoot, "src/state/useHostLiveSync.ts"), "utf8");
  assert.match(liveSyncSrc, /if \(frame\.kind === "stage\.card"\)\s*\{\s*stageCardRef\.current\?\.\(frame\);\s*continue;\s*\}/);

  let st = createInitialStageState(420);
  st = openOrFocusStageTab(st, makeCustomStageTab("demo-compare-models", "旧标题"));
  st = syncCustomStageTabTitles(st, [{ id: "demo-compare-models", title: "新标题" }]);
  assert.equal(st.dynamicTabs[0]?.title, "新标题");
  st = pruneCustomStageTabs(st, new Set());
  assert.equal(st.dynamicTabs.length, 0);
  assert.equal(st.activeId, "scene");
});

test("6. Wave 2 静态守卫：单文件 <= 600 行、零原生 <select>、零危险注入属性、零违禁 CSS 动画", () => {
  const forbiddenHtmlAttr = new RegExp("dangerously" + "SetInner" + "HTML");
  const wave2Files = [
    "src/api/stage-cards-client.ts",
    "src/api/stage-card-formula.ts",
    "src/api/demo-stage-cards.ts",
    "src/api/stage-tabs.ts",
    "src/api/client.ts",
    "src/api/demo-transport.ts",
    "src/state/useStageCards.ts",
    "src/state/useHostLiveSync.ts",
    "src/state/useConsoleApp.ts",
    "src/state/useOrcaWorkbenchLayout.ts",
    "src/App.tsx",
    "src/components/OrcaInspector.tsx",
    "src/components/StageFilesList.tsx",
    "src/components/StageCustomCardTab.tsx",
    "src/components/StageComparisonView.tsx",
    "src/components/StageChartSvg.tsx",
    "src/components/StageChartView.tsx",
    "src/components/StageInteractiveView.tsx",
    "src/components/StagePrototypeView.tsx",
    "src/styles/orca-stage-cards.css",
  ];
  for (const rel of wave2Files) {
    const src = readFileSync(join(consoleRoot, rel), "utf8");
    const lines = (src.endsWith("\n") ? src.slice(0, -1) : src).split("\n");
    assert.ok(lines.length <= 600, `${rel} exceeds 600 lines (${lines.length})`);
    assert.ok(!lines.some(l => /[ \t]$/.test(l)), `${rel} has trailing whitespace`);
    assert.doesNotMatch(src, forbiddenHtmlAttr, `${rel} contains forbidden HTML injection attribute`);
    if (rel.endsWith(".tsx")) {
      assert.doesNotMatch(src, /<select[\s>]/i, `${rel} uses native <select>`);
    }
    if (rel.endsWith(".css")) {
      assert.deepEqual(scanCssMotionViolations(src, rel), [], `${rel} has forbidden CSS layout-reflow motion`);
    }
  }
  const protoSrc = readFileSync(join(consoleRoot, "src/components/StagePrototypeView.tsx"), "utf8");
  assert.doesNotMatch(protoSrc, /allow-same-origin|allow-top-navigation|allow-popups|allow-forms/);
  assert.match(protoSrc, /let cancelled = false;[\s\S]*return \(\) => \{ cancelled = true; \};/);
  assert.match(protoSrc, /forceRefreshRef\.current = true/);
  const customTabSrc = readFileSync(join(consoleRoot, "src/components/StageCustomCardTab.tsx"), "utf8");
  assert.match(customTabSrc, /setFeedback\(""\);\s*setDraftHint\(null\);\s*setCopiedTable\(false\);/);
  const stageCardsCss = readFileSync(join(consoleRoot, "src/styles/orca-stage-cards.css"), "utf8");
  assert.match(stageCardsCss, /\.stg-seg-wrap\s*\{[^}]*width:\s*fit-content/);
  const formulaSrc = readFileSync(join(consoleRoot, "src/api/stage-card-formula.ts"), "utf8");
  assert.doesNotMatch(formulaSrc, /\beval\s*\(|new\s+Function\b/);
});
