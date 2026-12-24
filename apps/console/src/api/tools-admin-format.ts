import {
  ATTACHMENT_MAX_FILE_BYTES,
  ATTACHMENT_MAX_RAW_UPLOAD_BYTES,
  classifyAttachmentMediaType,
  formatAttachmentBytes,
  validPort,
} from "@pios/contracts";
import type {
  AttachmentTransformInfo, EngineCapability, ImportedFileRef, ImportedFileSummary, ImportInput,
  InstallProgress, McpToolBinding,
} from "@pios/contracts";

export {
  ATTACHMENT_CHUNK_BYTES,
  ATTACHMENT_MAX_COUNT,
  ATTACHMENT_MAX_FILE_BYTES,
  ATTACHMENT_MAX_FILE_BYTES as MAX_IMPORT_BYTES,
  ATTACHMENT_MAX_RAW_UPLOAD_BYTES,
  classifyAttachmentMediaType,
  formatAttachmentBytes,
} from "@pios/contracts";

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
  cjs: "text/plain",
  ts: "text/plain",
  tsx: "text/plain",
  jsx: "text/plain",
  py: "text/plain",
  rs: "text/plain",
  go: "text/plain",
  java: "text/plain",
  c: "text/plain",
  cpp: "text/plain",
  cc: "text/plain",
  cxx: "text/plain",
  h: "text/plain",
  hpp: "text/plain",
  sh: "text/plain",
  zsh: "text/plain",
  bash: "text/plain",
  toml: "text/plain",
  swift: "text/plain",
  kt: "text/plain",
  kts: "text/plain",
  rb: "text/plain",
  php: "text/plain",
  vue: "text/plain",
  svelte: "text/plain",
  ini: "text/plain",
  cfg: "text/plain",
  conf: "text/plain",
  dockerfile: "text/plain",
  html: "text/plain",
  htm: "text/plain",
  css: "text/plain",
  scss: "text/plain",
  less: "text/plain",
  sql: "text/plain",
  log: "text/plain",
  pdf: "application/pdf",
  rtf: "application/rtf",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  zip: "application/zip",
  tar: "application/x-tar",
  gz: "application/gzip",
  tgz: "application/gzip",
  "7z": "application/x-7z-compressed",
  rar: "application/vnd.rar",
  bz2: "application/x-bzip2",
  xz: "application/x-xz",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  svg: "image/svg+xml",
  avif: "image/avif",
  heic: "image/heic",
  heif: "image/heif",
  bmp: "image/bmp",
  tif: "image/tiff",
  tiff: "image/tiff",
  ico: "image/x-icon",
  mp4: "video/mp4",
  m4v: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  mkv: "video/x-matroska",
  avi: "video/x-msvideo",
  ogv: "video/ogg",
  mpeg: "video/mpeg",
  mpg: "video/mpeg",
  wmv: "video/x-ms-wmv",
  flv: "video/x-flv",
  "3gp": "video/3gpp",
};

const TEXT_FILENAMES: ReadonlySet<string> = new Set([
  "dockerfile",
  "makefile",
  "gemfile",
  "procfile",
  "vagrantfile",
  "cmakelists.txt",
]);

const TEXT_MIME_RE = /^(?:text\/|application\/(?:json|xml|yaml|x-yaml|javascript|typescript|[\w.-]+\+json)|image\/svg\+xml)/i;

