import type {
  EngineCapability, ImportedFileRef, ImportedFileSummary, ImportInput, InstallProgress, McpToolBinding,
} from "@pios/contracts";

export const MAX_IMPORT_BYTES = 4 * 1024 * 1024;

const EXT_MIME_MAP: Readonly<Record<string, string>> = {
  txt: "text/plain",
  md: "text/markdown",
  markdown: "text/markdown",
  csv: "text/csv",
  json: "application/json",
  yaml: "application/yaml",
  yml: "application/yaml",
  xml: "application/xml",
  js: "text/plain",
  mjs: "text/plain",
  ts: "text/plain",
  tsx: "text/plain",
  jsx: "text/plain",
  py: "text/plain",
  html: "text/plain",
  htm: "text/plain",
  css: "text/plain",
  sql: "text/plain",
  log: "text/plain",
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  svg: "image/svg+xml",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};

const TEXT_MIME_RE = /^(?:text\/|application\/(?:json|xml|yaml|x-yaml|javascript|typescript|[\w.-]+\+json)|image\/svg\+xml)/i;

export function inferSafeMimeType(fileName: string, browserType: string): string {
  const cleanBrowser = browserType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (/^[a-z0-9][a-z0-9!#$&^_.+-]{0,63}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,63}$/.test(cleanBrowser)) {
    if (cleanBrowser === "text/html") return "text/plain";
    return cleanBrowser;
  }
  const dot = fileName.lastIndexOf(".");
  if (dot > 0 && dot < fileName.length - 1) {
    const ext = fileName.slice(dot + 1).toLowerCase();
    if (EXT_MIME_MAP[ext]) return EXT_MIME_MAP[ext];
  }
  return "application/octet-stream";
}

export function sanitizeImportFileName(rawName: string): string | null {
  const base = rawName.split(/[\\/]/).pop()?.trim() ?? "";
  if (!base || base === "." || base === ".." || base.startsWith(".")) return null;
  if (/[\u0000-\u001f\u202a-\u202e\u2066-\u2069／＼]/.test(base)) return null;
  const encoded = new TextEncoder().encode(base);
  if (encoded.byteLength > 255) return null;
  return base;
}

export function bytesToBase64(bytes: Uint8Array): string {
  const chunks: string[] = [];
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    const slice = bytes.subarray(i, Math.min(i + step, bytes.length));
    let bin = "";
    for (let j = 0; j < slice.length; j += 1) {
      bin += String.fromCharCode(slice[j]!);
    }
    chunks.push(bin);
  }
  return btoa(chunks.join(""));
}

export async function readLocalFileForImport(
  file: File,
): Promise<{ readonly ok: true; readonly input: ImportInput } | { readonly ok: false; readonly error: string }> {
  if (file.size > MAX_IMPORT_BYTES) {
    return { ok: false, error: "单个文件不能超过 4 MB，请精简后再导入。" };
  }
  const name = sanitizeImportFileName(file.name);
  if (!name) {
    return { ok: false, error: "文件名不合规（不能以点开头或含特殊路径符号），请重命名后再导入。" };
  }
  const mediaType = inferSafeMimeType(name, file.type);
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  if (bytes.byteLength > MAX_IMPORT_BYTES) {
    return { ok: false, error: "单个文件不能超过 4 MB，请精简后再导入。" };
  }

  if (TEXT_MIME_RE.test(mediaType)) {
    try {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      return { ok: true, input: { name, mediaType, encoding: "utf8", data: text } };
    } catch {
      // Fall back to base64 if bytes are not valid UTF-8.
    }
  }
  return {
    ok: true,
    input: { name, mediaType, encoding: "base64", data: bytesToBase64(bytes) },
  };
}

export function toImportedFileRef(item: ImportedFileSummary): ImportedFileRef {
  return {
    id: item.id,
    name: item.name,
    mediaType: item.mediaType,
    sizeBytes: item.sizeBytes,
    sha256: item.sha256,
  };
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} 字节`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatShortDateTime(ts: number): string {
  if (!ts) return "";
  const d = new Date(ts);
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${m}-${day} ${hh}:${mm}`;
}

export function formatEngineCapabilityText(
  key: "builtinBrowser" | "assistantDesktop" | "hostControl",
  cap: EngineCapability | null,
): {
  readonly available: boolean;
  readonly tone: "ok" | "warn" | "muted";
  readonly badge: string;
  readonly detail: string;
} {
  const ok = Boolean(cap?.available);
  if (key === "builtinBrowser") {
    return ok
      ? { available: true, tone: "ok", badge: "已就绪", detail: "检测到本机浏览器（独立隔离运行）" }
      : { available: false, tone: "muted", badge: "未就绪", detail: "未检测到兼容浏览器（需安装 Chrome / Edge / Brave）" };
  }
  if (key === "assistantDesktop") {
    if (ok) {
      return { available: true, tone: "ok", badge: "已就绪", detail: "独立虚拟桌面已就绪" };
    }
    if (cap?.reason === "desktop_image_not_configured") {
      return {
        available: false,
        tone: "warn",
        badge: "缺桌面镜像",
        detail: cap.detail.trim() || "已检测到本机容器工具，但尚未配置独立虚拟桌面镜像；绝不借用你的本机代替",
      };
    }
    if (cap?.reason === "desktop_runtime_missing") {
      return {
        available: false,
        tone: "muted",
        badge: "缺容器工具",
        detail: "未检测到容器运行时（如 Docker / OrbStack / Lima），暂无法开启独立助理桌面；不会借用你的本机代替",
      };
    }
    return {
      available: false,
      tone: "muted",
      badge: "未配备",
      detail: "未配备独立虚拟桌面引擎，不会借用你的本机代替",
    };
  }
  return ok
    ? {
        available: true,
        tone: "ok",
        badge: "已安装",
        detail: "已安装独立本机驱动（默认关闭，每次动作前需你单次确认）",
      }
    : {
        available: false,
        tone: "muted",
        badge: "未安装",
        detail: "尚未安装独立本机驱动，可在下方按需一键安装（绝不自动下载）",
      };
}

