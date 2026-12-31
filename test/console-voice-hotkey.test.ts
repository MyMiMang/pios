import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import type { LocalKwsStatusView, VoiceConfigPatch, VoiceConfigView } from "@pios/contracts";
import { voiceHotkeySet, type VoiceHotkeyReply } from "../apps/console/src/api/native-bridge.ts";
import type { ConsolePlatform } from "../apps/console/src/api/platform.ts";
import {
  applyVoiceHotkeyChange, formatVoiceHotkeyBridgeError, formatVoiceHotkeySyncWarning,
} from "../apps/console/src/state/useVoiceWakeAndHotkey.ts";

interface KeyEventSample {
  readonly code: string;
  readonly key?: string;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
  readonly isComposing?: boolean;
  readonly keyCode?: number;
}

interface CaptureResult {
  readonly kind: "ignore" | "cancel" | "invalid" | "valid";
  readonly shortcut?: string;
  readonly message?: string;
}

interface HotkeyUiHarness {
  readonly formatVoiceHotkeyDisplay: (shortcut: string | null | undefined, platform: ConsolePlatform) => string;
  readonly captureVoiceHotkeyFromKeyEvent: (ev: KeyEventSample, platform: ConsolePlatform) => CaptureResult;
  readonly renderWakeSection: (props: {
    readonly platform: ConsolePlatform;
    readonly hotkeyEnabled?: boolean;
    readonly hotkeyShortcut?: string | null;
    readonly hotkeyError?: string | null;
    readonly withSaveHandler?: boolean;
  }) => string;
  readonly renderSettingsCard: (cfg: VoiceConfigView, platform?: ConsolePlatform) => string;
}

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const consoleRoot = join(repoRoot, "apps/console");
const virtualId = "\0console-voice-hotkey-harness.tsx";

const harnessSource = `
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { VoiceSettingsCard } from "/src/components/VoiceSettingsCard.tsx";
import {
  captureVoiceHotkeyFromKeyEvent, formatVoiceHotkeyDisplay, VoiceWakeSection,
} from "/src/components/VoiceWakeSection.tsx";

export { captureVoiceHotkeyFromKeyEvent, formatVoiceHotkeyDisplay };

const noop = () => {};
const noopAsync = async () => null;
const defaultKws = {
  supported: true, state: "not_installed", installed: false, runtimeInstalled: false, sizeMb: 31, progress: null, error: null,
};

export const renderWakeSection = ({
  platform,
  hotkeyEnabled = true,
  hotkeyShortcut = null,
  hotkeyError = null,
  withSaveHandler = true,
}) => renderToStaticMarkup(createElement(VoiceWakeSection, {
  platform,
  voiceEnabled: true,
  hotkeyEnabled,
  hotkeyShortcut,
  hotkeyError,
  wakeWordEnabled: false,
  wakeWordPhrase: "nihao_paisi",
  status: defaultKws,
  busyKey: null,
  configBusy: false,
  defaultProxyId: null,
  proxies: [],
  onToggleHotkey: noop,
  ...(withSaveHandler ? { onSaveHotkeyShortcut: noopAsync } : {}),
  onToggleWakeWord: noop,
  onSelectPhrase: noop,
  onInstallKws: noopAsync,
  onCancelKws: noopAsync,
  onUninstallKws: noopAsync,
}));

export const renderSettingsCard = (cfg, platform = "macos") => {
  const phase3 = {
    voiceConfig: cfg, voiceBusyKey: null, speakingId: null,
    localAsrStatus: cfg.localAsrStatus ?? null, localAsrBusy: null,
    localTtsStatus: cfg.localTtsStatus ?? null, localTtsBusy: null,
    localKwsStatus: cfg.localKwsStatus ?? defaultKws, localKwsBusy: null,
    refreshVoiceConfig: noopAsync,
    saveVoiceConfig: async (patch) => ({ ok: true, value: { ...cfg, ...patch } }),
    speakText: async () => true, stopAudio: noop, transcribeAudio: noopAsync,
    refreshLocalAsrStatus: noopAsync, installLocalAsr: noopAsync, cancelLocalAsr: noopAsync, uninstallLocalAsr: noopAsync, selectLocalAsrModel: async () => true,
    refreshLocalTtsStatus: noopAsync, installLocalTts: noopAsync, cancelLocalTts: noopAsync, uninstallLocalTts: noopAsync, selectLocalTtsModel: async () => true,
    refreshLocalKwsStatus: noopAsync, installLocalKws: noopAsync, cancelLocalKws: noopAsync, uninstallLocalKws: noopAsync,
  };
  return renderToStaticMarkup(createElement(VoiceSettingsCard, { phase3, proxies: [], platform }));
};
`;

