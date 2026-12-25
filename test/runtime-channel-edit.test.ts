import assert from "node:assert/strict";
import { test } from "node:test";
import { PRODUCT_MANIFEST, type ChannelDefinition, type SettingsChange } from "@pios/contracts";
import { commandClient } from "@pios/platform";
import { allowedTools, createAccounts, RuntimeError } from "@pios/runtime";
import { endpoint } from "../packages/runtime/src/catalog.ts";
import { startHost } from "../apps/desktop/host.ts";
import { installedTools } from "../apps/desktop/tool-definitions.ts";
import { profile } from "./company-support.ts";
import { archive, asset, entry, finished, installed } from "./runtime-cli-fixtures.ts";
import { api, chatReply, configure, environment, model, ok, selection, server, turn } from "./runtime-support.ts";
import { fixture } from "./support.ts";
import { lab, poll } from "./tools-support.ts";

const channelId = "loop";
const local = "http://127.0.0.1:1";
const initial = api(local + "/v1/chat/completions", "openai-compatible");
const replacement = api(local + "/@relay/v1/chat/completions", "openai-compatible");
const update = (channel: ChannelDefinition, expectedRevision: number) =>
  ({ kind: "channel.update", channelId, expectedRevision, channel } as const);
const key = (id: string, secret?: string, proxyId: string | null = null) =>
  ({ id, auth: "api_key", proxyId, ...(secret === undefined ? {} : { secret }) } as const);
const anonymous = { id: "one", auth: "anonymous", proxyId: null } as const;

test("A4 在飞保留旧快照；更新渠道、增删账号、重排轮换均持久化并立即用于新请求", async t => {
  const waiting = Promise.withResolvers<void>(), unblock = Promise.withResolvers<void>();
  const requests: string[] = [];
  const mock = await server(t, async (_body, res, req) => {
    const path = req.url ?? "";
    requests.push(path);
    if (path === "/old") { waiting.resolve(); await unblock.promise; }
    chatReply(res, path);
  });
  const h = environment(t), { runtime: r } = h;
  t.after(() => r.close());
  const old = api(mock.url + "/old"), next = api(mock.url + "/new");
  await configure(r, old);
  const first = turn(h), initialRoute = first.session.context.modelRoute;
  const result = first.session.execute(first.input);
  const revision = () => r.view().revision;
  const verify = () => {
    assert.deepEqual(createAccounts(h.store.instanceId, h.files).view(), r.view());
    assert.equal(first.session.context.abortSignal.aborted, false);
    assert.equal(first.session.context.modelRoute, initialRoute);
  };
  try {
    await waiting.promise;
    await r.change({ ...update(next, revision()), confirmEndpointChange: true });
    verify();
    await r.change({ kind: "channel.put", channel: { ...next, title: "新配置" }, expectedRevision: revision() });
    verify();
    for (const id of ["two", "three"]) {
      await r.change({ kind: "account.put", expectedRevision: revision(), secret: "offline-" + id,
        account: { ...key(id), channel: channelId } });
      verify();
    }
    await r.change({ kind: "account.remove", channel: channelId, accountId: "one", expectedRevision: revision() });
    verify();
    await r.change({ kind: "channel.failover.set", channel: channelId, autoFailover: true,
      order: ["three", "two"], expectedRevision: revision() });
    verify();
    await assert.rejects(r.change(update(old, revision() - 1)), { reason: "stale_settings" });
    assert.equal(r.autoFailover(channelId, initialRoute.accountGeneration), true);
    assert.equal(initialRoute.accountId, "one");
    const second = turn(h);
    assert.equal(second.session.context.modelRoute.accountId, "three");
    assert(second.session.context.modelRoute.accountGeneration > initialRoute.accountGeneration);
    assert.equal((await second.session.execute(second.input)).text, "/new");
  } finally { unblock.resolve(); }
  assert.equal((await result).text, "/old");
  assert.deepEqual(requests, ["/old", "/new"]);
});

