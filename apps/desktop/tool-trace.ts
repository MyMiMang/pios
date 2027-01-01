import { randomUUID } from "node:crypto";
import type { ChatLane, Run, SegmentId } from "../../packages/contracts/src/index.ts";
import { redactToolText, isExecutiveManagementTool, type ToolReply } from "../../packages/runtime/src/index.ts";

export interface ToolTraceEmitter {
  toolTrace(
    run: Run,
    payload: Readonly<{
      kind: "tool.start" | "tool.end";
      callId: string;
      tool: string;
      argsSummary: string;
      status: "running" | "ok" | "error";
      outputPreview?: string;
      durationMs?: number;
      roleTitle?: string;
      segmentId?: SegmentId | null;
      chatLane?: ChatLane;
    }>,
  ): void;
}

const SECRET_KEY_RE = /(?:api[_-]?key|access[_-]?key|token|secret|password|passwd|auth(?:orization)?|cookie|private[_-]?key|credential)/i;
const CONTENT_KEY_RE = /^(?:content|body|html|(?:new[_-]?|old[_-]?)?text|data|base64|pem|cert|key|attachments?|clipboard|stdout|stderr|output)$/i;
const PRIVATE_KEY_RE = /-----BEGIN ((?:[A-Z0-9 ]*PRIVATE KEY|PGP PRIVATE KEY BLOCK))-----[\s\S]*?(?:-----END \1-----|$)/gi;
const JWT_RE = /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g;
const SECRET_VAL_RE = /\b(?:(?:AKIA|ASIA)[0-9A-Z]{16}|[srp]k_(?:live|test)_[A-Za-z0-9]{12,}|npm_[A-Za-z0-9]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-(?:(?:ant|proj)-[A-Za-z0-9_-]+|[A-Za-z0-9_-]{12,})|AIza[0-9A-Za-z_-]{20,}|ya29\.[A-Za-z0-9_-]{12,}|xox[baprs]-[A-Za-z0-9-]{12,}|xapp-[A-Za-z0-9-]{12,})/g;
const AUTH_HEADER_RE = /\b(Bearer|Basic)[ \t]+[A-Za-z0-9._~+/=-]+/gi;
const JSON_PAIR_RE = /("(?:\\.|[^"\\])*")(\s*:\s*)(?:"(?:\\.|[^"\\])*(?:"|$)|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true\b|false\b|null\b)/g;
const ASSIGNMENT_RE = /(^|[^\w.-])((["']?)([\w.-]+)\3[ \t]*=[ \t]*)(?:"(?:\\.|[^"\\])*(?:"|$)|'(?:\\.|[^'\\])*(?:'|$)|[^\s;&,"']+)/g;
const ERROR_PREVIEW_LIMIT = 240;
const OUTPUT_PREVIEW_LIMIT = 320;
const PRIORITY_KEYS = [
  "command", "path", "pattern", "url", "query", "title", "action", "id", "projectId", "taskId", "name", "kind",
] as const;

function protectedField(key: string): boolean {
  return SECRET_KEY_RE.test(key) || CONTENT_KEY_RE.test(key);
}

function quotedKey(raw: string): string {
  try { return JSON.parse(raw) as string; } catch { return raw.slice(1, -1); }
}

export function redactTraceText(raw: string): string {
  return raw
    .replace(PRIVATE_KEY_RE, "[PRIVATE KEY REDACTED]")
    .replace(AUTH_HEADER_RE, "$1 ***")
    .replace(JWT_RE, "***")
    .replace(SECRET_VAL_RE, "***")
    .replace(JSON_PAIR_RE, (match, key: string, colon: string) =>
      protectedField(quotedKey(key)) ? `${key}${colon}"***"` : match)
    .replace(ASSIGNMENT_RE, (match, separator: string, prefix: string, _quote: string, key: string) =>
      protectedField(key) ? `${separator}${prefix}***` : match);
}

function clampText(raw: string, maxLen: number): string {
  const clean = redactTraceText(raw).replace(/\s+/g, " ").trim();
  return clean.length > maxLen ? `${clean.slice(0, maxLen - 1)}…` : clean;
}

type TraceArgs = Readonly<Record<string, unknown>>;

export function patchPathSummary(args: TraceArgs) {
  const paths = new Set<string>();
  if (Array.isArray(args.operations)) for (const raw of args.operations.slice(0, 20) as unknown[]) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const op = raw as TraceArgs;
    for (const path of [op.path, ...(op.action === "rename" ? [op.toPath] : [])]) {
      if (typeof path === "string" && path.trim()) paths.add(path.trim());
    }
  }
  const labels = [...paths].slice(0, 3).map(path => /[\p{Cc}\p{Cf}]/u.test(path) ? "[路径已隐藏]" : clampText(path, 44));
  return { paths: labels.join("、"), fileCount: paths.size };
}

