import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import type { RuntimeView } from "@pios/contracts";
import { formatRunFailureText } from "../apps/console/src/api/chat-format.ts";
import {
  ConsoleApiError, formatCliInlineError, mapErrorCodeToChinese, type CommandErrorContext,
} from "../apps/console/src/api/ipc-errors.ts";
import { resolveSpecificIpcErrorMessage } from "../apps/console/src/api/ipc-error-reasons.ts";

interface FailoverHarnessApi {
  readonly describeFailoverAccountStatus: (
    acc: RuntimeView["accounts"][number],
    nowMs: number,
  ) => {
    readonly kind: string;
    readonly label: string;
    readonly tagClass: string;
    readonly eligible: boolean;
    readonly title?: string;
  };
  readonly renderFailoverPanel: (channelId: string, runtimeView: RuntimeView) => string;
}

const consoleRoot = fileURLToPath(new URL("../apps/console", import.meta.url));
const consoleSrcRoot = join(consoleRoot, "src");
const virtualId = "\0console-failover-busy-harness.tsx";

const harnessSource = `
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  ChannelFailoverPanel,
  describeFailoverAccountStatus,
} from "/src/components/ChannelFailoverPanel.tsx";

export { describeFailoverAccountStatus };

const noopAsync = async () => false;
const stubActions = {
  cliStatus: null,
  cliBusyKey: null,
  quotaRefreshing: false,
  discoverModels: async () => ({ ok: false, message: "" }),
  testChannel: async () => ({ ok: false, message: "" }),
  removeChannel: async () => ({ ok: false }),
  updateChannel: async () => ({ ok: false, message: "" }),
  changeSettings: async () => null,
  setChannelFailover: noopAsync,
  clearAccountCooldown: noopAsync,
  refreshRuntimeView: async () => {},
  handleRuntimeChanged: async () => {},
  enableModelsForCompany: noopAsync,
  updateAllowedModels: noopAsync,
  refreshCliStatus: async () => {},
  installCli: noopAsync,
  cancelCliInstall: noopAsync,
  quickAddCliAccount: noopAsync,
  startCliLogin: noopAsync,
  cancelCliLogin: noopAsync,
  probeCli: noopAsync,
  refreshRuntimeQuota: noopAsync,
  logoutCli: noopAsync,
  handleCliChanged: async () => {},
};

export function renderFailoverPanel(channelId, runtimeView) {
  return renderToStaticMarkup(createElement(ChannelFailoverPanel, {
    channelId,
    runtimeView,
    actions: stubActions,
  }));
}
`;

let server: ViteDevServer | null = null;
let api: FailoverHarnessApi | null = null;
let viteCacheDir: string | null = null;

before(async () => {
  viteCacheDir = mkdtempSync(join(tmpdir(), "pios-console-failover-vite-"));
  server = await createServer({
    root: consoleRoot,
    cacheDir: viteCacheDir,
    configFile: false,
    logLevel: "silent",
    appType: "custom",
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
    plugins: [{
      name: "console-failover-busy-harness",
      resolveId(id) {
        if (id === virtualId) return virtualId;
      },
      load(id) {
        if (id === virtualId) return harnessSource;
      },
    }],
  });
  api = await server.ssrLoadModule(virtualId) as FailoverHarnessApi;
});

after(async () => {
  if (server) {
    await server.close();
    server = null;
  }
  if (viteCacheDir) {
    rmSync(viteCacheDir, { recursive: true, force: true });
    viteCacheDir = null;
  }
});

function walkSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) out.push(...walkSourceFiles(full));
    else if (/\.(?:ts|tsx)$/.test(name)) out.push(full);
  }
  return out;
}

const FORBIDDEN_DISMISSIVE_RE = /不需要你手动|无需手动调整配置|无需手动处理/;

test("1. entire apps/console/src contains zero dismissive '不需要你手动修改配置' copy", () => {
  for (const file of walkSourceFiles(consoleSrcRoot)) {
    const content = readFileSync(file, "utf8");
    assert.doesNotMatch(
      content,
      FORBIDDEN_DISMISSIVE_RE,
      `${file} must not contain dismissive user-blaming copy`,
    );
  }
});

