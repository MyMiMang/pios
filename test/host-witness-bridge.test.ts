import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { createServer, request, type IncomingMessage, type ServerResponse } from "node:http";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { BUSINESS_PATH, PRODUCT_MANIFEST as p, validPort, type BusinessCommand, type HostWitnessSnapshot, type PrivateBootstrap } from "../packages/contracts/src/index.ts";
import { commandClient, createHostWitness, createMiniSkydiveMcpClient, hostPlatform } from "../packages/platform/src/index.ts";
import { commandProof } from "../packages/platform/src/business.ts";
import { acquireHostInputLease, currentHostInputLeaseOwner } from "../packages/tools/src/host-backend.ts";
import { createMiniSkydiveAdapter } from "../packages/tools/src/miniskydive-adapter.ts";
import { createHostActionGuard, createHostWitnessBridge, hostWitnessProof } from "../apps/desktop/host-witness-bridge.ts";
import { createSpecialistHostAppTool, invokeHostApp } from "../apps/desktop/host-app-tools.ts";
import { startHost } from "../apps/desktop/host.ts";
import { createStream } from "../apps/desktop/stream.ts";
import { toolDispatcher } from "../apps/desktop/tool-dispatch.ts";
import { api, callTool, chatReply, obj, ok, server } from "./runtime-support.ts";
import { currentProviderTurn, setup } from "./scenario.ts";
import { fixture } from "./support.ts";
import { lab, poll } from "./tools-support.ts";

const nonce = () => randomBytes(32).toString("hex");
const signal = new AbortController().signal;
const vectorRequest = Buffer.from('{"humanYieldThresholdMs":350}');
const vectorResponse = Buffer.from('{"platform":"darwin","supported":true,"locked":false,"secureInput":false,"sensitive":false,"frontmostPid":42,"frontmostWindowId":10,"frontmostApp":"Fixture","frontmostTitle":"Fixture Window","focusGeneration":"fixture-focus","humanInputActive":false,"humanIdleMs":600,"blockedReasons":[],"sampledAtMs":1800000000000}');
const snapshot = (change?: Partial<HostWitnessSnapshot>): HostWitnessSnapshot =>
  ({ ...JSON.parse(vectorResponse.toString()), platform: hostPlatform(), sampledAtMs: Date.now(), ...change });
const digest = (data: Buffer) => createHash("sha256").update(data).digest("hex");
const bootstrap = (): PrivateBootstrap => ({ identity: { productId: p.productId, buildId: p.buildId,
  protocolVersion: p.protocolVersion, bootId: nonce(), instanceId: nonce() }, port: 53531, sessionToken: nonce(), challengeSecret: nonce() });

test("T1 §4.2 / T2: body SHA-256 and both HMAC vectors match exactly", () => {
  const boot: PrivateBootstrap = { identity: { productId: "fixture-product", instanceId: "fixture-instance", bootId: "fixture-boot",
    buildId: "fixture-build", protocolVersion: 1 }, port: 53531, sessionToken: "11".repeat(32), challengeSecret: "22".repeat(32) };
  assert.equal(digest(vectorRequest), "b9b9a01661b33e0b4917b610712c102a70fc03be3ff9251e0db8587ebef453e4");
  assert.equal(hostWitnessProof(boot, "request", 41234, "a5".repeat(32), "1800000000000", vectorRequest),
    "af0ef42f19b99092177f70d56c8c54337e3302abf125181a244d04ce4c92873f");
  assert.equal(digest(vectorResponse), "293ce4d1fd79ca4d61d143eb65d9a7e246804fa1d095ab69985b65c4951d31a0");
  assert.equal(hostWitnessProof(boot, "response", 41234, "a5".repeat(32), "1800000000000", vectorResponse),
    "4f1b09332d4e3a963a707534f7c8457e9a09d7652f332edfcb281916992bedbb");
  for (const value of [349, 30_001, 350.1, NaN]) assert.throws(() => createHostWitnessBridge(value), /bad_request/);
});

