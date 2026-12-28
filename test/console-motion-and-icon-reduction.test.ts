import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import { classifyProactiveAckTone } from "../apps/console/src/api/chat-format.ts";
import { closeDialogSmoothly, isDialogClosing, openDialogSmoothly } from "../apps/console/src/utils/motion-exit.ts";

interface CssMotionGuardModule {
  readonly scanCssMotionViolations: (
    cssText: string,
    file?: string,
  ) => readonly { readonly line: number; readonly property: string }[];
}

const guardModuleUrl = new URL("../scripts/css-motion-guard.mjs", import.meta.url).href;
const { scanCssMotionViolations } = (await import(guardModuleUrl)) as CssMotionGuardModule;

interface MotionUiHarness {
  readonly renderPerm: (full: boolean) => string;
  readonly renderFooter: (copied: boolean) => string;
  readonly renderCodeFence: () => string;
  readonly renderStagePanelTitleInTab: (withBadge: boolean) => string;
}

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const consoleRoot = join(repoRoot, "apps/console");
const virtualId = "\0console-motion-and-icon-reduction-harness.tsx";

const harnessSource = `
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ChatPermissionToggle } from "/src/components/ChatPermissionToggle.tsx";
import { MessageFooterBar } from "/src/components/ChatMessageQuote.tsx";
import { MarkdownText } from "/src/components/MarkdownText.tsx";
import { StagePanel } from "/src/components/StagePanel.tsx";

const noop = () => {};
const noopAsync = async () => true;

export const renderPerm = (full) => renderToStaticMarkup(createElement(ChatPermissionToggle, {
  open: false,
  onToggleOpen: noop,
  onClose: noop,
  permissions: {
    full: { enabled: full, rev: 1, updatedAt: 0 },
    busy: false,
    unconfirmed: false,
    refresh: noopAsync,
    setFull: noopAsync,
  },
}));

export const renderFooter = (pinned) => renderToStaticMarkup(createElement(MessageFooterBar, {
  align: "left",
  timeLabel: "12:27",
  copyText: "测试正文内容",
  pinned,
  onCopy: noopAsync,
  onQuote: noop,
}));

export const renderCodeFence = () => renderToStaticMarkup(createElement(MarkdownText, {
  text: "\`\`\`ts\\nconst x = 1;\\n\`\`\`",
}));

export const renderStagePanelTitleInTab = (withBadge) => renderToStaticMarkup(createElement(StagePanel, {
  panelId: "scene",
  title: "现场",
  titleInTab: true,
  badge: withBadge ? createElement("span", { className: "orca-side-badge tabular" }, "2 待确认") : undefined,
}, createElement("div", null, "body")));
`;

let server: ViteDevServer;
let api: MotionUiHarness;

before(async () => {
  server = await createServer({
    root: consoleRoot,
    logLevel: "silent",
    server: { middlewareMode: true, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true },
    plugins: [{
      name: "console-motion-and-icon-reduction-harness",
      resolveId(id) { return id === virtualId ? virtualId : null; },
      load(id) { return id === virtualId ? harnessSource : null; },
    }],
  });
  api = (await server.ssrLoadModule(virtualId)) as MotionUiHarness;
});

after(async () => {
  await server?.close();
});