export function inferSafeMimeType(fileName: string, browserType: string): string {
  const cleanBrowser = browserType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (/^[a-z0-9][a-z0-9!#$&^_.+-]{0,63}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,63}$/.test(cleanBrowser)) {
    if (cleanBrowser === "text/html") return "text/plain";
    if (cleanBrowser !== "application/octet-stream") return cleanBrowser;
  }
  const baseName = fileName.split(/[\\/]/).pop()?.trim().toLowerCase() ?? "";
  if (TEXT_FILENAMES.has(baseName)) return "text/plain";
  const dot = baseName.lastIndexOf(".");
  if (dot > 0 && dot < baseName.length - 1) {
    const ext = baseName.slice(dot + 1);
    if (EXT_MIME_MAP[ext]) return EXT_MIME_MAP[ext];
  }
  return cleanBrowser === "application/octet-stream" ? cleanBrowser : "application/octet-stream";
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

export function buildAttachmentTransformInfo(
  name: string,
  mediaType: string,
  origBytes: number,
  finalBytes: number,
): { readonly finalName: string; readonly finalMediaType: string; readonly transform: AttachmentTransformInfo } {
  const cat = classifyAttachmentMediaType(mediaType, name);
  const strategy = cat === "image" ? "image_reencode" : cat === "video" ? "video_transcode" : "archive_compress";
  const finalName = cat === "file" && !name.endsWith(".gz") ? `${name}.gz` : name;
  const finalMediaType = cat === "file" ? "application/gzip" : mediaType;
  const notice = cat === "image"
    ? `已自动将图片「${name}」从 ${formatAttachmentBytes(origBytes)} 压缩至 ${formatAttachmentBytes(finalBytes)}，现在可以正常发送和查看。`
    : cat === "video"
      ? `已自动将视频「${name}」从 ${formatAttachmentBytes(origBytes)} 转码压缩至 ${formatAttachmentBytes(finalBytes)}，现在可以正常发送和播放。`
      : `已自动将文件「${name}」从 ${formatAttachmentBytes(origBytes)} 压缩打包为「${finalName}」（${formatAttachmentBytes(finalBytes)}），现在可以正常发送。`;
  return {
    finalName,
    finalMediaType,
    transform: { transformed: true, strategy, originalName: name, originalBytes: origBytes, finalBytes, notice },
  };
}

export function base64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
  const clean = base64.replace(/\s+/g, "");
  if (!clean) return new Uint8Array(0);
  const bin = atob(clean);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

export async function readLocalFileForImport(
  file: File,
): Promise<{ readonly ok: true; readonly input: ImportInput } | { readonly ok: false; readonly error: string }> {
  const name = sanitizeImportFileName(file.name);
  if (!name) {
    return { ok: false, error: "文件名不合规（不能以点开头或含特殊路径符号），请重命名后再导入。" };
  }
  if (file.size > ATTACHMENT_MAX_RAW_UPLOAD_BYTES) {
    const cur = formatAttachmentBytes(file.size);
    const limit = formatAttachmentBytes(ATTACHMENT_MAX_FILE_BYTES);
    const maxRaw = formatAttachmentBytes(ATTACHMENT_MAX_RAW_UPLOAD_BYTES);
    return {
      ok: false,
      error: `文件「${name}」当前为 ${cur}，超过单文件上限（${limit}）及系统自动压缩可受理上限（${maxRaw}），请先在本机压缩或拆分后再发送。`,
    };
  }
  const mediaType = inferSafeMimeType(name, file.type);
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  if (bytes.byteLength > ATTACHMENT_MAX_RAW_UPLOAD_BYTES) {
    const cur = formatAttachmentBytes(bytes.byteLength);
    const limit = formatAttachmentBytes(ATTACHMENT_MAX_FILE_BYTES);
    const maxRaw = formatAttachmentBytes(ATTACHMENT_MAX_RAW_UPLOAD_BYTES);
    return {
      ok: false,
      error: `文件「${name}」当前为 ${cur}，超过单文件上限（${limit}）及系统自动压缩可受理上限（${maxRaw}），请先在本机压缩或拆分后再发送。`,
    };
  }

  if (TEXT_MIME_RE.test(mediaType)) {
    try {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      return { ok: true, input: { name, mediaType, encoding: "utf8", data: text, autoTransform: true } };
    } catch {
      // Fall back to base64 if bytes are not valid UTF-8.
    }
  }
  return {
    ok: true,
    input: { name, mediaType, encoding: "base64", data: bytesToBase64(bytes), autoTransform: true },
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
    // Power state alone does not establish tool availability. Never echo host diagnostics.
    if (cap?.available === true) {
      return { available: true, tone: "ok", badge: "已就绪", detail: "已获授权的员工可以使用助理电脑。" };
    }
    switch (cap?.reason) {
      case "desktop_runtime_missing":
        return { available: false, tone: "muted", badge: "缺少运行工具",
          detail: "没找到运行助理电脑所需的工具，请先安装 Docker Desktop。" };
      case "desktop_unchecked":
        return { available: false, tone: "muted", badge: "自动检查中",
          detail: "正在确认助理电脑环境（不会自动下载或开机）；就绪后派司按需自动开机。" };
      case "desktop_daemon_unavailable":
        return { available: false, tone: "warn", badge: "服务不可用",
          detail: "连不上本机的桌面服务，请打开运行工具，等它启动后再检查。" };
      case "desktop_image_not_configured":
        return { available: false, tone: "warn", badge: "缺桌面镜像",
          detail: "请先下载桌面镜像。员工不会改用你的电脑。" };
      case "desktop_ready":
        return { available: true, tone: "ok", badge: "待机就绪",
          detail: "桌面镜像已就绪，派司和小组成员需要时会自动开机，无需手动点开。" };
      case "desktop_running":
        return { available: false, tone: "warn", badge: "已开机",
          detail: "员工暂时无法操作这台助理电脑。" };
      default:
        return { available: false, tone: "muted", badge: "暂不可用",
          detail: "暂时无法确认助理电脑的状态，请在「管理助理电脑」中检查环境。" };
    }
  }
  return ok
    ? {
        available: true,
        tone: "ok",
        badge: "已安装",
        detail: "已安装独立本机驱动（默认关闭，标准模式下每次动作前需你单次确认；在「常规」开启完全权限后可直接操作本机应用）",
      }
    : {
        available: false,
        tone: "muted",
        badge: "未安装",
        detail: "尚未安装独立本机驱动，可在下方按需一键安装（绝不自动下载）",
      };
}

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

export function formatDriverPhaseLabel(
  operation: "install" | "uninstall" | null,
  phase: InstallProgress["phase"] | null,
): string {
  if (operation === "uninstall") return "正在安全停止并卸载独立驱动…";
  switch (phase) {
    case "downloading": return "下载中";
    case "verifying": return "正在核对官方校验值";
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
  { id: "artifact.read", label: "分页读取大成品", group: "工作区文件" },
  { id: "pi.ls", label: "浏览代码目录", group: "工作区文件" },
  { id: "pi.find", label: "查找代码文件", group: "工作区文件" },
  { id: "pi.grep", label: "搜索代码内容", group: "工作区文件" },
  { id: "pi.read", label: "读取代码文件", group: "工作区文件" },
  { id: "pi.edit", label: "修改代码片段", group: "工作区文件" },
  { id: "pi.write", label: "写入代码文件", group: "工作区文件" },
  { id: "text.count", label: "精确统计字数", group: "工作区文件" },
  { id: "browser.open", label: "打开独立网页", group: "独立网页" },
  { id: "browser.snapshot", label: "读取网页内容", group: "独立网页" },
  { id: "browser.click", label: "点击网页按钮", group: "独立网页" },
  { id: "browser.type", label: "填写网页表单", group: "独立网页" },
  { id: "pi.bash", label: "运行构建与测试", group: "运行与电脑" },
  { id: "sandbox.exec", label: "隔离沙箱核验", group: "运行与电脑" },
  { id: "desktop.attach", label: "连接/启动助理电脑", group: "运行与电脑" },
  { id: "desktop.detach", label: "断开助理电脑连接", group: "运行与电脑" },
  { id: "desktop.screen", label: "查看助理桌面", group: "运行与电脑" },
  { id: "desktop.input", label: "操作助理桌面", group: "运行与电脑" },
  { id: "host.screen", label: "查看授权画面", group: "运行与电脑" },
  { id: "host.input", label: "单次确认操控本机", group: "运行与电脑" },
  { id: "pi.host.app", label: "打开与切换本机应用", group: "运行与电脑" },
  { id: "pi.vault.list", label: "查看派司工作账号目录", group: "运行与电脑" },
  { id: "pi.mail.list", label: "查收派司工作邮箱", group: "运行与电脑" },
  { id: "pi.mail.read", label: "阅读派司工作邮件", group: "运行与电脑" },
  { id: "pi.mail.send", label: "经确认发送工作邮件", group: "运行与电脑" },
];

export const DEFAULT_FULL_ROLE_TOOL_CAPS: readonly string[] = BUILTIN_ROLE_TOOLS.map(t => t.id);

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
