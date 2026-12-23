import type {
  ApiDiscoveryInput, ChannelDefinition, ChannelTestResult, CliAccountQuota, CliAccountStatus, CliChannelKind,
  CliChannelStatus, CliStatus, DiscoveredModel, Id, ModelDefinition, ModelPick, ModelReceipt,
  RuntimeView, SettingsChange,
} from "@pios/contracts";
import { channelTitleProblem, detectHostPlatform, isCliChannelKind } from "./catalog.ts";
import { applyDemoChannelUpdate } from "./demo-channel-update.ts";
import { buildDemoAccountQuotas } from "./demo-quota.ts";
import { ConsoleApiError } from "./ipc-errors.ts";
import { normalizeEndpointPreview } from "./model-presets.ts";

function makeModel(
  id: string,
  opts: {
    readonly thinking?: readonly string[];
    readonly fast?: boolean;
    readonly image?: boolean;
    readonly isolated?: boolean;
    readonly family?: ModelDefinition["family"];
  } = {},
): ModelDefinition {
  const base: ModelDefinition = {
    id,
    platform: detectHostPlatform(),
    capabilities: {
      supportsTools: true,
      supportsStreaming: true,
      exactThinkingLevels: opts.thinking ?? [],
      supportsFast: opts.fast ?? false,
      nativeExecution: false,
      requiresIsolatedHome: opts.isolated ?? false,
      supportsAbort: true,
      supportsImageInput: opts.image ?? false,
      history: "ephemeral",
    },
  };
  return opts.family ? { ...base, family: opts.family } : base;
}

export function demoModelsForCliKind(kind: CliChannelKind): readonly ModelDefinition[] {
  if (kind === "antigravity") {
    return [
      makeModel("gemini-4-neon", {
        thinking: ["low", "medium", "high", "xhigh", "max"],
        image: true,
        isolated: true,
        family: {
          base: "gemini-4-neon",
          variants: {
            low: "gemini-4-neon-low",
            medium: "gemini-4-neon-medium",
            high: "gemini-4-neon-high",
            xhigh: "gemini-4-neon-xhigh",
            max: "gemini-4-neon-max",
          },
        },
      }),
      makeModel("claude-sonnet-4-6", {
        thinking: ["low", "medium", "high"],
        image: true,
        isolated: true,
      }),
    ];
  }
  if (kind === "codex") {
    return [
      makeModel("gpt-5-4-codex", {
        thinking: ["low", "medium", "high", "xhigh"],
        fast: true,
        image: true,
        isolated: true,
      }),
      makeModel("gpt-5-4-mini", {
        thinking: ["low", "medium"],
        fast: true,
        isolated: true,
      }),
    ];
  }
  if (kind === "claude-code") {
    return [
      makeModel("sonnet[1m]", { thinking: ["medium", "high"], image: true, isolated: true }),
      makeModel("opus[1m]", { thinking: ["low", "medium", "high"], image: true, isolated: true }),
      makeModel("haiku", { thinking: [], image: true, isolated: true }),
    ];
  }
  return [
    makeModel("deepseek-r2", { thinking: ["medium", "high"], isolated: true }),
    makeModel("qwen-3-coder", { thinking: [], isolated: true }),
  ];
}

export function demoQuotaForCli(kind: CliChannelKind): CliAccountQuota | null {
  const now = Date.now();
  const in3h = new Date(now + 3 * 3_600_000).toISOString();
  const in5d = new Date(now + 5 * 86_400_000).toISOString();
  if (kind === "antigravity") {
    return {
      tier: "Google AI Ultra",
      fetchedAt: now,
      groups: [
        {
          name: "Gemini Models",
          buckets: [
            { id: "gem-5h", window: "5h", label: "5h", remainingPercent: 91, resetAt: in3h },
            { id: "gem-wk", window: "weekly", label: "Weekly", remainingPercent: 76, resetAt: in5d },
          ],
        },
        {
          name: "Claude and GPT models",
          buckets: [
            { id: "cg-5h", window: "5h", label: "5h", remainingPercent: 64, resetAt: in3h },
            { id: "cg-wk", window: "weekly", label: "Weekly", remainingPercent: 42, resetAt: in5d },
          ],
        },
      ],
    };
  }
  if (kind === "codex") {
    return {
      tier: "ChatGPT Plus",
      fetchedAt: now,
      groups: [
        {
          name: "Codex",
          buckets: [
            { id: "cx-5h", window: "5h", label: "5h", remainingPercent: 82, resetAt: in3h },
            { id: "cx-wk", window: "weekly", label: "Weekly", remainingPercent: 38, resetAt: in5d },
          ],
        },
      ],
    };
  }
  return null;
}

