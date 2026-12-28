import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import type {
  ApiChannelKind, ChannelDefinition, ChatRouteSettings, ChatRouteSlot, ChatRoutesView,
  DiscoveredModel, ModelDefinition, ModelPick, RuntimeView,
} from "@pios/contracts";
import {
  apiStandardThinkingLevels, deriveExecutiveModelCatalog, type ChannelOption,
} from "../apps/console/src/api/catalog.ts";
import {
  apiConfigurableThinkingLevels, buildModelsFromSelection,
} from "../apps/console/src/api/model-presets.ts";

interface ApiThinkingHarness {
  readonly renderPicker: (channels: readonly ChannelOption[], current: ModelPick) => string;
  readonly sanitizeModelPick: (channels: readonly ChannelOption[], pick: ModelPick) => ModelPick;
  readonly renderEditor: (channel: ChannelDefinition, runtimeView: RuntimeView) => string;
  readonly renderChatRoutes: (channels: readonly ChannelOption[], mainModel: ModelPick, routes: ChatRoutesView | null) => string;
  readonly resolveChatRouteSelection: (params: {
    readonly lane: ChatRouteSlot;
    readonly pick: ModelPick;
    readonly routes: ChatRoutesView | null;
    readonly busy: boolean;
    readonly onSelectFrontModel?: ((next: ModelPick) => void) | undefined;
    readonly onSave: (next: Partial<Pick<ChatRouteSettings, ChatRouteSlot>>) => Promise<boolean>;
  }) => ChatRouteSlot | "noop";
}

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const consoleRoot = join(repoRoot, "apps/console");
const virtualId = "\0console-api-thinking-levels-harness.tsx";

const harnessSource = `
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ApiChannelEditor } from "/src/components/ApiChannelEditor.tsx";
import { ModelPickerPopover, sanitizeModelPick as sanitizePickFn } from "/src/components/ModelPickerPopover.tsx";
import {
  resolveChatRouteSelection as resolveRouteFn, SettingsChatRoutesCard,
} from "/src/components/SettingsChatRoutesCard.tsx";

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

export const renderPicker = (channels, current) =>
  renderToStaticMarkup(createElement(ModelPickerPopover, {
    channels, current, showSettingsLink: false, onSelect: () => {}, onClose: () => {},
  }));

export const sanitizeModelPick = sanitizePickFn;

export const renderEditor = (channel, runtimeView) =>
  renderToStaticMarkup(createElement(ApiChannelEditor, {
    channel, runtimeView, actions: modelActions, onClose: () => {},
  }));

export const renderChatRoutes = (channels, mainModel, routes) =>
  renderToStaticMarkup(createElement(SettingsChatRoutesCard, {
    channels, mainModel, routes, busy: false, onSelectMainModel: () => {}, onSave: async () => true,
  }));

export const resolveChatRouteSelection = resolveRouteFn;
`;

let server: ViteDevServer;
let api: ApiThinkingHarness;

before(async () => {
  server = await createServer({
    root: consoleRoot, logLevel: "error", server: { middlewareMode: true, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true },
    plugins: [{
      name: "console-api-thinking-levels-harness",
      resolveId(id) { return id === virtualId ? virtualId : null; },
      load(id) { return id === virtualId ? harnessSource : null; },
    }],
  });
  api = (await server.ssrLoadModule(virtualId)) as ApiThinkingHarness;
});

after(async () => { await server?.close(); });

function makeCaps(
  levels: readonly string[],
  extra?: Partial<ModelDefinition["capabilities"]>,
): ModelDefinition["capabilities"] {
  return {
    supportsTools: true,
    supportsStreaming: true,
    exactThinkingLevels: levels,
    supportsFast: false,
    nativeExecution: false,
    requiresIsolatedHome: false,
    supportsAbort: true,
    supportsImageInput: false,
    history: "ephemeral",
    ...extra,
  };
}

function makeRuntimeView(channels: readonly ChannelDefinition[]): RuntimeView {
  return {
    revision: 3,
    failover: {},
    proxies: [],
    channels,
    accounts: channels.map(ch => ({
      id: `${ch.id}-main`,
      channel: ch.id,
      auth: "api_key",
      proxyId: null,
      active: true,
      generation: 1,
      configured: true,
      profileRef: "main",
      cooldownUntil: null,
      cooldownReason: null,
    })),
  };
}

