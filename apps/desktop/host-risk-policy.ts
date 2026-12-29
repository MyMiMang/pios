import type { HostNativeAction, HostWitnessSnapshot, InputAction } from "../../packages/contracts/src/host-execution.ts";
import { protectedText } from "../../packages/tools/src/host-guardrail.ts";

export type HostRiskTier = "hard_block" | "force_confirm" | "direct_safe";

export type HostRiskReason =
  | "screen_locked"
  | "secure_input"
  | "human_takeover"
  | "emergency_stopped"
  | "sensitive_window"
  | "sensitive_app"
  | "blocked_hotkey"
  | "clipboard_disallowed"
  | "submit_hotkey"
  | "destructive_hotkey"
  | "restricted_hotkey"
  | "payment_or_transfer"
  | "outbound_communication"
  | "irreversible_delete"
  | "multiline_type_restricted"
  | "high_risk_terminal"
  | "safe_hotkey"
  | "safe_app_switch"
  | "safe_pointer_action"
  | "safe_text_input";

export type HostRiskDecision = Readonly<{
  tier: HostRiskTier;
  reason: HostRiskReason;
  allowAuto: boolean;
  detail: string;
}>;

export type HostRiskAction =
  | InputAction
  | HostNativeAction
  | Readonly<{ kind: "open_url"; url: string }>
  | Readonly<{ kind: "open_app" | "activate_app"; appNameOrBundleId: string }>;

export type HostRiskContext = Readonly<{
  frontmostApp?: string;
  frontmostBundleId?: string;
  frontmostTitle?: string;
  targetLabel?: string;
  targetRole?: string;
  userIntent?: string;
  locked?: boolean;
  secureInput?: boolean | "accessibility";
  sensitive?: boolean;
  humanTakeover?: boolean;
  emergencyStop?: boolean;
  witness?: Pick<
    HostWitnessSnapshot,
    "locked" | "secureInput" | "sensitive" | "frontmostApp" | "frontmostTitle" | "humanInputActive" | "blockedReasons"
  >;
}>;

export type HostRiskInput = Readonly<{
  action: HostRiskAction;
  context?: HostRiskContext;
}>;