export function createDefaultDemoRuntime(): { readonly runtimeView: RuntimeView; readonly cliStatus: CliStatus } {
  const now = Date.now() - 120_000;
  const agyModels = demoModelsForCliKind("antigravity");
  const codexModels = demoModelsForCliKind("codex");
  const claudeModels = demoModelsForCliKind("claude-code");
  const opencodeModels = demoModelsForCliKind("opencode");

  const nowMs = Date.now();
  const seeds = buildDemoAccountQuotas(nowMs);
  const seed = (key: string) => seeds[key]!;
  const runtimeView: RuntimeView = {
    revision: 8,
    failover: {
      api: true,
      deepseek: true,
      antigravity: true,
      codex: true,
      claude: true,
      opencode: false,
    },
    proxies: [
      { id: "sg-node", url: "http://127.0.0.1:7890" },
      { id: "jp-node", url: "http://127.0.0.1:7891" },
    ],
    channels: [
      {
        id: "api",
        kind: "openai",
        endpoint: "https://api.openai.com/v1/chat/completions",
        models: [
          makeModel("claude-opus-4-6", { thinking: ["low", "medium", "high", "xhigh"], fast: true, image: true }),
          makeModel("gpt-5-4", { thinking: ["low", "medium", "high", "xhigh"], fast: true, image: true }),
          makeModel("gemini-2-5-pro", { thinking: ["low", "medium", "high"], image: true }),
        ],
      },
      {
        id: "deepseek",
        kind: "openai-compatible",
        endpoint: "https://api.deepseek.com/v1/chat/completions",
        models: [
          makeModel("deepseek-chat", { thinking: [], fast: false }),
          makeModel("deepseek-reasoner", { thinking: ["medium", "high"], fast: false }),
        ],
      },
      { id: "antigravity", kind: "antigravity", models: agyModels },
      { id: "codex", kind: "codex", models: codexModels },
      { id: "claude", kind: "claude-code", models: claudeModels },
      { id: "opencode", kind: "opencode", models: opencodeModels },
    ],
    accounts: [
      {
        channel: "api", id: "main", auth: "api_key", proxyId: "sg-node",
        active: true, generation: 1, configured: true, profileRef: "demo-api-main",
        cooldownUntil: null, cooldownReason: null, ...seed("api:main"),
      },
      {
        channel: "api", id: "backup-key", auth: "api_key", proxyId: "jp-node",
        active: false, generation: 1, configured: true, profileRef: "demo-api-backup",
        cooldownUntil: nowMs + 255_000, cooldownReason: "rate_limited", ...seed("api:backup-key"),
      },
      {
        channel: "deepseek", id: "main", auth: "api_key", proxyId: null,
        active: true, generation: 1, configured: true, profileRef: "demo-ds-main",
        cooldownUntil: null, cooldownReason: null, ...seed("deepseek:main"),
      },
      {
        channel: "antigravity", id: "work-main", auth: "google_official", proxyId: "jp-node",
        active: true, generation: 2, configured: true, profileRef: "demo-agy-1",
        cooldownUntil: null, cooldownReason: null, ...seed("antigravity:work-main"),
      },
      {
        channel: "antigravity", id: "backup-sg", auth: "google_official", proxyId: "sg-node",
        active: false, generation: 2, configured: true, profileRef: "demo-agy-2",
        cooldownUntil: nowMs + 1_080_000, cooldownReason: "quota_exhausted", ...seed("antigravity:backup-sg"),
      },
      {
        channel: "codex", id: "main", auth: "managed", proxyId: "sg-node",
        active: true, generation: 1, configured: true, profileRef: "demo-codex-1",
        cooldownUntil: null, cooldownReason: null, ...seed("codex:main"),
      },
      {
        channel: "codex", id: "backup-pro", auth: "managed", proxyId: "jp-node",
        active: false, generation: 1, configured: true, profileRef: "demo-codex-2",
        cooldownUntil: null, cooldownReason: null, ...seed("codex:backup-pro"),
      },
      {
        channel: "claude", id: "main", auth: "managed", proxyId: null,
        active: true, generation: 1, configured: true, profileRef: "demo-claude-1",
        cooldownUntil: null, cooldownReason: null, ...seed("claude:main"),
      },
      {
        channel: "claude", id: "backup", auth: "managed", proxyId: null,
        active: false, generation: 1, configured: false, profileRef: "demo-claude-2",
        cooldownUntil: null, cooldownReason: null, ...seed("claude:backup"),
      },
      {
        channel: "opencode", id: "main", auth: "managed", proxyId: null,
        active: true, generation: 1, configured: true, profileRef: "demo-opencode-1",
        cooldownUntil: null, cooldownReason: null, ...seed("opencode:main"),
      },
    ],
  };

  const cliStatus: CliStatus = {
    antigravity: {
      installed: true, version: "1.5.4", availableVersion: "1.5.4",
      operation: null, channel: null, accountId: null, progress: null, error: null,
      accounts: {
        "antigravity:work-main": {
          loggedIn: true, state: "logged_in", lastCheckedAt: now,
          modelCount: agyModels.length, error: null, models: agyModels,
          identity: "demo-google@example.com", quota: demoQuotaForCli("antigravity"),
          quotaState: "available", quotaSource: "active_probe", unifiedQuota: seed("antigravity:work-main").quota,
        },
        "antigravity:backup-sg": {
          loggedIn: true, state: "logged_in", lastCheckedAt: now - 300_000,
          modelCount: agyModels.length, error: null, models: agyModels,
          identity: "demo-backup@example.com", quota: null,
          quotaState: "exhausted", quotaReason: seed("antigravity:backup-sg").quota.reason,
          quotaSource: "active_probe", unifiedQuota: seed("antigravity:backup-sg").quota,
        },
      },
    },
    codex: {
      installed: true, version: "0.167.0", availableVersion: "0.167.0",
      operation: null, channel: null, accountId: null, progress: null, error: null,
      accounts: {
        "codex:main": {
          loggedIn: true, state: "logged_in", lastCheckedAt: now,
          modelCount: codexModels.length, error: null, credentialsPresent: true, models: codexModels,
          identity: "demo-openai@example.com", quota: null,
          quotaState: "probe_failed", quotaReason: seed("codex:main").quota.reason,
          quotaSource: "active_probe", unifiedQuota: seed("codex:main").quota,
        },
        "codex:backup-pro": {
          loggedIn: true, state: "logged_in", lastCheckedAt: now - 180_000,
          modelCount: codexModels.length, error: null, credentialsPresent: true, models: codexModels,
          identity: "demo-pro@example.com", quota: demoQuotaForCli("codex"),
          quotaState: "available", quotaSource: "cache", unifiedQuota: seed("codex:backup-pro").quota,
        },
      },
    },
    "claude-code": {
      installed: true, version: "2.1.322", availableVersion: "2.1.322",
      operation: null, channel: null, accountId: null, progress: null, error: null,
      accounts: {
        "claude:main": {
          loggedIn: true, state: "logged_in", lastCheckedAt: now,
          modelCount: claudeModels.length, error: null, models: claudeModels,
          identity: "demo-claude@example.com", quotaState: "unchecked",
          quotaReason: seed("claude:main").quota.reason, quotaSource: "cache", unifiedQuota: seed("claude:main").quota,
        },
        "claude:backup": {
          loggedIn: false, state: "logged_out", lastCheckedAt: null,
          modelCount: 0, error: null, models: [],
          quotaState: "logged_out", quotaReason: seed("claude:backup").quota.reason,
          quotaSource: "cache", unifiedQuota: seed("claude:backup").quota,
        },
      },
    },
    opencode: {
      installed: true, version: "1.19.5", availableVersion: "1.19.5",
      operation: null, channel: null, accountId: null, progress: null, error: null,
      accounts: {
        "opencode:main": {
          loggedIn: true, state: "logged_in", lastCheckedAt: now,
          modelCount: opencodeModels.length, error: null, models: opencodeModels,
          identity: "demo-opencode@example.com", quotaState: "unsupported",
          quotaReason: seed("opencode:main").quota.reason, quotaSource: "active_probe",
          unifiedQuota: seed("opencode:main").quota,
        },
      },
    },
  };

  return { runtimeView, cliStatus };
}