export function formatDriverPhaseLabel(
  operation: "install" | "uninstall" | null,
  phase: InstallProgress["phase"] | null,
): string {
  if (operation === "uninstall") return "正在安全停止并卸载独立驱动…";
  switch (phase) {
    case "downloading": return "下载中";
    case "verifying": return "校验官方签名与摘要中";
    case "extracting": return "安全解压到独立目录中";
    case "ready": return "安装校验完成";
    case "error": return "安装未能完成";
    default: return "正在准备安装…";
  }
}

export function formatDriverProgressBytes(progress: InstallProgress | null): string {
  if (!progress) return "";
  if (progress.totalBytes !== null && progress.totalBytes > 0) {
    const pct = Math.min(100, Math.max(0, Math.round((progress.downloadedBytes / progress.totalBytes) * 100)));
    return `已下载 ${formatFileSize(progress.downloadedBytes)} / ${formatFileSize(progress.totalBytes)}（${pct}%）`;
  }
  if (progress.downloadedBytes > 0) {
    return `已下载 ${formatFileSize(progress.downloadedBytes)}`;
  }
  return "";
}

export function formatMcpRiskBadge(risk: McpToolBinding["risk"]): {
  readonly label: string;
  readonly tone: "ok" | "warn" | "danger";
} {
  if (risk === "read") return { label: "只读", tone: "ok" };
  if (risk === "write") return { label: "写入需确认", tone: "warn" };
  return { label: "外发需确认", tone: "danger" };
}

export function isValidSkillId(raw: string): boolean {
  const s = raw.trim();
  return /^[a-z][a-z0-9-]{0,31}$/.test(s) && !s.includes("--") && !s.endsWith("-");
}

export function isValidMcpSlug(raw: string): boolean {
  const s = raw.trim();
  return /^[a-z][a-z0-9-]{0,23}$/.test(s) && !s.includes("--") && !s.endsWith("-");
}

export function isValidLoopbackEndpoint(raw: string): boolean {
  const trimmed = raw.trim();
  if (!/^http:\/\/127\.0\.0\.1:\d+\//.test(trimmed)) return false;
  try {
    const u = new URL(trimmed);
    return u.protocol === "http:"
      && u.hostname === "127.0.0.1"
      && Boolean(u.port)
      && !u.username
      && !u.password
      && !u.search
      && !u.hash;
  } catch {
    return false;
  }
}

export function isValidMcpToken(raw: string): boolean {
  return /^[\x21-\x7e]{16,1024}$/.test(raw);
}

export function suggestMcpAlias(remoteName: string, used: ReadonlySet<string>): string {
  let base = remoteName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  if (!base || !/^[a-z]/.test(base)) base = `tool-${base || "item"}`;
  base = base.slice(0, 20).replace(/-+$/, "") || "tool";
  if (!used.has(base)) return base;
  for (let i = 2; i < 99; i += 1) {
    const cand = `${base.slice(0, 18)}-${i}`;
    if (!used.has(cand)) return cand;
  }
  return `tool-${Date.now().toString(36).slice(-4)}`;
}

export interface RoleToolOption {
  readonly id: string;
  readonly label: string;
  readonly group: "工作区文件" | "独立网页" | "运行与电脑";
}

export const BUILTIN_ROLE_TOOLS: readonly RoleToolOption[] = [
  { id: "workspace.list", label: "查看草稿目录", group: "工作区文件" },
  { id: "workspace.read", label: "读取草稿正文", group: "工作区文件" },
  { id: "workspace.diff", label: "比对草稿改动", group: "工作区文件" },
  { id: "workspace.write", label: "写入草稿文件", group: "工作区文件" },
  { id: "text.count", label: "精确统计字数", group: "工作区文件" },
  { id: "browser.open", label: "打开独立网页", group: "独立网页" },
  { id: "browser.snapshot", label: "读取网页内容", group: "独立网页" },
  { id: "browser.click", label: "点击网页按钮", group: "独立网页" },
  { id: "browser.type", label: "填写网页表单", group: "独立网页" },
  { id: "sandbox.exec", label: "隔离沙箱核验", group: "运行与电脑" },
  { id: "desktop.start", label: "启动助理电脑", group: "运行与电脑" },
  { id: "desktop.screen", label: "查看助理桌面", group: "运行与电脑" },
  { id: "desktop.input", label: "操作助理桌面", group: "运行与电脑" },
  { id: "host.screen", label: "查看授权画面", group: "运行与电脑" },
  { id: "host.input", label: "单次确认操控本机", group: "运行与电脑" },
];

export function formatRoleToolCapLabel(cap: string): string {
  const builtin = BUILTIN_ROLE_TOOLS.find(t => t.id === cap);
  if (builtin) return builtin.label;
  if (cap.startsWith("mcp.")) {
    const parts = cap.split(".");
    if (parts.length === 3) return `扩展「${parts[1]}」· ${parts[2]}`;
  }
  return cap;
}

export function formatSkillRefLabel(ref: string): string {
  const at = ref.indexOf("@");
  const colon = ref.indexOf(":");
  if (at > 0 && colon > at) {
    return `${ref.slice(0, at)}（v${ref.slice(at + 1, colon)}）`;
  }
  return ref;
}