test("2. chat-format busy/switching failure copy explains cause and next step cleanly", () => {
  const checks: readonly [string, RegExp, RegExp][] = [
    ["channel_busy", /切换账号或调整渠道配置/, /稍等 1–2 秒后重试|切换/],
    ["cli_busy", /安装、登录或状态检测/, /完成后再试|查看进度或取消/],
    ["switch_pending", /另一项模型配置保存或账号切换正在提交中/, /稍等 1–2 秒后重试/],
    ["account_switching", /正在切换账号或同步登录状态/, /稍等 1–2 秒后重试/],
    ["closing", /重启或收尾/, /重新发送/],
    ["turn_failed", /执行中途异常中断/, /重试|翻篇|切换其他模型/],
  ];

  for (const [code, reasonRe, nextStepRe] of checks) {
    for (const scope of ["chat", "task"] as const) {
      const text = formatRunFailureText(code, scope);
      assert.match(text, reasonRe, `${code} (${scope}) must explain concrete cause`);
      assert.match(text, nextStepRe, `${code} (${scope}) must give actionable next step`);
      assert.doesNotMatch(text, FORBIDDEN_DISMISSIVE_RE);
      assert.equal(text.includes(code), false, `${code} must not leak raw code`);
    }
  }
});

test("3. ipc-errors & ipc-error-reasons busy copy matches non-blocking save semantics and explains next steps", () => {
  const channelUpdateBusy = mapErrorCodeToChinese("busy", "channel_update");
  assert.match(channelUpdateBusy, /另一项设置保存或账号切换正在提交中/);
  assert.match(channelUpdateBusy, /1–2 秒.*重试保存/);
  assert.doesNotMatch(channelUpdateBusy, /正有对话或模型请求在运行|不需要你手动/);

  const runtimeSettingsBusy = mapErrorCodeToChinese("busy", "runtime_settings");
  assert.match(runtimeSettingsBusy, /另一项设置保存或账号切换正在提交中.*安装、登录或检测/);
  assert.match(runtimeSettingsBusy, /1–2 秒|安装\/登录完成后再重试保存/);
  assert.doesNotMatch(runtimeSettingsBusy, /正有任务在跑|等它干完|不需要你手动/);

  const cliManageBusy = mapErrorCodeToChinese("busy", "cli_manage");
  assert.equal(cliManageBusy, formatCliInlineError("busy"));
  assert.match(cliManageBusy, /安装、登录或状态检测/);
  assert.match(cliManageBusy, /完成后再试|取消/);

  const channelRemoveBusy = mapErrorCodeToChinese("busy", "channel_remove");
  assert.match(channelRemoveBusy, /进行中的对话或任务请求/);
  assert.match(channelRemoveBusy, /结束或中止后再试/);

  // Raw internal busy codes passed in IPC detail must be translated to plain Chinese
  const rawCodes = ["channel_busy", "cli_busy", "switch_pending", "account_switching"] as const;
  const contexts: readonly CommandErrorContext[] = ["channel_update", "runtime_settings", "channel_remove", "cli_manage", "general"];
  for (const raw of rawCodes) {
    for (const ctx of contexts) {
      const msg = resolveSpecificIpcErrorMessage(undefined, raw, ctx);
      assert.ok(msg, `${raw} (${ctx}) must resolve to a localized message`);
      assert.equal(msg.includes(raw), false, `${raw} (${ctx}) must not leak raw internal code`);
      assert.doesNotMatch(msg, FORBIDDEN_DISMISSIVE_RE);
      assert.match(msg, /请稍等|请等|重试/);

      const err = new ConsoleApiError("busy", ctx, undefined, raw);
      assert.equal(err.userMessage, msg);
    }
  }
});

