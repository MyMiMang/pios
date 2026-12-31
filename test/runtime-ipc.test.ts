import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { request, type ServerResponse } from "node:http";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { BUSINESS_PATH, PRODUCT_MANIFEST as p, type ApprovalCard, type BusinessCommand,
  type PrivateBootstrap } from "../packages/contracts/src/index.ts";
import { commandClient, startIpc } from "../packages/platform/src/index.ts";
import { commandProof } from "../packages/platform/src/business.ts";
import { proof } from "../packages/platform/src/proof.ts";
import { startHost } from "../apps/desktop/host.ts";
import { binding, first, harness, project, worker } from "./company-support.ts";
import { callTool, obj, ok, selection, server } from "./runtime-support.ts";
import { artifact, scenario, setup } from "./scenario.ts";
import { fixture } from "./support.ts";
import { legacy } from "./fixtures/legacy.ts";

const nonce = () => randomBytes(32).toString("hex");
function send(boot: PrivateBootstrap, data: string, headers: Record<string, string>, path = BUSINESS_PATH) {
  return new Promise<{ code: number | undefined; output: string; mac: string | string[] | undefined }>((resolve, reject) => {
    const req = request({ host: p.host, port: boot.port, method: "POST", path, agent: false,
      headers: { "Content-Length": Buffer.byteLength(data), "Content-Type": "application/json", ...headers },
      signal: AbortSignal.timeout(3000) }, res => {
      let output = "";
      res.setEncoding("utf8");
      res.on("data", chunk => { output += String(chunk); });
      res.once("error", reject);
      res.once("end", () => resolve({ code: res.statusCode, output, mac: res.headers["x-pios-proof"] }));
    });
    req.once("error", reject);
    req.end(data);
  });
}

test("业务双向 HMAC 与 Rust 向量一致，覆盖请求与回复的完整字节和身份", () => {
  const boot: PrivateBootstrap = {
    identity: { productId: p.productId, instanceId: "11".repeat(32), bootId: "22".repeat(32),
      buildId: p.buildId, protocolVersion: p.protocolVersion },
    port: 49152, sessionToken: "33".repeat(32), challengeSecret: "44".repeat(32),
  };
  const challenge = "55".repeat(32), stamp = "1800000000000";
  const a = Buffer.from('{"kind":"runtime.view"}'), b = Buffer.from('{"ok":true,"value":{}}');
  assert.equal(commandProof(boot, "command", p.desktopOrigin, challenge, stamp, a),
    "0f206143260217a437e4958a304f758b231ca1572e279e35fe03aee9003524e6");
  assert.equal(commandProof(boot, "result", p.desktopOrigin, challenge, stamp, b, 200),
    "d8441a93a65fd38c1c4c40a003ae4983355c8723cdfef5771d8e5364ec60a3f0");
});

test("逐请求验证：错令牌、篡改正文、错来源/主机、超窗、跨用途、并发重放均不执行业务", async () => {
  let handled = 0;
  const service = await startIpc(nonce(), nonce(), async () => ({ ok: true, value: ++handled }));
  try {
    const boot = service.bootstrap;
    const data = '{"kind":"runtime.view"}';
    const signed = (challenge = nonce(), time = String(Date.now())) => ({
      Origin: p.desktopOrigin, "X-Pios-Challenge": challenge, "X-Pios-Time": time,
      Authorization: "Pios-HMAC " + commandProof(boot, "command", p.desktopOrigin, challenge, time, Buffer.from(data)),
    });
    const a = signed();
    assert.equal((await send(boot, data, { Origin: p.desktopOrigin })).code, 401);
    assert.equal((await send(boot, data, { ...a, Authorization: "Pios-HMAC " + nonce() })).code, 401);
    assert.equal((await send(boot, data + " ", a)).code, 401);
    assert.equal((await send(boot, data, { ...a, Origin: "https://example.invalid" })).code, 403);
    assert.equal((await send(boot, data, { ...a, Host: "example.invalid" })).code, 403);
    assert.equal((await send(boot, data, signed(nonce(), String(Date.now() - 70_000)))).code, 401);
    assert.equal((await send(boot, data, { ...a, Authorization:
      "Pios-HMAC " + proof(boot, "request", a.Origin, a["X-Pios-Challenge"]) })).code, 401);
    for (const path of [legacy.probe, "/api/foo", "/ipc/v1/command?method=other"])
      assert.equal((await send(boot, data, a, path)).code, 404);
    assert.equal(handled, 0);
    const replies = await Promise.all([send(boot, data, a), send(boot, data, a)]);
    assert.deepEqual(replies.map(x => x.code).sort(), [200, 409]);
    const reply = replies.find(x => x.code === 200)!;
    assert.equal(reply.mac, commandProof(boot, "result", a.Origin, a["X-Pios-Challenge"], a["X-Pios-Time"], Buffer.from(reply.output), 200));
    assert.equal(handled, 1);
  } finally { await service.close(); }
});

