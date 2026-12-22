import { execFile } from "node:child_process";
import type { Obj, RunContext, ToolDefinition, ToolReply } from "../../packages/runtime/src/index.ts";
import { protectedText } from "../../packages/tools/src/host-cua.ts";
import type { HostTool } from "./tool-definitions.ts";

export const hostAppDefinition: ToolDefinition = {
  name: "pi.host.app",
  description: "在 macOS 列出可见应用、打开或切换到普通应用，或读取过滤后的剪贴板纯文本。受本机操控开关和安全守卫约束。",
  inputSchema: {
    type: "object", additionalProperties: false, required: ["action"], properties: {
      action: { type: "string", enum: ["list", "open", "activate", "clipboard_read"] },
      appName: { type: "string", maxLength: 120 },
    },
  },
};

export const hostPermissionsGuide = "在 macOS 的「系统设置 › 隐私与安全性」中，给 PiOS 开启「辅助功能」和「屏幕录制」，然后重启应用再试。";
export function hostErrorGuide(reason: string): Readonly<Record<string, string>> {
  if (reason === "accessibility_permission_missing") {
    return { permissionsGuide: "请在 macOS 的「系统设置 › 隐私与安全性 › 辅助功能」中，给 PiOS（及独立 CuaDriver）开启授权后重试。" };
  }
  if (reason === "screen_recording_permission_missing") {
    return { permissionsGuide: "请在 macOS 的「系统设置 › 隐私与安全性 › 屏幕录制」中，给 PiOS（及独立 CuaDriver）开启授权并重启应用后重试。" };
  }
  if (reason === "incomplete_accessibility") {
    return { hint: "系统权限已正常，但当前前台窗口的辅助功能元素树不完整或超过读取上限，暂无法安全检查敏感控件；请切换到其他普通窗口后再试。" };
  }
  if (/^(?:host_unavailable|permissions_missing|not_authorized)$/i.test(reason)) {
    return { permissionsGuide: hostPermissionsGuide };
  }
  return {};
}
const MAX_CLIPBOARD_CHARS = 8192;
const SENSITIVE_CLIPBOARD = /(?:\b(?:sk-|ghp_|gho_|github_pat_|AIza|ya29\.|eyJ[\w-]*\.|AKIA[0-9A-Z]{16})|-----BEGIN|\bBearer\s+[\w.~-]+|(?:password|passwd|api[_ -]?key|secret|token|密码|密钥)\s*[:=：])/i;
const APP_LIST = 'tell application "System Events" to get name of every process whose background only is false';

type MacCommand = (file: string, args: string[], signal: AbortSignal) => Promise<string>;
const macCommand: MacCommand = (file, args, signal) => new Promise((resolve, reject) => {
  execFile(file, args, { signal, encoding: "utf8", timeout: 5000, maxBuffer: 32_768 }, (error, output) => {
    if (error) reject(error);
    else resolve(output);
  });
});

const deny = (reason: string): ToolReply => ({ value: { ok: false, denied: true, reason } });

export async function invokeHostApp(args: Obj, signal: AbortSignal, enabled: () => boolean, approve: () => Promise<boolean>,
  platform: NodeJS.Platform = process.platform, command: MacCommand = macCommand): Promise<ToolReply> {
  signal.throwIfAborted();
  if (!enabled()) return deny("host_disabled");
  if (platform !== "darwin") return deny("host_app_unsupported_platform");
  const { action, appName } = args;
  if (action !== "list" && action !== "open" && action !== "activate" && action !== "clipboard_read") return deny("invalid_app_action");
  if (action === "open" || action === "activate") {
    const name = typeof appName === "string" ? appName.normalize("NFKC").trim() : "";
    if (!/^[\p{L}\p{N}][\p{L}\p{M}\p{N} ._+&()’-]{0,119}$/u.test(name)) return deny("invalid_app_name");
    if (protectedText.test(name)) return deny("protected_app");
    if (!(await approve())) return deny("owner_denied");
    signal.throwIfAborted();
    if (!enabled()) return deny("host_disabled");
    try {
      await command("/usr/bin/open", ["-a", name], signal);
      signal.throwIfAborted();
      return { value: { ok: true, appName: name } };
    } catch {
      signal.throwIfAborted();
      return deny("host_app_open_failed");
    }
  }
  if (appName !== undefined) return deny("invalid_app_name");
  if (action === "clipboard_read" && !(await approve())) return deny("owner_denied");
  signal.throwIfAborted();
  if (!enabled()) return deny("host_disabled");
  try {
    if (action === "list") {
      const names = await command("/usr/bin/osascript", ["-e", APP_LIST], signal);
      signal.throwIfAborted();
      const apps = [...new Set(names.split(/,\s*|\r?\n/).map(name => name.trim()).filter(Boolean))].slice(0, 128);
      return { value: { ok: true, apps } };
    }
    const text = await command("/usr/bin/pbpaste", [], signal);
    signal.throwIfAborted();
    if (SENSITIVE_CLIPBOARD.test(text.normalize("NFKC"))) return deny("sensitive_clipboard_redacted");
    if (text.length > MAX_CLIPBOARD_CHARS) return deny("clipboard_too_large");
    return { value: { ok: true, text } };
  } catch {
    signal.throwIfAborted();
    return deny(action === "list" ? "host_app_list_failed" : "clipboard_unavailable");
  }
}

export function createSpecialistHostAppTool(enabled: () => boolean): HostTool {
  return {
    name: hostAppDefinition.name,
    description: hostAppDefinition.description,
    inputSchema: hostAppDefinition.inputSchema,
    authorization(args: Readonly<Record<string, unknown>>) {
      if (args.action === "list") return "read";
      const action = typeof args.action === "string" ? args.action : "";
      const target = typeof args.appName === "string" ? args.appName.slice(0, 80) : action;
      return {
        kind: "computer" as const,
        action: { summary: `执行 ${hostAppDefinition.name}: ${target}`, parameters: { action, ...(target ? { appName: target } : {}) } },
      };
    },
    async execute(ctx: RunContext, args: Readonly<Record<string, unknown>>) {
      const reply = await invokeHostApp(args as Obj, ctx.abortSignal, enabled, async () => true);
      return reply.value;
    },
  };
}
