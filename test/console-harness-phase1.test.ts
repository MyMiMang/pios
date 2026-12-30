import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import type {
  ApiChannelKind, ChannelDefinition, ModelDefinition, PromptCacheKeyMode, RuntimeView,
} from "@pios/contracts";
import {
  analyzeEndpointChange, buildUpdateChange, createEditDrafts,
} from "../apps/console/src/api/channel-edit.ts";
import { applyDemoChannelUpdate } from "../apps/console/src/api/demo-channel-update.ts";
import { ConsoleApiError } from "../apps/console/src/api/ipc-errors.ts";
import {
  API_PROTOCOL_OPTIONS, API_PROVIDER_PRESETS, apiProtocolHelpText, channelSupportsPromptCacheKey,
} from "../apps/console/src/api/model-presets.ts";
import { formatPendingChatActionLabel } from "../apps/console/src/api/pending-inbox-format.ts";
import { CODE_REPO_TOOL_IDS } from "../apps/console/src/api/team-templates.ts";
import { formatToolDisplayName } from "../apps/console/src/api/tool-trace-format.ts";
import {
  BUILTIN_ROLE_TOOLS, DEFAULT_FULL_ROLE_TOOL_CAPS,
} from "../apps/console/src/api/tools-admin-format.ts";

interface HarnessPhase1Api {
  readonly formatApprovalLabel: (tool: string) => string;
  readonly renderComposer: (runtimeView: RuntimeView) => string;
  readonly renderEditor: (channel: ChannelDefinition, runtimeView: RuntimeView) => string;
  readonly renderCacheKeyField: (kind: ApiChannelKind, value: PromptCacheKeyMode) => string;
}

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const consoleRoot = join(repoRoot, "apps/console");
const virtualId = "\0console-harness-phase1-harness.tsx";

const harnessSource = `
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ApiChannelComposer } from "/src/components/ApiChannelComposer.tsx";
import { PromptCacheKeyField } from "/src/components/ApiChannelEditParts.tsx";
import { ApiChannelEditor } from "/src/components/ApiChannelEditor.tsx";
import { formatChatApprovalActionLabel } from "/src/components/ChatApprovalInline.tsx";

const noopAsync = async () => false;
const modelActions = {
  cliStatus: null, cliBusyKey: null, proxyBusyKey: null,
  refreshRuntimeView: async () => {}, refreshCliStatus: async () => null, changeSettings: async () => null,
  updateChannel: async () => ({ ok: true }), removeChannel: async () => ({ ok: true }),
  testChannel: async () => ({ ok: false, message: "" }), discoverModels: async () => ({ ok: false, message: "" }),
  updateAllowedModels: noopAsync, enableModelsForCompany: noopAsync,
  installCli: async () => null, cancelCliInstall: async () => null, quickAddCliAccount: noopAsync,
  startCliLogin: async () => null, cancelCliLogin: async () => null, probeCli: noopAsync,
  logoutCli: async () => null, setChannelFailover: noopAsync, clearAccountCooldown: noopAsync,
  handleCliChanged: async () => {}, handleRuntimeChanged: async () => {},
};

export const formatApprovalLabel = formatChatApprovalActionLabel;

export const renderComposer = (runtimeView) =>
  renderToStaticMarkup(createElement(ApiChannelComposer, {
    runtimeView, actions: modelActions, showEnableToggle: true,
  }));

export const renderEditor = (channel, runtimeView) =>
  renderToStaticMarkup(createElement(ApiChannelEditor, {
    channel, runtimeView, actions: modelActions, onClose: () => {},
  }));

export const renderCacheKeyField = (kind, value) =>
  renderToStaticMarkup(createElement(PromptCacheKeyField, {
    kind, value, onChange: () => {},
  }));
`;

let server: ViteDevServer;
let api: HarnessPhase1Api;

before(async () => {
  server = await createServer({
    root: consoleRoot, logLevel: "error",
    server: { middlewareMode: true, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true },
    plugins: [{
      name: "console-harness-phase1-harness",
      resolveId(id) { return id === virtualId ? virtualId : null; },
      load(id) { return id === virtualId ? harnessSource : null; },
    }],
  });
  api = (await server.ssrLoadModule(virtualId)) as HarnessPhase1Api;
});

after(async () => { await server?.close(); });

function makeModel(id: string): ModelDefinition {
  return {
    id, platform: "darwin",
    capabilities: {
      supportsTools: true, supportsStreaming: true, exactThinkingLevels: ["low", "medium", "high"],
      supportsFast: false, nativeExecution: false, requiresIsolatedHome: false,
      supportsAbort: true, supportsImageInput: true, history: "ephemeral",
    },
  };
}

function makeRuntimeView(channel: ChannelDefinition): RuntimeView {
  return {
    revision: 7, channels: [channel], failover: {}, proxies: [],
    accounts: [{
      channel: channel.id, id: "main", auth: "api_key", proxyId: null, active: true,
      generation: 1, configured: true, profileRef: `${channel.id}/main`,
      cooldownUntil: null, cooldownReason: null,
    }],
  };
}

