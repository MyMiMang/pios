import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";

interface QrMatrix { readonly size: number; readonly modules: readonly (readonly boolean[])[]; }
interface MountedExtChannels {
  readonly html: string;
  readonly hasAttr: (attr: string, val?: string) => boolean;
  readonly clickAttr: (attr: string, val?: string) => boolean;
  readonly attrValue: (attr: string, val: string, prop: string) => unknown;
}
interface ExtChannelsHarness {
  readonly encodeQrMatrix: (text: string) => QrMatrix | null;
  readonly qrSvgPath: (m: QrMatrix) => string;
  readonly mountExtChannels: () => MountedExtChannels;
  readonly runDemoWeixinQrFlow: () => Promise<{ startQr: string; statuses: readonly string[]; channelOwner: string | null }>;
}

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const consoleRoot = join(repoRoot, "apps/console");
const statefulReactId = "\0extch-stateful-react";
const virtualId = "\0console-ext-channels-harness.tsx";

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
  if (!ctx.states.has(key)) ctx.states.set(key, "ext-" + (++ctx.idSeq));
  return ctx.states.get(key);
}
export function useEffect() { if (!ctx) return RealReact.useEffect(...arguments); }
export function useCallback(fn) { return ctx ? fn : RealReact.useCallback(fn, arguments[1]); }
export function useMemo(fn) { return ctx ? fn() : RealReact.useMemo(fn, arguments[1]); }
`;

const harnessSource = `
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { __setHookCtx } from "${statefulReactId}";
import { encodeQrMatrix, qrSvgPath } from "/src/api/qr-svg.ts";
import { createDefaultDemoProjection } from "/src/api/demo-data.ts";
import { createDemoPhase3 } from "/src/api/demo-phase3.ts";
import { ExtChannelsSection } from "/src/components/ExtChannelsSection.tsx";

export { encodeQrMatrix, qrSvgPath };

const FRAG = Symbol.for("react.fragment");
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

export const mountExtChannels = () => {
  const props = {
    proxies: [],
    phase3: {
      extChannels: [
        {
          id: "ch_wx_1", name: "我的微信 ClawBot", kind: "weixin", enabled: true,
          endpoint: "https://ilinkai.weixin.qq.com", chatId: null, appId: null, accountId: "bot_1@im.bot",
          proxyId: null, hasSecret: true, bidirectional: true, ownerPeerId: "owner_1@im.wechat",
          voiceReplyMode: "on_request", connectionState: "connected", lastInboundAt: null,
          lastTestAt: 1700000000000, lastTestOk: true, lastError: null,
        },
        {
          id: "ch_wx_2", name: "过期微信", kind: "weixin", enabled: true,
          endpoint: "https://ilinkai.weixin.qq.com", chatId: null, appId: null, accountId: "bot_2@im.bot",
          proxyId: null, hasSecret: true, bidirectional: true, ownerPeerId: "owner_2@im.wechat",
          voiceReplyMode: "off", connectionState: "session_expired", lastInboundAt: null,
          lastTestAt: null, lastTestOk: null, lastError: "session_expired",
        },
      ],
      channelBusyKey: null,
      refreshExtChannels: async () => [],
      saveExtChannel: async () => ({ ok: true, value: null }),
      removeExtChannel: async () => true,
      testExtChannel: async () => true,
      sendExtChannelMessage: async () => true,
      startWeixinQr: async () => ({ ok: true, value: { qrcode: "demo_qr", qrcodeUrl: "https://ilinkai.weixin.qq.com/qr/test" } }),
      pollWeixinQr: async () => ({ ok: true, value: { status: "wait" } }),
    },
  };
  const html = renderToStaticMarkup(createElement(ExtChannelsSection, props));
  const bag = { states: new Map(), idSeq: 0 };
  let tree = null;
  const rerender = () => { tree = expand(createElement(ExtChannelsSection, props), bag, "ext"); };
  rerender();
  const match = (attr, val) => (el) => Boolean(el.props && (val === undefined ? el.props[attr] !== undefined : el.props[attr] === val));
  return {
    html,
    hasAttr: (attr, val) => Boolean(findNode(tree, match(attr, val))),
    clickAttr: (attr, val) => { const el = findNode(tree, match(attr, val)); if (!el?.props?.onClick) return false; el.props.onClick(); rerender(); return true; },
    attrValue: (attr, val, prop) => findNode(tree, match(attr, val))?.props?.[prop],
  };
};