test("A1 旧代次遇限额仍可采用新加入的备用；显式强切拦住旧代次", async t => {
  const { files, store, runtime } = environment(t);
  const pool = createAccounts(store.instanceId, files);
  t.after(() => runtime.close());
  await pool.change({ kind: "channel.put", expectedRevision: 0, channel: initial });
  const add = (id: string) => pool.change({ kind: "account.put", account: { ...key(id), channel: channelId },
    secret: "offline-" + id, expectedRevision: pool.view().revision });
  await add("one");
  const old = pool.acquire(selection());
  try {
    await add("two");
    assert(pool.autoFailover(channelId, old.generation));
    pool.markCooldown(channelId, old.entry.scope, "quota_exhausted", 30_000, old.generation);
    assert(pool.hasCandidate(selection(), new Set([old.entry.scope])));
    assert.equal(pool.inspect(selection()).entry.profile.id, "two");
    assert.equal(pool.view().accounts.find(a => a.active)?.id, "two");
    old.assertCurrent();
    const pending = pool.change({ kind: "account.select", channel: channelId, accountId: "two",
      drain: "cancel", expectedRevision: pool.view().revision });
    assert(!pool.autoFailover(channelId, old.generation));
    assert(old.signal.aborted);
    old.release();
    await pending;
    assert(!pool.autoFailover(channelId, old.generation));
    assert(pool.autoFailover(channelId, pool.inspect(selection()).generation));
  } finally { old.release(); }
});

test("渠道及绑定以同一个快照发布：未提交、持久化失败、删除和重建", async t => {
  const { files, runtime, store } = environment(t);
  t.after(() => runtime.close());
  let blob: string | null = null;
  let checkSave: (next: string) => void = () => {};
  const pool = createAccounts(store.instanceId, { ...files, load: () => blob, save(next) { checkSave(next); blob = next; } });
  const missing = { code: "not_found", reason: "unknown_channel" };
  const put = () => pool.change({ kind: "channel.put", channel: initial, expectedRevision: pool.view().revision });
  const remove = () => pool.change({ kind: "channel.remove", channelId, expectedRevision: pool.view().revision });
  checkSave = () => {
    assert.equal(pool.view().channels.length, 0);
    assert.throws(() => pool.inspectRole(selection()), missing);
  };
  await put();
  checkSave = () => {};
  await pool.change({ kind: "account.put", expectedRevision: pool.view().revision,
    account: { channel: channelId, id: "one", auth: "anonymous", proxyId: null } });
  const baseline = pool.view();
  checkSave = () => {
    assert.deepEqual(pool.view(), baseline);
    assert.equal(pool.inspectRole(selection()).sent.provider, channelId);
    throw Error("fixture: save failed");
  };
  await assert.rejects(remove(), /save failed/);
  assert.deepEqual(pool.view(), baseline);
  const lease = pool.acquire(selection());
  await assert.rejects(remove(), /save failed/);
  lease.assertCurrent();
  checkSave = () => { assert.equal(pool.inspectRole(selection()).sent.provider, channelId); };
  await remove();
  assert(lease.signal.aborted);
  assert.throws(lease.assertCurrent, /stale_account/);
  lease.release();
  assert.equal(pool.view().channels.length, 0);
  assert.throws(() => pool.inspect(selection()), missing);
  checkSave = () => { assert.throws(() => pool.inspectRole(selection()), missing); };
  await put();
  assert.equal(pool.view().channels[0]?.id, channelId);
  assert.throws(() => pool.inspect(selection()), { code: "unavailable", reason: "account_unavailable" });
});

test("渠道标题向后兼容，改名和旧表单不改变 ID、密钥归属或改址确认", async t => {
  const f = fixture(t);
  const host = await startHost(f);
  try {
    const call = commandClient(host.bootstrap);
    const first = ok(await call({ kind: "channel.put", expectedRevision: 0, channel: initial }));
    assert.equal(first.channels[0]!.title, channelId);
    const old = ok(await call({ kind: "account.put", expectedRevision: 1, account: { channel: channelId,
      id: "one", auth: "api_key", proxyId: null }, secret: "never-forward" }));
    const titled = { ...initial, title: "自选线路" };
    for (const title of [null, 1, "  ", "a\nb", "\u202e", "x".repeat(97)])
      assert.deepEqual(await call({ ...update(initial, 2), channel: { ...initial, title } } as never), { ok: false, code: "bad_request" });
    const next = ok(await call(update(titled, 2)));
    assert.deepEqual(next.channels, [titled]);
    assert.equal(old.accounts[0]!.profileRef, next.accounts[0]!.profileRef);
    assert.deepEqual(await call(update({ ...replacement, title: "新名称" }, 3)), { ok: false, code: "conflict" });
    assert.deepEqual(await call(update({ ...initial, id: "other" }, 3)), { ok: false, code: "bad_request" });
    assert.deepEqual(ok(await call(update(initial, 3))).channels, [titled]);
  } finally { await host.close(); }
  const again = await startHost(f);
  try { assert.equal(ok(await commandClient(again.bootstrap)({ kind: "runtime.view" })).channels[0]!.title, "自选线路"); }
  finally { await again.close(); }
});