let server: ViteDevServer;
let ui: HotkeyUiHarness;

before(async () => {
  server = await createServer({
    root: consoleRoot,
    logLevel: "error",
    server: { middlewareMode: true, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true },
    plugins: [{
      name: "console-voice-hotkey-harness",
      resolveId: id => (id === virtualId ? virtualId : null),
      load: id => (id === virtualId ? harnessSource : null),
    }],
  });
  ui = (await server.ssrLoadModule(virtualId)) as HotkeyUiHarness;
});

after(async () => { await server?.close(); });

function keyEv(patch: Partial<KeyEventSample> & { readonly code: string }): KeyEventSample {
  return { metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...patch };
}

function makeVoiceConfig(patch: Partial<VoiceConfigView> = {}): VoiceConfigView {
  const kws: LocalKwsStatusView = {
    supported: true, state: "not_installed", installed: false, runtimeInstalled: false, sizeMb: 31, progress: null, error: null,
  };
  return {
    enabled: true,
    ttsMode: "macos_say",
    ttsVoice: "Ting-Ting",
    sttMode: "local_onnx",
    wakeWordEnabled: false,
    wakeWordPhrase: "nihao_paisi",
    hotkeyEnabled: true,
    hotkeyShortcut: null,
    localKwsStatus: kws,
    localLocale: "zh-CN",
    endpoint: "https://api.openai.com/v1",
    ttsModel: "tts-1",
    sttModel: "whisper-1",
    proxyId: null,
    hasApiKey: false,
    ...patch,
  };
}

