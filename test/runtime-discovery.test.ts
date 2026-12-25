import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { brotliCompressSync, deflateSync, gzipSync } from "node:zlib";
import { openCompany } from "@pios/company";
import type { ApiChannelKind, ApiDiscoveryInput, ChannelDefinition } from "@pios/contracts";
import { commandClient } from "@pios/platform";
import { allowedTools, modelsListUrl, normalizeApiEndpoint } from "@pios/runtime";
import { getResource } from "../packages/runtime/src/transport.ts";
import { startHost } from "../apps/desktop/host.ts";
import { fixture } from "./support.ts";
import { base, chat, deliver, designer, engineer, harness, pool, profile, project, worker } from "./company-support.ts";
import { installedTools } from "../apps/desktop/tool-definitions.ts";
import { api, model, ok, selection, server, until } from "./runtime-support.ts";

type Client = ReturnType<typeof commandClient>;
async function run(t: TestContext, work: (call: Client, root: string) => Promise<void>) {
  const f = fixture(t), host = await startHost(f);
  try { await work(commandClient(host.bootstrap), f.root); } finally { await host.close(); }
}
async function channel(call: Client, def: ChannelDefinition, secret: string, proxyId: string | null = null) {
  const current = ok(await call({ kind: "runtime.view" }));
  const next = ok(await call({ kind: "channel.put", expectedRevision: current.revision, channel: def }));
  return ok(await call({ kind: "account.put", expectedRevision: next.revision, secret,
    account: { channel: def.id, id: "first", auth: "api_key", proxyId } }));
}

test("地址预览：根、前置路径、版本与完整 POST 各自幂等，旧保存契约不依赖自动补全", () => {
  const origin = "https://relay.example.com";
  for (const kind of ["openai", "openai-compatible", "openai-responses", "anthropic", "gemini"] as const) {
    const resource = kind === "gemini" ? "/models/{model}:streamGenerateContent" :
      kind === "anthropic" ? "/messages" : kind === "openai-responses" ? "/responses" : "/chat/completions";
    const version = kind === "gemini" ? "/v1beta" : "/v1";
    for (const prefix of ["", "/relay"]) {
      const full = origin + prefix + version + resource;
      for (const end of ["", "/", version, version + "/", version + resource]) {
        const input = origin + prefix + end;
        assert.equal(normalizeApiEndpoint(kind, input), full);
        assert.equal(modelsListUrl(kind, input), origin + prefix + version + "/models");
      }
    }
  }
  for (const v of ["/v1", "/v3", "/v4"]) {
    const base = "http://127.0.0.1:11434" + v;
    assert.equal(normalizeApiEndpoint("openai-compatible", base), base + "/chat/completions");
    assert.equal(modelsListUrl("openai", base + "/responses"), base + "/models");
    assert.equal(normalizeApiEndpoint("openai-responses", base + "/"), base + "/responses");
  }
  assert.equal(normalizeApiEndpoint("openai", origin + "/chat/completions"), origin + "/chat/completions");
  for (const host of ["responses", "messages", "v1", "v1beta", "v4"]) {
    const start = "https://" + host;
    assert.equal(modelsListUrl("anthropic", start), start + "/v1/models");
    assert.equal(modelsListUrl("openai-responses", start), start + "/v1/models");
    assert.equal(normalizeApiEndpoint("anthropic", start), start + "/v1/messages");
    assert.equal(normalizeApiEndpoint("openai-responses", start), start + "/v1/responses");
    assert.equal(normalizeApiEndpoint("gemini", start), start + "/v1beta/models/{model}:streamGenerateContent");
  }
  for (const bad of ["http://relay.example.com", origin + "?key=x", "https://a:b@relay.example.com",
    "file:///etc/passwd", origin + "#fragment", origin + "/%2fadmin", origin + "/{model}"])
    assert.throws(() => normalizeApiEndpoint("openai", bad));
});