test("地址只允许路径含 @；解析器清洗前就拒绝空认证、控制符、穿越、非法端口及代理中的 @", () => {
  const valid = "https://user.example/@tenant/team@name/v1";
  assert.equal(endpoint(valid).href, valid);
  assert.equal(endpoint(local + "/@anthropic-ai/pkg").pathname, "/@anthropic-ai/pkg");
  for (const bad of ["https://@example.org/", "https://:@example.org/", "https:////@example.org/",
    "https://user@@example.org/", "https://example.org:/", "https://example.org:65536/", local + "?",
    local + "/@path#", local + "/\t@x", local + "/a b", local + "/a\\b", local + "/\u0001secret",
    local + "/@team/..", local + "/../admin", local + "/%2e./admin", local + "/a%2F..%2fsecret",
    local + "/%252e%252E%255cprivate", local + "/\x7f"]) assert.throws(() => endpoint(bad), { code: "bad_request" });
  for (const bad of ["http://@127.0.0.1:1", local + "/@account/..", local + "/@/"])
    assert.throws(() => endpoint(bad, true), { code: "bad_request" });
  for (const port of [0, ...PRODUCT_MANIFEST.forbiddenLegacyPorts])
    assert.throws(() => endpoint("https://example.org:" + port + "/@tenant"), { code: "forbidden_port" });
});

test("Claude Code 作用域安装；坏路径、禁用端口、断线和离线拒绝均返回原错误码", async t => {
  const data = archive({ name: entry, content: "offline program" });
  const scope = "/@anthropic-ai/claude-code-darwin-arm64/-/claude-code-darwin-arm64-2.1.322.tgz";
  const got: string[] = [];
  const { url } = await server(t, (_b, res, req) => {
    got.push(req.url!);
    if (req.url === scope) res.end(data);
    else res.destroy();
  });
  const f = fixture(t);
  const host = await startHost(f, {}, undefined, { mirrors: {
    "claude-code": asset(data, url + scope), codex: asset(data, url + "/@bad/../unsafe"),
    opencode: asset(data, "http://127.0.0.1:0/blocked"), antigravity: asset(data, url + "/lost"),
  } });
  try {
    const call = commandClient(host.bootstrap);
    assert((await installed(call, "claude-code")).installed);
    for (const [channelKind, error] of [["codex", "bad_request"], ["opencode", "forbidden_port"],
      ["antigravity", "transport_failed"]] as const) {
      ok(await call({ kind: "cli.install", channelKind }));
      const result = (await finished(call, channelKind))[channelKind];
      assert.equal(result.progress?.phase, "error");
      assert.equal(result.error, error);
      assert.equal(result.installed, false);
    }
    assert.deepEqual(got, [scope, "/lost", "/lost", "/lost"]);
  } finally { await host.close(); }
  assert.equal(process.env[PRODUCT_MANIFEST.envPrefix + "OFFLINE"], "1");
  const pinned = await startHost(fixture(t));
  try {
    const call = commandClient(pinned.bootstrap);
    for (const channelKind of ["codex", "claude-code"] as const) {
      ok(await call({ kind: "cli.install", channelKind }));
      assert.equal((await finished(call, channelKind))[channelKind].error, "denied");
    }
  } finally { await pinned.close(); }
});

