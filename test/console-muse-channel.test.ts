import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import {
  CLI_KINDS, type CliStatus, type ModelPick, type RuntimeView, type UnifiedAccountQuota,
} from "@pios/contracts";
import {
  CHANNEL_CATALOG, CHANNEL_KIND_LABELS, CHANNEL_KIND_NOTES, CLI_CHANNEL_KINDS,
  deriveExecutiveModelCatalog, formatChannelShortBadge, formatThinkingLabel, getThinkingMeta,
  isCliChannelKind, resolveChannelFilterGroup, type ChannelOption,
} from "../apps/console/src/api/catalog.ts";
import { createDefaultDemoProjection } from "../apps/console/src/api/demo-data.ts";
import { demoQuotaForCli, refreshDemoRuntimeQuota } from "../apps/console/src/api/demo-quota.ts";
import {
  createDefaultDemoRuntime, createOnboardingDemoRuntime, demoModelsForCliKind, simulateDemoDiscover,
} from "../apps/console/src/api/demo-runtime.ts";
import {
  API_PROVIDER_PRESETS, CLI_TOOL_LIST, normalizeEndpointPreview,
} from "../apps/console/src/api/model-presets.ts";
import {
  convertLegacyCliQuota, pickPrimaryQuotaPercent, resolveAccountUnifiedQuota,
} from "../apps/console/src/api/quota-format.ts";
import { searchSettingsIndex } from "../apps/console/src/api/settings-search.ts";
import { summarizeCliQuotaForSidebar } from "../apps/console/src/api/workbench-tabs.ts";

interface MountedComposer {
  readonly manualChipIds: () => readonly string[]; readonly saveLabel: () => string;
  readonly endpointValue: () => string; readonly clickPreset: (id: string) => void;
  readonly removeManualChip: (modelId: string) => void; readonly setSecret: (value: string) => void;
  readonly clickDiscover: () => Promise<void>; readonly selectedDiscoveredIds: () => readonly string[];
}
interface MuseHarness {
  readonly renderPicker: (channels: readonly ChannelOption[], current: ModelPick) => string;
  readonly renderSettingsAccounts: (runtimeView: RuntimeView, cliStatus: CliStatus) => string;
  readonly renderQuotaBar: (accKey: string, quota: UnifiedAccountQuota) => string;
  readonly mountComposer: (runtimeView: RuntimeView, discoveredIds?: readonly string[]) => MountedComposer;
}

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const consoleRoot = join(repoRoot, "apps/console");
const statefulReactId = "\0muse-stateful-react";
const virtualId = "\0console-muse-channel-harness.tsx";

const statefulReactSource = `
import * as RealReact from "react";
export * from "react";
export default RealReact;
let ctx = null;
export function __setHookCtx(next) { ctx = next; }
function slot() { return ctx.path + "#" + (ctx.cursor++); }
export function useState(init) {
  if (!ctx) return RealReact.useState(init);
  const { states } = ctx, key = slot();
  if (!states.has(key)) states.set(key, typeof init === "function" ? init() : init);
  const set = (next) => { const prev = states.get(key); states.set(key, typeof next === "function" ? next(prev) : next); };
  return [states.get(key), set];
}
export function useMemo(fn) { return ctx ? fn() : RealReact.useMemo(fn, arguments[1]); }
export function useRef(init) { if (!ctx) return RealReact.useRef(init); const k = slot(); if (!ctx.states.has(k)) ctx.states.set(k, { current: init }); return ctx.states.get(k); }
export function useId() { if (!ctx) return RealReact.useId(); const k = slot(); if (!ctx.states.has(k)) ctx.states.set(k, "id-" + k); return ctx.states.get(k); }
export function useCallback(fn) { return ctx ? fn : RealReact.useCallback(fn, arguments[1]); }
export function useEffect() { if (!ctx) return RealReact.useEffect(...arguments); }
export function useLayoutEffect() { if (!ctx) return RealReact.useLayoutEffect(...arguments); }
export function useContext(c) { return ctx ? c._currentValue : RealReact.useContext(c); }
`;

