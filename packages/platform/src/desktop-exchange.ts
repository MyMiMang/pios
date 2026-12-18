import { randomBytes } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import type { DesktopExchangeFile, DesktopFileList, DesktopFilePull, DesktopFileRemove } from "../../contracts/src/index.ts";
import { DesktopError, type DesktopCli } from "./desktop-cli.ts";
import { assertCleanSyntax, assertNamesAllowed, below, verifyChain } from "./hard-guard/index.ts";
import { imagePreviewDataUrl, textPreview } from "./preview.ts";
import type { Writer } from "./writer.ts";

export const DESKTOP_EXCHANGE_DIR = "/home/kasm-user/Desktop/PiOS-Exchange" as const;
export const MAX_DESKTOP_FILE_BYTES = 12 * 1024 * 1024;
const MAX_PULL_B64_CHARS = Math.ceil(MAX_DESKTOP_FILE_BYTES / 3) * 4 + 1024;
const MAX_NAME_LEN = 128;
const MAX_EXCHANGE_FILES = 256;

const LIST_SH = [
  "dir=\"$1\"",
  "[ -d \"$dir\" ] && [ ! -L \"$dir\" ] || exit 0",
  "for f in \"$dir\"/*; do",
  "  [ -e \"$f\" ] || continue",
  "  [ -f \"$f\" ] && [ ! -L \"$f\" ] || continue",
  "  name=$(basename \"$f\")",
  "  case \"$name\" in .*) continue ;; esac",
  "  size=$(wc -c < \"$f\" | tr -d ' ')",
  "  mtime=$(stat -c '%Y' \"$f\" 2>/dev/null || echo 0)",
  "  printf '%s\\t%s\\t%s\\n' \"$size\" \"$mtime\" \"$name\"",
  "done",
].join("\n");

const PUSH_SH = [
  "dir=\"$1\"; name=\"$2\"",
  "mkdir -p \"$dir\" && [ -d \"$dir\" ] && [ ! -L \"$dir\" ] || exit 1",
  "target=\"$dir/$name\"",
  "[ ! -L \"$target\" ] || exit 1",
  "tmp=\"$dir/.pios-tmp-$$\"",
  "cat > \"$tmp\" && chmod 600 \"$tmp\" && mv -f \"$tmp\" \"$target\" || { rm -f \"$tmp\"; exit 1; }",
].join("\n");

const PULL_SH = [
  "p=\"$1/$2\"",
  "if [ ! -e \"$p\" ]; then echo '__PIOS_NOT_FOUND__'; exit 0; fi",
  "[ -f \"$p\" ] && [ ! -L \"$p\" ] || exit 2",
  "size=$(wc -c < \"$p\" | tr -d ' ')",
  "[ \"$size\" -le 12582912 ] || exit 3",
  "base64 \"$p\" | tr -d '\\r\\n'",
].join("\n");

const REMOVE_SH = [
  "p=\"$1/$2\"",
  "if [ ! -e \"$p\" ]; then echo '__PIOS_NOT_FOUND__'; exit 0; fi",
  "[ -f \"$p\" ] && [ ! -L \"$p\" ] || exit 2",
  "rm -f -- \"$p\" && echo '__PIOS_REMOVED__'",
].join("\n");

export type RunningDesktopTarget = Readonly<{ cli: DesktopCli; containerId: string }>;

const MIME_BY_EXT: Readonly<Record<string, string>> = {
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".json": "application/json",
  ".csv": "text/csv",
  ".tsv": "text/tab-separated-values",
  ".html": "text/html",
  ".htm": "text/html",
  ".css": "text/css",
  ".js": "application/javascript",
  ".mjs": "application/javascript",
  ".ts": "application/typescript",
  ".xml": "application/xml",
  ".yaml": "application/yaml",
  ".yml": "application/yaml",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".pdf": "application/pdf",
};

function inferMediaType(name: string): string {
  return MIME_BY_EXT[extname(name).toLowerCase()] ?? "application/octet-stream";
}

export function validateExchangeName(raw: unknown): string {
  if (typeof raw !== "string" || !raw || raw !== raw.trim() || raw.length > MAX_NAME_LEN) {
    throw new DesktopError("bad_request");
  }
  if (raw.startsWith(".") || /[\\/:\0\p{Cc}\p{Cf}\u202a-\u202e\u2066-\u2069]/u.test(raw.normalize("NFKC"))) {
    throw new DesktopError("bad_request");
  }
  try {
    assertCleanSyntax(raw, true);
    assertNamesAllowed(raw);
  } catch {
    throw new DesktopError("denied");
  }
  return raw;
}