test("双向签名发现与连通测试：五种协议分别鉴权、去重、过滤非法/回显项，只信显式能力", async t => {
  const cases: readonly ApiChannelKind[] = ["openai", "openai-compatible", "openai-responses", "anthropic", "gemini"];
  const key = "unpersisted-test-value";
  const { url } = await server(t, (_body, res, req) => {
    const protocol = req.url!.split("/")[1];
    assert.equal(req.method, "GET");
    assert.equal(req.url, "/" + protocol + (protocol === "gemini" ? "/v1beta/models" : "/v1/models"));
    assert.equal(req.headers["x-api-key"], protocol === "anthropic" ? key : undefined);
    assert.equal(req.headers["anthropic-version"], protocol === "anthropic" ? "2023-06-01" : undefined);
    assert.equal(req.headers["x-goog-api-key"], protocol === "gemini" ? key : undefined);
    assert.equal(req.headers.authorization, protocol === "openai" || protocol === "openai-responses" ? "Bearer " + key : undefined);
    const response = protocol === "gemini" ? { models: [
      { name: "models/z", displayName: "模型 Z", modalities: { input: ["text", "image"] } },
      { name: "models/a" }, { name: "models/z" }, { name: "models/" + key },
    ] } : { data: [
      { id: "z", display_name: "模型 Z", input_modalities: ["image"], supportedReasoningEfforts:
        ["low", "high", "high", { reasoningEffort: "xhigh" }], serviceTiers: [{ id: "priority" }] },
      { id: "a", name: protocol === "openai-compatible" ? "A" : key }, { id: "z" }, { id: "../a" }, { id: "a?token=" + key }, { id: "broken id" },
      { id: protocol === "openai-compatible" ? null : "secret-" + key }, { id: "disabled", hidden: true }, null,
    ] };
    res.end(JSON.stringify(response));
  });
  await run(t, async (call, root) => {
    ok(await call({ kind: "proxy.put", expectedRevision: 0, proxy: { id: "unused", url } }));
    for (const channelKind of cases) {
      const input: ApiDiscoveryInput = { channelKind, endpoint: url + "/" + channelKind, proxyId: null,
        ...(channelKind === "openai-compatible" ? { anonymous: true } : { secret: key }) };
      const found = ok(await call({ kind: "channel.models.discover", ...input }));
      assert.equal(found.modelsUrl, modelsListUrl(channelKind, input.endpoint));
      assert.equal(found.resolvedEndpoint, normalizeApiEndpoint(channelKind, input.endpoint));
      const ids = found.models.map(m => m.id);
      assert.deepEqual(ids, ["a", "z"]);
      assert(!JSON.stringify(found).includes(key));
      const last = found.models.at(-1)!;
      assert.equal(last.supportsImageInput, true);
      assert.equal(last.displayName, "模型 Z");
      if (channelKind !== "gemini") {
        assert.deepEqual(last.exactThinkingLevels, ["low", "high", "xhigh"]);
        assert.equal(last.supportsFast, true);
      }
      assert.equal(found.models[0]!.supportsFast, undefined);
      const checked = ok(await call({ kind: "channel.test", ...input, modelId: "z" }));
      assert(checked.ok && checked.latencyMs >= 0 && checked.modelCount === ids.length);
      assert.equal(checked.resolvedEndpoint, found.resolvedEndpoint);
      assert.deepEqual(await call({ kind: "channel.test", ...input, modelId: "missing" }),
        { ok: false, code: "model_unavailable" });
    }
    assert(!readFileSync(join(root, "runtime-v1.json"), "utf8").includes(key));
    assert.equal(ok(await call({ kind: "runtime.view" })).revision, 1);
  });
});

