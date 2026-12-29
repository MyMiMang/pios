import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { PRODUCT_MANIFEST, validPort, type HindsightPatch, type HindsightStatus } from "@pios/contracts";
import { departmentSemanticNamespace, semanticNamespace } from "@pios/learning";
import { commandClient } from "@pios/platform";
import { allowedTools } from "@pios/runtime";
import { startHost } from "../apps/desktop/host.ts";
import { installedTools } from "../apps/desktop/tool-definitions.ts";
import pins from "../packages/platform/src/hindsight-releases.json" with { type: "json" };
import { projectText, type HindsightFixture } from "../packages/platform/src/hindsight-install.ts";
import { openCompany } from "@pios/company";
import { first, pool, profile } from "./company-support.ts";
import { ledger, put, returned } from "./learning-support.ts";
import { archive, quote, type Client } from "./runtime-cli-fixtures.ts";
import { api, array, chatReply, obj, ok, selection, server, until, type Json } from "./runtime-support.ts";
import { fixture, repo } from "./support.ts";
import { hash, zip } from "./tools-driver-support.ts";
import { lab, poll } from "./tools-support.ts";

const version = "0.13.7", rank = "ms-marco-MultiBERT-L-12";
const read = (root: string, name: string) => readFileSync(join(root, name), "utf8");
const stamp = (root: string, name: string, value: string | Buffer = "yes") =>
  writeFileSync(join(root, name), value, { mode: 0o600 });
const trace = (root: string) => existsSync(join(root,"trace"))
  ? read(root, "trace").trim().split("\n").map(line => obj(JSON.parse(line))) : [];
const gone = (pid: number) => {
  try { process.kill(pid, 0); return false; }
  catch (err) { return (err as NodeJS.ErrnoException).code === "ESRCH"; }
};
const status = async (call: Client) => ok(await call({ kind: "memory.hindsight.status" }));
const patch = async (call: Client, patch: HindsightPatch) => ok(await call({ kind: "memory.hindsight.configure", patch }));
const wait = (call: Client, done: (s: HindsightStatus) => boolean = () => true) => poll(async () => {
  const view = await status(call);
  if (!view.operation && done(view)) return view;
});
const start = async (call: Client) => ok(await call({ kind: "memory.hindsight.start" }));
const stop = async (call: Client) => ok(await call({ kind: "memory.hindsight.stop" }));
const install = async (call: Client) => {
  const accepted = ok(await call({ kind: "memory.hindsight.install" }));
  assert.equal(accepted.operation, "install");
  assert.equal(accepted.state, "installing");
};
const query = { kind: "memory.search", layer: "company", query: "无字面关联" } as const;
const add = (expectedRulesEpoch: number, content: string) => ({ kind: "rule.put", companyKind: "rule",
  title: "测试规则", expectedRulesEpoch, content } as const);
const checkNoStage = (root: string) => assert(!readdirSync(root).some(name => name.startsWith(".install-")));

async function distribution(t: TestContext, wheel = false, corrupt = false) {
  const script = "#!/bin/sh\nexec " + [process.execPath, join(repo,"test","fixtures","hindsight-uv.mjs")]
    .map(quote).join(" ") + ' "$0" "$@"\n';
  const entry = "uv-test/uv", file = "uv-0.13.7-fixture.whl";
  const tar = archive({ name: entry, content: script });
  const whl = zip({ name: "uv-" + version + ".data/scripts/uv", contents: script },
    { name: "uv-0.13.7.dist-info/RECORD" });
  const seen: string[] = [];
  const { url } = await server(t, (_body, res, req) => {
    seen.push(req.url!);
    assert(!req.headers.authorization);
    if (req.url === "/git" && wheel) { res.destroy(); return; }
    if (req.url === "/simple/uv/") {
      res.end('<a href="/files/' + file + '#sha256=ignored">' + file + '</a>'); return;
    }
    assert.equal(req.url, wheel ? "/files/" + file : "/git");
    const bytes = Buffer.from(wheel ? whl : tar);
    if (corrupt) bytes[11] = bytes[11]! ^ 1;
    res.end(bytes);
  });
  const injected: HindsightFixture = { origin: url, healthMs: 50, release: {
    url: url + "/git", sha256: hash(tar), entry, wheel: file, wheelSha256: hash(whl),
  } };
  return { injected, seen, file };
}