/** Common macOS Chinese/English app name to bundle ID alias table. */
export const MAC_APP_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  "微信": "com.tencent.xinWeChat",
  "wechat": "com.tencent.xinWeChat",
  "谷歌浏览器": "com.google.Chrome",
  "浏览器": "com.google.Chrome",
  "chrome": "com.google.Chrome",
  "google chrome": "com.google.Chrome",
  "safari": "com.apple.Safari",
  "safari浏览器": "com.apple.Safari",
  "safari 浏览器": "com.apple.Safari",
  "备忘录": "com.apple.Notes",
  "備忘錄": "com.apple.Notes",
  "notes": "com.apple.Notes",
  "访达": "com.apple.finder",
  "訪達": "com.apple.finder",
  "finder": "com.apple.finder",
  "邮件": "com.apple.mail",
  "郵件": "com.apple.mail",
  "mail": "com.apple.mail",
  "日历": "com.apple.iCal",
  "日曆": "com.apple.iCal",
  "calendar": "com.apple.iCal",
  "文本编辑": "com.apple.TextEdit",
  "文字編輯": "com.apple.TextEdit",
  "textedit": "com.apple.TextEdit",
  "飞书": "com.electron.lark",
  "飛書": "com.electron.lark",
  "lark": "com.electron.lark",
  "feishu": "com.electron.lark",
  "钉钉": "com.alibaba.DingTalkMac",
  "釘釘": "com.alibaba.DingTalkMac",
  "dingtalk": "com.alibaba.DingTalkMac",
  "预览": "com.apple.Preview",
  "預覽程式": "com.apple.Preview",
  "preview": "com.apple.Preview",
  "提醒事项": "com.apple.reminders",
  "提醒事項": "com.apple.reminders",
  "reminders": "com.apple.reminders",
  "信息": "com.apple.MobileSMS",
  "訊息": "com.apple.MobileSMS",
  "messages": "com.apple.MobileSMS",
  "音乐": "com.apple.Music",
  "音樂": "com.apple.Music",
  "music": "com.apple.Music",
  "pages": "com.apple.iWork.Pages",
  "pages文稿": "com.apple.iWork.Pages",
  "pages 文稿": "com.apple.iWork.Pages",
  "numbers": "com.apple.iWork.Numbers",
  "numbers表格": "com.apple.iWork.Numbers",
  "numbers 表格": "com.apple.iWork.Numbers",
  "keynote": "com.apple.iWork.Keynote",
  "keynote讲演": "com.apple.iWork.Keynote",
  "keynote 讲演": "com.apple.iWork.Keynote",
  "计算器": "com.apple.calculator",
  "計算機": "com.apple.calculator",
  "calculator": "com.apple.calculator",
  "照片": "com.apple.Photos",
  "photos": "com.apple.Photos",
  "地图": "com.apple.Maps",
  "地圖": "com.apple.Maps",
  "maps": "com.apple.Maps",
  "企业微信": "com.tencent.WeWorkMac",
  "wecom": "com.tencent.WeWorkMac",
  "qq": "com.tencent.qq",
  "vscode": "com.microsoft.VSCode",
  "vs code": "com.microsoft.VSCode",
  "visual studio code": "com.microsoft.VSCode",
  "cursor": "com.todesktop.230313mzl4w4u92",
  "slack": "com.tinyspeck.slackmacgap",
  "notion": "notion.id",
  "firefox": "org.mozilla.firefox",
  "火狐": "org.mozilla.firefox",
  "火狐浏览器": "org.mozilla.firefox",
  "edge": "com.microsoft.edgemac",
  "microsoft edge": "com.microsoft.edgemac",
  "arc": "company.thebrowser.Browser",
  "终端": "com.apple.Terminal",
  "終端機": "com.apple.Terminal",
  "terminal": "com.apple.Terminal",
  "iterm": "com.googlecode.iterm2",
  "iterm2": "com.googlecode.iterm2",
  "warp": "dev.warp.Warp-Stable",
  "alacritty": "org.alacritty",
  "kitty": "net.kovidgoyal.kitty",
});

export function resolveMacAppAlias(nameOrBundleId: string): string {
  const cleaned = nameOrBundleId.normalize("NFKC").trim();
  if (!cleaned) return "";
  return MAC_APP_ALIASES[cleaned.toLowerCase()] ?? cleaned;
}

/** Exact union of `host_witness.rs:107-122` and `host-guardrail.ts:7` sensitive terms. */
const NATIVE_SENSITIVE_TERMS: readonly string[] = Object.freeze([
  "keychain", "keyring", "1password", "lastpass", "bitwarden", "keepass", "password",
  "passcode", "passkey", "credential", "securityagent", "authorizationhost", "loginwindow",
  "screensaver", "screen saver", "lock screen", "system settings", "system preferences",
  "com.apple.systempreferences", "com.apple.systemsettings", "com.apple.security.",
  "user account control", "consent.exe", "锁屏", "鑰匙圈", "钥匙串", "密码", "密碼", "凭据",
  "憑證", "验证码", "驗證碼", "系统授权", "系統授權", "系统设置", "系統設定", "用户账户控制",
  "使用者帳戶控制", "隐私与安全", "隱私與安全性",
]);

export function isSensitiveUrl(raw: string): boolean {
  let href: string;
  try { href = new URL(raw).href; } catch { return true; }
  return [raw, href].some(text => {
    if (isHardBlockedSensitiveText(text)) return true;
    try { return isHardBlockedSensitiveText(decodeURIComponent(text)); } catch { return true; }
  });
}

export function isHardBlockedSensitiveText(...parts: readonly (string | undefined)[]): boolean {
  for (const part of parts) {
    if (!part) continue;
    const normalized = part.normalize("NFKC");
    if (protectedText.test(normalized)) return true;
    const lower = normalized.toLowerCase();
    if (NATIVE_SENSITIVE_TERMS.some(term => lower.includes(term))) return true;
  }
  return false;
}