function traceValue(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return clampText(value, OUTPUT_PREVIEW_LIMIT);
  if (typeof value === "number" || typeof value === "boolean" || value === null) return value;
  if (!value || typeof value !== "object") return null;
  if (depth >= 4) return "[深层数据已省略]";
  if (Array.isArray(value)) return value.slice(0, 12).map((item: unknown) => traceValue(item, depth + 1));
  return Object.fromEntries(Object.entries(value).slice(0, 12).map(([key, item]) =>
    [redactTraceText(key), protectedField(key) ? "***" : traceValue(item, depth + 1)]));
}

function compactVal(value: unknown, maxLen: number): string {
  if (typeof value === "string") return clampText(value, maxLen);
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (value == null) return "";
  try {
    return clampText(JSON.stringify(traceValue(value)), maxLen);
  } catch {
    return "[object]";
  }
}

function privateArgKeys(tool: string | undefined, args: TraceArgs): readonly string[] | undefined {
  switch (tool) {
    case "pi.terminal": return ["action", "terminalId", "name", "command", "cwd"];
    case "pi.read": case "pi.write": case "pi.edit": return ["path", "offset", "limit"];
    case "pi.attachment.read": return ["id", "offsetChars", "maxChars"];
    case "mission.origin_read": return ["target", "supplementCursor", "offsetChars", "maxChars"];
    case "pi.memory_forget": return ["id"];
    case "pi.memory_recall": case "pi.memory_reflect": case "pi.memory_remember": return [];
    case "pi.mail.read": return ["accountId", "uid"];
    case "pi.mail.send": return ["accountId"];
    case "pi.host.input": return ["kind"];
    case "pi.host.screen": return [];
    case "pi.host.app": return args.action === "clipboard_read" ? ["action"] : undefined;
    default: return tool?.startsWith("pi.vault.") ? [] : undefined;
  }
}

const peerActions = new Map([
  ["pi.peer.list", "列出互联电脑"], ["pi.peer.ping", "检查互联电脑连接"], ["pi.peer.ask", "发送跨机协作请求"],
]);

export function summarizeToolArgs(args: TraceArgs, tool?: string): string {
  const peerAction = tool && peerActions.get(tool);
  if (peerAction) return peerAction;
  if (!args || typeof args !== "object") return "";
  if (tool === "pi.patch") {
    const { paths, fileCount } = patchPathSummary(args);
    return `${paths ? `${paths} · ` : ""}共 ${fileCount} 个文件`;
  }
  if (tool && isExecutiveManagementTool(tool)) return typeof args.action === "string" && /^[a-z]{2,14}(?:_[a-z]{2,14}){0,3}$/.test(args.action)
    ? `action: ${args.action}` : "管理操作";
  const safeKeys = privateArgKeys(tool, args);
  const entries: string[] = [];
  function collect(keys: readonly string[], maxLen: number) {
    for (const key of keys) {
      if (!Object.hasOwn(args, key) || protectedField(key) || (safeKeys && !safeKeys.includes(key))) continue;
      const raw = args[key];
      if (safeKeys && typeof raw !== "string" && typeof raw !== "number") continue;
      const val = compactVal(tool === "pi.terminal" && typeof raw === "string" ? redactToolText(raw) : raw, maxLen);
      if (val) entries.push(`${key}: ${val}`);
      if (entries.length >= 2) break;
    }
  }
  collect(PRIORITY_KEYS, 90);
  if (!entries.length) collect(safeKeys ?? Object.keys(args), 70);
  return clampText(entries.join(" · "), 180);
}