test("大包导入只放行双签指定长度和用途：单凭原始请求签名、换长度、换命令均不能执行", async () => {
  let handled = 0;
  const service = await startIpc(nonce(), nonce(), async () => ({ ok: true, value: ++handled }));
  try {
    const boot = service.bootstrap;
    const payload = "x".repeat(2_097_152);
    const data = JSON.stringify({ kind: "import.put", data: payload });
    function headers(body: string, extraBytes = 0) {
      const challenge = nonce(), stamp = String(Date.now());
      const sign = (text: string) => commandProof(boot, "command", p.desktopOrigin, challenge, stamp, Buffer.from(text));
      return {
        Origin: p.desktopOrigin, "X-Pios-Challenge": challenge, "X-Pios-Time": stamp,
        Authorization: "Pios-HMAC " + sign(body),
        "X-Pios-Import-Proof": sign("import.put:" + (Buffer.byteLength(body) + extraBytes)),
      };
    }
    // Send only the headers: an unauthenticated large allocation must be refused before the body.
    const missing: Record<string, string> = headers(data);
    delete missing["X-Pios-Import-Proof"];
    for (const h of [missing, headers(data, 1)]) {
      const requestHeaders = { ...h, "Content-Length": String(Buffer.byteLength(data)) };
      assert.equal((await send(boot, "", requestHeaders)).code, 400);
    }
    const other = JSON.stringify({ kind: "skills.publish", body: payload });
    const bad = await send(boot, other, headers(other));
    assert.deepEqual(JSON.parse(bad.output), { ok: false, code: "bad_request" });
    assert.equal(handled, 0);
    const good = await send(boot, data, headers(data));
    assert.equal(good.code, 200);
    assert.equal(handled, 1);
  } finally { await service.close(); }
});

test("错误产品在发送业务正文之前即被拒绝；通过握手后伪造结果仍不可信", async t => {
  let bodies = 0, impersonate = true;
  const fake = await server(t, (_payload, res, req) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    if (req.url === p.handshakePath) {
      const challenge = String(req.headers["x-pios-challenge"]);
      res.end(JSON.stringify(impersonate ? legacy.payload : {
        ...boot.identity, challenge, proof: proof(boot, "response", p.desktopOrigin, challenge),
      }));
    } else { bodies++; res.end('{"ok":true,"value":"fake"}'); }
  });
  const boot = { port: Number(new URL(fake.url).port), challengeSecret: nonce(), sessionToken: nonce(),
    identity: { productId: p.productId, protocolVersion: p.protocolVersion, buildId: p.buildId,
      instanceId: nonce(), bootId: nonce() } };
  const call = commandClient(boot);
  await assert.rejects(call({ kind: "runtime.view" }), /identity_mismatch/);
  assert.equal(bodies, 0);
  impersonate = false;
  await assert.rejects(call({ kind: "runtime.view" }), /identity_mismatch/);
  assert.equal(bodies, 1);
});

