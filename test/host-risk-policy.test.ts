import assert from "node:assert/strict";
import { test } from "node:test";
import type { HostWitnessSnapshot } from "@pios/contracts";
import {
  classifyHostRisk, isHardBlockedSensitiveText, isHighRiskTerminalApp, resolveHostAppAlias, resolveMacAppAlias,
} from "../apps/desktop/host-risk-policy.ts";
import { binding, designer, first, harness, instruction, profile, project, rejects, start } from "./company-support.ts";

function cleanWitness(overrides: Partial<HostWitnessSnapshot> = {}): HostWitnessSnapshot {
  return {
    platform: "darwin",
    supported: true,
    locked: false,
    secureInput: false,
    sensitive: false,
    frontmostPid: 101,
    frontmostWindowId: 202,
    frontmostApp: "Google Chrome",
    frontmostTitle: "新闻首页 - Google Chrome",
    focusGeneration: "fg-clean-1",
    humanInputActive: false,
    humanIdleMs: 5000,
    blockedReasons: [],
    sampledAtMs: Date.now(),
    ...overrides,
  };
}

test("hard_block: 锁屏/密码框/真人接管/急停/整个系统设置/钥匙串/敏感窗/硬拒快捷键/剪贴板全部硬拦截", () => {
  const click = { kind: "click", display: "1", x: 100, y: 120 } as const;

  // 1) Environment hard blocks
  for (const [context, expectedReason] of [
    [{ emergencyStop: true }, "emergency_stopped"],
    [{ locked: true }, "screen_locked"],
    [{ witness: cleanWitness({ locked: true }) }, "screen_locked"],
    [{ secureInput: true }, "secure_input"],
    [{ witness: cleanWitness({ secureInput: true }) }, "secure_input"],
    [{ targetRole: "AXSecureTextField" }, "secure_input"],
    [{ humanTakeover: true }, "human_takeover"],
    [{ witness: cleanWitness({ humanInputActive: true }) }, "human_takeover"],
    [{ sensitive: true }, "sensitive_window"],
    [{ witness: cleanWitness({ sensitive: true }) }, "sensitive_window"],
  ] as const) {
    const decision = classifyHostRisk({ action: click, context });
    assert.equal(decision.tier, "hard_block");
    assert.equal(decision.allowAuto, false);
    assert.equal(decision.reason, expectedReason);
  }

  // 2) Entire System Settings + Keychain + Password managers + Security dialogs (foreground & open_app)
  const sensitiveTargets = [
    "系统设置", "系統設定", "System Settings", "System Preferences",
    "com.apple.systempreferences", "com.apple.systemsettings",
    "Keychain Access", "钥匙串访问", "鑰匙圈存取", "1Password", "LastPass", "Bitwarden", "KeePass",
    "SecurityAgent", "AuthorizationHost", "loginwindow", "ScreenSaver", "com.apple.security.agent",
    "隐私与安全", "系统授权", "请输入密码", "输入验证码",
  ];
  for (const target of sensitiveTargets) {
    assert.equal(isHardBlockedSensitiveText(target), true, `expected sensitive: ${target}`);
    const fgDecision = classifyHostRisk({
      action: click,
      context: { frontmostApp: target, frontmostTitle: "主窗口" },
    });
    assert.equal(fgDecision.tier, "hard_block", `foreground should hard_block: ${target}`);
    assert.equal(fgDecision.allowAuto, false);

    const openDecision = classifyHostRisk({
      action: { kind: "open_app", appNameOrBundleId: target },
      context: { frontmostApp: "Finder", frontmostTitle: "桌面" },
    });
    assert.equal(openDecision.tier, "hard_block", `open_app should hard_block: ${target}`);
    assert.equal(openDecision.allowAuto, false);
  }

  // 3) Native hard-blocked hotkeys
  const blockedHotkeys: readonly (readonly string[])[] = [
    ["cmd", "q"],
    ["ctrl", "cmd", "q"],
    ["shift", "cmd", "q"],
    ["opt", "cmd", "esc"],
    ["opt", "cmd", "escape"],
    ["alt", "cmd", "esc"],
    ["opt", "cmd", "power"],
    ["shift", "cmd", "delete"],
    ["shift", "cmd", "backspace"],
  ];
  for (const keys of blockedHotkeys) {
    const d = classifyHostRisk({
      action: { kind: "hotkey", keys },
      context: { frontmostApp: "Google Chrome", frontmostTitle: "Docs" },
    });
    assert.equal(d.tier, "hard_block", `hotkey should hard_block: ${keys.join("+")}`);
    assert.equal(d.reason, "blocked_hotkey");
    assert.equal(d.allowAuto, false);
  }

  // 4) Clipboard hard-blocked (zero NSPasteboard)
  const clipDecision = classifyHostRisk({
    action: { kind: "clipboard", text: "hello" },
    context: { frontmostApp: "Notes", frontmostTitle: "备忘录" },
  });
  assert.equal(clipDecision.tier, "hard_block");
  assert.equal(clipDecision.reason, "clipboard_disallowed");
  assert.equal(clipDecision.allowAuto, false);
});

