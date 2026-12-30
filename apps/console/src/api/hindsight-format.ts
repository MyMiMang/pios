import type {
  ErrorCode, HindsightEmbeddingModel, HindsightMirror, HindsightMode,
  HindsightPatch, HindsightReranker, HindsightState, HindsightStatus,
} from "@pios/contracts";
import { formatCliInlineError, isNetworkFailureCode } from "./ipc-errors.ts";
import type { ConsolePlatform } from "./platform.ts";

/** Plain-words presentation of the semantic memory engine. No product or library jargon in any label. */

export interface HindsightStateInfo {
  readonly label: string;
  readonly tone: "ok" | "accent" | "warn" | "danger" | "muted";
}

export function hindsightStateInfo(state: HindsightState): HindsightStateInfo {
  switch (state) {
    case "off": return { label: "未开启", tone: "muted" };
    case "not_installed": return { label: "未安装", tone: "muted" };
    case "installing": return { label: "安装中", tone: "accent" };
    case "starting": return { label: "启动中", tone: "accent" };
    case "ready": return { label: "运行中", tone: "ok" };
    case "down": return { label: "已停止", tone: "warn" };
    case "error": return { label: "出错", tone: "danger" };
  }
}

export const FALLBACK_NOTICE = "暂时用本机检索，记忆照常可用。";

export function hindsightIsBusy(status: HindsightStatus | null): boolean {
  if (!status) return false;
  return status.operation !== null || status.state === "installing" || status.state === "starting";
}

export type HindsightOperationName = NonNullable<HindsightStatus["operation"]> | "consolidate";

export function hindsightOperationLabel(op: HindsightOperationName): string {
  switch (op) {
    case "install": return "正在安装…";
    case "start": return "正在启动…";
    case "stop": return "正在停止…";
    case "rebuild": return "正在按本机记忆重新整理索引…";
    case "consolidate": return "正在整理记忆";
  }
}

/** The backend's own plain-words detail wins; otherwise a precise sentence for the code. */
export function hindsightErrorText(status: HindsightStatus, platform?: ConsolePlatform): string | null {
  if (status.state !== "error" && status.lastError === null) return null;
  const detail = status.lastErrorDetail?.trim();
  if (detail) return detail;
  if (status.lastError) {
    if (platform === "windows" && status.config.mode === "local") {
      if (status.lastError === "proxy_unavailable") {
        return "Windows 本地语义引擎暂不支持绑定固定代理，请清除代理绑定并切换「国内镜像」或「自动选择」后重试。";
      }
      if (status.lastError === "transport_failed" || status.lastError === "request_timeout") {
        return "网络连接失败或超时，请在下方「高级设置」切换「国内镜像」或「自动选择」后重试。";
      }
    }
    return formatCliInlineError(status.lastError);
  }
  return status.state === "error" ? "语义记忆引擎出了点问题，暂时用本机检索。" : null;
}

export function hindsightErrorIsNetwork(code: ErrorCode | null): boolean {
  return isNetworkFailureCode(code);
}

export interface Choice<T extends string> {
  readonly value: T;
  readonly label: string;
  readonly help: string;
}

export const MODE_CHOICES: readonly Choice<HindsightMode>[] = [
  { value: "local", label: "本机运行", help: "在本机检索。整理记忆时仍可能把内容发给模型服务。" },
  { value: "remote", label: "连接远程服务", help: "会把允许同步的记忆内容和你输入的检索词发给该服务。请只使用你信任的服务。" },
];

export const MIRROR_CHOICES: readonly Choice<HindsightMirror>[] = [
  { value: "auto", label: "自动选择", help: "系统挑当前能连上的来源。" },
  { value: "official", label: "官方源", help: "直接从官方站点下载。" },
  { value: "china", label: "国内镜像", help: "国内网络访问官方站不稳定时选它。" },
];

export const EMBEDDING_CHOICES: readonly Choice<HindsightEmbeddingModel>[] = [
  { value: "intfloat/multilingual-e5-small", label: "轻量多语言（默认）", help: "体积小、速度快，中英文都够用。" },
  { value: "BAAI/bge-m3", label: "高精度（更大更慢）", help: "找得更准，但下载更大、占用更多内存。" },
];

export const RERANKER_CHOICES: readonly Choice<HindsightReranker>[] = [
  { value: "ms-marco-MultiBERT-L-12", label: "多语言精排", help: "中英文混合的记忆也能排得靠谱。" },
  { value: "ms-marco-MiniLM-L-12-v2", label: "英文轻量精排", help: "更小更快，主要照顾英文内容。" },
  { value: "off", label: "关闭精排", help: "省资源，结果顺序不再二次调整。" },
];

export function choiceLabel<T extends string>(choices: readonly Choice<T>[], value: T): string {
  return choices.find(c => c.value === value)?.label ?? value;
}

/** What the screen should show immediately while a settings change is in flight. */
export function applyPatchOptimistically(status: HindsightStatus, patch: HindsightPatch): HindsightStatus {
  // Never project a draft destination or infer that a credential was saved or removed.
  if (changesDestination(patch)) return status;
  const { remoteKey: _private, ...fields } = patch;
  return { ...status, config: { ...status.config, ...fields } };
}

export function changesDestination(patch: HindsightPatch): boolean {
  return "remoteKey" in patch || "remoteUrl" in patch || "mode" in patch;
}

export function validRemoteKey(key: string): boolean {
  return /^[\x21-\x7e]{1,8192}$/.test(key);
}

export function formatSyncCounts(status: HindsightStatus): string {
  return `已同步 ${status.syncedCount} 条 · 待同步 ${status.pendingSync} 条`;
}
