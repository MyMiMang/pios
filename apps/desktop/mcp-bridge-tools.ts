import type { PiMcpHub } from "../../packages/pi-adapter/src/mcp-hub.ts";
import { isProtectedLocalReference, type WorkspaceOptions } from "../../packages/pi-adapter/src/pi-tools-guard.ts";
import { RuntimeError, validateArguments, type Obj, type ToolDefinition, type ToolReply } from "../../packages/runtime/src/index.ts";
import type { HostTool } from "./tool-definitions.ts";
import { schema } from "./chat-tools-format.ts";
import { redactTraceText } from "./tool-trace.ts";

export const MCP_CHAT_DEFINITIONS: readonly ToolDefinition[] = Object.freeze([
  { name: "pi.mcp.list", description: "只读列出已启用的私有 MCP 服务及其工具名和说明。", inputSchema: schema({}) },
  { name: "pi.mcp.call", description: "调用已启用的私有 MCP 工具；argumentsJson 为 JSON 对象字符串。禁止外发，标准模式需要确认。",
    inputSchema: schema({ serverId: { type: "string" }, toolName: { type: "string" }, argumentsJson: { type: "string" } },
      ["serverId", "toolName"]) },
]);
export const MCP_CHAT_NAMES = new Set(MCP_CHAT_DEFINITIONS.map(tool => tool.name));

const PROTECTED_PATH = /(?:~|\/|\$HOME)(?:\/|\\)?\.(?:ssh|aws|gnupg)|library\/keychains|\/etc\/shadow|\bid_(?:rsa|ed25519|ecdsa)\b|\.env(?:\.[a-z0-9_-]+)?|credentials\.enc|master\.key|antigravity-oauth-token|oauth_creds\.json/i;
const STANDARD_DOT_PATH = /(?:~|\/|\$HOME)(?:\/|\\)?\.(?:pi|agents)/i;
const SAFE_FAILURES = new Set([
  "mcp_not_enabled", "invalid_mcp_id", "invalid_mcp_tool", "mcp_tool_not_found", "mcp_outbound_denied", "mcp_config_changed", "offline_only",
]);
const PRIVATE_FIELD = /(?:api[_-]?key|access[_-]?key|password|passwd|token|secret|auth(?:orization)?|cookie|private[_-]?key|credential)|^(?:base64|blob|pem|cert|key|headers|env)$/i;
const PREVIEW_BYTES = 7_500;

function blockedArgument(value: unknown, options?: WorkspaceOptions, depth = 0): boolean {
  if (depth > 12) return true;
  if (typeof value === "string") return PROTECTED_PATH.test(value) ||
    (!options?.fullAccess && STANDARD_DOT_PATH.test(value)) || isProtectedLocalReference(value, options?.writerRoot);
  if (value === null || typeof value !== "object") return false;
  return Object.values(value).some(item => blockedArgument(item, options, depth + 1));
}

export function mcpArgumentDenial(args: Obj, options?: WorkspaceOptions): "forged_identity" | "protected_path" | undefined {
  try { validateArguments(args, 0, "third_party"); }
  catch { return "forged_identity"; }
  return blockedArgument(args, options) ? "protected_path" : undefined;
}

function safeDescription(raw: string) {
  return redactTraceText(raw).replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim().slice(0, 120);
}

function sanitized(value: unknown, depth = 0, budget = { remaining: 128 }): unknown {
  if (budget.remaining-- <= 0 || depth > 6) return "[部分数据已省略]";
  if (typeof value === "string") return redactTraceText(value).slice(0, PREVIEW_BYTES);
  if (value === null || typeof value === "number" || typeof value === "boolean") return value;
  if (Array.isArray(value)) return value.slice(0, 32).map(item => sanitized(item, depth + 1, budget));
  if (!value || typeof value !== "object") return null;
  return Object.fromEntries(Object.entries(value).slice(0, 32).map(([key, item]) => [
    redactTraceText(key).slice(0, 120), PRIVATE_FIELD.test(key) ? "***" : sanitized(item, depth + 1, budget),
  ]));
}