test("1. captureVoiceHotkeyFromKeyEvent 按物理 ev.code 解析组合键并拦截 IME/修饰键/Esc/系统禁区", () => {
  // macOS Option+V / Option+Space 规避 ev.key 特殊字符（√ / \u00a0）
  assert.deepEqual(
    ui.captureVoiceHotkeyFromKeyEvent(keyEv({ code: "KeyV", key: "√", altKey: true }), "macos"),
    { kind: "valid", shortcut: "Option+V" },
  );
  assert.deepEqual(
    ui.captureVoiceHotkeyFromKeyEvent(keyEv({ code: "Space", key: "\u00a0", altKey: true }), "macos"),
    { kind: "valid", shortcut: "Option+Space" },
  );
  assert.deepEqual(
    ui.captureVoiceHotkeyFromKeyEvent(keyEv({ code: "KeyV", key: "V", metaKey: true, shiftKey: true }), "macos"),
    { kind: "valid", shortcut: "Cmd+Shift+V" },
  );
  assert.deepEqual(
    ui.captureVoiceHotkeyFromKeyEvent(keyEv({ code: "Digit9", key: "9", ctrlKey: true }), "macos"),
    { kind: "valid", shortcut: "Ctrl+9" },
  );
  assert.deepEqual(
    ui.captureVoiceHotkeyFromKeyEvent(keyEv({ code: "F8", key: "F8", altKey: true }), "macos"),
    { kind: "valid", shortcut: "Option+F8" },
  );

  // Windows Ctrl+Shift+Space / Alt+K
  assert.deepEqual(
    ui.captureVoiceHotkeyFromKeyEvent(keyEv({ code: "Space", key: " ", ctrlKey: true, shiftKey: true }), "windows"),
    { kind: "valid", shortcut: "Ctrl+Shift+Space" },
  );
  assert.deepEqual(
    ui.captureVoiceHotkeyFromKeyEvent(keyEv({ code: "KeyK", key: "k", altKey: true }), "windows"),
    { kind: "valid", shortcut: "Alt+K" },
  );

  // IME 组合态忽略
  assert.deepEqual(
    ui.captureVoiceHotkeyFromKeyEvent(keyEv({ code: "KeyV", altKey: true, isComposing: true }), "macos"),
    { kind: "ignore" },
  );
  assert.deepEqual(
    ui.captureVoiceHotkeyFromKeyEvent(keyEv({ code: "KeyV", altKey: true, keyCode: 229 }), "macos"),
    { kind: "ignore" },
  );

  // 仅按修饰键忽略
  for (const modCode of ["MetaLeft", "MetaRight", "ControlLeft", "ControlRight", "AltLeft", "AltRight", "ShiftLeft", "ShiftRight"]) {
    assert.deepEqual(
      ui.captureVoiceHotkeyFromKeyEvent(keyEv({ code: modCode, metaKey: modCode.startsWith("Meta"), altKey: modCode.startsWith("Alt") }), "macos"),
      { kind: "ignore" },
    );
  }

  // 无修饰键 Esc 取消；带修饰键 Esc 判非法而非取消
  assert.deepEqual(
    ui.captureVoiceHotkeyFromKeyEvent(keyEv({ code: "Escape", key: "Escape" }), "macos"),
    { kind: "cancel" },
  );
  assert.equal(
    ui.captureVoiceHotkeyFromKeyEvent(keyEv({ code: "Escape", key: "Escape", altKey: true }), "macos").kind,
    "invalid",
  );

  // 系统禁区与非法组合拦截，且不暴露内部英文错误码
  const forbidden: readonly (readonly [KeyEventSample, ConsolePlatform])[] = [
    [keyEv({ code: "KeyC", metaKey: true }), "macos"],
    [keyEv({ code: "KeyC", ctrlKey: true }), "windows"],
    [keyEv({ code: "KeyQ", metaKey: true }), "macos"],
    [keyEv({ code: "Space", metaKey: true }), "macos"],
    [keyEv({ code: "KeyA", shiftKey: true }), "macos"],
    [keyEv({ code: "F4", altKey: true }), "windows"],
    [keyEv({ code: "F4", altKey: true }), "macos"],
    [keyEv({ code: "KeyV" }), "macos"],
    [keyEv({ code: "Enter", ctrlKey: true }), "windows"],
    [keyEv({ code: "F13", altKey: true }), "macos"],
  ];
  for (const [ev, plat] of forbidden) {
    const res = ui.captureVoiceHotkeyFromKeyEvent(ev, plat);
    assert.equal(res.kind, "invalid", `expected invalid for ${ev.code} on ${plat}`);
    assert.ok(res.message && res.message.length > 0);
    assert.doesNotMatch(res.message, /invalid-hotkey|hotkey-unavailable/i);
  }
});

test("2. formatVoiceHotkeyDisplay 规范格式化平台默认与自定义快捷键", () => {
  assert.equal(ui.formatVoiceHotkeyDisplay(null, "macos"), "Option + Space");
  assert.equal(ui.formatVoiceHotkeyDisplay(undefined, "windows"), "Ctrl + Shift + Space");
  assert.equal(ui.formatVoiceHotkeyDisplay("Cmd+Shift+V", "macos"), "Cmd + Shift + V");
  assert.equal(ui.formatVoiceHotkeyDisplay("Option+V", "windows"), "Alt + V");
  assert.equal(ui.formatVoiceHotkeyDisplay("Alt+V", "macos"), "Option + V");
  assert.equal(ui.formatVoiceHotkeyDisplay("Cmd+C", "macos"), "Option + Space");
});

