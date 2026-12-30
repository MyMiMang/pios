import type {
  ApiChannelKind, ChannelKind, CliAccountStatus, CliChannelKind, DiscoveredModel, InstallProgress,
  ModelDefinition, RuntimePlatform,
} from "@pios/contracts";
import { channelSupportsFast, detectHostPlatform, formatThinkingLabel } from "./catalog.ts";

export interface ApiProviderPreset {
  readonly id: string;
  readonly name: string;
  readonly badge: string;
  readonly kind: ApiChannelKind;
  readonly defaultChannelId: string;
  readonly defaultEndpoint: string;
  readonly anonymousDefault: boolean;
  readonly defaultModels?: readonly string[] | undefined;
  readonly note: string;
}

export const API_PROVIDER_PRESETS: readonly ApiProviderPreset[] = [
  {
    id: "openai",
    name: "OpenAI",
    badge: "官方直连",
    kind: "openai",
    defaultChannelId: "openai",
    defaultEndpoint: "https://api.openai.com/v1",
    anonymousDefault: false,
    note: "使用 OpenAI 官方密钥，一键拉取可用对话与推理模型。",
  },
  {
    id: "anthropic",
    name: "Claude（Anthropic）",
    badge: "官方直连",
    kind: "anthropic",
    defaultChannelId: "anthropic",
    defaultEndpoint: "https://api.anthropic.com/v1",
    anonymousDefault: false,
    note: "使用 Anthropic 官方密钥，适合长方案写作与严谨把关。",
  },
  {
    id: "gemini",
    name: "Gemini",
    badge: "官方直连",
    kind: "gemini",
    defaultChannelId: "gemini",
    defaultEndpoint: "https://generativelanguage.googleapis.com/v1beta",
    anonymousDefault: false,
    note: "使用 Google Gemini 官方密钥，系统自动补齐模型调用地址。",
  },
  {
    id: "deepseek",
    name: "DeepSeek",
    badge: "兼容接口",
    kind: "openai-compatible",
    defaultChannelId: "deepseek",
    defaultEndpoint: "https://api.deepseek.com/v1",
    anonymousDefault: false,
    note: "深度求索官方兼容接口，填入密钥后直接拉取全部可用型号。",
  },
  {
    id: "openrouter",
    name: "OpenRouter",
    badge: "聚合服务",
    kind: "openai-compatible",
    defaultChannelId: "openrouter",
    defaultEndpoint: "https://openrouter.ai/api/v1",
    anonymousDefault: false,
    note: "一次接入多家主流模型，搜索筛选后按需勾选启用。",
  },
  {
    id: "siliconflow",
    name: "硅基流动（SiliconFlow）",
    badge: "国内直连",
    kind: "openai-compatible",
    defaultChannelId: "siliconflow",
    defaultEndpoint: "https://api.siliconflow.cn/v1",
    anonymousDefault: false,
    note: "国内直连模型平台，支持一键拉取和连通测速。",
  },
  {
    id: "qwen",
    name: "通义千问 Qwen",
    badge: "国内直连",
    kind: "openai-compatible",
    defaultChannelId: "qwen",
    defaultEndpoint: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    anonymousDefault: false,
    note: "阿里云百炼通义千问官方兼容接口，填好 API Key 后一键拉取模型。",
  },
  {
    id: "kimi",
    name: "Kimi（月之暗面）",
    badge: "国内直连",
    kind: "openai-compatible",
    defaultChannelId: "kimi",
    defaultEndpoint: "https://api.moonshot.cn/v1",
    anonymousDefault: false,
    note: "月之暗面官方兼容接口，擅长中文长文档梳理与总结。",
  },
  {
    id: "glm",
    name: "智谱 GLM",
    badge: "国内直连",
    kind: "openai-compatible",
    defaultChannelId: "zhipu-glm",
    defaultEndpoint: "https://open.bigmodel.cn/api/paas/v4",
    anonymousDefault: false,
    note: "智谱开放平台官方兼容接口，支持一键连通测速与拉取模型。",
  },
  {
    id: "grok",
    name: "Grok（xAI）",
    badge: "官方直连",
    kind: "openai-compatible",
    defaultChannelId: "grok",
    defaultEndpoint: "https://api.x.ai/v1",
    anonymousDefault: false,
    note: "xAI 官方兼容接口，填好密钥后自动同步可用 Grok 模型。",
  },
  {
    id: "meta-muse",
    name: "Meta Muse API",
    badge: "官方直连",
    kind: "openai-compatible",
    defaultChannelId: "meta-muse",
    defaultEndpoint: "https://api.meta.ai/v1",
    anonymousDefault: false,
    defaultModels: ["muse-wonder-1.0", "muse-spark-1.2"],
    note: "Meta 官方 Model API，支持 Muse Spark / Wonder，填写 Meta API Key 即可使用。",
  },
  {
    id: "ollama",
    name: "本地 Ollama",
    badge: "本机免密",
    kind: "openai-compatible",
    defaultChannelId: "ollama",
    defaultEndpoint: "http://127.0.0.1:11434/v1",
    anonymousDefault: true,
    note: "连接你这台电脑上的本地 Ollama 服务，默认勾选本地免密钥。",
  },
  {
    id: "lmstudio",
    name: "本地 LM Studio",
    badge: "本机免密",
    kind: "openai-compatible",
    defaultChannelId: "lmstudio",
    defaultEndpoint: "http://127.0.0.1:1234/v1",
    anonymousDefault: true,
    note: "连接本机 LM Studio 推理服务（默认端口 1234），勾选本地免密钥直连。",
  },
  {
    id: "custom",
    name: "自定义中转 / 兼容接口",
    badge: "自由配置",
    kind: "openai-compatible",
    defaultChannelId: "custom-api",
    defaultEndpoint: "",
    anonymousDefault: false,
    note: "适配各类中转站或自建服务，可按需切换协议类型。",
  },
];