async function local(t: TestContext, wheel = false, corrupt = false) {
  let handle: Awaited<ReturnType<typeof startHost>> | undefined;
  t.after(async () => handle?.close());
  const f = fixture(t), root = join(f.root, "hindsight");
  const { injected, seen, file } = await distribution(t, wheel, corrupt);
  const open = async () => {
    handle = await startHost(f, {}, undefined, undefined, undefined, injected);
    return commandClient(handle.bootstrap);
  };
  const call = await open();
  assert.equal((await status(call)).state, "off");
  assert.deepEqual(seen, []);
  assert(!existsSync(root));
  mkdirSync(root, { mode: 0o700 });
  stamp(root, "rank.zip", zip({ name: rank + "/model.onnx" }, { name: rank + "/tokenizer.json" }));
  return { call, root, open, close: () => handle!.close(), seen, file };
}
test("五个平台双渠道固定摘要；首次宿主不拉包、不创建运行目录、不启动", async t => {
  assert.equal(pins.version, version);
  assert.deepEqual(Object.keys(pins.assets).sort(), ["darwin-arm64","darwin-x64","linux-arm64","linux-x64","win32-x64"]);
  const hashes = new Set<string>();
  for (const pin of Object.values(pins.assets)) {
    assert(pin.url.startsWith("https://github.com/astral-sh/uv/releases/download/" + version + "/"));
    assert(pin.wheel.startsWith("uv-" + version + "-") && pin.wheel.endsWith(".whl"));
    for (const digest of [pin.sha256, pin.wheelSha256]) { assert.match(digest, /^[0-9a-f]{64}$/); hashes.add(digest); }
  }
  assert.equal(hashes.size, 10);
  const { call, seen } = await local(t);
  assert.equal((await patch(call, { enabled: true })).state, "not_installed");
  assert.equal((await start(call)).lastError, "not_installed");
  assert.equal((await status(call)).installed, false);
  assert.deepEqual(seen, []);
});
test("GitHub 三次断线后走简单索引和 wheel；隔离 Python、自动切源、平铺模型与重排器", async t => {
  const { call, root, seen, file } = await local(t, true);
  stamp(root,"fallback");
  const pollutants = ["PYTHONPATH","VIRTUAL_ENV","CONDA_PREFIX","PIP_INDEX_URL","UV_INDEX","HF_TOKEN",
    "HUGGINGFACE_HUB_TOKEN","TRANSFORMERS_CACHE","HINDSIGHT_API_LLM_API_KEY","OPENAI_API_KEY","XDG_FAKE"];
  const before = pollutants.map(key => process.env[key]);
  try {
    for (const key of pollutants) process.env[key] = "FORBIDDEN_FIXTURE_VALUE";
    await install(call);
    const ready = await wait(call);
    assert.equal(ready.lastError, null, JSON.stringify(ready));
    assert(ready.installed && ready.uvInstalled && ready.envInstalled && ready.embeddingReady && ready.rerankerReady);
    assert.equal(ready.progress?.phase, "ready");
  } finally {
    pollutants.forEach((key,i) => {
      if (before[i] === undefined) delete process.env[key]; else process.env[key] = before[i];
    });
  }
  assert.deepEqual(seen, ["/git","/git","/git","/simple/uv/","/files/" + file]);
  assert.deepEqual(trace(root).map(row => row.hf), ["https://huggingface.co","https://hf-mirror.com"]);
  assert.equal(read(root,"project/pyproject.toml"), projectText);
  assert.equal(read(root,"project/.python-version"), "3.12\n");
  assert.equal(lstatSync(root).mode & 0o777, 0o700);
  for (const name of ["uv/current.json","uv/0.13.7/uv","models/onnx/intfloat/multilingual-e5-small/onnx/model.onnx",
    "project/.pios-installed","models/flashrank/" + rank + "/model.onnx"]) assert(lstatSync(join(root,name)).isFile());
  assert(!existsSync(join(root,"port")));
  checkNoStage(root);
  const page = ok(await call({ kind: "stream.after", cursor: 0 }));
  assert(page.frames.length >= 3);
  for (const row of page.frames) assert.deepEqual(row, { seq: row.seq, kind: "hindsight.changed", runId: null,
    attempt: 0, messageId: null, missionId: null, text: "" });
});

