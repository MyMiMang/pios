import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { request } from "node:http";
import { test } from "node:test";
import { BUSINESS_PATH, normalizeMemoryText, PRODUCT_MANIFEST, type MemoryView } from "@pios/contracts";
import type { SemanticCandidate } from "@pios/learning";
import { commandProof } from "../packages/platform/src/business.ts";
import { binding, first } from "./company-support.ts";
import { proposal } from "./learning-support.ts";
import { array, callTool, obj, ok, type Json } from "./runtime-support.ts";
import { artifact, currentProviderTurn, parseProviderPrompt, type Scenario } from "./scenario.ts";
import { connected, poll } from "./tools-support.ts";

function promptContext(body: Json) {
  const { messages, text } = currentProviderTurn(body);
  return { system: String(messages[0]?.content), ...parseProviderPrompt(text) };
}
function candidate(entry: MemoryView): SemanticCandidate {
  return { sourceMemoryId: entry.id, version: entry.version, content: entry.content,
    normalizedDigest: createHash("sha256").update(normalizeMemoryText(entry.content)).digest("hex") };
}

const revisionScenario: Scenario = {
  capabilities: [], returnFirst: true,
  worker(goal, model, res, _results, prompt) {
    const child = obj(prompt.assignment);
    if (!child.reviewNote) callTool(res, "artifact.submit", { artifact: artifact(goal + "-" + model) });
    else callTool(res, "artifact.revise", { parentId: first(array(child.prior).map(obj)).id,
      artifact: artifact(goal + "-补充依据") });
    return true;
  },
};