test("主台签名编辑在用渠道：拒绝静默转发旧密钥和移除总经理模型；提交后重开实发新地址、新密钥", async t => {
  const requests: string[] = [];
  const { url } = await server(t, (_body, res, req) => {
    assert.equal(req.headers.authorization, "Bearer new-private-key");
    requests.push(req.method + " " + req.url);
    chatReply(res, "已换址");
  });
  const f = fixture(t);
  const host = await startHost(f);
  const channel = api(url + "/@team/v1/chat/completions", "openai-compatible", [model(), model("added")]);
  let saved;
  try {
    const call = commandClient(host.bootstrap);
    ok(await call({ kind: "channel.put", channel: { ...initial, models: [model(), model("unused")] }, expectedRevision: 0 }));
    const old = ok(await call({ kind: "account.put", expectedRevision: 1, secret: "old-private-key",
      account: { channel: channelId, ...key("one") } }));
    const company = ok(await call({ kind: "company.initialize", setup: {
      executive: profile("总经理", selection()), allowedModels: [{ provider: channelId, model: "chat" }],
    } }));
    const baseline = ok(await call({ kind: "stream.after", cursor: 0 })).frames;
    const cursor = baseline.at(-1)?.seq ?? 0;
    const edit = update(channel, old.revision);
    const conflict = { ok: false, code: "conflict" };
    assert.deepEqual(await call({ kind: "channel.put", expectedRevision: old.revision, channel }), conflict);
    assert.deepEqual(await call(edit), conflict);
    assert.deepEqual(await call({ ...edit, confirmEndpointChange: false }), conflict);
    const invalid = { ok: false, code: "bad_request" };
    assert.deepEqual(await call({ ...edit, headers: {} }), invalid);
    assert.deepEqual(await call({ ...edit, accountUpdates: [{ ...key("one"), scope: "forged" }] }), invalid);
    assert.deepEqual(await call({ ...edit, channel: { ...channel, models: [model("added")] }, confirmEndpointChange: true }), conflict);
    assert.deepEqual(await call({ ...edit, channel: { ...channel, models: [model("added"),
      { ...model(), platform: process.platform === "linux" ? "win32" : "linux" }] }, confirmEndpointChange: true }), conflict);
    assert.deepEqual(ok(await call({ kind: "runtime.view" })), old);
    assert.deepEqual(ok(await call({ kind: "stream.after", cursor })).frames, []);
    saved = ok(await call({ ...edit, accountUpdates: [key("one", "new-private-key")] }));
    assert.equal(saved.revision, old.revision + 1);
    assert.deepEqual(saved.channels, [{ ...channel, title: channel.id }]);
    assert.deepEqual(saved.accounts, [{ ...old.accounts[0], generation: old.accounts[0]!.generation + 1 }]);
    assert.deepEqual(await call({ ...edit, confirmEndpointChange: true }), conflict);
    const frames = ok(await call({ kind: "stream.after", cursor })).frames;
    assert.deepEqual(frames, [{ seq: cursor + 1, kind: "runtime.changed", channel: channelId,
      attempt: 0, runId: null, messageId: null, missionId: null, text: "" }]);
    assert(!JSON.stringify({ saved, frames }).includes("private-key"));
    assert.deepEqual(ok(await call({ kind: "console.snapshot" })).company, company);
    assert.deepEqual(requests, []);
  } finally { await host.close(); }
  const again = await startHost(f);
  try {
    const call = commandClient(again.bootstrap);
    assert.deepEqual(ok(await call({ kind: "runtime.view" })), saved);
    const message = ok(await call({ kind: "message.submit", message: { clientId: "after-edit", content: "测试" } }));
    const output = await poll(async () => ok(await call({ kind: "message.result", messageId: message.id })).outputs[0]);
    assert.equal(output.text, "已换址");
    assert.equal(output.receipt.route.accountId, "one");
    assert(!JSON.stringify(output).includes("private-key"));
    assert.deepEqual(requests, ["POST /@team/v1/chat/completions"]);
  } finally { await again.close(); }
});

