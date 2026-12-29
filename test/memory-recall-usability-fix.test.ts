import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createHash } from "node:crypto";
import { recall, semanticNamespace, type SemanticAdapter } from "@pios/learning";
import { hindsightIndex, type BankRequest } from "../packages/learning/src/hindsight-adapter.ts";
import { memoryRelevance, normalizedDigest } from "../packages/company/src/memory-query.ts";
import { captureChatMemory } from "../apps/desktop/auto-memory.ts";
import { createLearning } from "../apps/desktop/learning.ts";
import { recallMemoryCandidates } from "../apps/desktop/context-memory.ts";
import { createRunMemorySearch } from "../apps/desktop/memory-tools.ts";
import { chat, harness, type Store } from "./company-support.ts";
import { ledger, put, revoke } from "./learning-support.ts";

test("local 2400/4000 and remote 800 deadlines also bound uncooperative adapters", async t => {
  const s = harness(t).store, plan = ledger(s).plan({ kind: "memory.search", query: "版本", layer: "company" });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const [settings, ms] of [[{}, 800], [{ isLocal: () => false, timeoutMs: 6000 }, 800],
    [{ isLocal: () => true }, 2400], [{ isLocal: () => true, timeoutMs: 6000 }, 4000]] as const) {
    const signals: AbortSignal[] = [];
    const pending = recall({ ...settings, recall({ signal }) {
      signals.push(signal); return new Promise(() => {});
    } }, s.instanceId, plan);
    t.mock.timers.tick(ms - 1);
    assert.equal(signals[0]?.aborted, false);
    t.mock.timers.tick(1);
    assert.equal(signals[0]?.aborted, true);
    assert.deepEqual(await pending, []);
  }
});

test("slow local facts and observations reach actual chat beyond the old 1200ms ceiling", async t => {
  const s = harness(t).store, row = put(s), msg = s.submitMessage({ clientId: "slow", content: "历史规范" });
  const run = s.startRun({ kind: "chat", messageId: msg.id });
  const adapter: SemanticAdapter = {
    isLocal: () => true,
    async recall() {
      await delay(1350);
      return [{ sourceMemoryId: row.id, version: row.version, normalizedDigest: normalizedDigest(row.content) }];
    },
    async recallObservations() { await delay(1350); return [{ layer: "company", text: "先梳理资料" }]; },
  };
  const hits = await recallMemoryCandidates(createRunMemorySearch(s, createLearning(s, adapter)), run, msg, new AbortController().signal);
  assert.deepEqual(hits.map(h => h.content), [row.content, "先梳理资料"]);
});

function indexFixture(s: Store) {
  const entry = put(s), live = [entry], query = "版本检查";
  const bank = semanticNamespace(s.instanceId, ledger(s).plan({ kind: "memory.search", query }), "company");
  const normalized = normalizedDigest(entry.content);
  const document = createHash("sha256").update(JSON.stringify([bank, entry.id, entry.version, normalized, entry.rev])).digest("hex");
  const doc = { bank, document, normalizedDigest: normalized, sourceMemoryId: entry.id, version: entry.version, layer: "company" };
  const index = hindsightIndex(s.instanceId, "sig", {
    read: () => ({ banks: { [bank]: "sig" }, synced: [doc], remove: [], drop: [], flights: [], retain: [] }), write() {},
  }, () => live, () => {});
  const calls: { path: string; body: unknown; signal: AbortSignal }[] = [];
  const rows: unknown[] = [{ document_id: document }, { type: "observation", text: "初始观察" }];
  let gate: Promise<void> | undefined;
  const client: BankRequest = async (path, _method, body, signal) => {
    calls.push({ path, body, signal });
    await gate;
    return { results: rows };
  };
  index.connect(client);
  const signal = new AbortController().signal;
  return { index, calls, rows, document, client, bank, hold(p: Promise<void>) { gate = p; },
    facts: (q = query, parent = signal) => index.adapter.recall({ namespace: bank, query: q, limit: 6, signal: parent }),
    notes: () => index.adapter.recallObservations({ namespaces: [bank], query, limit: 3, signal }),
    withdraw() { revoke(s, entry); live.length = 0; index.reconcile(); },
  };
}

