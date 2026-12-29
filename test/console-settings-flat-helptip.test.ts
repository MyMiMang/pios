import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";

interface CssMotionViolation { readonly file: string; readonly line: number; readonly context: string; readonly property: string; readonly snippet: string; }
interface MountedTip {
  readonly html: string; readonly expanded: () => boolean; readonly dismissed: () => boolean;
  readonly clickBtn: () => boolean; readonly pressEscape: () => boolean;
}
interface MountedGeneral {
  readonly html: string; readonly hasAttr: (attr: string, val?: string) => boolean;
  readonly clickSubTab: (tab: "all" | "core" | "voice" | "automation") => boolean;
}
interface FlatSettingsHarness {
  readonly mountHelpTip: (text: string, label?: string, align?: "left" | "center" | "right") => MountedTip;
  readonly mountGeneral: () => MountedGeneral;
}

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const consoleRoot = join(repoRoot, "apps/console");
const statefulReactId = "\0flat-stateful-react";
const virtualId = "\0console-settings-flat-harness.tsx";
const { scanCssMotionViolations } = (await import(new URL("../scripts/css-motion-guard.mjs", import.meta.url).href)) as {
  readonly scanCssMotionViolations: (cssText: string, file?: string) => readonly CssMotionViolation[];
};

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
export function useRef(init) {
  if (!ctx) return RealReact.useRef(init);
  const key = slot();
  if (!ctx.states.has(key)) ctx.states.set(key, { current: init });
  return ctx.states.get(key);
}
export function useId() {
  if (!ctx) return RealReact.useId();
  const key = slot();
  if (!ctx.states.has(key)) ctx.states.set(key, "tip-" + (++ctx.idSeq));
  return ctx.states.get(key);
}
export function useEffect() { if (!ctx) return RealReact.useEffect(...arguments); }
export function useLayoutEffect() { if (!ctx) return RealReact.useLayoutEffect(...arguments); }
export function useCallback(fn) { return ctx ? fn : RealReact.useCallback(fn, arguments[1]); }
export function useMemo(fn) { return ctx ? fn : RealReact.useMemo(fn, arguments[1]); }
export function useContext(c) { return ctx ? c._currentValue : RealReact.useContext(c); }
`;

const harnessSource = `
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { __setHookCtx } from "${statefulReactId}";
import { createDefaultDemoProjection } from "/src/api/demo-data.ts";
import { SettingHelpTip } from "/src/components/SettingHelpTip.tsx";
import { SettingsGeneralPanel } from "/src/components/SettingsGeneralPanel.tsx";

const noop = () => {}, noopAsync = async () => null, FRAG = Symbol.for("react.fragment");
function expand(node, bag, path) {
  if (node == null || typeof node !== "object") return node;
  if (Array.isArray(node)) return node.map((c, i) => expand(c, bag, path + "[" + i + "]"));
  if (typeof node.type === "function") {
    const prev = { states: bag.states, path: path + "/" + (node.type.name || "Fn"), cursor: 0, idSeq: bag.idSeq };
    __setHookCtx(prev);
    let rendered;
    try { rendered = node.type(node.props); } finally { bag.idSeq = prev.idSeq; __setHookCtx(null); }
    return expand(rendered, bag, prev.path);
  }
  if (node.type === FRAG) return expand(node.props?.children, bag, path + "/F");
  if (node.props && node.props.children !== undefined) {
    return { ...node, props: { ...node.props, children: expand(node.props.children, bag, path + "/" + String(node.type)) } };
  }
  return node;
}
function findNode(node, pred) {
  if (!node || typeof node !== "object") return null;
  if (Array.isArray(node)) { for (const x of node) { const h = findNode(x, pred); if (h) return h; } return null; }
  if (pred(node)) return node;
  return node.props && node.props.children !== undefined ? findNode(node.props.children, pred) : null;
}

export const mountHelpTip = (text, label, align) => {
  const html = renderToStaticMarkup(createElement(SettingHelpTip, { text, label, align }));
  const bag = { states: new Map(), idSeq: 0 };
  let tree = null;
  const rerender = () => { tree = expand(createElement(SettingHelpTip, { text, label, align }), bag, "tip"); };
  rerender();
  const btn = () => findNode(tree, el => el.props?.["data-setting-help-tip"] === "true");
  return {
    html,
    expanded: () => btn()?.props?.["aria-expanded"] === true,
    dismissed: () => String(tree?.props?.className ?? "").includes("is-dismissed"),
    clickBtn: () => { const el = btn(); if (!el?.props?.onClick) return false; el.props.onClick(); rerender(); return true; },
    pressEscape: () => { const el = btn(); if (!el?.props?.onKeyDown) return false; el.props.onKeyDown({ key: "Escape", stopPropagation: noop }); rerender(); return true; },
  };
};

