import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import type {
  ApiChannelKind, ChannelDefinition, CliChannelKind, CliChannelStatus, DiscoveredModel,
  FastState, Id, ModelDefinition, ModelPick, ModelReceipt, RuntimeView,
} from "@pios/contracts";
import {
  formatModelReceiptSummary, type ChannelOption,
} from "../apps/console/src/api/catalog.ts";
import { buildUpdateChange } from "../apps/console/src/api/channel-edit.ts";
import { formatRunFailureText } from "../apps/console/src/api/chat-format.ts";
import {
  buildFastOverridesMap, buildModelsFromSelection, CLI_TOOL_LIST,
} from "../apps/console/src/api/model-presets.ts";

interface FastDeclarationHarness {
  readonly renderEditor: (channel: ChannelDefinition, runtimeView: RuntimeView) => string;
  readonly renderCapabilitiesPanel: (params: {
    readonly kind: ApiChannelKind;
    readonly selectedIds: readonly string[];
    readonly discovered: readonly DiscoveredModel[];
    readonly existingModels?: readonly ModelDefinition[];
    readonly existingFastOverrides?: Readonly<Record<string, boolean>>;
    readonly fastOverrides?: Readonly<Record<string, boolean>>;
  }) => string;
  readonly renderCliCard: (kind: CliChannelKind, status: CliChannelStatus, runtimeView: RuntimeView) => string;
  readonly renderPicker: (channels: readonly ChannelOption[], current: ModelPick, withSettings?: boolean) => string;
  readonly sanitizeModelPick: (channels: readonly ChannelOption[], pick: ModelPick) => ModelPick;
  readonly renderReceipt: (receipt: ModelReceipt) => string;
}

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const consoleRoot = join(repoRoot, "apps/console");
const virtualId = "\0console-fast-declaration-harness.tsx";

const harnessSource = `
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CLI_TOOL_LIST } from "/src/api/model-presets.ts";
import { ApiChannelEditor } from "/src/components/ApiChannelEditor.tsx";
import { ApiModelCapabilitiesPanel } from "/src/components/ApiModelCapabilitiesPanel.tsx";
import { ModelReceiptBar } from "/src/components/ChatCards.tsx";
import { CliToolCard } from "/src/components/CliToolCard.tsx";
import { ModelPickerPopover, sanitizeModelPick as sanitizePickFn } from "/src/components/ModelPickerPopover.tsx";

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

export const renderEditor = (channel, runtimeView) =>
  renderToStaticMarkup(createElement(ApiChannelEditor, {
    channel, runtimeView, actions: modelActions, onClose: () => {},
  }));

export const renderCapabilitiesPanel = ({
  kind, selectedIds, discovered, existingModels, existingFastOverrides, fastOverrides,
}) => {
  const discoveredMap = new Map(discovered.map(m => [m.id, m]));
  return renderToStaticMarkup(createElement(ApiModelCapabilitiesPanel, {
    kind,
    selectedIds,
    discoveredMap,
    existingModels,
    existingFastOverrides,
    fastOverrides: fastOverrides ?? {},
    thinkingOverrides: {},
    disabled: false,
    onToggleFast: () => {},
    onToggleThinking: () => {},
    onResetThinking: () => {},
  }));
};

export const renderCliCard = (kind, status, runtimeView) => {
  const meta = CLI_TOOL_LIST.find(m => m.kind === kind);
  return renderToStaticMarkup(createElement(CliToolCard, {
    meta,
    status,
    cliStatus: null,
    runtimeView,
    actions: modelActions,
  }));
};

export const renderPicker = (channels, current, withSettings = true) =>
  renderToStaticMarkup(createElement(ModelPickerPopover, {
    channels,
    current,
    showSettingsLink: false,
    onSelect: () => {},
    onClose: () => {},
    ...(withSettings ? { onOpenSettings: () => {} } : {}),
  }));

export const sanitizeModelPick = sanitizePickFn;

export const renderReceipt = receipt =>
  renderToStaticMarkup(createElement(ModelReceiptBar, { receipt }));
`;

let server: ViteDevServer;
let api: FastDeclarationHarness;

before(async () => {
  server = await createServer({
    root: consoleRoot,
    logLevel: "error",
    server: { middlewareMode: true, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true },
    plugins: [{
      name: "console-fast-declaration-harness",
      resolveId(id) { return id === virtualId ? virtualId : null; },
      load(id) { return id === virtualId ? harnessSource : null; },
    }],
  });
  api = (await server.ssrLoadModule(virtualId)) as FastDeclarationHarness;
});