async function peer(t: TestContext, getBoot: () => PrivateBootstrap, getSample: () => HostWitnessSnapshot = snapshot) {
  let port = 0;
  const state = { mode: "good", calls: 0, change: () => {} };
  const challenges = new Set<string>();
  async function receive(req: IncomingMessage, res: ServerResponse) {
    const data: Buffer[] = [];
    for await (const chunk of req) data.push(chunk);
    const body = Buffer.concat(data), boot = getBoot(), i = boot.identity;
    const stamp = String(req.headers["x-pios-time"]), n = String(req.headers["x-pios-challenge"]);
    const sign = (key: string, frame: string, portInFrame: number, payload: Buffer, bootId = i.bootId) => {
      const msg = [frame, i.productId, i.instanceId, bootId, i.buildId, i.protocolVersion, portInFrame,
        "/v1/host-witness", n, stamp, ...(frame === "witness-response" ? [200] : []), digest(payload)];
      return createHmac("sha256", Buffer.from(key, "hex")).update(msg.join("\n")).digest("hex");
    };
    assert.equal(req.method, "POST");
    assert.equal(req.url, "/v1/host-witness");
    assert.equal(req.headers.host, `127.0.0.1:${port}`);
    assert.equal(req.headers["content-type"], "application/json");
    assert.equal(req.headers["content-length"], String(body.length));
    assert.equal(req.headers["transfer-encoding"], undefined);
    assert.equal(req.headers.origin, undefined);
    assert.deepEqual(body, vectorRequest);
    assert.match(n, /^[a-f0-9]{64}$/);
    assert.match(stamp, /^(0|[1-9][0-9]*)$/);
    assert(Math.abs(Number(stamp) - Date.now()) < 500);
    assert(!challenges.has(n)); challenges.add(n);
    assert.equal(req.headers.authorization, "Pios-HMAC " + sign(boot.sessionToken, "witness-request", port, body));
    state.calls++; state.change();
    if (state.mode === "hold") return;
    const payload = Buffer.from(state.mode === "large" ? " ".repeat(32_769) : JSON.stringify(getSample()));
    const signed = sign(boot.challengeSecret, "witness-response", state.mode === "wrong-port" ? port - 1 : port,
      payload, state.mode === "wrong-boot" ? "00".repeat(32) : i.bootId);
    const proof = state.mode === "bad-proof" ? "00".repeat(32) : state.mode === "double-proof" ? [signed, signed] : signed;
    if (state.mode === "tamper") payload[payload.length - 1] = 32;
    res.writeHead(state.mode === "redirect" ? 302 : state.mode === "non-200" ? 503 : 200, {
      "Content-Type": state.mode === "bad-type" ? "text/plain" : "application/json", "Content-Length": payload.length,
      "X-Pios-Proof": proof, ...(state.mode === "redirect" ? { Location: `http://${p.host}:${port}/redirected` } : {}),
    });
    res.end(payload);
  }
  const failures: unknown[] = [];
  const listener = createServer((req, res) => { void receive(req, res).catch(error => { failures.push(error); res.destroy(); }); });
  await new Promise<void>(resolve => listener.listen(0, p.host, resolve));
  const address = listener.address();
  assert(address && typeof address !== "string");
  port = address.port;
  assert(validPort(port));
  const close = async () => {
    if (listener.listening) await new Promise<void>(resolve => { listener.close(() => resolve()); listener.closeAllConnections(); });
  };
  t.after(async () => { await close(); assert.deepEqual(failures, []); });
  return { state, port, close };
}

test("loopback witness verifies before parsing, rejects all transport faults and does not follow or retry", async t => {
  const boot = bootstrap(), bridge = createHostWitnessBridge();
  await assert.rejects(bridge.probe(signal), /witness_unavailable/);
  const w = await peer(t, () => boot);
  assert.equal(bridge.bind(boot, w.port), "bound");
  assert.equal((await bridge.probe(signal)).frontmostWindowId, 10);
  for (const mode of ["tamper", "bad-proof", "double-proof", "bad-type", "wrong-port", "wrong-boot", "non-200", "redirect", "large"]) {
    w.state.mode = mode;
    const before = w.state.calls;
    await assert.rejects(bridge.probe(signal), /witness_unavailable/, mode);
    assert.equal(w.state.calls, before + 1, mode);
  }
  w.state.mode = "hold";
  const start = performance.now();
  await assert.rejects(bridge.probe(signal), /witness_unavailable/);
  assert(performance.now() - start >= 470 && performance.now() - start < 850);
  const cancel = new AbortController(), cancelled = new Error("run abort fixture");
  w.state.change = () => cancel.abort(cancelled);
  await assert.rejects(bridge.probe(cancel.signal), error => error === cancelled);
  w.state.change = () => bridge.close();
  await assert.rejects(bridge.probe(signal), /witness_unavailable/);
  assert.equal(bridge.bind(boot, w.port), "unavailable");
  const replacement = createHostWitnessBridge();
  assert.equal(replacement.bind(boot, w.port), "bound");
  await w.close();
  await assert.rejects(replacement.probe(signal), /witness_unavailable/);
});