test("备用账号也必须换钥或确认；改址清本渠道冷却，保留顺序、首选、作用域、其他渠道与策略", async t => {
  const { runtime: r, store, files } = environment(t);
  await configure(r, initial);
  await r.change({ kind: "account.put", expectedRevision: 2, secret: "backup-key",
    account: { channel: channelId, ...key("two") } });
  await r.change({ kind: "channel.failover.set", channel: channelId, autoFailover: false,
    order: ["two", "one"], expectedRevision: 3 });
  await configure(r, { ...initial, id: "other" });
  for (const a of r.view().accounts) r.markCooldown(a.channel, a.profileRef, "rate_limited");
  const before = r.view(), original = files.load(), notices: string[] = [];
  const off = r.onChange(id => notices.push(id));
  const partial = { ...update(replacement, before.revision), accountUpdates: [key("one", "rotated-key")] };
  for (const command of [partial, { ...partial, accountUpdates: [...partial.accountUpdates, key("two")] }])
    await assert.rejects(r.change(command), { code: "conflict", reason: "endpoint_change_confirmation_required" });
  assert.deepEqual(r.view(), before);
  assert.deepEqual(files.load(), original);
  assert.deepEqual(notices, []);
  const saved = await r.change({ ...partial, confirmEndpointChange: true });
  assert.deepEqual(notices, [channelId]);
  off();
  assert.equal(saved.failover[channelId], false);
  assert.deepEqual(saved.accounts, before.accounts.map(a => a.channel !== channelId ? a :
    { ...a, cooldownUntil: null, cooldownReason: null, health: "unchecked", generation: a.generation + 1,
      quota: { state: "unchecked", reason: "尚未探测额度", source: "active_probe", fetchedAt: null, tier: null, groups: [], balance: null } }));
  const pool = createAccounts(store.instanceId, files);
  assert.equal(pool.inspect(selection()).entry.secret, "backup-key");
  await pool.change({ kind: "account.select", channel: channelId, accountId: "one", drain: "wait", expectedRevision: saved.revision });
  assert.equal(pool.inspect(selection()).entry.secret, "rotated-key");
  await pool.change({ kind: "account.select", channel: channelId, accountId: "two", drain: "wait", expectedRevision: pool.view().revision });
  assert.equal(pool.inspect(selection()).entry.secret, "backup-key");
  const rekeyed = await pool.change({ ...update(initial, pool.view().revision),
    accountUpdates: [key("two", "fresh-two"), key("one", "fresh-one")] });
  assert.equal(pool.inspect(selection()).entry.secret, "fresh-two");
  assert.deepEqual(rekeyed.accounts.map(a => a.profileRef), saved.accounts.map(a => a.profileRef));
});

test("逐项编辑：单换密钥、单改出口、匿名清钥及恢复；不换址不清冷却，固定代理仍不可被改写", async t => {
  const { runtime, store, files } = environment(t);
  await configure(runtime, initial);
  const pool = createAccounts(store.instanceId, files);
  const proxy = { id: "fixed", url: local };
  await pool.change({ kind: "proxy.put", proxy, expectedRevision: 2 });
  const edit = (patch: ReturnType<typeof key> | typeof anonymous) =>
    pool.change({ ...update(initial, pool.view().revision), accountUpdates: [patch] });
  const old = pool.inspect(selection()).entry;
  await edit(key("one", "new-key"));
  assert.equal(pool.inspect(selection()).entry.secret, "new-key");
  await edit(key("one", undefined, "fixed"));
  const route = pool.inspect(selection());
  assert.equal(route.proxy, local + "/");
  assert.equal(route.entry.secret, "new-key");
  assert.equal(route.entry.scope, old.scope);
  assert.equal(route.entry.createdRevision, old.createdRevision);
  await assert.rejects(pool.change({ kind: "proxy.remove", proxyId: "fixed", expectedRevision: 5 }), { code: "conflict" });
  await edit(anonymous);
  assert.equal(pool.inspect(selection()).entry.secret, null);
  assert.equal(pool.inspect(selection()).proxy, null);
  assert(!JSON.stringify(files.load()).includes("new-key"));
  await assert.rejects(edit(key("one")), { reason: "invalid_access_key" });
  await edit(key("one", "restored"));
  pool.markCooldown(channelId, old.scope, "quota_exhausted");
  const saved = await edit(key("one", "rotated"));
  assert.equal(saved.accounts[0]!.cooldownReason, "quota_exhausted");
  assert.equal(saved.accounts[0]!.profileRef, old.scope);
  assert(!JSON.stringify(saved).includes("rotated"));
});