test("same bank merges normalized searches and observations, expires at 3s, flushes on reconnect and revoke", async t => {
  const h = indexFixture(harness(t).store);
  t.mock.timers.enable({ apis: ["Date"], now: 1000 });
  const [facts, notes, again] = await Promise.all([h.facts(), h.notes(), h.facts("版本 检查！")]);
  assert.equal(facts.length, 1);
  assert.equal(notes[0]?.text, "初始观察");
  assert.deepEqual(again, facts);
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0]?.path, `/v1/default/banks/${h.bank}/memories/recall`);
  assert.equal((h.calls[0]?.body as { max_tokens: number }).max_tokens, 1920);
  h.index.reconcile();
  t.mock.timers.tick(2999);
  await h.facts(); assert.equal(h.calls.length, 1);
  t.mock.timers.tick(1);
  await h.notes(); assert.equal(h.calls.length, 2);
  h.index.connect(h.client);
  await h.facts(); assert.equal(h.calls.length, 3);
  h.withdraw();
  assert.deepEqual(await h.facts(), []);
  assert.deepEqual(await h.notes(), []);
  assert.equal(h.calls.length, 4);
});

test("shared request survives one reader cancelling; invalidation discards late results", async t => {
  const h = indexFixture(harness(t).store), gate = Promise.withResolvers<void>();
  h.hold(gate.promise);
  const caller = new AbortController(), first = h.facts(undefined, caller.signal), notes = h.notes();
  caller.abort();
  assert.deepEqual(await first, []);
  assert.equal(h.calls[0]?.signal.aborted, false);
  const pending = h.facts();
  h.withdraw(); gate.resolve();
  assert.equal(h.calls[0]?.signal.aborted, true);
  assert.deepEqual(await Promise.all([pending, notes]), [[], []]);
  assert.deepEqual(await h.facts(), []);
  assert.equal(h.calls.length, 2);
});

test("16 page bound and low relevance cutoffs for documents and observations; legacy rows retained", async t => {
  const h = indexFixture(harness(t).store);
  for (const [scores, expected] of [[{ final: 0.149, text: 0.19, semantic: 0.19 }, 0], [{ final: 0.15 }, 1],
    [{ final: 0.01, text: 0.2 }, 1], [{ final: 0, semantic: 0.2 }, 1], [undefined, 1]] as const) {
    h.index.connect(h.client);
    h.rows.splice(0, 2, { document_id: h.document, scores }, { type: "observation", text: "有效内容", scores });
    assert.equal((await h.facts()).length, expected);
    assert.equal((await h.notes()).length, expected);
  }
  for (let i = 0; i < 16; i++) await h.facts(`新查${i}`);
  const count = h.calls.length;
  await h.facts(); assert.equal(h.calls.length, count + 1);
});

test("chat and owner search rank meaningful words, not one generic match; empty search remains newest first", async t => {
  const h = harness(t), s = h.store, learning = createLearning(s);
  const wanted = put(s, "部署时先验证回滚脚本，再核对告警");
  h.tick(1);
  const other = put(s, "部署之后清理临时目录");
  const runId = chat(s, "fallback").id;
  for (const scope of [{ runId }, {}]) {
    const search = (query: string) => learning.search({ kind: "memory.search", query, ...scope });
    assert.deepEqual(await search("请问现在如何检查部署回滚脚本？"), [wanted]);
    assert.deepEqual(await search("今晚想吃番茄牛肉面，有没有美食推荐？"), []);
    assert.deepEqual(await search(""), [other, wanted]);
  }
  const score = memoryRelevance("how can the deployment rollback script work");
  assert.equal(score({ title: "how", content: "the deployment" }), 0);
  assert(score({ title: "rollback", content: "" }) >= 2);
  assert(memoryRelevance("如何")({ title: "如何", content: "" }) >= 200);
});

test("natural preferences get independent titles, duplicate and reminder lines spend no slots, cap at two", t => {
  const s = harness(t).store;
  const save = (content: string) => {
    const message = s.submitMessage({ clientId: `memo-${content.length}`, content });
    captureChatMemory(s, message, s.getRoleVersion(message.executiveRoleVersionId), () => {});
  };
  save("我习惯早晨阅读新闻，先看摘要。我习惯早晨阅读新闻，先看摘要。明天提醒我取件。我偏好深色界面。以后出门带雨伞。");
  const rules = () => ledger(s).rules().rules;
  assert.deepEqual(rules().map(row => row.title).sort(), ["早晨阅读新闻", "深色界面"].sort());
  assert(rules().every(row => row.scope.kind === "preference"));
  save("请默认用中文写作。默认按日期排序。");
  save("一律按人民币结算。");
  assert.equal(rules().filter(row => row.scope.kind === "rule").length, 3);
  save("以后项目结束提醒我喝水。");
  assert.equal(rules().length, 5);
  save("我偏好蓝色。");
  assert.equal(rules().find(row => row.content === "蓝色")?.title, "用户长期约定");
});