for (const wheel of [false,true]) test((wheel ? "wheel" : "GitHub") + " 替换一字节即拒绝，不执行、不换源", async t => {
  const { call, root, seen } = await local(t, wheel, true);
  await install(call);
  const result = await wait(call);
  assert.equal(result.lastError,"integrity_mismatch");
  assert(!result.uvInstalled && !result.installed && !trace(root).length);
  assert.equal(seen.length, wheel ? 5 : 1);
  checkNoStage(root);
});
test("取消真实子进程，安装操作互斥，回收暂存与进程组", async t => {
  const { call, root } = await local(t);
  stamp(root, "stall");
  await install(call);
  await until(() => !!trace(root)[0]?.sync);
  const pid = Number(first(trace(root)).sync);
  assert(!gone(pid));
  assert.deepEqual(await call({ kind: "memory.hindsight.install" }), { ok: false, code: "busy" });
  const result = ok(await call({ kind: "memory.hindsight.cancel" }));
  assert.equal(result.lastError, "cancelled");
  assert.equal(result.operation, null);
  assert(!result.installed && gone(pid));
  checkNoStage(root);
});
test("本机随机回环端口、正反鉴权、无模型 503、宿主重开自启、停机后换向量模型", async t => {
  const { call, root, close, open, seen } = await local(t);
  await patch(call, { enabled: true, reranker: "off" });
  await install(call);
  const result = await wait(call, s => s.state !== "off");
  assert.equal(result.state, "ready", JSON.stringify(result));
  const rows = trace(root), port = Number(read(root,"port")), profile = rows.find(r => r.port);
  assert(validPort(port) && profile && profile.rank === "rrf");
  const bridge = new URL(String(profile.bridge));
  assert(validPort(Number(bridge.port)) && Number(bridge.port) !== port);
  assert.deepEqual(rows.filter(r => r.bridgeCode).map(r => r.bridgeCode),[401,503]);
  assert(rows.some(r => r.denied === "/v1/default/banks"));
  for (const path of ["/health","/v1/version","/v1/default/banks"]) assert(rows.some(r => r.path === path));
  const pid = Number(rows.find(r => r.serving)?.serving);
  await close();
  assert(gone(pid) && trace(root).some(r => r.stopped === port));
  await assert.rejects(fetch(bridge, { signal: AbortSignal.timeout(500) }));
  const again = await open();
  await wait(again, s => s.state === "ready");
  assert.equal(trace(root).filter(r => r.serving).length, 2);
  assert.deepEqual(seen, ["/git"]);
  mkdirSync(join(root, "home/.pg0"), { mode: 0o700 });
  const next = await patch(again, { embeddingModel: "BAAI/bge-m3" });
  assert(!next.embeddingReady && !next.installed);
  assert.equal(next.state, "not_installed");
  assert(!existsSync(join(root, "home/.pg0")));
  assert.equal(trace(root).filter(r => r.stopped).length, 2);
  await install(again);
  await wait(again, s => s.state === "ready");
  assert.deepEqual(seen, ["/git"]);
  assert.equal((await stop(again)).state, "off");
  assert(trace(root).filter(r => r.serving).every(r => gone(Number(r.serving))));
});
test("无鉴权服务不能冒充本地实例，握手失败后立即停服务与桥接", async t => {
  const { call, root } = await local(t);
  stamp(root, "public");
  await install(call);
  assert((await wait(call)).installed);
  await patch(call, { enabled: true });
  const view = await start(call);
  assert.equal(view.lastError, "identity_mismatch");
  assert.equal(view.state, "down");
  assert(trace(root).some(row => row.stopped));
  assert(gone(Number(trace(root).find(row => row.serving)?.serving)));
});
test("受限模型桥接只用宿主租约；供应商密钥不进入 uv、配置或回执，不注册工具", async t => {
  const { call, root } = await local(t);
  const key = "FORBIDDEN_FIXTURE_VALUE";
  let requests = 0;
  const provider = await server(t, (body, res, req) => {
    assert.equal(req.headers.authorization, "Bearer " + key);
    assert.equal(body.model, "chat");
    assert(!body.tools && JSON.stringify(body.messages).includes("核对并归纳"));
    requests++;
    chatReply(res, '{"facts":[]}');
  });
  ok(await call({ kind: "channel.put", channel: api(provider.url), expectedRevision: 0 }));
  ok(await call({ kind: "account.put", expectedRevision: 1, account: {
    channel: "loop", id: "a", auth: "api_key", proxyId: null }, secret: key }));
  await patch(call, { enabled: true, llmModel: { provider: "loop", model: "chat" } });
  await install(call);
  const ready = await wait(call, s => s.state !== "off");
  assert.equal(ready.state, "ready", JSON.stringify(ready));
  assert.equal(requests, 1);
  assert.equal(trace(root).find(v => v.bridgeCode === 200)?.response, '{"facts":[]}');
  assert(!JSON.stringify(ready).includes(key) && !read(root,"config.json").includes(key));
  await stop(call);
});