test("4. ChannelFailoverPanel accurately distinguishes verified standby, cooling, unverified, and probe_failed accounts", () => {
  assert(api);
  const now = Date.now();
  const coolingUntil = now + 45 * 60 * 1000;

  const runtimeView: RuntimeView = {
    revision: 12,
    proxies: [],
    failover: { antigravity: true },
    channels: [{ id: "antigravity", title: "反重力", kind: "antigravity", models: [] }],
    accounts: [
      {
        channel: "antigravity",
        id: "account-2",
        identity: "acct2@example.com",
        auth: "google_official",
        proxyId: null,
        active: true,
        generation: 4,
        configured: true,
        profileRef: "scope-2",
        priority: 0,
        health: "cooldown",
        cooldownUntil: coolingUntil,
        cooldownReason: "quota_exhausted",
        quota: {
          state: "exhausted",
          reason: "5h quota exhausted",
          source: "active_probe",
          tier: "Pro",
          fetchedAt: now,
          groups: [],
          balance: null,
        },
      },
      {
        channel: "antigravity",
        id: "main",
        identity: "main@example.com",
        auth: "google_official",
        proxyId: null,
        active: false,
        generation: 4,
        configured: true,
        profileRef: "scope-main",
        priority: 1,
        health: "healthy",
        cooldownUntil: null,
        cooldownReason: null,
        quota: {
          state: "available",
          reason: null,
          source: "active_probe",
          tier: "Pro",
          fetchedAt: now,
          groups: [],
          balance: null,
        },
      },
      {
        channel: "antigravity",
        id: "account-3",
        identity: null,
        auth: "google_official",
        proxyId: null,
        active: false,
        generation: 4,
        configured: false,
        profileRef: "scope-3",
        priority: 2,
        health: "unchecked",
        cooldownUntil: null,
        cooldownReason: null,
        quota: {
          state: "unchecked",
          reason: "尚未探测额度",
          source: "cache",
          tier: null,
          fetchedAt: null,
          groups: [],
          balance: null,
        },
      },
      {
        channel: "antigravity",
        id: "account-4",
        identity: "acct4@example.com",
        auth: "google_official",
        proxyId: null,
        active: false,
        generation: 4,
        configured: false,
        profileRef: "scope-4",
        priority: 3,
        health: "error",
        cooldownUntil: null,
        cooldownReason: null,
        quota: {
          state: "probe_failed",
          reason: "账号资格校验未通过",
          source: "active_probe",
          tier: null,
          fetchedAt: now,
          groups: [],
          balance: null,
        },
      },
      {
        channel: "antigravity",
        id: "account-5",
        identity: null,
        auth: "google_official",
        proxyId: null,
        active: false,
        generation: 4,
        configured: false,
        profileRef: "scope-5",
        priority: 4,
        health: "logged_out",
        cooldownUntil: null,
        cooldownReason: null,
        quota: {
          state: "logged_out",
          reason: "账号尚未登录",
          source: "cache",
          tier: null,
          fetchedAt: null,
          groups: [],
          balance: null,
        },
      },
      {
        channel: "antigravity",
        id: "account-6",
        identity: "acct6@example.com",
        auth: "google_official",
        proxyId: null,
        active: false,
        generation: 4,
        configured: true,
        profileRef: "scope-6",
        priority: 5,
        health: "exhausted",
        cooldownUntil: null,
        cooldownReason: null,
        quota: {
          state: "exhausted",
          reason: "额度已耗尽",
          source: "active_probe",
          tier: null,
          fetchedAt: now,
          groups: [],
          balance: null,
        },
      },
    ],
  };

  // Pure helper checks
  const stCooling = api.describeFailoverAccountStatus(runtimeView.accounts[0]!, now);
  assert.equal(stCooling.kind, "cooldown");
  assert.equal(stCooling.eligible, false);
  assert.match(stCooling.label, /额度用尽 · 冷却剩/);

  const stStandby = api.describeFailoverAccountStatus(runtimeView.accounts[1]!, now);
  assert.equal(stStandby.kind, "standby");
  assert.equal(stStandby.eligible, true);
  assert.equal(stStandby.label, "备用可用");

  const stUnconfiguredCli = api.describeFailoverAccountStatus(runtimeView.accounts[2]!, now);
  assert.equal(stUnconfiguredCli.kind, "unverified");
  assert.equal(stUnconfiguredCli.eligible, false);
  assert.equal(stUnconfiguredCli.label, "未登录/未验证");

  const stProbeFailed = api.describeFailoverAccountStatus(runtimeView.accounts[3]!, now);
  assert.equal(stProbeFailed.kind, "error");
  assert.equal(stProbeFailed.eligible, false);
  assert.equal(stProbeFailed.label, "资格或检测异常");
  assert.equal(stProbeFailed.title, "账号资格校验未通过");

  const stLoggedOut = api.describeFailoverAccountStatus(runtimeView.accounts[4]!, now);
  assert.equal(stLoggedOut.kind, "unverified");
  assert.equal(stLoggedOut.eligible, false);
  assert.equal(stLoggedOut.label, "未登录/未验证");

  const stExhausted = api.describeFailoverAccountStatus(runtimeView.accounts[5]!, now);
  assert.equal(stExhausted.kind, "exhausted");
  assert.equal(stExhausted.eligible, false);
  assert.equal(stExhausted.label, "额度已耗尽");

  // API key account without secret should show "未配置密钥"
  const stApiUnconfigured = api.describeFailoverAccountStatus({
    channel: "openai",
    id: "backup-key",
    auth: "api_key",
    proxyId: null,
    active: false,
    generation: 1,
    configured: false,
    profileRef: "scope-api",
    cooldownUntil: null,
    cooldownReason: null,
  }, now);
  assert.equal(stApiUnconfigured.kind, "unconfigured");
  assert.equal(stApiUnconfigured.eligible, false);
  assert.equal(stApiUnconfigured.label, "未配置密钥");

  // Local anonymous OpenAI-compatible account with unsupported quota is still an eligible standby
  const stAnonStandby = api.describeFailoverAccountStatus({
    channel: "local-relay",
    id: "local-backup",
    auth: "anonymous",
    proxyId: null,
    active: false,
    generation: 1,
    configured: true,
    profileRef: "scope-anon",
    health: "unchecked",
    cooldownUntil: null,
    cooldownReason: null,
    quota: {
      state: "unsupported",
      reason: "该供应商暂不提供官方剩余额度查询接口",
      source: "active_probe",
      tier: null,
      fetchedAt: now,
      groups: [],
      balance: null,
    },
  }, now);
  assert.equal(stAnonStandby.kind, "standby");
  assert.equal(stAnonStandby.eligible, true);
  assert.equal(stAnonStandby.label, "备用可用");

  // Rendered HTML verification
  const html = api.renderFailoverPanel("antigravity", runtimeView);
  assert.match(html, /仅已验证可用账号参与自动接力；新顺序从下次请求生效，不打断当前对话/);
  assert.doesNotMatch(html, /不立刻替换当前首选|不改变当前首选/);
  assert.match(html, /data-failover-status="antigravity:account-2" data-failover-status-kind="cooldown"/);
  assert.match(html, /data-failover-status="antigravity:main" data-failover-status-kind="standby">备用可用</);
  assert.match(html, /data-failover-status="antigravity:account-3" data-failover-status-kind="unverified"[^>]*>未登录\/未验证</);
  assert.match(html, /data-failover-status="antigravity:account-4" data-failover-status-kind="error"[^>]*>资格或检测异常</);
  assert.match(html, /data-failover-status="antigravity:account-5" data-failover-status-kind="unverified"[^>]*>未登录\/未验证</);
  assert.match(html, /data-failover-status="antigravity:account-6" data-failover-status-kind="exhausted"[^>]*>额度已耗尽</);

  // Only the genuinely configured healthy standby account shows "备用可用"
  assert.equal(html.split("备用可用").length - 1, 1);

  // Healthy active account shows only "当前首选" without redundant "备用可用"
  const healthyActiveHtml = api.renderFailoverPanel("antigravity", {
    ...runtimeView,
    accounts: [
      { ...runtimeView.accounts[1]!, active: true, priority: 0 },
      { ...runtimeView.accounts[3]!, active: false, priority: 1 },
    ],
  });
  assert.match(healthyActiveHtml, /当前首选/);
  assert.doesNotMatch(healthyActiveHtml, /备用可用/);
  assert.match(healthyActiveHtml, /data-failover-status="antigravity:account-4" data-failover-status-kind="error"[^>]*>资格或检测异常</);
});