test("apiStandardThinkingLevels aligns with backend per protocol (including off) and returns empty for CLI kinds", () => {
  assert.deepEqual(apiStandardThinkingLevels("anthropic"), ["off", "low", "medium", "high", "max"]);
  assert.deepEqual(apiStandardThinkingLevels("gemini"), ["off", "minimal", "low", "medium", "high"]);
  assert.deepEqual(apiStandardThinkingLevels("openai"), ["off", "low", "medium", "high", "xhigh"]);
  assert.deepEqual(apiStandardThinkingLevels("openai-compatible"), ["off", "low", "medium", "high", "xhigh"]);
  assert.deepEqual(apiStandardThinkingLevels("openai-responses"), ["off", "low", "medium", "high", "xhigh"]);
  for (const cliKind of ["antigravity", "codex", "claude-code", "opencode"] as const) {
    assert.deepEqual(apiStandardThinkingLevels(cliKind), []);
  }
});

test("deriveExecutiveModelCatalog falls back to standard thinking levels for saved API relays without re-adding, while CLI stays strict", () => {
  const channels: readonly ChannelDefinition[] = [
    {
      id: "dengdengyun",
      title: "邓邓云中转",
      kind: "openai-compatible",
      endpoint: "https://relay.example.com/v1/chat/completions",
      models: [
        { id: "gpt-5.4", platform: "darwin", capabilities: makeCaps([]) },
        { id: "o3-custom", platform: "darwin", capabilities: makeCaps(["low", "high"]) },
      ],
    },
    {
      id: "anthropic-direct",
      title: "Anthropic",
      kind: "anthropic",
      endpoint: "https://api.anthropic.com/v1/messages",
      models: [{ id: "claude-opus-4-6", platform: "darwin", capabilities: makeCaps([]) }],
    },
    {
      id: "gemini-direct",
      title: "Gemini",
      kind: "gemini",
      endpoint: "https://generativelanguage.googleapis.com/v1beta/models/{model}:streamGenerateContent",
      models: [{ id: "gemini-2.5-pro", platform: "darwin", capabilities: makeCaps([]) }],
    },
    {
      id: "codex-cli",
      title: "Codex",
      kind: "codex",
      models: [
        { id: "gpt-5.4-codex", platform: "darwin", capabilities: makeCaps([], { requiresIsolatedHome: true }) },
        { id: "o3-codex", platform: "darwin", capabilities: makeCaps(["medium", "high"], { requiresIsolatedHome: true }) },
      ],
    },
  ];
  const rv = makeRuntimeView(channels);
  const allowed = channels.flatMap(ch => ch.models.map(m => ({ provider: ch.id, model: m.id })));
  const catalog = deriveExecutiveModelCatalog(rv, allowed, "darwin");

  const relay = catalog.find(c => c.id === "dengdengyun")!;
  const relayGpt = relay.models.find(m => m.id === "gpt-5.4")!;
  assert.deepEqual(relayGpt.thinkingLevels, ["off", "low", "medium", "high", "xhigh"]);
  assert.equal(relayGpt.defaultThinking, null);
  assert.equal(relayGpt.allowDefaultThinking, true);

  const relayCustom = relay.models.find(m => m.id === "o3-custom")!;
  assert.deepEqual(relayCustom.thinkingLevels, ["low", "high"]);
  assert.equal(relayCustom.defaultThinking, null);
  assert.equal(relayCustom.allowDefaultThinking, true);

  const anth = catalog.find(c => c.id === "anthropic-direct")!.models[0]!;
  assert.deepEqual(anth.thinkingLevels, ["off", "low", "medium", "high", "max"]);
  assert.equal(anth.defaultThinking, null);
  assert.equal(anth.allowDefaultThinking, true);

  const gem = catalog.find(c => c.id === "gemini-direct")!.models[0]!;
  assert.deepEqual(gem.thinkingLevels, ["off", "minimal", "low", "medium", "high"]);
  assert.equal(gem.defaultThinking, null);
  assert.equal(gem.allowDefaultThinking, true);

  // CLI stays strictly governed by probed exactThinkingLevels
  const codex = catalog.find(c => c.id === "codex-cli")!;
  const codexEmpty = codex.models.find(m => m.id === "gpt-5.4-codex")!;
  assert.deepEqual(codexEmpty.thinkingLevels, []);
  assert.equal(codexEmpty.defaultThinking, null);
  assert.equal(codexEmpty.allowDefaultThinking, false);

  const codexProbed = codex.models.find(m => m.id === "o3-codex")!;
  assert.deepEqual(codexProbed.thinkingLevels, ["medium", "high"]);
  assert.equal(codexProbed.defaultThinking, "medium");
  assert.equal(codexProbed.allowDefaultThinking, false);
});

