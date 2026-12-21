import { RuntimeError, type Obj } from "../../packages/runtime/src/index.ts";
import { ToolError, type BrowserFrame } from "../../packages/tools/src/index.ts";

const SENSITIVE_ERR_RE = /(?:\/(?:Users|home|var|etc|private)\/|[A-Za-z]:\\|Bearer\s|sk-[\w-]{8,}|AIza[\w-]{16,}|ya29\.|eyJ[\w-]+\.|-----BEGIN|password|secret|token=)/i;
const PROTECTED_BROWSER_LABEL_RE = /pass(word|code)|secret|token|verification code|credential|密码|验证码|密钥|口令|凭据|助记词/i;

export function safeErrorText(error: unknown): string {
  const raw = error instanceof Error ? error.message.replace(/[\r\n\p{Cc}]+/gu, " ").trim() : "";
  if (!raw) return "tool_failed";
  if (SENSITIVE_ERR_RE.test(raw)) {
    return error instanceof RuntimeError || error instanceof ToolError ? error.code : "tool_failed";
  }
  return raw.slice(0, 240);
}

export function cleanBrowserText(text: string): string {
  const value = text.normalize("NFKC").replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, " ").trim();
  if (PROTECTED_BROWSER_LABEL_RE.test(value) || /[\w.+-]+@[\w.-]+|\b\d{6,}\b|[a-z0-9_-]{28,}|https?:\/\//i.test(value)) {
    return "（已隐藏）";
  }
  return value.slice(0, 160);
}

export function sanitizeBrowserUrl(raw: string): string {
  try {
    const parsed = new URL(raw);
    const safePath = parsed.pathname.split("/").map(seg =>
      seg.length >= 28 && /^[a-zA-Z0-9_-]+$/.test(seg) ? "[redacted]" : seg,
    ).join("/");
    return parsed.origin + (safePath || "/");
  } catch {
    return "";
  }
}

export function sanitizeBrowserFrame(frame: BrowserFrame) {
  const refs = new Set<string>(), duplicates = new Set<string>();
  for (const e of frame.elements) {
    if (refs.has(e.ref)) duplicates.add(e.ref);
    refs.add(e.ref);
  }
  const elements = frame.elements.slice(0, 80).flatMap(e => {
    if (e.sensitive || PROTECTED_BROWSER_LABEL_RE.test((e.role + " " + e.label).normalize("NFKC")) ||
      !/^[\w-]{1,40}$/.test(e.ref) || !/^[a-z-]{1,32}$/i.test(e.role) || duplicates.has(e.ref)) return [];
    return [{ ref: e.ref, role: e.role, label: cleanBrowserText(e.label) }];
  });
  return { url: sanitizeBrowserUrl(frame.url), title: cleanBrowserText(frame.title), elements };
}

export function schema(properties: Obj, required = Object.keys(properties)): Obj {
  return { type: "object", properties, required, additionalProperties: false };
}

export function summarizeArgs(tool: string, args: Obj): { summary: string; parameters: Record<string, string> } {
  const params: Record<string, string> = {};
  for (const [k, v] of Object.entries(args)) {
    if (k === "content" || k === "newText" || k === "text") {
      params[k] = typeof v === "string" ? `(${v.length} 字符)` : "...";
    } else if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
      params[k] = String(v).slice(0, 160);
    }
  }
  const target = params.path ?? params.command ?? params.url ?? params.kind ?? "";
  return { summary: target ? `执行 ${tool}: ${target}` : `执行 ${tool}`, parameters: params };
}

export function asText(value: unknown, field: string, maxLen = 4096): string {
  if (typeof value !== "string" || !value.trim() || value.length > maxLen) {
    throw new RuntimeError("invalid_" + field, "bad_request");
  }
  return value.trim();
}

export function formatCaughtToolError(error: unknown) {
  if (error instanceof RuntimeError || error instanceof ToolError) {
    return { ok: false, denied: true, code: error.code, reason: error.message, error: safeErrorText(error) };
  }
  return { ok: false, error: safeErrorText(error) };
}