test("微信复合指令只确认发送关口；无标签的转账和不可逆删除仍从严", () => {
  const context = { frontmostApp: "微信", frontmostTitle: "聊天", userIntent: "打开微信给张三发消息说晚上到" };
  const click = { kind: "click", display: "1", x: 300, y: 400 } as const;
  for (const action of [
    { kind: "open_app", appNameOrBundleId: "微信" },
    { kind: "activate_app", appNameOrBundleId: "微信" },
    { ...click, kind: "scroll", direction: "down", amount: 2 },
    { kind: "type", text: "张三" },
    click,
  ] as const) assert.equal(classifyHostRisk({ action, context }).tier, "direct_safe", action.kind);

  const decideClick = (patch: Partial<Parameters<typeof classifyHostRisk>[0]["context"]>) =>
    classifyHostRisk({ action: click, context: { ...context, ...patch } });
  for (const targetRole of ["AXTextField", "AXSearchField", "AXComboBox", "AXScrollArea", "AXTab", "AXOutline"]) {
    assert.equal(decideClick({ targetRole, targetLabel: "搜索", userIntent: "给张三发消息" }).tier, "direct_safe");
  }
  for (const [patch, reason] of [
    [{ targetRole: "AXButton", targetLabel: "发送" }, "outbound_communication"],
    [{ frontmostTitle: "撰写邮件" }, "outbound_communication"],
    [{ userIntent: "给张三发消息" }, "outbound_communication"],
    [{ userIntent: "打开微信并转账" }, "payment_or_transfer"],
    [{ userIntent: "打开 Finder 并清空废纸篓" }, "irreversible_delete"],
  ] as const) {
    const result = decideClick(patch);
    assert.equal(result.tier, "force_confirm", reason);
    assert.equal(result.reason, reason);
  }
  const submit = { kind: "hotkey", keys: ["return"] } as const;
  assert.equal(classifyHostRisk({ action: submit, context }).tier, "force_confirm");
  assert.equal(classifyHostRisk({ action: submit }).reason, "safe_hotkey");
  for (const frontmostTitle of ["确认付款", "永久删除"]) {
    assert.equal(classifyHostRisk({ action: { kind: "type", text: "张三" }, context: { ...context, frontmostTitle } }).tier,
      "force_confirm");
  }
});

test("裸回车区分普通搜索、通信和高风险提交", () => {
  for (const key of ["enter", "return"]) {
    const action = { kind: "hotkey", keys: [key] } as const;
    for (const frontmostApp of ["Google Chrome", "Visual Studio Code", "Safari"])
      assert.equal(classifyHostRisk({ action, context: { frontmostApp, frontmostTitle: "搜索" } }).tier, "direct_safe");
    for (const frontmostApp of ["Terminal", "微信", "飞书", "钉钉", "企业微信", "QQ", "邮件", "信息", "Slack", "Discord", "Telegram", "WhatsApp"])
      assert.equal(classifyHostRisk({ action, context: { frontmostApp } }).tier, "force_confirm", frontmostApp);
    for (const frontmostBundleId of ["com.tencent.xinWeChat", "com.apple.MobileSMS", "org.telegram.desktop", "ru.keepcoder.Telegram"])
      assert.equal(classifyHostRisk({ action, context: { frontmostBundleId } }).tier, "force_confirm");
    for (const field of ["frontmostTitle", "targetLabel", "userIntent"])
      for (const value of ["付款", "转账", "下单", "发信", "发送", "发布", "不可逆删除"])
        assert.equal(classifyHostRisk({ action, context: { [field]: value } }).tier, "force_confirm", `${field}:${value}`);
  }
});

