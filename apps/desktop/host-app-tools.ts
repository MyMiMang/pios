import { execFile } from "node:child_process";
import type { Run } from "../../packages/contracts/src/index.ts";
import { HostGuardrailError } from "../../packages/tools/src/host-guardrail.ts";
import type { HostActionGuard, HostActionSink, HostApproval } from "./host-witness-bridge.ts";
import type { Obj, RunContext, ToolDefinition, ToolReply } from "../../packages/runtime/src/index.ts";
import { protectedText } from "../../packages/tools/src/host-cua.ts";
import { classifyHostRisk } from "./host-risk-policy.ts";
import type { HostTool } from "./tool-definitions.ts";

export const hostAppDefinition: ToolDefinition = {
  name: "pi.host.app",
  description: "在 macOS 列出可见应用、打开或切换到普通应用、用 open_url 在默认浏览器打开无凭据的 HTTP(S) 网页，或读取过滤后的剪贴板纯文本。受本机操控开关和安全守卫约束。",
  inputSchema: {
    type: "object", additionalProperties: false, required: ["action"], properties: {
      action: { type: "string", enum: ["list", "open", "activate", "open_url", "clipboard_read"] },
      appName: { type: "string", maxLength: 120 },
      url: { type: "string", minLength: 1, maxLength: 2048 },
    },
  },
};

export const hostPermissionsGuide = "在 macOS 的「系统设置 › 隐私与安全性」中，给 PiOS 开启「辅助功能」和「屏幕录制」，然后重启应用再试。";
export function hostErrorGuide(reason: string): Readonly<Record<string, string>> {
  switch (reason) {
    case "screen_locked": return { hint: "电脑已锁屏，请本人解锁后再试。" };
    case "secure_input": return { hint: "当前是密码框或安全输入区域，请本人操作。" };
    case "system_dialog_active": return { hint: "检测到 macOS 系统弹窗（如录屏或权限确认框）正显示在最前面，请先手动处理该系统弹窗后再继续。" };
    case "sensitive_window": return { hint: "当前窗口涉及系统授权或敏感内容，派司不会操作。" };
    case "human_takeover": return { hint: "检测到你正在使用键鼠，派司已停止并让出控制。" };
    case "focus_changed": return { hint: "前台窗口已变化，本次操作没有继续；请核对目标窗口。" };
    case "lease_busy": return { hint: "另一项操作正在使用本机控制，派司没有并行执行。" };
    case "witness_unavailable": return { hint: "暂时无法核实本机窗口是否安全，派司已停止操作。" };
    case "emergency_stopped": return { hint: "已触发急停，派司已立即停止本机操控。" };
    case "blocked_hotkey": return { hint: "该快捷键属于系统高危快捷键，已被安全策略硬拦截。" };
    case "capture_blocked_sensitive": return { hint: "当前屏幕包含受保护或敏感窗口，派司已停止截屏观察。" };
    case "capture_failed":
    case "capture_unavailable": return { hint: "本机截屏失败，请检查屏幕录制权限与当前显示器后重试。" };
    case "human_input_monitor_unavailable": return { hint: "无法监听真人键鼠让权信号，请检查辅助功能权限后重试。" };
    case "approval_replayed":
    case "approval_digest_mismatch": return { hint: "操作审批校验未通过，请重新确认后再执行。" };
    case "sensitive_app": return { hint: "目标应用属于系统设置、钥匙串或敏感安全应用，派司不会打开或操作。" };
    case "permission_missing": return { permissionsGuide: hostPermissionsGuide };
  }
  if (reason === "accessibility_permission_missing") {
    return { permissionsGuide: "请在 macOS 的「系统设置 › 隐私与安全性 › 辅助功能」中，给 PiOS 开启授权后重试。" };
  }
  if (reason === "screen_recording_permission_missing") {
    return { permissionsGuide: "请在 macOS 的「系统设置 › 隐私与安全性 › 屏幕录制」中，给 PiOS 开启授权并重启应用后重试。" };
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
  if (signal.aborted) { reject(signal.reason); return; }
  let result: { error: Error | null; output: string } | undefined;
  const child = execFile(file, args, { encoding: "utf8", timeout: 5000, killSignal: "SIGKILL", maxBuffer: 32_768 },
    (error, output) => { result = { error, output }; });
  const stop = () => { child.kill("SIGKILL"); };
  signal.addEventListener("abort", stop, { once: true });
  child.once("close", () => {
    signal.removeEventListener("abort", stop);
    if (signal.aborted) reject(signal.reason);
    else if (!result || result.error) reject(result?.error ?? new Error("unconfirmed"));
    else resolve(result.output);
  });
});

const deny = (reason: string): ToolReply => ({ value: { ok: false, denied: true, reason, ...hostErrorGuide(reason) } });
export const prepareSpecialistHostApp = Symbol("prepareSpecialistHostApp");
type AppGate = (dispatch: (signal: AbortSignal) => Promise<ToolReply>) => Promise<ToolReply>;
export type HostAppGuard = Readonly<{ guard: HostActionGuard; onFrame?: HostActionSink }>;