async function peer(t: TestContext) {
  const key = "REMOTE_TEST_CAPABILITY";
  const calls: { path: string; method: string; auth: boolean; data: Json }[] = [];
  const items: Json[] = [];
  const documents = new Map<string, Json>(), operations = new Set<string>();
  const behavior = { offline: false, insecure: false, stale: false, metadata: false, hold: false, cut: false,
    version: { api_version: "1.3.0", features: { llm_trace: false } } as Json };
  let release: (() => void) | undefined;
  const { url } = await server(t, async (data, res, req) => {
    const path = req.url!, method = req.method!, auth = req.headers.authorization === "Bearer " + key;
    calls.push({ path, method, auth, data });
    if (behavior.offline) { res.destroy(); return; }
    if (!auth && !behavior.insecure) { res.writeHead(403).end(); return; }
    res.setHeader("Content-Type","application/json");
    if (path === "/health") res.end('{"status":"ok"}');
    else if (path === "/v1/version") res.end(JSON.stringify(behavior.version));
    else if (path === "/v1/default/banks") res.end('{"banks":[]}');
    else if (path.includes("/operations/")) {
      const operation_id = path.split("/")[6];
      assert(operation_id && operations.has(operation_id));
      if (method === "DELETE") {
        assert(path.endsWith("/delete")); operations.delete(operation_id);
        res.end(JSON.stringify({ operation_id, success: true }));
      } else {
        assert.equal(method, "GET");
        res.end(JSON.stringify({ operation_id, operation_type: "retain", status: "completed" }));
      }
    } else if (method === "DELETE") {
      documents.delete(path);
      res.writeHead(404).end();
    } else if (method === "GET" && path.includes("/documents/")) {
      if (documents.has(path)) res.end(JSON.stringify(documents.get(path)));
      else res.writeHead(404).end();
    }
    else if (method === "PUT") {
      assert(data.retain_mission && data.reflect_mission);
      res.end("{}");
    } else if (path.endsWith("/memories")) {
      assert.equal(method, "POST");
      assert.equal(data.async, true);
      const item = obj(first(array(data.items)));
      assert.match(String(item.document_id), /^[a-f0-9]{64}$/);
      const meta = obj(item.metadata);
      assert.deepEqual(Object.keys(meta).sort(), ["layer","normalizedDigest","sourceMemoryId","version"]);
      assert.deepEqual(item.tags, [meta.layer]);
      items.push(item);
      assert(typeof data.operation_id === "string");
      operations.add(data.operation_id);
      documents.set(path.replace(/memories$/, "documents/" + item.document_id), {
        id: item.document_id, bank_id: path.split("/")[4], original_text: item.content,
      });
      res.end(JSON.stringify({ operation_id: data.operation_id }));
    } else {
      assert(path.endsWith("/memories/recall") && method === "POST");
      assert(data.query && data.max_tokens && data.budget);
      if (behavior.hold) await new Promise<void>(done => {
        release = done;
        res.once("close", () => { behavior.cut = true; done(); });
      });
      // Never forget old rows and return hits from the wrong bank to exercise both guards.
      res.end(JSON.stringify({ results: items.map(item => ({
        ...(behavior.metadata ? {} : { document_id: item.document_id }),
        metadata: behavior.stale ? { ...obj(item.metadata), version: "old" } : item.metadata,
        text: "远程未核验文字绝不能注入本地",
      })) }));
    }
  });
  return { behavior, calls, items, key, url, unblock: () => release?.(), patch: {
    mode: "remote", enabled: true, remoteUrl: url, remoteKey: key,
  } as const };
}

