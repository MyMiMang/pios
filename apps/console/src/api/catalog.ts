import type {
  ChannelDefinition, ChannelKind, ModelDefinition, ModelPick, ModelReceipt, ModelRef,
  RuntimePlatform, RuntimeView, Usage,
} from "@pios/contracts";

export type UsageWithCache = Usage & {
  readonly cachedInputTokens?: number | null | undefined;
  readonly cacheWriteTokens?: number | null | undefined;
};

export interface ModelOption {
  readonly id: string;
  readonly name: string;
  readonly shortName: string;
  readonly desc: string;
  readonly thinkingLevels: readonly string[];
  readonly defaultThinking: string | null;
  readonly allowDefaultThinking?: boolean;
  readonly supportsFast: boolean;
  readonly supportsImageInput: boolean;
}

export interface ChannelOption {
  readonly id: string;
  readonly name: string;
  readonly note: string;
  readonly kind?: ChannelKind | undefined;
  readonly models: readonly ModelOption[];
}

export const CHANNEL_KIND_LABELS: Readonly<Record<ChannelKind, string>> = {
  openai: "直连 API · OpenAI 标准",
  "openai-responses": "直连 API · Responses",
  "openai-compatible": "直连 API · 自定义兼容",
  anthropic: "直连 API · Anthropic",
  gemini: "直连 API · Gemini",
  antigravity: "反重力 · 官方隔离",
  codex: "Codex · 独立环境",
  "claude-code": "Claude · 独立环境",
  opencode: "OpenCode · 独立环境",
  muse: "Muse Code · 独立环境",
};

export const CHANNEL_KIND_NOTES: Readonly<Record<ChannelKind, string>> = {
  openai: "填写完整接口地址与密钥，适合标准 OpenAI 接口或本地模拟服务",
  "openai-responses": "填写完整的 Responses 请求地址与密钥",
  "openai-compatible": "兼容接口，可选密钥或匿名访问",
  anthropic: "填写完整的 Messages 接口地址与密钥",
  gemini: "接口路径中需包含 {model} 占位符，由系统按模型名自动替换",
  antigravity: "独立官方账号隔离运行，不影响电脑上单独打开的其它软件",
  codex: "独立运行目录与隔离配置，不读取宿主机个人登录",
  "claude-code": "独立隔离目录运行，按需读取项目获准材料",
  opencode: "独立隔离目录运行，受统一安全规则约束",
  muse: "Meta 官方编程代理，已关闭自带高危命令，支持浏览器扫码登录、1M 长上下文与多档思考深度",
};

export const CLI_CHANNEL_KINDS: readonly ChannelKind[] = [
  "antigravity",
  "codex",
  "claude-code",
  "opencode",
  "muse",
];

export const API_CHANNEL_KINDS: readonly ChannelKind[] = [
  "openai",
  "openai-responses",
  "openai-compatible",
  "anthropic",
  "gemini",
];

export type AccountDirectory = Partial<Pick<RuntimeView, "accounts">>;
export type ChannelNames = Pick<RuntimeView, "channels"> & AccountDirectory;

export function accountDisplayName(
  account: { readonly id: string; readonly identity?: string | null },
  liveIdentity?: string | null,
): string {
  return account.identity?.trim() || liveIdentity?.trim() || account.id;
}

export function resolveAccountLabel(
  directory: AccountDirectory | null | undefined,
  channelId: string,
  accountId: string,
): string {
  const found = directory?.accounts?.find(a => a.channel === channelId && a.id === accountId);
  return found ? accountDisplayName(found) : accountId;
}

export function channelName(view: ChannelNames | null | undefined, id: string): string {
  if (!view) return id;
  const name = view.channels.find(c => c.id === id)?.title ?? id;
  const duplicate = view.channels.some(c => c.id !== id && (c.title ?? c.id) === name);
  return duplicate ? name + "（" + id + "）" : name;
}