const harnessSource = `
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { __setHookCtx } from "${statefulReactId}";
import { createDefaultDemoProjection } from "/src/api/demo-data.ts";
import { ApiChannelComposer } from "/src/components/ApiChannelComposer.tsx";
import { CliAccountQuotaBar } from "/src/components/CliAccountQuotaBar.tsx";
import { ModelPickerPopover } from "/src/components/ModelPickerPopover.tsx";
import { SettingsModelsPanel } from "/src/components/SettingsModelsPanel.tsx";

const noop = () => {}, noopAsync = async () => false, FRAG = Symbol.for("react.fragment");
function expand(node, bag, path) {
  if (node == null || typeof node !== "object") return node;
  if (Array.isArray(node)) return node.map((c, i) => expand(c, bag, path + "[" + i + "]"));
  if (typeof node.type === "function") {
    const prev = { states: bag.states, path: path + "/" + (node.type.name || "Fn"), cursor: 0 };
    __setHookCtx(prev);
    let rendered;
    try { rendered = node.type(node.props); } finally { __setHookCtx(null); }
    return expand(rendered, bag, prev.path);
  }
  if (node.type === FRAG) return expand(node.props?.children, bag, path + "/F");
  return node.props && node.props.children !== undefined
    ? { ...node, props: { ...node.props, children: expand(node.props.children, bag, path + "/" + String(node.type)) } }
    : node;
}
function findAll(node, pred, out = []) {
  if (!node || typeof node !== "object") return out;
  if (Array.isArray(node)) { for (const x of node) findAll(x, pred, out); return out; }
  if (pred(node)) out.push(node);
  if (node.props && node.props.children !== undefined) findAll(node.props.children, pred, out);
  return out;
}
function textOf(node) {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  return textOf(node.props?.children);
}
const modelActions = {
  cliStatus: null, cliBusyKey: null, proxyBusyKey: null, quotaRefreshing: false, quotaBusyKey: null,
  refreshRuntimeView: async () => {}, refreshCliStatus: async () => null, refreshRuntimeQuota: noopAsync,
  changeSettings: async () => null, updateChannel: async () => ({ ok: true }), removeChannel: async () => ({ ok: true }),
  testChannel: async () => ({ ok: false, message: "" }), discoverModels: async () => ({ ok: false, message: "" }),
  updateAllowedModels: noopAsync, enableModelsForCompany: noopAsync,
  installCli: async () => null, cancelCliInstall: async () => null, quickAddCliAccount: noopAsync,
  startCliLogin: async () => null, cancelCliLogin: async () => null, probeCli: noopAsync,
  logoutCli: async () => null, setChannelFailover: noopAsync, clearAccountCooldown: noopAsync,
  handleCliChanged: async () => {}, handleRuntimeChanged: async () => {},
};
const phase3 = {
  extChannels: [], extBusyKey: null, voiceConfig: null, voiceBusyKey: null,
  refreshExtChannels: async () => [], refreshVoiceConfig: async () => null,
};

export const renderPicker = (channels, current) =>
  renderToStaticMarkup(createElement(ModelPickerPopover, {
    channels, current, onSelect: noop, onClose: noop,
  }));

export const renderSettingsAccounts = (runtimeView, cliStatus) => {
  const proj = createDefaultDemoProjection();
  return renderToStaticMarkup(createElement(SettingsModelsPanel, {
    subTab: "accounts", onChangeSubTab: noop, runtimeView, cliStatus,
    company: proj.snapshot.company, executive: proj.snapshot.executive,
    actions: { ...modelActions, cliStatus }, phase3,
  }));
};

export const renderQuotaBar = (accKey, unifiedQuota) =>
  renderToStaticMarkup(createElement(CliAccountQuotaBar, { accKey, unifiedQuota }));

export const mountComposer = (runtimeView, discoveredIds = ["muse-wonder-1.0", "muse-spark-1.2", "muse-preview"]) => {
  const bag = { states: new Map() };
  let tree = null;
  const actions = {
    ...modelActions,
    discoverModels: async (input) => ({
      ok: true,
      value: {
        resolvedEndpoint: input.endpoint,
        modelsUrl: input.endpoint.replace(/\\/chat\\/completions$/, "/models"),
        models: discoveredIds.map(id => ({ id, displayName: id })),
      },
    }),
  };
  const rerender = () => { tree = expand(createElement(ApiChannelComposer, { runtimeView, actions, showEnableToggle: true }), bag, "cmp"); };
  rerender();
  const find = (pred) => findAll(tree, pred)[0] ?? null;
  const chipBtns = () => findAll(tree, el => el.type === "button" && String(el.props?.className ?? "").includes("pill-choice") && textOf(el).trim().endsWith("×"));
  return {
    manualChipIds: () => chipBtns().map(el => textOf(el).replace(/\s*×$/, "").trim()),
    saveLabel: () => textOf(find(el => el.props?.id === "btn-api-save-channel")).trim(),
    endpointValue: () => String(find(el => el.props?.id === "api-input-endpoint")?.props?.value ?? ""),
    clickPreset: (id) => { find(el => el.props?.["data-preset"] === id)?.props?.onClick?.(); rerender(); },
    removeManualChip: (modelId) => {
      chipBtns().find(el => textOf(el).replace(/\s*×$/, "").trim() === modelId)?.props?.onClick?.(); rerender();
    },
    setSecret: (value) => { find(el => el.props?.id === "api-input-secret")?.props?.onChange?.({ target: { value } }); rerender(); },
    clickDiscover: async () => { await find(el => el.props?.id === "btn-api-discover")?.props?.onClick?.(); rerender(); },
    selectedDiscoveredIds: () => findAll(tree, el => el.props?.["data-discovered-model"] && el.props?.["aria-pressed"] === true)
      .map(el => String(el.props["data-discovered-model"])),
  };
};
`;

