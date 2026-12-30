import {
  isCliKind, type AccountHealth, type CliAccountQuota, type CliChannelKind, type CliStatus,
  type LiveRuntimeView, type QuotaState, type RuntimeQuotaRefreshResult, type RuntimeView,
  type UnifiedAccountQuota,
} from "@pios/contracts";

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
  if (kind === "muse") {
    return {
      tier: "Meta Muse Pro",
      fetchedAt: now,
      groups: [
        {
          name: "Muse",
          buckets: [
            { id: "muse-window", window: "5h", label: "5h", remainingPercent: 86, resetAt: in3h },
            { id: "muse-weekly", window: "weekly", label: "Weekly", remainingPercent: 74, resetAt: in5d },
          ],
        },
      ],
    };
  }
  return null;
}

export interface DemoQuotaSeed {
  readonly priority: number;
  readonly health: AccountHealth;
  readonly identity?: string | null;
  readonly quota: UnifiedAccountQuota;
}

export function buildDemoAccountQuotas(now: number): Readonly<Record<string, DemoQuotaSeed>> {
  const in18m = new Date(now + 18 * 60_000).toISOString();
  const in3h = new Date(now + 3 * 3_600_000).toISOString();
  const in5d = new Date(now + 5 * 86_400_000).toISOString();
  const in5m = new Date(now + 5 * 60_000).toISOString();

  return {
    "antigravity:work-main": {
      priority: 1,
      health: "healthy",
      identity: "demo-google@example.com",
      quota: {
        state: "available",
        reason: null,
        source: "active_probe",
        tier: "Google AI Ultra",
        fetchedAt: now - 45_000,
        balance: null,
        groups: [
          {
            name: "Gemini Models",
            buckets: [
              { id: "gem-5h", window: "5h", label: "5h", remainingPercent: 78, resetAt: in3h },
              { id: "gem-wk", window: "weekly", label: "Weekly", remainingPercent: 64, resetAt: in5d },
            ],
          },
          {
            name: "Claude and GPT models",
            buckets: [
              { id: "cg-5h", window: "5h", label: "5h", remainingPercent: 72, resetAt: in3h },
              { id: "cg-wk", window: "weekly", label: "Weekly", remainingPercent: 48, resetAt: in5d },
            ],
          },
        ],
      },
    },
    "antigravity:backup-sg": {
      priority: 2,
      health: "exhausted",
      identity: "demo-backup@example.com",
      quota: {
        state: "exhausted",
        reason: "5h 窗口额度已耗尽，等待服务商自动重置",
        source: "active_probe",
        tier: "Google AI Pro",
        fetchedAt: now - 90_000,
        balance: null,
        groups: [
          {
            name: "Gemini Models",
            buckets: [
              { id: "gem-5h", window: "5h", label: "5h", remainingPercent: 0, resetAt: in18m },
              { id: "gem-wk", window: "weekly", label: "Weekly", remainingPercent: 12, resetAt: in5d },
            ],
          },
        ],
      },
    },
    "codex:main": {
      priority: 1,
      health: "error",
      identity: "demo-openai@example.com",
      quota: {
        state: "probe_failed",
        reason: "Codex 用量探测超时（10s），请检查代理节点或登录态",
        source: "active_probe",
        tier: "ChatGPT Plus",
        fetchedAt: now - 60_000,
        balance: null,
        groups: [],
      },
    },
    "codex:backup-pro": {
      priority: 2,
      health: "healthy",
      identity: "demo-pro@example.com",
      quota: {
        state: "available",
        reason: null,
        source: "cache",
        tier: "ChatGPT Pro",
        fetchedAt: now - 180_000,
        balance: null,
        groups: [
          {
            name: "Codex",
            buckets: [
              { id: "cx-5h", window: "5h", label: "5h", remainingPercent: 82, resetAt: in3h },
              { id: "cx-wk", window: "weekly", label: "Weekly", remainingPercent: 38, resetAt: in5d },
            ],
          },
        ],
      },
    },
    "claude:main": {
      priority: 1,
      health: "unchecked",
      identity: "demo-claude@example.com",
      quota: {
        state: "unchecked",
        reason: "尚未执行用量实测，点击刷新获取最新状态",
        source: "cache",
        tier: null,
        fetchedAt: null,
        balance: null,
        groups: [],
      },
    },
    "claude:backup": {
      priority: 2,
      health: "logged_out",
      identity: null,
      quota: {
        state: "logged_out",
        reason: "当前独立账号尚未登录，登录后可探测额度",
        source: "cache",
        tier: null,
        fetchedAt: null,
        balance: null,
        groups: [],
      },
    },
    "opencode:main": {
      priority: 1,
      health: "healthy",
      identity: "demo-opencode@example.com",
      quota: {
        state: "unsupported",
        reason: "OpenCode CLI 暂不提供官方额度查询接口",
        source: "active_probe",
        tier: null,
        fetchedAt: now - 120_000,
        balance: null,
        groups: [],
      },
    },
    "muse:main": {
      priority: 1,
      health: "healthy",
      identity: null,
      quota: {
        state: "available",
        reason: null,
        source: "active_probe",
        tier: "Meta Muse Pro",
        fetchedAt: now - 40_000,
        balance: null,
        groups: [
          {
            name: "Muse",
            buckets: [
              { id: "muse-window", window: "5h", label: "5h", remainingPercent: 86, resetAt: in3h },
              { id: "muse-weekly", window: "weekly", label: "Weekly", remainingPercent: 74, resetAt: in5d },
            ],
          },
        ],
      },
    },
    "deepseek:main": {
      priority: 1,
      health: "healthy",
      identity: "DeepSeek 账户",
      quota: {
        state: "available",
        reason: null,
        source: "active_probe",
        tier: "DeepSeek API",
        fetchedAt: now - 30_000,
        balance: {
          currency: "CNY",
          amount: 48.5,
          granted: 8.5,
          toppedUp: 40.0,
          label: "可用余额",
        },
        groups: [],
      },
    },
    "api:main": {
      priority: 1,
      health: "healthy",
      identity: "OpenAI 主密钥",
      quota: {
        state: "available",
        reason: null,
        source: "response_header",
        tier: "Tier 4",
        fetchedAt: now - 25_000,
        balance: null,
        groups: [
          {
            name: "速率窗口",
            buckets: [
              { id: "rpm", window: "other", label: "RPM", remainingPercent: 86, remaining: 4300, limit: 5000, resetAt: in5m },
              { id: "tpm", window: "other", label: "TPM", remainingPercent: 92, remaining: 736000, limit: 800000, resetAt: in5m },
            ],
          },
        ],
      },
    },
    "api:backup-key": {
      priority: 2,
      health: "cooldown",
      identity: "OpenAI 备用密钥",
      quota: {
        state: "unsupported",
        reason: "该兼容端点不返回剩余余额，已按响应头记录 429 冷却",
        source: "response_header",
        tier: null,
        fetchedAt: now - 15_000,
        balance: null,
        groups: [],
      },
    },
  };
}