const HIGH_RISK_TERMINAL_BUNDLES = new Set<string>([
  "com.apple.terminal",
  "com.googlecode.iterm2",
  "dev.warp.warp-stable",
  "org.alacritty",
  "net.kovidgoyal.kitty",
  "com.mitchellh.ghostty",
  "com.github.wez.wezterm",
  "co.zeit.hyper",
  "com.apple.scripteditor2",
  "com.apple.automator",
]);

const HIGH_RISK_TERMINAL_NAMES = new Set<string>([
  "terminal", "终端", "終端機", "iterm", "iterm2", "warp", "alacritty", "kitty",
  "ghostty", "wezterm", "hyper", "script editor", "脚本编辑器", "automator", "自动操作",
]);

export function isHighRiskTerminalApp(app?: string, bundleId?: string): boolean {
  for (const candidate of [bundleId, app]) {
    if (!candidate) continue;
    const cleaned = candidate.normalize("NFKC").trim();
    if (!cleaned) continue;
    const lower = cleaned.toLowerCase();
    if (HIGH_RISK_TERMINAL_BUNDLES.has(lower) || HIGH_RISK_TERMINAL_NAMES.has(lower)) return true;
    const resolved = resolveMacAppAlias(cleaned).toLowerCase();
    if (HIGH_RISK_TERMINAL_BUNDLES.has(resolved)) return true;
  }
  return false;
}

const MULTILINE_DIRECT_SAFE_BUNDLES = new Set<string>([
  "com.apple.textedit",
  "com.apple.notes",
  "com.apple.iwork.pages",
]);

function isMultilineDirectSafeApp(frontmostApp?: string, frontmostBundleId?: string): boolean {
  if (frontmostBundleId) {
    return MULTILINE_DIRECT_SAFE_BUNDLES.has(frontmostBundleId.normalize("NFKC").trim().toLowerCase());
  }
  if (!frontmostApp) return false;
  const resolved = resolveMacAppAlias(frontmostApp).toLowerCase();
  return MULTILINE_DIRECT_SAFE_BUNDLES.has(resolved);
}

const MODIFIER_BITS = new Map<string, number>([
  ["cmd", 1], ["ctrl", 2], ["opt", 4], ["alt", 4], ["shift", 8],
]);
const DIRECT_SAFE_CMD_KEYS = new Set(["c", "v", "a", "z", "t", "w", "l", "r", "f", "n", "s", "x", "m", "h", "tab", "b", "i", "u", "1", "2", "3", "4", "5", "6", "7", "8", "9"]);
const DIRECT_SAFE_BARE_KEYS = new Set([
  "tab", "space", "delete", "pageup", "pagedown", "home", "end", "up", "down", "left", "right", "escape",
]);

function decision(tier: HostRiskTier, reason: HostRiskReason, detail: string): HostRiskDecision {
  return Object.freeze({ tier, reason, allowAuto: tier === "direct_safe", detail });
}

const COMMUNICATION_APPS = new Set([
  "com.tencent.xinwechat", "微信", "wechat", "com.electron.lark", "飞书", "lark", "feishu",
  "com.alibaba.dingtalkmac", "钉钉", "dingtalk", "com.tencent.weworkmac", "企业微信", "wecom",
  "com.tencent.qq", "qq", "com.apple.mail", "邮件", "mail", "com.apple.mobilesms", "信息", "messages",
  "com.tinyspeck.slackmacgap", "slack", "ru.keepcoder.telegram", "org.telegram.desktop", "telegram",
  "com.hnc.discord", "discord", "net.whatsapp.whatsapp", "whatsapp",
]);