function rpc(boot: PrivateBootstrap, command: object | Buffer, authenticated = true) {
  const body = Buffer.isBuffer(command) ? command : Buffer.from(JSON.stringify(command)), n = nonce(), stamp = String(Date.now()), origin = p.desktopOrigin;
  return new Promise<{ status: number | undefined; value: unknown }>((resolve, reject) => {
    const req = request({ host: p.host, path: BUSINESS_PATH, method: "POST", port: boot.port, agent: false,
      signal: AbortSignal.timeout(3000), headers: { "Content-Type": "application/json", "Content-Length": body.length,
        Origin: origin, Authorization: "Pios-HMAC " + (authenticated ? commandProof(boot, "command", origin, n, stamp, body) : nonce()),
        "X-Pios-Challenge": n, "X-Pios-Time": stamp } }, async res => {
      try {
        const chunks: Buffer[] = [];
        for await (const chunk of res) chunks.push(chunk);
        const raw = Buffer.concat(chunks);
        if (authenticated) assert.equal(res.headers["x-pios-proof"], commandProof(boot, "result", origin, n, stamp, raw, res.statusCode));
        resolve({ status: res.statusCode, value: JSON.parse(raw.toString()) });
      } catch (error) { reject(error); }
    });
    req.once("error", reject); req.end(body);
  });
}

test("only trusted host accepts an authenticated one-shot internal bind; no public registration", async t => {
  const bootOf = async (trusted: boolean) => {
    const host = await startHost(fixture(t), undefined, undefined, undefined, undefined, undefined, undefined,
      trusted ? { nativeWitness: true } : undefined);
    t.after(host.close);
    return host.bootstrap;
  };
  const publicBoot = await bootOf(false), boot = await bootOf(true);
  const bind = { kind: "internal.host_witness.bind", port: 41234 } as const;
  const notPublic: typeof bind.kind extends BusinessCommand["kind"] ? never : true = true;
  assert.equal(notPublic, true);
  assert.deepEqual((await rpc(publicBoot, bind)).value, { ok: false, code: "bad_request" });
  assert.equal((await rpc(boot, bind, false)).status, 401);
  for (const args of [{ port: p.forbiddenLegacyPorts[0] }, { port: boot.port }, { port: 0 }, { port: 65536 }, { port: 2.1 },
    { port: "41234" }, { port: null }, { port: undefined }, { other: 1 }, { kind: "internal.unknown" }])
    assert.deepEqual((await rpc(boot, { ...bind, ...args })).value, { ok: false, code: "bad_request" });
  const duplicate = Buffer.from('{"port":12345,"kind":"internal.host_witness.bind","port":41234}');
  assert.deepEqual((await rpc(boot, duplicate)).value, { ok: false, code: "bad_request" });
  assert.deepEqual((await rpc(boot, bind)).value, { ok: true });
  assert.deepEqual((await rpc(boot, bind)).value, { ok: false, code: "conflict" });
  assert.deepEqual((await rpc(boot, { ...bind, port: 41235 })).value, { ok: false, code: "conflict" });
});