async function seeded(t: TestContext, privateData = false) {
  let handle: Awaited<ReturnType<typeof startHost>> | undefined;
  t.after(async () => handle?.close());
  const remote = await peer(t), f = fixture(t);
  // Use the same UTC clock before and after the real host takes ownership of this ledger.
  const h = { f, store: openCompany(f) };
  t.after(() => h.store.close());
  h.store.initializeCompany({ executive: profile("总经理"), allowedModels: pool });
  const entry = put(h.store);
  const review = privateData ? returned(h.store) : null;
  const l = ledger(h.store);
  const bank = semanticNamespace(h.store.instanceId, l.plan(query), "company");
  const inner = review && semanticNamespace(h.store.instanceId, l.plan({ kind: "memory.search", query: "",
    scope: review.scope }), "private");
  const shared = semanticNamespace(h.store.instanceId, l.plan({ ...query, layer: "published" }), "published");
  const group = review && departmentSemanticNamespace(h.store.instanceId, entry.scope.companyId, review.scope.departmentId);
  h.store.close();
  const { injected } = await distribution(t);
  const open = async () => {
    handle = await startHost(h.f, {}, undefined, undefined, undefined, injected);
    return commandClient(handle.bootstrap);
  };
  const call = await open();
  return { call, open, close: () => handle!.close(), entry, remote, review, bank, inner, shared, group,
    root: join(h.f.root, "hindsight") };
}
const synced = (call: Client, count: number) => wait(call, s =>
  s.state === "ready" && s.syncedCount === count && !s.pendingSync);
test("远端未证明 1.3.0 已禁用原文轨迹时，主台说明拒绝原因且不发任何记忆或查询", async t => {
  const { call, remote } = await seeded(t);
  await patch(call, remote.patch);
  for (const version of [{}, { api_version: "1.3.0" }, { api_version: "1.3.0", features: {} },
    { api_version: "1.3.0", features: { llm_trace: true } },
    { api_version: "1.3.0", features: { llm_trace: "false" } }, { api_version: "1.2.0", features: { llm_trace: false } }]) {
    remote.behavior.version = version;
    const result = await start(call);
    assert.equal(result.state, "down"); assert.equal(result.lastError, "denied");
    assert.match(result.lastErrorDetail ?? "", /轨迹/);
    assert.equal(result.pendingSync, 1); assert.equal(result.syncedCount, 0);
    ok(await call(query));
    assert(remote.calls.every(c => c.method === "GET"));
  }
  remote.behavior.version = { api_version: "1.3.0", features: { llm_trace: false } };
  assert.equal((await start(call)).state, "ready"); await synced(call, 1);
});

test("远程密钥加密且绑定地址，关闭不联网，重开保留；拒绝非法配置和不鉴权的服务", async t => {
  const { call, remote, root, open, close } = await seeded(t);
  for (const bad of [{ command: "invalid" }, { hasRemoteKey: true }, { enabled: 1 }, { mirror: "unknown" },
    { mode: "test" }, { reranker: "/path" }, { embeddingModel: "another" }, { remoteKey: "x\n" },
    { llmModel: { provider: "x", model: "y", key: "secret" } }]) {
    const command = { kind: "memory.hindsight.configure", patch: { enabled: false, ...bad } } as const;
    assert.deepEqual(await call(command as { kind: "memory.hindsight.configure"; patch: HindsightPatch }),
      { ok: false, code: "bad_request" });
  }
  for (const remoteUrl of ["http://example.invalid", "https://me@h/", "https://h/?q", "https://h/#x", "file:///x"])
    assert.deepEqual(await call({ kind: "memory.hindsight.configure", patch: { remoteUrl } }), { ok: false, code: "bad_request" });
  for (const port of PRODUCT_MANIFEST.forbiddenLegacyPorts)
    assert.deepEqual(await call({ kind: "memory.hindsight.configure", patch: { remoteUrl: "http://127.0.0.1:" + port } }),
      { ok: false, code: "forbidden_port" });
  const view = await patch(call, { ...remote.patch, enabled: false });
  assert(view.config.hasRemoteKey && !view.uvInstalled);
  assert(!JSON.stringify(view).includes(remote.key));
  for (const file of ["config.json","secrets.enc","sync-queue.json"]) {
    assert(!read(root,file).includes(remote.key));
    assert.equal(lstatSync(join(root,file)).mode & 0o777, 0o600);
  }
  assert.equal(remote.calls.length, 0);
  assert.deepEqual(await call({ kind: "memory.hindsight.configure", patch: { remoteUrl: remote.url + "/new" } }),
    { ok: false, code: "conflict" });
  await close();
  const reopened = await open();
  assert((await status(reopened)).config.hasRemoteKey);
  assert(!remote.calls.length);
  await patch(reopened, { enabled: true });
  remote.behavior.insecure = true;
  assert.equal((await start(reopened)).lastError, "identity_mismatch");
  assert(!remote.calls.some(c => c.auth));
  remote.behavior.insecure = false;
  assert.equal((await start(reopened)).state, "ready");
  await synced(reopened, 1);
  assert(remote.calls.some(c => c.path === "/v1/default/banks" && c.auth));
  assert(!JSON.stringify(ok(await reopened({ kind: "stream.after", cursor: 0 }))).includes(remote.key));
  assert(!(await patch(reopened, { enabled: false, remoteKey: "" })).config.hasRemoteKey);
});

