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

export function triggerBase64Download(title: string, mediaType: string, base64: string): void {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const blob = new Blob([bytes], { type: mediaType || "application/octet-stream" });
  const url = URL.createObjectURL(blob);
  const cleanName = title.replace(/[《》\\/:*?"<>|]/g, "").trim() || "pios-file";
  const ext = mediaType.includes("csv")
    ? ".csv"
    : mediaType.includes("markdown")
      ? ".md"
      : mediaType.includes("json")
        ? ".json"
        : mediaType.includes("plain")
          ? ".txt"
          : "";
  const link = document.createElement("a");
  link.href = url;
  link.download = ext && !cleanName.endsWith(ext) ? `${cleanName}${ext}` : cleanName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
