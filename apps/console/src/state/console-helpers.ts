import type { ThemePref } from "../api/types.ts";

export function readThemePref(): ThemePref {
  const raw = document.documentElement.dataset.themePref;
  return raw === "dark" || raw === "light" || raw === "system" ? raw : "light";
}

export function resolveTheme(pref: ThemePref): "light" | "dark" {
  if (pref !== "system") return pref;
  return window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

export function writeThemeToDom(pref: ThemePref): "light" | "dark" {
  const resolved = resolveTheme(pref);
  document.documentElement.dataset.themePref = pref;
  document.documentElement.dataset.theme = resolved;
  const meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
  if (meta) meta.content = pref === "system" ? "light dark" : resolved;
  try { localStorage.setItem("pios-theme", pref); } catch { /* ignore storage errors */ }
  return resolved;
}

export function makeClientId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `msg-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}
