import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createRuntime } from "@pios/runtime";
import { createCompanyOrchestrator } from "../apps/desktop/orchestrator.ts";
import { first, profile } from "./company-support.ts";
import { add, finished, installed, samples } from "./runtime-cli-fixtures.ts";
import { configure, environment, model, obj, ok, selection, signedInCli } from "./runtime-support.ts";
import { repo } from "./support.ts";

const kind = "muse";
const levels = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"];
const pick = selection({ model: "muse-spark", thinking: "ultra" });
const company = { executive: profile("总经理", pick), allowedModels: [{ provider: pick.provider, model: pick.model }] };
const channel = { id: pick.provider, kind, models: [model(pick.model, { supportsImageInput: true,
  requiresIsolatedHome: true, nativeExecution: true, history: "unknown", exactThinkingLevels: levels })] } as const;
const program = (scenario: string) => ({ file: process.execPath,
  args: [join(repo, "test", "fixtures", "model-cli.mjs"), kind, scenario] });

test("Muse 离线镜像安装、终端登录、无提示探测、双窗口额度与独立档案", async t => {
  const { f, call, terminals, close } = await samples(t);
  try {
    const { target, profile: account } = await add(call, kind);
    const key = "muse:one";
    await installed(call, kind);
    const initial = ok(await call({ kind: "cli.probe", ...target }));
    assert.equal(initial.status.muse.accounts[key]?.loggedIn, false);
    assert.equal(initial.status.muse.accounts[key]?.error, "login_required");
    assert.deepEqual(initial.runtimeView.channels[0]?.models, []);
    assert.deepEqual(terminals, []);
    const login = ok(await call({ kind: "cli.login.start", ...target }));
    assert.equal(login.muse.operation, "login");
    const signed = (await finished(call, kind, "login")).muse.accounts[key]!;
    assert.equal(signed.loggedIn, true, JSON.stringify(signed));
    assert.equal(signed.error, null);
    assert.deepEqual(terminals, [kind]);
    const probe = ok(await call({ kind: "cli.probe", ...target }));
    const active = probe.status.muse.accounts[key]!;
    assert.deepEqual(active.models, signed.models);
    assert.deepEqual(probe.runtimeView.channels[0]?.models, active.models);
    assert.deepEqual(active.models.map(m => m.id), [pick.model]);
    const caps = first(active.models).capabilities;
    assert.deepEqual(caps.exactThinkingLevels, levels);
    assert(caps.supportsImageInput && caps.supportsTools && caps.requiresIsolatedHome);
    const base = join(f.root, "profiles", account.profileRef);
    const trace = () => readFileSync(join(base, "observed"), "utf8");
    assert.match(trace(), /^login$/m);
    assert.match(trace(), /^session\/new$/m);
    assert.doesNotMatch(trace(), /^serve\b|^session\/prompt$/m);
    const refresh = async () => ok(await call({ kind: "runtime.quota.refresh", ...target })).cliStatus.muse.accounts[key]!;
    const ready = await refresh();
    assert.equal(ready.quotaState, "available");
    assert.equal(ready.unifiedQuota?.tier, "Pro");
    const buckets = ready.unifiedQuota!.groups.flatMap(g => g.buckets);
    assert.deepEqual(buckets.map(b => b.remainingPercent).sort(), [60, 75]);
    assert(buckets.every(b => b.resetAt));
    assert.match(trace(), /^usage --json$/m);
    writeFileSync(join(base, "usage-exhausted"), "");
    const exhausted = await refresh();
    assert.equal(exhausted.quotaState, "exhausted");
    assert(exhausted.unifiedQuota?.groups.some(g => g.buckets.some(b => b.remainingPercent === 0)));
    const other = await add(call, kind, "offline");
    assert.notEqual(other.profile.profileRef, account.profileRef);
    const isolated = ok(await call({ kind: "cli.probe", ...other.target }));
    assert.equal(isolated.status.muse.accounts["muse:offline"]?.loggedIn, false);
    assert.equal(isolated.status.muse.accounts[key]?.loggedIn, true);
    assert.deepEqual(isolated.runtimeView.channels[0]?.models, active.models);
    assert.deepEqual(terminals, [kind]);
    writeFileSync(join(base, "usage-logout"), "");
    assert.equal((await refresh()).quotaState, "logged_out");
    assert.doesNotMatch(JSON.stringify([probe, isolated, exhausted]), /simulated-credential/);
  } finally { await close(); }
});

test("Muse 登录后 ACP 空目录通过 serve 握手和 model/list 兜底，不发送 prompt", async t => {
  const { call, f, close } = await samples(t);
  try {
    await installed(call, kind);
    const { profile: account, target } = await add(call, kind);
    const base = join(f.root, "profiles", account.profileRef);
    await call({ kind: "cli.probe", ...target }).then(ok);
    writeFileSync(join(base, "empty"), "");
    ok(await call({ kind: "cli.login.start", ...target }));
    const signed = (await finished(call, kind, "login")).muse.accounts["muse:one"]!;
    assert.equal(signed.error, null, JSON.stringify(signed));
    assert.equal(signed.loggedIn, true);
    assert.deepEqual(signed.models.map(m => [m.id, m.capabilities.exactThinkingLevels]), [[pick.model, levels]]);
    assert.equal(signed.models[0]?.contextLimit, 262144);
    assert.equal(signed.models[0]?.defaultReasoningEffort, "medium");
    const trace = readFileSync(join(base, "observed"), "utf8");
    assert.match(trace, /^serve\b[^\n]*\ninitialize\ninitialized\nmodel\/list$/m);
    assert.doesNotMatch(trace, /session\/prompt/);
  } finally { await close(); }
});

