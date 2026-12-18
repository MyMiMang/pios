import { randomBytes } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { isUtf8 } from "node:buffer";
import type { SkillBundleFile } from "../../contracts/src/index.ts";
import { assertCleanSyntax, assertNamesAllowed, below, verifyChain } from "../../platform/src/index.ts";
import { RuntimeError } from "../../runtime/src/index.ts";
import { MAX_SKILL_FILES } from "./skills-zip.ts";

export const MAX_BUNDLE_BYTES = 8 * 1024 * 1024;
export const MAX_SKILL_READ_BYTES = 65_536;

export type DecodedBundleFile = Readonly<{ path: string; bytes: Buffer }>;

export function sanitizeRelSkillPath(raw: unknown): string {
  if (typeof raw !== "string" || !raw || raw.length > 512 || raw.includes("\0") || raw.includes("\\")) {
    throw new RuntimeError("invalid_skill_path", "bad_request");
  }
  const normalized = raw.replace(/^\/+/, "");
  if (raw.startsWith("/") || /^[a-zA-Z]:/.test(raw) || normalized.endsWith("/") || normalized.includes("//")) {
    throw new RuntimeError("invalid_skill_path", "bad_request");
  }
  try {
    assertCleanSyntax(normalized, true);
    assertNamesAllowed(normalized);
  } catch {
    throw new RuntimeError("invalid_skill_path", "bad_request");
  }
  return normalized;
}

export function decodeBundleFiles(files: readonly SkillBundleFile[]): DecodedBundleFile[] {
  if (!Array.isArray(files) || files.length === 0 || files.length > MAX_SKILL_FILES) {
    throw new RuntimeError("invalid_skill", "bad_request");
  }
  let total = 0;
  const seenFiles = new Set<string>();
  const seenDirs = new Set<string>();
  const decoded: DecodedBundleFile[] = [];

  for (const item of files) {
    if (!item || typeof item !== "object" || typeof item.content !== "string") {
      throw new RuntimeError("invalid_skill", "bad_request");
    }
    const encoding = item.encoding ?? "utf8";
    if (encoding !== "utf8" && encoding !== "base64") {
      throw new RuntimeError("invalid_skill", "bad_request");
    }
    const path = sanitizeRelSkillPath(item.path);
    const bytes = encoding === "base64" ? Buffer.from(item.content, "base64") : Buffer.from(item.content, "utf8");
    if (encoding === "base64" && item.content.replace(/\s+/g, "") !== bytes.toString("base64")) {
      throw new RuntimeError("invalid_skill", "bad_request");
    }
    total += bytes.byteLength;
    if (total > MAX_BUNDLE_BYTES) throw new RuntimeError("skill_too_large", "bad_request");

    const lower = path.toLowerCase();
    if (seenFiles.has(lower) || seenDirs.has(lower)) throw new RuntimeError("invalid_skill", "bad_request");
    seenFiles.add(lower);
    const parts = lower.split("/");
    while (parts.length > 1) {
      parts.pop();
      const parent = parts.join("/");
      if (seenFiles.has(parent)) throw new RuntimeError("invalid_skill", "bad_request");
      seenDirs.add(parent);
    }
    decoded.push(Object.freeze({ path, bytes }));
  }
  return decoded;
}

export function listSkillDirFiles(skillRoot: string): string[] {
  if (!existsSync(skillRoot)) return [];
  verifyChain(skillRoot);
  const rootStat = lstatSync(skillRoot);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) return [];
  const results: string[] = [];

  function walk(dir: string, depth: number) {
    if (depth > 16 || results.length >= MAX_SKILL_FILES) return;
    for (const item of readdirSync(dir, { withFileTypes: true })) {
      if (item.name.startsWith(".")) continue;
      const full = join(dir, item.name);
      if (!below(skillRoot, full)) continue;
      let st;
      try {
        verifyChain(full);
        st = lstatSync(full);
      } catch {
        continue;
      }
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        walk(full, depth + 1);
      } else if (st.isFile()) {
        const rel = relative(skillRoot, full).split("\\").join("/");
        try {
          assertCleanSyntax(rel, true);
          assertNamesAllowed(rel);
        } catch {
          continue;
        }
        if (rel !== "SKILL.md") results.push(rel);
        if (results.length >= MAX_SKILL_FILES) return;
      }
    }
  }
  walk(skillRoot, 0);
  return results.sort();
}

