import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { MemoryView } from "../packages/contracts/src/index.ts";
import { hindsightIndex, type BankRequest } from "../packages/learning/src/hindsight-adapter.ts";

const instance = randomUUID();
const memory = (content = "待撤销的离线测试原文"): MemoryView => ({
  scope: { companyId: randomUUID() as MemoryView["scope"]["companyId"], layer: "company", kind: "rule" },
  id: randomUUID() as MemoryView["id"], version: randomUUID() as MemoryView["version"], rev: 1,
  title: "假数据", content, enabled: true, createdAt: 1, updatedAt: 1,
});
type Payload = { operation_id: string; async: boolean; items: { document_id: string; content: string }[] };
function rig() {
  const row = memory();
  const live = [row];
  let disk: unknown = null;
  const operations = new Map<string, { status: string; bank: string; task_payload: Payload }>();
  const tables = { documents: new Map<string,string>(), chunks: new Map<string,string>(), memory_units: new Map<string,string>() };
  const posted: Payload[] = [], deletes: string[] = [];
  const options = { loseAck: false, hideStatus: false, failDelete: false, holdRead: false };
  const request: BankRequest = async (path, method, data, signal, beforePost) => {
    assert(path.startsWith("/v1/default/banks/"));
    const [bank, resource, id, suffix] = path.slice("/v1/default/banks/".length).split("/");
    if (method === "PUT") return {};
    if (method === "POST") {
      const p = data as Payload;
      signal.throwIfAborted();
      assert(beforePost, "retain must supply a dispatch guard");
      beforePost();
      assert.equal(p.async, true);
      assert.match(p.operation_id, /^[0-9a-f-]{36}$/);
      assert(JSON.stringify(disk).includes(p.operation_id), "operation must be durable before transport");
      assert(!JSON.stringify(disk).includes(row.content));
      posted.push(p);
      operations.set(p.operation_id, { status: "processing", bank: bank!, task_payload: p });
      if (options.loseAck) throw Error("transport_failed");
      return { operation_id: p.operation_id };
    }
    if (method === "DELETE") {
      deletes.push(path);
      if (!resource) { for (const table of Object.values(tables)) table.clear(); return {}; }
      if (resource === "documents") {
        if (options.failDelete) throw Error("transport_failed");
        for (const table of Object.values(tables)) table.delete(id!);
        return;
      }
      assert.equal(resource, "operations"); assert.equal(suffix, "delete");
      const op = operations.get(id!);
      if (op) {
        assert.equal(op.bank, bank);
        assert(["completed", "failed", "cancelled"].includes(op.status));
        operations.delete(id!);
      }
      return { success: true, operation_id: id };
    }
    if (resource === "documents") {
      if (options.holdRead || !tables.documents.has(id!)) return;
      return { id, bank_id: bank, original_text: tables.documents.get(id!) };
    }
    assert.equal(resource, "operations");
    const op = operations.get(id!);
    if (op) assert.equal(bank, op.bank);
    return { operation_id: id, operation_type: "retain", status: options.hideStatus ? "not_found" : op?.status ?? "not_found" };
  };
  function reopen() {
    const index = hindsightIndex(instance, "sig", { read: () => structuredClone(disk), write(q) { disk = structuredClone(q); } },
      () => live, () => {});
    index.reconcile(); index.connect(request);
    return index;
  }
  let index = reopen();
  function finish(state = "completed", i = 0) {
    const op = operations.get(posted[i]!.operation_id)!;
    op.status = state;
    const item = op.task_payload.items[0]!;
    for (const table of Object.values(tables)) table.set(item.document_id, item.content);
  }
  return { row, live, tables, operations, options, posted, deletes, finish, request, disk: () => JSON.stringify(disk),
    get index() { return index; }, drain: (model = true) => index.drain(new AbortController().signal, () => model),
    revoke() { live.length = 0; index.reconcile(); }, reopen() { index = reopen(); } };
}

test("异步受理不算已同步；等操作完成且同库同文档可读，清除任务原文", async () => {
  const h = rig();
  await h.drain();
  assert.equal(h.index.synced(), 0); assert.equal(h.index.pending(), 1);
  h.finish(); h.options.holdRead = true;
  await h.drain(); assert.equal(h.index.synced(), 0);
  h.reopen(); h.options.holdRead = false;
  await h.drain(); assert.equal(h.index.synced(), 1); assert.equal(h.index.pending(), 0);
  assert.equal(h.operations.size, 0); assert.equal(h.posted.length, 1);
});
for (const lose of [false, true]) test(`进行中撤销，${lose ? "丢失" : "收到"}回复，早到的不存在不能解除责任，两次重开清除四处原文`, async () => {
  const h = rig(); h.options.loseAck = lose;
  if (lose) await assert.rejects(h.drain(), /transport_failed/); else await h.drain();
  h.revoke(); h.reopen(); h.options.hideStatus = true;
  await h.drain(false);
  assert(h.index.pending() > 0); assert.equal(h.index.synced(), 0);
  assert(!h.disk().includes(h.row.content)); assert.equal(h.deletes.length, 0);
  h.finish(); h.options.hideStatus = false; h.options.failDelete = true;
  await assert.rejects(h.drain(false), /transport_failed/);
  assert(h.index.pending() > 0);
  h.reopen(); h.options.failDelete = false;
  await h.drain(false);
  assert.equal(h.index.pending(), 0); assert.equal(h.index.synced(), 0);
  assert.equal(h.operations.size, 0); assert.equal(h.posted.length, 1);
  for (const table of Object.values(h.tables)) assert.equal(table.size, 0);
});

