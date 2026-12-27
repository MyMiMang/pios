import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import type {
  FullAccessState, Id, InboxMessage, MessageId, ModelPick, Run, RunId,
} from "@pios/contracts";
import { CHANNEL_CATALOG, type ChannelOption } from "../apps/console/src/api/catalog.ts";
import {
  buildRunDiagnosticSummary, formatRunFailureText,
} from "../apps/console/src/api/chat-format.ts";
import { emptyHostSnapshot, projectHostSnapshot } from "../apps/console/src/api/host-projection.ts";
import { parseMarkdownBlocks } from "../apps/console/src/api/markdown-parse.ts";
import { COVER_TEXT, GUARD_TEXT } from "../apps/console/src/api/permissions-format.ts";
import {
  buildProvisionDraftFromTeamPlan, parseTeamPlanBlock,
} from "../apps/console/src/api/team-plan-card.ts";
import { formatEngineCapabilityText } from "../apps/console/src/api/tools-admin-format.ts";

interface LiveOverhaulHarnessApi {
  readonly renderMarkdown: (
    text: string,
    opts?: {
      readonly withTeamPlanHandler?: boolean;
      readonly channels?: readonly ChannelOption[];
      readonly fallbackModel?: ModelPick;
    },
  ) => string;
  readonly renderErrorBubble: (props: {
    readonly text: string;
    readonly failureKey?: string | undefined;
    readonly gmModelLabel?: string | undefined;
    readonly time?: string | undefined;
  }) => string;
  readonly renderFullAccessCard: (state: FullAccessState) => string;
}

const consoleRoot = fileURLToPath(new URL("../apps/console", import.meta.url));
const virtualId = "\0console-live-overhaul-harness.tsx";

const harnessSource = `
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ChatErrorBubble } from "/src/components/ChatCards.tsx";
import { MarkdownText } from "/src/components/MarkdownText.tsx";
import { SettingsFullAccessCard } from "/src/components/SettingsFullAccessCard.tsx";

export const renderMarkdown = (text, opts = {}) =>
  renderToStaticMarkup(createElement(MarkdownText, {
    text,
    onOpenTeamPlan: opts.withTeamPlanHandler ? () => {} : undefined,
    teamPlanChannels: opts.channels,
    teamPlanFallbackModel: opts.fallbackModel,
  }));

export const renderErrorBubble = (props) =>
  renderToStaticMarkup(createElement(ChatErrorBubble, props));

export const renderFullAccessCard = (state) =>
  renderToStaticMarkup(createElement(SettingsFullAccessCard, {
    actions: {
      full: state,
      busy: false,
      reading: false,
      unconfirmed: false,
      error: null,
      refresh: async () => {},
      setFull: async () => false,
    },
  }));
`;

let server: ViteDevServer;
let harness: LiveOverhaulHarnessApi;

before(async () => {
  server = await createServer({
    root: consoleRoot,
    logLevel: "error",
    server: { middlewareMode: true, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true },
    plugins: [{
      name: "console-live-overhaul-harness",
      resolveId(id) {
        return id === virtualId ? virtualId : null;
      },
      load(id) {
        return id === virtualId ? harnessSource : null;
      },
    }],
  });
  harness = (await server.ssrLoadModule(virtualId)) as LiveOverhaulHarnessApi;
});

after(async () => {
  await server?.close();
});

const SAMPLE_CHANNELS: readonly ChannelOption[] = [
  {
    id: "antigravity",
    name: "Antigravity",
    note: "",
    models: [
      {
        id: "claude-opus-4-6-thinking",
        name: "Claude Opus 4.6 Thinking",
        shortName: "Claude Opus",
        desc: "旗舰推理模型",
        thinkingLevels: ["low", "medium", "high"],
        defaultThinking: "medium",
        supportsFast: false,
        supportsImageInput: true,
      },
      {
        id: "gemini-3-flash",
        name: "Gemini 3 Flash",
        shortName: "Gemini Flash",
        desc: "轻量快捷模型",
        thinkingLevels: ["low", "medium", "high"],
        defaultThinking: "low",
        supportsFast: false,
        supportsImageInput: true,
      },
    ],
  },
];

const FALLBACK_MODEL: ModelPick = {
  provider: "antigravity",
  model: "claude-opus-4-6-thinking",
  thinking: "medium",
  fast: false,
};