export const runDemoWeixinQrFlow = async () => {
  let proj = createDefaultDemoProjection();
  let seq = 0;
  const demo = createDemoPhase3({ get: () => proj, set: n => { proj = n; }, nextId: p => p + "_" + (++seq) });
  const started = await demo.startWeixinQr({});
  const statuses = [];
  let channelOwner = null;
  for (let i = 0; i < 4; i++) {
    const r = await demo.pollWeixinQr({ qrcode: started.qrcode, name: "演示微信" });
    statuses.push(r.status);
    if (r.status === "confirmed") {
      channelOwner = r.ownerPeerId ?? r.channel?.ownerPeerId ?? null;
      break;
    }
  }
  return { startQr: started.qrcode, statuses, channelOwner };
};
`;

let server: ViteDevServer;
let ui: ExtChannelsHarness;

before(async () => {
  server = await createServer({
    root: consoleRoot, logLevel: "error", server: { middlewareMode: true, hmr: false, ws: false }, optimizeDeps: { noDiscovery: true },
    plugins: [{
      name: "console-ext-channels-harness",
      resolveId(id) { return id === virtualId || id === statefulReactId ? id : null; },
      load(id) { return id === statefulReactId ? statefulReactSource : id === virtualId ? harnessSource : null; },
      transform(code, id) { return id.includes("/src/") && code.includes(`from "react"`) ? code.replaceAll(`from "react"`, `from "${statefulReactId}"`) : null; },
    }],
  });
  ui = (await server.ssrLoadModule(virtualId)) as ExtChannelsHarness;
});
after(async () => { await server?.close(); });

test("1. 纯 TS QR 编码器（ISO/IEC 18004 V1..V10）含定位符、定时线、V7+ 对齐符与超长兜底", () => {
  // Short payload -> Version 1 (21x21)
  const v1 = ui.encodeQrMatrix("HELLO");
  assert(v1 && v1.size === 21);
  // Top-left 7x7 finder corners + 3x3 center
  assert.equal(v1.modules[0]?.[0], true);
  assert.equal(v1.modules[3]?.[3], true);
  assert.equal(v1.modules[1]?.[1], false);
  // Dark module at (size - 8, 8)
  assert.equal(v1.modules[v1.size - 8]?.[8], true);
  assert.match(ui.qrSvgPath(v1), /^M\d+,\d+h1v1h-1z/);

  // Long WeChat URL > 134 bytes -> Version 7+ (size >= 45), verifying (6, 22) & (22, 6) alignment patterns!
  const longUrl = "https://ilinkai.weixin.qq.com/qr/login?token=" + "a".repeat(105);
  const v7 = ui.encodeQrMatrix(longUrl);
  assert(v7 && v7.size >= 45);
  // Alignment pattern at (6, 22): center (6,22) dark, inner ring (5,22) light, outer ring (4,22) dark
  assert.equal(v7.modules[6]?.[22], true);
  assert.equal(v7.modules[5]?.[22], false);
  assert.equal(v7.modules[4]?.[22], true);
  assert.equal(v7.modules[22]?.[6], true);
  assert.equal(v7.modules[22]?.[5], false);
  assert.equal(v7.modules[22]?.[4], true);

  // Oversized payload (> 271 bytes) cleanly returns null
  assert.equal(ui.encodeQrMatrix("x".repeat(300)), null);
});

test("2. ExtChannelsSection 渲染四渠道表单、微信扫码区、飞书双模式、按需语音默认项与在线状态标签", () => {
  const view = ui.mountExtChannels();
  assert.match(view.html, /双向已连接/);
  assert.match(view.html, /微信会话过期，请重扫/);
  assert.match(view.html, /语音回复：按需（仅我要求时）/);
  assert.match(view.html, /data-setting-help-tip="true"/);
  assert.doesNotMatch(view.html, /<select[\s>]/i);

  // Open create form -> default WeChat tab with QR panel and on_request voice policy
  assert.equal(view.clickAttr("id", "btn-ext-channel-new"), true);
  assert.equal(view.hasAttr("data-ext-channel-form", "true"), true);
  assert.equal(view.hasAttr("data-weixin-qr-panel", "true"), true);
  assert.equal(view.attrValue("data-voice-reply-option", "on_request", "aria-pressed"), true);

  // Switch to Feishu -> App WS mode vs Webhook mode
  assert.equal(view.clickAttr("data-ext-kind", "feishu"), true);
  assert.equal(view.hasAttr("data-feishu-mode", "app"), true);
  assert.equal(view.hasAttr("id", "input-ext-ch-appid"), true);
  assert.equal(view.hasAttr("data-voice-reply-mode", "true"), true);

  assert.equal(view.clickAttr("data-feishu-mode", "webhook"), true);
  assert.equal(view.hasAttr("id", "input-ext-ch-endpoint"), true);
  assert.equal(view.hasAttr("data-voice-reply-mode", "true"), false);

  // Switch to Telegram -> bidirectional controls restored
  assert.equal(view.clickAttr("data-ext-kind", "telegram"), true);
  assert.equal(view.hasAttr("id", "input-ext-ch-token"), true);
  assert.equal(view.hasAttr("data-voice-reply-mode", "true"), true);

  // Hygiene guard on all new frontend files
  for (const rel of ["src/components/ExtChannelsSection.tsx", "src/components/ExtChannelForm.tsx", "src/components/WeixinQrBindBox.tsx", "src/api/qr-svg.ts"]) {
    const src = readFileSync(join(consoleRoot, rel), "utf8");
    assert.doesNotMatch(src, /<select[\s>]/i, `${rel} 禁含原生 <select>`);
    assert.doesNotMatch(src, /:\s*any\b|\bas\s+any\b/, `${rel} 禁含显式 any`);
  }
});

test("3. 演示模式 demo-phase3 微信扫码流转（wait -> scanned -> confirmed）", async () => {
  const res = await ui.runDemoWeixinQrFlow();
  assert(res.startQr.length > 0);
  assert.deepEqual(res.statuses, ["scanned", "confirmed"]);
  assert(typeof res.channelOwner === "string" && res.channelOwner.includes("@im.wechat"));
});