test("3. voiceHotkeySet 透传 shortcut 参数与底层错误原因", async t => {
  const prevWin = (globalThis as { window?: unknown }).window;
  t.after(() => { Object.defineProperty(globalThis, "window", { configurable: true, value: prevWin }); });

  // 非桌面壳无 error
  Object.defineProperty(globalThis, "window", { configurable: true, value: undefined });
  assert.deepEqual(await voiceHotkeySet(true, "Cmd+Shift+V"), { enabled: false, shortcut: "" });

  const calls: Array<{ readonly cmd: string; readonly args?: Readonly<Record<string, unknown>> }> = [];
  let nextHandler: (cmd: string, args?: Readonly<Record<string, unknown>>) => Promise<unknown> = async () => ({
    enabled: true, shortcut: "Cmd+Shift+V",
  });
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      __TAURI__: {
        core: {
          invoke: async (cmd: string, args?: Readonly<Record<string, unknown>>) => {
            calls.push({ cmd, ...(args ? { args } : {}) });
            return nextHandler(cmd, args);
          },
        },
      },
    },
  });

  // 省略 shortcut 保持向后兼容
  const r0 = await voiceHotkeySet(true);
  assert.equal(r0.enabled, true);
  assert.deepEqual(calls[0], { cmd: "voice_hotkey_set", args: { enabled: true } });

  // 传 null 恢复默认
  nextHandler = async () => ({ enabled: true, shortcut: "Option+Space" });
  const r1 = await voiceHotkeySet(true, null);
  assert.deepEqual(r1, { enabled: true, shortcut: "Option+Space" });
  assert.deepEqual(calls[1], { cmd: "voice_hotkey_set", args: { enabled: true, shortcut: null } });

  // 传自定义快捷键
  nextHandler = async () => ({ enabled: true, shortcut: "Cmd+Shift+V" });
  const r2 = await voiceHotkeySet(true, "Cmd+Shift+V");
  assert.deepEqual(r2, { enabled: true, shortcut: "Cmd+Shift+V" });
  assert.deepEqual(calls[2], { cmd: "voice_hotkey_set", args: { enabled: true, shortcut: "Cmd+Shift+V" } });

  // 透传字符串 / Error / { message } / 空错误
  nextHandler = async () => { throw "hotkey-unavailable"; };
  assert.deepEqual(await voiceHotkeySet(true, "Option+V"), { enabled: false, shortcut: "", error: "hotkey-unavailable" });

  nextHandler = async () => { throw new Error("invalid-hotkey"); };
  assert.deepEqual(await voiceHotkeySet(true, "Cmd+C"), { enabled: false, shortcut: "", error: "invalid-hotkey" });

  nextHandler = async () => { throw { message: "unsupported" }; };
  assert.deepEqual(await voiceHotkeySet(true, "Option+V"), { enabled: false, shortcut: "", error: "unsupported" });

  nextHandler = async () => { throw {}; };
  assert.deepEqual(await voiceHotkeySet(true, "Option+V"), { enabled: false, shortcut: "", error: "hotkey-unavailable" });
});