export interface CliToolMeta {
  readonly kind: CliChannelKind;
  readonly name: string;
  readonly shortName: string;
  readonly defaultChannelId: string;
  readonly authType: "google_official" | "managed";
  readonly loginMode: "terminal" | "browser";
  readonly desc: string;
  readonly loginGuide: string;
}

export const CLI_TOOL_LIST: readonly CliToolMeta[] = [
  {
    kind: "antigravity",
    name: "反重力（Antigravity）",
    shortName: "反重力",
    defaultChannelId: "antigravity",
    authType: "google_official",
    loginMode: "terminal",
    desc: "用你自己的 Google 账号独立登录，互不干扰电脑里的其他程序。",
    loginGuide: "已为你打开独立终端窗口，请在终端里按提示完成登录，完成后这里会自动同步模型。",
  },
  {
    kind: "codex",
    name: "Codex",
    shortName: "Codex",
    defaultChannelId: "codex",
    authType: "managed",
    loginMode: "browser",
    desc: "用 ChatGPT 官方账号独立登录，擅长整理表格、复杂比对与高速推理。",
    loginGuide: "正在打开浏览器完成官方授权，登录完成后这里会自动同步模型。",
  },
  {
    kind: "claude-code",
    name: "Claude Code",
    shortName: "Claude Code",
    defaultChannelId: "claude-code",
    authType: "managed",
    loginMode: "browser",
    desc: "用 Claude 官方账号独立登录，适合严谨复核、长文档分析与精修文字。",
    loginGuide: "正在打开浏览器完成官方授权，登录完成后这里会自动同步模型。",
  },
  {
    kind: "opencode",
    name: "OpenCode",
    shortName: "OpenCode",
    defaultChannelId: "opencode",
    authType: "managed",
    loginMode: "terminal",
    desc: "在独立安全目录里登录使用，关闭高危系统命令，全程受统一安全规则约束。",
    loginGuide: "已为你打开独立终端窗口，请在终端里按提示完成登录，完成后这里会自动同步模型。",
  },
  {
    kind: "muse",
    name: "Muse Code",
    shortName: "Muse",
    defaultChannelId: "muse",
    authType: "managed",
    loginMode: "terminal",
    desc: "Meta 官方编程代理，已关闭自带高危命令，支持浏览器扫码登录、1M 长上下文与多档思考深度。",
    loginGuide: "已为你打开独立终端窗口，请按提示通过浏览器确认码完成登录，完成后这里会自动同步模型与额度。",
  },
];

export const API_PROTOCOL_OPTIONS: readonly { readonly kind: ApiChannelKind; readonly label: string }[] = [
  { kind: "openai-compatible", label: "OpenAI 兼容" },
  { kind: "openai", label: "OpenAI 标准" },
  { kind: "openai-responses", label: "Responses（新版）" },
  { kind: "anthropic", label: "Anthropic" },
  { kind: "gemini", label: "Gemini" },
];

export function channelSupportsPromptCacheKey(kind: ChannelKind): boolean {
  return kind === "openai" || kind === "openai-compatible" || kind === "openai-responses";
}