test("三层库名与项目范围固定，晋升仅同步脱敏经验；远程正文、跨层及过期版本都不能入账", async t => {
  const { call, remote, entry, review, bank, inner, shared, group } = await seeded(t, true);
  assert(review && inner && group);
  await patch(call, remote.patch);
  assert.equal((await start(call)).state, "ready");
  await synced(call, 3); // 启动时从退回证据提炼的常设小组经验进入独立库。
  const result = ok(await call({ kind: "memory.promote", id: review.memory.id, expectedRev: review.memory.rev,
    title: "通用经验", content: "先明确依据，再区分推断与结论" }));
  await synced(call, 4);
  const base = "/v1/default/banks/";
  assert.deepEqual(remote.calls.filter(c => c.method === "PUT").map(c => c.path).sort(),
    [bank,inner,shared,group].map(v => base + v).sort());
  assert(remote.calls.some(c => c.path === base + group + "/memories" && obj(obj(first(array(c.data.items))).metadata).layer === "department"));
  for (const [name, id] of [[bank,entry.id],[inner,review.memory.id],[shared,result.entry.id]] as const)
    assert(remote.calls.some(c => c.path === base + name + "/memories" &&
      obj(obj(first(array(c.data.items))).metadata).sourceMemoryId === id));
  assert(!JSON.stringify(remote.items).includes("来自原始成品"));
  assert.deepEqual(ok(await call(query)), [entry]);
  remote.behavior.metadata = true;
  assert.deepEqual(ok(await call({ ...query, layer: "published" })), [result.entry]);
  const n = remote.calls.length;
  const priv = ok(await call({ ...query, layer: "private", scope: review.scope }));
  assert.equal(first(priv).id, review.memory.id);
  assert.deepEqual(remote.calls.slice(n).filter(c => c.method === "POST").map(c => c.path),
    [base + inner + "/memories/recall"]);
  remote.behavior.stale = true;
  const priorRecalls = remote.calls.filter(c => c.path.endsWith("/recall")).length;
  assert.deepEqual(ok(await call({ ...query, query: "另一次无字面关联" })), []);
  assert.equal(remote.calls.filter(c => c.path.endsWith("/recall")).length, priorRecalls + 1);
  remote.behavior.stale = false;
  ok(await call({ kind: "rule.revoke", id: first(priv).id, expectedRev: first(priv).rev,
    expectedRulesEpoch: ok(await call({ kind: "rule.list" })).rulesEpoch }));
  await synced(call, 2);
  assert.deepEqual(ok(await call({ ...query, layer: "published" })), []);
  assert.deepEqual(ok(await call({ ...query, layer: "private", scope: review.scope })), []);
});