export function readSkillDirFile(skillRoot: string, relPath: string): { path: string; content: string; sizeBytes: number } {
  const clean = sanitizeRelSkillPath(relPath);
  verifyChain(skillRoot);
  const target = resolve(skillRoot, clean);
  if (!below(skillRoot, target)) throw new RuntimeError("invalid_skill_path", "denied");
  if (!existsSync(target)) throw new RuntimeError("skill_file_not_found", "not_found");
  try {
    verifyChain(target);
  } catch {
    throw new RuntimeError("invalid_skill_path", "denied");
  }
  const stat = lstatSync(target);
  if (stat.isSymbolicLink() || !stat.isFile()) throw new RuntimeError("invalid_skill_path", "denied");
  if (stat.size > MAX_SKILL_READ_BYTES) throw new RuntimeError("skill_too_large", "bad_request");
  const bytes = readFileSync(target);
  if (!isUtf8(bytes)) throw new RuntimeError("binary_skill_file", "bad_request");
  return { path: clean, content: bytes.toString("utf8"), sizeBytes: bytes.byteLength };
}

export function writeSkillDirAtomic(
  skillsDir: string,
  name: string,
  files: readonly DecodedBundleFile[],
  overwrite: boolean,
): { targetDir: string; companionFiles: string[] } {
  mkdirSync(skillsDir, { recursive: true, mode: 0o700 });
  verifyChain(skillsDir);
  const targetDir = join(skillsDir, name);
  if (!below(skillsDir, targetDir)) throw new RuntimeError("invalid_skill", "denied");
  const alreadyExists = existsSync(targetDir);
  if (alreadyExists && !overwrite) throw new RuntimeError("skill_exists", "conflict");
  if (alreadyExists) {
    verifyChain(targetDir);
    const st = lstatSync(targetDir);
    if (st.isSymbolicLink() || !st.isDirectory()) throw new RuntimeError("invalid_skill", "integrity_error");
  }

  const nonce = randomBytes(8).toString("hex");
  const staging = join(skillsDir, `.staging-${name}-${nonce}`);
  const backup = join(skillsDir, `.backup-${name}-${nonce}`);
  mkdirSync(staging, { mode: 0o700 });
  try {
    for (const file of files) {
      const dest = resolve(staging, file.path);
      if (!below(staging, dest)) throw new RuntimeError("invalid_skill_path", "denied");
      mkdirSync(dirname(dest), { recursive: true, mode: 0o700 });
      verifyChain(dest);
      writeFileSync(dest, file.bytes, { mode: 0o600 });
    }
    if (alreadyExists) {
      renameSync(targetDir, backup);
      try {
        renameSync(staging, targetDir);
      } catch (error) {
        try { renameSync(backup, targetDir); } catch { /* best-effort rollback */ }
        throw error;
      }
      rmSync(backup, { recursive: true, force: true });
    } else {
      renameSync(staging, targetDir);
    }
  } catch (error) {
    rmSync(staging, { recursive: true, force: true });
    throw error;
  }

  const companionFiles = files
    .map(f => f.path)
    .filter(p => p !== "SKILL.md")
    .sort();
  return { targetDir, companionFiles };
}

export function removeSkillDir(skillsDir: string, name: string): void {
  if (!existsSync(skillsDir)) throw new RuntimeError("skill_not_found", "not_found");
  verifyChain(skillsDir);
  const targetDir = join(skillsDir, name);
  if (!below(skillsDir, targetDir)) throw new RuntimeError("invalid_skill", "denied");
  if (!existsSync(targetDir)) throw new RuntimeError("skill_not_found", "not_found");
  verifyChain(targetDir);
  const st = lstatSync(targetDir);
  if (st.isSymbolicLink() || !st.isDirectory()) throw new RuntimeError("invalid_skill", "denied");
  rmSync(targetDir, { recursive: true, force: false });
}
