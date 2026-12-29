import { redactToolText, RuntimeError, type Obj } from "../../packages/runtime/src/index.ts";
import { sanitizeBrowserFrame as sharedBrowserFrame, sanitizeBrowserUrl, ToolError, type BrowserFrame } from "../../packages/tools/src/index.ts";
import { patchPathSummary } from "./tool-trace.ts";

export { cleanBrowserText, sanitizeBrowserUrl } from "../../packages/tools/src/index.ts";

const SENSITIVE_ERR_RE = /(?:\/(?:Users|home|var|etc|private)\/|[A-Za-z]:\\|Bearer\s|sk-[\w-]{8,}|AIza[\w-]{16,}|ya29\.|eyJ[\w-]+\.|-----BEGIN|password|secret|token=)/i;

export function safeErrorText(error: unknown): string {
  const raw = error instanceof Error ? error.message.replace(/[\r\n\p{Cc}]+/gu, " ").trim() : "";
  if (!raw) return "tool_failed";
  if (SENSITIVE_ERR_RE.test(raw)) {
    return error instanceof RuntimeError || error instanceof ToolError ? error.code : "tool_failed";
  }
  return raw.slice(0, 240);
}

export function sanitizeBrowserFrame(frame: BrowserFrame) {
  return sharedBrowserFrame(frame, 80);
}

export function schema(properties: Obj, required = Object.keys(properties)): Obj {
  return { type: "object", properties, required, additionalProperties: false };
}

export function summarizeArgs(tool: string, args: Obj): { summary: string; parameters: Record<string, string> } {
  if (tool === "pi.terminal") {
    const params: Record<string, string> = {};
    for (const key of ["action", "terminalId", "name", "command", "cwd", "appendNewline", "eof"]) {
      const v = args[key];
      if (typeof v === "string" || typeof v === "boolean") {
        const clean = redactToolText(String(v)).trim().slice(0, 220);
        if (clean) params[key] = clean;
      }
    }
    if (typeof args.input === "string") params.input = `（${args.input.length} 字符）`;
    const id = params.terminalId ?? "";
    const summary = args.action === "start" ? `启动交互终端：${params.command ?? ""}` : args.action === "stop" ? `停止终端及子进程：${id}`
      : args.action === "write" ? `向终端 ${id} 输入${params.input ?? ""}${args.appendNewline ? "并换行" : ""}${args.eof ? "，关闭输入" : ""}` : "查看终端";
    return { summary, parameters: params };
  }
  if (tool === "pi.patch") {
    const { paths, fileCount } = patchPathSummary(args);
    return { summary: `批量应用补丁（共 ${fileCount} 个文件）${paths ? `：${paths}` : ""}`,
      parameters: { paths, fileCount: String(fileCount) } };
  }
  const params: Record<string, string> = {};
  for (const [k, v] of Object.entries(args)) {
    if (k === "content" || k === "newText" || k === "text") {
      params[k] = typeof v === "string" ? `(${v.length} 字符)` : "...";
    } else if (k === "keys" && Array.isArray(v)) {
      params[k] = v.filter((item): item is string => typeof item === "string").join("+").slice(0, 160);
    } else if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
      params[k] = (tool === "pi.browser.open" && k === "url"
        ? sanitizeBrowserUrl(String(v)) : String(v)).slice(0, 160);
    }
  }
  const target = params.path ?? params.command ?? params.url ?? params.appName
    ?? (params.keys ? `${params.kind ?? "hotkey"} ${params.keys}` : params.kind) ?? "";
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