test("1. CSS 全仓统一动效语言守门：0 布局重排、0 未定义 keyframes、0 全局 0.01ms 核弹、0 窄屏藏图标", () => {
  const stylesDir = join(consoleRoot, "src/styles");
  const cssFiles = readdirSync(stylesDir).filter(f => f.endsWith(".css")).sort();
  assert.ok(cssFiles.includes("motion-primitives.css"));
  assert.ok(cssFiles.includes("composer-toolbar.css"));

  const definedKeyframes = new Set<string>();
  const referencedKeyframes: { file: string; line: number; name: string }[] = [];

  for (const file of cssFiles) {
    const css = readFileSync(join(stylesDir, file), "utf8");
    const lines = css.split("\n");
    assert.ok(lines.length <= 580, `${file} exceeds 580 lines (${lines.length})`);
    assert.deepEqual(scanCssMotionViolations(css, file), [], `${file} violates css-motion-guard`);
    assert.doesNotMatch(css, /\*,\s*\*::before,\s*\*::after\s*\{[^}]*0\.01ms/s, `${file} must not reset all motion to 0.01ms`);
    assert.doesNotMatch(css, /\.icon-action\s+svg\s*\{\s*display:\s*none/i, `${file} must not hide icons on narrow screens`);

    for (const m of css.matchAll(/@keyframes\s+([a-zA-Z0-9_-]+)/g)) {
      definedKeyframes.add(m[1]!);
    }
    lines.forEach((line, idx) => {
      const m = line.match(/animation(?:-name)?\s*:\s*([a-zA-Z0-9_-]+)/);
      if (m && !["none", "inherit", "initial", "var"].includes(m[1]!)) {
        referencedKeyframes.push({ file, line: idx + 1, name: m[1]! });
      }
      if (/(transition|animation)\s*:/.test(line) && /\b\d+(?:\.\d+)?m?s\b/.test(line) && !/var\(--dur-/.test(line)) {
        assert.fail(`${file}:${idx + 1} has hardcoded timing outside tokens: ${line.trim()}`);
      }
    });
  }

  for (const ref of referencedKeyframes) {
    assert.ok(definedKeyframes.has(ref.name), `${ref.file}:${ref.line} references undefined @keyframes ${ref.name}`);
  }
});

test("2. 图标化契约：权限键安全非对称显隐、消息/代码纯图标操作栏 + role=status、右栏重复标题消解", () => {
  const stdPerm = api.renderPerm(false);
  assert.match(stdPerm, /data-perm-mode="standard"/);
  assert.match(stdPerm, /aria-label="权限模式：标准确认"/);
  assert.doesNotMatch(stdPerm, /composer-perm-label/);

  const fullPerm = api.renderPerm(true);
  assert.match(fullPerm, /data-perm-mode="full"/);
  assert.match(fullPerm, /class="composer-perm-label">全权</);
  assert.match(fullPerm, /class="composer-perm-dot"/);

  const footerHtml = api.renderFooter(false);
  assert.match(footerHtml, /data-msg-action="copy"/);
  assert.match(footerHtml, /data-msg-action="quote"/);
  assert.match(footerHtml, /class="msg-footer-btn is-icon-only"/);
  assert.match(footerHtml, /role="status"/);
  assert.doesNotMatch(footerHtml, /><span>复制<\/span>|<span>引用<\/span>/);

  const codeHtml = api.renderCodeFence();
  assert.match(codeHtml, /class="md-copy-btn"/);
  assert.match(codeHtml, /aria-label="复制代码"/);
  assert.match(codeHtml, /role="status"/);

  const panelNoBadge = api.renderStagePanelTitleInTab(false);
  assert.match(panelNoBadge, /is-title-in-tab is-head-empty/);
  assert.match(panelNoBadge, /class="stage-panel-head"/);

  const panelWithBadge = api.renderStagePanelTitleInTab(true);
  assert.match(panelWithBadge, /is-title-in-tab"/);
  assert.doesNotMatch(panelWithBadge, /is-head-empty/);
  assert.match(panelWithBadge, /2 待确认/);
});

test("3. classifyProactiveAckTone 精确系统终态识别且不误伤正常提醒内容", () => {
  assert.equal(classifyProactiveAckTone("记下了，明天 15:00 提醒你交房租。"), "ok");
  assert.equal(classifyProactiveAckTone("已设提醒：明天 09:00 提醒你排查登录失败问题"), "ok");
  assert.equal(classifyProactiveAckTone("记下了，明天 09:00 提醒你：复盘昨晚执行失败。"), "ok");
  assert.equal(classifyProactiveAckTone("已设提醒：下午提醒我核对超时告警配置"), "ok");
  assert.equal(
    classifyProactiveAckTone("剩余步骤未继续。无法监听真人键鼠让权信号，请检查辅助功能权限后重试。"),
    "warn",
  );
  assert.equal(classifyProactiveAckTone("记下了，明天 09:00 提醒你：复盘。；本机动作未执行。"), "warn");
  assert.equal(classifyProactiveAckTone("前面的步骤已有结果；剩余步骤未继续。"), "warn");
  assert.equal(classifyProactiveAckTone("无法确认电脑当前状态，本机动作未执行。"), "warn");
  assert.equal(classifyProactiveAckTone("执行失败：工具返回超时。"), "warn");
  assert.equal(classifyProactiveAckTone("提醒时间已经过去，未设置提醒。"), "warn");
});

test("4. 弹窗退场行为回归：Esc → Enter 期间 inert+data-closing 拦截提交，并发关闭 A→重开→关闭 B 不误杀 B", async () => {
  interface FakeDialog {
    open: boolean;
    inert: boolean;
    closeCount: number;
    showCount: number;
    attrs: Map<string, string>;
    pendingAnimations: Array<{ finished: Promise<void> }>;
    setAttribute(name: string, value: string): void;
    removeAttribute(name: string): void;
    hasAttribute(name: string): boolean;
    showModal(): void;
    close(): void;
    getAnimations(): Array<{ finished: Promise<void> }>;
  }

  const createDeferred = () => {
    let resolve!: () => void;
    const promise = new Promise<void>(r => { resolve = r; });
    return { promise, resolve };
  };

  const makeFakeDialog = (): FakeDialog => {
    const d: FakeDialog = {
      open: false,
      inert: false,
      closeCount: 0,
      showCount: 0,
      attrs: new Map(),
      pendingAnimations: [],
      setAttribute(name, value) { this.attrs.set(name, value); },
      removeAttribute(name) { this.attrs.delete(name); },
      hasAttribute(name) { return this.attrs.has(name); },
      showModal() { this.open = true; this.showCount += 1; },
      close() { this.open = false; this.closeCount += 1; },
      getAnimations() { return this.pendingAnimations; },
    };
    return d;
  };

  // (a) Esc → Enter during closing: inert=true & isDialogClosing=true immediately block submit
  const dlg1 = makeFakeDialog();
  const anim1 = createDeferred();
  dlg1.pendingAnimations = [{ finished: anim1.promise }];
  openDialogSmoothly(dlg1 as unknown as HTMLDialogElement);
  assert.equal(dlg1.open, true);
  assert.equal(dlg1.inert, false);
  assert.equal(isDialogClosing(dlg1 as unknown as HTMLDialogElement), false);

  const closing1 = closeDialogSmoothly(dlg1 as unknown as HTMLDialogElement, 5000);
  assert.equal(dlg1.inert, true, "退场期间必须立刻置 inert=true 阻止聚焦与 Enter/点击");
  assert.equal(dlg1.hasAttribute("data-closing"), true);
  assert.equal(isDialogClosing(dlg1 as unknown as HTMLDialogElement), true);

  let submitted = 0;
  const simulateEnterSubmit = () => {
    if (isDialogClosing(dlg1 as unknown as HTMLDialogElement) || dlg1.inert) return;
    submitted += 1;
  };
  simulateEnterSubmit();
  assert.equal(submitted, 0, "Esc 后退场期间按 Enter 绝不能触发提交");
  assert.equal(dlg1.closeCount, 0);

  anim1.resolve();
  await closing1;
  assert.equal(dlg1.closeCount, 1);
  assert.equal(dlg1.open, false);
  assert.equal(dlg1.inert, false);
  assert.equal(dlg1.hasAttribute("data-closing"), false);

  // (b) Concurrent race: Close A → Reopen → Close B; A finishing early must NEVER close B
  const dlg2 = makeFakeDialog();
  openDialogSmoothly(dlg2 as unknown as HTMLDialogElement);

  const animA = createDeferred();
  dlg2.pendingAnimations = [{ finished: animA.promise }];
  const closeA = closeDialogSmoothly(dlg2 as unknown as HTMLDialogElement, 5000);
  assert.equal(dlg2.inert, true);
  assert.equal(dlg2.hasAttribute("data-closing"), true);

  // Reopen mid-exit cancels Close A and restores interactivity
  openDialogSmoothly(dlg2 as unknown as HTMLDialogElement);
  assert.equal(dlg2.open, true);
  assert.equal(dlg2.inert, false);
  assert.equal(dlg2.hasAttribute("data-closing"), false);

  // Start Close B with a slower animation
  const animB = createDeferred();
  dlg2.pendingAnimations = [{ finished: animB.promise }];
  const closeB = closeDialogSmoothly(dlg2 as unknown as HTMLDialogElement, 5000);
  assert.equal(dlg2.inert, true);
  assert.equal(dlg2.hasAttribute("data-closing"), true);

  // Close A resolves first — must be ignored by token check
  animA.resolve();
  await closeA;
  assert.equal(dlg2.closeCount, 0, "旧关闭 A 结束后绝不能误关快速重开后的 B");
  assert.equal(dlg2.open, true);
  assert.equal(dlg2.inert, true);
  assert.equal(dlg2.hasAttribute("data-closing"), true);

  // Close B resolves — closes cleanly
  animB.resolve();
  await closeB;
  assert.equal(dlg2.closeCount, 1);
  assert.equal(dlg2.open, false);
  assert.equal(dlg2.inert, false);
  assert.equal(dlg2.hasAttribute("data-closing"), false);
});

test("5. 6 项审查修复静态与交互源码契约（退场快照、取消拖拽回滚、子项监听与 Toast 退场）", () => {
  const inspSrc = readFileSync(join(consoleRoot, "src/components/OrcaInspector.tsx"), "utf8");
  assert.match(inspSrc, /requestAnimationFrame\(flushDragWidthToDom\)/);
  assert.match(inspSrc, /dragStartWidthRef/);
  assert.match(inspSrc, /onPointerCancel=\{handleResizerCancel\}/);
  assert.match(inspSrc, /onLostPointerCapture=\{handleResizerCancel\}/);
  const cancelBody = inspSrc.slice(inspSrc.indexOf("const handleResizerCancel"), inspSrc.indexOf("return ("));
  assert.doesNotMatch(cancelBody, /onResizeStageWidth/, "取消拖拽/丢捕获绝不能落盘宽度");

  const slideSrc = readFileSync(join(consoleRoot, "src/hooks/useSlidingIndicator.ts"), "utf8");
  assert.match(slideSrc, /offsetLeft/);
  assert.match(slideSrc, /scrollWidth/);
  assert.match(slideSrc, /Array\.from\(host\.children\)/);
  assert.match(slideSrc, /ro\.observe\(child\)/);

  const appSrc = readFileSync(join(consoleRoot, "src/App.tsx"), "utf8");
  assert.match(appSrc, /actionDialogsPresence = usePresence\(/);
  assert.match(appSrc, /orgDialogsPresence = usePresence\(isOrgModal, 260\)/);
  assert.match(appSrc, /\{actionDialogsPresence\.rendered && \(/);
  assert.match(appSrc, /\{orgDialogsPresence\.rendered && \(/);

  const actionSrc = readFileSync(join(consoleRoot, "src/components/ActionDialogs.tsx"), "utf8");
  assert.match(actionSrc, /snapshotModal/);
  assert.match(actionSrc, /isDialogClosing\(dlgRef\.current\)/);

  const deptSrc = readFileSync(join(consoleRoot, "src/components/DepartmentManageDialogs.tsx"), "utf8");
  assert.match(deptSrc, /snapshotModal/);
  assert.match(deptSrc, /isDialogClosing\(dlgRef\.current\)/);
  assert.match(deptSrc, /addEventListener\("cancel", onCancel\)/);

  const fullSrc = readFileSync(join(consoleRoot, "src/components/FullAccessConfirmDialog.tsx"), "utf8");
  assert.match(fullSrc, /if \(open\)\s*\{[\s\S]*openDialogSmoothly\(dlg\)/);
  assert.match(fullSrc, /!isDialogClosing\(ref\.current\)/);

  const tokensSrc = readFileSync(join(consoleRoot, "src/styles/tokens.css"), "utf8");
  assert.match(tokensSrc, /\.toast-pill\[data-state="exiting"\][\s\S]*pios-motion-pop-out/);
  assert.match(tokensSrc, /\.toast-pill\[data-state="exiting"\][\s\S]*pios-motion-fade-out/);
});