test("仅改协议也必须确认旧密钥；兼容、Messages、Responses 和 Gemini 双向切换，按新协议鉴权", async t => {
  const seen: string[] = [];
  const { url } = await server(t, (_body, res, req) => {
    const { authorization, "x-api-key": messages, "x-goog-api-key": google } = req.headers;
    assert.equal([authorization, messages, google].filter(Boolean).length, 1);
    assert.equal(authorization ?? messages ?? google, authorization ? "Bearer local-only" : "local-only");
    seen.push((messages ? "messages" : google ? "gemini" : "bearer") + " " + req.url);
    res.end('{"data":[{"id":"chat"}]}');
  });
  const { runtime } = environment(t);
  const base = api(url, "openai-compatible");
  await configure(runtime, base);
  for (const kind of ["anthropic", "openai-responses", "gemini", "openai"] as const) {
    const resource = kind === "gemini" ? url + "/v1beta/models/{model}:streamGenerateContent" : url;
    for (const channel of [api(resource, kind), base]) {
      const before = runtime.view();
      runtime.markCooldown(channelId, before.accounts[0]!.profileRef, "rate_limited");
      const edit = update(channel, before.revision);
      await assert.rejects(runtime.change(edit), { code: "conflict", reason: "endpoint_change_confirmation_required" });
      const saved = await runtime.change({ ...edit, confirmEndpointChange: true });
      assert.equal(saved.accounts[0]!.cooldownUntil, null);
      assert.deepEqual(saved.channels, [{ ...channel, title: channel.id }]);
      const channelKind = channel === base ? "openai-compatible" : kind;
      await runtime.discovery({ kind: "channel.test", channelId, channelKind, endpoint: channel.endpoint!,
        modelId: "chat" }, new AbortController().signal);
      const expected = channelKind === "anthropic" ? "messages /v1/models" :
        channelKind === "gemini" ? "gemini /v1beta/models" : "bearer /v1/models";
      assert.deepEqual(seen.splice(0), [expected]);
    }
  }
});

test("拒绝跨渠道、CLI、无效目录、重复与陌生账号、非法密钥及代理；在途不打断，写失败不变更或广播", async t => {
  const { runtime, files, store } = environment(t);
  await configure(runtime, initial);
  const cli = { id: "native", kind: "codex", models: [] } as const;
  await configure(runtime, cli);
  await runtime.change({ kind: "account.put", expectedRevision: 4,
    account: { id: "foreign", channel: cli.id, auth: "managed", proxyId: null } });
  const pool = createAccounts(store.instanceId, { ...files, save() { throw Error("simulated failure"); } });
  const lease = pool.acquire(selection());
  const cmd = { ...update(replacement, 5), confirmEndpointChange: true };
  try {
    await assert.rejects(pool.change(cmd), /simulated failure/);
    lease.assertCurrent();
    assert.equal(lease.signal.aborted, false);
  } finally { lease.release(); }
  const original = files.load(), notifications: string[] = [];
  pool.markCooldown(channelId, lease.entry.scope, "quota_exhausted");
  pool.onChange(id => notifications.push(id));
  const before = pool.view();
  const invalid: readonly SettingsChange[] = [
    { ...cmd, channelId: "missing" }, { ...cmd, channel: { ...initial, id: "other" } },
    { ...cmd, channelId: cli.id, channel: { ...initial, id: cli.id } },
    { ...cmd, channel: { ...cli, id: channelId } }, { ...cmd, channel: { ...initial, models: [] } },
    { ...cmd, channel: { ...initial, models: [model(), model()] } },
    { ...cmd, accountUpdates: [key("one", "valid"), key("one", "other")] },
    { ...cmd, accountUpdates: [key("one", "valid"), key("foreign")] },
    { ...cmd, accountUpdates: [key("one", "valid", "unknown-proxy")] },
    { ...cmd, accountUpdates: [key("one", "bad\nvalue")] }, { ...cmd, accountUpdates: [key("one", "")] },
    { ...cmd, channel: api(local, "anthropic"), accountUpdates: [anonymous] },
  ];
  for (const item of invalid) await assert.rejects(pool.change(item), RuntimeError);
  await assert.rejects(pool.change(cmd), /simulated failure/);
  assert.deepEqual(pool.view(), before);
  assert.deepEqual(files.load(), original);
  assert.deepEqual(notifications, []);
});

test("岗位不得注册、获授或借真实工具网关调用 channel.update，包括双下划线和全角别名", async t => {
  const { open } = await lab(t);
  const { run, role, call, ctx } = open("越权改址", ["workspace.list"]);
  const names = ["channel.update", "channel__update", "ｃｈａｎｎｅｌ．ｕｐｄａｔｅ"];
  const grants = allowedTools({ ...role, toolCaps: names }, run.target, names);
  for (const name of names) {
    assert.throws(() => installedTools([{ name, description: "禁止", authorization: "read",
      inputSchema: { type: "object", properties: {} }, async execute() { assert.fail("owner only"); } }]), /Owner command/);
    assert(!grants.includes(name) && !ctx.toolWhitelist.includes(name));
    await assert.rejects(call(name, update(replacement, 2)), /tool_denied/);
  }
});