export function createOnboardingDemoRuntime(): { readonly runtimeView: RuntimeView; readonly cliStatus: CliStatus } {
  const runtimeView: RuntimeView = {
    revision: 1,
    failover: {},
    proxies: [{ id: "sg-node", url: "http://127.0.0.1:7890" }],
    channels: [],
    accounts: [],
  };
  const cliStatus: CliStatus = {
    antigravity: {
      installed: true, version: "1.5.4", availableVersion: "1.5.4",
      operation: null, channel: null, accountId: null, progress: null, error: null, accounts: {},
    },
    codex: {
      installed: true, version: "0.167.0", availableVersion: "0.167.0",
      operation: null, channel: null, accountId: null, progress: null, error: null, accounts: {},
    },
    "claude-code": {
      installed: false, version: null, availableVersion: "2.1.322",
      operation: null, channel: null, accountId: null, progress: null, error: null, accounts: {},
    },
    opencode: {
      installed: false, version: null, availableVersion: "1.19.5",
      operation: null, channel: null, accountId: null, progress: null, error: null, accounts: {},
    },
  };
  return { runtimeView, cliStatus };
}

function demoDiscoveredCatalog(input: ApiDiscoveryInput): readonly DiscoveredModel[] {
  const lower = input.endpoint.toLowerCase();
  if (input.channelKind === "anthropic" || lower.includes("anthropic")) {
    return [
      { id: "claude-opus-4-6", displayName: "Claude Opus 4.6", supportsImageInput: true, exactThinkingLevels: ["low", "medium", "high"] },
      { id: "claude-sonnet-4-6", displayName: "Claude Sonnet 4.6", supportsImageInput: true, exactThinkingLevels: ["low", "medium", "high"] },
      { id: "claude-haiku-4-5", displayName: "Claude Haiku 4.5", supportsImageInput: true },
    ];
  }
  if (input.channelKind === "gemini" || lower.includes("generativelanguage")) {
    return [
      { id: "gemini-2.5-pro", displayName: "Gemini 2.5 Pro", supportsImageInput: true, exactThinkingLevels: ["low", "medium", "high"] },
      { id: "gemini-2.5-flash", displayName: "Gemini 2.5 Flash", supportsImageInput: true },
    ];
  }
  if (lower.includes("deepseek")) {
    return [
      { id: "deepseek-chat", displayName: "DeepSeek V3 对话" },
      { id: "deepseek-reasoner", displayName: "DeepSeek R1 推理", exactThinkingLevels: ["medium", "high"] },
    ];
  }
  if (lower.includes("11434")) {
    return [
      { id: "qwen3:32b", displayName: "Qwen3 32B 本地版", exactThinkingLevels: ["low", "high"] },
      { id: "llama3.3:70b", displayName: "Llama 3.3 70B" },
      { id: "gemma3:27b", displayName: "Gemma 3 27B", supportsImageInput: true },
    ];
  }
  if (lower.includes("siliconflow")) {
    return [
      { id: "deepseek-ai/DeepSeek-V3", displayName: "DeepSeek V3" },
      { id: "deepseek-ai/DeepSeek-R1", displayName: "DeepSeek R1", exactThinkingLevels: ["medium", "high"] },
      { id: "Qwen/Qwen2.5-VL-72B-Instruct", displayName: "Qwen 2.5 VL 72B", supportsImageInput: true },
    ];
  }
  if (lower.includes("openrouter")) {
    return [
      { id: "anthropic/claude-opus-4.6", displayName: "Claude Opus 4.6", supportsImageInput: true, exactThinkingLevels: ["low", "medium", "high"] },
      { id: "openai/gpt-5.4", displayName: "GPT-5.4", supportsImageInput: true, exactThinkingLevels: ["low", "medium", "high", "xhigh"], supportsFast: true },
      { id: "google/gemini-2.5-pro", displayName: "Gemini 2.5 Pro", supportsImageInput: true },
    ];
  }
  return [
    { id: "gpt-5.4", displayName: "GPT-5.4", supportsImageInput: true, exactThinkingLevels: ["low", "medium", "high", "xhigh"], supportsFast: true },
    { id: "gpt-5.4-mini", displayName: "GPT-5.4 Mini", supportsImageInput: true, supportsFast: true },
    { id: "o3-pro", displayName: "o3 Pro", exactThinkingLevels: ["medium", "high", "xhigh"] },
    { id: "gpt-4.1", displayName: "GPT-4.1", supportsImageInput: true },
  ];
}