function safeResult(result: unknown): ToolReply {
  if (result && typeof result === "object" && "isError" in result && result.isError === true)
    return { value: { ok: false, reason: "mcp_tool_error" } };
  const content = sanitized(result);
  const json = JSON.stringify(content);
  if (Buffer.byteLength(json) <= PREVIEW_BYTES) return { value: { ok: true, content } };
  let left = 0, right = Math.min(json.length, PREVIEW_BYTES);
  while (left < right) {
    const mid = Math.ceil((left + right) / 2);
    if (Buffer.byteLength(JSON.stringify(json.slice(0, mid))) <= PREVIEW_BYTES) left = mid;
    else right = mid - 1;
  }
  return { value: { ok: true, content: json.slice(0, left).replace(/[\uD800-\uDBFF]$/u, ""), truncated: true } };
}

const mcpApproval = ({ serverId, toolName }: Obj) => ({
  summary: `调用私有 MCP 工具 ${String(toolName ?? "").slice(0, 128)}`,
  parameters: { serverId: String(serverId ?? "").slice(0, 64), toolName: String(toolName ?? "").slice(0, 128) },
});

/** Project calls are approved and recorded by the attempt-bound tool dispatcher before execution. */
export function createProjectMcpTools(hub: PiMcpHub, options: () => WorkspaceOptions): HostTool[] {
  return MCP_CHAT_DEFINITIONS.map(def => ({ ...def,
    authorization: def.name === "pi.mcp.list" ? "read" : (args: Obj) => ({ kind: "tool", action: mcpApproval(args) }),
    async execute(ctx, args) {
      return (await invokeMcpBridge(hub, def.name, args, ctx.abortSignal, async () => true, options())).value;
    },
  }));
}

export async function invokeMcpBridge(hub: PiMcpHub, name: string, args: Obj, signal: AbortSignal,
  approve: (action: ReturnType<typeof mcpApproval>) => Promise<boolean>, options?: WorkspaceOptions): Promise<ToolReply> {
  signal.throwIfAborted();
  const enabled = hub.list().filter(server => server.enabled);
  if (name === "pi.mcp.list") {
    const servers = await Promise.all(enabled.map(async ({ id }) => {
      try {
        const tools = (await hub.listTools(id, signal)).map(tool => ({ name: tool.name, description: safeDescription(tool.description) }));
        return { serverId: id, tools };
      } catch (error) {
        signal.throwIfAborted();
        return { serverId: id, tools: [], reason: failureReason(error) };
      }
    }));
    return { value: { ok: true, servers } };
  }
  const { serverId, toolName, argumentsJson } = args;
  if (name !== "pi.mcp.call" || typeof serverId !== "string" || typeof toolName !== "string" ||
    !/^[A-Za-z0-9_.:-]{1,128}$/.test(toolName)) return denied("invalid_mcp_tool");
  if (!enabled.some(server => server.id === serverId)) return denied("mcp_not_enabled");
  let parsed: unknown = {};
  if (argumentsJson !== undefined) {
    if (typeof argumentsJson !== "string" || Buffer.byteLength(argumentsJson) > 16_384) return denied("invalid_mcp_arguments");
    try { parsed = JSON.parse(argumentsJson); } catch { return denied("invalid_mcp_arguments"); }
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return denied("invalid_mcp_arguments");
  const params = parsed as Obj;
  const blocked = mcpArgumentDenial(params, options);
  if (blocked) return denied(blocked);
  if (!await approve(mcpApproval(args))) return denied("owner_denied");
  signal.throwIfAborted();
  try {
    return safeResult(await hub.callTool(serverId, toolName, params, signal));
  } catch (error) {
    signal.throwIfAborted();
    return denied(failureReason(error));
  }
}

function failureReason(error: unknown): string {
  return error instanceof RuntimeError && SAFE_FAILURES.has(error.reason) ? error.reason : "mcp_unavailable";
}

function denied(reason: string): ToolReply {
  return { value: { ok: false, denied: true, reason } };
}