test("force_confirm: 修饰回车强确认/cmd+delete/非白名单快捷键/支付外发删除/非白名单多行输入/高敏终端", () => {
  const safeCtx = { platform: "darwin" as const, frontmostApp: "Google Chrome", frontmostBundleId: "com.google.Chrome", frontmostTitle: "搜索" };

  // 1) Modified return/enter hotkeys + cmd+delete/backspace
  for (const keys of [
    ["cmd", "enter"], ["shift", "enter"], ["ctrl", "return"], ["opt", "enter"],
  ]) {
    const d = classifyHostRisk({ action: { kind: "hotkey", keys }, context: safeCtx });
    assert.equal(d.tier, "force_confirm", `submit hotkey must force_confirm: ${keys.join("+")}`);
    assert.equal(d.reason, "submit_hotkey");
    assert.equal(d.allowAuto, false);
  }
  for (const keys of [["cmd", "delete"], ["cmd", "backspace"]]) {
    const d = classifyHostRisk({ action: { kind: "hotkey", keys }, context: safeCtx });
    assert.equal(d.tier, "force_confirm");
    assert.equal(d.reason, "destructive_hotkey");
    assert.equal(d.allowAuto, false);
  }

  // 2) Other legal non-whitelist hotkeys
  for (const keys of [...["s", "x", "m", "h", "tab", "b", "i", "u", "1", "2", "3", "4", "5", "6", "7", "8", "9"].map(k => ["cmd", k]), ["cmd", "shift", "n"], ["cmd", "shift", "t"]])
    assert.equal(classifyHostRisk({ action: { kind: "hotkey", keys }, context: safeCtx }).tier, "direct_safe");
  for (const keys of [["cmd", "o"], ["ctrl", "c"], ["cmd", "p"], ["f5"]]) {
    const d = classifyHostRisk({ action: { kind: "hotkey", keys }, context: safeCtx });
    assert.equal(d.tier, "force_confirm", `restricted hotkey must force_confirm: ${keys.join("+")}`);
    assert.equal(d.reason, "restricted_hotkey");
    assert.equal(d.allowAuto, false);
  }

  // 3) Payment/transfer, outbound communication, irreversible delete
  const click = { kind: "click", display: "1", x: 300, y: 400 } as const;
  assert.equal(
    classifyHostRisk({ action: click, context: { ...safeCtx, userIntent: "帮我转账 500 元" } }).reason,
    "payment_or_transfer",
  );
  assert.equal(
    classifyHostRisk({ action: click, context: { ...safeCtx, targetLabel: "确认支付" } }).tier,
    "force_confirm",
  );
  assert.equal(
    classifyHostRisk({ action: click, context: { ...safeCtx, userIntent: "给老板发邮件" } }).reason,
    "outbound_communication",
  );
  assert.equal(
    classifyHostRisk({ action: click, context: { ...safeCtx, targetLabel: "发送" } }).reason,
    "outbound_communication",
  );
  assert.equal(
    classifyHostRisk({ action: click, context: { ...safeCtx, targetLabel: "Send" } }).tier,
    "force_confirm",
  );
  assert.equal(
    classifyHostRisk({ action: click, context: { ...safeCtx, userIntent: "清空废纸篓" } }).reason,
    "irreversible_delete",
  );
  assert.equal(
    classifyHostRisk({ action: click, context: { ...safeCtx, targetLabel: "永久删除" } }).reason,
    "irreversible_delete",
  );

  // 4) Multiline type in non-whitelisted apps
  for (const [frontmostApp, frontmostBundleId] of [
    ["Google Chrome", "com.google.Chrome"],
    ["WeChat", "com.tencent.xinWeChat"],
    ["Visual Studio Code", "com.microsoft.VSCode"],
    ["Slack", undefined],
  ] as const) {
    const d = classifyHostRisk({
      action: { kind: "type", text: "第一行\n第二行" },
      context: { frontmostApp, ...(frontmostBundleId ? { frontmostBundleId } : {}), frontmostTitle: "聊天" },
    });
    assert.equal(d.tier, "force_confirm");
    assert.equal(d.reason, "multiline_type_restricted");
    assert.equal(d.allowAuto, false);
  }

  // 5) High-risk terminal apps (NOT System Settings — System Settings is hard_block)
  for (const terminal of ["Terminal", "终端", "com.apple.Terminal", "iTerm", "iTerm2", "Warp", "Alacritty", "Kitty"]) {
    assert.equal(isHighRiskTerminalApp(terminal), true);
    const fg = classifyHostRisk({
      action: { kind: "type", text: "ls -la" },
      context: { frontmostApp: terminal, frontmostTitle: "zsh" },
    });
    assert.equal(fg.tier, "force_confirm", `terminal foreground must force_confirm: ${terminal}`);
    assert.equal(fg.reason, "high_risk_terminal");
    assert.equal(fg.allowAuto, false);

    const open = classifyHostRisk({
      action: { kind: "open_app", appNameOrBundleId: terminal },
      context: safeCtx,
    });
    assert.equal(open.tier, "force_confirm", `terminal open must force_confirm: ${terminal}`);
    assert.equal(open.reason, "high_risk_terminal");
  }
  assert.equal(isHighRiskTerminalApp("System Settings", "com.apple.systempreferences"), false);
});

