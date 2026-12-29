use serde::Deserialize;
#[cfg(target_os = "macos")]
use std::ffi::{c_char, CString};

#[cfg(target_os = "macos")]
extern "C" { fn pios_overlay_apply(version: u64, state: i32, text: *const c_char); }

#[derive(Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Phase { Hidden, Listening, Looking, Acting, Stopped, AwaitingApproval = 5 }

#[cfg(test)]
#[path = "host_overlay_tests.rs"]
mod tests;

#[derive(Default)]
pub(crate) struct Overlay { revision: u64, visible: bool }

fn presentation(mut phase: Phase, label: &str, stopped: bool) -> (Phase, String) {
    if phase != Phase::Hidden && stopped { phase = Phase::Stopped; }
    let text = label.chars().filter(|c| !c.is_control()).take(40).collect::<String>();
    let default = match phase { Phase::Hidden => "", Phase::Listening => "在听", Phase::Looking => "在看",
        Phase::Acting => "正在操作", Phase::Stopped => "已停手", Phase::AwaitingApproval => "等待你确认" };
    (phase, if text.is_empty() || matches!(phase, Phase::Hidden | Phase::Stopped) { default.to_owned() } else { text })
}

impl Overlay {
    pub(crate) fn update(&mut self, phase: Phase, label: &str, stopped: bool) {
        let (phase, text) = presentation(phase, label, stopped);
        self.visible = phase != Phase::Hidden;
        self.revision = self.revision.checked_add(1).expect("overlay revision");
        #[cfg(target_os = "windows")]
        crate::win32_overlay::apply(self.revision, phase as i32, &text);
        #[cfg(target_os = "macos")]
        let text = CString::new(text).expect("control characters removed");
        #[cfg(target_os = "macos")]
        unsafe { pios_overlay_apply(self.revision, phase as i32, text.as_ptr()); }
    }

    pub(crate) fn stop(&mut self) {
        if self.visible { self.update(Phase::Stopped, "", true); }
    }
}
