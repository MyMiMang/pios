export type VoiceHotkeyPlatform = "macos" | "windows" | "darwin" | "win32" | "linux" | (string & {});

const CMD = 1, CTRL = 2, ALT = 4, SHIFT = 8;
const modifiers: ReadonlyMap<string, number> = new Map([
  ["CMD", CMD], ["COMMAND", CMD], ["META", CMD], ["SUPER", CMD],
  ["CTRL", CTRL], ["CONTROL", CTRL], ["ALT", ALT], ["OPTION", ALT], ["SHIFT", SHIFT],
]);
const isWindows = (platform?: VoiceHotkeyPlatform) => platform === "windows" || platform === "win32";

export function defaultVoiceHotkeyShortcut(platform?: VoiceHotkeyPlatform): string {
  return isWindows(platform) ? "Ctrl+Shift+Space" : "Option+Space";
}

/** Keep byte length, Unicode whitespace and ASCII casing aligned with Rust's Shortcut::parse. */
export function normalizeVoiceHotkeyShortcut(raw: string, platform?: VoiceHotkeyPlatform): string | null {
  if (!raw || raw.length > 96 || new TextEncoder().encode(raw).length > 96) return null;
  const tokens = raw.split("+").map(token => token.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, "")
    .replace(/[a-z]/g, c => c.toUpperCase()));
  const key = tokens.pop();
  if (!key || !/^(?:SPACE|[A-Z0-9]|F(?:[1-9]|1[0-2]))$/.test(key)) return null;
  let mask = 0;
  for (const token of tokens) {
    const bit = modifiers.get(token);
    if (bit === undefined || (mask & bit) !== 0) return null;
    mask |= bit;
  }
  if (!mask || (mask === CMD && /^(?:SPACE|[QWHM])$/.test(key)) ||
    ((mask === CMD || mask === CTRL) && /^[CVXAZ]$/.test(key)) ||
    (mask === SHIFT && /^[A-Z0-9]$/.test(key)) || (mask === ALT && key === "F4")) return null;

  return (mask & CMD ? "Cmd+" : "") + (mask & CTRL ? "Ctrl+" : "") +
    (mask & ALT ? (isWindows(platform) ? "Alt+" : "Option+") : "") +
    (mask & SHIFT ? "Shift+" : "") + (key === "SPACE" ? "Space" : key);
}

export function isValidVoiceHotkeyShortcut(raw: string, platform?: VoiceHotkeyPlatform): boolean {
  return normalizeVoiceHotkeyShortcut(raw, platform) !== null;
}