test("P0-1: formatRunFailureText maps CLI and tool failure keys without generic fallback", () => {
  const genericFallback = formatRunFailureText("nonexistent_unknown_code");
  const expectedKeys: readonly [string, RegExp][] = [
    ["cli_timeout", /本地模型工具.*超时/],
    ["cli_closed", /意外退出或重启/],
    ["cli_failed", /意外退出或重启/],
    ["cli_request_rejected", /拒绝了本次请求/],
    ["domain.bad_request", /工具调用参数未通过校验/],
    ["tool_denied", /未授权的工具.*安全策略拦截/],
  ];

  for (const [key, pattern] of expectedKeys) {
    const text = formatRunFailureText(key);
    assert.notEqual(text, genericFallback, `${key} should not fall back to generic message`);
    assert.match(text, pattern);
  }
});

test("P0-1: buildRunDiagnosticSummary sanitizes paths and tokens while preserving stage/code", () => {
  const clean = buildRunDiagnosticSummary({
    failureKey: "cli_timeout",
    modelLabel: "Claude Opus (极高思考)",
    time: "14:25",
    runId: "run_01abc998877",
  });
  assert.equal(clean.stage, "本地模型工具执行");
  assert.equal(clean.code, "cli_timeout");
  assert.match(clean.copyText, /阶段：本地模型工具执行/);
  assert.match(clean.copyText, /失败代码：cli_timeout/);
  assert.match(clean.copyText, /模型：Claude Opus/);
  assert.match(clean.copyText, /时间：14:25/);
  assert.match(clean.copyText, /记录：run_01abc998877/);

  const leaked = buildRunDiagnosticSummary({
    failureKey: "/Users/alice/.ssh/id_rsa",
    modelLabel: "OpenAI Bearer sk-live1234567890abcdef /Users/alice/work/secret",
    time: "token=secret_abc123",
    runId: "sk-live1234567890abcdef",
  });
  assert.equal(leaked.code, "unknown");
  assert.doesNotMatch(leaked.copyText, /\/Users\/alice/);
  assert.doesNotMatch(leaked.copyText, /sk-live1234567890/);
  assert.doesNotMatch(leaked.copyText, /secret_abc123/);
  assert.doesNotMatch(leaked.copyText, /id_rsa/);
});

test("P0-1: host projection attaches failureKey + diagnosticSummary and ChatErrorBubble renders diagnostics", () => {
  const base = emptyHostSnapshot();
  const msgId = "msg-err-1" as MessageId;
  const runId = "run-err-1" as RunId;
  const failedRun: Run = {
    id: runId,
    target: { kind: "chat", messageId: msgId },
    targetRev: 1,
    missionId: null,
    missionEpoch: null,
    roleId: base.executive.id,
    roleVersionId: base.executive.profileHead,
    attempt: 1,
    execSessionId: "sess-1" as Id<"session">,
    workspace: "ws-1" as Id<"workspace">,
    modelSnapshot: FALLBACK_MODEL,
    state: "failed",
    checkpoint: null,
    pendingUnknownEffects: [],
    reconciliation: null,
    failureKey: "domain.bad_request",
    consecutiveFailures: 1,
    createdAt: Date.now(),
  };

  const userMessage: InboxMessage = {
    id: msgId,
    clientId: "cli-1",
    requestHash: "hash-cli-1",
    segmentId: base.company.segmentId,
    ephemeral: false,
    replyToId: null,
    targetMissionId: null,
    targetEpoch: null,
    executiveRoleVersionId: base.executive.profileHead,
    executiveModelSnapshot: FALLBACK_MODEL,
    content: "帮我查一下配置",
    attachments: [],
    createdAt: Date.now(),
  };

  const proj = projectHostSnapshot({
    initialized: true,
    snapshot: {
      ...base,
      messages: [userMessage],
    },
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
    messageResults: {
      [msgId]: {
        runs: [failedRun],
        outputs: [],
      },
    },
  });

  const errItem = proj.chat.find(item => item.isError);
  assert.ok(errItem, "projected chat should include error item");
  assert.equal(errItem.failureKey, "domain.bad_request");
  assert.equal(errItem.diagnosticSummary?.stage, "工具调用校验");
  assert.equal(errItem.diagnosticSummary?.code, "domain.bad_request");

  const html = harness.renderErrorBubble({
    text: errItem.text,
    failureKey: errItem.failureKey,
    gmModelLabel: errItem.gmModelLabel,
    time: errItem.time,
  });
  assert.match(html, /工具调用参数未通过校验/);
  assert.match(html, /<details class="err-diag-fold">/);
  assert.match(html, /查看诊断详情/);
  assert.match(html, /工具调用校验/);
  assert.match(html, /domain\.bad_request/);
  assert.match(html, /复制诊断/);
  assert.doesNotMatch(html, /dangerouslySetInnerHTML/);
});