after(async () => { await server?.close(); });

function makeCaps(extra?: Partial<ModelDefinition["capabilities"]>): ModelDefinition["capabilities"] {
  return {
    supportsTools: true,
    supportsStreaming: true,
    exactThinkingLevels: [],
    supportsFast: false,
    nativeExecution: false,
    requiresIsolatedHome: false,
    supportsAbort: true,
    supportsImageInput: false,
    history: "ephemeral",
    ...extra,
  };
}

function makeRuntimeView(
  channels: readonly ChannelDefinition[],
  accounts?: RuntimeView["accounts"],
): RuntimeView {
  return {
    revision: 7,
    channels,
    failover: {},
    accounts: accounts ?? channels.map(ch => ({
      channel: ch.id,
      id: "main",
      auth: "api_key",
      proxyId: null,
      active: true,
      generation: 1,
      configured: true,
      profileRef: `${ch.id}:main`,
      cooldownUntil: null,
      cooldownReason: null,
    })),
    proxies: [],
  };
}

test("A1/A4: buildFastOverridesMap, buildModelsFromSelection & buildUpdateChange preserve explicit declarations without opening undeclared models", () => {
  // Relay returns models with no supportsFast metadata
  const discoveredMap = new Map<string, DiscoveredModel>([
    ["gpt-5.4", { id: "gpt-5.4" }],
    ["gpt-4o-fast", { id: "gpt-4o-fast", supportsFast: true }],
    ["deepseek-r1", { id: "deepseek-r1" }],
    ["qwen-3", { id: "qwen-3" }],
  ]);

  // 1) No overrides -> only upstream-confirmed model gets supportsFast: true; others stay false (A4)
  const noOverrideModels = buildModelsFromSelection({
    kind: "openai-compatible",
    discoveredMap,
    selectedIds: ["gpt-5.4", "gpt-4o-fast", "deepseek-r1"],
    platform: "darwin",
  });
  assert.equal(noOverrideModels.find(m => m.id === "gpt-5.4")?.capabilities.supportsFast, false);
  assert.equal(noOverrideModels.find(m => m.id === "gpt-4o-fast")?.capabilities.supportsFast, true);
  assert.equal(noOverrideModels.find(m => m.id === "deepseek-r1")?.capabilities.supportsFast, false);

  // 2) Manual fastOverrides: true enables gpt-5.4, false overrides upstream gpt-4o-fast, deepseek-r1 remains false
  const overrides = buildFastOverridesMap(
    "openai-compatible",
    ["gpt-5.4", "gpt-4o-fast", "deepseek-r1"],
    { "removed-model": true, "gpt-5.4": true },
    { "gpt-4o-fast": false },
  );
  assert.deepEqual(overrides, { "gpt-5.4": true, "gpt-4o-fast": false });

  const withOverrideModels = buildModelsFromSelection({
    kind: "openai-compatible",
    discoveredMap,
    selectedIds: ["gpt-5.4", "gpt-4o-fast", "deepseek-r1"],
    fastOverrides: overrides,
    platform: "darwin",
  });
  assert.equal(withOverrideModels.find(m => m.id === "gpt-5.4")?.capabilities.supportsFast, true);
  assert.equal(withOverrideModels.find(m => m.id === "gpt-4o-fast")?.capabilities.supportsFast, false);
  assert.equal(withOverrideModels.find(m => m.id === "deepseek-r1")?.capabilities.supportsFast, false);

  // 3) Rediscover without fast metadata retains prev.capabilities.supportsFast === true
  const rediscovered = buildModelsFromSelection({
    kind: "openai-compatible",
    discoveredMap: new Map<string, DiscoveredModel>([
      ["gpt-5.4", { id: "gpt-5.4" }],
      ["deepseek-r1", { id: "deepseek-r1" }],
    ]),
    selectedIds: ["gpt-5.4", "deepseek-r1"],
    existingModels: [
      { id: "gpt-5.4", platform: "darwin", capabilities: makeCaps({ supportsFast: true }) },
      { id: "deepseek-r1", platform: "darwin", capabilities: makeCaps({ supportsFast: false }) },
    ],
    platform: "darwin",
  });
  assert.equal(rediscovered.find(m => m.id === "gpt-5.4")?.capabilities.supportsFast, true);
  assert.equal(rediscovered.find(m => m.id === "deepseek-r1")?.capabilities.supportsFast, false);

  // 4) Unsupported protocols (anthropic / gemini / non-codex cli) always prune overrides and force supportsFast=false
  assert.equal(buildFastOverridesMap("anthropic", ["claude-4"], undefined, { "claude-4": true }), undefined);
  assert.equal(buildFastOverridesMap("gemini", ["gemini-2.5-pro"], undefined, { "gemini-2.5-pro": true }), undefined);
  assert.equal(buildFastOverridesMap("claude-code", ["claude-4"], undefined, { "claude-4": true }), undefined);
  assert.equal(buildFastOverridesMap("antigravity", ["m1"], undefined, { m1: true }), undefined);
  assert.equal(buildFastOverridesMap("opencode", ["m1"], undefined, { m1: true }), undefined);
  assert.deepEqual(buildFastOverridesMap("codex", ["gpt-5.3-codex"], undefined, { "gpt-5.3-codex": true }), { "gpt-5.3-codex": true });

  const anthropicBuilt = buildModelsFromSelection({
    kind: "anthropic",
    discoveredMap: new Map([["claude-4", { id: "claude-4", supportsFast: true }]]),
    selectedIds: ["claude-4"],
    fastOverrides: { "claude-4": true },
    platform: "darwin",
  });
  assert.equal(anthropicBuilt[0]?.capabilities.supportsFast, false);

  // 5) buildUpdateChange carries fastOverrides on openai-compatible and drops them on anthropic
  const originalRelay: ChannelDefinition = {
    id: "relay",
    title: "中转站",
    kind: "openai-compatible",
    endpoint: "https://relay.example.com/v1/chat/completions",
    models: withOverrideModels,
    fastOverrides: { "gpt-5.4": true },
  };
  const relayUpdate = buildUpdateChange({
    revision: 7,
    original: originalRelay,
    title: "中转站",
    kind: "openai-compatible",
    endpoint: "https://relay.example.com/v1/chat/completions",
    models: withOverrideModels,
    fastOverrides: { "gpt-5.4": true },
    drafts: [],
    sendConfirm: false,
  });
  assert.deepEqual(relayUpdate.channel.fastOverrides, { "gpt-5.4": true });

  const switchedToAnthropic = buildUpdateChange({
    revision: 7,
    original: originalRelay,
    title: "中转站",
    kind: "anthropic",
    endpoint: "https://api.anthropic.com/v1/messages",
    models: [{ id: "claude-4", platform: "darwin", capabilities: makeCaps({ supportsFast: true }) }],
    fastOverrides: { "claude-4": true },
    drafts: [],
    sendConfirm: true,
  });
  assert.equal(switchedToAnthropic.channel.fastOverrides, undefined);
  assert.equal(switchedToAnthropic.channel.models[0]?.capabilities.supportsFast, false);
});