test("认证主台贯穿全部 13 条 M5 命令：本地模型替身收件、真实退回、核验、试用计次、采纳与无损撤回", async t => {
  const banks: string[] = [];
  const external: SemanticCandidate[] = [];
  const { call, provider, post, done } = await connected(t, revisionScenario, {}, undefined, { async recall({ namespace }) {
    banks.push(namespace);
    return external;
  } });
  let staticHead: string | undefined;
  const ask = async (content: string, ephemeral = false) => {
    const start = provider.received.length;
    const msg = ok(await call({ kind: "message.submit", message: { clientId: content, content, ephemeral } }));
    const output = await poll(async () => ok(await call({ kind: "message.result", messageId: msg.id })).outputs[0]);
    assert.equal(output.text, "主台答复");
    const turn = first(provider.received.slice(start).map(promptContext).filter(r => r.payload.request === content));
    assert.doesNotMatch(turn.system, /"learning"\s*:/);
    if (!ephemeral) {
      staticHead ??= turn.system;
      assert.equal(turn.system, staticHead, "Learning changes must not modify the static system prompt");
      assert(turn.baseline?.learning, "Expected the current learning baseline or context update");
    }
    return JSON.stringify(turn.baseline ?? {});
  };
  const initial = ok(await call({ kind: "rule.list" }));
  assert.deepEqual(initial, { rulesEpoch: 1, rules: [] });
  const add = { kind: "rule.put", expectedRulesEpoch: initial.rulesEpoch, companyKind: "preference",
    title: "称呼", content: "正文统一使用第二人称" } as const;
  const book = ok(await call(add));
  const entry = first(book.rules);
  external.push(candidate(entry));
  assert.deepEqual(await call(add), { ok: false, code: "conflict" });
  assert((await ask("问生效")).includes(entry.content));
  const off = ok(await call({ kind: "rule.toggle", id: entry.id, enabled: false, expectedRev: entry.rev,
    expectedRulesEpoch: book.rulesEpoch }));
  assert(!(await ask("问停用")).includes(entry.content));
  const on = ok(await call({ kind: "rule.toggle", id: entry.id, enabled: true, expectedRev: first(off.rules).rev,
    expectedRulesEpoch: off.rulesEpoch }));
  assert((await ask("问重新启用")).includes(entry.content));
  assert(!banks.length, "Ordinary briefs must not wait for remote search");
  const query = { kind: "memory.search", layer: "company", query: "称谓风格" } as const;
  assert.equal(first(ok(await call(query))).id, entry.id);
  assert.equal(banks.length, 1);
  assert.match(first(banks), /^pios-company-[a-f0-9]{64}$/);
  const revoke = { kind: "rule.revoke", id: entry.id, expectedRev: first(on.rules).rev, expectedRulesEpoch: on.rulesEpoch } as const;
  assert.equal(ok(await call(revoke)).rules.length, 0);
  assert.deepEqual(await call(revoke), { ok: false, code: "conflict" });
  assert.deepEqual(ok(await call(query)), []);
  assert(!(await ask("问撤销")).includes(entry.content));

  const title = "整理第一期资料";
  const begin = provider.received.length;
  await post(title);
  const completed = await done(title);
  const tree = ok(await call({ kind: "mission.tree", missionId: completed.id }));
  const scope = { missionId: completed.id, departmentId: first(tree.tasks).departmentId };
  const records = ok(await call({ kind: "memory.search", scope, query: "" }));
  const returned = first(records.filter(r => r.title === "返工核对"));
  assert.equal(returned.scope.layer, "private");
  const workers = provider.received.slice(begin).filter(row => row.model === "write");
  assert.equal(workers.length, 2);
  for (const request of provider.received)
    assert.doesNotMatch(JSON.stringify(request.tools ?? []), /(?:rule|memory|evolution)__/);
  const workerLearning = (r: Json) => JSON.stringify(obj(promptContext(r).baseline?.learning));
  assert(!workerLearning(first(workers)).includes(returned.content));
  assert(workerLearning(workers[1]!).includes(returned.content), "The new attempt sees only its own previous review");
  assert(provider.received.slice(begin).filter(r => r.model === "chat")
    .every(r => !JSON.stringify(promptContext(r).baseline ?? {}).includes(returned.content)));
  const promote = { kind: "memory.promote", id: returned.id, expectedRev: returned.rev,
    title: "通用做法", content: "成文时分开列出事实和推断" } as const;
  assert.deepEqual(await call({ ...promote, content: "请寄至abc@example.invalid" }), { ok: false, code: "denied" });
  const publicView = ok(await call(promote));
  assert.equal(publicView.entry.scope.layer, "published");
  assert(!JSON.stringify(publicView).includes(returned.id));
  assert.deepEqual(await call(promote), { ok: false, code: "conflict" });
  const nextPrompt = await ask("问发布后");
  assert(nextPrompt.includes(promote.content) && !nextPrompt.includes(returned.content));

  const list = async () => ok(await call({ kind: "evolution.list" }));
  const before = await list();
  const fact = first(before.evidence.filter(e => e.kind === "task_return"));
  assert(before.evidence.some(e => e.kind === "artifact_revision"));
  assert.deepEqual(before.proposals, []);
  const create = { kind: "evolution.propose", clientId: "real-issue", proposal: proposal(fact) } as const;
  const p = ok(await call(create));
  assert.deepEqual(ok(await call(create)), p);
  const verified = ok(await call({ kind: "evolution.verify", id: p.id, expectedRev: p.rev }));
  assert.equal(verified.evaluation?.passRate, 1);
  const trial = ok(await call({ kind: "evolution.trial", id: p.id, expectedRev: verified.rev, limit: 1,
    expiresAt: Date.now() + 60_000 }));
  const priorCalls = banks.length;
  const temporary = await ask("问仅此一次", true);
  assert(!temporary.includes(promote.content) && !temporary.includes(p.proposedChange) && !temporary.includes("learning"));
  assert.equal(first((await list()).proposals).trial?.used, 0);
  assert.equal(banks.length, priorCalls);
  assert((await ask("问首次试用")).includes(p.proposedChange));
  const closed = first((await list()).proposals);
  assert.equal(closed.trial?.closed, "exhausted");
  assert.equal(closed.target.version, p.target.version);
  assert(!(await ask("问试用结束")).includes(p.proposedChange));
  assert.deepEqual(await call({ kind: "evolution.adopt", id: p.id, expectedRev: trial.rev }), { ok: false, code: "conflict" });
  const adopted = ok(await call({ kind: "evolution.adopt", id: p.id, expectedRev: closed.rev }));
  assert((await ask("问正式采纳")).includes(p.proposedChange));
  const restored = ok(await call({ kind: "evolution.revert", id: p.id, expectedRev: adopted.rev }));
  assert.equal(restored.target.version, p.target.version);
  assert(!(await ask("问撤回")).includes(p.proposedChange));
  const later = ok(await call({ ...create, clientId: "different", proposal: proposal(fact, { subject: "different" }) }));
  assert.equal(ok(await call({ kind: "evolution.dismiss", id: later.id, expectedRev: later.rev })).status, "dismissed");
  const page = ok(await call({ kind: "events.after", cursor: 0, limit: 500 }));
  const learning = page.events.filter(e => e.entityType === "memory" || e.entityType === "proposal");
  for (const kind of ["rule.put", "rule.toggled", "memory.revoked", "memory.recorded", "memory.promoted",
    "evolution.proposed", "evolution.verified", "evolution.trial", "evolution.used", "evolution.exhausted",
    "evolution.adopted", "evolution.reverted", "evolution.dismissed"]) assert(learning.some(e => e.kind === kind), kind);
  for (const text of [title, returned.content, p.proposedChange, promote.content, add.content])
    assert(!JSON.stringify(learning).includes(text));
});