test("只有旧式服务缺失列表路径时才尝试次路径；拒绝重定向、超限、异常响应、额外字段和外网", async t => {
  const seen: string[] = [];
  const { url } = await server(t, (_body, res, req) => {
    seen.push(req.url!);
    switch (req.url) {
      case "/v1/models": res.writeHead(404).end(); break;
      case "/models": res.end('{"data":[{"id":"chat"}]}'); break;
      case "/auth/v1/models": res.writeHead(401).end("must not appear"); break;
      case "/redirect/v1/models": res.writeHead(307, { Location: url + "/models" }).end(); break;
      case "/large/v1/models": res.end(Buffer.alloc(4 * 1024 * 1024 + 1)); break;
      case "/reject/v1/models": res.end('{"error":{"message":"sensitive"}}'); break;
      case "/not-json/v1/models": res.end("<html>hi</html>"); break;
      default: res.destroy();
    }
  });
  await run(t, async call => {
    const req = { kind: "channel.models.discover", channelKind: "openai", endpoint: url, secret: "test-value" } as const;
    assert.equal(ok(await call(req)).modelsUrl, url + "/models");
    assert.deepEqual(seen, ["/v1/models", "/models"]);
    for (const name of ["auth", "redirect", "large", "reject", "not-json", "disconnect"]) {
      const count = seen.length;
      const code = name === "auth" ? "unauthorized" : name === "disconnect" ? "transport_failed" : "provider_rejected";
      assert.deepEqual(await call({ ...req, endpoint: url + "/" + name }), { ok: false, code });
      assert.equal(seen.length, count + 1);
    }
    assert.deepEqual(await call({ ...req, endpoint: "https://relay.invalid" }), { ok: false, code: "denied" });
    const extra = { ...req, headers: { "x-key": "not allowed" } };
    assert.deepEqual(await call(extra), { ok: false, code: "bad_request" });
    assert.deepEqual(await call({ ...req, anonymous: true }), { ok: false, code: "bad_request" });
  });
});

test("网关忽略 identity：发现、连通检测流式接受 gzip、x-gzip、deflate、br 与原文", async t => {
  const catalog = Buffer.from(JSON.stringify({ data: [{ id: "chat", displayName: "长文本模型" }] }));
  const gzip = gzipSync(catalog);
  const cases = new Map([
    ["identity", catalog], ["gzip", gzip], ["GZip", gzip], ["x-gzip", gzip],
    ["deflate", deflateSync(catalog)], ["br", brotliCompressSync(catalog)],
  ]);
  const { url } = await server(t, (_input, res, req) => {
    assert.equal(req.headers["accept-encoding"], "identity");
    const encoding = req.url!.split("/")[1]!;
    const data = cases.get(encoding)!;
    res.setHeader("Content-Encoding", encoding);
    res.write(data.subarray(0, 3));
    res.end(data.subarray(3));
  });
  await run(t, async call => {
    for (const kind of cases.keys()) {
      const args = { channelKind: "openai-compatible", endpoint: url + "/" + kind, anonymous: true } as const;
      const found = ok(await call({ kind: "channel.models.discover", ...args }));
      assert.deepEqual(found.models, [{ id: "chat", displayName: "长文本模型" }]);
      assert.equal(ok(await call({ kind: "channel.test", ...args, modelId: "chat" })).modelCount, 1);
    }
  });
});

test("按解压后字节计数：恰好 4 MiB 可读，多一个字节、损坏流、叠加或未知编码均拒绝且不重试", async t => {
  const limit = 4 * 1024 * 1024;
  const body = Buffer.alloc(limit + 1, 32);
  body.write('{"data":[{"id":"exact"}]}');
  const exact = gzipSync(body.subarray(0, limit)), over = gzipSync(body);
  assert(over.length < 8192);
  const cases = new Map<string, [string, Buffer]>([
    ["exact", ["gzip", exact]], ["over", ["gzip", over]], ["truncated", ["gzip", exact.subarray(0, -4)]],
    ["broken", ["br", Buffer.from("invalid stream")]], ["stack", ["gzip, br", exact]],
    ["unknown", ["zstd", Buffer.from('{"data":[]}')]],
  ]);
  let calls = 0;
  const { url } = await server(t, (_input, res, req) => {
    calls++;
    const [encoding, bytes] = cases.get(req.url!.split("/")[1]!)!;
    res.writeHead(200, { "Content-Encoding": encoding, "Content-Length": bytes.length });
    res.end(bytes);
  });
  await run(t, async call => {
    for (const name of cases.keys()) {
      const found = await call({ kind: "channel.models.discover", channelKind: "openai", endpoint: url + "/" + name });
      if (name === "exact") assert.deepEqual(ok(found).models, [{ id: "exact" }]);
      else assert.deepEqual(found, { ok: false, code: "provider_rejected" }, name);
    }
    assert.equal(calls, cases.size);
  });
});

