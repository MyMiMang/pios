use ring::digest::{digest, SHA256};
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq)]
pub(crate) struct Bounds {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Space { #[default] Logical, Image }

pub(crate) fn map_point(bounds: Bounds, frame: [u32; 2], point: [f64; 2], to: Space) -> Option<[f64; 2]> {
    let mut result = [0.0; 2];
    for (i, (origin, extent)) in [(bounds.x, bounds.width), (bounds.y, bounds.height)].into_iter().enumerate() {
        let pixels = f64::from(frame[i]);
        if !origin.is_finite() || !extent.is_finite() || extent < 1.0 || pixels == 0.0 || !point[i].is_finite() {
            return None;
        }
        result[i] = match to {
            Space::Logical => (origin + point[i].clamp(0.0, pixels - 1.0) * extent / pixels).min((origin + extent).next_down()),
            Space::Image => ((point[i] - origin) * pixels / extent).clamp(0.0, pixels - 1.0),
        };
    }
    Some(result)
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Kind { Click, DoubleClick, RightClick, Drag, Scroll, Type, Hotkey, OpenApp, ActivateApp, OpenUrl }

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Action {
    pub kind: Kind,
    #[serde(default)] pub coord_space: Space,
    pub display_id: Option<u32>,
    pub x: Option<f64>,
    pub y: Option<f64>,
    pub to_x: Option<f64>,
    pub to_y: Option<f64>,
    pub delta_x: Option<i32>,
    pub delta_y: Option<i32>,
    #[serde(default)] pub keys: Vec<String>,
    pub app_name_or_bundle_id: Option<String>,
    pub text: Option<String>,
    pub url: Option<String>,
    pub expected_app_bundle_id: Option<String>,
    pub expected_window_id: Option<u64>,
}

pub(crate) fn token(value: &str) -> bool {
    !value.is_empty() && value.len() <= 255 && !value.contains(['|', '\r', '\n', '\0'])
}

fn number(value: Option<f64>) -> String {
    let Some(value) = value else { return String::new(); };
    let units = (value * 1_000_000.0).round() as i64;
    let magnitude = units.unsigned_abs();
    let sign = if units < 0 { "-" } else { "" };
    let whole = magnitude / 1_000_000;
    let remainder = magnitude % 1_000_000;
    if remainder == 0 { format!("{sign}{whole}") }
    else {
        let digits = format!("{remainder:06}");
        format!("{sign}{whole}.{}", digits.trim_end_matches('0'))
    }
}

fn valid_url_input(raw: &str) -> bool {
    if raw.len() > 2048 || raw.chars().any(|c| c.is_whitespace() || c.is_control() || c == '\\') { return false; }
    let Some((scheme, rest)) = raw.split_once("://") else { return false; };
    if !scheme.eq_ignore_ascii_case("http") && !scheme.eq_ignore_ascii_case("https") { return false; }
    let authority = rest.split(['/', '?', '#']).next().unwrap_or_default();
    !authority.is_empty() && !authority.contains('@')
}

impl Action {
    pub(crate) fn normalize(&mut self) -> Result<(), &'static str> {
        for n in [self.x, self.y, self.to_x, self.to_y].into_iter().flatten() {
            if !n.is_finite() || n.abs() > 1_000_000.0 || (n * 1_000_000.0).round() / 1_000_000.0 != n {
                return Err("invalid_action");
            }
        }
        let from = match (self.x, self.y) { (Some(_), Some(_)) => true, (None, None) => false, _ => return Err("invalid_action") };
        let to = self.to_x.is_some() && self.to_y.is_some();
        if self.to_x.is_some() != self.to_y.is_some() || to != (self.kind == Kind::Drag) { return Err("invalid_action"); }
        let coordinates = matches!(self.kind, Kind::Click | Kind::DoubleClick | Kind::RightClick | Kind::Drag | Kind::Scroll);
        if coordinates != from || (!coordinates && (self.display_id.is_some() || self.expected_window_id.is_some() || self.expected_app_bundle_id.is_some()))
            || (self.coord_space == Space::Image && (!coordinates || self.display_id.is_none())) {
            return Err("invalid_action");
        }
        if self.kind == Kind::Scroll {
            let deltas = [self.delta_x.unwrap_or_default(), self.delta_y.unwrap_or_default()];
            if deltas == [0, 0] || deltas.iter().any(|d| d.unsigned_abs() > 1920) { return Err("invalid_action"); }
        } else if self.delta_x.is_some() || self.delta_y.is_some() { return Err("invalid_action"); }
        if self.kind == Kind::Hotkey {
            self.keys.iter_mut().for_each(|key| key.make_ascii_lowercase());
            if !valid_keys(&self.keys) { return Err("invalid_hotkey"); }
        } else if !self.keys.is_empty() { return Err("invalid_action"); }
        if matches!(self.kind, Kind::OpenApp | Kind::ActivateApp) != self.app_name_or_bundle_id.is_some()
            || self.app_name_or_bundle_id.as_ref().is_some_and(|app| !token(app) || app.contains(['/', '\\', ':'])) {
            return Err("invalid_action");
        }
        if (self.kind == Kind::OpenUrl) != self.url.is_some() { return Err("invalid_action"); }
        if let Some(raw) = &mut self.url {
            if !valid_url_input(raw) { return Err("invalid_action"); }
            let url = tauri::Url::parse(raw).map_err(|_| "invalid_action")?;
            if url.host().is_none() || !url.username().is_empty() || url.password().is_some() || url.as_str().len() > 2048 {
                return Err("invalid_action");
            }
            *raw = url.to_string();
        }
        if (self.kind == Kind::Type) != self.text.is_some() { return Err("invalid_action"); }
        if let Some(text) = &mut self.text {
            if text.is_empty() || text.chars().any(|c| c.is_control() && !matches!(c, '\r' | '\n' | '\t')) {
                return Err("invalid_action");
            }
            *text = text.replace("\r\n", "\n").replace('\r', "\n");
        }
        Ok(())
    }

    pub(crate) fn action_digest(&self, generation: &str) -> String {
        let kind = match self.kind {
            Kind::Click => "click", Kind::DoubleClick => "double_click", Kind::RightClick => "right_click",
            Kind::Drag => "drag", Kind::Scroll => "scroll", Kind::Type => "type", Kind::Hotkey => "hotkey",
            Kind::OpenApp => "open_app", Kind::ActivateApp => "activate_app", Kind::OpenUrl => "open_url",
        };
        let space = match self.coord_space { Space::Logical => "logical", Space::Image => "image" };
        let display = self.display_id.unwrap_or_default();
        let app = self.app_name_or_bundle_id.as_deref().unwrap_or_default();
        let text = self.text.as_deref().unwrap_or_default();
        let text_len = text.len();
        let sha = hex::encode(digest(&SHA256, text.as_bytes()).as_ref());
        let dx = self.delta_x.map(|n| n.to_string()).unwrap_or_default();
        let dy = self.delta_y.map(|n| n.to_string()).unwrap_or_default();
        let keys = self.keys.join(",");
        let mut wire = format!("v1|gen={generation}|kind={kind}|coordSpace={space}|displayId={display}|x={}|y={}|toX={}|toY={}|dx={dx}|dy={dy}|keys={keys}|app={app}|textLen={text_len}|textSha256={sha}",
            number(self.x), number(self.y), number(self.to_x), number(self.to_y));
        if self.kind == Kind::OpenUrl {
            wire.push_str("|url=");
            wire.push_str(self.url.as_deref().unwrap_or_default());
        }
        hex::encode(digest(&SHA256, wire.as_bytes()).as_ref())
    }
}

fn modifier(name: &str) -> Option<u8> {
    match name { "cmd" => Some(1), "ctrl" => Some(2), "opt" | "alt" => Some(4), "shift" => Some(8), _ => None }
}

fn valid_keys(keys: &[String]) -> bool {
    let Some((base, modifiers)) = keys.split_last() else { return false; };
    if keys.len() > 5 || base.is_empty() || base.len() > 16 || !base.bytes().all(|c| c.is_ascii_alphanumeric())
        || modifier(base).is_some() { return false; }
    let mut used = 0;
    modifiers.iter().all(|key| {
        let Some(bit) = modifier(key) else { return false; };
        if used & bit != 0 { return false; }
        used |= bit;
        true
    })
}

pub(crate) fn terminal(app: &str) -> bool {
    matches!(app.trim().to_ascii_lowercase().as_str(),
        "com.apple.terminal" | "com.googlecode.iterm2" | "dev.warp.warp-stable" | "org.alacritty"
        | "net.kovidgoyal.kitty" | "com.mitchellh.ghostty" | "com.github.wez.wezterm" | "co.zeit.hyper"
        | "com.apple.scripteditor2" | "com.apple.automator" | "terminal" | "终端" | "終端機" | "iterm" | "iterm2"
        | "warp" | "alacritty" | "kitty" | "ghostty" | "wezterm" | "hyper" | "script editor" | "脚本编辑器" | "automator" | "自动操作"
        | "cmd" | "cmd.exe" | "powershell" | "powershell.exe" | "pwsh" | "pwsh.exe" | "wt" | "wt.exe"
        | "windowsterminal" | "windowsterminal.exe" | "windows terminal" | "conhost.exe" | "wscript.exe" | "cscript.exe"
        | "命令提示符" | "命令行")
}

fn submit_context(app: &str, title: &str) -> bool {
    if terminal(app) || matches!(app.trim().to_ascii_lowercase().as_str(),
        "wechat.exe" | "weixin.exe" | "qq.exe" | "feishu.exe" | "lark.exe" | "dingtalk.exe" | "wxwork.exe"
        | "outlook.exe" | "olk.exe" | "thunderbird.exe" | "slack.exe" | "telegram.exe" | "discord.exe" | "whatsapp.exe"
        | "com.tencent.xinwechat" | "微信" | "wechat" | "com.electron.lark" | "飞书" | "lark" | "feishu"
        | "com.alibaba.dingtalkmac" | "钉钉" | "dingtalk" | "com.tencent.weworkmac" | "企业微信" | "wecom"
        | "com.tencent.qq" | "qq" | "com.apple.mail" | "邮件" | "mail" | "com.apple.mobilesms" | "信息" | "messages"
        | "com.tinyspeck.slackmacgap" | "slack" | "ru.keepcoder.telegram" | "org.telegram.desktop" | "telegram"
        | "com.hnc.discord" | "discord" | "net.whatsapp.whatsapp" | "whatsapp") { return true; }
    let title = title.to_ascii_lowercase();
    ["支付", "付款", "转账", "汇款", "下单", "提交订单", "确认订单", "发信", "发送", "发布", "不可逆", "删除",
        "匯款", "打款", "结算", "結算", "下單", "确认购买", "立即购买", "充值", "提现", "收银台", "扣款",
        "發送", "發佈", "群发", "发帖", "发邮件", "发消息", "发微信", "回复邮件", "写邮件", "撰写邮件", "新建邮件", "提交", "刪除", "清空废纸篓", "清空回收站", "格式化", "销毁", "注销账号",
        "submit", "purchase", "alipay", "reply all", "compose mail", "new message", "erase disk", "wipe data", "format disk", "empty trash", "rm -rf", "payment", "pay now", "checkout", "transfer", "place order", "send", "publish", "irreversible", "delete"]
        .iter().any(|word| title.contains(*word))
}

pub(crate) fn hotkey_policy_with_context(keys: &[String], approved: bool, frontmost_app: &str, frontmost_title: &str) -> Result<(), &'static str> {
    hotkey_policy_for_platform(keys, approved, frontmost_app, frontmost_title, cfg!(target_os = "windows"))
}

pub(crate) fn hotkey_policy_for_platform(keys: &[String], approved: bool, app: &str, title: &str, windows: bool) -> Result<(), &'static str> {
    if !valid_keys(keys) { return Err("invalid_hotkey"); }
    let (base, modifiers) = keys.split_last().ok_or("invalid_hotkey")?;
    let mask = modifiers.iter().filter_map(|key| modifier(key)).fold(0, |a, b| a | b);
    let base = match base.as_str() { "enter" => "return", "backspace" => "delete", "esc" => "escape", key => key };
    if matches!((mask, base), (1 | 3 | 9, "q") | (5, "escape" | "power") | (9, "delete") | (4, "f4")
        | (6, "delete" | "forwarddelete") | (10, "escape")) || (windows && mask == 1 && base == "l") {
        return Err("blocked_hotkey");
    }
    if approved { return Ok(()); }
    if base == "return" {
        return if mask == 0 && !submit_context(app, title) { Ok(()) } else { Err("approval_required_submit") };
    }
    if base == "delete" && (mask == 1 || (windows && matches!(mask, 2 | 8))) { return Err("approval_required_submit"); }
    if terminal(app) { return Err("approval_required_hotkey"); }
    let primary = if windows { 2 } else { 1 };
    let common = matches!(base, "c" | "v" | "a" | "z" | "t" | "w" | "l" | "r" | "f" | "n" | "s" | "x" | "b" | "i" | "u"
        | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9");
    if (mask == primary && (common || (!windows && matches!(base, "m" | "h" | "tab"))))
        || (mask == primary | 8 && matches!(base, "z" | "t" | "n"))
        || (base == "tab" && (mask == 8 || (windows && mask == 4)))
        || (mask == 0 && matches!(base, "tab" | "space" | "delete" | "pageup" | "pagedown" | "home" | "end" | "up" | "down" | "left" | "right" | "escape")) {
        return Ok(());
    }
    Err("approval_required_hotkey")
}

pub(crate) fn multiline_allowed(role: &str, settable: bool, bundle: &str, approved: bool) -> bool {
    if !settable { return false; }
    match role {
        "AXTextArea" => approved || matches!(bundle, "com.apple.TextEdit" | "com.apple.Notes" | "com.apple.iWork.Pages"),
        "Edit" | "Document" => approved || matches!(bundle.to_ascii_lowercase().as_str(), "notepad.exe" | "wordpad.exe" | "winword.exe" | "obsidian.exe"),
        _ => false,
    }
}

#[cfg(any(target_os = "macos", test))]
pub(crate) fn window_exception(sensitive: bool, overlay: bool, owner: Option<u32>, included: bool) -> Result<bool, &'static str> {
    if sensitive && owner.is_none() { return Err("sensitive_window_unowned"); }
    Ok((sensitive || overlay) && included && owner.is_some())
}

#[cfg(any(target_os = "windows", test))]
pub(crate) fn axis(value: i32, origin: i32, size: i32) -> Result<i32, &'static str> {
    if size <= 1 { return Ok(0); }
    let offset = i64::from(value) - i64::from(origin);
    let denom = i64::from(size - 1);
    if !(0..=denom).contains(&offset) { return Err("display_unavailable"); }
    Ok(((offset * 65535 + denom / 2) / denom).clamp(0, 65535) as i32)
}