export async function invokeHostApp(args: Obj, signal: AbortSignal, enabled: () => boolean, approve: () => Promise<boolean>,
  platform: NodeJS.Platform = process.platform, command: MacCommand = macCommand, gate?: AppGate, guardList = false): Promise<ToolReply> {
  signal.throwIfAborted();
  if (!enabled()) return deny("host_disabled");
  if (platform !== "darwin") return deny("host_app_unsupported_platform");
  const { action, appName } = args;
  if (action !== "list" && action !== "open" && action !== "activate" && action !== "clipboard_read") return deny("invalid_app_action");
  if (Object.keys(args).some(key => key !== "action" && key !== "appName")) return deny("invalid_app_action");
  const opens = action === "open" || action === "activate";
  const name = typeof appName === "string" ? appName.normalize("NFKC").trim() : "";
  if (opens) {
    if (!/^[\p{L}\p{N}][\p{L}\p{M}\p{N} ._+&()’-]{0,119}$/u.test(name)) return deny("invalid_app_name");
    if (protectedText.test(name)) return deny("protected_app");
  } else if (appName !== undefined) return deny("invalid_app_name");

  async function dispatch(active: AbortSignal): Promise<ToolReply> {
    active.throwIfAborted();
    if (!enabled()) return deny("host_disabled");
    try {
      if (opens) {
        await command("/usr/bin/open", ["-a", name], active);
        active.throwIfAborted();
        return { value: { ok: true, appName: name } };
      }
      if (action === "list") {
        const names = await command("/usr/bin/osascript", ["-e", APP_LIST], active);
        active.throwIfAborted();
        const apps = [...new Set(names.split(/,\s*|\r?\n/).map(item => item.trim()).filter(Boolean))].slice(0, 128);
        return { value: { ok: true, apps } };
      }
      const text = await command("/usr/bin/pbpaste", [], active);
      active.throwIfAborted();
      if (SENSITIVE_CLIPBOARD.test(text.normalize("NFKC"))) return deny("sensitive_clipboard_redacted");
      if (text.length > MAX_CLIPBOARD_CHARS) return deny("clipboard_too_large");
      return { value: { ok: true, text } };
    } catch {
      active.throwIfAborted();
      const reason = opens ? "host_app_open_failed" : action === "list" ? "host_app_list_failed" : "clipboard_unavailable";
      if (gate) throw new HostGuardrailError("witness_unavailable");
      return deny(reason);
    }
  }
  if (action === "list") return gate && guardList ? gate(dispatch) : dispatch(signal);
  if (gate) return gate(dispatch);
  if (command === macCommand || process.env.PIOS_OFFLINE !== "1") return deny("witness_unavailable");
  return await approve() ? dispatch(signal) : deny("owner_denied");
}

export type HostAppAuthorize = (options?: Readonly<{ forceConfirm?: boolean }>) => Promise<HostApproval | false>;

export async function guardedHostApp(args: Obj, run: Run, signal: AbortSignal, enabled: () => boolean,
  live: () => void, guard?: HostAppGuard,
  approve?: HostAppAuthorize, beforeDispatch?: () => void, check?: () => void, refresh?: Parameters<Awaited<ReturnType<HostActionGuard["prepare"]>>>[3]) {
  return invokeHostApp(args, signal, enabled, async () => false, process.platform, macCommand, async dispatch => {
    if (!guard || !approve) throw new HostGuardrailError("witness_unavailable");
    const read = args.action === "list";
    const isAppSwitch = args.action === "open" || args.action === "activate";
    let forceConfirm = false;
    if (isAppSwitch && typeof args.appName === "string") {
      const risk = classifyHostRisk({
        action: { kind: args.action === "activate" ? "activate_app" : "open_app", appNameOrBundleId: args.appName },
      });
      if (risk.tier === "hard_block") throw new HostGuardrailError("sensitive_window");
      forceConfirm = risk.tier === "force_confirm";
    }
    const execute = await guard.guard.prepare(run, signal, () => { live(); if (!enabled()) throw new HostGuardrailError("permission_missing"); }, read ? undefined : guard.onFrame);
    const approval = read ? undefined : await approve({ forceConfirm });
    if (approval === false) return deny("owner_denied");
    return execute(approval, () => {
      if (!enabled()) throw new HostGuardrailError("permission_missing");
      check?.();
    }, async active => { beforeDispatch?.(); return dispatch(active); }, refresh);
  }, true);
}

type SpecialistHostApp = HostTool & { [prepareSpecialistHostApp](ctx: RunContext, run: Run, args: Obj, live: () => void,
  approve: HostAppAuthorize, begin: () => void): Promise<ToolReply> };
export function hasSpecialistHostAppGate(tool: HostTool): tool is SpecialistHostApp {
  return prepareSpecialistHostApp in tool && typeof tool[prepareSpecialistHostApp] === "function";
}

export function createSpecialistHostAppTool(enabled: () => boolean, guard?: HostAppGuard): SpecialistHostApp {
  const tool = {
    [prepareSpecialistHostApp]: (ctx: RunContext, run: Run, args: Obj, live: () => void,
      approve: HostAppAuthorize, begin: () => void) =>
      guardedHostApp(args, run, ctx.abortSignal, enabled, live, guard, approve, begin),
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
  return tool;
}
