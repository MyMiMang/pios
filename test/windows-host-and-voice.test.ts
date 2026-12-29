import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, win32 } from "node:path";
import { Readable } from "node:stream";
import { createHostNativeClient, normalizeHostNativeAction, toolFiles, type HostNativeClient } from "@pios/platform";
import { createToolKit, isHostExecutionBackend } from "@pios/tools";
import type { HostNativeAction, HostNativeCaptureResult } from "@pios/contracts";
import { createNativeHostBackend } from "../apps/desktop/host-native-backend.ts";
import { resolveHostAppAlias } from "../apps/desktop/host-app-aliases.ts";
import { classifyHostRisk, isSensitiveUrl } from "../apps/desktop/host-risk-policy.ts";
import { hostErrorGuide, invokeHostApp, type HostAppCommand } from "../apps/desktop/host-app-tools.ts";
import { parseVisionTurn } from "../apps/desktop/voice-mode-ndjson.ts";
import { decorateDriverStatus } from "../apps/desktop/commands.ts";
import { createVoiceService, type SayProcess } from "../apps/desktop/voice.ts";
import { resultText } from "../apps/desktop/local-asr.ts";
import { windowsSystemRoot, createLocalAsrInstaller, parseLocalAsrTarList } from "../packages/platform/src/local-asr-install.ts";
import pins from "../packages/platform/src/local-asr-releases.json" with { type: "json" };
import { environment } from "./runtime-support.ts";

const signal = new AbortController().signal;
test("Windows native binding, capture, leases, aliases, navigation and input", async () => {
  const pinned = { kind: "click", x: 20, y: 10, expectedWindowId: 0x1_0000_007b } as const;
  assert.deepEqual(normalizeHostNativeAction(pinned), pinned);
  const actions: HostNativeAction[] = [], owners: string[] = [], released: string[] = [];
  const shot: HostNativeCaptureResult = { frontmostPid: 1, frontmostWindowId: 42, frontmostApp: "notepad.exe",
    frontmostTitle: "文档", captureGeneration: "image1", focusGeneration: "focus1", displayId: 1,
    logicalBounds: { x: 0, y: 0, width: 1280, height: 800 }, width: 640, height: 400, scale: 2,
    imageBase64: "eA==", mimeType: "image/png", ax: [], axTruncated: false };
  let bound = false;
  const client: HostNativeClient = { ...createHostNativeClient(), bound: () => bound, capture: async () => shot,
    async leaseAcquire(ownerId, ttlMs) { owners.push(ownerId); return { ownerId, ttlMs, leaseId: String(owners.length) }; },
    async leaseRelease(id) { released.push(id); },
    async emergencyStopState() { return { emergencyStop: false, humanTakeover: false, humanIdleMs: 1000, reason: null }; },
    async action({ action, expectedGeneration }) {
      assert.equal(expectedGeneration, action.kind === "click" ? "image1" : "focus1");
      actions.push(action); return { confirmed: true, insertMethod: "win32_unicode" };
    } };
  const backend = createNativeHostBackend({ client, platform: "win32" });
  assert(isHostExecutionBackend(backend)); assert.equal(backend.kind, "native_windows");
  assert.equal(backend.id, "native-windows"); assert.deepEqual(backend.supportedPlatforms, ["darwin", "win32"]);
  assert.equal(backend.available?.(), false); bound = true; assert.equal(backend.available?.(), true);
  assert.equal(backend.resolveApp("谷歌浏览器"), "chrome.exe");
  assert.equal(await backend.capture(undefined, signal), shot);
  const opts = { expectedGeneration: "focus1" };
  await backend.openApp("记事本", opts, signal);
  await backend.openApp("访达", { ...opts, activateOnly: true }, signal);
  await backend.openUrl("https://example.org", opts, signal);
  await backend.input({ kind: "click", display: "primary", coordSpace: "image", x: 10, y: 20 }, "focus1", signal);
  await backend.input({ kind: "type", text: "中文" }, "focus1", signal);
  await assert.rejects(backend.openApp("regedit.exe", opts, signal), /sensitive/);
  await assert.rejects(backend.openUrl("file:///C:/", opts, signal));
  assert.deepEqual(actions, [{ kind: "open_app", appNameOrBundleId: "notepad.exe" },
    { kind: "activate_app", appNameOrBundleId: "explorer.exe" }, { kind: "open_url", url: "https://example.org/" },
    { kind: "click", displayId: 1, coordSpace: "image", x: 10, y: 20 }, { kind: "type", text: "中文" }]);
  assert(owners.every(id => id === backend.id)); assert.deepEqual(released, ["1", "2", "3", "4", "5"]);
  client.close(); assert.equal(backend.available?.(), false);
});