test("quiet preparation does not reserve, dispatch or project; focus keys and expired tickets fail closed", async t => {
  const h = await lab(t), run = h.open("bridge-prepare", []).run;
  let change: Partial<HostWitnessSnapshot> = {};
  const guard = createHostActionGuard(createHostWitness({ probe: () => snapshot(change) }));
  const stream = createStream("test-boot");
  const prepare = () => guard.prepare(run, signal, () => {}, stream.hostAction);
  const manual = { manual: true, expiresAt: Date.now() + 30_000 };
  const execute = await prepare(), started = performance.now();
  const result = execute(manual, () => {}, async (_active, lease) => {
    assert(performance.now() - started >= 350);
    assert.equal(lease.ownerId, run.id);
    assert.deepEqual(stream.after(0).frames.map(f => f.kind === "host.action" && f.phase), ["started"]);
    return "confirmed";
  });
  const lease = acquireHostInputLease("independent");
  assert.deepEqual(stream.after(0).frames, []);
  lease.release();
  assert.equal(await result, "confirmed");
  const [a, b] = stream.after(0).frames;
  assert(a?.kind === "host.action" && b?.kind === "host.action");
  assert.equal(a.callId, b.callId);
  assert.equal(b.phase, "ended");
  assert.equal(b.text, "");
  assert.equal(a.missionId, run.missionId);
  assert.equal(a.messageId, null);

  const cannotDispatch = async () => assert.fail("must not dispatch");
  for (const mutation of [{ frontmostPid: 51 }, { frontmostWindowId: 22 }, { frontmostTitle: "Changed" },
    { frontmostApp: "Changed" }, { focusGeneration: "changed" }]) {
    const execute = await prepare(); change = mutation;
    await assert.rejects(execute(undefined, () => {}, cannotDispatch), /focus_changed/);
    change = {};
  }
  const expired = await prepare();
  await assert.rejects(expired({ manual: true, expiresAt: Date.now() + 50 }, () => {}, cannotDispatch), /witness_unavailable/);
  const busy = await prepare(), competing = acquireHostInputLease("other");
  try { await assert.rejects(busy(manual, () => {}, cannotDispatch), /lease_busy/); } finally { competing.release(); }
  assert.equal(stream.after(0).frames.length, 2);
});

test("in-flight monitor yields and aborts; no replay after unconfirmed dispatch; lease held through teardown", async t => {
  const h = await lab(t), run = h.open("bridge-yield", []).run;
  let calls = 0, current = 0, max = 0, human = false;
  const guard = createHostActionGuard(createHostWitness({ async probe(active) {
    current++; max = Math.max(current, max);
    try { await delay(15, undefined, { signal: active }); return snapshot({ humanInputActive: human }); }
    finally { current--; }
  } }));
  const stream = createStream("test-boot");
  const execute = await guard.prepare(run, signal, () => {}, stream.hostAction);
  await assert.rejects(execute(undefined, () => {}, async active => {
    calls++; human = true;
    await delay(3000, undefined, { signal: active }).catch(async () => {
      assert.equal(currentHostInputLeaseOwner(), run.id);
      assert.throws(() => acquireHostInputLease("competitor"), /lease_busy/);
      await delay(20);
      throw active.reason;
    });
  }), /human_takeover/);
  human = false;
  await assert.rejects(guard.prepare(run, signal, () => {}), /witness_unavailable/);
  assert.equal(max, 1); assert.equal(calls, 1);
  assert.equal(currentHostInputLeaseOwner(), null);
  assert.deepEqual(stream.after(0).frames.map(f => f.kind === "host.action" && f.phase), ["started", "ended"]);
});

test("specialist app uses the shared witness before asking for a ticket; list alone is exempt", async t => {
  const name = "pi.host.app", h = await lab(t);
  h.policy({ hostControl: true });
  const task = h.open("bridge-specialist", [name]), ctx = { ...task.ctx, toolWhitelist: [...task.ctx.toolWhitelist, name] };
  let samples = 0;
  const guard = createHostActionGuard(createHostWitness({ probe: () => { samples++; return snapshot({ locked: true }); } }));
  const tool = createSpecialistHostAppTool(() => true, { guard });
  const dispatch = toolDispatcher(h.s, task.active, () => {}, async () => assert.fail("must not ask on preflight denial"));
  const mock = { ...tool, async execute() {
    return (await invokeHostApp({ action: "list" }, signal, () => true, async () => assert.fail("list approval"), "darwin",
      async () => "Fixture Editor")).value;
  } };
  assert.deepEqual((await dispatch(ctx, mock, { action: "list" })).value, { ok: true, apps: ["Fixture Editor"] });
  assert.equal(samples, 0);
  const blocked = obj((await dispatch(ctx, mock, { action: "clipboard_read" })).value);
  assert.equal(blocked.reason, process.platform === "darwin" ? "screen_locked" : "host_app_unsupported_platform");
  assert.equal(samples, process.platform === "darwin" ? 1 : 0);
  assert.deepEqual(h.s.getMissionTree(task.root.id).approvals, []);
});

