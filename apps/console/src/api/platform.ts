export type ConsolePlatform = "macos" | "windows" | "other";

export interface PlatformDetectHint {
  readonly driverEngineKind?: string | null | undefined;
  readonly permsPlatform?: string | null | undefined;
  readonly userAgent?: string | null | undefined;
  readonly navigatorPlatform?: string | null | undefined;
}

function classifyPlatformString(raw: string | null | undefined): ConsolePlatform | null {
  const clean = raw?.trim() ?? "";
  if (!clean) return null;
  // Strip "darwin" before testing /win/i because "darwin" contains the substring "win".
  if (/win/i.test(clean.replace(/darwin/gi, ""))) return "windows";
  if (/mac|darwin/i.test(clean)) return "macos";
  return null;
}

export function detectConsolePlatform(hint?: PlatformDetectHint): ConsolePlatform {
  const engine = hint?.driverEngineKind?.trim().toLowerCase() ?? "";
  const perms = hint?.permsPlatform?.trim().toLowerCase() ?? "";
  if (engine === "native_windows" || engine === "win32" || perms === "windows" || perms === "win32") {
    return "windows";
  }
  if (engine === "native_macos" || perms === "macos" || perms === "darwin") {
    return "macos";
  }

  const hasExplicitNav = hint !== undefined
    && (hint.navigatorPlatform !== undefined || hint.userAgent !== undefined);
  if (hasExplicitNav) {
    return classifyPlatformString(hint.navigatorPlatform)
      ?? classifyPlatformString(hint.userAgent)
      ?? "other";
  }

  if (typeof navigator !== "undefined") {
    const navPlatform = typeof navigator.platform === "string" ? navigator.platform : "";
    const ua = typeof navigator.userAgent === "string" ? navigator.userAgent : "";
    return classifyPlatformString(navPlatform) ?? classifyPlatformString(ua) ?? "other";
  }
  return "other";
}

export function formatPlatformShortcut(macLabel: string, platform: ConsolePlatform): string {
  if (platform === "macos") return macLabel;
  return macLabel
    .replace(/⌘(?:\s*\+\s*)?/g, "Ctrl+")
    .replace(/⌃(?:\s*\+\s*)?/g, "Ctrl+")
    .replace(/⌥(?:\s*\+\s*)?/g, "Alt+")
    .replace(/⇧(?:\s*\+\s*)?/g, "Shift+")
    .replace(/⌫/g, "Backspace")
    .replace(/[⏎↵]/g, "Enter")
    .replace(/(?:Ctrl\+){2,}/g, "Ctrl+");
}