test("A1/A4: ApiChannelEditor & ApiModelCapabilitiesPanel render fast toggles, source labels, search (>8 models), and hide fast on anthropic/gemini", () => {
  const relayModels: ModelDefinition[] = [
    { id: "gpt-5.4", platform: "darwin", capabilities: makeCaps({ supportsFast: true }) },
    { id: "deepseek-r1", platform: "darwin", capabilities: makeCaps({ supportsFast: false }) },
    ...Array.from({ length: 8 }, (_, idx) => ({
      id: `relay-model-${idx + 1}`,
      platform: "darwin" as const,
      capabilities: makeCaps({ supportsFast: false }),
    })),
  ];
  const relayChannel: ChannelDefinition = {
    id: "relay",
    title: "中转站",
    kind: "openai-compatible",
    endpoint: "https://relay.example.com/v1/chat/completions",
    models: relayModels,
    fastOverrides: { "gpt-5.4": true },
  };

  const relayHtml = api.renderEditor(relayChannel, makeRuntimeView([relayChannel]));
  assert.match(relayHtml, /模型能力设置（响应加速与思考档位）/);
  assert.match(relayHtml, /data-edit-fast-count="1"/);
  assert.match(relayHtml, /已开启加速 1 个/);
  assert.match(relayHtml, /data-edit-fast-help="true"/);
  assert.match(relayHtml, /service_tier: priority/);
  assert.match(relayHtml, /data-edit-cap-search="true"/);
  assert.match(relayHtml, /data-edit-fast-model="gpt-5\.4"[^>]*aria-pressed="true"/);
  assert.match(relayHtml, /data-edit-fast-source="gpt-5\.4">手动声明<\/span>/);
  assert.match(relayHtml, /data-edit-fast-model="deepseek-r1"[^>]*aria-pressed="false"/);
  assert.match(relayHtml, /data-edit-fast-source="deepseek-r1">未开启<\/span>/);
  assert.doesNotMatch(relayHtml, /<select\b/i);

  // Upstream-confirmed model displays "上游支持" and small model list (<=8) omits search box
  const panelHtml = api.renderCapabilitiesPanel({
    kind: "openai",
    selectedIds: ["gpt-5.4-upstream", "deepseek-r1"],
    discovered: [
      { id: "gpt-5.4-upstream", supportsFast: true },
      { id: "deepseek-r1" },
    ],
  });
  assert.match(panelHtml, /data-edit-fast-source="gpt-5\.4-upstream">上游支持<\/span>/);
  assert.match(panelHtml, /data-edit-fast-source="deepseek-r1">未开启<\/span>/);
  assert.doesNotMatch(panelHtml, /data-edit-cap-search=/);

  // Anthropic & Gemini never render fast toggles
  for (const kind of ["anthropic", "gemini"] as const) {
    const html = api.renderCapabilitiesPanel({
      kind,
      selectedIds: ["m1", "m2"],
      discovered: [{ id: "m1", supportsFast: true }, { id: "m2" }],
    });
    assert.match(html, /思考档位设置（可选）/);
    assert.doesNotMatch(html, /data-edit-fast-model=/);
    assert.doesNotMatch(html, /data-edit-fast-help=/);
  }
});