function defaultQuotaForAccount(
  acc: RuntimeView["accounts"][number],
  channelKind: string | undefined,
  cli: CliStatus,
): { readonly health: AccountHealth; readonly quota: UnifiedAccountQuota } {
  if (acc.quota && acc.health) return { health: acc.health, quota: acc.quota };
  if (isCliKind(channelKind)) {
    const cliAcc = cli[channelKind].accounts[`${acc.channel}:${acc.id}`];
    if (!cliAcc?.loggedIn) {
      return {
        health: "logged_out",
        quota: {
          state: "logged_out",
          reason: "尚未登录该独立隔离账号",
          source: "cache",
          tier: null,
          fetchedAt: cliAcc?.lastCheckedAt ?? null,
          balance: null,
          groups: [],
        },
      };
    }
    if (channelKind === "opencode") {
      return {
        health: "healthy",
        quota: {
          state: "unsupported",
          reason: "OpenCode CLI 暂不提供官方额度查询接口",
          source: "active_probe",
          tier: null,
          fetchedAt: cliAcc.lastCheckedAt,
          balance: null,
          groups: [],
        },
      };
    }
  }
  const state: QuotaState = acc.cooldownReason === "quota_exhausted" ? "exhausted" : "unchecked";
  const health: AccountHealth = acc.cooldownUntil && acc.cooldownUntil > Date.now()
    ? (acc.cooldownReason === "quota_exhausted" ? "exhausted" : "cooldown")
    : "unchecked";
  return {
    health,
    quota: {
      state,
      reason: state === "exhausted" ? "额度已耗尽，冷却中" : "尚未执行用量实测",
      source: "cache",
      tier: null,
      fetchedAt: null,
      balance: null,
      groups: [],
    },
  };
}