export function simulateDemoDiscover(input: ApiDiscoveryInput) {
  const resolvedEndpoint = normalizeEndpointPreview(input.channelKind, input.endpoint);
  if (!resolvedEndpoint) throw new ConsoleApiError("bad_request", "api_discovery");
  if (input.secret === "bad-key") throw new ConsoleApiError("unauthorized", "api_discovery");
  if (input.endpoint.includes("proxy-fail")) throw new ConsoleApiError("proxy_unavailable", "api_discovery");
  const models = demoDiscoveredCatalog(input);
  const modelsUrl = resolvedEndpoint.replace(/\/(?:chat\/completions|responses|messages|models\/\{model\}[^/]*)$/, "/models");
  return { resolvedEndpoint, modelsUrl, models };
}

export function simulateDemoTest(input: ApiDiscoveryInput & { readonly modelId?: string }): ChannelTestResult {
  const found = simulateDemoDiscover(input);
  if (input.modelId && !found.models.some(m => m.id === input.modelId)) {
    throw new ConsoleApiError("model_unavailable", "api_test");
  }
  return { ok: true, latencyMs: 142, modelCount: found.models.length, resolvedEndpoint: found.resolvedEndpoint };
}

export function applyDemoSettingsChange(
  rv: RuntimeView,
  cli: CliStatus,
  change: SettingsChange,
  inUseChannels: ReadonlySet<string>,
  inUseModelKeys: ReadonlySet<string> = new Set<string>(),
): { readonly runtimeView: RuntimeView; readonly cliStatus: CliStatus } {
  const rev = rv.revision + 1;
  switch (change.kind) {
    case "proxy.put": {
      const exists = rv.proxies.some(p => p.id === change.proxy.id);
      const proxies = exists
        ? rv.proxies.map(p => (p.id === change.proxy.id ? change.proxy : p))
        : [...rv.proxies, change.proxy];
      return { runtimeView: { ...rv, revision: rev, proxies }, cliStatus: cli };
    }
    case "proxy.remove": {
      if (rv.accounts.some(a => a.proxyId === change.proxyId)) {
        throw new ConsoleApiError("conflict", "runtime_settings");
      }
      return {
        runtimeView: { ...rv, revision: rev, proxies: rv.proxies.filter(p => p.id !== change.proxyId) },
        cliStatus: cli,
      };
    }
    case "channel.failover.set": {
      if (!rv.channels.some(c => c.id === change.channel)) {
        throw new ConsoleApiError("not_found", "runtime_settings");
      }
      let accounts = rv.accounts;
      if (change.order) {
        const chAccs = rv.accounts.filter(a => a.channel === change.channel);
        const byId = new Map(chAccs.map(a => [a.id, a]));
        if (change.order.length !== chAccs.length || new Set(change.order).size !== chAccs.length
          || change.order.some(id => !byId.has(id))) {
          throw new ConsoleApiError("bad_request", "runtime_settings");
        }
        const ordered = change.order.map(id => byId.get(id)!);
        let cursor = 0;
        accounts = rv.accounts.map(a => (a.channel === change.channel ? ordered[cursor++]! : a));
      }
      return {
        runtimeView: {
          ...rv,
          revision: rev,
          failover: { ...rv.failover, [change.channel]: change.autoFailover },
          accounts,
        },
        cliStatus: cli,
      };
    }
    case "channel.put": {
      const old = rv.channels.find(c => c.id === change.channel.id);
      const title = change.channel.title ?? old?.title;
      if (title !== undefined && channelTitleProblem(title)) throw new ConsoleApiError("bad_request");
      const next = { ...change.channel, ...(title !== undefined ? { title: title.trim() } : {}) };
      const channels: readonly ChannelDefinition[] = old
        ? rv.channels.map(c => (c.id === old.id ? next : c))
        : [...rv.channels, next];
      return { runtimeView: { ...rv, revision: rev, channels }, cliStatus: cli };
    }
    case "channel.update":
      return { runtimeView: applyDemoChannelUpdate(rv, change, inUseModelKeys), cliStatus: cli };
    case "channel.remove": {
      if (inUseChannels.has(change.channelId)) {
        throw new ConsoleApiError("conflict", "channel_remove");
      }
      const removed = rv.channels.find(c => c.id === change.channelId);
      const nextCli: Record<CliChannelKind, CliChannelStatus> = { ...cli };
      if (removed && isCliChannelKind(removed.kind)) {
        const k = removed.kind as CliChannelKind;
        const filtered: Record<string, CliAccountStatus> = {};
        for (const [ak, av] of Object.entries(nextCli[k].accounts)) {
          if (!ak.startsWith(`${change.channelId}:`)) filtered[ak] = av;
        }
        nextCli[k] = { ...nextCli[k], accounts: filtered };
      }
      const nextFailover = { ...rv.failover };
      delete nextFailover[change.channelId];
      return {
        runtimeView: {
          ...rv,
          revision: rev,
          failover: nextFailover,
          channels: rv.channels.filter(c => c.id !== change.channelId),
          accounts: rv.accounts.filter(a => a.channel !== change.channelId),
        },
        cliStatus: nextCli,
      };
    }
    case "account.put": {
      const acc = change.account;
      const ch = rv.channels.find(c => c.id === acc.channel);
      if (!ch) throw new ConsoleApiError("not_found", "runtime_settings");
      const hasAny = rv.accounts.some(a => a.channel === acc.channel);
      const existing = rv.accounts.find(a => a.channel === acc.channel && a.id === acc.id);
      const nextEntry = {
        ...acc,
        active: existing ? existing.active : !hasAny,
        generation: (existing?.generation ?? 0) + 1,
        configured: !isCliChannelKind(ch.kind),
        profileRef: existing?.profileRef ?? `demo-${acc.channel}-${acc.id}`,
        cooldownUntil: existing?.cooldownUntil ?? null,
        cooldownReason: existing?.cooldownReason ?? null,
      };
      const accounts = existing
        ? rv.accounts.map(a => (a.channel === acc.channel && a.id === acc.id ? nextEntry : a))
        : [...rv.accounts, nextEntry];
      const nextCli: Record<CliChannelKind, CliChannelStatus> = { ...cli };
      if (isCliChannelKind(ch.kind)) {
        const k = ch.kind as CliChannelKind;
        const key = `${acc.channel}:${acc.id}`;
        if (!nextCli[k].accounts[key]) {
          nextCli[k] = {
            ...nextCli[k],
            accounts: {
              ...nextCli[k].accounts,
              [key]: { loggedIn: false, state: "logged_out", lastCheckedAt: null, modelCount: 0, error: null, models: [] },
            },
          };
        }
      }
      return { runtimeView: { ...rv, revision: rev, accounts }, cliStatus: nextCli };
    }
    case "account.select": {
      const ch = rv.channels.find(c => c.id === change.channel);
      const accounts = rv.accounts.map(a => {
        if (a.channel !== change.channel) return a;
        const selected = a.id === change.accountId;
        return selected
          ? { ...a, active: true, cooldownUntil: null, cooldownReason: null }
          : { ...a, active: false };
      });
      let channels = rv.channels;
      if (ch && isCliChannelKind(ch.kind)) {
        const k = ch.kind as CliChannelKind;
        const accStatus = cli[k].accounts[`${change.channel}:${change.accountId}`];
        const nextModels = accStatus?.loggedIn ? accStatus.models : [];
        channels = rv.channels.map(c => (c.id === ch.id ? { ...c, models: nextModels } : c));
      }
      return { runtimeView: { ...rv, revision: rev, accounts, channels }, cliStatus: cli };
    }
    case "account.remove": {
      const ch = rv.channels.find(c => c.id === change.channel);
      const remaining = rv.accounts.filter(a => !(a.channel === change.channel && a.id === change.accountId));
      const nextCli: Record<CliChannelKind, CliChannelStatus> = { ...cli };
      if (ch && isCliChannelKind(ch.kind)) {
        const k = ch.kind as CliChannelKind;
        const rest = { ...nextCli[k].accounts };
        delete rest[`${change.channel}:${change.accountId}`];
        nextCli[k] = { ...nextCli[k], accounts: rest };
      }
      return { runtimeView: { ...rv, revision: rev, accounts: remaining }, cliStatus: nextCli };
    }
  }
}