test("Windows application aliases and high-risk targets, UIA navigation and text entry", () => {
  for (const [label, exe] of Object.entries({ 微信: "WeChat.exe", "Google Chrome": "chrome.exe", 浏览器: "msedge.exe",
    火狐: "firefox.exe", 备忘录: "notepad.exe", 计算器: "calc.exe", 文件资源管理器: "explorer.exe", Lark: "Feishu.exe",
    钉钉: "DingTalk.exe", WeCom: "WXWork.exe", qq: "QQ.exe", "VS Code": "Code.exe", Cursor: "Cursor.exe",
    Word: "WINWORD.EXE", Excel: "EXCEL.EXE", ppt: "POWERPNT.EXE", WPS: "wps.exe", 邮件: "olk.exe", Slack: "slack.exe",
    Notion: "Notion.exe", 终端: "wt.exe", PowerShell: "powershell.exe", 命令提示符: "cmd.exe" })) {
    assert.equal(resolveHostAppAlias(label, "win32"), exe);
  }
  assert.equal(resolveHostAppAlias("访达", "darwin"), "com.apple.finder");
  const context = { platform: "win32", frontmostApp: "notepad.exe" } as const;
  for (const name of ["UAC", "TaskMgr.exe", "regedit.exe", "SystemSettings.exe", "control.exe", "mmc.exe", "secpol.msc",
    "gpedit.msc", "Windows Security", "Credential Manager", "Windows Defender", "控制面板", "凭据管理器", "注册表编辑器", "任务管理器"]) {
    assert.equal(classifyHostRisk({ context, action: { kind: "open_app", appNameOrBundleId: name } }).tier, "hard_block", name);
    assert.equal(classifyHostRisk({ context: { ...context, frontmostApp: name }, action: { kind: "type", text: "a" } }).tier, "hard_block", name);
  }
  for (const name of ["终端", "命令行", "Windows Terminal", "pwsh.exe"]) {
    assert.equal(classifyHostRisk({ context, action: { kind: "activate_app", appNameOrBundleId: name } }).tier, "force_confirm");
  }
  for (const targetRole of ["Edit", "ComboBox", "Document", "TabItem", "TreeItem", "Pane", "List"]) {
    assert.equal(classifyHostRisk({ context: { ...context, targetRole }, action: { kind: "click", x: 1, y: 1 } }).tier, "direct_safe");
  }
  for (const frontmostApp of ["notepad.exe", "记事本", "WINWORD.EXE", "obsidian.exe"]) {
    assert.equal(classifyHostRisk({ context: { ...context, frontmostApp }, action: { kind: "type", text: "a\nb" } }).tier, "direct_safe");
  }
});