export const mountGeneral = () => {
  const demo = createDefaultDemoProjection();
  const props = {
    isDemo: true, settings: demo.settings, toolPolicy: demo.toolPolicy, policySavingKey: null,
    permissions: { full: { enabled: false, rev: 1, covers: [], stillAsks: [], guards: [], unavailable: [] }, busy: false, unconfirmed: false, feedback: null, refresh: noopAsync, setFull: async () => false, clearFeedback: noop },
    piSettings: { workspaceDir: { path: "/tmp/pios-ws", defaultPath: "/tmp/pios-ws", isCustom: false, isGitRepo: false, agentsFiles: [], projects: [] }, workspaceBusy: false, refreshWorkspaceDir: noopAsync, saveWorkspaceDir: async () => ({ ok: true, value: null }) },
    phase3: {
      routines: [], routineBusyKey: null, refreshRoutines: async () => [], saveRoutine: async () => ({ ok: false, message: "" }), toggleRoutine: async () => false, removeRoutine: async () => false, runRoutineNow: async () => false,
      proactiveItems: [], proactiveDeliveries: [], proactivePolicy: null, proactiveFilter: "active", proactiveBusyKey: null, refreshProactive: noopAsync,
      voiceConfig: null, voiceBusyKey: null, speakingId: null, refreshVoiceConfig: noopAsync, saveVoiceConfig: async () => ({ ok: false, message: "" }), speakText: async () => false, stopAudio: noop, transcribeAudio: noopAsync,
      extChannels: [], channelBusyKey: null, refreshExtChannels: async () => [],
    },
    roleOptions: [], proxies: [], themePref: "dark",
    onSetTheme: noop, onToggleToolSwitch: noop, onNavigateTools: noop, platform: "macos",
  };
  const html = renderToStaticMarkup(createElement(SettingsGeneralPanel, props));
  const bag = { states: new Map(), idSeq: 0 };
  let tree = null;
  const rerender = () => { tree = expand(createElement(SettingsGeneralPanel, props), bag, "gen"); };
  rerender();
  const matchAttr = (attr, val) => (el) => Boolean(el.props && (val === undefined ? el.props[attr] !== undefined : el.props[attr] === val));
  return {
    html,
    hasAttr: (attr, val) => Boolean(findNode(tree, matchAttr(attr, val))),
    clickSubTab: (tab) => { const el = findNode(tree, matchAttr("data-general-subtab", tab)); if (!el?.props?.onClick) return false; el.props.onClick(); rerender(); return true; },
  };
};
`;

let server: ViteDevServer;
let ui: FlatSettingsHarness;

before(async () => {
  server = await createServer({
    root: consoleRoot, logLevel: "error", server: { middlewareMode: true, hmr: false, ws: false }, optimizeDeps: { noDiscovery: true },
    plugins: [{
      name: "console-settings-flat-harness",
      resolveId(id) { return id === virtualId || id === statefulReactId ? id : null; },
      load(id) { return id === statefulReactId ? statefulReactSource : id === virtualId ? harnessSource : null; },
      transform(code, id) { return id.includes("/src/") && code.includes(`from "react"`) ? code.replaceAll(`from "react"`, `from "${statefulReactId}"`) : null; },
    }],
  });
  ui = (await server.ssrLoadModule(virtualId)) as FlatSettingsHarness;
});
after(async () => { await server?.close(); });

test("1. SettingHelpTip SSR 无障碍绑定（role=tooltip / aria-describedby）与点击展开 / Escape 收起", () => {
  const tip = ui.mountHelpTip("音频仅在内存转写，不落盘留存。", "语音隐私说明", "center");
  assert.match(tip.html, /data-setting-help-tip="true"/);
  assert.match(tip.html, /aria-label="语音隐私说明"/);
  assert.match(tip.html, /aria-expanded="false"/);
  assert.match(tip.html, /role="tooltip"/);
  assert.match(tip.html, /is-align-center/);
  assert.match(tip.html, /音频仅在内存转写，不落盘留存。/);

  const describedBy = tip.html.match(/aria-describedby="([^"]+)"/)?.[1];
  const tooltipId = tip.html.match(/id="([^"]+)"[^>]*role="tooltip"/)?.[1];
  assert.ok(describedBy && tooltipId && describedBy === tooltipId, "aria-describedby 必须与 tooltip id 严格绑定");

  assert.equal(tip.expanded(), false);
  assert.equal(tip.clickBtn(), true);
  assert.equal(tip.expanded(), true);
  assert.equal(tip.pressEscape(), true);
  assert.equal(tip.expanded(), false);
  assert.equal(tip.dismissed(), true);
  assert.equal(tip.clickBtn(), true);
  assert.equal(tip.expanded(), true);
  assert.equal(tip.dismissed(), false);
});

test("2. SettingsGeneralPanel 分段筛选条默认展示全部，点击「语音 / 通用与权限 / 提醒与定时」精准切换", () => {
  const view = ui.mountGeneral();
  assert.match(view.html, /data-general-subtab-bar="true"/);
  assert.match(view.html, /data-setting-help-tip="true"/);
  assert.doesNotMatch(view.html, /<select[\s>]/i);

  for (const attr of ["data-workspace-dir-card", "data-permissions-unified", "data-settings-proactive", "data-settings-routines", "data-settings-voice"]) {
    assert.equal(view.hasAttr(attr), true, `默认「全部」应显示 ${attr}`);
  }

  assert.equal(view.clickSubTab("voice"), true);
  assert.equal(view.hasAttr("data-settings-voice"), true);
  assert.equal(view.hasAttr("data-permissions-unified"), false);
  assert.equal(view.hasAttr("data-settings-proactive"), false);

  assert.equal(view.clickSubTab("core"), true);
  assert.equal(view.hasAttr("data-workspace-dir-card"), true);
  assert.equal(view.hasAttr("data-permissions-unified"), true);
  assert.equal(view.hasAttr("data-settings-voice"), false);
  assert.equal(view.hasAttr("data-settings-proactive"), false);

  assert.equal(view.clickSubTab("automation"), true);
  assert.equal(view.hasAttr("data-settings-proactive"), true);
  assert.equal(view.hasAttr("data-settings-routines"), true);
  assert.equal(view.hasAttr("data-settings-voice"), false);
  assert.equal(view.hasAttr("data-permissions-unified"), false);

  assert.equal(view.clickSubTab("all"), true);
  assert.equal(view.hasAttr("data-settings-voice"), true);
  assert.equal(view.hasAttr("data-permissions-unified"), true);
  assert.equal(view.hasAttr("data-settings-proactive"), true);
});

test("3. 静态守卫：settings-flat.css 加载顺序、无框扁平覆盖、零 <select> / 零 any / 零回流动效与行数红线", () => {
  const styleCss = readFileSync(join(consoleRoot, "src/style.css"), "utf8");
  const orcaPos = styleCss.indexOf(`@import "./styles/orca-settings.css";`);
  const flatPos = styleCss.indexOf(`@import "./styles/settings-flat.css";`);
  assert.ok(orcaPos >= 0 && flatPos > orcaPos, "settings-flat.css 必须挂载在 orca-settings.css 之后");

  const flatCss = readFileSync(join(consoleRoot, "src/styles/settings-flat.css"), "utf8");
  const countLines = (s: string) => (s.endsWith("\n") ? s.slice(0, -1) : s).split("\n").length;
  assert.ok(countLines(flatCss) <= 220, `settings-flat.css 超过 220 行: ${countLines(flatCss)}`);
  assert.match(flatCss, /\.settings-inner > \.set-card[\s\S]*?\.settings-inner \.fa-card\s*\{[\s\S]*?background:\s*transparent;[\s\S]*?border:\s*none;[\s\S]*?border-radius:\s*0;/);
  assert.match(flatCss, /\.settings-inner \.voice-asr-section[\s\S]*?\.settings-inner \.fold-steps\s*\{[\s\S]*?background:\s*transparent;/);
  assert.deepEqual(scanCssMotionViolations(flatCss, "apps/console/src/styles/settings-flat.css"), []);

  const tipSrc = readFileSync(join(consoleRoot, "src/components/SettingHelpTip.tsx"), "utf8");
  assert.ok(countLines(tipSrc) <= 140, `SettingHelpTip.tsx 超过 140 行: ${countLines(tipSrc)}`);
  for (const rel of ["src/components/SettingHelpTip.tsx", "src/components/SettingsGeneralPanel.tsx", "src/components/SettingsFullAccessCard.tsx", "src/components/WorkspaceDirCard.tsx"]) {
    const src = readFileSync(join(consoleRoot, rel), "utf8");
    assert.doesNotMatch(src, /<select[\s>]/i, `${rel} 禁含原生 <select>`);
    assert.doesNotMatch(src, /:\s*any\b|\bas\s+any\b/, `${rel} 禁含显式 any`);
  }
});