function classifyHotkey(rawKeys: readonly string[], communication = false): HostRiskDecision {
  if (!Array.isArray(rawKeys) || rawKeys.length < 1 || rawKeys.length > 5) {
    return decision("hard_block", "blocked_hotkey", "快捷键格式不合法，已硬拦截。");
  }
  const lowered = rawKeys.map(k => (typeof k === "string" ? k.trim().toLowerCase() : ""));
  const rawBase = lowered.at(-1)!;
  const mods = lowered.slice(0, -1);
  if (!rawBase || rawBase.length > 16 || !/^[a-z0-9]+$/.test(rawBase) || MODIFIER_BITS.has(rawBase)) {
    return decision("hard_block", "blocked_hotkey", "快捷键主键不合法，已硬拦截。");
  }
  let mask = 0;
  for (const mod of mods) {
    const bit = MODIFIER_BITS.get(mod);
    if (!bit || (mask & bit) !== 0) {
      return decision("hard_block", "blocked_hotkey", "快捷键修饰键不合法，已硬拦截。");
    }
    mask |= bit;
  }
  const base = rawBase === "enter" ? "return"
    : rawBase === "backspace" ? "delete"
      : rawBase === "esc" ? "escape"
        : rawBase;

  // Exact match with `apps/desktop/src-tauri/src/host_native_policy.rs::hotkey_policy`
  if (((mask === 1 || mask === 3 || mask === 9) && base === "q") ||
    (mask === 5 && (base === "escape" || base === "power")) ||
    (mask === 9 && base === "delete")) {
    return decision("hard_block", "blocked_hotkey", "系统级退出/强退/清空废纸篓快捷键禁止执行。");
  }
  if (base === "return") {
    if (!mask && !communication) return decision("direct_safe", "safe_hotkey", "普通回车可直接执行。");
    return decision("force_confirm", "submit_hotkey", "回车提交快捷键需真人手动确认后执行。");
  }
  if (mask === 1 && base === "delete") {
    return decision("force_confirm", "destructive_hotkey", "删除快捷键需真人手动确认后执行。");
  }
  if ((mask === 1 && DIRECT_SAFE_CMD_KEYS.has(base)) ||
    (mask === 9 && ["z", "t", "n"].includes(base)) ||
    (mask === 8 && base === "tab") ||
    (mask === 0 && DIRECT_SAFE_BARE_KEYS.has(base))) {
    return decision("direct_safe", "safe_hotkey", "常用非提交安全快捷键可直接执行。");
  }
  return decision("force_confirm", "restricted_hotkey", "非白名单快捷键需真人手动确认后执行。");
}

const PAYMENT_CUE = /(?:支付|付款|转账|匯款|汇款|打款|结算|結算|下单|下單|确认购买|立即购买|确认支付|收银台|充值|提现|扣款|pay\s*now|checkout|place\s*order|confirm\s*payment|wire\s*transfer|transfer\s*money|send\s*money|purchase|alipay|wechat\s*pay|apple\s*pay)/i;
const OUTBOUND_CUE = /(?:发送邮件|發送郵件|发邮件|发信|发送消息|发消息|发微信|群发|发帖|对外发送|回复邮件|全部回复|发布文章|确认发送|立即发送|send\s*email|send\s*mail|send\s*message|publish\s*(?:post|article)|reply\s*all|compose\s*mail)/i;
const OUTBOUND_BUTTON_CUE = /^(?:发送|發送|发送邮件|发布|發佈|发帖|提交发送|send|send now|publish|post|reply all)$/i;
const DELETE_CUE = /(?:永久删除|徹底刪除|彻底删除|清空废纸篓|清空回收站|格式化|销毁|删除账号|注销账号|不可逆删除|删除全部|全部删除|empty\s*trash|permanently\s*delete|delete\s*forever|delete\s*account|format\s*disk|erase\s*disk|wipe\s*data|rm\s+-rf)/i;
const DELETE_BUTTON_CUE = /^(?:删除|刪除|永久删除|清空废纸篓|移到废纸篓|delete|delete forever|empty trash|erase|remove permanently)$/i;
const WINDOW_PAYMENT_CUE = /(?:收银台|确认支付|确认付款|转账确认|付款确认|checkout|confirm\s*payment|payment\s*confirmation|wire\s*transfer)/i;
const WINDOW_OUTBOUND_CUE = /(?:写邮件|撰写邮件|新建邮件|发送邮件|compose\s*mail|new\s*message|publish\s*article)/i;
const WINDOW_DELETE_CUE = /(?:清空废纸篓|永久删除|删除账号|注销账号|empty\s*trash|delete\s*account|erase\s*disk|permanently\s*delete)/i;
const SAFE_BROWSE_ROLES = new Set(["AXTextField", "AXSearchField", "AXComboBox", "AXScrollArea", "AXTab", "AXOutline"]);
const PREPARATORY_CUE = /(?:打开|打開|切换|切換|搜索|搜尋|输入|輸入|查|看|\b(?:open|switch|search|type|enter|look|view|find|check)\b)/i;
const SUBMIT_LABEL_CUE = /(?:发送|發送|提交|发布|發佈|\b(?:send|submit|publish)\b)/i;