test("sanitizeModelPick preserves null default on API models, falls back safely on incompatible levels, and ModelPickerPopover renders default row only for API", () => {
  const catalog: readonly ChannelOption[] = [
    {
      id: "dengdengyun",
      name: "邓邓云中转",
      note: "",
      kind: "openai-compatible",
      models: [{
        id: "gpt-5.4",
        name: "gpt-5.4",
        shortName: "gpt-5.4",
        desc: "",
        thinkingLevels: ["off", "low", "medium", "high", "xhigh"],
        defaultThinking: null,
        allowDefaultThinking: true,
        supportsFast: true,
        supportsImageInput: true,
      }],
    },
    {
      id: "codex-cli",
      name: "Codex",
      note: "",
      kind: "codex",
      models: [{
        id: "o3-codex",
        name: "o3-codex",
        shortName: "o3-codex",
        desc: "",
        thinkingLevels: ["medium", "high"],
        defaultThinking: "medium",
        allowDefaultThinking: false,
        supportsFast: false,
        supportsImageInput: true,
      }],
    },
  ];

  // API model keeps null (default without extra params)
  assert.deepEqual(
    api.sanitizeModelPick(catalog, { provider: "dengdengyun", model: "gpt-5.4", thinking: null, fast: false }),
    { provider: "dengdengyun", model: "gpt-5.4", thinking: null, fast: false },
  );
  // API model keeps valid thinking level
  assert.deepEqual(
    api.sanitizeModelPick(catalog, { provider: "dengdengyun", model: "gpt-5.4", thinking: "xhigh", fast: true }),
    { provider: "dengdengyun", model: "gpt-5.4", thinking: "xhigh", fast: true },
  );
  // API model keeps explicit "off" thinking level
  assert.deepEqual(
    api.sanitizeModelPick(catalog, { provider: "dengdengyun", model: "gpt-5.4", thinking: "off", fast: false }),
    { provider: "dengdengyun", model: "gpt-5.4", thinking: "off", fast: false },
  );
  // Incompatible level from another protocol (e.g. Anthropic "max") falls back safely to null
  assert.deepEqual(
    api.sanitizeModelPick(catalog, { provider: "dengdengyun", model: "gpt-5.4", thinking: "max", fast: false }),
    { provider: "dengdengyun", model: "gpt-5.4", thinking: null, fast: false },
  );
  // CLI model preserves strict fallback to defaultThinking and never fabricates "off"
  assert.deepEqual(
    api.sanitizeModelPick(catalog, { provider: "codex-cli", model: "o3-codex", thinking: "off", fast: true }),
    { provider: "codex-cli", model: "o3-codex", thinking: "medium", fast: false },
  );

  // SSR: API model renders "默认 · 不额外传参" + "关闭 · 直出不思考" + low/medium/high/xhigh
  const apiHtml = api.renderPicker(catalog, { provider: "dengdengyun", model: "gpt-5.4", thinking: null, fast: false });
  assert.match(apiHtml, /data-mp-effort="default"/);
  assert.match(apiHtml, /默认/);
  assert.match(apiHtml, /不额外传参/);
  assert.match(apiHtml, /data-mp-effort="off"/);
  assert.match(apiHtml, /直出不思考/);
  assert.match(apiHtml, /aria-checked="true"[^>]*data-mp-effort="default"/);
  for (const lvl of ["off", "low", "medium", "high", "xhigh"]) {
    assert.match(apiHtml, new RegExp(`data-mp-effort="${lvl}"`));
  }

  // SSR: CLI model omits both "默认" and fabricated "off" row
  const cliHtml = api.renderPicker(catalog, { provider: "codex-cli", model: "o3-codex", thinking: "medium", fast: false });
  assert.doesNotMatch(cliHtml, /data-mp-effort="default"/);
  assert.doesNotMatch(cliHtml, /data-mp-effort="off"/);
  assert.doesNotMatch(cliHtml, /不额外传参/);
  assert.match(cliHtml, /data-mp-effort="medium"/);
});