test("P2-1 #1: ordered lists keep continuous numbering across 1/2/3/0-space nested sub-lists, blank lines, and resumed start", () => {
  const nestedMd = [
    "1. 第一步：准备环境",
    " - 检查单空格子项",
    "  - 检查双空格子项",
    "   - 检查三空格子项",
    "",
    "2. 第二步：核对清单",
    "- 紧贴零缩进子项 A",
    "- 紧贴零缩进子项 B",
    "",
    "3. 第三步：收尾验证",
  ].join("\n");

  const blocks = parseMarkdownBlocks(nestedMd);
  assert.equal(blocks.length, 1, "ordered list with nested bullets and single blank lines must stay one list block");
  const list = blocks[0]!;
  assert.equal(list.kind, "list");
  assert.equal(list.ordered, true);
  assert.equal(list.start, 1);
  assert.equal(list.items.length, 3);
  assert.deepEqual(list.items[0]!.children, ["检查单空格子项", "检查双空格子项", "检查三空格子项"]);
  assert.deepEqual(list.items[1]!.children, ["紧贴零缩进子项 A", "紧贴零缩进子项 B"]);

  const nestedHtml = harness.renderMarkdown(nestedMd);
  const olCount = (nestedHtml.match(/<ol\b/g) ?? []).length;
  assert.equal(olCount, 1, "nested unordered sub-lists must not split outer <ol>");
  assert.match(nestedHtml, /<ul class="md-ul">/);

  const resumedMd = [
    "1. 前置步骤 A",
    "2. 前置步骤 B",
    "",
    "中间穿插一段补充说明文字。",
    "",
    "3. 续号步骤 C",
    "4. 续号步骤 D",
  ].join("\n");

  const resumedBlocks = parseMarkdownBlocks(resumedMd);
  assert.equal(resumedBlocks.length, 3);
  assert.equal(resumedBlocks[2]!.kind, "list");
  if (resumedBlocks[2]!.kind === "list") {
    assert.equal(resumedBlocks[2]!.ordered, true);
    assert.equal(resumedBlocks[2]!.start, 3);
  }
  const resumedHtml = harness.renderMarkdown(resumedMd);
  assert.match(resumedHtml, /<ol start="3" class="md-ol">/);

  const separateUlMd = [
    "1. 先看重点",
    "2. 再做决策",
    "",
    "- 独立备注一",
    "- 独立备注二",
  ].join("\n");
  const sepBlocks = parseMarkdownBlocks(separateUlMd);
  assert.equal(sepBlocks.length, 2, "separate unordered list after blank line should remain a distinct block");
  assert.equal(sepBlocks[0]!.kind, "list");
  assert.equal(sepBlocks[1]!.kind, "list");
  if (sepBlocks[1]!.kind === "list") {
    assert.equal(sepBlocks[1]!.ordered, false);
  }
});