function classifySemanticHighRisk(action: HostRiskAction, ctx: HostRiskContext): HostRiskDecision | null {
  if (action.kind === "open_app" || action.kind === "activate_app" || action.kind === "scroll") return null;
  const intent = ctx.userIntent?.normalize("NFKC").trim() ?? "";
  const label = ctx.targetLabel?.normalize("NFKC").trim() ?? "";
  const title = (ctx.frontmostTitle ?? ctx.witness?.frontmostTitle ?? "").normalize("NFKC").trim();
  const pointer = action.kind === "click" || action.kind === "double_click" || action.kind === "right_click" || action.kind === "drag";
  const singleLine = action.kind === "type" && !/[\r\n]/.test(action.text);
  const payment = () => decision("force_confirm", "payment_or_transfer", "涉及支付、转账或下单操作，必须经真人手动确认。");
  const outbound = () => decision("force_confirm", "outbound_communication", "涉及对外发信、发消息或公开发布，必须经真人手动确认。");
  const deletion = () => decision("force_confirm", "irreversible_delete", "涉及不可逆删除或清空操作，必须经真人手动确认。");

  if (action.kind === "hotkey" && action.keys.length === 1 && /^(enter|return)$/i.test(action.keys[0]!.trim())) {
    for (const text of [title, label, intent]) {
      if (/提交订单|确认订单/.test(text) || PAYMENT_CUE.test(text) || /\b(?:payment|pay|transfer)\b/i.test(text)) return payment();
      if (DELETE_CUE.test(text) || /删除|刪除|\bdelete\b/i.test(text)) return deletion();
      if (OUTBOUND_CUE.test(text) || SUBMIT_LABEL_CUE.test(text)) return outbound();
    }
  }
  // Concrete target evidence wins over the intent for the entire multi-step request.
  if (PAYMENT_CUE.test(label) || WINDOW_PAYMENT_CUE.test(title)) return payment();
  if (DELETE_CUE.test(label) || DELETE_BUTTON_CUE.test(label) || WINDOW_DELETE_CUE.test(title)) return deletion();
  if (OUTBOUND_CUE.test(label) || OUTBOUND_BUTTON_CUE.test(label) || SUBMIT_LABEL_CUE.test(label) ||
    (!singleLine && WINDOW_OUTBOUND_CUE.test(title))) return outbound();
  if (pointer && SAFE_BROWSE_ROLES.has(ctx.targetRole?.normalize("NFKC").trim() ?? "")) return null;

  if (PAYMENT_CUE.test(intent)) return payment();
  if (DELETE_CUE.test(intent)) return deletion();
  const send = intent.search(OUTBOUND_CUE);
  if (!singleLine && send !== -1 && (!pointer || !PREPARATORY_CUE.test(intent.slice(0, send)))) return outbound();
  return null;
}