export function clearDemoAccountCooldown(
  rv: RuntimeView,
  channel: string,
  accountId?: string,
): RuntimeView {
  if (!rv.channels.some(c => c.id === channel)) {
    throw new ConsoleApiError("not_found", "runtime_settings");
  }
  const accounts = rv.accounts.map(a => {
    if (a.channel !== channel) return a;
    if (accountId !== undefined && a.id !== accountId) return a;
    return { ...a, cooldownUntil: null, cooldownReason: null };
  });
  return { ...rv, accounts };
}

export function pruneExpiredDemoCooldowns(rv: RuntimeView): RuntimeView {
  const now = Date.now();
  let changed = false;
  const accounts = rv.accounts.map(a => {
    if (a.cooldownUntil !== null && a.cooldownUntil <= now) {
      changed = true;
      return { ...a, cooldownUntil: null, cooldownReason: null };
    }
    return a;
  });
  return changed ? { ...rv, accounts } : rv;
}

export function createDemoFailoverReceipt(pick: ModelPick): ModelReceipt {
  return {
    route: {
      selected: pick,
      sent: pick,
      transport: "antigravity",
      providerReportedModel: "gemini-4-neon-xhigh",
      fast: { requested: false, dispatched: false, observed: "standard" },
      accountId: "backup-sg",
      failoverFrom: ["work-main"],
      accountScope: "demo-agy-2" as Id<"profile">,
      accountGeneration: 2,
      endpointRef: "demo-ep-agy" as Id<"endpoint">,
    },
    usage: { inputTokens: 1240, outputTokens: 318 },
    calls: 1,
    observations: [
      {
        reportedModel: "gemini-4-neon-xhigh",
        fast: { requested: false, dispatched: false, observed: "standard" },
        usage: { inputTokens: 1240, outputTokens: 318 },
      },
    ],
  };
}