test("Windows modifier and submit policies distinguish desktop, terminal, communications and macOS", () => {
  function tier(combo: string, frontmostApp = "chrome.exe", platform: "darwin" | "win32" = "win32", frontmostTitle = "") {
    return classifyHostRisk({ context: { platform, frontmostApp, frontmostTitle }, action: { kind: "hotkey", keys: combo.split("+") } }).tier;
  }
  for (const platform of ["win32", "darwin"] as const) {
    for (const combo of ["cmd+q", "cmd+opt+escape", "cmd+shift+delete", "alt+f4", "ctrl+alt+delete", "ctrl+shift+esc"]) {
      assert.equal(tier(combo, "Chrome", platform), "hard_block", combo);
    }
  }
  for (const alias of ["win", "windows"]) {
    const turn = parseVisionTurn(JSON.stringify({ op: "press", key: alias + "+l" }));
    assert.equal(turn.status, "act"); assert.equal(JSON.stringify(turn).includes('["cmd","l"]'), true);
  }
  assert.equal(tier("cmd+l"), "hard_block"); assert.equal(tier("cmd+l", "Chrome", "darwin"), "direct_safe");
  assert.equal(tier("ctrl+c", "Chrome", "darwin"), "force_confirm");
  for (const key of ["shift+delete", "ctrl+delete", "ctrl+return", "shift+enter", "cmd+return", "opt+return"]) {
    assert.equal(tier(key), "force_confirm", key);
  }
  for (const key of [..."cvaztwlrfnsxbiu123456789".split("").map(k => "ctrl+" + k),
    "ctrl+shift+z", "ctrl+shift+t", "ctrl+shift+n", "alt+tab", "shift+tab", "tab", "escape", "return", "enter", "home", "down"]) {
    assert.equal(tier(key), "direct_safe", key);
    for (const terminal of ["powershell.exe", "cmd.exe", "wt.exe", "WindowsTerminal.exe"]) assert.equal(tier(key, terminal), "force_confirm");
  }
  assert.equal(tier("return", "notepad.exe"), "direct_safe");
  for (const app of ["WeChat.exe", "QQ.exe", "Feishu.exe", "olk.exe", "WXWork.exe", "Outlook.exe"]) assert.equal(tier("return", app), "force_confirm");
  for (const title of ["支付", "发送", "不可逆删除"]) assert.equal(tier("return", "chrome.exe", "win32", title), "force_confirm");
});

test("Windows app fallback: fixed shell input, explicit permission, bounded clipboard", async () => {
  const inputs: string[] = [];
  let output = "chrome\r\nnotepad\r\nchrome\r\n";
  const command: HostAppCommand = async (file, args, _, stdin) => {
    assert.match(file, /\\System32\\WindowsPowerShell\\v1\.0\\powershell\.exe$/i);
    assert(args.includes("Hidden")); assert(args.includes("-NonInteractive"));
    const input = Buffer.from(stdin ?? "", "base64").toString();
    if (input) assert(!args.join(" ").includes(input));
    inputs.push(input); return output;
  };
  const run = async (action: string, appName?: string, allow = true) => (await invokeHostApp(
    { action, ...(appName ? { appName } : {}) }, signal, () => true, async () => allow, "win32", command)).value;
  assert.deepEqual(await run("list"), { ok: true, apps: ["chrome", "notepad"] });
  assert.deepEqual(await run("open", "谷歌浏览器"), { ok: true, appName: "谷歌浏览器" });
  assert.deepEqual(await run("activate", "微信"), { ok: true, appName: "微信" });
  for (const bad of ["regedit.exe", "taskmgr", "Credential Manager", "控制面板", "cmd /c", "chrome; bad", "x\ny"]) {
    assert.match(JSON.stringify(await run("open", bad)), /denied/);
  }
  assert.match(JSON.stringify(await run("open", "记事本", false)), /owner_denied/);
  assert.deepEqual(inputs, ["", "chrome.exe", "WeChat.exe"]);
  output = "普通正文"; assert.deepEqual(await run("clipboard_read"), { ok: true, text: output });
  output = "password: private"; assert.match(JSON.stringify(await run("clipboard_read")), /sensitive_clipboard_redacted/);
  output = "x".repeat(8193); assert.match(JSON.stringify(await run("clipboard_read")), /clipboard_too_large/);
  const guide = JSON.stringify(hostErrorGuide("permission_missing", "win32"));
  assert.match(guide, /UAC/); assert.doesNotMatch(guide, /macOS|辅助功能|屏幕录制/);
});

