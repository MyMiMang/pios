#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct Shortcut {
    modifiers: u8,
    key: Key,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Key { Space, Alphanumeric(u8), Function(u8) }

const CMD: u8 = 1;
const CTRL: u8 = 2;
const ALT: u8 = 4;
const SHIFT: u8 = 8;
pub(super) const UNAVAILABLE: &str = "hotkey-unavailable";

impl Shortcut {
    pub(super) fn default_for(windows: bool) -> Self {
        Self { modifiers: if windows { CTRL | SHIFT } else { ALT }, key: Key::Space }
    }

    pub(super) fn parse(s: &str) -> Result<Self, &'static str> {
        const INVALID: &str = "invalid-hotkey";
        if s.len() > 96 { return Err(INVALID); }
        let mut tokens = s.split('+').peekable();
        let mut modifiers = 0;
        let mut key = None;
        while let Some(token) = tokens.next() {
            let token = token.trim().to_ascii_uppercase();
            if tokens.peek().is_some() {
                let bit = match token.as_str() {
                    "CMD" | "COMMAND" | "META" | "SUPER" => CMD,
                    "CTRL" | "CONTROL" => CTRL,
                    "ALT" | "OPTION" => ALT,
                    "SHIFT" => SHIFT,
                    _ => return Err(INVALID),
                };
                if modifiers & bit != 0 { return Err(INVALID); }
                modifiers |= bit;
            } else {
                key = Some(match token.as_bytes() {
                    b"SPACE" => Key::Space,
                    &[c] if c.is_ascii_uppercase() || c.is_ascii_digit() => Key::Alphanumeric(c),
                    [b'F', n @ b'1'..=b'9'] => Key::Function(*n - b'0'),
                    [b'F', b'1', n @ b'0'..=b'2'] => Key::Function(10 + *n - b'0'),
                    // Tab, Delete and Escape are not in the supported alphabet (including all system combos).
                    _ => return Err(INVALID),
                });
            }
        }
        let key = key.ok_or(INVALID)?;
        if modifiers == 0 || matches!((modifiers, key),
            (CMD, Key::Space | Key::Alphanumeric(b'Q' | b'W' | b'H' | b'M')) |
            (CMD | CTRL, Key::Alphanumeric(b'C' | b'V' | b'X' | b'A' | b'Z')) |
            (SHIFT, Key::Alphanumeric(_)) |
            (ALT, Key::Function(4))) { return Err(INVALID); }
        Ok(Self { modifiers, key })
    }

    pub(super) fn canonical(self, windows: bool) -> String {
        let mut out = String::new();
        for (bit, label) in [(CMD, "Cmd+"), (CTRL, "Ctrl+"),
            (ALT, if windows { "Alt+" } else { "Option+" }), (SHIFT, "Shift+")] {
            if self.modifiers & bit != 0 { out.push_str(label); }
        }
        match self.key {
            Key::Space => out.push_str("Space"),
            Key::Alphanumeric(c) => out.push(char::from(c)),
            Key::Function(n) => { out.push('F'); out.push_str(&n.to_string()); }
        }
        out
    }

    #[cfg(any(target_os = "macos", test))]
    pub(super) fn carbon(self) -> (u32, u32) {
        const KEYS: [u32; 26] = [0, 11, 8, 2, 14, 3, 5, 4, 34, 38, 40, 37, 46,
            45, 31, 35, 12, 15, 1, 17, 32, 9, 13, 7, 16, 6];
        const DIGITS: [u32; 10] = [29, 18, 19, 20, 21, 23, 22, 26, 28, 25];
        const FUNCTIONS: [u32; 12] = [122, 120, 99, 118, 96, 97, 98, 100, 101, 109, 103, 111];
        let key = match self.key {
            Key::Space => 49,
            Key::Alphanumeric(c @ b'A'..=b'Z') => KEYS[usize::from(c - b'A')],
            Key::Alphanumeric(c) => DIGITS[usize::from(c - b'0')],
            Key::Function(n) => FUNCTIONS[usize::from(n - 1)],
        };
        (key, self.mask([(CMD, 0x0100), (CTRL, 0x1000), (ALT, 0x0800), (SHIFT, 0x0200)]))
    }

    #[cfg(any(windows, test))]
    pub(super) fn win32(self) -> (u32, u32) {
        let key = match self.key {
            Key::Space => 0x20,
            Key::Alphanumeric(c) => u32::from(c),
            Key::Function(n) => 0x6f + u32::from(n),
        };
        (key, self.mask([(CMD, 0x0008), (CTRL, 0x0002), (ALT, 0x0001), (SHIFT, 0x0004)]) | 0x4000)
    }

    fn mask(self, bits: [(u8, u32); 4]) -> u32 {
        bits.into_iter().filter(|&(bit, _)| self.modifiers & bit != 0).fold(0, |m, (_, bit)| m | bit)
    }
}