let server: ViteDevServer;
let ui: MuseHarness;

before(async () => {
  server = await createServer({
    root: consoleRoot, logLevel: "error", optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false, ws: false },
    plugins: [{
      name: "console-muse-channel-harness",
      resolveId(id) { return id === virtualId || id === statefulReactId ? id : null; },
      load(id) { return id === statefulReactId ? statefulReactSource : id === virtualId ? harnessSource : null; },
      transform(code, id) {
        return id.includes("/src/") && code.includes(`from "react"`) ? code.replaceAll(`from "react"`, `from "${statefulReactId}"`) : null;
      },
    }],
  });
  ui = (await server.ssrLoadModule(virtualId)) as MuseHarness;
});

after(async () => { await server?.close(); });

test("1. Muse 通道元数据、筛选分组、8 档思考标签、workbench-tabs 与 ModelPickerPopover 渲染", () => {
  assert.match(CHANNEL_KIND_LABELS.muse, /Muse Code/);
  assert.match(CHANNEL_KIND_NOTES.muse, /1M 长上下文/);
  assert.equal(isCliChannelKind("muse"), true);
  assert.ok(CLI_CHANNEL_KINDS.includes("muse"));
  assert.equal(resolveChannelFilterGroup({ id: "muse", kind: "muse", name: "Muse Code" }), "muse");
  assert.equal(formatChannelShortBadge({ id: "muse", kind: "muse", name: "Muse Code" }), "MU");
  assert.ok(CHANNEL_CATALOG.some(ch => ch.id === "muse" && ch.kind === "muse"));

  const museLevels = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"] as const;
  const expectedLabels: Record<(typeof museLevels)[number], string> = {
    none: "关闭", minimal: "极简", low: "低", medium: "中", high: "高", xhigh: "极高", max: "最大", ultra: "深度",
  };
  for (const level of museLevels) {
    assert.equal(formatThinkingLabel(level), expectedLabels[level]);
    const meta = getThinkingMeta(level);
    assert.equal(meta.label, expectedLabels[level]);
    assert.ok(meta.hint.length > 0);
  }

  const { runtimeView, cliStatus } = createDefaultDemoRuntime();
  const museModels = demoModelsForCliKind("muse");
  const derived = deriveExecutiveModelCatalog(
    runtimeView,
    museModels.map(m => ({ provider: "muse", model: m.id })),
  );
  const museCh = derived.find(c => c.id === "muse");
  assert.ok(museCh);
  const wonder = museCh.models.find(m => m.id === "muse-wonder-1.0");
  assert.ok(wonder);
  assert.deepEqual(wonder.thinkingLevels, [...museLevels]);
  assert.equal(wonder.defaultThinking, "medium");
  assert.equal(wonder.supportsImageInput, true);

  // workbench-tabs sidebar quota summary labels Muse as "Muse Code"
  const museOnlyCli: CliStatus = {
    ...createOnboardingDemoRuntime().cliStatus,
    muse: cliStatus.muse,
  };
  const sidebarSum = summarizeCliQuotaForSidebar(museOnlyCli);
  assert.equal(sidebarSum.connected, true);
  assert.match(sidebarSum.text, /Muse Code 86%/);

  // ModelPickerPopover renders Muse filter pill & all 8 thinking levels
  const pickerHtml = ui.renderPicker(
    derived,
    { provider: "muse", model: "muse-wonder-1.0", thinking: "ultra", fast: false },
  );
  assert.match(pickerHtml, /data-mp-filter="muse"[^>]*>Muse</);
  for (const lvl of museLevels) {
    assert.match(pickerHtml, new RegExp(`data-mp-effort="${lvl}"`));
  }
  assert.doesNotMatch(pickerHtml, /<select\b/i);
});