test("production composition: unbound ordinary chat works, input waits for approval, then rechecks driver/native focus", async t => {
  let attempt = 0, sent = 0, mode = "unbound", generation = "driver-1";
  const feedback: Record<string, unknown>[] = [];
  const pendingDispatch = Promise.withResolvers<void>();
  const f = fixture(t);
  const provider = await server(t, (body, res) => {
    const { toolMessages } = currentProviderTurn(body);
    if (toolMessages.length) {
      feedback.push(obj(JSON.parse(String(toolMessages.at(-1)?.content))));
      chatReply(res, "检查完成"); return;
    }
    callTool(res, "pi.host.input", { kind: "type", text: "fixture-private-input" }, `host-${++attempt}`);
  });
  const host = await startHost(f, { host: { version: "0.76.3", inspect: () => ({ generation, locked: false, secureInput: false,
    sensitive: false, application: "Editor", title: "Fixture Window", displays: [{ id: "primary", width: 640, height: 480, scale: 1 }] }),
    async screen() { return { index: 1, generation, display: "primary", elements: [] }; },
    async input(_action, _expected, active) { sent++; await pendingDispatch.promise; active.throwIfAborted(); return { confirmed: true }; },
  } }, undefined, undefined, undefined, undefined, undefined, { nativeWitness: true });
  t.after(() => { pendingDispatch.resolve(); return host.close(); });
  const call = commandClient(host.bootstrap);
  const w = await peer(t, () => host.bootstrap, () => snapshot(mode === "drift" ? { frontmostWindowId: 17 } : {}));
  const chan = ok(await call({ kind: "channel.put", channel: api(provider.url), expectedRevision: 0 }));
  ok(await call({ kind: "account.put", expectedRevision: chan.revision,
    account: { channel: "loop", id: "main", auth: "api_key", proxyId: null }, secret: "offline-fixture" }));
  ok(await call({ kind: "company.initialize", setup: { ...setup, allowedModels: setup.allowedModels.slice(0, 1) } }));
  const policy = ok(await call({ kind: "tools.policy.get" }));
  ok(await call({ kind: "tools.policy.set", expectedRev: policy.rev, patch: { hostControl: true } }));
  const submit = async (tag: string) => ok(await call({ kind: "message.submit", message: { clientId: tag, content: tag } }));
  const approve = async () => {
    const card = await poll(async () => ok(await call({ kind: "chat.approvals.list" })).find(x => x.state === "pending"));
    assert(!JSON.stringify(card).includes("fixture-private-input"));
    ok(await call({ kind: "chat.approval.respond", id: card.id, decision: "approved" }));
    return performance.now();
  };
  const frames = async () => ok(await call({ kind: "stream.after", cursor: 0, limit: 500 })).frames.filter(x => x.kind === "host.action");
  const unbound = await submit("unbound");
  await poll(async () => ok(await call({ kind: "message.result", messageId: unbound.id })).outputs[0]);
  assert.equal(feedback[0]?.reason, "witness_unavailable"); assert.equal(sent, 0);
  assert.deepEqual(await frames(), []);
  assert.deepEqual((await rpc(host.bootstrap, { kind: "internal.host_witness.bind", port: w.port })).value, { ok: true });
  mode = "stable";
  const same = await submit("same-focus");
  await poll(async () => ok(await call({ kind: "chat.approvals.list" })).find(x => x.state === "pending"));
  assert.deepEqual(await frames(), []);
  const approved = await approve();
  assert.deepEqual(await frames(), []);
  await poll(async () => (await frames()).find(x => x.phase === "started"));
  assert(performance.now() - approved >= 330);
  assert.equal(sent, 1);
  pendingDispatch.resolve();
  await poll(async () => ok(await call({ kind: "message.result", messageId: same.id })).outputs[0]);
  assert.deepEqual((await frames()).map(x => x.phase), ["started", "ended"]);
  assert((await frames()).every(x => x.text === "" && x.messageId === same.id));
  for (const drift of ["native", "driver"]) {
    const msg = await submit(`drift-${drift}`);
    await poll(async () => ok(await call({ kind: "chat.approvals.list" })).find(x => x.state === "pending"));
    if (drift === "native") mode = "drift";
    else generation = "driver-2";
    await approve();
    await poll(async () => ok(await call({ kind: "message.result", messageId: msg.id })).outputs[0]);
    mode = "stable";
    assert.equal(feedback.at(-1)?.reason, "focus_changed");
    assert.equal(sent, 1); assert.equal((await frames()).length, 2);
  }
  const voice = { kind: "voice.transcribe" as const, audioBase64: "YQ==", mediaType: "audio/wav" };
  const off = await call(voice);
  assert(!off.ok && off.code === "conflict" && off.detail?.includes("语音总开关未开启"));
  ok(await call({ kind: "voice.config.set", patch: { enabled: true } }));
  const modeOff = await call(voice);
  assert(!modeOff.ok && modeOff.code === "conflict" && modeOff.detail?.includes("语音识别未开启"));
});

