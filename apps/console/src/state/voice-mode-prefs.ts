import { useEffect, useState } from "react";
import type { VoiceModeSend } from "@pios/contracts";

export type VoiceEntryMode = "single" | "continuous";

export interface VoiceModePrefs {
  readonly entryMode: VoiceEntryMode;
  readonly sendPolicy: VoiceModeSend;
  readonly autoSpeak: boolean;
}

export const VOICE_MODE_PREFS_STORAGE_KEY = "pios.voiceModePrefs.v2";
const DEFAULT_PREFS: VoiceModePrefs = { entryMode: "continuous", sendPolicy: "direct", autoSpeak: true };

let currentPrefs: VoiceModePrefs = readStoredPrefs();
const listeners = new Set<(prefs: VoiceModePrefs) => void>();

export function readStoredPrefs(): VoiceModePrefs {
  try {
    if (typeof window === "undefined" || !window.localStorage) return DEFAULT_PREFS;
    const raw = window.localStorage.getItem(VOICE_MODE_PREFS_STORAGE_KEY);
    if (!raw) return DEFAULT_PREFS;
    const parsed = JSON.parse(raw) as Partial<VoiceModePrefs> | null;
    const entryMode: VoiceEntryMode = parsed?.entryMode === "single" ? "single" : "continuous";
    const sendPolicy: VoiceModeSend = parsed?.sendPolicy === "preview_2s" || parsed?.sendPolicy === "manual"
      ? parsed.sendPolicy
      : "direct";
    const autoSpeak = typeof parsed?.autoSpeak === "boolean" ? parsed.autoSpeak : true;
    return { entryMode, sendPolicy, autoSpeak };
  } catch {
    return DEFAULT_PREFS;
  }
}

function writeStoredPrefs(prefs: VoiceModePrefs): void {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      window.localStorage.setItem(VOICE_MODE_PREFS_STORAGE_KEY, JSON.stringify(prefs));
    }
  } catch {
    // Ignore restricted storage environments.
  }
}

export function getVoiceModePrefs(): VoiceModePrefs {
  return currentPrefs;
}

export function setVoiceModePrefs(patch: Partial<VoiceModePrefs>): VoiceModePrefs {
  const next: VoiceModePrefs = {
    entryMode: patch.entryMode ?? currentPrefs.entryMode,
    sendPolicy: patch.sendPolicy ?? currentPrefs.sendPolicy,
    autoSpeak: patch.autoSpeak ?? currentPrefs.autoSpeak,
  };
  if (
    next.entryMode === currentPrefs.entryMode
    && next.sendPolicy === currentPrefs.sendPolicy
    && next.autoSpeak === currentPrefs.autoSpeak
  ) {
    return currentPrefs;
  }
  currentPrefs = next;
  writeStoredPrefs(next);
  for (const fn of listeners) fn(currentPrefs);
  return currentPrefs;
}

export function resetVoiceModePrefsForTests(): void {
  currentPrefs = readStoredPrefs();
  for (const fn of listeners) fn(currentPrefs);
}

export function useVoiceModePrefs(): readonly [VoiceModePrefs, (patch: Partial<VoiceModePrefs>) => void] {
  const [prefs, setPrefs] = useState<VoiceModePrefs>(() => currentPrefs);
  useEffect(() => {
    setPrefs(currentPrefs);
    listeners.add(setPrefs);
    return () => { listeners.delete(setPrefs); };
  }, []);
  return [prefs, patch => { setVoiceModePrefs(patch); }] as const;
}