test("4. applyVoiceHotkeyChange 原子同步、原生冲突拒落盘与保存失败回滚", async () => {
  // 提示映射不暴露内部英文码
  assert.equal(formatVoiceHotkeySyncWarning("unsupported"), null);
  assert.equal(formatVoiceHotkeySyncWarning(null), null);
  const syncWarn = formatVoiceHotkeySyncWarning("hotkey-unavailable");
  assert.ok(syncWarn && !/hotkey-unavailable/i.test(syncWarn));
  assert.match(formatVoiceHotkeyBridgeError("hotkey-unavailable"), /占用/);
  assert.match(formatVoiceHotkeyBridgeError("invalid-hotkey"), /不可用|冲突/);
  assert.match(formatVoiceHotkeyBridgeError("other-err"), /更新失败/);

  const baseCfg = makeVoiceConfig();

  // A. 桌面壳原生注册成功 -> 持久化配置
  {
    const nativeCalls: Array<readonly [boolean, string | null | undefined]> = [];
    const saveCalls: Array<{ readonly patch: VoiceConfigPatch; readonly toast?: string }> = [];
    const out = await applyVoiceHotkeyChange({
      nextShortcut: "Cmd+Shift+V",
      prevShortcut: null,
      hotkeyEnabled: true,
      platform: "macos",
      nativeShell: true,
      setNativeHotkey: async (enabled, shortcut) => {
        nativeCalls.push([enabled, shortcut]);
        return { enabled, shortcut: shortcut ?? "Option+Space" };
      },
      saveConfig: async (patch, toast) => {
        saveCalls.push({ patch, ...(toast !== undefined ? { toast } : {}) });
        return { ok: true, value: { ...baseCfg, ...patch } };
      },
    });
    assert.deepEqual(out, { ok: true, error: null });
    assert.deepEqual(nativeCalls, [[true, "Cmd+Shift+V"]]);
    assert.equal(saveCalls.length, 1);
    assert.deepEqual(saveCalls[0]?.patch, { hotkeyShortcut: "Cmd+Shift+V" });
    assert.match(saveCalls[0]?.toast ?? "", /Cmd \+ Shift \+ V/);
  }

  // B. 原生注册冲突 -> 绝不落盘配置，返回大白话冲突提示
  {
    let saved = false;
    const out = await applyVoiceHotkeyChange({
      nextShortcut: "Option+K",
      prevShortcut: "Cmd+Shift+V",
      hotkeyEnabled: true,
      platform: "macos",
      nativeShell: true,
      setNativeHotkey: async () => ({ enabled: false, shortcut: "", error: "hotkey-unavailable" }),
      saveConfig: async () => { saved = true; return { ok: true, value: baseCfg }; },
    });
    assert.equal(out.ok, false);
    assert.equal(saved, false);
    assert.match(out.error ?? "", /已被系统或其他应用占用/);
  }

  // C. 原生注册成功但 saveVoiceConfig 失败 -> 立即回滚原生热键为旧值
  {
    const nativeCalls: Array<readonly [boolean, string | null | undefined]> = [];
    const out = await applyVoiceHotkeyChange({
      nextShortcut: "Cmd+Shift+K",
      prevShortcut: "Cmd+Shift+V",
      hotkeyEnabled: true,
      platform: "macos",
      nativeShell: true,
      setNativeHotkey: async (enabled, shortcut): Promise<VoiceHotkeyReply> => {
        nativeCalls.push([enabled, shortcut]);
        return { enabled, shortcut: shortcut ?? "Option+Space" };
      },
      saveConfig: async () => ({ ok: false, message: "配置写入失败" }),
    });
    assert.deepEqual(out, { ok: false, error: "配置写入失败" });
    assert.deepEqual(nativeCalls, [[true, "Cmd+Shift+K"], [true, "Cmd+Shift+V"]]);
  }

  // D. 原生注册成功但 saveVoiceConfig 抛错 -> 回滚到默认（prevShortcut = null）
  {
    const nativeCalls: Array<readonly [boolean, string | null | undefined]> = [];
    const out = await applyVoiceHotkeyChange({
      nextShortcut: "Ctrl+Shift+K",
      prevShortcut: null,
      hotkeyEnabled: true,
      platform: "windows",
      nativeShell: true,
      setNativeHotkey: async (enabled, shortcut) => {
        nativeCalls.push([enabled, shortcut]);
        return { enabled, shortcut: shortcut ?? "Ctrl+Shift+Space" };
      },
      saveConfig: async () => { throw new Error("network"); },
    });
    assert.equal(out.ok, false);
    assert.deepEqual(nativeCalls, [[true, "Ctrl+Shift+K"], [true, null]]);
  }

  // E. 非桌面壳或开关关闭 -> 跳过原生注册，直接落盘；恢复默认带正确文案
  {
    let nativeCalled = false;
    const saveCalls: Array<{ readonly patch: VoiceConfigPatch; readonly toast?: string }> = [];
    const out = await applyVoiceHotkeyChange({
      nextShortcut: null,
      prevShortcut: "Cmd+Shift+V",
      hotkeyEnabled: false,
      platform: "macos",
      nativeShell: true,
      setNativeHotkey: async () => { nativeCalled = true; return { enabled: true, shortcut: "" }; },
      saveConfig: async (patch, toast) => {
        saveCalls.push({ patch, ...(toast !== undefined ? { toast } : {}) });
        return { ok: true, value: { ...baseCfg, ...patch } };
      },
    });
    assert.deepEqual(out, { ok: true, error: null });
    assert.equal(nativeCalled, false);
    assert.deepEqual(saveCalls[0], { patch: { hotkeyShortcut: null }, toast: "已恢复默认全局快捷键" });
  }
});