test("direct_safe: 非提交安全快捷键/普通应用切换/普通指针/超长中英文单行输入与白名单多行输入直通", () => {
  const safeCtx = {
    platform: "darwin" as const,
    witness: cleanWitness(),
    frontmostBundleId: "com.google.Chrome",
  };

  // 1) All direct-safe non-submit hotkeys
  const safeHotkeys: readonly (readonly string[])[] = [
    ["cmd", "c"], ["cmd", "v"], ["cmd", "a"], ["cmd", "z"], ["shift", "cmd", "z"],
    ["cmd", "t"], ["cmd", "w"], ["cmd", "l"], ["cmd", "r"], ["cmd", "f"], ["cmd", "n"],
    ["tab"], ["shift", "tab"], ["space"], ["backspace"], ["delete"],
    ["pageup"], ["pagedown"], ["home"], ["end"], ["up"], ["down"], ["left"], ["right"],
    ["escape"], ["esc"],
  ];
  for (const keys of safeHotkeys) {
    const d = classifyHostRisk({ action: { kind: "hotkey", keys }, context: safeCtx });
    assert.equal(d.tier, "direct_safe", `safe hotkey should be direct_safe: ${keys.join("+")}`);
    assert.equal(d.allowAuto, true);
  }

  // 2) Ordinary app open/activate with Chinese & English aliases
  for (const [alias, expectedBundle] of [
    ["微信", "com.tencent.xinWeChat"],
    ["WeChat", "com.tencent.xinWeChat"],
    ["谷歌浏览器", "com.google.Chrome"],
    ["浏览器", "com.google.Chrome"],
    ["Chrome", "com.google.Chrome"],
    ["Safari", "com.apple.Safari"],
    ["备忘录", "com.apple.Notes"],
    ["Notes", "com.apple.Notes"],
    ["访达", "com.apple.finder"],
    ["Finder", "com.apple.finder"],
    ["邮件", "com.apple.mail"],
    ["Mail", "com.apple.mail"],
    ["日历", "com.apple.iCal"],
    ["Calendar", "com.apple.iCal"],
    ["文本编辑", "com.apple.TextEdit"],
    ["TextEdit", "com.apple.TextEdit"],
    ["飞书", "com.electron.lark"],
    ["Lark", "com.electron.lark"],
    ["钉钉", "com.alibaba.DingTalkMac"],
    ["DingTalk", "com.alibaba.DingTalkMac"],
    ["预览", "com.apple.Preview"],
    ["Preview", "com.apple.Preview"],
    ["提醒事项", "com.apple.reminders"],
    ["Reminders", "com.apple.reminders"],
    ["信息", "com.apple.MobileSMS"],
    ["Messages", "com.apple.MobileSMS"],
    ["音乐", "com.apple.Music"],
    ["Music", "com.apple.Music"],
    ["Pages", "com.apple.iWork.Pages"],
  ] as const) {
    assert.equal(resolveMacAppAlias(alias), expectedBundle);
    const d = classifyHostRisk({
      action: { kind: "open_app", appNameOrBundleId: alias },
      context: { ...safeCtx, userIntent: `打开${alias}` },
    });
    assert.equal(d.tier, "direct_safe", `opening ${alias} should be direct_safe`);
    assert.equal(d.allowAuto, true);
  }

  // 3) Ordinary pointer actions (click/double_click/right_click/drag/scroll)
  for (const action of [
    { kind: "click", display: "1", x: 100, y: 200 },
    { kind: "double_click", display: "1", x: 100, y: 200 },
    { kind: "right_click", display: "1", x: 100, y: 200 },
    { kind: "drag", display: "1", x: 100, y: 200, toX: 300, toY: 400 },
    { kind: "scroll", display: "1", x: 100, y: 200, direction: "down", amount: 5 },
  ] as const) {
    const d = classifyHostRisk({ action, context: safeCtx });
    assert.equal(d.tier, "direct_safe");
    assert.equal(d.allowAuto, true);
  }

  // 4) Arbitrary-length Chinese+English single-line type (>48 chars)
  const longText = "这是一段超过四十八个字符的中英文混合输入测试文本 with English words and emoji 🌱 用来验证直通策略。".repeat(3);
  assert(longText.length > 150);
  assert.equal(classifyHostRisk({ action: { kind: "type", text: longText }, context: safeCtx }).tier, "direct_safe");

  // 5) Multiline type in TextEdit / Notes / Pages
  for (const ctx of [
    { frontmostApp: "TextEdit", frontmostBundleId: "com.apple.TextEdit", frontmostTitle: "未命名.txt" },
    { frontmostApp: "Notes", frontmostBundleId: "com.apple.Notes", frontmostTitle: "会议纪要" },
    { frontmostApp: "Pages", frontmostBundleId: "com.apple.iWork.Pages", frontmostTitle: "报告.pages" },
    { frontmostApp: "备忘录", frontmostTitle: "待办" },
    { frontmostApp: "文本编辑", frontmostTitle: "草稿" },
  ]) {
    const d = classifyHostRisk({ action: { kind: "type", text: "第一行\n第二行\n第三行" }, context: { platform: "darwin", ...ctx } });
    assert.equal(d.tier, "direct_safe");
    assert.equal(d.allowAuto, true);
  }
});