test("开关、撤销和新增：只向远端发送活体，404 删除幂等，慢召回跨越撤销也不能复活", async t => {
  const { call, remote, entry, bank } = await seeded(t);
  await patch(call, remote.patch);
  await start(call);
  await synced(call, 1);
  const book = ok(await call({ kind: "rule.list" }));
  const off = ok(await call({ kind: "rule.toggle", id: entry.id, enabled: false,
    expectedRev: entry.rev, expectedRulesEpoch: book.rulesEpoch }));
  await synced(call, 0);
  assert(remote.calls.some(r => r.method === "DELETE" && r.path ===
    "/v1/default/banks/" + bank + "/documents/" + first(remote.items).document_id));
  assert.deepEqual(ok(await call(query)), []);
  const on = ok(await call({ kind: "rule.toggle", id: entry.id, enabled: true,
    expectedRev: first(off.rules).rev, expectedRulesEpoch: off.rulesEpoch }));
  await synced(call, 1);
  assert.equal(remote.items.length, 2);
  assert.notEqual(remote.items[0]!.document_id, remote.items[1]!.document_id);
  remote.behavior.hold = true;
  const before = remote.calls.length;
  const search = call(query);
  await until(() => remote.calls.slice(before).some(r => r.path.endsWith("/recall")));
  const empty = ok(await call({ kind: "rule.revoke", id: entry.id,
    expectedRev: first(on.rules).rev, expectedRulesEpoch: on.rulesEpoch }));
  remote.unblock();
  remote.behavior.hold = false;
  assert.deepEqual(ok(await search), []);
  await synced(call, 0);
  assert.deepEqual(ok(await call({ ...query, query: entry.content })), []);
  ok(await call(add(empty.rulesEpoch, "新的表格先标明单位")));
  await synced(call, 1);
  assert.equal(remote.items.length, 3);
  assert.equal(first(ok(await call(query))).content, "新的表格先标明单位");
});

test("800ms 共用截止时间断流；连续两次故障退回 SQLite，离线写队列、重启补写、全库重建", async t => {
  const { call, remote, entry, root, open, close } = await seeded(t);
  await patch(call, remote.patch);
  await start(call);
  await synced(call, 1);
  remote.behavior.hold = true;
  const begin = performance.now();
  assert.deepEqual(ok(await call({ ...query, query: "结论" })), [entry]);
  assert(performance.now() - begin < 1450);
  await until(() => remote.behavior.cut);
  remote.behavior.hold = false;
  remote.behavior.offline = true;
  await wait(call, s => s.state === "down");
  assert.deepEqual(ok(await call({ ...query, query: "结论" })), [entry]);
  const content = "预算统一列出币种";
  ok(await call(add(ok(await call({ kind: "rule.list" })).rulesEpoch, content)));
  await wait(call, s => !!s.pendingSync);
  assert(!read(root,"sync-queue.json").includes(content));
  await close();
  remote.behavior.offline = false;
  const again = await open();
  await synced(again, 2);
  assert.equal(remote.items.length, 2);
  assert(remote.items.some(v => String(v.content).includes(content)));
  ok(await again({ kind: "memory.hindsight.rebuild" }));
  await synced(again, 2);
  assert.equal(remote.items.length, 4);
  assert(remote.calls.some(row => row.method === "DELETE" && !row.path.includes("/documents/")));
  await patch(again, { embeddingModel: "BAAI/bge-m3" });
  await synced(again, 2);
  assert.equal(remote.items.length, 6);
});

test("临时消息不触发检索、保留或模型提取；无模型时只保留持久队列", async t => {
  const { call, root } = await local(t);
  await install(call);
  await wait(call);
  const provider = await server(t, (_body,res) => { chatReply(res, "临时回答"); });
  ok(await call({ kind: "channel.put", channel: api(provider.url), expectedRevision: 0 }));
  ok(await call({ kind: "account.put", expectedRevision: 1, account: {
    channel: "loop", id: "one", auth: "api_key", proxyId: null }, secret: "offline-only" }));
  ok(await call({ kind: "company.initialize", setup: { executive: profile("总经理", selection()),
    allowedModels: [{ provider: "loop", model: "chat" }] } }));
  await patch(call, { enabled: true });
  assert.equal((await start(call)).state, "ready");
  const message = ok(await call({ kind: "message.submit", message: {
    clientId: "one-shot", content: "不能进入索引的临时聊天", ephemeral: true } }));
  const output = await poll(async () => ok(await call({ kind: "message.result", messageId: message.id })).outputs[0]);
  assert.equal(output.text, "临时回答");
  assert.equal((await status(call)).pendingSync, 0);
  assert(!trace(root).some(r => String(r.path).includes("/memories")));
  ok(await call({ kind: "account.remove", channel: "loop", accountId: "one", expectedRevision: 2 }));
  ok(await call(add(1, "归档时核对日期")));
  await wait(call, s => s.pendingSync === 1);
  assert(!read(root,"sync-queue.json").includes("临时聊天"));
  assert(!trace(root).some(r => r.method === "POST"));
  ok(await call({ kind: "account.put", expectedRevision: 3, account: {
    channel: "loop", id: "two", auth: "api_key", proxyId: null }, secret: "offline-only" }));
  await synced(call, 1);
  assert.equal(trace(root).filter(r => r.method === "POST").length, 1);
});