test("buildModelsFromSelection persists thinkingOverrides and resets cleanly to empty fallback", () => {
  const existing: readonly ChannelDefinition["models"][number][] = [
    { id: "m-existing", platform: "darwin", capabilities: makeCaps(["low", "high"]) },
    { id: "m-untouched", platform: "darwin", capabilities: makeCaps(["medium"]) },
  ];
  const discoveredMap = new Map<string, DiscoveredModel>([
    ["m-disc", { id: "m-disc", exactThinkingLevels: ["low", "medium"], supportsImageInput: true }],
  ]);

  const built = buildModelsFromSelection({
    kind: "openai-compatible",
    discoveredMap,
    selectedIds: ["m-existing", "m-untouched", "m-disc", "m-manual"],
    existingModels: existing,
    thinkingOverrides: {
      "m-existing": [],
      "m-disc": ["high", "xhigh"],
      "m-manual": ["low", "medium", "high"],
    },
    platform: "darwin",
  });

  const byId = new Map(built.map(m => [m.id, m]));
  assert.deepEqual(byId.get("m-existing")?.capabilities.exactThinkingLevels, [], "reset override clears prior exactThinkingLevels to []");
  assert.deepEqual(byId.get("m-untouched")?.capabilities.exactThinkingLevels, ["medium"], "untouched existing model keeps prior config");
  assert.deepEqual(byId.get("m-disc")?.capabilities.exactThinkingLevels, ["high", "xhigh"], "override supersedes discovered thinking levels");
  assert.equal(byId.get("m-disc")?.capabilities.supportsImageInput, true);
  assert.deepEqual(byId.get("m-manual")?.capabilities.exactThinkingLevels, ["low", "medium", "high"], "manual model receives explicit override");
});

test("ApiChannelEditor renders protocol-appropriate thinking controls without native <select>", () => {
  const checkKind = (kind: ApiChannelKind, endpoint: string, expectedLevels: readonly string[]) => {
    assert.deepEqual(apiConfigurableThinkingLevels(kind), expectedLevels);
    const ch: ChannelDefinition = {
      id: `ch-${kind}`,
      title: `测试 ${kind}`,
      kind,
      endpoint,
      models: [
        { id: "relay-std", platform: "darwin", capabilities: makeCaps([]) },
        { id: "relay-custom", platform: "darwin", capabilities: makeCaps([expectedLevels[0]!]) },
      ],
    };
    const html = api.renderEditor(ch, makeRuntimeView([ch]));
    assert.match(html, /data-edit-thinking-panel="true"/);
    assert.match(
      html,
      kind === "openai-compatible" ? /模型能力设置（响应加速与思考档位）/ : /思考档位设置（可选）/,
    );
    assert.match(html, /默认不额外传参，可在聊天栏随时切换/);
    assert.match(html, /data-edit-thinking-model="relay-std"/);
    assert.match(html, /data-edit-thinking-reset="relay-custom"/);
    assert.match(html, /恢复默认/);
    for (const lvl of expectedLevels) {
      assert.match(html, new RegExp(`data-edit-thinking-level="relay-std:${lvl}"`));
    }
    assert.doesNotMatch(html, /<select\b/i);
  };

  checkKind("openai-compatible", "https://relay.example.com/v1/chat/completions", ["off", "minimal", "low", "medium", "high", "xhigh"]);
  checkKind("anthropic", "https://api.anthropic.com/v1/messages", ["off", "low", "medium", "high", "max"]);
  checkKind("gemini", "https://generativelanguage.googleapis.com/v1beta/models/{model}:streamGenerateContent", ["off", "minimal", "low", "medium", "high"]);
});

