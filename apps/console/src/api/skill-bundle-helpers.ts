import type { SkillBundleFile } from "@pios/contracts";
import { parseSkillFrontmatterPreview, type SkillFrontmatterPreview } from "./skill-catalog-helpers.ts";
import { bytesToBase64 } from "./tools-admin-format.ts";

export const MAX_BUNDLE_FILES = 128;
export const MAX_BUNDLE_BYTES = 8 * 1024 * 1024;
export const MAX_ZIP_BYTES = 4 * 1024 * 1024;

export interface ParsedSkillFolder {
  readonly folderName: string;
  readonly files: readonly SkillBundleFile[];
  readonly totalBytes: number;
  readonly frontmatter: SkillFrontmatterPreview | null;
}

const TEXT_EXT_RE = /\.(?:md|markdown|txt|json|ya?ml|toml|xml|csv|tsv|js|mjs|cjs|ts|tsx|jsx|py|sh|zsh|bash|css|html?|sql|ini|conf|env\.example)$/i;

function shouldSkipRelative(path: string): boolean {
  const parts = path.split("/").filter(Boolean);
  if (parts.length === 0) return true;
  for (const part of parts) {
    if (part === ".DS_Store" || part === "__MACOSX" || part === "Thumbs.db" || part.startsWith("._")) {
      return true;
    }
  }
  return false;
}

function stripOuterFolder(paths: readonly string[]): readonly string[] {
  const split = paths.map(p => p.replace(/^\/+/, "").split("/").filter(Boolean));
  if (split.length === 0) return [];
  const firstRoot = split[0]![0];
  const allShareRoot = Boolean(firstRoot) && split.every(parts => parts.length > 1 && parts[0] === firstRoot);
  return split.map(parts => (allShareRoot ? parts.slice(1).join("/") : parts.join("/")));
}

export async function readSkillFolderFiles(
  fileList: FileList,
): Promise<{ readonly ok: true; readonly value: ParsedSkillFolder } | { readonly ok: false; readonly error: string }> {
  const rawFiles = Array.from(fileList);
  if (rawFiles.length === 0) return { ok: false, error: "所选文件夹为空，请选择包含 SKILL.md 的技能文件夹。" };

  const rawRelPaths = rawFiles.map(f => {
    const rel = (f as File & { readonly webkitRelativePath?: string }).webkitRelativePath;
    return rel && rel.trim() ? rel.replaceAll("\\", "/") : f.name;
  });
  const stripped = stripOuterFolder(rawRelPaths);
  const firstSegment = rawRelPaths[0]?.split("/")[0] ?? "skill";

  const kept: { readonly file: File; readonly relPath: string }[] = [];
  for (let i = 0; i < rawFiles.length; i += 1) {
    const relPath = stripped[i] ?? "";
    if (!relPath || shouldSkipRelative(relPath)) continue;
    kept.push({ file: rawFiles[i]!, relPath });
  }

  if (kept.length === 0) return { ok: false, error: "文件夹内没有可导入的有效文件。" };
  if (kept.length > MAX_BUNDLE_FILES) {
    return { ok: false, error: `技能文件夹最多支持 ${MAX_BUNDLE_FILES} 个文件，当前有 ${kept.length} 个。` };
  }

  let totalBytes = 0;
  const bundleFiles: SkillBundleFile[] = [];
  let skillMdContent: string | null = null;

  for (const { file, relPath } of kept) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    totalBytes += bytes.byteLength;
    if (totalBytes > MAX_BUNDLE_BYTES) {
      return { ok: false, error: "技能文件夹总大小不能超过 8 MB，请精简大文件后再导入。" };
    }
    const looksText = TEXT_EXT_RE.test(relPath) || file.type.startsWith("text/") || relPath === "SKILL.md";
    if (looksText) {
      try {
        const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        if (relPath === "SKILL.md") skillMdContent = text;
        bundleFiles.push({ path: relPath, content: text, encoding: "utf8" });
        continue;
      } catch {
        // Non-UTF-8 content falls back to base64.
      }
    }
    bundleFiles.push({ path: relPath, content: bytesToBase64(bytes), encoding: "base64" });
  }

  if (skillMdContent === null) {
    return { ok: false, error: "文件夹根目录未找到 SKILL.md，请选择正确的技能目录。" };
  }

  return {
    ok: true,
    value: {
      folderName: firstSegment,
      files: bundleFiles,
      totalBytes,
      frontmatter: parseSkillFrontmatterPreview(skillMdContent),
    },
  };
}

export async function readSkillZipFile(
  file: File,
): Promise<{ readonly ok: true; readonly fileName: string; readonly sizeBytes: number; readonly dataBase64: string } | { readonly ok: false; readonly error: string }> {
  if (!file.name.toLowerCase().endsWith(".zip")) {
    return { ok: false, error: "请选择 .zip 格式的技能压缩包。" };
  }
  if (file.size === 0) return { ok: false, error: "压缩包为空，请重新打包后再试。" };
  if (file.size > MAX_ZIP_BYTES) {
    return { ok: false, error: "技能压缩包不能超过 4 MB，请精简后再导入。" };
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.byteLength > MAX_ZIP_BYTES) {
    return { ok: false, error: "技能压缩包不能超过 4 MB，请精简后再导入。" };
  }
  return {
    ok: true,
    fileName: file.name,
    sizeBytes: bytes.byteLength,
    dataBase64: bytesToBase64(bytes),
  };
}

export function isValidPromptName(raw: string): boolean {
  const s = raw.trim();
  return /^[a-z][a-z0-9-]{0,47}$/.test(s) && !s.includes("--") && !s.endsWith("-");
}

export async function copyTextWithFallback(text: string): Promise<boolean> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback below when clipboard API is blocked.
    }
  }
  const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const field = document.createElement("textarea");
  field.value = text;
  field.setAttribute("readonly", "");
  field.style.cssText = "position:fixed;inset-block-start:0;opacity:0";
  document.body.append(field);
  field.select();
  try {
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    field.remove();
    previousFocus?.focus({ preventScroll: true });
  }
}
