import { randomBytes } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { verifyChain } from "../../packages/platform/src/index.ts";

export type DesktopAutoStartView = Readonly<{ enabled: boolean }>;

export interface DesktopPrefsService {
  get(): DesktopAutoStartView;
  set(enabled: boolean): DesktopAutoStartView;
}

/**
 * Persists optional assistant-desktop preferences in run/desktop-prefs.json
 * with 0600 atomic temp-rename and symlink chain verification.
 */
export function createDesktopPrefs(writerRoot: string): DesktopPrefsService {
  const prefsPath = join(writerRoot, "run", "desktop-prefs.json");
  let loaded = false;
  let autoStart = false;

  function ensureLoaded(): void {
    if (loaded) return;
    loaded = true;
    if (!existsSync(prefsPath)) return;
    try {
      verifyChain(prefsPath);
      const st = lstatSync(prefsPath);
      if (st.isSymbolicLink() || !st.isFile() || st.size > 4096) return;
      const parsed: unknown = JSON.parse(readFileSync(prefsPath, "utf8"));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed) &&
        "autoStart" in parsed && typeof parsed.autoStart === "boolean") {
        autoStart = parsed.autoStart;
      }
    } catch {
      /* fall back to safe default when absent or malformed */
    }
  }

  function save(): void {
    const dir = join(writerRoot, "run");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    verifyChain(dir);
    const tmp = join(dir, `.desktop-prefs-${randomBytes(6).toString("hex")}.tmp`);
    verifyChain(tmp);
    writeFileSync(tmp, JSON.stringify({ autoStart }, null, 2), { mode: 0o600 });
    try {
      renameSync(tmp, prefsPath);
    } catch (error) {
      try { unlinkSync(tmp); } catch { /* ignore */ }
      throw error;
    }
  }

  function get(): DesktopAutoStartView {
    ensureLoaded();
    return Object.freeze({ enabled: autoStart });
  }

  function set(enabled: boolean): DesktopAutoStartView {
    ensureLoaded();
    autoStart = Boolean(enabled);
    save();
    return Object.freeze({ enabled: autoStart });
  }

  return Object.freeze({ get, set });
}