test("2. model-presets：5 路官方 CLI（含 Muse Code）、Meta Muse API 预填模型与设置页 5/5 计数", async () => {
  assert.deepEqual(CLI_TOOL_LIST.map(t => t.kind), [...CLI_KINDS]);
  const museCli = CLI_TOOL_LIST.find(t => t.kind === "muse");
  assert.ok(museCli);
  assert.equal(museCli.name, "Muse Code");
  assert.equal(museCli.shortName, "Muse");
  assert.equal(museCli.defaultChannelId, "muse");
  assert.equal(museCli.loginMode, "terminal");
  assert.match(museCli.desc, /1M 长上下文/);

  const museApi = API_PROVIDER_PRESETS.find(p => p.id === "meta-muse");
  assert.ok(museApi);
  assert.equal(museApi.name, "Meta Muse API");
  assert.equal(museApi.defaultEndpoint, "https://api.meta.ai/v1");
  assert.equal(museApi.anonymousDefault, false);
  assert.deepEqual(museApi.defaultModels, ["muse-wonder-1.0", "muse-spark-1.2"]);
  assert.equal(normalizeEndpointPreview(museApi.kind, museApi.defaultEndpoint), "https://api.meta.ai/v1/chat/completions");

  const searchHits = searchSettingsIndex("muse");
  assert.ok(searchHits.some(h => h.id === "api-channels"));
  assert.ok(searchHits.some(h => h.id === "cli-accounts"));

  // ApiChannelComposer consumes preset.defaultModels on selection, supports manual removal, discover merge, and clearing
  const { runtimeView, cliStatus } = createDefaultDemoRuntime();
  const composer = ui.mountComposer(runtimeView);
  assert.deepEqual(composer.manualChipIds(), []);
  assert.equal(composer.saveLabel(), "保存渠道");
  composer.clickPreset("meta-muse");
  assert.equal(composer.endpointValue(), "https://api.meta.ai/v1");
  assert.deepEqual(composer.manualChipIds(), ["muse-wonder-1.0", "muse-spark-1.2"]);
  assert.equal(composer.saveLabel(), "保存渠道（2 个模型）");
  composer.removeManualChip("muse-wonder-1.0");
  assert.deepEqual(composer.manualChipIds(), ["muse-spark-1.2"]);
  assert.equal(composer.saveLabel(), "保存渠道（1 个模型）");
  composer.clickPreset("meta-muse");
  composer.setSecret("meta-test-key");
  await composer.clickDiscover();
  assert.deepEqual(composer.selectedDiscoveredIds(), ["muse-wonder-1.0", "muse-spark-1.2"]);
  assert.equal(composer.saveLabel(), "保存渠道（2 个模型）");
  assert.deepEqual(composer.manualChipIds(), []);
  composer.clickPreset("deepseek");
  assert.deepEqual(composer.manualChipIds(), []);
  assert.equal(composer.saveLabel(), "保存渠道");

  // SettingsModelsPanel renders all 5 CLI cards and dynamic (5/5) count without hardcoded /4
  const accountsHtml = ui.renderSettingsAccounts(runtimeView, cliStatus);
  for (const kind of CLI_KINDS) {
    assert.match(accountsHtml, new RegExp(`data-cli-card="${kind}"`));
  }
  assert.match(accountsHtml, /账号与额度 \(5\/5\)/);
  assert.doesNotMatch(accountsHtml, /\(5\/4\)/);
  assert.match(accountsHtml, /Meta Muse Pro/);
});