test("Windows 应用别名按平台解析，保留未知 ID", () => {
  for (const [expected, ...aliases] of [
    ["WeChat.exe", "微信", "WeChat"], ["chrome.exe", "谷歌浏览器", "Chrome", "Google Chrome"],
    ["msedge.exe", "Edge", "Microsoft Edge", "浏览器"], ["firefox.exe", "火狐", "Firefox"],
    ["notepad.exe", "记事本", "备忘录", "Notepad"], ["calc.exe", "计算器", "Calculator"],
    ["explorer.exe", "资源管理器", "文件资源管理器", "访达", "Explorer"], ["Feishu.exe", "飞书", "Lark", "Feishu"],
    ["DingTalk.exe", "钉钉", "DingTalk"], ["WXWork.exe", "企业微信", "WeCom"], ["QQ.exe", "QQ"],
    ["Code.exe", "VSCode", "VS Code", "Visual Studio Code"], ["Cursor.exe", "Cursor"], ["WINWORD.EXE", "Word"],
    ["EXCEL.EXE", "Excel"], ["POWERPNT.EXE", "PowerPoint", "PPT"], ["wps.exe", "WPS"],
    ["olk.exe", "邮件", "Outlook"], ["slack.exe", "Slack"], ["Notion.exe", "Notion"],
    ["wt.exe", "终端", "Windows Terminal"], ["powershell.exe", "PowerShell"], ["cmd.exe", "命令行", "命令提示符", "CMD"],
  ] as const) {
    for (const alias of aliases) assert.equal(resolveHostAppAlias(` ${alias} `, "win32"), expected);
  }
  assert.equal(resolveHostAppAlias("浏览器", "darwin"), "com.google.Chrome");
  assert.equal(resolveHostAppAlias("Custom.exe", "win32"), "Custom.exe");
  assert.equal(resolveHostAppAlias("constructor", "win32"), "constructor");
});