test("Muse ACP 子进程分块回传、传图、私有 MCP、拒绝内置命令并用 session/load 增量续聊", async t => {
  const { runtime, store, f } = environment(t, { signedInCli: true, program: () => program("normal"), timeout: 5000 });
  try {
    const account = first((await configure(runtime, channel)).accounts);
    store.initializeCompany(company);
    const image = { mediaType: "image/png", base64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==" };
    const ask = async (threadKey: string) => {
      const message = store.submitMessage({ clientId: crypto.randomUUID(), content: "看图" });
      const run = store.startRun({ kind: "chat", messageId: message.id });
      const session = runtime.createRunSession({ companyId: store.getCompany().id, run, role: store.getRoleVersion(run.roleVersionId),
        threadKey, tools: ["department.view"], oneShot: false, ephemeral: false, abortSignal: new AbortController().signal,
        assertLive() { assert.equal(store.getRun(run.id).state, "running"); } });
      const chunks: string[] = [], invoked: string[] = [];
      const result = await session.execute({ system: "派司", prompt: "完整历史及问题", resumePrompt: "增量问题", images: [image],
        tools: [{ name: "department.view", description: "查询", inputSchema: { type: "object" } }],
        async invoke(_ctx, name) { invoked.push(name); return { value: { ok: true } }; },
        onDelta(chunk) { chunks.push(chunk); } });
      assert.equal(result.contextBudget?.spec.contextWindowTokens, 1_000_000);
      assert.deepEqual(invoked, ["department.view"]);
      assert(chunks.length >= 2);
      assert.equal(chunks.join(""), result.text);
      assert.equal(result.receipt.route.providerReportedModel, pick.model);
      assert.deepEqual(result.receipt.usage, { inputTokens: 18, outputTokens: 3, cachedInputTokens: 9 });
      const data = obj(JSON.parse(result.text));
      assert.equal(data.home, join(f.root, "profiles", account.profileRef, "home"));
      assert.equal(data.effort, pick.thinking);
      assert.equal(data.bridge, true);
      assert.equal(data.denied, true);
      assert(Array.isArray(data.prompt));
      assert.deepEqual(data.prompt.slice(1), [{ type: "image", mimeType: image.mediaType, data: image.base64 }]);
      return { open: data.open, sessionId: data.sessionId, cwd: data.cwd, promptText: obj(data.prompt[0]).text };
    };
    const initial = await ask("first");
    assert.match(String(initial.promptText), /mcp_pios_/);
    assert.equal(initial.open, "session/new");
    assert.match(String(initial.promptText), /完整历史及问题/);
    const resumed = await ask("first");
    assert.equal(resumed.open, "session/load");
    assert.equal(resumed.sessionId, initial.sessionId);
    assert.equal(resumed.cwd, initial.cwd);
    assert.equal(resumed.promptText, "增量问题");
    const unrelated = await ask("next");
    assert.equal(unrelated.open, "session/new");
    assert.notEqual(unrelated.sessionId, initial.sessionId);
  } finally { await runtime.close(); }
});

test("Muse ACP 回报额度耗尽时同轮跳过离线号，切到同模型备号且保留冷却", async t => {
  const { store, files, f } = environment(t);
  const eligible = new Set<string>();
  const isolated = signedInCli(files, scope => eligible.has(scope));
  let mainHome = "";
  const runtime = createRuntime(store.instanceId, { ...isolated,
    managed: { ...isolated.managed, describe: () => ({ installed: true, availableVersion: null, version: null }) },
    program: () => program("failover:" + mainHome) }, 5000);
  await runtime.change({ kind: "channel.put", channel, expectedRevision: 0 });
  for (const id of ["main", "offline", "backup"]) {
    const view = await runtime.change({ kind: "account.put", expectedRevision: runtime.view().revision,
      account: { id, channel: channel.id, auth: "managed", proxyId: null } });
    const ref = view.accounts.find(a => a.id === id)!.profileRef;
    if (id !== "offline") eligible.add(ref);
    if (id === "main") mainHome = join(f.root, "profiles", ref, "home");
  }
  store.initializeCompany(company);
  const host = createCompanyOrchestrator(store, runtime);
  try {
    assert.equal(runtime.view().accounts.find(a => a.id === "offline")?.configured, false);
    for (const round of [1, 2]) {
      const message = host.submitMessage({ clientId: `muse-${round}`, content: "继续" });
      await host.whenIdle();
      const result = store.getMessageResult(message.id);
      assert.deepEqual(result.runs.map(r => [r.state, r.failureKey]), [["succeeded", null]]);
      const output = first(result.outputs);
      assert.equal(output.text, "备号成功");
      assert.equal(output.receipt.route.accountId, "backup");
      assert.deepEqual(output.receipt.route.failoverFrom, round === 1 ? ["main"] : undefined);
      assert.equal(runtime.view().accounts.find(a => a.id === "main")?.cooldownReason, "quota_exhausted");
    }
  } finally { await host.close(); }
});

test("Muse serve 兼容 id 与蛇形字段，视觉推断尊重显式模态和非视觉模型", () => {
  const [entry] = museModels({}, [{ id: "muse-wonder-1.0", context_limit: 1_000_000,
    variants: ["low"], default_reasoning_effort: "high" }]);
  assert.equal(entry?.id, "muse-wonder-1.0");
  assert.equal(entry?.contextLimit, 1_000_000);
  assert.equal(entry?.defaultReasoningEffort, "high");
  assert.deepEqual(entry?.capabilities.exactThinkingLevels, ["low", "high"]);
  assert.equal(museModels({}, [{ model: "muse-spark-1.2" }])[0]?.id, "muse-spark-1.2");
  assert.equal(inferImageInput("muse-wonder-1.0"), true);
  assert.equal(inferImageInput("muse-spark-1.2"), true);
  assert.equal(inferImageInput("muse-spark-embedding"), false);
  assert.equal(modelMetadata({ id: "muse-wonder-1.0", input_modalities: ["text"] }).supportsImageInput, false);
});

import { checked, pinnedRelease } from "../packages/platform/src/managed-install.ts";
import { parseMuseQuota } from "../packages/runtime/src/cli-quota.ts";
import { inferImageInput, modelMetadata } from "../packages/runtime/src/discovery.ts";
import { museModels } from "../packages/runtime/src/cli-models.ts";
import { cliDownloader } from "../packages/runtime/src/transport.ts";

test("Muse 六平台固定发行、精确参数、离线禁止公网", async () => {
  const base = "https://lookaside.facebook.com/lookaside/muse/download/?channel=muse&version=1.5.5-R11585.1&file=muse-";
  for (const [platform, suffix, hash] of [
    ["darwin-arm64", "aarch64-macos", "WRInfDcPWIIWsYLS35t0fPDP4BnLaNSz6ltKRkK94nI="],
    ["darwin-x64", "x86-macos", "CQiH7qfd10ytZQ+0l001SS4h/LLaq/2lf5NXDc3+xB4="],
    ["linux-arm64", "aarch64-linux", "yh9xA0Vj0VQtig06eM8fLswaqTQvopdt5m3j8E4QKhM="],
    ["linux-x64", "x86-linux", "zTQhHKPiKhhHEIwOomMaVPXmgrXEzNojEkQ2hc3kCa8="],
    ["win32-arm64", "aarch64-windows.exe", "a7YHqzlFMoMlJYIDT1BHdtvZEW2jVjlUt85o8a7fgBk="],
    ["win32-x64", "x86-windows.exe", "mTEvhZLJzJT/SH4om4G0goSHo4MsvJJsyyFOPeyURaQ="],
  ] as const) {
    const r = pinnedRelease(kind, platform)!;
    assert.deepEqual(r, { version: "1.5.5-R11585.1", entry: suffix.endsWith(".exe") ? "muse.exe" : "muse",
      url: base + suffix, integrity: "sha256-" + hash, archive: "binary" });
    for (const url of [r.url + "&more=1", r.url + "#", r.url.replace("channel=muse", "channel=other"),
      r.url.replace("facebook.com", "facebook.com.example"), r.url.replace("//", "//user@"), r.url.replace("R11585", "R10000"),
      r.url.replace("muse-", "other-"), "https://registry.npmjs.org/a?x", "https://storage.googleapis.com/a?x"]) {
      assert.throws(() => checked({ ...r, url }, false));
    }
  }
  assert.equal(process.env.PIOS_OFFLINE, "1");
  await assert.rejects(cliDownloader(null, new AbortController().signal)(base + "x86-macos", async () => {}), /network_disabled|denied/);
});

test("Muse 每日及每周额度兼容 usage/read，敏感套餐名不保留、显式关闭图片优先", () => {
  const now = 1900000000000;
  const q = parseMuseQuota({ result: { subscriptionUsage: { tier: "password", window: { usedPercent: 12, windowDurationMins: 1440,
    resetsAtMs: now }, weekly: { usedPercent: 93, resetsAt: now / 1000 } } } }, now)!;
  assert.equal(q.tier, null);
  assert.deepEqual(q.groups.flatMap(g => g.buckets.map(b => [b.window, b.remainingPercent, b.resetAt])),
    [["daily", 88, new Date(now).toISOString()], ["weekly", 7, new Date(now).toISOString()]]);
  assert.equal(museModels({ models: { availableModels: [{ modelId: "muse-wonder", supportsImageInput: false }] } })[0]?.capabilities.supportsImageInput, false);
});