test("5. VoiceWakeSection 与 VoiceSettingsCard SSR 渲染及设计红线守卫", () => {
  // 默认态：有录制按钮，无恢复默认按钮
  const defaultMac = ui.renderWakeSection({ platform: "macos", hotkeyShortcut: null });
  assert.match(defaultMac, /data-voice-hotkey-label="true">Option \+ Space</);
  assert.match(defaultMac, /data-voice-hotkey-record="true"/);
  assert.match(defaultMac, /修改快捷键/);
  assert.doesNotMatch(defaultMac, /data-voice-hotkey-reset="true"/);
  assert.doesNotMatch(defaultMac, /<select[\s>]/i);

  // 向后兼容只读模式（未传 onSaveHotkeyShortcut）
  const readOnly = ui.renderWakeSection({ platform: "windows", hotkeyShortcut: null, withSaveHandler: false });
  assert.match(readOnly, /data-voice-hotkey-label="true">Ctrl \+ Shift \+ Space</);
  assert.doesNotMatch(readOnly, /data-voice-hotkey-record="true"/);
  assert.doesNotMatch(readOnly, /data-voice-hotkey-reset="true"/);

  // 自定义态：显示自定义标签、恢复默认按钮与 inline 错误提示
  const customHtml = ui.renderWakeSection({
    platform: "macos",
    hotkeyShortcut: "Cmd+Shift+V",
    hotkeyError: "该快捷键已被系统或其他应用占用，已保留原快捷键",
  });
  assert.match(customHtml, /data-voice-hotkey-label="true">Cmd \+ Shift \+ V</);
  assert.match(customHtml, /data-voice-hotkey-reset="true"/);
  assert.match(customHtml, /恢复默认/);
  assert.match(customHtml, /role="status"[^>]*data-voice-hotkey-error="true"/);
  assert.match(customHtml, /已被系统或其他应用占用/);

  // 显式设置等于平台默认时不显示多余的「恢复默认」
  const explicitDefault = ui.renderWakeSection({ platform: "macos", hotkeyShortcut: "Option+Space" });
  assert.doesNotMatch(explicitDefault, /data-voice-hotkey-reset="true"/);

  // VoiceSettingsCard 整卡渲染同步自定义热键与零 <select>
  const cardHtml = ui.renderSettingsCard(makeVoiceConfig({ hotkeyShortcut: "Cmd+Shift+V" }), "macos");
  assert.match(cardHtml, /data-voice-hotkey-label="true">Cmd \+ Shift \+ V</);
  assert.match(cardHtml, /data-voice-hotkey-record="true"/);
  assert.match(cardHtml, /data-voice-hotkey-reset="true"/);
  assert.doesNotMatch(cardHtml, /<select[\s>]/i);

  // 源码守卫：行数 ≤ 600、零显式 any、零 <select>、零危险 HTML 注入
  const touchedSources = [
    "apps/console/src/api/native-bridge.ts",
    "apps/console/src/state/useVoiceWakeAndHotkey.ts",
    "apps/console/src/components/VoiceWakeSection.tsx",
    "apps/console/src/components/VoiceSettingsCard.tsx",
    "apps/console/src/styles/voice-control.css",
  ];
  for (const rel of touchedSources) {
    const src = readFileSync(join(repoRoot, rel), "utf8");
    const lines = src.split("\n").length;
    assert.ok(lines <= 600, `${rel} 超出 600 行红线（当前 ${lines} 行）`);
    assert.equal(/<select[\s>]/i.test(src), false, `${rel} 禁止原生 <select>`);
    assert.equal(/dangerouslySetInnerHTML|innerHTML\s*=/.test(src), false, `${rel} 禁止危险 HTML 注入`);
    if (rel.endsWith(".ts") || rel.endsWith(".tsx")) {
      assert.equal(/:\s*any\b|\bas\s+any\b/.test(src), false, `${rel} 禁止显式 any`);
    }
  }
});