test("P2-1 #2: pios-team-plan parses into TeamProvisionDraft, renders inline card, and falls back safely on invalid JSON", () => {
  const validPlanJson = JSON.stringify({
    name: "产品增长内容组",
    charter: "负责竞品追踪、案例调研与传播文章撰写",
    head: {
      title: "内容统筹组长",
      responsibilities: ["制定每周选题排期", "把关逻辑与最终稿件品质"],
    },
    members: [
      { title: "深度架构分析师", responsibilities: "拆解技术卖点与竞品差异", effort: "deep" },
      { title: "行业资料研究员", responsibilities: "收集一手数据与案例来源", effort: "balanced" },
      { title: "中文润色校对员", responsibilities: "改为大白话并排查错别字", effort: "light" },
    ],
  });

  const parsed = parseTeamPlanBlock(validPlanJson);
  assert.ok(parsed, "valid pios-team-plan JSON should parse");
  assert.equal(parsed.name, "产品增长内容组");
  assert.equal(parsed.members.length, 3);

  const draft = buildProvisionDraftFromTeamPlan(parsed, SAMPLE_CHANNELS, FALLBACK_MODEL);
  assert.equal(draft.deptName, "产品增长内容组");
  assert.equal(draft.headTitle, "内容统筹组长");
  assert.equal(draft.headModelRoute.thinking, "high");
  assert.equal(draft.headModelRoute.fast, false);
  assert.equal(draft.members[0]!.modelRoute.thinking, "high");
  assert.equal(draft.members[1]!.modelRoute.thinking, "medium");
  assert.equal(draft.members[2]!.modelRoute.thinking, "low");
  assert.equal(draft.members[2]!.modelRoute.model, "gemini-3-flash");
  assert.ok(draft.members.every(m => m.modelRoute.fast === false));

  const markdownWithPlan = `我帮你拟了一套常设小组方案：\n\n\`\`\`pios-team-plan\n${validPlanJson}\n\`\`\``;
  const cardHtml = harness.renderMarkdown(markdownWithPlan, {
    withTeamPlanHandler: true,
    channels: SAMPLE_CHANNELS,
    fallbackModel: FALLBACK_MODEL,
  });
  assert.match(cardHtml, /data-team-plan-card="产品增长内容组"/);
  assert.match(cardHtml, /常设小组规划建议/);
  assert.match(cardHtml, /内容统筹组长/);
  assert.match(cardHtml, /深度思考/);
  assert.match(cardHtml, /轻量省额/);
  assert.match(cardHtml, /打开预配卡并创建小组/);
  assert.doesNotMatch(cardHtml, /<select\b/i);
  assert.doesNotMatch(cardHtml, /dangerouslySetInnerHTML/);

  // Malformed JSON and missing required fields must safely fall back to normal code block
  assert.equal(parseTeamPlanBlock("{ broken json"), null);
  assert.equal(parseTeamPlanBlock(JSON.stringify({ name: "缺组长与职责" })), null);
  const brokenMd = "```pios-team-plan\n{ broken json\n```";
  const fallbackHtml = harness.renderMarkdown(brokenMd, {
    withTeamPlanHandler: true,
    channels: CHANNEL_CATALOG,
    fallbackModel: FALLBACK_MODEL,
  });
  assert.doesNotMatch(fallbackHtml, /data-team-plan-card/);
  assert.match(fallbackHtml, /class="md-code-block"/);
  assert.match(fallbackHtml, /pios-team-plan/);
});

test("P0-2: Full Access copy accurately covers local projects, Git/SSH, host apps, and hard guards", () => {
  assert.match(COVER_TEXT.toolApprovals.help, /本机任意项目与目录/);
  assert.match(COVER_TEXT.toolApprovals.help, /只读查看本机其他软件目录与数据库/);
  assert.match(COVER_TEXT.toolApprovals.help, /Git\/SSH/);
  assert.match(GUARD_TEXT.secure_input.name, /密码框.*锁屏/);
  assert.match(GUARD_TEXT.credentials.name, /明文密钥/);
  assert.match(GUARD_TEXT.app_isolation.name, /软件自身核心数据/);
  assert.match(GUARD_TEXT.app_isolation.name, /活跃库防写/);
  assert.match(GUARD_TEXT.app_isolation.help, /只读查看其他软件目录与数据库/);
  assert.match(GUARD_TEXT.app_isolation.help, /严禁直接改写运行中软件的活跃数据库/);

  const hostCap = formatEngineCapabilityText("hostControl", { available: true, detail: "", reason: null });
  assert.match(hostCap.detail, /完全权限.*操作本机应用/);

  const faHtml = harness.renderFullAccessCard({
    enabled: true,
    rev: 2,
    changedAt: Date.now(),
    covers: ["builtinBrowser", "assistantDesktop", "hostControl", "toolApprovals", "computerApprovals", "orgApprovals"],
    stillAsks: ["outbound", "question"],
    guards: ["secure_input", "credentials", "app_isolation", "captcha_login"],
    unavailable: [],
  });
  assert.match(faHtml, /可直接读写本机任意项目与目录/);
  assert.match(faHtml, /只读查看本机其他软件目录与数据库/);
  assert.match(faHtml, /复用本机 Git\/SSH 登录态/);
  assert.match(faHtml, /操作本机应用/);
  assert.match(faHtml, /锁屏与密码框/);
  assert.match(faHtml, /明文密钥/);
  assert.match(faHtml, /软件自身核心数据/);
  assert.match(faHtml, /软件自身核心数据与运行中数据库防写/);
  assert.match(faHtml, /软件自身核心数据与活跃库防写红线/);

  const toolsPanelSrc = readFileSync(
    fileURLToPath(new URL("../apps/console/src/components/SettingsToolsPanel.tsx", import.meta.url)),
    "utf8",
  );
  assert.match(toolsPanelSrc, /只读查看本机其他软件目录与数据库/);
  assert.match(toolsPanelSrc, /软件自身核心数据与运行中数据库防写/);
});
