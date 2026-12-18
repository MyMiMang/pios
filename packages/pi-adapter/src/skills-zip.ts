import { crc32, inflateRawSync } from "node:zlib";
import { isForeignProductName } from "../../platform/src/index.ts";
import { RuntimeError } from "../../runtime/src/index.ts";

export const MAX_SKILL_ZIP_BYTES = 4 * 1024 * 1024;
export const MAX_SKILL_UNZIP_BYTES = 16 * 1024 * 1024;
export const MAX_SKILL_FILES = 128;
const MAX_RATIO = 100;
const SMALL_COMPRESSED_MAX_OUTPUT = 256 * 1024;
const MAX_COMMENT_SCAN = 65_557;

export type ExtractedZipEntry = Readonly<{ path: string; bytes: Buffer }>;
export type UnpackedSkillZip = Readonly<{
  files: readonly ExtractedZipEntry[];
  topDirName: string | null;
}>;

function fail(reason = "unsafe_archive"): never {
  throw new RuntimeError(reason, "unsafe_archive");
}

function assertOk(condition: unknown, reason = "unsafe_archive"): asserts condition {
  if (!condition) fail(reason);
}

function findEocd(buf: Buffer): number {
  const minOffset = Math.max(0, buf.length - MAX_COMMENT_SCAN);
  for (let i = buf.length - 22; i >= minOffset; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      const commentLen = buf.readUInt16LE(i + 20);
      if (i + 22 + commentLen === buf.length) return i;
    }
  }
  return -1;
}

const BLOCKED_SKILL_DIRS = new Set([
  "__macosx", ".git", ".ssh", ".aws", ".gnupg", ".kube", ".docker", ".pi", ".agents",
  ".codex", ".claude", ".gemini", "keychains", ".password-store",
]);
const BLOCKED_SKILL_FILES = new Set([
  ".ds_store", "thumbs.db", ".env", ".npmrc", ".netrc", ".git-credentials",
  ".vault-token", "known_hosts", "authorized_keys", "application_default_credentials.json",
]);
const SAFE_ENV_TEMPLATE_RE = /^\.env\.(?:example|sample|template|dist)$/i;

export function assertSafeSkillRelPath(raw: string): void {
  if (!raw || raw.length > 512 || raw.includes("\0") || raw.includes("\\") ||
    raw.startsWith("/") || /^[a-zA-Z]:/.test(raw) || raw.endsWith("/") || raw.includes("//")) {
    throw new Error("Invalid skill path");
  }
  const parts = raw.split("/");
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!;
    if (!part || part === "." || part === ".." || /[\u0000-\u001f\u007f\p{Cf}\u202a-\u202e\u2066-\u2069]/u.test(part)) {
      throw new Error("Unsafe skill path segment");
    }
    const lower = part.normalize("NFKC").toLowerCase();
    const isLeaf = i === parts.length - 1;
    if (isForeignProductName(part) || BLOCKED_SKILL_DIRS.has(lower) || lower.startsWith("._")) {
      throw new Error("Blocked skill directory");
    }
    if (BLOCKED_SKILL_FILES.has(lower) || (lower.startsWith(".env.") && !SAFE_ENV_TEMPLATE_RE.test(lower)) ||
      /^id_(?:rsa|ed25519|ecdsa)$/.test(lower) || (isLeaf && /\.(?:pem|pfx|p12|key)$/.test(lower))) {
      throw new Error("Blocked skill secret file");
    }
  }
}

function isIgnoredMacArtifact(normalized: string): boolean {
  if (normalized === "__MACOSX" || normalized.startsWith("__MACOSX/")) return true;
  const parts = normalized.split("/");
  const leaf = parts[parts.length - 1] ?? "";
  return leaf === ".DS_Store" || leaf === "Thumbs.db" || leaf.startsWith("._");
}

function normalizeEntryPath(rawName: string): { path: string; isDir: boolean } {
  assertOk(rawName.length > 0 && rawName.length <= 512 && !rawName.includes("\0"));
  const slashNorm = rawName.replaceAll("\\", "/");
  assertOk(!slashNorm.startsWith("/") && !/^[a-zA-Z]:/.test(slashNorm));
  const isDir = slashNorm.endsWith("/");
  const trimmed = isDir ? slashNorm.replace(/\/+$/, "") : slashNorm;
  if (!trimmed) return { path: "", isDir: true };
  assertOk(!trimmed.includes("//"));
  const parts = trimmed.split("/");
  for (const part of parts) {
    assertOk(part.length > 0 && part !== "." && part !== "..");
  }
  return { path: trimmed, isDir };
}

/**
 * Zero-dependency ZIP unpacker for Agent Skills bundles.
 * Supports macOS Finder / `zip -r` / Windows ZIP, strips `__MACOSX` & `.DS_Store`,
 * unwraps a single common top-level wrapper folder, and strictly rejects symlinks,
 * encryption, path traversal, and zip bombs.
 */