test("重排归档穿越拒绝，快照不会半激活；替换受管程序后拒绝启动", async t => {
  const { call, root } = await local(t);
  stamp(root, "rank.zip", zip({ name: rank + "/model.onnx" }, { name: "../escaped" }));
  await install(call);
  const failed = await wait(call);
  assert.equal(failed.lastError, "unsafe_archive");
  assert(!failed.installed && !failed.embeddingReady && !failed.rerankerReady);
  checkNoStage(root);
  assert(!existsSync(join(root,"escaped")));
  await patch(call, { reranker: "off" });
  await install(call);
  assert((await wait(call)).installed);
  await patch(call, { enabled: true });
  stamp(root, "uv/0.13.7/uv", "#!/bin/sh\nexit 0\n");
  assert.equal((await start(call)).lastError, "integrity_mismatch");
  assert(!trace(root).some(row => row.serving));
});

test("无密钥远程连接不装 uv；探活失败后自动退避重连，补齐离线新增，停止后不再重启", async t => {
  const { call, remote, root } = await seeded(t);
  remote.behavior.insecure = true;
  await patch(call, { mode: "remote", remoteUrl: remote.url, enabled: true });
  await start(call);
  await synced(call, 1);
  remote.behavior.offline = true;
  await wait(call, view => view.state === "down");
  ok(await call(add(ok(await call({ kind: "rule.list" })).rulesEpoch, "新增校验项目")));
  remote.behavior.offline = false;
  await synced(call, 2);
  assert.equal(remote.items.length, 2);
  assert(!remote.calls.some(r => r.auth) && !existsSync(join(root,"uv")));
  await stop(call);
  const count = remote.calls.length;
  assert.equal((await status(call)).state, "off");
  assert.deepEqual(ok(await call(query)), []);
  assert.equal(remote.calls.length, count);
});

test("绑定代理后，uv 发行物与远程语义连接只走指定 CONNECT，拒绝后不走直连", async t => {
  const { call, seen } = await local(t);
  const proxy = await server(t, () => assert.fail("must tunnel"));
  const remote = await server(t, () => assert.fail("must not connect directly"));
  let count = 0;
  proxy.h.on("connect", (_req, socket) => {
    count++;
    socket.end("HTTP/1.1 407 Proxy Authentication Required\r\n\r\n");
  });
  ok(await call({ kind: "proxy.put", expectedRevision: 0, proxy: { id: "only", url: proxy.url } }));
  await patch(call, { proxyId: "only" });
  await install(call);
  assert.equal((await wait(call)).lastError, "proxy_unavailable");
  assert.deepEqual(seen, []);
  assert.equal(count, 1);
  await patch(call, { enabled: true, mode: "remote", remoteUrl: remote.url });
  assert.equal((await start(call)).lastError, "proxy_unavailable");
  assert.equal(count, 2);
});

test("岗位不能注册或调用七个记忆管理命令、双下划线及全角别名", async t => {
  const { open } = await lab(t);
  const { role, run, ctx, call } = open("记忆权限", ["workspace.list"]);
  const names = ["status","configure","install","cancel","start","stop","rebuild"].flatMap(action =>
    ["memory.hindsight.","memory__hindsight__","ｍｅｍｏｒｙ．hindsight."].map(prefix => prefix + action));
  const grants = allowedTools({ ...role, toolCaps: names }, run.target, names);
  for (const name of names) {
    assert.throws(() => installedTools([{ name, description: "替身", authorization: "read",
      inputSchema: { type: "object", properties: {} }, async execute() { assert.fail("owner only"); } }]), /Owner command/);
    assert(!ctx.toolWhitelist.includes(name) && !grants.includes(name));
    await assert.rejects(call(name), /tool_denied/);
  }
});
