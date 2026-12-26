import { useEffect, useState } from "react";
import type { VoiceModeSend } from "@pios/contracts";

export type VoiceEntryMode = "single" | "continuous";

export interface VoiceModePrefs {
  readonly entryMode: VoiceEntryMode;
  readonly sendPolicy: VoiceModeSend;
}

const STORAGE_KEY = "pios.voiceModePrefs.v1";
const DEFAULT_PREFS: VoiceModePrefs = { entryMode: "single", sendPolicy: "preview_2s" };

let currentPrefs: VoiceModePrefs = readStoredPrefs();
const listeners = new Set<(prefs: VoiceModePrefs) => void>();

function readStoredPrefs(): VoiceModePrefs {
  try {
    if (typeof window === "undefined" || !window.localStorage) return DEFAULT_PREFS;
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_PREFS;
    const parsed = JSON.parse(raw) as Partial<VoiceModePrefs> | null;
    const entryMode: VoiceEntryMode = parsed?.entryMode === "continuous" ? "continuous" : "single";
    const sendPolicy: VoiceModeSend = parsed?.sendPolicy === "manual" || parsed?.sendPolicy === "direct"
      ? parsed.sendPolicy
      : "preview_2s";
    return { entryMode, sendPolicy };
  } catch {
    return DEFAULT_PREFS;
  }
}

function writeStoredPrefs(prefs: VoiceModePrefs): void {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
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
  };
  if (next.entryMode === currentPrefs.entryMode && next.sendPolicy === currentPrefs.sendPolicy) {
    return currentPrefs;
  }
  currentPrefs = next;
  writeStoredPrefs(next);
  for (const fn of listeners) fn(currentPrefs);
  return currentPrefs;
}

export function resetVoiceModePrefsForTests(): void {
  currentPrefs = DEFAULT_PREFS;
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