export function channelTitleProblem(title: string): string | null {
  if (!title.trim()) return "请填写渠道名称。";
  if (title.length > 96) return "渠道名称最多 96 个字，请稍微缩短一点。";
  if (/[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/u.test(title)) return "渠道名称里有看不见的特殊字符，请重新输入。";
  return null;
}

export function isCliChannelKind(kind: ChannelKind): boolean {
  return CLI_CHANNEL_KINDS.includes(kind);
}

export function apiStandardThinkingLevels(kind: ChannelKind): readonly string[] {
  switch (kind) {
    case "anthropic":
      return ["off", "low", "medium", "high", "max"];
    case "gemini":
      return ["off", "minimal", "low", "medium", "high"];
    case "openai":
    case "openai-compatible":
    case "openai-responses":
      return ["off", "low", "medium", "high", "xhigh"];
    default:
      return [];
  }
}

export function channelSupportsFast(kind: ChannelKind): boolean {
  return kind === "openai" || kind === "openai-compatible" || kind === "openai-responses" || kind === "codex";
}

export function detectHostPlatform(): RuntimePlatform {
  if (typeof navigator === "undefined") return "darwin";
  const info = `${navigator.platform ?? ""} ${navigator.userAgent ?? ""}`.toLowerCase();
  if (info.includes("win")) return "win32";
  if (info.includes("mac") || info.includes("darwin")) return "darwin";
  return "linux";
}

const THINKING_LABEL_MAP: Readonly<Record<string, string>> = {
  off: "关闭",
  none: "关闭",
  minimal: "极简",
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "极高",
  max: "最大",
  ultra: "深度",
  persistent: "持久",
};

export interface ThinkingLevelMeta {
  readonly label: string;
  readonly hint: string;
  readonly bars: number;
}

const THINKING_META_MAP: Readonly<Record<string, ThinkingLevelMeta>> = {
  off: { label: "关闭", hint: "直出不思考", bars: 0 },
  none: { label: "关闭", hint: "直出不思考", bars: 0 },
  "关闭": { label: "关闭", hint: "直出不思考", bars: 0 },
  minimal: { label: "极简", hint: "轻快省额度", bars: 1 },
  "极简": { label: "极简", hint: "轻快省额度", bars: 1 },
  low: { label: "低", hint: "常规日常", bars: 2 },
  "低": { label: "低", hint: "常规日常", bars: 2 },
  medium: { label: "中", hint: "均衡稳妥", bars: 3 },
  "中": { label: "中", hint: "均衡稳妥", bars: 3 },
  high: { label: "高", hint: "复杂分析", bars: 4 },
  "高": { label: "高", hint: "复杂分析", bars: 4 },
  xhigh: { label: "极高", hint: "深度推演", bars: 5 },
  "极高": { label: "极高", hint: "深度推演", bars: 5 },
  max: { label: "最大", hint: "极限难题", bars: 5 },
  "最大": { label: "最大", hint: "极限难题", bars: 5 },
  "最高": { label: "最大", hint: "极限难题", bars: 5 },
  ultra: { label: "深度", hint: "超深度推演", bars: 5 },
  "深度": { label: "深度", hint: "超深度推演", bars: 5 },
  persistent: { label: "持久", hint: "持续推演", bars: 5 },
  "持久": { label: "持久", hint: "持续推演", bars: 5 },
};

export function formatThinkingLabel(level: string | null): string {
  if (!level) return "默认";
  return THINKING_LABEL_MAP[level.toLowerCase()] ?? level;
}

export function getThinkingMeta(level: string): ThinkingLevelMeta {
  const key = level.trim().toLowerCase();
  const hit = THINKING_META_MAP[key] ?? THINKING_META_MAP[level.trim()];
  if (hit) return hit;
  return { label: formatThinkingLabel(level), hint: "推理档位", bars: 3 };
}

export function resolveChannelFilterGroup(channel: Pick<ChannelOption, "id" | "kind" | "name">): "api" | "antigravity" | "claude-code" | "codex" | "opencode" | "muse" {
  if (channel.kind === "antigravity" || channel.id === "antigravity") return "antigravity";
  if (channel.kind === "claude-code" || channel.id === "claude-code" || channel.id === "claude") return "claude-code";
  if (channel.kind === "codex" || channel.id === "codex") return "codex";
  if (channel.kind === "opencode" || channel.id === "opencode") return "opencode";
  if (channel.kind === "muse" || channel.id === "muse") return "muse";
  return "api";
}

export function formatChannelShortBadge(channel: Pick<ChannelOption, "id" | "kind" | "name">): string {
  const group = resolveChannelFilterGroup(channel);
  if (group === "antigravity") return "AGY";
  if (group === "claude-code") return "CC";
  if (group === "codex") return "Codex";
  if (group === "opencode") return "OC";
  if (group === "muse") return "MU";
  return "API";
}

export const CHANNEL_CATALOG: readonly ChannelOption[] = [
  {
    id: "api", name: "直连 API", note: "使用已填好的自有接口连接",
    models: [
      { id: "claude-opus-4-6", name: "Claude Opus 4.6", shortName: "Claude Opus 4.6", desc: "统筹思路清晰、写长方案和把关最稳", thinkingLevels: ["低", "中", "高", "极高"], defaultThinking: "高", supportsFast: true, supportsImageInput: true },
      { id: "gpt-5-4", name: "GPT-5.4", shortName: "GPT-5.4", desc: "看表格、核对排期和找漏项特别快", thinkingLevels: ["低", "中", "高", "极高"], defaultThinking: "高", supportsFast: true, supportsImageInput: true },
      { id: "gemini-2-5-pro", name: "Gemini 2.5 Pro", shortName: "Gemini 2.5 Pro", desc: "适合一次看很多份长文档", thinkingLevels: ["低", "中", "高"], defaultThinking: "中", supportsFast: false, supportsImageInput: true },
    ],
  },
  {
    id: "antigravity", name: "反重力", note: "独立官方账号隔离运行，不影响电脑上其它软件",
    models: [
      { id: "gemini-4-neon", name: "Gemini 4 Neon", shortName: "Gemini 4 Neon", desc: "反应快、适合策划方案和看网页", thinkingLevels: ["低", "中", "高", "极高"], defaultThinking: "极高", supportsFast: true, supportsImageInput: true },
      { id: "claude-sonnet-4-6", name: "Claude Sonnet 4.6", shortName: "Claude Sonnet 4.6", desc: "速度与中文表达都很均衡", thinkingLevels: ["低", "中", "高"], defaultThinking: "高", supportsFast: false, supportsImageInput: true },
    ],
  },
  {
    id: "codex", name: "Codex", note: "独立登录环境，每次任务单独隔离",
    models: [
      { id: "gpt-5-4-codex", name: "GPT-5.4 Codex", shortName: "GPT-5.4 Codex", desc: "擅长整理复杂表格与数据对比", thinkingLevels: ["中", "高", "极高", "深度"], defaultThinking: "高", supportsFast: true, supportsImageInput: true },
    ],
  },
  {
    id: "claude", name: "Claude", note: "独立私密环境，按需读取项目文件",
    models: [
      { id: "claude-opus-local", name: "Claude · Opus 4.6", shortName: "Claude Opus 4.6", desc: "严谨复核、挑毛病和精修文字很拿手", thinkingLevels: ["低", "中", "高"], defaultThinking: "高", supportsFast: false, supportsImageInput: true },
    ],
  },
  {
    id: "opencode", name: "OpenCode", note: "已关闭自带高危命令，只在安全范围内干活",
    models: [
      { id: "deepseek-r2", name: "OpenCode · DeepSeek R2", shortName: "DeepSeek R2", desc: "清爽好用的中文分析与资料整理", thinkingLevels: ["中", "高"], defaultThinking: "高", supportsFast: false, supportsImageInput: false },
    ],
  },
  {
    id: "muse", name: "Muse Code", note: "Meta 官方编程代理，已关闭自带高危命令，支持浏览器扫码登录、1M 长上下文与多档思考深度", kind: "muse",
    models: [
      { id: "muse-wonder-1.0", name: "Muse Wonder 1.0", shortName: "Muse Wonder 1.0", desc: "Meta 官方 1M 长上下文深度推理与代码分析", thinkingLevels: ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"], defaultThinking: "medium", supportsFast: false, supportsImageInput: true },
      { id: "muse-spark-1.2", name: "Muse Spark 1.2", shortName: "Muse Spark 1.2", desc: "反应快、兼顾看图与日常高效推进", thinkingLevels: ["none", "minimal", "low", "medium", "high", "xhigh", "max"], defaultThinking: "medium", supportsFast: false, supportsImageInput: true },
    ],
  },
];

export function deriveExecutiveModelCatalog(
  runtimeView: RuntimeView,
  allowedModels: readonly ModelRef[],
  platform: RuntimePlatform = detectHostPlatform(),
): readonly ChannelOption[] {
  const allowedSet = new Set(allowedModels.map(m => `${m.provider}\0${m.model}`));
  const activeChannels = new Set(runtimeView.accounts.filter(a => a.active).map(a => a.channel));
  const result: ChannelOption[] = [];

  for (const ch of runtimeView.channels) {
    const cli = isCliChannelKind(ch.kind);
    const modelsForPlatform = ch.models.filter(m => m.platform === platform);
    const pool = modelsForPlatform.length > 0 ? modelsForPlatform : ch.models;
    const matched = pool
      .filter(m => allowedSet.has(`${ch.id}\0${m.id}`))
      .map<ModelOption>(m => {
        const explicit = m.capabilities.exactThinkingLevels;
        const thinkingLevels = cli
          ? explicit
          : (explicit.length > 0 ? explicit : apiStandardThinkingLevels(ch.kind));
        return {
          id: m.id,
          name: m.id,
          shortName: m.id,
          desc: activeChannels.has(ch.id)
            ? `${CHANNEL_KIND_LABELS[ch.kind]} · 账号已就绪`
            : `${CHANNEL_KIND_LABELS[ch.kind]} · 需先在设置里启用账号`,
          thinkingLevels,
          defaultThinking: cli
            ? (m.defaultReasoningEffort && explicit.includes(m.defaultReasoningEffort) ? m.defaultReasoningEffort : (explicit[0] ?? null))
            : null,
          allowDefaultThinking: !cli,
          supportsFast: m.capabilities.supportsFast,
          supportsImageInput: Boolean(m.capabilities.supportsImageInput),
        };
      });
    if (matched.length > 0) {
      result.push({
        id: ch.id,
        name: channelName(runtimeView, ch.id),
        note: CHANNEL_KIND_NOTES[ch.kind],
        kind: ch.kind,
        models: matched,
      });
    }
  }
  return result;
}

export function findCatalogModel(
  channels: readonly ChannelOption[],
  provider: string,
  modelId: string,
): { readonly channel: ChannelOption; readonly model: ModelOption } {
  const channel = channels.find(item => item.id === provider);
  if (channel) {
    const model = channel.models.find(item => item.id === modelId);
    if (model) return { channel, model };
  }
  const fallback: ModelOption = {
    id: modelId,
    name: modelId,
    shortName: modelId,
    desc: "已配置模型",
    thinkingLevels: [],
    defaultThinking: null,
    supportsFast: false,
    supportsImageInput: false,
  };
  return {
    channel: channel ?? { id: provider, name: provider, note: "当前渠道", models: [fallback] },
    model: fallback,
  };
}

export function findChannelModel(provider: string, modelId: string): {
  readonly channel: ChannelOption;
  readonly model: ModelOption;
} {
  return findCatalogModel(CHANNEL_CATALOG, provider, modelId);
}

export function formatModelDisplay(pick: ModelPick, channels: readonly ChannelOption[] = CHANNEL_CATALOG): string {
  return findCatalogModel(channels, pick.provider, pick.model).model.name;
}

export function formatFullModelDisplay(pick: ModelPick, channels: readonly ChannelOption[] = CHANNEL_CATALOG): string {
  const { channel, model } = findCatalogModel(channels, pick.provider, pick.model);
  return `${channel.name} · ${model.shortName}`;
}

export function formatModelWithThinking(pick: ModelPick, channels: readonly ChannelOption[] = CHANNEL_CATALOG): string {
  const { model } = findCatalogModel(channels, pick.provider, pick.model);
  return pick.thinking ? `${model.shortName}（${formatThinkingLabel(pick.thinking)}思考）` : model.shortName;
}

export type ReceiptFastTone = "ok" | "warn" | "muted";

export interface ReceiptSummary {
  readonly selectedLabel: string;
  readonly sentLabel: string;
  readonly reportedLabel: string;
  readonly fastLabel: string;
  readonly fastTone: ReceiptFastTone;
  readonly usageLabel: string;
  readonly cacheHitLabel: string | null;
  readonly hasCacheDetails: boolean;
  readonly callsLabel: string;
  readonly accountLabel: string | null;
  readonly failoverLabel: string | null;
}

function validTokenCount(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.round(value) : null;
}

function formatTokenCount(count: number): string {
  return count.toLocaleString("en-US");
}

export function formatCacheHitBadge(usage: UsageWithCache): string | null {
  const inTok = validTokenCount(usage.inputTokens);
  const cachedTok = validTokenCount(usage.cachedInputTokens);
  if (inTok === null || inTok <= 0 || cachedTok === null || cachedTok <= 0) return null;
  const pct = Math.min(100, Math.round((cachedTok / inTok) * 100));
  return `缓存命中 ${pct}%`;
}

export function formatUsageSummary(usage: UsageWithCache): string {
  const inTok = validTokenCount(usage.inputTokens);
  const outTok = validTokenCount(usage.outputTokens);
  const cachedTok = validTokenCount(usage.cachedInputTokens);
  const cacheWriteTok = validTokenCount(usage.cacheWriteTokens);

  if (inTok === null && outTok === null) {
    return "用量未知";
  }

  let inPart = "输入未知";
  if (inTok !== null) {
    const extras: string[] = [];
    if (inTok > 0 && cachedTok !== null) {
      if (cachedTok > 0) {
        const pct = Math.min(100, Math.round((cachedTok / inTok) * 100));
        extras.push(`缓存命中 ${formatTokenCount(cachedTok)} · ${pct}%`);
      } else {
        extras.push("未命中缓存");
      }
    }
    if (cacheWriteTok !== null && cacheWriteTok > 0) {
      extras.push(`写入缓存 ${formatTokenCount(cacheWriteTok)}`);
    }
    inPart = extras.length > 0
      ? `输入 ${formatTokenCount(inTok)}（${extras.join("，")}）`
      : `输入 ${formatTokenCount(inTok)}`;
  }

  const outPart = outTok !== null ? `输出 ${formatTokenCount(outTok)}` : "输出未知";
  return `${inPart} / ${outPart}`;
}

export function formatModelReceiptSummary(receipt: ModelReceipt, directory?: ChannelNames | null): ReceiptSummary {
  const { selected, sent, providerReportedModel, fast, accountId, failoverFrom } = receipt.route;
  const formatPick = (p: ModelPick) => {
    const think = p.thinking ? ` · ${formatThinkingLabel(p.thinking)}思考` : "";
    return `${channelName(directory, p.provider)} / ${p.model}${think}`;
  };
  let fastLabel: string;
  let fastTone: ReceiptFastTone;
  if (fast.observed === "fast") {
    fastLabel = fast.requested && fast.dispatched ? "加速已生效" : "服务按加速返回";
    fastTone = "ok";
  } else if (fast.requested && !fast.dispatched) {
    fastLabel = "已请求加速（未下发加速参数）";
    fastTone = "warn";
  } else if (fast.requested && fast.dispatched && fast.observed === "standard") {
    fastLabel = "已下发加速，但服务按标准速度返回";
    fastTone = "warn";
  } else if (fast.requested && fast.dispatched && fast.observed === "unconfirmed") {
    fastLabel = "已下发加速，服务未回显确认";
    fastTone = "warn";
  } else if (!fast.requested && fast.observed === "standard") {
    fastLabel = "标准速度";
    fastTone = "muted";
  } else {
    fastLabel = "速度未回显确认";
    fastTone = "muted";
  }

  const usage: UsageWithCache = receipt.usage;
  const usageLabel = formatUsageSummary(usage);
  const cacheHitLabel = formatCacheHitBadge(usage);
  const hasCacheDetails = validTokenCount(usage.cachedInputTokens) !== null
    || (validTokenCount(usage.cacheWriteTokens) ?? 0) > 0;

  const cleanAccount = typeof accountId === "string" && accountId.trim() ? accountId.trim() : null;
  const resolvedAccount = cleanAccount ? resolveAccountLabel(directory, selected.provider, cleanAccount) : null;
  const hops = Array.isArray(failoverFrom)
    ? failoverFrom.map(h => h.trim()).filter(Boolean).map(h => resolveAccountLabel(directory, selected.provider, h))
    : [];
  const failoverLabel = resolvedAccount && hops.length > 0
    ? `从 ${[...hops, resolvedAccount].join(" → ")} 自动切换，最终使用 ${resolvedAccount}`
    : null;

  return {
    selectedLabel: formatPick(selected),
    sentLabel: formatPick(sent),
    reportedLabel: providerReportedModel ?? "服务未回显确认",
    fastLabel,
    fastTone,
    usageLabel,
    cacheHitLabel,
    hasCacheDetails,
    callsLabel: `${receipt.calls} 次请求`,
    accountLabel: resolvedAccount,
    failoverLabel,
  };
}

export const formatReceiptSummary = formatModelReceiptSummary;

export function buildChannelDefinition(params: {
  readonly id: string;
  readonly kind: ChannelKind;
  readonly endpoint?: string | undefined;
  readonly modelIds: readonly string[];
  readonly thinkingLevels: readonly string[];
  readonly supportsFast: boolean;
  readonly platform?: RuntimePlatform | undefined;
}): ChannelDefinition {
  const platform = params.platform ?? detectHostPlatform();
  const cli = isCliChannelKind(params.kind);
  const fastOk = params.supportsFast && channelSupportsFast(params.kind);
  const cleanLevels = params.thinkingLevels
    .map(s => s.trim())
    .filter(Boolean)
    .filter((v, idx, arr) => arr.indexOf(v) === idx);

  const models: ModelDefinition[] = params.modelIds
    .map(m => m.trim())
    .filter(Boolean)
    .filter((v, idx, arr) => arr.indexOf(v) === idx)
    .map(id => {
      const capabilities = {
        supportsTools: true,
        supportsStreaming: true,
        exactThinkingLevels: params.kind === "antigravity"
          ? cleanLevels.filter(l => ["low", "medium", "high", "xhigh", "max"].includes(l))
          : cleanLevels,
        supportsFast: fastOk,
        nativeExecution: false,
        requiresIsolatedHome: cli,
        supportsAbort: true,
        supportsImageInput: false,
        history: "ephemeral" as const,
      };
      if (params.kind === "antigravity" && capabilities.exactThinkingLevels.length > 0) {
        const variants: Record<string, string> = {};
        for (const lvl of capabilities.exactThinkingLevels) {
          variants[lvl] = `${id}-${lvl}`;
        }
        return { id, platform, capabilities, family: { base: id, variants } };
      }
      return { id, platform, capabilities };
    });

  if (cli) {
    return { id: params.id.trim(), kind: params.kind, models };
  }
  return {
    id: params.id.trim(),
    kind: params.kind,
    endpoint: (params.endpoint ?? "").trim(),
    models,
  };
}