test("pi.patch 能力清单、默认角色工具集、代码模板与轨迹/审批文案完全一致", () => {
  const editIdx = BUILTIN_ROLE_TOOLS.findIndex(t => t.id === "pi.edit");
  const patchIdx = BUILTIN_ROLE_TOOLS.findIndex(t => t.id === "pi.patch");
  assert.ok(editIdx >= 0);
  assert.equal(patchIdx, editIdx + 1);
  assert.deepEqual(BUILTIN_ROLE_TOOLS[patchIdx], { id: "pi.patch", label: "批量修改多文件", group: "工作区文件" });
  assert.ok(DEFAULT_FULL_ROLE_TOOL_CAPS.includes("pi.patch"));
  assert.deepEqual(DEFAULT_FULL_ROLE_TOOL_CAPS, BUILTIN_ROLE_TOOLS.map(t => t.id));
  assert.equal(CODE_REPO_TOOL_IDS.indexOf("pi.patch"), CODE_REPO_TOOL_IDS.indexOf("pi.edit") + 1);
  assert.equal(formatToolDisplayName("pi.patch"), "批量修改文件");
  assert.equal(formatToolDisplayName("pi__patch"), "批量修改文件");
  assert.equal(formatPendingChatActionLabel("pi.patch"), "批量修改工作区文件");
  assert.equal(formatPendingChatActionLabel("pi__patch"), "批量修改工作区文件");
  assert.equal(api.formatApprovalLabel("pi.patch"), "批量修改工作区文件");
  assert.equal(api.formatApprovalLabel("pi__patch"), "批量修改工作区文件");
});

test("API_PROTOCOL_OPTIONS、channelSupportsPromptCacheKey 与 apiProtocolHelpText 对齐契约", () => {
  const respOpt = API_PROTOCOL_OPTIONS.find(o => o.kind === "openai-responses");
  assert.equal(respOpt?.label, "Responses（新版）");
  assert.deepEqual(
    API_PROVIDER_PRESETS.map(p => p.id),
    ["openai", "anthropic", "gemini", "deepseek", "openrouter", "siliconflow", "qwen", "kimi", "glm", "grok", "meta-muse", "ollama", "lmstudio", "custom"],
  );

  for (const kind of ["openai", "openai-compatible", "openai-responses"] as const) {
    assert.equal(channelSupportsPromptCacheKey(kind), true);
  }
  for (const kind of ["anthropic", "gemini", "antigravity", "codex", "claude-code", "opencode", "muse"] as const) {
    assert.equal(channelSupportsPromptCacheKey(kind), false);
  }

  const allApiKinds: readonly ApiChannelKind[] = [
    "openai-compatible", "openai", "openai-responses", "anthropic", "gemini",
  ];
  for (const kind of allApiKinds) {
    const help = apiProtocolHelpText(kind);
    assert.ok(help.trim().length > 10, `empty protocol help for ${kind}`);
  }
  assert.match(apiProtocolHelpText("openai-responses"), /前缀缓存粘性键.*加密思考态.*多工具/);
  assert.match(apiProtocolHelpText("openai-compatible"), /DeepSeek.*国内接口.*本机/);
  assert.match(apiProtocolHelpText("openai"), /前缀缓存粘性键/);
});