test("真实认证宿主：配渠道账号代理、初始化换模、独立问答、三层问卡与暂停、交付导出、翻篇、增量重连和重开", async t => {
  const f = fixture(t);
  let preview = true;
  let review: ServerResponse | undefined;
  const question = (res: ServerResponse) => callTool(res, "approval.request", { approval: {
    kind: "question", action: { summary: "采用哪个标题？", parameters: {} },
  } }, "ask");
  const provider = await scenario(t, { worker(goal, name, res, replies) {
    if (preview && !replies.length) callTool(res, "artifact.submit", { artifact: { ...artifact("预览"), kind: "draft" } });
    else if (preview) { preview = false; review = res; }
    else if (!replies.length) question(res);
    else {
      assert.equal(obj(replies.at(-1)).answer, "周报");
      callTool(res, "artifact.submit", { artifact: artifact(goal + "-" + name) }, "result");
    }
    return true;
  } });
  const host = await startHost(f);
  const call = commandClient(host.bootstrap);
  const current = async () => ok(await call({ kind: "console.snapshot" }));
  async function waitFor<T>(ask: () => Promise<T | null | undefined>): Promise<T> {
    const end = Date.now() + 6000;
    while (Date.now() < end) {
      const item = await ask();
      if (item) return item;
      await delay(15);
    }
    throw new Error("Timed out: " + JSON.stringify((await current()).running.map(r => r.state)));
  }
  const cardFor = () => waitFor<ApprovalCard>(async () => (await current()).waiting[0]);
  const submit = async (value: string) =>
    ok(await call({ kind: "message.submit", message: { content: value, clientId: value } }));
  try {
    assert.equal(ok(await call({ kind: "runtime.view" })).revision, 0);
    assert.deepEqual(await call({ kind: "console.snapshot" }), { ok: false, code: "not_found" });
    ok(await call({ kind: "channel.put", expectedRevision: 0, channel: provider.definition }));
    const settings = ok(await call({ kind: "account.put", expectedRevision: 1,
      account: { channel: "loop", id: "a", proxyId: null, auth: "api_key" }, secret: "offline-only" }));
    assert(!JSON.stringify(settings).includes("offline-only"));
    ok(await call({ kind: "proxy.put", expectedRevision: 2, proxy: { id: "spare", url: provider.url } }));
    ok(await call({ kind: "account.put", expectedRevision: 3,
      account: { channel: "loop", id: "b", proxyId: null, auth: "api_key" }, secret: "offline-b" }));
    ok(await call({ kind: "account.select", expectedRevision: 4, channel: "loop", accountId: "b", drain: "wait" }));
    ok(await call({ kind: "account.remove", expectedRevision: 5, channel: "loop", accountId: "a" }));
    ok(await call({ kind: "proxy.remove", expectedRevision: 6, proxyId: "spare" }));
    const company = ok(await call({ kind: "company.initialize", setup }));
    const original = await current();
    ok(await call({ kind: "company.models", expectedRulesEpoch: company.rulesEpoch, models: setup.allowedModels }));
    const lead = ok(await call({ kind: "executive.configure", selection: selection({ model: "lead" }), expectedRev: 1 }));
    assert.equal(lead.rev, 2);
    const daily = await submit("问问题");
    await waitFor(async () => ok(await call({ kind: "message.result", messageId: daily.id })).outputs[0]);
    assert.equal(first((await current()).replies).receipt.route.sent.model, "lead");
    ok(await call({ kind: "executive.configure", selection: selection(), expectedRev: 2 }));
    const job = await submit("提案");
    assert.deepEqual(await submit("提案"), job);
    const reviewing = await waitFor(async () => review);
    const draft = first(ok(await call({ kind: "artifact.list" })));
    assert.equal(draft.kind, "draft");
    const adopt = { kind: "artifact.accept", id: draft.id, note: "已查看草稿" } as const;
    assert.equal(ok(await call(adopt)).verificationLevel, "owner_accepted");
    assert.deepEqual(await call(adopt), { ok: false, code: "conflict" });
    assert.deepEqual((await current()).recent, []);
    question(reviewing);
    const pending = await cardFor();
    const missionId = pending.missionId;
    const approval = { ...binding(pending), decision: "answer" as const, answer: "周报" };
    const pause = ok(await call({ kind: "mission.pause", missionId, expectedEpoch: 1 }));
    assert.equal(pause.draining.length, 1);
    assert.deepEqual(await call({ kind: "decision.respond", response: approval }), { ok: false, code: "conflict", reason: "approval_binding_changed", detail: "任务、项目或规矩版本已变，这张审批卡已失效。" });
    const paused = await waitFor(async () => (await current()).missions.find(m => m.controlState === "paused"));
    ok(await call({ kind: "mission.resume", missionId, expectedEpoch: paused.epoch }));
    const second = await cardFor();
    assert.notEqual(second.id, pending.id);
    const answer = { ...binding(second), decision: "answer" as const, answer: "周报" };
    assert.equal(ok(await call({ kind: "decision.respond", response: answer })).consumedAt, null);
    assert.deepEqual(await call({ kind: "decision.respond", response: answer }), { ok: false, code: "conflict", reason: "approval_already_settled", detail: "这张审批卡已处理，不需要再操作。" });
    const delivery = await waitFor(async () => (await current()).recent[0]);
    const tree = ok(await call({ kind: "mission.tree", missionId }));
    assert.equal(tree.root.controlState, "completed");
    assert.equal(ok(await call({ kind: "department.view" })).length, 1);
    assert.equal(first(ok(await call({ kind: "artifact.list", missionId }))).id, delivery.id);
    assert.deepEqual(await call({ kind: "artifact.accept", id: delivery.id, note: "封存后不得改写" }),
      { ok: false, code: "conflict" });
    const file = ok(await call({ kind: "artifact.export", id: delivery.id }));
    assert.equal(Buffer.from(file.data, "base64").toString(), "提案-write");
    const page = ok(await call({ kind: "events.after", cursor: original.cursor, limit: 3 }));
    assert(page.hasMore && page.nextCursor < page.watermark);
    const tail = ok(await call({ kind: "events.after", cursor: page.nextCursor }));
    assert.equal(first(tail.events).seq, page.nextCursor + 1);
    assert(!JSON.stringify(tail).includes("周报"));
    assert(ok(await call({ kind: "stream.after", cursor: 0 })).frames.some(x => x.text === "主台答复"));
    ok(await call({ kind: "segment.turn" }));
    assert.equal((await current()).replies.length, 0);
    assert.equal((await current()).messages.length, 0);
    assert.equal((await current()).recent[0]?.id, delivery.id);
    for (const attack of [{ kind: "run.start", runId: "fake" }, { kind: "company.initialize", runId: "fake" },
      { kind: "mission.open", mission: {} }, { kind: "console.snapshot", actor: "owner" }]) {
      assert.deepEqual(await call(attack as unknown as BusinessCommand), { ok: false, code: "bad_request" });
    }
  } finally { await host.close(); }
  const next = await startHost(f);
  try {
    const reload = commandClient(next.bootstrap);
    const view = ok(await reload({ kind: "runtime.view" }));
    assert.equal(view.revision, 7);
    assert.equal(view.accounts.find(a => a.active)?.id, "b");
    assert(!JSON.stringify(view).includes("offline-b"));
    assert.equal(ok(await reload({ kind: "console.snapshot" })).recent.length, 1);
    await assert.rejects(commandClient({ ...host.bootstrap, port: next.bootstrap.port })({ kind: "console.snapshot" }));
  } finally { await next.close(); }
});