test("平台优先级与 Windows 快捷键分级", () => {
  const action = { kind: "hotkey", keys: ["cmd", "l"] } as const;
  const witness = cleanWitness({ platform: "win32" });
  const frontmostBundleId = "com.google.Chrome";
  assert.equal(classifyHostRisk({ action, context: { frontmostBundleId } }).tier, "direct_safe");
  assert.equal(classifyHostRisk({ action, context: { frontmostBundleId, witness } }).tier, "hard_block");
  assert.equal(classifyHostRisk({ action, context: { platform: "darwin", witness } }).tier, "direct_safe");
  const hotkey = (keys: string[], platform: "win32" | "darwin" = "win32") =>
    classifyHostRisk({ action: { kind: "hotkey", keys }, context: { platform } });
  for (const keys of [["opt", "f4"], ["alt", "f4"], ["ctrl", "opt", "delete"], ["alt", "ctrl", "delete"],
    ["ctrl", "shift", "escape"], ["shift", "ctrl", "esc"], ["cmd", "q"], ["cmd", "shift", "delete"]]) {
    for (const platform of ["darwin", "win32"] as const) assert.equal(hotkey(keys, platform).tier, "hard_block");
  }
  for (const mod of ["cmd", "shift", "ctrl"]) assert.equal(hotkey([mod, "delete"]).reason, "destructive_hotkey");
  for (const key of "cvaztwlrfnsxbiu123456789") assert.equal(hotkey(["ctrl", key]).tier, "direct_safe", key);
  for (const key of ["z", "t", "n"]) assert.equal(hotkey(["ctrl", "shift", key]).tier, "direct_safe");
  for (const key of ["tab", "space", "delete", "pageup", "pagedown", "home", "end", "up", "down", "left", "right", "escape", "enter"])
    assert.equal(hotkey([key]).tier, "direct_safe");
  for (const mod of ["opt", "alt", "shift"]) assert.equal(hotkey([mod, "tab"]).tier, "direct_safe");
  for (const keys of [["ctrl", "enter"], ["cmd", "c"], ["ctrl", "m"], ["ctrl", "h"], ["ctrl", "tab"]])
    assert.equal(hotkey(keys).tier, "force_confirm");
});

test("Windows 敏感应用、终端、通信提交、多行编辑与 UIA 浏览", () => {
  const context = { platform: "win32" } as const;
  const action = { kind: "hotkey", keys: ["enter"] } as const;
  for (const frontmostApp of ["Taskmgr.exe", "regedit.exe", "SystemSettings.exe", "control.exe", "mmc.exe", "secpol.msc",
    "gpedit.msc", "Windows Security", "Credential Manager", "Windows Defender", "凭据管理器", "注册表编辑器", "任务管理器",
    "安全中心", "Windows 设置", "控制面板", "UAC"]) {
    assert.equal(classifyHostRisk({ action, context: { ...context, frontmostApp } }).tier, "hard_block");
    for (const kind of ["open_app", "activate_app"] as const)
      assert.equal(classifyHostRisk({ action: { kind, appNameOrBundleId: frontmostApp }, context }).reason, "sensitive_app");
  }
  for (const frontmostApp of ["cmd", "cmd.exe", "powershell", "PowerShell.exe", "pwsh", "pwsh.exe", "wt", "wt.exe",
    "WindowsTerminal", "WindowsTerminal.exe", "Windows Terminal", "conhost.exe", "wscript.exe", "cscript.exe", "命令提示符", "命令行"]) {
    assert.equal(classifyHostRisk({ action, context: { ...context, frontmostApp } }).reason, "high_risk_terminal");
    assert.equal(classifyHostRisk({ action: { kind: "activate_app", appNameOrBundleId: frontmostApp }, context }).reason, "high_risk_terminal");
  }
  for (const frontmostApp of ["WeChat.exe", "Weixin.exe", "QQ.exe", "Feishu.exe", "Lark.exe", "DingTalk.exe", "WXWork.exe",
    "Outlook.exe", "olk.exe", "thunderbird.exe", "slack.exe", "telegram.exe", "discord.exe", "whatsapp.exe"])
    assert.equal(classifyHostRisk({ action, context: { ...context, frontmostApp } }).reason, "submit_hotkey");
  for (const frontmostApp of ["notepad.exe", "notepad", "wordpad.exe", "WINWORD.EXE", "Obsidian.exe", "记事本"])
    assert.equal(classifyHostRisk({ action: { kind: "type", text: "a\nb" }, context: { ...context, frontmostApp } }).tier, "direct_safe");
  assert.equal(classifyHostRisk({ action, context: { ...context, targetLabel: "确认付款" } }).reason, "payment_or_transfer");
  for (const targetRole of ["Edit", "ComboBox", "Document", "TabItem", "TreeItem", "Pane", "List"]) {
    const click = { kind: "click", display: "1", x: 1, y: 1 } as const;
    const browse = { ...context, targetRole, userIntent: "给张三发消息" };
    assert.equal(classifyHostRisk({ action: click, context: browse }).tier, "direct_safe");
    assert.equal(classifyHostRisk({ action: click, context: { ...browse, targetLabel: "发送" } }).tier, "force_confirm");
  }
});