test("buildUpdateChange 与 applyDemoChannelUpdate 正确处理 promptCacheKeyMode 且仅改缓存键不触发换址确认", () => {
  const original: ChannelDefinition = {
    id: "openai-main",
    title: "OpenAI 主站",
    kind: "openai",
    endpoint: "https://api.openai.com/v1/chat/completions",
    models: [makeModel("gpt-5")],
  };
  const rv = makeRuntimeView(original);
  const drafts = createEditDrafts(rv, original.id);

  // 1) 仅修改 promptCacheKeyMode，地址与协议不变，绝不触发旧密钥安全确认
  const info = analyzeEndpointChange(original, "openai", original.endpoint!, drafts);
  assert.deepEqual(info, { changed: false, oldKeyAccounts: [], needsConfirm: false });

  // 2) auto / undefined 省略该字段；enabled / disabled 写入该字段
  const autoChange = buildUpdateChange({
    revision: rv.revision, title: original.title!, original, kind: "openai",
    endpoint: original.endpoint!, models: original.models, promptCacheKeyMode: "auto", drafts, sendConfirm: false,
  });
  assert.equal("promptCacheKeyMode" in autoChange.channel, false);

  const enabledChange = buildUpdateChange({
    revision: rv.revision, title: original.title!, original, kind: "openai",
    endpoint: original.endpoint!, models: original.models, promptCacheKeyMode: "enabled", drafts, sendConfirm: false,
  });
  assert.equal(enabledChange.channel.promptCacheKeyMode, "enabled");
  const afterEnabled = applyDemoChannelUpdate(rv, enabledChange, new Set());
  assert.equal(afterEnabled.channels[0]?.promptCacheKeyMode, "enabled");

  const disabledChange = buildUpdateChange({
    revision: afterEnabled.revision, title: original.title!, original: afterEnabled.channels[0]!, kind: "openai",
    endpoint: original.endpoint!, models: original.models, promptCacheKeyMode: "disabled", drafts, sendConfirm: false,
  });
  assert.equal(disabledChange.channel.promptCacheKeyMode, "disabled");
  const afterDisabled = applyDemoChannelUpdate(afterEnabled, disabledChange, new Set());
  assert.equal(afterDisabled.channels[0]?.promptCacheKeyMode, "disabled");

  // 切回 auto 后该字段被剥离
  const backAutoChange = buildUpdateChange({
    revision: afterDisabled.revision, title: original.title!, original: afterDisabled.channels[0]!, kind: "openai",
    endpoint: original.endpoint!, models: original.models, promptCacheKeyMode: "auto", drafts, sendConfirm: false,
  });
  const afterBackAuto = applyDemoChannelUpdate(afterDisabled, backAutoChange, new Set());
  assert.equal("promptCacheKeyMode" in afterBackAuto.channels[0]!, false);

  // 3) 切换到 anthropic / gemini 时自动剥离 promptCacheKeyMode
  for (const targetKind of ["anthropic", "gemini"] as const) {
    const endpoint = targetKind === "anthropic"
      ? "https://api.anthropic.com/v1/messages"
      : "https://generativelanguage.googleapis.com/v1beta/models/{model}:streamGenerateContent";
    const switched = buildUpdateChange({
      revision: rv.revision, title: original.title!, original, kind: targetKind,
      endpoint, models: original.models, promptCacheKeyMode: "enabled", drafts, sendConfirm: true,
    });
    assert.equal("promptCacheKeyMode" in switched.channel, false);
    const applied = applyDemoChannelUpdate(rv, switched, new Set());
    assert.equal(applied.channels[0]?.kind, targetKind);
    assert.equal("promptCacheKeyMode" in applied.channels[0]!, false);

    // 4) demo 后端同步拒收非 OpenAI 协议携带 promptCacheKeyMode
    assert.throws(
      () => applyDemoChannelUpdate(rv, {
        ...switched,
        channel: { ...switched.channel, promptCacheKeyMode: "enabled" },
      }, new Set()),
      (err: unknown) => err instanceof ConsoleApiError && err.code === "bad_request",
    );
  }

  // 5) demo 后端拒收非法取值
  assert.throws(
    () => applyDemoChannelUpdate(rv, {
      ...enabledChange,
      channel: { ...enabledChange.channel, promptCacheKeyMode: "bogus" as unknown as PromptCacheKeyMode },
    }, new Set()),
    (err: unknown) => err instanceof ConsoleApiError && err.code === "bad_request",
  );
});

test("ApiChannelComposer 与 ApiChannelEditor 渲染 Responses 新版协议与三态缓存键配置且零 <select>", () => {
  const openaiCh: ChannelDefinition = {
    id: "openai-resp",
    title: "OpenAI Responses",
    kind: "openai-responses",
    endpoint: "https://api.openai.com/v1/responses",
    models: [makeModel("gpt-5")],
    promptCacheKeyMode: "enabled",
  };
  const rv = makeRuntimeView(openaiCh);

  const composerHtml = api.renderComposer(rv);
  assert.match(composerHtml, /data-composer-protocol="openai"/);
  assert.match(composerHtml, /data-composer-protocol="openai-responses"/);
  assert.match(composerHtml, /Responses（新版）/);
  assert.doesNotMatch(composerHtml, /data-composer-protocol="anthropic"/);
  assert.ok(composerHtml.includes(apiProtocolHelpText("openai")));
  assert.match(composerHtml, /data-cache-key-mode="auto"[^>]*aria-pressed="true"/);
  assert.match(composerHtml, /data-cache-key-mode="enabled"/);
  assert.match(composerHtml, /data-cache-key-mode="disabled"/);
  assert.doesNotMatch(composerHtml, /<select\b/i);

  const editorHtml = api.renderEditor(openaiCh, rv);
  assert.match(editorHtml, /Responses（新版）/);
  assert.ok(editorHtml.includes(apiProtocolHelpText("openai-responses")));
  assert.match(editorHtml, /data-cache-key-mode="enabled"[^>]*aria-pressed="true"/);
  assert.doesNotMatch(editorHtml, /<select\b/i);

  for (const kind of ["anthropic", "gemini"] as const) {
    assert.equal(api.renderCacheKeyField(kind, "auto"), "");
    const nonOpenAi: ChannelDefinition = {
      id: `${kind}-ch`,
      title: kind,
      kind,
      endpoint: kind === "anthropic"
        ? "https://api.anthropic.com/v1/messages"
        : "https://generativelanguage.googleapis.com/v1beta/models/{model}:streamGenerateContent",
      models: [makeModel("test-model")],
    };
    const html = api.renderEditor(nonOpenAi, makeRuntimeView(nonOpenAi));
    assert.ok(html.includes(apiProtocolHelpText(kind)));
    assert.doesNotMatch(html, /data-prompt-cache-key-field/);
    assert.doesNotMatch(html, /<select\b/i);
  }
});