test("分块压缩响应没有长度和结束帧：读超限、主动取消、超时都当场断开连接", async t => {
  const compressed = gzipSync(Buffer.alloc(4 * 1024 * 1024 + 1, 32));
  const prefix = gzipSync('{"data":[]}').subarray(0, -4);
  let closed = 0;
  const { url } = await server(t, (_input, res, req) => {
    const fallback = setTimeout(() => res.destroy(), 4000);
    res.once("close", () => { clearTimeout(fallback); closed++; });
    res.writeHead(200, { "Content-Encoding": "gzip" });
    res.write(req.url === "/v1/models" ? compressed : prefix);
  });
  await run(t, async call => {
    const result = await call({ kind: "channel.models.discover", channelKind: "openai", endpoint: url });
    assert.deepEqual(result, { ok: false, code: "provider_rejected" });
    await until(() => closed === 1);
  });
  for (const cancel of [true, false]) {
    const stop = new AbortController();
    const reason = new Error("cancelled in consumer");
    let received = 0;
    const attempt = getResource(url + "/partial", null, {}, stop.signal, cancel ? 3000 : 500, async body => {
      for await (const part of body) {
        assert(Buffer.isBuffer(part));
        received += part.length;
        if (cancel) stop.abort(reason);
      }
    }, true);
    if (cancel) await assert.rejects(attempt, error => error === reason);
    else await assert.rejects(attempt, { code: "request_timeout" });
    assert(received > 0);
    await until(() => closed === (cancel ? 2 : 3));
  }
});

test("编辑中拉模型与测连通：改址或改协议不默借旧密钥，新密钥和匿名只用于这一次", async t => {
  const requests: { path: string; bearer?: string; key?: string }[] = [];
  const serve = () => server(t, (_body, res, req) => {
    assert.equal(req.method, "GET");
    const { authorization, "x-api-key": key } = req.headers;
    requests.push({ path: req.url!, ...(authorization ? { bearer: authorization } : {}), ...(key ? { key: String(key) } : {}) });
    res.end('{"data":[{"id":"chat"}]}');
  });
  const old = await serve(), target = await serve();
  await run(t, async (call, root) => {
    const stored = await channel(call, api(old.url, "openai-compatible"), "stored-only");
    const path = join(root, "runtime-v1.json");
    const initial = readFileSync(path);
    for (const kind of ["channel.models.discover", "channel.test"] as const) {
      const input = { kind, channelId: "loop", accountId: "first", endpoint: target.url + "/@relay",
        channelKind: "openai-compatible" } as const;
      const protocol = { ...input, channelKind: "anthropic", endpoint: old.url } as const;
      for (const request of [input, protocol]) {
        assert.deepEqual(await call(request), { ok: false, code: "conflict" });
        assert.deepEqual(await call({ ...request, confirmEndpointChange: false }), { ok: false, code: "conflict" });
        assert.deepEqual(await call({ ...request, secret: "" }), { ok: false, code: "bad_request" });
      }
      assert.deepEqual(requests, []);
      for (const request of [
        { ...input, secret: "new-only" }, { ...input, anonymous: true, confirmEndpointChange: true },
        { ...input, confirmEndpointChange: true }, { ...protocol, secret: "new-only", confirmEndpointChange: true },
        { ...protocol, confirmEndpointChange: true }, { ...input, endpoint: old.url },
      ]) {
        const result = ok(await call(request));
        assert(!/stored-only|new-only/.test(JSON.stringify(result)));
      }
      assert.deepEqual(requests.splice(0), [
        { path: "/@relay/v1/models", bearer: "Bearer new-only" }, { path: "/@relay/v1/models" },
        { path: "/@relay/v1/models", bearer: "Bearer stored-only" }, { path: "/v1/models", key: "new-only" },
        { path: "/v1/models", key: "stored-only" }, { path: "/v1/models", bearer: "Bearer stored-only" },
      ]);
    }
    assert.deepEqual(ok(await call({ kind: "runtime.view" })), stored);
    assert.deepEqual(readFileSync(path), initial);
  });
});