test("A3/A4: CliToolCard + CliModelsGrid show per-model fast toggle only on Codex and prefer persisted capabilities", () => {
  const codexPersisted: ChannelDefinition = {
    id: "codex",
    title: "Codex",
    kind: "codex",
    fastOverrides: { "gpt-5.3-codex": true },
    models: [
      { id: "gpt-5.3-codex", platform: "darwin", capabilities: makeCaps({ nativeExecution: true, requiresIsolatedHome: true, supportsFast: true }) },
      { id: "codex-mini", platform: "darwin", capabilities: makeCaps({ nativeExecution: true, requiresIsolatedHome: true, supportsFast: false }) },
    ],
  };
  // Stale transient cliStatus still reports supportsFast: false for gpt-5.3-codex
  const codexStatus: CliChannelStatus = {
    installed: true,
    version: "0.42.0",
    availableVersion: "0.42.0",
    operation: null,
    channel: "codex",
    accountId: "main",
    progress: null,
    error: null,
    accounts: {
      "codex:main": {
        loggedIn: true,
        state: "logged_in",
        lastCheckedAt: 1700000000000,
        modelCount: 2,
        error: null,
        models: [
          { id: "gpt-5.3-codex", platform: "darwin", capabilities: makeCaps({ nativeExecution: true, requiresIsolatedHome: true, supportsFast: false }) },
          { id: "codex-mini", platform: "darwin", capabilities: makeCaps({ nativeExecution: true, requiresIsolatedHome: true, supportsFast: false }) },
        ],
      },
    },
  };
  const codexRv = makeRuntimeView([codexPersisted], [{
    channel: "codex",
    id: "main",
    auth: "managed",
    proxyId: null,
    active: true,
    generation: 1,
    configured: true,
    profileRef: "codex:main",
    cooldownUntil: null,
    cooldownReason: null,
  }]);

  const codexHtml = api.renderCliCard("codex", codexStatus, codexRv);
  assert.match(codexHtml, /data-cli-fast-hint="codex"/);
  assert.match(codexHtml, /data-cli-model-fast="gpt-5\.3-codex"[^>]*aria-pressed="true"/);
  assert.match(codexHtml, /data-cli-model-fast="codex-mini"[^>]*aria-pressed="false"/);
  assert.match(codexHtml, /支持加速/);

  // Non-Codex CLI tools must NEVER expose fast declaration toggles (A4)
  for (const kind of ["antigravity", "claude-code", "opencode", "muse"] as const) {
    assert.ok(CLI_TOOL_LIST.some(m => m.kind === kind));
    const ch: ChannelDefinition = {
      id: kind,
      title: kind,
      kind,
      models: [{ id: `${kind}-m1`, platform: "darwin", capabilities: makeCaps({ nativeExecution: true, supportsFast: false }) }],
    };
    const st: CliChannelStatus = {
      installed: true,
      version: "1.0.0",
      availableVersion: "1.0.0",
      operation: null,
      channel: kind,
      accountId: "main",
      progress: null,
      error: null,
      accounts: {
        [`${kind}:main`]: {
          loggedIn: true,
          state: "logged_in",
          lastCheckedAt: 1700000000000,
          modelCount: 1,
          error: null,
          models: ch.models,
        },
      },
    };
    const rv = makeRuntimeView([ch], [{
      channel: kind,
      id: "main",
      auth: "managed",
      proxyId: null,
      active: true,
      generation: 1,
      configured: true,
      profileRef: `${kind}:main`,
      cooldownUntil: null,
      cooldownReason: null,
    }]);
    const html = api.renderCliCard(kind, st, rv);
    assert.doesNotMatch(html, /data-cli-model-fast=/);
    assert.doesNotMatch(html, /data-cli-fast-hint=/);
  }
});