test("SettingsChatRoutesCard renders unified 4 slots (front/brain/voiceFast/voiceSlow) and routes selections cleanly", () => {
  const channels: readonly ChannelOption[] = [{
    id: "relay", name: "中转站", note: "", kind: "openai-compatible",
    models: [
      { id: "fast-m", name: "Fast M", shortName: "Fast M", desc: "", thinkingLevels: ["low", "high"], defaultThinking: null, allowDefaultThinking: true, supportsFast: false, supportsImageInput: true },
      { id: "brain-m", name: "Brain M", shortName: "Brain M", desc: "", thinkingLevels: ["low", "high"], defaultThinking: null, allowDefaultThinking: true, supportsFast: false, supportsImageInput: true },
    ],
  }];
  const mainPick: ModelPick = { provider: "relay", model: "fast-m", thinking: null, fast: false };
  const brainPick: ModelPick = { provider: "relay", model: "brain-m", thinking: "high", fast: false };

  const customRoutesHtml = api.renderChatRoutes(channels, mainPick, {
    rev: 4, front: null, brain: brainPick, voiceFast: mainPick, voiceSlow: brainPick,
    effective: { front: mainPick, brain: brainPick, voiceFast: mainPick, voiceSlow: brainPick },
  });
  const rowMatches = customRoutesHtml.match(/data-chat-route-row="[A-Za-z]+"/g) ?? [];
  assert.deepEqual(rowMatches, [
    'data-chat-route-row="front"',
    'data-chat-route-row="brain"',
    'data-chat-route-row="voiceFast"',
    'data-chat-route-row="voiceSlow"',
  ]);
  assert.match(customRoutesHtml, /对话模型与智能分流/);
  assert.match(customRoutesHtml, /电脑操控快模型（视觉执行）/);
  assert.match(customRoutesHtml, /电脑操控慢模型（复核与规划）/);
  assert.match(customRoutesHtml, /日常主力/);
  assert.match(customRoutesHtml, /独立强模型/);
  assert.match(customRoutesHtml, /data-route-reset="brain"/);
  assert.match(customRoutesHtml, /同前台/);
  assert.match(customRoutesHtml, /data-route-reset="voiceFast"[^>]*>恢复自动选择/);
  assert.match(customRoutesHtml, /data-route-reset="voiceSlow"[^>]*>恢复同快模型/);
  assert.doesNotMatch(customRoutesHtml, /data-route-reset="front"/);
  assert.doesNotMatch(customRoutesHtml, /派司主模型/);

  // Front selection invokes unified callback and never writes split front route directly
  const frontCalls: ModelPick[] = [];
  const saveCalls: Partial<Pick<ChatRouteSettings, ChatRouteSlot>>[] = [];
  const resFront = api.resolveChatRouteSelection({
    lane: "front",
    pick: brainPick,
    routes: null,
    busy: false,
    onSelectFrontModel: p => frontCalls.push(p),
    onSave: async patch => { saveCalls.push(patch); return true; },
  });
  assert.equal(resFront, "front");
  assert.deepEqual(frontCalls, [brainPick]);
  assert.equal(saveCalls.length, 0);

  // Brain & voice slots block while routes=null, then save only their own slot when loaded
  assert.equal(api.resolveChatRouteSelection({
    lane: "brain", pick: brainPick, routes: null, busy: false,
    onSelectFrontModel: p => frontCalls.push(p),
    onSave: async patch => { saveCalls.push(patch); return true; },
  }), "noop");
  const loadedRoutes: ChatRoutesView = {
    rev: 4, front: null, brain: null, voiceFast: null, voiceSlow: null,
    effective: { front: mainPick, brain: mainPick, voiceFast: null, voiceSlow: null },
  };
  assert.equal(api.resolveChatRouteSelection({
    lane: "brain", pick: brainPick, routes: loadedRoutes, busy: false,
    onSelectFrontModel: p => frontCalls.push(p),
    onSave: async patch => { saveCalls.push(patch); return true; },
  }), "brain");
  assert.equal(api.resolveChatRouteSelection({
    lane: "voiceFast", pick: mainPick, routes: loadedRoutes, busy: false,
    onSelectFrontModel: p => frontCalls.push(p),
    onSave: async patch => { saveCalls.push(patch); return true; },
  }), "voiceFast");
  assert.equal(api.resolveChatRouteSelection({
    lane: "voiceSlow", pick: brainPick, routes: loadedRoutes, busy: false,
    onSelectFrontModel: p => frontCalls.push(p),
    onSave: async patch => { saveCalls.push(patch); return true; },
  }), "voiceSlow");
  assert.deepEqual(saveCalls, [{ brain: brainPick }, { voiceFast: mainPick }, { voiceSlow: brainPick }]);

  // App.tsx wires unified handleSelectFrontModel & clears legacy front override
  const appSrc = readFileSync(join(consoleRoot, "src/App.tsx"), "utf8");
  assert.match(appSrc, /handleSelectFrontModel/);
  assert.match(appSrc, /saveChatRoutes\(\{\s*front:\s*null\s*\}\)/);
  assert.match(appSrc, /frontModel=\{effectiveFrontRoute\}/);
});