test("批次完成须等含原文的子任务终结；中途断线、重开后按持久清单删净子任务再删父任务", async () => {
  const h = rig(); await h.drain();
  const parent = h.posted[0]!.operation_id, first = randomUUID(), second = randomUUID();
  const op = h.operations.get(parent)!;
  h.operations.set(first, { ...op, status: "completed" });
  h.operations.set(second, { ...op, status: "processing" });
  h.finish(); h.revoke();
  h.index.connect(async (path, method, data, signal, beforePost) => {
    if (method === "GET" && path.endsWith(parent)) return {
      operation_id: parent, operation_type: "batch_retain", status: "completed",
      child_operations: [first, second].map(operation_id => ({ operation_id, status: h.operations.get(operation_id)!.status })),
    };
    if (path.endsWith(second + "/delete")) throw Error("transport_failed");
    return h.request(path, method, data, signal, beforePost);
  });
  await h.drain(); assert.equal(h.deletes.length, 0);
  h.operations.get(second)!.status = "completed";
  await assert.rejects(h.drain(), /transport_failed/);
  assert(!h.operations.has(first) && h.operations.has(second) && h.operations.has(parent));
  assert(h.disk().includes(second) && !h.disk().includes(h.row.content));
  h.reopen(); await h.drain(false);
  assert.equal(h.operations.size, 0); assert.equal(h.index.pending(), 0);
  assert.equal(h.posted.length, 1); assert.equal(h.index.synced(), 0);
  assert(h.deletes.at(-2)?.endsWith(parent + "/delete"));
  for (const table of Object.values(h.tables)) assert.equal(table.size, 0);
});

for (const state of ["failed", "cancelled"]) test(`批次${state}且没有子任务：清掉任务和部分文档，不报已同步`, async () => {
  const h = rig(); await h.drain(); h.finish(state);
  h.index.connect((path, method, data, signal, beforePost) => method === "GET" && path.includes("/operations/") ?
    Promise.resolve({ operation_id: h.posted[0]!.operation_id, operation_type: "batch_retain", status: state }) :
    h.request(path, method, data, signal, beforePost));
  await assert.rejects(h.drain(), /provider_rejected/);
  assert.equal(h.operations.size, 0); assert.equal(h.index.synced(), 0); assert.equal(h.index.pending(), 1);
  for (const table of Object.values(h.tables)) assert.equal(table.size, 0);
  h.revoke(); h.reopen(); await h.drain();
  assert.equal(h.posted.length, 1); assert.equal(h.index.pending(), 0);
});

test("重建不能越过未终结写入；重启时保留同库新版本，不让旧操作删掉新文档", async () => {
  const h = rig(); await h.drain();
  const next = { ...h.row, rev: 2, version: memory().version, content: "第二版保留的文字" };
  h.live.splice(0, 1, next); h.index.reconcile(true); h.reopen();
  await h.drain(); assert.equal(h.posted.length, 1); assert.equal(h.deletes.length, 0);
  h.finish(); await h.drain();
  const oldDoc = h.posted[0]!.items[0]!.document_id, newDoc = h.posted[1]!.items[0]!.document_id;
  assert.notEqual(newDoc, oldDoc); assert(h.deletes.at(-2)?.endsWith("/documents/" + oldDoc));
  assert.match(h.deletes.at(-1)!, /\/banks\/[^/]+$/);
  h.finish("completed", 1); h.reopen(); await h.drain();
  assert.equal(h.index.synced(), 1); assert.equal(h.index.pending(), 0); assert.equal(h.operations.size, 0);
  for (const table of Object.values(h.tables)) assert.deepEqual([...table], [[newDoc, next.title + "：" + next.content]]);
});

test("停止时到达的旧回执不覆盖新队列，换回原连接才续清，不向新连接重放", async () => {
  const h = rig(); const controller = new AbortController();
  const accepted = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
  h.index.connect(async (path, method, data, signal, beforePost) => {
    const result = await h.request(path, method, data, signal, beforePost);
    if (method === "POST") { accepted.resolve(); await finish.promise; }
    return result;
  });
  const drain = h.index.drain(controller.signal, () => true);
  await accepted.promise; h.revoke(); controller.abort(); h.index.connect(); finish.resolve();
  await assert.rejects(drain, { name: "AbortError" });
  assert.equal(h.index.pending(), 1); assert.equal(h.index.synced(), 0);
  h.finish(); h.reopen(); await h.drain(false);
  assert.equal(h.index.pending(), 0); assert.equal(h.operations.size, 0); assert.equal(h.posted.length, 1);
});