test("A1/A3/A4: ModelPickerPopover enables declared fast models and explains disabled state per channel protocol", () => {
  const channels: readonly ChannelOption[] = [
    {
      id: "relay",
      name: "中转站",
      note: "",
      kind: "openai-compatible",
      models: [
        { id: "gpt-5.4", name: "GPT-5.4", shortName: "GPT-5.4", desc: "", thinkingLevels: ["low", "high"], defaultThinking: null, allowDefaultThinking: true, supportsFast: true, supportsImageInput: true },
        { id: "deepseek-r1", name: "DeepSeek R1", shortName: "DeepSeek R1", desc: "", thinkingLevels: ["low", "high"], defaultThinking: null, allowDefaultThinking: true, supportsFast: false, supportsImageInput: false },
      ],
    },
    {
      id: "codex",
      name: "Codex",
      note: "",
      kind: "codex",
      models: [
        { id: "gpt-5.3-codex", name: "gpt-5.3-codex", shortName: "gpt-5.3-codex", desc: "", thinkingLevels: ["low", "high"], defaultThinking: "high", allowDefaultThinking: false, supportsFast: false, supportsImageInput: true },
      ],
    },
    {
      id: "anthropic",
      name: "Anthropic",
      note: "",
      kind: "anthropic",
      models: [
        { id: "claude-4", name: "Claude 4", shortName: "Claude 4", desc: "", thinkingLevels: ["low", "high"], defaultThinking: null, allowDefaultThinking: true, supportsFast: false, supportsImageInput: true },
      ],
    },
  ];

  // 1) Declared fast model on relay -> switch enabled, no hint, sanitize keeps fast=true
  const enabledPick: ModelPick = { provider: "relay", model: "gpt-5.4", thinking: null, fast: true };
  const enabledHtml = api.renderPicker(channels, enabledPick);
  assert.match(enabledHtml, /data-mp-fast-switch="true"[^>]*aria-checked="true"/);
  assert.doesNotMatch(enabledHtml, /data-mp-fast-switch="true"[^>]*disabled/);
  assert.doesNotMatch(enabledHtml, /data-mp-fast-hint="true"/);
  assert.equal(api.sanitizeModelPick(channels, enabledPick).fast, true);

  // 2) Undeclared deepseek-r1 on relay -> switch disabled, relay hint + settings link, sanitize forces fast=false
  const relayDisabledPick: ModelPick = { provider: "relay", model: "deepseek-r1", thinking: null, fast: true };
  const relayDisabledHtml = api.renderPicker(channels, relayDisabledPick);
  assert.match(relayDisabledHtml, /data-mp-fast-switch="true"[^>]*disabled/);
  assert.match(relayDisabledHtml, /data-mp-fast-hint="true"/);
  assert.match(relayDisabledHtml, /未检测到此模型加速标记；若上游支持，可在渠道编辑中手动勾选。/);
  assert.match(relayDisabledHtml, /data-mp-fast-settings="true"[^>]*>去设置 →<\/button>/);
  assert.equal(api.sanitizeModelPick(channels, relayDisabledPick).fast, false);

  // 3) Codex undeclared model -> Codex hint + settings link
  const codexDisabledHtml = api.renderPicker(channels, { provider: "codex", model: "gpt-5.3-codex", thinking: "high", fast: false });
  assert.match(codexDisabledHtml, /data-mp-fast-switch="true"[^>]*disabled/);
  assert.match(codexDisabledHtml, /Codex 未上报此模型加速标记；若账号支持，可在「渠道设置 → Codex」手动开启。/);
  assert.match(codexDisabledHtml, /data-mp-fast-settings="true"/);

  // 4) Anthropic unsupported protocol -> protocol hint, NO settings link
  const anthDisabledHtml = api.renderPicker(channels, { provider: "anthropic", model: "claude-4", thinking: null, fast: false });
  assert.match(anthDisabledHtml, /data-mp-fast-switch="true"[^>]*disabled/);
  assert.match(anthDisabledHtml, /当前通道协议不支持响应加速。/);
  assert.doesNotMatch(anthDisabledHtml, /data-mp-fast-settings="true"/);
});