export function unpackSkillZip(buf: Buffer): UnpackedSkillZip {
  assertOk(Buffer.isBuffer(buf) && buf.length >= 22 && buf.length <= MAX_SKILL_ZIP_BYTES);
  const eocd = findEocd(buf);
  assertOk(eocd >= 0);

  const diskNo = buf.readUInt16LE(eocd + 4);
  const cdDisk = buf.readUInt16LE(eocd + 6);
  const diskEntries = buf.readUInt16LE(eocd + 8);
  const totalEntries = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);

  assertOk(diskNo === 0 && cdDisk === 0 && diskEntries === totalEntries);
  assertOk(totalEntries > 0 && totalEntries <= 2048 && totalEntries !== 0xffff);
  assertOk(cdSize !== 0xffffffff && cdOffset !== 0xffffffff && cdOffset + cdSize <= eocd);

  const rawFiles: Array<{ path: string; bytes: Buffer }> = [];
  let cursor = cdOffset;
  let totalUncompressed = 0;

  for (let i = 0; i < totalEntries; i++) {
    assertOk(cursor + 46 <= cdOffset + cdSize && buf.readUInt32LE(cursor) === 0x02014b50);
    const flags = buf.readUInt16LE(cursor + 8);
    const method = buf.readUInt16LE(cursor + 10);
    const expectedCrc = buf.readUInt32LE(cursor + 16);
    const compSize = buf.readUInt32LE(cursor + 20);
    const uncompSize = buf.readUInt32LE(cursor + 24);
    const nameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const entryDisk = buf.readUInt16LE(cursor + 34);
    const extAttr = buf.readUInt32LE(cursor + 38);
    const localOffset = buf.readUInt32LE(cursor + 42);

    assertOk(entryDisk === 0 && (flags & 1) === 0); // Reject multi-disk & encrypted entries
    assertOk(method === 0 || method === 8);
    assertOk(compSize !== 0xffffffff && uncompSize !== 0xffffffff && localOffset !== 0xffffffff);
    assertOk(nameLen > 0 && cursor + 46 + nameLen + extraLen + commentLen <= cdOffset + cdSize);

    const nameBytes = buf.subarray(cursor + 46, cursor + 46 + nameLen);
    cursor += 46 + nameLen + extraLen + commentLen;

    let rawName: string;
    try {
      rawName = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(nameBytes);
    } catch {
      fail();
    }

    const unixMode = extAttr >>> 28;
    // Reject Unix symlinks (0xA), devices, FIFOs, sockets, and Windows reparse points (0x400).
    assertOk((extAttr & 0x400) === 0);
    assertOk(unixMode === 0 || unixMode === 0x4 || unixMode === 0x8);

    const { path, isDir } = normalizeEntryPath(rawName);
    if (!path || isIgnoredMacArtifact(path)) continue;
    if (isDir || unixMode === 0x4) {
      assertOk(uncompSize === 0 && compSize === 0);
      continue;
    }

    assertOk(rawFiles.length < MAX_SKILL_FILES);
    totalUncompressed += uncompSize;
    assertOk(totalUncompressed <= MAX_SKILL_UNZIP_BYTES);

    // Zip-bomb expansion ratio check.
    if (method === 8) {
      assertOk(compSize > 0);
      if (compSize >= 1024) assertOk(uncompSize / compSize <= MAX_RATIO);
      else assertOk(uncompSize <= SMALL_COMPRESSED_MAX_OUTPUT);
    } else {
      assertOk(compSize === uncompSize);
    }

    assertOk(localOffset + 30 <= cdOffset && buf.readUInt32LE(localOffset) === 0x04034b50);
    const localNameLen = buf.readUInt16LE(localOffset + 26);
    const localExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compSize;
    assertOk(localNameLen === nameLen && dataEnd <= cdOffset);
    assertOk(nameBytes.equals(buf.subarray(localOffset + 30, localOffset + 30 + localNameLen)));

    const slice = buf.subarray(dataStart, dataEnd);
    let bytes: Buffer;
    if (method === 0) {
      bytes = Buffer.from(slice);
    } else {
      try {
        bytes = inflateRawSync(slice, { maxOutputLength: Math.max(uncompSize, 1) });
      } catch {
        fail();
      }
    }
    assertOk(bytes.length === uncompSize && crc32(bytes) === expectedCrc);
    rawFiles.push({ path, bytes });
  }

  assertOk(rawFiles.length > 0);

  // Strip a single common top-level wrapper folder when every file resides under `<top>/...`.
  const firstSegments = new Set(rawFiles.map(f => (f.path.includes("/") ? f.path.split("/", 1)[0]! : "")));
  let topDirName: string | null = null;
  let unwrapped = rawFiles;
  if (firstSegments.size === 1) {
    const [only] = firstSegments;
    if (only && rawFiles.every(f => f.path.startsWith(only + "/"))) {
      topDirName = only;
      const prefixLen = only.length + 1;
      unwrapped = rawFiles.map(f => ({ path: f.path.slice(prefixLen), bytes: f.bytes }));
    }
  }

  // Final path hygiene, protected-name rejection, and collision checks.
  const seenFiles = new Set<string>();
  const seenDirs = new Set<string>();
  const files: ExtractedZipEntry[] = [];
  for (const item of unwrapped) {
    try {
      assertSafeSkillRelPath(item.path);
    } catch {
      fail();
    }
    const lower = item.path.toLowerCase();
    assertOk(!seenFiles.has(lower) && !seenDirs.has(lower));
    seenFiles.add(lower);
    const parts = lower.split("/");
    while (parts.length > 1) {
      parts.pop();
      const parent = parts.join("/");
      assertOk(!seenFiles.has(parent));
      seenDirs.add(parent);
    }
    files.push(Object.freeze({ path: item.path, bytes: item.bytes }));
  }

  return Object.freeze({ files: Object.freeze(files), topDirName });
}
