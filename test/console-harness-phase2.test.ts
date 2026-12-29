import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import type { ChatApprovalCard, RoleId, RunId } from "@pios/contracts";
import { formatPendingChatActionLabel } from "../apps/console/src/api/pending-inbox-format.ts";
import { CODE_REPO_TOOL_IDS, MEMBER_BASIC_TOOL_IDS } from "../apps/console/src/api/team-templates.ts";
import {
  formatToolDetailText, formatToolDisplayName, summarizeToolTraces,
} from "../apps/console/src/api/tool-trace-format.ts";
import {
  BUILTIN_ROLE_TOOLS, DEFAULT_FULL_ROLE_TOOL_CAPS, formatRoleToolCapLabel,
} from "../apps/console/src/api/tools-admin-format.ts";

interface HarnessPhase2Api {
  readonly formatApprovalLabel: (tool: string) => string;
  readonly renderApprovalCard: (card: ChatApprovalCard) => string;
}

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const consoleRoot = join(repoRoot, "apps/console");
const virtualId = "\0console-harness-phase2-harness.tsx";

const harnessSource = `
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ChatApprovalInline, formatChatApprovalActionLabel } from "/src/components/ChatApprovalInline.tsx";

export const formatApprovalLabel = formatChatApprovalActionLabel;

export const renderApprovalCard = (card) =>
  renderToStaticMarkup(createElement(ChatApprovalInline, {
    approvals: [card],
    busyId: null,
    onRespond: async () => true,
  }));
`;

let server: ViteDevServer;
let api: HarnessPhase2Api;

before(async () => {
  server = await createServer({
    root: consoleRoot,
    logLevel: "error",
    server: { middlewareMode: true, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true },
    plugins: [{
      name: "console-harness-phase2-harness",
      resolveId(id) { return id === virtualId ? virtualId : null; },
      load(id) { return id === virtualId ? harnessSource : null; },
    }],
  });
  api = (await server.ssrLoadModule(virtualId)) as HarnessPhase2Api;
});

after(async () => {
  await server?.close();
});

test("1. pi.terminal 位于 BUILTIN_ROLE_TOOLS 紧邻 pi.bash 之后，与默认 31 项工具集及代码模板一致", () => {
  const bashIdx = BUILTIN_ROLE_TOOLS.findIndex(t => t.id === "pi.bash");
  const termIdx = BUILTIN_ROLE_TOOLS.findIndex(t => t.id === "pi.terminal");
  assert.ok(bashIdx >= 0);
  assert.equal(termIdx, bashIdx + 1);
  assert.deepEqual(BUILTIN_ROLE_TOOLS[termIdx], {
    id: "pi.terminal",
    label: "常驻交互终端",
    group: "运行与电脑",
  });
  assert.equal(BUILTIN_ROLE_TOOLS.length, 31);
  assert.equal(DEFAULT_FULL_ROLE_TOOL_CAPS.length, 31);
  assert.deepEqual(DEFAULT_FULL_ROLE_TOOL_CAPS, BUILTIN_ROLE_TOOLS.map(t => t.id));
  assert.ok(DEFAULT_FULL_ROLE_TOOL_CAPS.includes("pi.terminal"));
  assert.equal(formatRoleToolCapLabel("pi.terminal"), "常驻交互终端");

  const repoBashIdx = CODE_REPO_TOOL_IDS.indexOf("pi.bash");
  const repoTermIdx = CODE_REPO_TOOL_IDS.indexOf("pi.terminal");
  assert.ok(repoBashIdx >= 0);
  assert.equal(repoTermIdx, repoBashIdx + 1);
  assert.ok(MEMBER_BASIC_TOOL_IDS.includes("pi.terminal"));
});

test("2. pi.terminal 执行轨迹、聊天审批卡片与待办收件箱文案全链路一致", () => {
  assert.equal(formatToolDisplayName("pi.terminal"), "操作常驻终端");
  assert.equal(formatToolDisplayName("pi__terminal"), "操作常驻终端");
  assert.equal(formatToolDetailText("pi.terminal"), "操作常驻终端");
  assert.equal(formatToolDetailText("pi.terminal 启动开发服务器"), "操作常驻终端 · 启动开发服务器");

  const summary = summarizeToolTraces([
    {
      callId: "trace-1",
      runId: "run-term-1" as RunId,
      attempt: 1,
      roleId: "role-exec-1" as RoleId,
      messageId: null,
      missionId: null,
      tool: "pi.terminal",
      argsSummary: "start npm run dev",
      status: "running",
      startedAt: 1700000000000,
    },
  ]);
  assert.equal(summary.headline, "正在操作常驻终端 · 第 1 步");

  assert.equal(api.formatApprovalLabel("pi.terminal"), "操作常驻终端");
  assert.equal(api.formatApprovalLabel("pi__terminal"), "操作常驻终端");
  assert.equal(formatPendingChatActionLabel("pi.terminal"), "操作常驻终端");
  assert.equal(formatPendingChatActionLabel("pi__terminal"), "操作常驻终端");

  const card: ChatApprovalCard = {
    id: "ca-term-1",
    runId: "run-term-1" as RunId,
    tool: "pi.terminal",
    summary: "启动本地前端开发服务器",
    parameters: { action: "start", command: "npm run dev" },
    state: "pending",
    createdAt: 1700000000000,
    expiresAt: 1700000300000,
  };
  const html = api.renderApprovalCard(card);
  assert.match(html, /派司请求你确认 · 操作常驻终端/);
  assert.match(html, /启动本地前端开发服务器/);
  assert.doesNotMatch(html, /<select\b/i);
});