test("改规矩作废仍在等的提问，退出等待后继续执行，但旧回答不进入模型", async t => {
  let released = false;
  const { call, card, done, post } = await connected(t, {
    capabilities: [],
    worker(goal, model, res, results) {
      if (!results.length) callTool(res, "approval.request", { approval: {
        kind: "question", action: { summary: "需指定颜色吗？", parameters: {} },
      } }, "question");
      else {
        assert.equal(obj(first(results)).answered, false);
        assert(!obj(first(results)).answer);
        released = true;
        callTool(res, "artifact.submit", { artifact: artifact(goal + "-" + model) }, "done");
      }
      return true;
    },
  });
  await post("规则更换");
  const previous = await card("规则更换");
  ok(await call({ kind: "rule.put", expectedRulesEpoch: 1, companyKind: "verified", title: "资料", content: "版面默认浅色" }));
  assert.deepEqual(await call({ kind: "decision.respond", response: { ...binding(previous), decision: "answer", answer: "蓝色" } }),
    { ok: false, code: "conflict", reason: "approval_binding_changed", detail: "任务、项目或规矩版本已变，这张审批卡已失效。" });
  await done("规则更换");
  assert(released);
});

test("M5 写命令同样必须逐次验签：缺签、正文篡改、重放以及伪造权限字段不落账", async t => {
  const { call, host } = await connected(t, {});
  const boot = host.bootstrap, origin = PRODUCT_MANIFEST.desktopOrigin;
  const nonce = randomBytes(32).toString("hex"), stamp = String(Date.now());
  const input = { kind: "rule.put", expectedRulesEpoch: 1, companyKind: "rule", title: "次序", content: "优先核对日期" } as const;
  const body = JSON.stringify(input);
  const proof = commandProof(boot, "command", origin, nonce, stamp, Buffer.from(body));
  function send(data: string, signed: boolean) {
    return new Promise<number | undefined>((resolve, reject) => {
      const req = request({ host: PRODUCT_MANIFEST.host, port: boot.port, path: BUSINESS_PATH, method: "POST",
        agent: false, signal: AbortSignal.timeout(2500), headers: { Origin: origin, "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(data), "X-Pios-Time": stamp, "X-Pios-Challenge": nonce,
          ...(signed ? { Authorization: "Pios-HMAC " + proof } : {}) } }, res => {
        const chunks: Buffer[] = [];
        res.on("data", (b: Buffer) => chunks.push(b));
        res.once("error", reject);
        res.once("end", () => {
          if (res.statusCode === 200) assert.equal(res.headers["x-pios-proof"],
            commandProof(boot, "result", origin, nonce, stamp, Buffer.concat(chunks), 200));
          resolve(res.statusCode);
        });
      });
      req.once("error", reject);
      req.end(data);
    });
  }
  assert.equal(await send(body, false), 401);
  assert.equal(await send(body + " ", true), 401);
  assert.deepEqual(ok(await call({ kind: "rule.list" })).rules, []);
  const extra = { ...input, actor: "owner" };
  assert.deepEqual(await call(extra), { ok: false, code: "bad_request" });
  assert.equal(await send(body, true), 200);
  assert.equal(await send(body, true), 409);
  assert.equal(ok(await call({ kind: "rule.list" })).rulesEpoch, 2);
});

test("无新消息也会到期：空闲主台的签名事件订阅收到唯一结束通知，失效按钮不得误采纳", async t => {
  const { call, post, done, view } = await connected(t, revisionScenario);
  await post("试用期");
  await done("试用期");
  const f = first(ok(await call({ kind: "evolution.list" })).evidence.filter(e => e.kind === "task_return"));
  const p = ok(await call({ kind: "evolution.propose", clientId: "time", proposal: proposal(f) }));
  const v = ok(await call({ kind: "evolution.verify", id: p.id, expectedRev: p.rev }));
  const snapshot = await view();
  const expiresAt = Date.now() + 350;
  const started = ok(await call({ kind: "evolution.trial", id: v.id, expectedRev: v.rev, limit: 5, expiresAt }));
  assert(started.active);
  let cursor = snapshot.cursor;
  const seen: string[] = [];
  for (let i = 0; i < 4 && !seen.includes("evolution.expired"); i++) {
    // Only an event reader is active. It does not lazily expire proposals.
    const page = ok(await call({ kind: "events.after", cursor, waitMs: 1800 }));
    cursor = page.nextCursor;
    seen.push(...page.events.filter(e => e.entityId === v.id).map(e => e.kind));
    if (!page.events.length) break;
  }
  assert(Date.now() >= expiresAt);
  assert.deepEqual(seen, ["evolution.trial", "evolution.expired"]);
  assert.deepEqual(await call({ kind: "evolution.adopt", id: p.id, expectedRev: started.rev }), { ok: false, code: "conflict" });
  const ended = first(ok(await call({ kind: "evolution.list" })).proposals);
  assert.equal(ended.trial?.closed, "expired");
  assert.equal(ended.trial?.used, 0);
  assert.equal(ended.target.version, started.rollbackRef);
  assert.deepEqual(ok(await call({ kind: "events.after", cursor })).events, []);
});