test("已存账号默认只发往原渠道、原协议和绑定出口；真实 CONNECT 成功/断线，绝不尝试直连", async t => {
  let direct = 0, tunnels = 0, enabled = true, compressed = false;
  const provider = await server(t, (_body, res) => { direct++; res.end('{"data":[]}'); });
  const proxy = await server(t, () => { assert.fail("not CONNECT"); });
  const secret = "proxy-only-value";
  proxy.h.on("connect", (request, socket) => {
    tunnels++;
    assert.equal(request.url, new URL(provider.url).host);
    assert.equal(request.headers.authorization, undefined);
    if (!enabled) { socket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n"); return; }
    socket.on("error", () => socket.destroy());
    socket.once("data", data => {
      const get = data.toString("latin1");
      assert.match(get, /^GET \/v1\/models /);
      assert(get.includes("Bearer " + secret));
      const response = '{"data":[{"id":"chat"}]}';
      if (compressed) {
        const body = gzipSync(response);
        socket.write("HTTP/1.1 200 OK\r\nContent-Encoding: gzip\r\nConnection: close\r\nContent-Length: " + body.length + "\r\n\r\n");
        socket.end(body);
        return;
      }
      socket.end("HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: " + response.length + "\r\n\r\n" + response);
    });
    socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
  });
  await run(t, async call => {
    ok(await call({ kind: "proxy.put", expectedRevision: 0, proxy: { id: "fixed", url: proxy.url } }));
    const stored = await channel(call, api(provider.url), secret, "fixed");
    assert.equal(stored.channels[0]!.endpoint, provider.url);
    const req = { kind: "channel.test", channelKind: "openai", channelId: "loop", endpoint: provider.url } as const;
    for (const change of [{ proxyId: null }, { endpoint: provider.url + "/different" }, { endpoint: proxy.url },
      { channelKind: "anthropic" as const }]) {
      assert.deepEqual(await call({ ...req, ...change }), { ok: false, code: "conflict" });
    }
    assert.deepEqual(await call({ ...req, proxyId: null, confirmEndpointChange: true, endpoint: provider.url + "/new" }),
      { ok: false, code: "conflict" });
    assert.deepEqual(await call({ ...req, accountId: "ghost" }), { ok: false, code: "not_found" });
    assert.equal(tunnels, 0);
    assert.equal(ok(await call({ ...req, accountId: "first" })).modelCount, 1);
    compressed = true;
    assert.equal(ok(await call(req)).modelCount, 1);
    enabled = false;
    assert.deepEqual(await call(req), { ok: false, code: "proxy_unavailable" });
    assert.equal(tunnels, 3);
    assert.equal(direct, 0);
  });
});

test("探测在途可改渠道，整删显式中止；完成后安全移除账号及绑定，同名重建绝不复用密钥", async t => {
  const unblock = Promise.withResolvers<void>();
  let first = true;
  const provider = await server(t, async (_body, res, req) => {
    if (first) {
      assert.equal(req.headers.authorization, "Bearer temporary-local");
      first = false;
      await unblock.promise;
    } else assert.equal(req.headers.authorization, undefined);
    res.end('{"data":[{"id":"a"}]}');
  });
  await run(t, async (call, root) => {
    const saved = await channel(call, api(provider.url), "temporary-local");
    const pending = call({ kind: "channel.models.discover", channelKind: "openai", channelId: "loop", endpoint: provider.url });
    const remove = { kind: "channel.remove", expectedRevision: saved.revision, channelId: "loop" } as const;
    try {
      await until(() => !first);
      const updated = ok(await call({ ...remove, kind: "channel.update", channel: api(provider.url + "/new"),
        confirmEndpointChange: true }));
      assert.equal(updated.revision, saved.revision + 1);
      ok(await call({ ...remove, expectedRevision: updated.revision }));
    } finally { unblock.resolve(); }
    assert.equal((await pending).ok, false);
    const result = ok(await call({ kind: "runtime.view" }));
    assert.equal(result.accounts.length + result.channels.length, 0);
    assert.deepEqual(await call(remove), { ok: false, code: "conflict" });
    assert(!readFileSync(join(root, "runtime-v1.json"), "utf8").includes("temporary-local"));
    assert.equal(ok(await call({ kind: "channel.put", channel: api(provider.url), expectedRevision: result.revision }))
      .accounts.length, 0);
    ok(await call({ kind: "channel.test", channelKind: "openai", endpoint: provider.url, channelId: "loop", anonymous: true }));
  });
});

test("总经理与启用清单引用的渠道不能删除；切换并取消启用后才可移除", async t => {
  const endpoint = "http://127.0.0.1:11434/v1/chat/completions";
  await run(t, async call => {
    const first = selection();
    const next = selection({ provider: "second" });
    await channel(call, api(endpoint), "local-a");
    const view = await channel(call, { id: "second", kind: "openai", endpoint, models: [model()] }, "local-b");
    const company = ok(await call({ kind: "company.initialize", setup: { allowedModels: [
      { provider: "loop", model: "chat" }, { provider: "second", model: "chat" }], executive: profile("总经理", first) } }));
    const remove = { kind: "channel.remove", channelId: "loop", expectedRevision: view.revision } as const;
    assert.deepEqual(await call(remove), { ok: false, code: "conflict" });
    const snap = ok(await call({ kind: "console.snapshot" }));
    ok(await call({ kind: "executive.configure", expectedRev: snap.executive.rev, selection: next }));
    assert.deepEqual(await call(remove), { ok: false, code: "conflict" });
    ok(await call({ kind: "company.models", expectedRulesEpoch: company.rulesEpoch, models: [{ provider: "second", model: "chat" }] }));
    assert.equal(ok(await call(remove)).channels.length, 1);
  });
});

test("仅被在岗主管或员工占用的渠道：移出启用清单仍禁止删除，封存部门后可独立删除", async t => {
  const f = fixture(t);
  const store = openCompany(f);
  const refs = [engineer, designer];
  try {
    store.initializeCompany({ executive: profile("总经理"), allowedModels: pool });
    const p = project(store, "部门占用");
    deliver(store, p, worker(store, p), "已交付");
    store.setAllowedModels([{ provider: base.provider, model: base.model }], store.getCompany().rulesEpoch);
  } finally { store.close(); }
  const before = await startHost(f);
  try {
    const call = commandClient(before.bootstrap);
    for (const { provider, model: id } of refs) {
      const saved = await channel(call, {
        id: provider, kind: "openai", endpoint: "http://127.0.0.1:11434", models: [model(id)],
      }, "local-only");
      const edit = { kind: "channel.update", channelId: provider, expectedRevision: saved.revision } as const;
      const def = { ...api("http://127.0.0.1:11434/@other"), id: provider };
      assert.deepEqual(await call({ ...edit, channel: def, confirmEndpointChange: true }), { ok: false, code: "conflict" });
      assert.deepEqual(await call({ kind: "channel.remove", channelId: provider, expectedRevision: saved.revision }),
        { ok: false, code: "conflict" });
      ok(await call({ ...edit, channel: { ...def, models: [model(id), model()] }, confirmEndpointChange: true }));
    }
  } finally { await before.close(); }
  const reopened = openCompany(f);
  try {
    const actor = chat(reopened, "封存部门");
    const department = reopened.getDepartmentViews()[0]!;
    reopened.archiveDepartment(actor.id, department.id, department.rev);
    reopened.finishRun(actor.id);
  } finally { reopened.close(); }
  const after = await startHost(f);
  try {
    const call = commandClient(after.bootstrap);
    let view = ok(await call({ kind: "runtime.view" }));
    for (const { provider } of refs)
      view = ok(await call({ kind: "channel.remove", channelId: provider, expectedRevision: view.revision }));
    assert.equal(view.channels.length + view.accounts.length, 0);
    assert.equal(ok(await call({ kind: "artifact.list" })).length, 1);
  } finally { await after.close(); }
});

test("主台专有渠道命令：岗位工具表和真实网关都不能用同名、线名或全角别名冒充登录、删除和测密钥", t => {
  const store = harness(t).store;
  const run = worker(store, project(store, "渠道控制保护")).employee;
  const role = store.getRoleVersion(run.roleVersionId);
  const names = ["cli.install", "cli__login__start", "ｃｌｉ．logout", "channel.remove", "channel.update", "channel.models.discover",
    "channel.test", "runtime.view", "account.put", "proxy.remove"];
  for (const name of names) {
    assert.throws(() => installedTools([{ name, description: "替身", authorization: "read",
      inputSchema: { type: "object", properties: {} }, async execute() { assert.fail("owner only"); } }]), /Owner command/);
  }
  const toolCaps = ["workspace.list", ...names];
  const tools = allowedTools({ ...role, toolCaps }, run.target, toolCaps);
  assert(tools.includes("workspace.list"));
  assert(!tools.some(n => names.includes(n)));
});