test("SAPI defaults, persisted voice, interrupt, explicit stop, approval notice and unsupported host", async t => {
  const { writer, runtime } = environment(t);
  const heard: string[][] = [];
  let close = (_code: number | null) => {};
  let killed = 0;
  function spawnWinSapi(text: string, voice: string): SayProcess {
    heard.push([text, voice]);
    return { exitCode: null, signalCode: null, onClose(fn) { close = code => fn(code, null); }, onError() {},
      kill() { killed++; close(null); return true; } };
  }
  const service = createVoiceService(writer, runtime, { platform: "win32", spawnWinSapi });
  const defaults = await service.getConfig();
  assert.equal(defaults.ttsMode, "win_sapi"); assert.equal(defaults.ttsVoice, "Huihui");
  await service.setConfig({ enabled: true, ttsMode: "win_sapi", ttsVoice: "Kangkang" });
  const a = assert.rejects(service.speak("旧语音"), /cancelled/);
  const b = service.speak("新语音"); close(0); await a;
  assert.deepEqual(await b, { ok: true, mode: "win_sapi" });
  const c = assert.rejects(service.speak("停止"), /cancelled/);
  assert.equal(service.stop().stopped, true); await c; assert.equal(killed, 2);
  const other = createVoiceService(writer, runtime, { platform: "linux" });
  await assert.rejects(other.speak("不应执行"), { code: "unsupported_platform" });
  await service.setConfig({ ttsMode: "openai_compat" });
  const notice = service.speak("请确认", signal, true); close(0);
  assert.deepEqual(await notice, { ok: true, mode: "win_sapi" });
  assert.deepEqual(heard, [["旧语音", "Kangkang"], ["新语音", "Kangkang"], ["停止", "Kangkang"], ["请确认", "Huihui"]]);
});

const members = ["bin/sherpa-onnx-offline.exe", "bin/onnxruntime.dll", "bin/onnxruntime_providers_shared.dll",
  "lib/sherpa-onnx-c-api.dll", "lib/sherpa-onnx-cxx-api.dll", "lib/onnxruntime.dll", "bin/sherpa-onnx-offline-tts.exe"];
test("Windows ASR release, CRLF tar entries, strict paths, log diagnostics", () => {
  assert.deepEqual(pins.runtimes["win32-x64"], { sizeMb: 32,
    url: "https://github.com/k2-fsa/sherpa-onnx/releases/download/v2.0.4/sherpa-onnx-v2.0.4-win-x64-shared-MT-Release.tar.bz2",
    sha256: "111d4a471e049b65137bef589837f4fdcab4d4732cc4e4a7f2412f16063d41bc" });
  const line = (name: string) => `-rw-r--r--  0 user group 12 Jan  1 12:00 release/${name}\r\n`;
  const listing = members.map(line).join("");
  const parse = (raw: string) => parseLocalAsrTarList(raw, true, "win32");
  for (const date of ["12月  9 23:31", "9月  9  2025", "Sept. 9 2025"]) {
    assert.deepEqual([...parse(listing.replaceAll("Jan  1 12:00", date)).files.keys()], members);
  }
  assert.deepEqual([...parse(listing + line("bin/other.exe") + line("lib/invalid.dll")).files.keys()], members);
  for (const bad of [line("../bin/error"), line("C:/invalid"), line("bin\\foo"), line("bin/bad").replace(/^-/, "h"),
    line("bad -> ../escape").replace(/^-/, "l"), line("big").replace(" 12 ", " 536870913 "), line("bin/ONNXRUNTIME.dll")]) {
    assert.throws(() => parse(listing + bad), /unsafe_archive/);
  }
  assert.throws(() => parse(line(members[0]!)), /unsafe_archive/);
  const path = "C:\\Temp\\Speech.wav";
  assert.equal(resultText(`logs\r\n${path.toLowerCase()}\r\n<|zh|>你好\r\n`, path), "你好");
  assert.throws(() => resultText(`${path}\r\nWARNING: diagnostics`, path));
});