test("已认证的待核实操作：核实前不可取消或恢复，老板确认后可撤项且不可重用旧操作", async t => {
  const h = harness(t);
  const p = project(h.store, "待核实");
  const w = worker(h.store, p);
  const pause = h.store.pauseMission(p.root.id, p.root.epoch);
  for (const handle of pause.draining) h.store.markRunDrained(handle.id, handle.id === w.employee.id ? ["外部结果不明"] : []);
  h.store.close();
  const host = await startHost(h.f);
  try {
    const call = commandClient(host.bootstrap);
    const target = { missionId: p.root.id, expectedEpoch: pause.mission.epoch };
    for (const kind of ["mission.resume", "mission.cancel"] as const)
      assert.equal((await call({ kind, ...target })).ok, false);
    const command = { kind: "effects.confirm", runId: w.employee.id, ...target, note: "已核实终态" } as const;
    const run = ok(await call(command));
    assert.equal(run.pendingUnknownEffects.length, 0);
    assert.equal(run.reconciliation?.note, command.note);
    assert.equal(ok(await call({ kind: "mission.cancel", ...target })).controlState, "cancelled");
    assert.equal((await call(command)).ok, false);
  } finally { await host.close(); }
});

test("带签名的长轮询：提交自动唤醒、空页到时退出，断连不消费游标，换启动代次明确要求重新对账", async t => {
  const h = harness(t);
  const firstCursor = h.store.getConsoleSnapshot().cursor;
  h.store.close();
  const host = await startHost(h.f);
  try {
    const call = commandClient(host.bootstrap);
    const pending = call({ kind: "events.after", cursor: firstCursor, waitMs: 1500 });
    await delay(30);
    ok(await call({ kind: "segment.turn" }));
    const page = ok(await pending);
    assert.equal(page.events.at(-1)?.kind, "segment.opened");
    const empty = ok(await call({ kind: "events.after", cursor: page.nextCursor, waitMs: 20 }));
    assert.equal(empty.nextCursor, page.nextCursor);
    assert.equal(empty.events.length, 0);
    const stop = new AbortController();
    const cancelled = assert.rejects(call({ kind: "events.after", cursor: page.nextCursor, waitMs: 25000 }, stop.signal),
      { name: "AbortError" });
    await delay(25);
    stop.abort();
    await cancelled;
    ok(await call({ kind: "segment.turn" }));
    assert.equal(ok(await call({ kind: "events.after", cursor: page.nextCursor })).events.length, 1);
    assert.equal((await call({ kind: "events.after", cursor: 0, waitMs: 25001 })).ok, false);
    const stream = ok(await call({ kind: "stream.after", cursor: 0, bootId: nonce(), waitMs: 25000 }));
    assert.equal(stream.gap, true);
    assert.equal(stream.bootId, host.bootstrap.identity.bootId);
  } finally { await host.close(); }
});