export function normalizeDemoRuntimeView(rv: RuntimeView, cli: CliStatus): LiveRuntimeView {
  const channelOrder = new Map<string, number>();
  const channelKindMap = new Map(rv.channels.map(c => [c.id, c.kind]));
  const accounts = rv.accounts.map(acc => {
    const nextIdx = (channelOrder.get(acc.channel) ?? 0) + 1;
    channelOrder.set(acc.channel, nextIdx);
    const fallback = defaultQuotaForAccount(acc, channelKindMap.get(acc.channel), cli);
    return {
      ...acc,
      priority: acc.priority ?? nextIdx,
      health: acc.health ?? fallback.health,
      quota: acc.quota ?? fallback.quota,
    };
  });
  return { ...rv, accounts };
}

export function refreshDemoRuntimeQuota(
  rv: RuntimeView,
  cli: CliStatus,
  channel?: string,
  accountId?: string,
): RuntimeQuotaRefreshResult {
  const now = Date.now();
  const normalized = normalizeDemoRuntimeView(rv, cli);
  const channelKindMap = new Map(normalized.channels.map(c => [c.id, c.kind]));
  let refreshedCount = 0;
  let failedCount = 0;

  const nextCli: Record<CliChannelKind, CliStatus[CliChannelKind]> = {
    antigravity: { ...cli.antigravity, accounts: { ...cli.antigravity.accounts } },
    codex: { ...cli.codex, accounts: { ...cli.codex.accounts } },
    "claude-code": { ...cli["claude-code"], accounts: { ...cli["claude-code"].accounts } },
    opencode: { ...cli.opencode, accounts: { ...cli.opencode.accounts } },
    muse: { ...cli.muse, accounts: { ...cli.muse.accounts } },
  };

  const accounts = normalized.accounts.map(acc => {
    const matchesChannel = !channel || acc.channel === channel;
    const matchesAccount = !accountId || acc.id === accountId;
    if (!matchesChannel || !matchesAccount) return acc;

    refreshedCount += 1;
    const prevQuota = acc.quota;
    const nextQuota: UnifiedAccountQuota = prevQuota.state === "unchecked"
      ? {
          ...prevQuota,
          state: "available",
          reason: null,
          source: "active_probe",
          fetchedAt: now,
        }
      : {
          ...prevQuota,
          source: prevQuota.source === "cache" ? "active_probe" : prevQuota.source,
          fetchedAt: now,
        };
    if (nextQuota.state === "probe_failed") {
      failedCount += 1;
    }

    const kind = channelKindMap.get(acc.channel);
    if (isCliKind(kind)) {
      const key = `${acc.channel}:${acc.id}`;
      const existing = nextCli[kind].accounts[key];
      if (existing) {
        nextCli[kind] = {
          ...nextCli[kind],
          accounts: {
            ...nextCli[kind].accounts,
            [key]: {
              ...existing,
              lastCheckedAt: now,
              quotaState: nextQuota.state,
              quotaReason: nextQuota.reason,
              quotaSource: nextQuota.source,
              unifiedQuota: nextQuota,
              ...(existing.quota ? { quota: { ...existing.quota, fetchedAt: now } } : {}),
            },
          },
        };
      }
    }

    const nextHealth: AccountHealth = nextQuota.state === "available" && acc.health === "unchecked"
      ? "healthy"
      : acc.health;
    return { ...acc, health: nextHealth, quota: nextQuota };
  });

  return {
    runtimeView: { ...normalized, accounts },
    cliStatus: nextCli,
    refreshedCount,
    failedCount,
  };
}