test("A2: ModelReceipt summary & ChatCards truthfully distinguish requested/dispatched/observed and unsupported_fast copy", () => {
  const basePick: ModelPick = { provider: "relay", model: "gpt-5.4", thinking: null, fast: true };
  const makeReceipt = (fast: FastState): ModelReceipt => ({
    route: {
      selected: { ...basePick, fast: fast.requested },
      sent: { ...basePick, fast: fast.dispatched },
      transport: "openai-compatible",
      providerReportedModel: "gpt-5.4",
      fast,
      accountId: "main",
      accountScope: "relay:main" as Id<"profile">,
      accountGeneration: 1,
      endpointRef: "ep:relay" as Id<"endpoint">,
    },
    usage: { inputTokens: 100, outputTokens: 50 },
    calls: 1,
    observations: [{ reportedModel: "gpt-5.4", fast, usage: { inputTokens: 100, outputTokens: 50 } }],
  });

  const cases: readonly [FastState, string, "ok" | "warn" | "muted"][] = [
    [{ requested: true, dispatched: true, observed: "fast" }, "加速已生效", "ok"],
    [{ requested: false, dispatched: false, observed: "fast" }, "服务按加速返回", "ok"],
    [{ requested: true, dispatched: false, observed: "unconfirmed" }, "已请求加速（未下发加速参数）", "warn"],
    [{ requested: true, dispatched: true, observed: "standard" }, "已下发加速，但服务按标准速度返回", "warn"],
    [{ requested: true, dispatched: true, observed: "unconfirmed" }, "已下发加速，服务未回显确认", "warn"],
    [{ requested: false, dispatched: false, observed: "standard" }, "标准速度", "muted"],
    [{ requested: false, dispatched: false, observed: "unconfirmed" }, "速度未回显确认", "muted"],
  ];

  for (const [fast, expectedLabel, expectedTone] of cases) {
    const receipt = makeReceipt(fast);
    const summary = formatModelReceiptSummary(receipt);
    assert.equal(summary.fastLabel, expectedLabel);
    assert.equal(summary.fastTone, expectedTone);

    const html = api.renderReceipt(receipt);
    assert.match(html, new RegExp(`data-receipt-fast-tone="${expectedTone}"`));
    assert.ok(html.includes(expectedLabel), `receipt HTML should contain "${expectedLabel}"`);
    if (expectedTone === "warn") {
      assert.match(html, /class="receipt-fast-warn"/);
      assert.doesNotMatch(html, /class="receipt-fast-ok"/);
    } else if (expectedTone === "ok") {
      assert.match(html, /class="receipt-fast-ok"/);
      assert.doesNotMatch(html, /class="receipt-fast-warn"/);
    } else {
      assert.doesNotMatch(html, /class="receipt-fast-(?:ok|warn)"/);
    }
  }

  // unsupported_fast gives clear, actionable Chinese explanation without faking success
  const errText = formatRunFailureText("unsupported_fast", "chat");
  assert.match(errText, /未启用响应加速/);
  assert.match(errText, /service_tier \/ priority/);
  assert.match(errText, /关闭左下角「⚡ 响应加速」/);
  assert.doesNotMatch(errText, /unsupported_fast/);
});

test("Design language & file size compliance for all fast-declaration frontend files", () => {
  const touchedFiles = [
    "apps/console/src/api/catalog.ts",
    "apps/console/src/api/channel-edit.ts",
    "apps/console/src/api/chat-format.ts",
    "apps/console/src/api/model-presets.ts",
    "apps/console/src/components/ApiChannelComposer.tsx",
    "apps/console/src/components/ApiChannelEditor.tsx",
    "apps/console/src/components/ApiChannelsManager.tsx",
    "apps/console/src/components/ApiModelCapabilitiesPanel.tsx",
    "apps/console/src/components/ChatCards.tsx",
    "apps/console/src/components/CliModelsGrid.tsx",
    "apps/console/src/components/CliToolCard.tsx",
    "apps/console/src/components/ModelPickerPopover.tsx",
  ];
  for (const rel of touchedFiles) {
    const lines = readFileSync(join(repoRoot, rel), "utf8").split("\n").length;
    assert.ok(lines <= 600, `${rel} has ${lines} lines (must be <= 600)`);
  }
});