test("MiniSkydive can consume the same bridge without becoming the production backend", async t => {
  const boot = bootstrap(), bridge = createHostWitnessBridge();
  let change: Partial<HostWitnessSnapshot> = {}, calls = 0;
  const w = await peer(t, () => boot, () => snapshot(change));
  bridge.bind(boot, w.port);
  const client = createMiniSkydiveMcpClient(() => ({
    async request(message) {
      if (message.method === "initialize") return { id: message.id, jsonrpc: "2.0", result: { protocolVersion: "2024-11-05",
        serverInfo: { name: "skydive-computer-use", version: "0.1.0" }, capabilities: { tools: {} } } };
      calls++;
      return { id: message.id, jsonrpc: "2.0", result: { isError: false, content: obj(message.params).name === "computer_screenshot" ? [
        { type: "text", text: "Screenshot seq=1 resolution=640x480 px (X in 0..640, Y in 0..480)." },
        { type: "image", mimeType: "image/jpeg", data: "/9j/2Q==" },
      ] : [{ type: "text", text: "fixture" }] } };
    },
    async notify() {}, async close() {},
  }));
  const adapter = createMiniSkydiveAdapter({ witness: createHostWitness({ probe: bridge.probe }), client, platform: hostPlatform(),
    allowedApps: ["Calculator"], audit() {}, displays: () => [{ id: "primary", width: 640, height: 480, scale: 1 }] });
  const focus = snapshot();
  for (const [tool, args] of [["screenshot", {}], ["batch_actions", { actions: [{ verb: "type", text: "offline" }] }],
    ["open_app", { app: "Calculator" }], ["open_url", { url: "https://example.invalid" }]] as const)
    await adapter.perform(tool, args, focus, signal);
  assert.equal(calls, 4);
  for (const [failure, reason] of [[{ locked: true }, "screen_locked"], [{ secureInput: true }, "secure_input"],
    [{ sensitive: true }, "sensitive_window"], [{ humanInputActive: true }, "human_takeover"],
    [{ frontmostWindowId: 12 }, "focus_changed"], [{ blockedReasons: ["permission_missing"] }, "permission_missing"]] as const) {
    change = failure;
    await assert.rejects(adapter.perform("screenshot", {}, focus, signal), { message: reason });
  }
  change = {};
  const held = acquireHostInputLease("other");
  try { await assert.rejects(adapter.perform("screenshot", {}, focus, signal), /lease_busy/); } finally { held.release(); }
  for (const [tool, args, reason] of [["computer_delegate", {}, "disallowed_tool"], ["screenshot", { save_path: "fixture" }, "unsafe_path"],
    ["open_url", { url: "file:///fixture" }, "disallowed_protocol"]] as const)
    await assert.rejects(adapter.perform(tool, args, focus, signal), { message: reason });
  assert.equal(calls, 4);
  await w.close();
  await assert.rejects(adapter.perform("screenshot", {}, focus, signal), /witness_unavailable/);
});
