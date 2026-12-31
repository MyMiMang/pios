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

// Coordinates here increase right and down. A lost saved display falls back to primary.
fn capsule_origin(size: [f64; 2], primary: [f64; 4], custom: Option<([f64; 2], [f64; 4])>, margin: f64) -> [f64; 2] {
    let (pos, [left, top, right, bottom]) = custom.unwrap_or_else(|| {
        let [left, top, right, _] = primary;
        ([(left + right - size[0]) / 2.0, top + margin], primary)
    });
    [pos[0].clamp(left, (right - size[0]).max(left)), pos[1].clamp(top, (bottom - size[1]).max(top))]
}

#[cfg(windows)]
pub(crate) type WindowsPlacement = ([i32; 2], [i32; 4]);

#[cfg(windows)]
pub(crate) fn windows_origin(size: [i32; 2], primary: [i32; 4], custom: Option<WindowsPlacement>) -> [i32; 2] {
    capsule_origin(size.map(f64::from), primary.map(f64::from),
        custom.map(|(pos, area)| (pos.map(f64::from), area.map(f64::from))), 12.0).map(|v| v.floor() as i32)
}

#[cfg(target_os = "macos")]
#[no_mangle]
extern "C" fn pios_overlay_origin(x: *mut f64, y: *mut f64, width: f64, height: f64,
    left: f64, top: f64, right: f64, bottom: f64, custom: bool) {
    // AppKit supplies two distinct, initialized CGFloat locals (f64 on both targets).
    unsafe {
        let area = [left, -top, right, -bottom];
        let [new_x, new_y] = capsule_origin([width, height], area, custom.then_some(([*x, -*y], area)), 10.0);
        *x = new_x;
        *y = -new_y;
    }
}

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