export function apiProtocolHelpText(kind: ApiChannelKind): string {
  switch (kind) {
    case "openai-responses":
      return "原生支持会话前缀缓存粘性键、加密思考态与多工具调用，推荐用于 OpenAI 官方及支持 Responses 的新版中转站。";
    case "openai-compatible":
      return "通用兼容接口；GPT / o 系列中转站默认自动开启前缀缓存粘性键，并自动避开 DeepSeek、国内接口与本机服务。";
    case "openai":
      return "OpenAI 标准接口，默认自动启用前缀缓存粘性键，适合标准 Chat Completions 服务。";
    case "anthropic":
      return "Anthropic 官方 Messages 协议，原生支持提示词缓存与扩展思考，适合 Claude 系列模型。";
    case "gemini":
      return "Google Gemini 官方流式接口，系统会自动补齐模型路径，支持多模态与思考档位。";
  }
}

export function suggestUniqueChannelId(base: string, existingIds: readonly string[]): string {
  const taken = new Set(existingIds);
  if (!taken.has(base)) return base;
  for (let i = 2; i < 100; i += 1) {
    const candidate = `${base}-${i}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${base}-${Date.now().toString(36).slice(-4)}`;
}

export function normalizeEndpointPreview(kind: ApiChannelKind, rawInput: string): string | null {
  const trimmed = rawInput.trim();
  if (!/^https?:\/\//i.test(trimmed) || /[\s\\@?#\p{Cc}\p{Cf}]/u.test(trimmed)
    || /\/(?:\.|%2e){1,2}(?:\/|$)/i.test(trimmed)) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.username || url.password || url.search || url.hash) return null;
  if (url.protocol === "http:" && url.hostname !== "127.0.0.1") return null;
  const path = url.pathname.replace(/\/+$/, "").replace(/%7Bmodel%7D/gi, "{model}");
  const base = url.origin + path;
  const hasVer = /\/v\d+(?:\.\d+)?$/i.test(path);
  if (kind === "gemini") {
    if (path.includes("{model}")) return base;
    return base + (hasVer || path.endsWith("/v1beta") ? "" : "/v1beta") + "/models/{model}:streamGenerateContent";
  }
  const suffix = kind === "anthropic" ? "/messages" : kind === "openai-responses" ? "/responses" : "/chat/completions";
  if (path.endsWith(suffix)) return base;
  return base + (hasVer ? "" : "/v1") + suffix;
}

export function apiConfigurableThinkingLevels(kind: ApiChannelKind): readonly string[] {
  switch (kind) {
    case "anthropic":
      return ["off", "low", "medium", "high", "max"];
    case "gemini":
      return ["off", "minimal", "low", "medium", "high"];
    case "openai":
    case "openai-compatible":
    case "openai-responses":
      return ["off", "minimal", "low", "medium", "high", "xhigh"];
  }
}

export function buildFastOverridesMap(
  kind: ChannelKind,
  selectedIds: readonly string[],
  existingOverrides?: Readonly<Record<string, boolean>>,
  draftOverrides?: Readonly<Record<string, boolean>>,
): Readonly<Record<string, boolean>> | undefined {
  if (!channelSupportsFast(kind)) return undefined;
  const selectedSet = new Set(selectedIds.map(s => s.trim()).filter(Boolean));
  const merged: Record<string, boolean> = {};
  if (existingOverrides) {
    for (const [id, val] of Object.entries(existingOverrides)) {
      if (selectedSet.has(id) && typeof val === "boolean") merged[id] = val;
    }
  }
  if (draftOverrides) {
    for (const [id, val] of Object.entries(draftOverrides)) {
      if (selectedSet.has(id) && typeof val === "boolean") merged[id] = val;
    }
  }
  return Object.keys(merged).length > 0 ? merged : undefined;
}