function decodeBase64Payload(raw: unknown): Buffer {
  if (typeof raw !== "string") throw new DesktopError("bad_request");
  const clean = raw.replace(/\s+/g, "");
  if (clean.length > MAX_PULL_B64_CHARS) throw new DesktopError("bad_request");
  const bytes = Buffer.from(clean, "base64");
  if (bytes.byteLength > MAX_DESKTOP_FILE_BYTES || bytes.toString("base64") !== clean) {
    throw new DesktopError("bad_request");
  }
  return bytes;
}

/**
 * Isolated file exchange between host and desktop container without ANY Docker bind mount.
 * Running containers exchange bytes strictly via `docker exec -u 1000` streams; stopped
 * states stage files in `<writer.root>/desktop-exchange/` (0o700) and sync on next start.
 */
export function createDesktopExchange(writer: Pick<Writer, "root">) {
  const stagedDir = join(writer.root, "desktop-exchange");

  function ensureStagedDir(): string {
    mkdirSync(stagedDir, { recursive: true, mode: 0o700 });
    verifyChain(stagedDir);
    const st = lstatSync(stagedDir);
    if (st.isSymbolicLink() || !st.isDirectory()) throw new DesktopError("integrity_error");
    return stagedDir;
  }

  function stagedPath(name: string): string {
    const dest = join(stagedDir, name);
    if (!below(stagedDir, dest)) throw new DesktopError("denied");
    return dest;
  }

  function listStaged(): DesktopExchangeFile[] {
    if (!existsSync(stagedDir)) return [];
    verifyChain(stagedDir);
    const dirStat = lstatSync(stagedDir);
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) return [];
    const files: DesktopExchangeFile[] = [];
    for (const item of readdirSync(stagedDir, { withFileTypes: true })) {
      if (item.name.startsWith(".")) continue;
      let valid: string;
      try { valid = validateExchangeName(item.name); } catch { continue; }
      const full = stagedPath(valid);
      try {
        verifyChain(full);
        const st = lstatSync(full);
        if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_DESKTOP_FILE_BYTES) continue;
        files.push(Object.freeze({
          name: valid, sizeBytes: st.size, updatedAt: Math.floor(st.mtimeMs), location: "staged",
        }));
      } catch { continue; }
      if (files.length >= MAX_EXCHANGE_FILES) break;
    }
    return files.sort((a, b) => a.name.localeCompare(b.name));
  }

  function writeStagedAtomic(name: string, bytes: Buffer): number {
    ensureStagedDir();
    const dest = stagedPath(name);
    verifyChain(dest);
    if (existsSync(dest)) {
      const existing = lstatSync(dest);
      if (existing.isSymbolicLink() || !existing.isFile()) throw new DesktopError("denied");
    }
    const tmp = join(stagedDir, `.tmp-${randomBytes(8).toString("hex")}`);
    verifyChain(tmp);
    writeFileSync(tmp, bytes, { mode: 0o600 });
    try {
      renameSync(tmp, dest);
    } catch (error) {
      try { unlinkSync(tmp); } catch { /* ignore */ }
      throw error;
    }
    return Math.floor(lstatSync(dest).mtimeMs);
  }

  async function pushToContainer(target: RunningDesktopTarget, name: string, bytes: Buffer): Promise<void> {
    await target.cli(
      ["exec", "-i", "-u", "1000", target.containerId, "/bin/sh", "-c", PUSH_SH, "_", DESKTOP_EXCHANGE_DIR, name],
      { stdin: bytes, timeout: 40_000 },
    );
  }

  async function list(target: RunningDesktopTarget | null): Promise<DesktopFileList> {
    if (!target) {
      return Object.freeze({
        running: false, exchangeDir: DESKTOP_EXCHANGE_DIR, files: Object.freeze(listStaged()),
      });
    }
    const raw = await target.cli(
      ["exec", "-u", "1000", target.containerId, "/bin/sh", "-c", LIST_SH, "_", DESKTOP_EXCHANGE_DIR],
      { timeout: 20_000 },
    );
    const files: DesktopExchangeFile[] = [];
    for (const line of raw.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const parts = line.split("\t");
      if (parts.length !== 3) continue;
      const sizeBytes = Number(parts[0]);
      const mtimeSec = Number(parts[1]);
      let name: string;
      try { name = validateExchangeName(parts[2]); } catch { continue; }
      if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 0 || sizeBytes > MAX_DESKTOP_FILE_BYTES) continue;
      const updatedAt = Number.isFinite(mtimeSec) && mtimeSec > 0 ? Math.floor(mtimeSec * 1000) : 0;
      files.push(Object.freeze({ name, sizeBytes, updatedAt, location: "desktop" }));
      if (files.length >= MAX_EXCHANGE_FILES) break;
    }
    files.sort((a, b) => a.name.localeCompare(b.name));
    return Object.freeze({ running: true, exchangeDir: DESKTOP_EXCHANGE_DIR, files: Object.freeze(files) });
  }

  function removeStagedIfExists(name: string): boolean {
    if (!existsSync(stagedDir)) return false;
    verifyChain(stagedDir);
    const full = stagedPath(name);
    if (!existsSync(full)) return false;
    verifyChain(full);
    const st = lstatSync(full);
    if (st.isSymbolicLink() || !st.isFile()) throw new DesktopError("denied");
    unlinkSync(full);
    return true;
  }

  async function push(rawName: string, dataBase64: string, target: RunningDesktopTarget | null): Promise<DesktopExchangeFile> {
    const name = validateExchangeName(rawName);
    const bytes = decodeBase64Payload(dataBase64);
    if (target) {
      await pushToContainer(target, name, bytes);
      removeStagedIfExists(name);
      return Object.freeze({ name, sizeBytes: bytes.byteLength, updatedAt: Date.now(), location: "desktop" });
    }
    const updatedAt = writeStagedAtomic(name, bytes);
    return Object.freeze({ name, sizeBytes: bytes.byteLength, updatedAt, location: "staged" });
  }

  async function pull(rawName: string, target: RunningDesktopTarget | null): Promise<DesktopFilePull> {
    const name = validateExchangeName(rawName);
    let bytes: Buffer;
    if (target) {
      const out = await target.cli(
        ["exec", "-u", "1000", target.containerId, "/bin/sh", "-c", PULL_SH, "_", DESKTOP_EXCHANGE_DIR, name],
        { timeout: 40_000, maxOutputBytes: MAX_PULL_B64_CHARS },
      );
      if (out.trim() === "__PIOS_NOT_FOUND__") throw new DesktopError("not_found");
      bytes = decodeBase64Payload(out);
    } else {
      if (!existsSync(stagedDir)) throw new DesktopError("not_found");
      verifyChain(stagedDir);
      const full = stagedPath(name);
      if (!existsSync(full)) throw new DesktopError("not_found");
      verifyChain(full);
      const st = lstatSync(full);
      if (st.isSymbolicLink() || !st.isFile()) throw new DesktopError("denied");
      if (st.size > MAX_DESKTOP_FILE_BYTES) throw new DesktopError("bad_request");
      bytes = readFileSync(full);
    }
    const mediaType = inferMediaType(name);
    const preview = textPreview(mediaType, bytes, undefined, name);
    const imageDataUrl = imagePreviewDataUrl(mediaType, bytes);
    return Object.freeze({
      name,
      sizeBytes: bytes.byteLength,
      mediaType,
      dataBase64: bytes.toString("base64"),
      isText: preview.isText,
      content: preview.content,
      truncated: preview.truncated,
      ...(imageDataUrl ? { imageDataUrl } : {}),
    });
  }

  async function remove(rawName: string, target: RunningDesktopTarget | null): Promise<DesktopFileRemove> {
    const name = validateExchangeName(rawName);
    let removedAny = false;
    if (target) {
      const out = await target.cli(
        ["exec", "-u", "1000", target.containerId, "/bin/sh", "-c", REMOVE_SH, "_", DESKTOP_EXCHANGE_DIR, name],
        { timeout: 20_000 },
      );
      if (out.trim() === "__PIOS_REMOVED__") removedAny = true;
    }
    if (removeStagedIfExists(name)) removedAny = true;
    if (!removedAny) throw new DesktopError("not_found");
    return Object.freeze({ name, removed: true });
  }

  async function syncStagedToContainer(cli: DesktopCli, containerId: string): Promise<void> {
    const files = listStaged();
    if (!files.length) return;
    const target: RunningDesktopTarget = { cli, containerId };
    for (const item of files) {
      const full = stagedPath(item.name);
      verifyChain(full);
      const st = lstatSync(full);
      if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_DESKTOP_FILE_BYTES) continue;
      await pushToContainer(target, item.name, readFileSync(full));
      removeStagedIfExists(item.name);
    }
  }

  function clearStaged(): void {
    if (!existsSync(stagedDir)) return;
    verifyChain(stagedDir);
    const st = lstatSync(stagedDir);
    if (st.isSymbolicLink() || !st.isDirectory()) return;
    rmSync(stagedDir, { recursive: true, force: true });
  }

  return Object.freeze({ list, push, pull, remove, syncStagedToContainer, clearStaged });
}