function privatePreview(tool: string | undefined, args: TraceArgs | undefined, value: unknown, obj: TraceArgs | undefined): string | undefined {
  switch (tool) {
    case "pi.mail.read": return "已读取邮件正文（轨迹中已隐藏正文）";
    case "pi.host.screen": return "已查看本机窗口（轨迹中已隐藏内容）";
    case "pi.host.app": return args?.action === "clipboard_read" ? "已读取剪贴板（轨迹中已隐藏内容）" : undefined;
    case "pi.read": case "pi.attachment.read": {
      const chars = obj?.returnedChars ?? obj?.totalChars ?? (typeof value === "string" ? value.length :
        typeof obj?.text === "string" ? obj.text.length : undefined);
      return typeof chars === "number" && Number.isSafeInteger(chars) && chars >= 0
        ? `已读取内容（共 ${chars} 字符，正文未写入轨迹）` : "已读取内容（正文未写入轨迹）";
    }
    case "mission.origin_read": {
      const returned = typeof obj?.content === "string" ? obj.content.length : undefined;
      const total = typeof obj?.totalChars === "number" && Number.isSafeInteger(obj.totalChars) ? obj.totalChars : undefined;
      return returned !== undefined && total !== undefined
        ? `已分段读取项目原件（本次 ${returned}/${total} 字符，正文未写入轨迹）` : "已分段读取项目原件（正文未写入轨迹）";
    }
    case "pi.write": return "已写入文件";
    case "pi.edit": return "已更新文件";
    case "pi.patch": return typeof obj?.applied === "number" && Number.isSafeInteger(obj.applied)
      ? `已批量应用补丁（${obj.applied} 个文件）` : "已批量应用补丁";
    case "pi.memory_recall": case "pi.memory_reflect": return "已查询记忆（轨迹中已隐藏正文）";
    case "pi.memory_forget": return obj?.mode === "revoked" ? "已永久撤销记忆" : "已停用记忆，可恢复";
    default: return tool?.startsWith("pi.vault.") ? "已获取密码箱条目摘要（敏感信息已隐藏）" : undefined;
  }
}

function firstPreview(obj: TraceArgs | undefined, keys: readonly string[], maxLen: number): string | undefined {
  for (const key of keys) {
    const candidate = obj?.[key];
    if (typeof candidate === "string" && candidate.trim()) return clampText(candidate, maxLen);
  }
}

export function summarizeToolOutput(value: unknown, tool?: string, args?: TraceArgs): Readonly<{ failed: boolean; preview: string }> {
  const obj = value && typeof value === "object" && !Array.isArray(value) ? value as TraceArgs : undefined;
  const failed = obj?.ok === false || obj?.denied === true || (typeof obj?.error === "string" && obj.error.trim().length > 0);
  if (tool && peerActions.has(tool)) return { failed, preview: failed ? "互联电脑操作未完成" : "互联电脑操作已完成（内容已隐藏）" };
  if (tool && isExecutiveManagementTool(tool)) return { failed, preview: failed ? "管理操作未完成" : "管理操作已完成" };
  if (tool === "pi.terminal") {
    const text = failed ? obj?.reason ?? obj?.error : args?.action === "write" ? undefined : obj?.output;
    const fallback = failed ? "终端操作失败" : obj?.state === "exited" ? "终端已退出" : "终端操作完成";
    return { failed, preview: typeof text === "string" && text.trim() ? clampText(redactToolText(text), OUTPUT_PREVIEW_LIMIT) : fallback };
  }
  if (failed) {
    return { failed, preview: firstPreview(obj, ["error", "reason"], ERROR_PREVIEW_LIMIT) ?? "工具执行返回异常" };
  }
  const preview = privatePreview(tool, args, value, obj) ?? firstPreview(obj,
    ["error", "reason", "summary", "message", "stdout", "output", "text"], OUTPUT_PREVIEW_LIMIT) ??
    compactVal(value, OUTPUT_PREVIEW_LIMIT);
  return { failed, preview: preview || "已完成" };
}

export async function traceToolInvoke(
  events: ToolTraceEmitter,
  run: Run,
  roleTitle: string,
  segmentId: SegmentId | null | undefined,
  tool: string,
  args: Readonly<Record<string, unknown>>,
  exec: () => Promise<ToolReply>,
  chatLane?: ChatLane,
): Promise<ToolReply> {
  const callId = randomUUID();
  const argsSummary = summarizeToolArgs(args, tool);
  const startedAt = Date.now();
  const scope = { roleTitle, ...(segmentId !== undefined ? { segmentId } : {}), ...(chatLane ? { chatLane } : {}) };
  events.toolTrace(run, {
    kind: "tool.start", callId, tool, argsSummary, status: "running", ...scope,
  });
  try {
    const reply = await exec();
    const { failed, preview } = summarizeToolOutput(reply.value, tool, args);
    events.toolTrace(run, {
      kind: "tool.end",
      callId,
      tool,
      argsSummary,
      status: failed ? "error" : "ok",
      outputPreview: preview,
      durationMs: Math.max(0, Date.now() - startedAt),
      ...scope,
    });
    return reply;
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    events.toolTrace(run, {
      kind: "tool.end",
      callId,
      tool,
      argsSummary,
      status: "error",
      outputPreview: peerActions.has(tool) ? "互联电脑操作未完成" : isExecutiveManagementTool(tool) ? "管理操作未完成" : tool === "pi.patch" ? "补丁未确认完成" :
        clampText(msg || "工具调用异常", ERROR_PREVIEW_LIMIT),
      durationMs: Math.max(0, Date.now() - startedAt),
      ...scope,
    });
    throw error;
  }
}