export function buildModelsFromSelection(params: {
  readonly kind: ApiChannelKind;
  readonly discoveredMap: ReadonlyMap<string, DiscoveredModel>;
  readonly selectedIds: readonly string[];
  readonly existingModels?: readonly ModelDefinition[];
  readonly thinkingOverrides?: Readonly<Record<string, readonly string[]>> | undefined;
  readonly fastOverrides?: Readonly<Record<string, boolean>> | undefined;
  readonly platform?: RuntimePlatform;
}): ModelDefinition[] {
  const platform = params.platform ?? detectHostPlatform();
  const fastAllowed = channelSupportsFast(params.kind);
  const existingById = new Map<string, ModelDefinition>();
  for (const m of params.existingModels ?? []) existingById.set(m.id, m);

  const uniqueIds = [...new Set(params.selectedIds.map(s => s.trim()).filter(Boolean))];
  return uniqueIds.map(id => {
    const hasOverride = Boolean(
      params.thinkingOverrides && Object.prototype.hasOwnProperty.call(params.thinkingOverrides, id),
    );
    const overrideLevels = hasOverride
      ? [...new Set((params.thinkingOverrides?.[id] ?? []).map(s => s.trim()).filter(Boolean))]
      : null;
    const hasFastOverride = Boolean(
      params.fastOverrides && Object.prototype.hasOwnProperty.call(params.fastOverrides, id),
    );
    const disc = params.discoveredMap.get(id);
    const prev = existingById.get(id);
    const resolvedFast = fastAllowed
      ? (hasFastOverride
        ? Boolean(params.fastOverrides?.[id])
        : (disc?.supportsFast === true
          ? true
          : prev?.capabilities.supportsFast === true))
      : false;

    if (disc) {
      return {
        id: disc.id,
        platform,
        capabilities: {
          supportsTools: true,
          supportsStreaming: true,
          exactThinkingLevels: overrideLevels ?? (disc.exactThinkingLevels ? [...disc.exactThinkingLevels] : []),
          supportsFast: resolvedFast,
          nativeExecution: false,
          requiresIsolatedHome: false,
          supportsAbort: true,
          supportsImageInput: disc.supportsImageInput === true,
          history: "ephemeral",
        },
      };
    }
    if (prev) {
      if (overrideLevels !== null || prev.capabilities.supportsFast !== resolvedFast) {
        return {
          ...prev,
          capabilities: {
            ...prev.capabilities,
            exactThinkingLevels: overrideLevels ?? prev.capabilities.exactThinkingLevels,
            supportsFast: resolvedFast,
          },
        };
      }
      return prev;
    }
    return {
      id,
      platform,
      capabilities: {
        supportsTools: true,
        supportsStreaming: true,
        exactThinkingLevels: overrideLevels ?? [],
        supportsFast: resolvedFast,
        nativeExecution: false,
        requiresIsolatedHome: false,
        supportsAbort: true,
        supportsImageInput: false,
        history: "ephemeral",
      },
    };
  });
}

export function formatBytesMB(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  if (mb < 0.1) return bytes > 0 ? "< 0.1 MB" : "0 MB";
  return `${mb.toFixed(1)} MB`;
}

export function formatInstallPhaseLabel(phase: InstallProgress["phase"]): string {
  switch (phase) {
    case "downloading": return "正在下载组件…";
    case "verifying": return "正在校验完整性…";
    case "extracting": return "正在安全解压…";
    case "ready": return "安装已完成";
    case "error": return "安装未完成";
  }
}

export function formatCheckedTime(ts: number | null): string {
  if (!ts) return "尚未检测";
  const diff = Date.now() - ts;
  if (diff >= 0 && diff < 45_000) return "刚刚检测";
  return new Date(ts).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
}

export interface AccountBadgeInfo {
  readonly label: string;
  readonly tone: "ok" | "accent" | "warn" | "danger" | "muted";
}

export function formatCliAccountBadge(kind: CliChannelKind, st: CliAccountStatus | undefined): AccountBadgeInfo {
  if (!st) return { label: "待检测", tone: "muted" };
  switch (st.state) {
    case "logging_in":
      return { label: "登录中…", tone: "accent" };
    case "probing":
      return { label: "检测中…", tone: "accent" };
    case "logged_in":
      return { label: `已登录 · ${st.modelCount} 个模型`, tone: "ok" };
    case "logged_out":
      return { label: "未登录", tone: "muted" };
    case "error":
      return { label: "检测异常", tone: "danger" };
    case "unknown":
    default:
      if (kind === "codex" && st.credentialsPresent) {
        return { label: "待检测（本地有历史登录文件，点检测确认）", tone: "warn" };
      }
      return { label: "待检测", tone: "muted" };
  }
}

export function formatCapabilityBadges(cap: {
  readonly supportsImageInput?: boolean;
  readonly exactThinkingLevels?: readonly string[];
  readonly supportsFast?: boolean;
}): readonly { readonly label: string; readonly tone: "accent" | "ok" | "muted" }[] {
  const list: { readonly label: string; readonly tone: "accent" | "ok" | "muted" }[] = [];
  if (cap.supportsImageInput === true) {
    list.push({ label: "看图", tone: "ok" });
  }
  if (cap.exactThinkingLevels && cap.exactThinkingLevels.length > 0) {
    const names = cap.exactThinkingLevels.map(l => formatThinkingLabel(l)).join(" / ");
    list.push({ label: `支持思考（${names}）`, tone: "accent" });
  }
  if (cap.supportsFast === true) {
    list.push({ label: "极速模式", tone: "ok" });
  }
  return list;
}
