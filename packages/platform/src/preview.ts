import { isUtf8 } from "node:buffer";
import type { TextPreview } from "../../contracts/src/index.ts";

const maximumPreview = 262_144;
// Bounds only the inline JSON image preview, not the size of an attachment.
const maximumImagePreview = 4 * 1024 * 1024;
const safeImageMime = /^image\/(png|jpeg|webp|gif)$/;

/** Return a bounded data URL for safe image MIME types, or undefined for non-images / oversized payloads. */
export function imagePreviewDataUrl(mediaType: string, bytes: Uint8Array): string | undefined {
  const type = mediaType.split(";", 1)[0]!.trim().toLowerCase();
  if (!safeImageMime.test(type) || !bytes.byteLength || bytes.byteLength > maximumImagePreview) return undefined;
  return `data:${type};base64,${Buffer.from(bytes).toString("base64")}`;
}

const textualMimeRe = /^text\/[\w.+-]+$|^application\/(?:json|xml|javascript|ecmascript|typescript|yaml|x-yaml|toml|x-toml|sql|graphql|jsonl|x-ndjson|x-sh|x-shellscript|x-python|x-ruby|x-perl|x-php|x-httpd-php|x-rust|x-go|x-swift|x-kotlin|x-java-source|x-c|x-c\+\+|x-ini|rtf)$|^[\w.+-]+\/[\w.+-]+\+(?:json|xml)$/;
const textExtensions = new Set([
  "rs", "go", "sh", "bash", "zsh", "fish", "ps1", "bat", "cmd", "swift", "toml", "vue", "svelte", "astro",
  "ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs", "py", "pyi", "rb", "php", "java", "kt", "kts", "scala",
  "c", "h", "cc", "cpp", "cxx", "hpp", "hh", "cs", "fs", "m", "mm", "zig", "nim", "lua", "r", "jl", "dart",
  "ex", "exs", "erl", "hs", "ml", "mli", "clj", "cljs", "pl", "pm", "sql", "graphql", "gql", "proto",
  "tf", "tfvars", "hcl", "nix", "cmake", "gradle", "groovy", "ini", "cfg", "conf", "properties",
  "yaml", "yml", "json", "jsonc", "json5", "jsonl", "ndjson", "xml", "plist", "svg", "html", "htm",
  "css", "scss", "sass", "less", "md", "mdx", "markdown", "rst", "tex", "txt", "csv", "tsv", "log", "diff", "patch",
]);
const textBaseNames = new Set([
  "dockerfile", "makefile", "cmakelists.txt", "gemfile", "rakefile", "podfile", "justfile", "procfile",
  "brewfile", "vagrantfile", "license", "readme", "changelog", ".editorconfig", ".gitignore",
  ".gitattributes", ".dockerignore",
]);

function isKnownTextFileName(fileName?: string): boolean {
  if (!fileName) return false;
  const base = fileName.replaceAll("\\", "/").split("/").pop()?.trim().toLowerCase() ?? "";
  if (!base) return false;
  if (textBaseNames.has(base)) return true;
  const dot = base.lastIndexOf(".");
  return dot > 0 && textExtensions.has(base.slice(dot + 1));
}

function hasBinaryMagic(bytes: Uint8Array): boolean {
  if (bytes.byteLength >= 4) {
    const b0 = bytes[0]!, b1 = bytes[1]!, b2 = bytes[2]!, b3 = bytes[3]!;
    if (b0 === 0x89 && b1 === 0x50 && b2 === 0x4e && b3 === 0x47) return true; // PNG
    if (b0 === 0x25 && b1 === 0x50 && b2 === 0x44 && b3 === 0x46) return true; // PDF
    if (b0 === 0x50 && b1 === 0x4b && (b2 === 0x03 || b2 === 0x05 || b2 === 0x07)) return true; // ZIP
    if (b0 === 0x47 && b1 === 0x49 && b2 === 0x46 && b3 === 0x38) return true; // GIF
    if (b0 === 0x7f && b1 === 0x45 && b2 === 0x4c && b3 === 0x46) return true; // ELF
    if (b0 === 0x00 && b1 === 0x61 && b2 === 0x73 && b3 === 0x6d) return true; // WASM
    if (b0 === 0x1a && b1 === 0x45 && b2 === 0xdf && b3 === 0xa3) return true; // WebM / Matroska
    if (bytes.byteLength >= 12 && bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70) return true; // MP4 / MOV
    if (b0 === 0x52 && b1 === 0x49 && b2 === 0x46 && b3 === 0x46 && bytes.byteLength >= 12 &&
      ((bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) ||
       (bytes[8] === 0x41 && bytes[9] === 0x56 && bytes[10] === 0x49 && bytes[11] === 0x20))) return true; // WebP / AVI
  }
  if (bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return true; // JPEG
  if (bytes.byteLength >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) return true; // GZIP
  return false;
}

/** Inspect the entire payload, including bytes beyond the preview. Never transcode a broken file. */
export function textPreview(mediaType: string, bytes: Uint8Array, limit = maximumPreview, fileName?: string): TextPreview {
  if (!Number.isSafeInteger(limit) || limit < 0 || limit > maximumPreview) throw new TypeError("Invalid preview length");
  const type = mediaType.split(";", 1)[0]!.trim().toLowerCase();
  const directTextual = textualMimeRe.test(type);
  const octetTextual = !directTextual && (type === "application/octet-stream" || type === "") &&
    isKnownTextFileName(fileName) && !hasBinaryMagic(bytes) && !bytes.includes(0);
  if ((!directTextual && !octetTextual) || !isUtf8(bytes)) return { isText: false, content: null, truncated: false };
  const truncated = bytes.byteLength > limit;
  const content = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
    .decode(bytes.subarray(0, limit), { stream: truncated });
  return { isText: true, content, truncated };
}
