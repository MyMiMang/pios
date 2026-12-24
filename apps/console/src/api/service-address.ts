import { validPort } from "@pios/contracts";

/** Inspect the original string before URL normalizes away credentials, dots or invisible characters.
 * Validation is local: do not contact the address to see whether it works. */
export function isSafeServiceAddress(raw: string, use: "driver" | "memory"): boolean {
  if (!raw || raw.length > 2048 || /[\s\\@?#%\p{Cc}\p{Cf}]/u.test(raw)) return false;
  const match = /^(https?):\/\/([^/]+)(\/.*)?$/i.exec(raw);
  if (!match) return false;
  const authority = match[2]!;
  const path = match[3] ?? "";
  if (authority.endsWith(":") || path.includes("//") || !/^[/\w.~-]*$/.test(path)) return false;
  if (path.split("/").some(part => part === ".." || part === ".")) return false;
  // Public service addresses only, never a signed link, embedded URL or credential.
  if (/(?:^|[/.])(?:sk-|gh[pousr]_|github_pat_|api[_-]?key[./_-]|token[./_-]|bearer[./_-]|[a-z0-9_-]{40,}(?:[./]|$))/i.test(raw)) return false;
  let url: URL;
  try { url = new URL(raw); } catch { return false; }
  const host = url.hostname;
  if (url.username || url.password || !host || !validPort(Number(url.port || (url.protocol === "https:" ? 443 : 80)))) return false;
  if (!host.startsWith("[")) {
    if (host.length > 253 || host !== authority.split(":")[0]?.toLowerCase()) return false;
    if (!host.split(".").every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return false;
  }
  if (use === "memory") return url.protocol === "https:" || (url.protocol === "http:" && host === "127.0.0.1");
  if (url.protocol !== "https:" || !host.includes(".") || /\.(?:localhost|invalid)$/.test(host)) return false;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    const first = Number(host.split(".")[0]);
    if (first === 0 || first === 127 || first >= 224 || host.startsWith("169.254.")) return false;
  }
  return !/\.(?:zip|tar|gz|tgz|xz|bz2|zst|7z|dmg|pkg|exe|msi|deb|rpm|bin|html?)\/?$/i.test(path);
}