test("真实 SQLite 回归: 完全权限下 store.askTool(..., { forceConfirm: true }) 拒绝自动放行并仅在真人批准后原子核销", t => {
  const h = harness(t);
  const s = h.store;
  const p = project(s, "本机强确认项目");
  const child = first(s.staffAndAssign(p.head.id, [{
    hire: { ...profile("操控专员", designer), toolCaps: ["host.screen", "host.input"] },
    task: instruction("执行本机操作"),
  }]));
  const employee = start(s, p.root, child);

  // Enable hostControl and Full Access (note: setFullAccess bumps tool policy rev)
  s.setToolsPolicy(s.toolsPolicy().rev, { hostControl: true });
  const fullState = s.setFullAccess(s.fullAccessState().rev, true);
  assert.equal(fullState.state.enabled, true);
  const rev = s.toolsPolicy().rev;

  // 1) Normal safe host.input without forceConfirm -> auto-approved under full access
  const safeDetail = {
    kind: "computer" as const,
    action: { summary: "点击搜索框", parameters: { action: "click", x: "100", y: "200" } },
  };
  const autoCard = s.askTool(employee.id, "host.input", rev, safeDetail);
  assert.equal(autoCard.state, "approved");
  assert(autoCard.decisionNote?.startsWith("auto:full_access:"));
  s.beginTool(employee.id, "host.input", rev, { ...safeDetail, id: autoCard.id });
  s.endTool(employee.id, "host.input", autoCard.id, "succeeded");

  // 2) High-risk host.input with forceConfirm: true -> MUST stay pending even under fullAccess!
  const riskDetail = {
    kind: "computer" as const,
    action: { summary: "本机 Terminal：按键 cmd+enter", parameters: { action: "hotkey", keys: "cmd+enter", risk: "submit_hotkey" } },
  };
  const forcedCard = s.askTool(employee.id, "host.input", rev, riskDetail, { forceConfirm: true });
  assert.equal(forcedCard.state, "pending");
  assert.equal(forcedCard.decisionNote, null);
  assert.equal(s.getRun(employee.id).state, "waiting_approval");
  assert.deepEqual(s.getConsoleSnapshot().waiting.map(c => c.id), [forcedCard.id]);

  // Cannot consume or begin while still pending
  rejects("conflict", () => s.beginTool(employee.id, "host.input", rev, { ...riskDetail, id: forcedCard.id }));
  rejects("conflict", () => s.consumeApproval(forcedCard.id, employee.id, "computer", riskDetail.action));

  // Human approves manually -> beginTool atomically consumes the approval
  const approved = s.respondApproval({ ...binding(forcedCard), decision: "approve", note: "确认提交" });
  assert.equal(approved.state, "approved");
  assert.equal(approved.decisionNote, "确认提交");
  assert.equal(s.getRun(employee.id).state, "running");

  s.beginTool(employee.id, "host.input", rev, { ...riskDetail, id: forcedCard.id });
  const afterTree = s.getMissionTree(p.root.id);
  const consumed = afterTree.approvals.find(a => a.id === forcedCard.id);
  assert.equal(consumed?.consumedAt, h.clock());

  // Replay of the already-consumed approval MUST be rejected
  rejects("conflict", () => s.consumeApproval(forcedCard.id, employee.id, "computer", riskDetail.action));
  s.endTool(employee.id, "host.input", forcedCard.id, "succeeded");

  // 3) Malformed options rejected cleanly
  rejects("bad_request", () => s.askTool(
    employee.id, "host.input", rev, safeDetail,
    { forceConfirm: "yes" as unknown as boolean },
  ));
});
