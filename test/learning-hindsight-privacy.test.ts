import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { openCompany } from "@pios/company";
import { commandClient } from "@pios/platform";
import { startHost } from "../apps/desktop/host.ts";
import pins from "../packages/platform/src/hindsight-releases.json" with { type: "json" };
import { first, pool, profile } from "./company-support.ts";
import { put } from "./learning-support.ts";
import { array, obj, ok, server, until, type Json } from "./runtime-support.ts";
import { fixture } from "./support.ts";
import { poll } from "./tools-support.ts";

// A real authenticated host, SQLite and loopback transport. Only the remote engine is a substitute.
async function remote(t: TestContext) {
  const root = fixture(t), store = openCompany(root);
  store.initializeCompany({ executive: profile("总经理"), allowedModels: pool });
  const entry = put(store);
  store.close();
  const docs = new Map<string, Json>(), posts: string[] = [], requests: string[] = [];
  const behavior = { version: "ok", rejectRecall: false };
  let resume: (() => void) | undefined;
  const { url } = await server(t, async (body, res, req) => {
    const path = req.url!, method = req.method!;
    requests.push(method + " " + path);
    if (method === "POST") posts.push(path);
    res.setHeader("Content-Type", "application/json");
    if (path === "/v1/version") {
      switch (behavior.version) {
        case "503": res.writeHead(503).end(); return;
        case "disconnect": res.destroy(); return;
        case "404": res.writeHead(404).end(); return;
        case "malformed": res.end("{"); return;
        case "timeout": await new Promise<void>(resolve => res.once("close", resolve)); return;
        case "hold": await new Promise<void>(resolve => { resume = resolve; res.once("close", resolve); }); break;
      }
      res.end(JSON.stringify({ api_version: "1.3.0", features: { llm_trace: false } }));
    } else if (path === "/health") res.end('{"status":"ok"}');
    else if (path === "/v1/default/banks") res.end('{"banks":[]}');
    else if (method === "PUT") res.end("{}");
    else if (path.includes("/operations/")) {
      const operation_id = path.split("/")[6];
      res.end(JSON.stringify({ operation_id, operation_type: "retain", status: "completed", success: true }));
    } else if (path.includes("/documents/")) {
      if (method === "DELETE") docs.delete(path);
      if (docs.has(path)) res.end(JSON.stringify(docs.get(path)));
      else res.writeHead(404).end();
    } else if (path.endsWith("/memories")) {
      const item = obj(first(array(body.items)));
      docs.set(path.replace(/memories$/, "documents/" + item.document_id), {
        bank_id: path.split("/")[4], id: item.document_id, original_text: item.content,
      });
      res.end(JSON.stringify({ operation_id: body.operation_id }));
    } else {
      assert(path.endsWith("/memories/recall"));
      if (behavior.rejectRecall) res.writeHead(503).end();
      else res.end('{"results":[]}');
    }
  });
  const host = await startHost(root, {}, undefined, undefined, undefined, {
    origin: url, healthMs: 20000, release: pins.assets["darwin-arm64"],
  });
  t.after(() => host.close());
  const call = commandClient(host.bootstrap);
  const status = async () => ok(await call({ kind: "memory.hindsight.status" }));
  const start = async () => ok(await call({ kind: "memory.hindsight.start" }));
  const wait = (state: string, pending: number) => poll(async () => {
    const view = await status();
    if (!view.operation && view.state === state && view.pendingSync === pending) return view;
  });
  const search = async () => ok(await call({ kind: "memory.search", layer: "company", query: "结论" }));
  const book = async () => ok(await call({ kind: "rule.list" }));
  const add = async (content: string) => ok(await call({ kind: "rule.put", companyKind: "rule", title: "复核规则",
    content, expectedRulesEpoch: (await book()).rulesEpoch }));
  const disk = () => readFileSync(join(root.root, "hindsight", "sync-queue.json"), "utf8");
  ok(await call({ kind: "memory.hindsight.configure", patch: { enabled: true, mode: "remote", remoteUrl: url } }));
  await start();
  assert.equal((await wait("ready", 0)).syncedCount, 1);
  assert.equal(posts.length, 1);
  posts.length = 0; requests.length = 0;
  return { behavior, requests, posts, docs, entry, status, wait, search, add, book, call, start, disk,
    blocked: () => !!resume, release: () => resume?.() };
}

for (const fault of ["disconnect", "timeout", "404", "malformed"]) {
  test(`已同步且无待办，召回前隐私复核 ${fault}：断开、词搜兜底，重握手后才恢复`, async t => {
    const h = await remote(t);
    h.behavior.version = fault;
    assert.deepEqual(await h.search(), [h.entry]);
    const down = await h.wait("down", 0);
    const retry = fault === "disconnect" || fault === "timeout";
    assert.equal(down.lastError, retry ? "transport_failed" : "denied");
    assert.equal(h.posts.length, 0);
    assert.deepEqual(h.requests, ["GET /v1/version"]);
    h.behavior.version = "ok";
    if (!retry) await h.start();
    await h.wait("ready", 0);
    assert.deepEqual(h.requests.slice(1), ["GET /health", "GET /v1/version", "GET /v1/default/banks"]);
    h.behavior.rejectRecall = true;
    assert.deepEqual(await h.search(), [h.entry]);
    assert.equal(h.posts.length, 1);
    assert.equal((await h.status()).state, "ready", "普通召回 POST 503 不是隐私核验失败");
  });
}

test("运行中版本 503：保留增删待办、不虚构在途请求，最多重握手三次后手动恢复", async t => {
  const h = await remote(t);
  h.behavior.version = "503";
  const text = "报表列出核算日期";
  const book = await h.add(text);
  await h.wait("down", 1);
  ok(await h.call({ kind: "rule.revoke", id: h.entry.id, expectedRev: h.entry.rev, expectedRulesEpoch: book.rulesEpoch }));
  assert.deepEqual(await h.search(), []);
  const count = () => h.requests.filter(r => r === "GET /v1/version").length;
  await until(() => count() === 4);
  const final = await h.wait("down", 2);
  assert.match(final.detail, /手动启动/);
  await delay(450); // Longer than the fixture's retry interval: no fourth automatic launch.
  assert.equal(count(), 4);
  assert.equal(h.requests.filter(r => r === "GET /health").length, 3);
  assert.equal(h.posts.length, 0);
  assert(!h.disk().includes(text) && !h.disk().includes("operationId"));
  h.behavior.version = "ok";
  await h.start();
  assert.equal((await h.wait("ready", 0)).syncedCount, 1);
  assert.equal(h.posts.length, 1);
  assert.equal(h.docs.size, 1);
  assert(String(first([...h.docs.values()]).original_text).endsWith(text));
});

test("远程隐私复核期间撤销：复核通过后不得发出原文或遗留虚假写入", async t => {
  const h = await remote(t);
  h.behavior.version = "hold";
  const text = "复核期间撤销的内容";
  const book = await h.add(text);
  await until(h.blocked);
  const target = first(book.rules.filter(item => item.content === text));
  ok(await h.call({ kind: "rule.revoke", id: target.id, expectedRev: target.rev, expectedRulesEpoch: book.rulesEpoch }));
  h.behavior.version = "ok";
  h.release();
  assert.equal((await h.wait("ready", 0)).syncedCount, 1);
  await h.add("仅保留这条新增规则");
  assert.equal((await h.wait("ready", 0)).syncedCount, 2);
  assert.equal(h.posts.length, 1);
  assert(!h.disk().includes(text) && !h.disk().includes("operationId"));
  assert(![...h.docs.values()].some(d => String(d.original_text).includes(text)));
});