test("3. quota-format 与 Demo 运行时/额度完整性：Muse 正常展示 5h+周额度，绝不误判 unsupported", () => {
  const { runtimeView, cliStatus } = createDefaultDemoRuntime();
  const museAcc = runtimeView.accounts.find(a => a.channel === "muse" && a.id === "main");
  assert.ok(museAcc);
  const resolved = resolveAccountUnifiedQuota(museAcc, "muse", cliStatus);
  assert.equal(resolved.state, "available");
  assert.equal(resolved.tier, "Meta Muse Pro");
  assert.equal(pickPrimaryQuotaPercent(resolved.groups), 86);

  // Legacy CliAccountQuota fallback also resolves as available (never unsupported like opencode)
  const { quota: _dropQuota, ...museAccNoQuota } = museAcc;
  const { unifiedQuota: _dropUq, quotaState: _dropQs, ...museCliAccBase } = cliStatus.muse.accounts["muse:main"]!;
  const legacyQuota = demoQuotaForCli("muse");
  assert.ok(legacyQuota);
  const fromLegacy = resolveAccountUnifiedQuota(museAccNoQuota, "muse", {
    ...cliStatus,
    muse: { ...cliStatus.muse, accounts: { "muse:main": { ...museCliAccBase, quota: legacyQuota } } },
  });
  assert.equal(fromLegacy.state, "available");
  assert.deepEqual(fromLegacy.groups, convertLegacyCliQuota(legacyQuota).groups);

  // Logged-in Muse without quota yet must be unchecked, NOT unsupported (unlike opencode)
  const uncheckedMuse = resolveAccountUnifiedQuota(museAccNoQuota, "muse", {
    ...cliStatus,
    muse: { ...cliStatus.muse, accounts: { "muse:main": { ...museCliAccBase, quota: null } } },
  });
  assert.equal(uncheckedMuse.state, "unchecked");

  const quotaHtml = ui.renderQuotaBar("muse:main", resolved);
  assert.match(quotaHtml, /data-cli-quota="muse:main"[^>]*data-cli-quota-state="available"/);
  assert.match(quotaHtml, /5 小时/);
  assert.match(quotaHtml, /每周/);
  assert.match(quotaHtml, /86%/);
  assert.match(quotaHtml, /74%/);

  // Onboarding demo runtime & Meta API discovery & quota refresh include muse
  const onboarding = createOnboardingDemoRuntime();
  assert.equal(onboarding.cliStatus.muse.installed, false);
  assert.equal(onboarding.cliStatus.muse.availableVersion, "1.5.5-R11585.1");

  const discovered = simulateDemoDiscover({
    channelKind: "openai-compatible",
    endpoint: "https://api.meta.ai/v1",
    secret: "meta-demo-key",
  });
  assert.ok(discovered.models.some(m => m.id === "muse-wonder-1.0"));
  assert.ok(discovered.models.some(m => m.id === "muse-spark-1.2"));

  const refreshed = refreshDemoRuntimeQuota(runtimeView, cliStatus, "muse", "main");
  assert.equal(refreshed.refreshedCount, 1);
  assert.equal(refreshed.cliStatus.muse.accounts["muse:main"]?.quotaState, "available");
  assert.ok(createDefaultDemoProjection().cliStatus?.muse.installed);
});

test("4. 静态守卫：修改与新增文件行数、零原生 select、零显式 any 与零危险注入", () => {
  const forbiddenHtmlAttr = new RegExp("dangerously" + "SetInner" + "HTML");
  const files = [
    "src/App.tsx", "src/components/SettingsWorkbench.tsx", "src/api/catalog.ts", "src/api/workbench-tabs.ts",
    "src/api/model-presets.ts", "src/api/quota-format.ts", "src/api/demo-quota.ts", "src/api/demo-runtime.ts",
    "src/api/settings-search.ts", "src/components/ApiChannelComposer.tsx", "src/components/ModelPickerPopover.tsx",
    "src/components/SettingsModelsPanel.tsx", "src/components/CliToolsSection.tsx", "src/components/CliToolCard.tsx",
  ];
  for (const rel of files) {
    const src = readFileSync(join(consoleRoot, rel), "utf8");
    const lines = (src.endsWith("\n") ? src.slice(0, -1) : src).split("\n").length;
    const cap = rel === "src/App.tsx" || rel === "src/components/SettingsWorkbench.tsx" ? 580 : 600;
    assert.ok(lines <= cap, `${rel} exceeds ${cap} lines (${lines})`);
    assert.ok(!src.includes("<select"), `${rel} must not use native <select>`);
    assert.ok(!forbiddenHtmlAttr.test(src), `${rel} must not inject raw HTML`);
    assert.ok(!/(?::\s*any\b|\bas\s+any\b)/.test(src), `${rel} must not use explicit any`);
    assert.ok(!/[ \t]+$/m.test(src), `${rel} must not have trailing whitespace`);
  }
  const testSrc = readFileSync(fileURLToPath(import.meta.url), "utf8");
  const testLines = (testSrc.endsWith("\n") ? testSrc.slice(0, -1) : testSrc).split("\n").length;
  assert.ok(testLines <= 400, `console-muse-channel.test.ts exceeds 400 lines (${testLines})`);
});