test("Windows offline fixture extracts only whitelisted exe and DLLs, verifies tree", async t => {
  const { writer } = environment(t);
  const source = join(writer.root, "archive-fixture"), dest = join(writer.root, "offline.tar.bz2");
  for (const path of [...members, "bin/extra.exe", "lib/unlisted.dll"]) {
    const file = join(source, "release", path); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, path);
  }
  const tar = process.platform === "win32" ? win32.join(process.env.SystemRoot!, "System32", "tar.exe") : "/usr/bin/tar";
  execFileSync(tar, ["-cjf", dest, "-C", source, "release"], { windowsHide: true, env: { ...process.env, COPYFILE_DISABLE: "1" } });
  const bytes = readFileSync(dest);
  const override = { platform: "win32", arch: "x64" } as const;
  assert.throws(() => createLocalAsrInstaller(writer, undefined, override), /denied/);
  const installer = createLocalAsrInstaller(writer, { models: {}, runtime: { url: "http://127.0.0.1/fixture",
    sha256: createHash("sha256").update(bytes).digest("hex") } }, override);
  await installer.installRuntime((_, consume) => consume(Readable.from([bytes]), bytes.length, signal), signal, () => {});
  const rt = installer.locateRuntime(true); assert.ok(rt);
  assert.equal(readFileSync(rt.binPath, "utf8"), members[0]);
  assert.equal(rt.ttsBinPath, join(dirname(rt.binPath), "sherpa-onnx-offline-tts.exe"));
  assert.equal(rt.cApiLibPath, join(rt.libDir, "sherpa-onnx-c-api.dll"));
  assert.equal(readFileSync(join(rt.libDir, "sherpa-onnx-c-api.dll"), "utf8"), members[3]);
  assert(!existsSync(join(dirname(rt.binPath), "extra.exe"))); assert(!existsSync(join(rt.libDir, "unlisted.dll")));
  writeFileSync(join(rt.libDir, "onnxruntime.dll"), "tampered"); assert.equal(installer.locateRuntime(true), null);
});

test("driver status preserves legacy fields and toolkit reflects bound host platform", t => {
  const { writer, store } = environment(t);
  const status = { installed: false, version: null, availableVersion: "0.76.3", operation: null, progress: null,
    error: null, daemonRunning: false, permissionsGuide: "original" };
  const win = decorateDriverStatus(status, "win32");
  assert.match(win.permissionsGuide, /UAC/);
  assert.deepEqual(win, { ...status, permissionsGuide: win.permissionsGuide, nativeReady: true, engineKind: "native_windows" });
  assert.equal(decorateDriverStatus(status, "darwin").engineKind, "native_macos");
  const kit = createToolKit(toolFiles(writer), store, {}, undefined, { nativeHostAvailable: () => true });
  const descriptor = Object.getOwnPropertyDescriptor(process, "platform")!;
  try {
    Object.defineProperty(process, "platform", { ...descriptor, value: "win32" });
    assert.deepEqual(kit.capabilities().hostControl, { available: true, detail: "Windows 原生视觉操控引擎内置就绪", reason: null });
  } finally { Object.defineProperty(process, "platform", descriptor); }
});

test("UAC matches words only; valid alternate Windows roots work", () => {
  for (const word of ["quack", "guacamole", "aquaculture", "ID_uac1"]) assert(!isSensitiveUrl(`https://example.org/${word}`));
  for (const context of [{ frontmostApp: "UAC" }, { frontmostTitle: "Windows UAC 提示" }]) {
    assert.equal(classifyHostRisk({ action: { kind: "hotkey", keys: ["enter"] }, context: { platform: "win32", ...context } }).tier, "hard_block");
  }
  assert.equal(windowsSystemRoot("D:\\WINNT"), "D:\\WINNT");
  assert.throws(() => windowsSystemRoot("D:\\..\\Windows"));
});