/** Three-tier host risk classifier aligned with native Rust guardrails and PiOS safety boundaries. */
export function classifyHostRisk(input: HostRiskInput): HostRiskDecision {
  const { action } = input;
  const ctx = input.context ?? {};
  const witness = ctx.witness;
  const blockedReasons = witness?.blockedReasons ?? [];

  // 1. Environment hard blocks (never override, even with manual approval).
  if (ctx.emergencyStop) {
    return decision("hard_block", "emergency_stopped", "当前处于急停状态，已硬拦截所有本机操控。");
  }
  if (ctx.locked === true || witness?.locked === true || blockedReasons.includes("screen_locked")) {
    return decision("hard_block", "screen_locked", "电脑处于锁屏状态，已硬拦截。");
  }
  if (ctx.secureInput === true || witness?.secureInput === true || blockedReasons.includes("secure_input")) {
    return decision("hard_block", "secure_input", "当前处于密码框或安全输入模式，已硬拦截。");
  }
  if (ctx.humanTakeover === true || witness?.humanInputActive === true || blockedReasons.includes("human_takeover")) {
    return decision("hard_block", "human_takeover", "检测到真人正在使用键鼠，已让权并硬拦截。");
  }
  if (ctx.sensitive === true || witness?.sensitive === true || blockedReasons.includes("sensitive_window")) {
    return decision("hard_block", "sensitive_window", "当前窗口已被原生见证判定为敏感窗口，已硬拦截。");
  }

  // 2. Sensitive foreground app / window / element / target app hard blocks.
  const frontmostApp = ctx.frontmostApp ?? witness?.frontmostApp ?? "";
  const frontmostBundleId = ctx.frontmostBundleId ?? "";
  const frontmostTitle = ctx.frontmostTitle ?? witness?.frontmostTitle ?? "";
  if (isHardBlockedSensitiveText(frontmostApp, frontmostBundleId, frontmostTitle)) {
    return decision("hard_block", "sensitive_window", "系统设置、钥匙串、密码管理器及安全授权窗口已硬拦截。");
  }
  if (ctx.targetRole && /secure\s*text/i.test(ctx.targetRole.normalize("NFKC"))) {
    return decision("hard_block", "secure_input", "目标控件为密码框/安全输入框，已硬拦截。");
  }
  if (isHardBlockedSensitiveText(ctx.targetRole, ctx.targetLabel)) {
    return decision("hard_block", "sensitive_window", "目标控件涉及敏感凭据或系统安全设置，已硬拦截。");
  }
  if (action.kind === "open_app" || action.kind === "activate_app") {
    const resolvedTarget = resolveMacAppAlias(action.appNameOrBundleId);
    if (isHardBlockedSensitiveText(action.appNameOrBundleId, resolvedTarget)) {
      return decision("hard_block", "sensitive_app", "禁止打开或切换到系统设置、钥匙串或敏感安全应用。");
    }
  }

  // 3. Action-level hard blocks.
  if (action.kind === "clipboard") {
    return decision("hard_block", "clipboard_disallowed", "原生操控层禁止直接写入系统剪贴板。");
  }
  if (action.kind === "hotkey") {
    const hotkeyDecision = classifyHotkey(action.keys);
    if (hotkeyDecision.tier === "hard_block") return hotkeyDecision;
  }

  // 4. High-risk force-confirm checks (allowAuto = false).
  if (action.kind === "open_url") {
    if (isSensitiveUrl(action.url)) return decision("hard_block", "sensitive_app", "禁止打开敏感网址。");
    return decision("direct_safe", "safe_app_switch", "普通网页可直接打开。");
  }
  if (isHighRiskTerminalApp(frontmostApp, frontmostBundleId)) {
    return decision("force_confirm", "high_risk_terminal", "前台为终端/脚本类高敏应用，必须经真人手动确认。");
  }
  if ((action.kind === "open_app" || action.kind === "activate_app") &&
    isHighRiskTerminalApp(action.appNameOrBundleId, resolveMacAppAlias(action.appNameOrBundleId))) {
    return decision("force_confirm", "high_risk_terminal", "打开或切换至终端/脚本类高敏应用，必须经真人手动确认。");
  }

  const semantic = classifySemanticHighRisk(action, ctx);
  if (semantic) return semantic;

  if (action.kind === "hotkey") {
    return classifyHotkey(action.keys, [frontmostApp, frontmostBundleId].some(value =>
      COMMUNICATION_APPS.has(value.normalize("NFKC").trim().toLowerCase().replace(/\.app$/, ""))));
  }
  if (action.kind === "type") {
    const isMultiline = /[\r\n]/.test(action.text);
    if (isMultiline && !isMultilineDirectSafeApp(frontmostApp, frontmostBundleId)) {
      return decision("force_confirm", "multiline_type_restricted", "非文本编辑/备忘录/Pages 应用的多行输入需真人手动确认。");
    }
    return decision("direct_safe", "safe_text_input", "普通文本输入可直接执行。");
  }
  if (action.kind === "open_app" || action.kind === "activate_app") {
    return decision("direct_safe", "safe_app_switch", "普通应用打开或切换可直接执行。");
  }
  return decision("direct_safe", "safe_pointer_action", "普通指针浏览操作可直接执行。");
}