// Runs on the OS registration owner. A failed unregister leaves the old handle
// intact; a failed rollback leaves no registration and callers must disarm.
pub(super) fn switch<T: Copy>(active: &mut Option<(Shortcut, T)>, requested: Option<Shortcut>,
    mut register: impl FnMut(Shortcut) -> Option<T>, unregister: impl FnOnce(T) -> bool) -> Result<(), &'static str> {
    if active.map(|(key, _)| key) == requested { return Ok(()); }
    let previous = *active;
    if previous.is_some_and(|(_, handle)| !unregister(handle)) { return Err(UNAVAILABLE); }
    *active = None;
    let Some(key) = requested else { return Ok(()); };
    if let Some(handle) = register(key) { *active = Some((key, handle)); return Ok(()); }
    if let Some((old, _)) = previous { *active = register(old).map(|handle| (old, handle)); }
    Err(UNAVAILABLE)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shortcut_aliases_and_platform_keycodes() {
        let key = Shortcut::parse(" shift + alt + control + super + f12 ").unwrap();
        assert_eq!(key.canonical(false), "Cmd+Ctrl+Option+Shift+F12");
        assert_eq!(key.canonical(true), "Cmd+Ctrl+Alt+Shift+F12");
        assert_eq!(key.carbon(), (111, 0x1b00));
        assert_eq!(key.win32(), (0x7b, 0x400f));
        assert_eq!(Shortcut::default_for(false).carbon(), (49, 0x800));
        assert_eq!(Shortcut::default_for(true).win32(), (0x20, 0x4006));
        assert_eq!(Shortcut::parse("Command+B").unwrap().carbon(), (11, 0x100));
        assert_eq!(Shortcut::parse("Option+0").unwrap().win32(), (0x30, 0x4001));
        assert_eq!(Shortcut::parse("Meta+Z").unwrap_err(), "invalid-hotkey");
        assert!(Shortcut::parse("Cmd+Shift+C").is_ok());
    }

    #[test]
    fn rejects_unsupported_and_reserved_combinations() {
        for key in ["", "A", "Space", "Ctrl", "Ctrl++A", "Cmd+Super+A", "Option+Alt+B", "Ctrl+F13",
            "Cmd+Q", "Cmd+W", "Cmd+Tab", "Cmd+H", "Cmd+M", "Cmd+Space", "Alt+F4", "Alt+Tab",
            "Ctrl+Alt+Delete", "Ctrl+Shift+Escape", "Cmd+C", "Cmd+V", "Cmd+X", "Cmd+A", "Cmd+Z",
            "Ctrl+C", "Ctrl+V", "Ctrl+X", "Ctrl+A", "Ctrl+Z", "Shift+A", "Shift+1", "Super+Q"] {
            assert_eq!(Shortcut::parse(key), Err("invalid-hotkey"), "{key}");
        }
    }

    #[test]
    fn switching_is_idempotent_and_rolls_back_occupied_keys() {
        let old = Shortcut::default_for(false);
        let new = Shortcut::parse("Alt+F3").unwrap();
        let mut active = Some((old, 1));
        assert_eq!(switch(&mut active, Some(old), |_| panic!(), |_| panic!()), Ok(()));
        assert_eq!(switch(&mut active, Some(new), |_| panic!(), |_| false), Err(UNAVAILABLE));
        assert_eq!(active, Some((old, 1)));
        let log = std::cell::RefCell::new(Vec::new());
        assert_eq!(switch(&mut active, Some(new), |key| {
            log.borrow_mut().push(Some(key)); (key == old).then_some(2)
        }, |handle| { assert_eq!(handle, 1); log.borrow_mut().push(None); true }), Err(UNAVAILABLE));
        assert_eq!(log.into_inner(), vec![None, Some(new), Some(old)]);
        assert_eq!(active, Some((old, 2)));
        assert_eq!(switch(&mut active, Some(new), |_| Some(3), |_| true), Ok(()));
        assert_eq!(active, Some((new, 3)));
        assert_eq!(switch(&mut active, Some(old), |_| None, |_| true), Err(UNAVAILABLE));
        assert_eq!(active, None);
    }
}
