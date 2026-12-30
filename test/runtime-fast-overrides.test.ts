import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { openCompanyWithWriter } from "@pios/company";
import type { ChannelDefinition, ChannelKind } from "@pios/contracts";
import { createPiDirectPerform } from "@pios/pi-adapter";
import { acquireWriter, runtimeFiles } from "@pios/platform";
import { createCatalog, createRuntime, RuntimeError, solve } from "@pios/runtime";
import { modelMetadata } from "../packages/runtime/src/discovery.ts";
import { api, chatReply, configure, environment, model, selection, server, signedInCli, turn, type Json } from "./runtime-support.ts";
import { fixture } from "./support.ts";

const NON_FAST_KINDS: readonly ChannelKind[] = ["anthropic", "gemini", "antigravity", "claude-code", "opencode", "muse"];

function codexFixture(root: string): string {
  const script = join(root, "mock-codex-fast.mjs");
  writeFileSync(script, `
import { createInterface } from "node:readline";
const mode = process.argv[2] || "priority";
const send = row => process.stdout.write(JSON.stringify(row) + "\\n");
const rpc = (id, result) => send({ jsonrpc: "2.0", id, result });
let threadId = "thr_fast_1";
let turnSeq = 0;
const line = createInterface({ input: process.stdin });
for await (const raw of line) {
  const row = JSON.parse(raw);
  const { method, id, params: p } = row;
  if (method === "initialize") { rpc(id, {}); continue; }
  if (method === "account/read") { rpc(id, { loggedIn: true, account: { email: "codex@example.com" } }); continue; }
  if (method === "account/rateLimits/read") { rpc(id, {}); continue; }
  if (method === "model/list") {
    const entry = mode === "explicit-false"
      ? { id: "gpt-5.3-codex", supportsFast: false, serviceTiers: [] }
      : mode === "upstream-priority"
        ? { id: "gpt-5.3-codex", serviceTiers: [{ id: "priority" }] }
        : mode === "default-only" || mode === "default-only-override"
          ? { id: "gpt-5.3-codex", serviceTiers: ["default"] }
          : { id: "gpt-5.3-codex", serviceTiers: [], additionalSpeedTiers: [] };
    rpc(id, { data: [entry, { id: "other-model", serviceTiers: [] }] });
    continue;
  }
  if (method === "thread/start") {
    rpc(id, { thread: { id: threadId }, model: p.model });
    continue;
  }
  if (method === "turn/start") {
    if (mode === "rpc-reject") {
      send({ jsonrpc: "2.0", id, error: { code: -32602, message: "Unsupported serviceTierForTurn: priority" } });
      continue;
    }
    const turnId = "turn_" + (++turnSeq);
    rpc(id, { turn: { id: turnId } });
    if (mode === "turn-reject") {
      send({ method: "turn/completed", params: { threadId, turn: {
        id: turnId, status: "failed", error: { message: "priority service tier is not enabled for this account" },
      } } });
      continue;
    }
    send({ method: "item/agentMessage/delta", params: {
      threadId, turnId, delta: JSON.stringify({ tier: p.serviceTierForTurn ?? null, model: p.model }),
    } });
    const turn = { id: turnId, status: "completed",
      ...(mode === "priority" || mode === "default-only-override" ? { serviceTier: "priority" }
        : mode === "standard" ? { serviceTier: "default" } : {}) };
    send({ method: "turn/completed", params: { threadId, turn } });
  }
}
`, "utf8");
  return script;
}

test("modelMetadata 精确区分未上报/空数组与显式否认，catalog 严检 fastOverrides", () => {
  assert.equal(modelMetadata({ id: "m1" }).supportsFast, undefined);
  assert.equal(modelMetadata({ id: "m2", serviceTiers: [], additionalSpeedTiers: [] }).supportsFast, undefined);
  assert.equal(modelMetadata({ id: "m3", serviceTiers: ["default"] }).supportsFast, false);
  assert.equal(modelMetadata({ id: "m4", supportsFast: false, serviceTiers: [] }).supportsFast, false);
  assert.equal(modelMetadata({ id: "m5", serviceTiers: ["priority"] }).supportsFast, true);
  assert.equal(modelMetadata({ id: "m6", additional_speed_tiers: [{ tier: "fast" }] }).supportsFast, true);

  const base = api("http://127.0.0.1:3000", "openai-compatible", [model("gpt-5"), model("deepseek-chat")]);
  assert.throws(() => createCatalog([{ ...base, fastOverrides: { "gpt-5": "yes" as unknown as boolean } }]), /invalid_fast_overrides/);
  assert.throws(() => createCatalog([{ ...base, fastOverrides: { "bad model id": true } }]), /invalid_model/);
  const tooMany = Object.fromEntries(Array.from({ length: 1025 }, (_, i) => ["m" + i, false]));
  assert.throws(() => createCatalog([{ ...base, fastOverrides: tooMany }]), /invalid_fast_overrides/);

  for (const kind of NON_FAST_KINDS) {
    const cli = kind === "antigravity" || kind === "claude-code" || kind === "opencode" || kind === "muse";
    const endpoint = cli ? undefined : kind === "gemini"
      ? "http://127.0.0.1:3000/v1beta/models/{model}:streamGenerateContent" : "http://127.0.0.1:3000/v1/messages";
    const item = model("m1", cli ? { nativeExecution: true, requiresIsolatedHome: true, history: "unknown" } : {});
    const def: ChannelDefinition = { id: "c1", kind, ...(endpoint ? { endpoint } : {}), models: [item] };
    assert.throws(() => createCatalog([{ ...def, fastOverrides: { m1: true } }]), /unsupported_fast/, kind);
    assert.throws(() => createCatalog([{ ...def, models: [{ ...item, capabilities: { ...item.capabilities, supportsFast: true } }] }]),
      /unsupported_fast/, kind);
    const safe = createCatalog([{ ...def, fastOverrides: { m1: false } }]);
    assert.equal(safe.get("c1").models[0]?.capabilities.supportsFast, false);
  }
});

test("中转站 openai-compatible：fastOverrides 仅放行已声明模型，真实请求带 service_tier 且如实回执并覆盖 Pi SDK 路径", async t => {
  const seen: Json[] = [];
  let replyMode: "priority" | "default" | "omit" | "sse-echo" | "reject400" = "priority";
  const { url } = await server(t, (body, res, req) => {
    if (req.method === "GET" && req.url === "/v1/models") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: "gpt-5" }, { id: "deepseek-chat" }] }));
      return;
    }
    seen.push(body);
    if (replyMode === "reject400") {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "Unknown parameter: 'service_tier'", param: "service_tier", type: "invalid_request_error" } }));
      return;
    }
    if (replyMode === "sse-echo") return chatReply(res, "ok-sse", { service_tier: "priority" });
    res.writeHead(200, { "Content-Type": "application/json" });
    const tier = replyMode === "priority" ? { service_tier: "priority" }
      : replyMode === "default" ? { service_tier: "default" } : {};
    res.end(JSON.stringify({
      model: "gpt-5", ...tier, choices: [{ message: { content: "ok-" + replyMode }, finish_reason: "stop" }],
    }));
  });

  const runDirect = async (withPiAdapter: boolean) => {
    const h = environment(t, withPiAdapter ? { runtime: { directPerform: createPiDirectPerform() } } : {});
    t.after(() => h.runtime.close());
    const discovered = await h.runtime.discovery({
      kind: "channel.models.discover", channelKind: "openai-compatible", endpoint: url, anonymous: true,
    }, AbortSignal.timeout(5000));
    assert("models" in discovered);
    assert.equal(discovered.models.find(m => m.id === "gpt-5")?.supportsFast, undefined);
    assert.equal(discovered.models.find(m => m.id === "deepseek-chat")?.supportsFast, undefined);

    const def: ChannelDefinition = {
      ...api(url, "openai-compatible", [model("gpt-5"), model("deepseek-chat")]),
      fastOverrides: { "gpt-5": true },
    };
    await configure(h.runtime, def);
    const view = h.runtime.view().channels.find(c => c.id === "loop")!;
    assert.equal(view.models.find(m => m.id === "gpt-5")?.capabilities.supportsFast, true);
    assert.equal(view.models.find(m => m.id === "deepseek-chat")?.capabilities.supportsFast, false);
    assert.throws(() => solve(view, selection({ model: "deepseek-chat", fast: true })), /unsupported_fast/);
    assert.throws(() => h.runtime.roleCapabilities(selection({ model: "deepseek-chat", fast: true })), /unsupported_fast/);

    // 1) priority echo
    replyMode = "priority";
    const t1 = turn(h, selection({ model: "gpt-5", fast: true }));
    const r1 = await t1.session.execute(t1.input);
    assert.equal(seen.at(-1)?.service_tier, "priority");
    assert.deepEqual(r1.receipt.route.fast, { requested: true, dispatched: true, observed: "fast" });

    // 2) default echo
    replyMode = "default";
    const t2 = turn(h, selection({ model: "gpt-5", fast: true }));
    const r2 = await t2.session.execute(t2.input);
    assert.equal(seen.at(-1)?.service_tier, "priority");
    assert.deepEqual(r2.receipt.route.fast, { requested: true, dispatched: true, observed: "standard" });

    // 3) no echo -> unconfirmed (never fake fast)
    replyMode = "omit";
    const t3 = turn(h, selection({ model: "gpt-5", fast: true }));
    const r3 = await t3.session.execute(t3.input);
    assert.equal(seen.at(-1)?.service_tier, "priority");
    assert.deepEqual(r3.receipt.route.fast, { requested: true, dispatched: true, observed: "unconfirmed" });

    // 3b) SSE chunk echo of service_tier -> unconfirmed (streaming chunk is not authoritative tier proof)
    replyMode = "sse-echo";
    const tSse = turn(h, selection({ model: "gpt-5", fast: true }));
    const rSse = await tSse.session.execute(tSse.input);
    assert.equal(seen.at(-1)?.service_tier, "priority");
    assert.deepEqual(rSse.receipt.route.fast, { requested: true, dispatched: true, observed: "unconfirmed" });

    // 4) fast: false -> never sends service_tier even when model has fastOverrides: true
    replyMode = "omit";
    const hOff = environment(t, withPiAdapter ? { runtime: { directPerform: createPiDirectPerform() } } : {});
    t.after(() => hOff.runtime.close());
    await configure(hOff.runtime, def);
    const tOff = turn(hOff, selection({ model: "gpt-5", fast: false }));
    const rOff = await tOff.session.execute(tOff.input);
    assert.equal(seen.at(-1)?.service_tier, undefined);
    assert.deepEqual(rOff.receipt.route.fast, { requested: false, dispatched: false, observed: "unconfirmed" });

    // 5) HTTP 400 rejecting service_tier -> RuntimeError("unsupported_fast", "bad_request")
    replyMode = "reject400";
    const t4 = turn(h, selection({ model: "gpt-5", fast: true }));
    await assert.rejects(t4.session.execute(t4.input),
      e => e instanceof RuntimeError && e.reason === "unsupported_fast" && e.code === "bad_request");

    // 6) channel.update persists fastOverrides and blocks switching to anthropic while true override remains
    if (!withPiAdapter) {
      const rev = h.runtime.view().revision;
      await assert.rejects(h.runtime.change({
        kind: "channel.update", expectedRevision: rev, channelId: "loop", confirmEndpointChange: true,
        channel: { ...def, kind: "anthropic", endpoint: url + "/v1/messages", fastOverrides: { "gpt-5": true } },
      }), /unsupported_fast/);
      const updated = await h.runtime.change({
        kind: "channel.update", expectedRevision: rev, channelId: "loop",
        channel: { ...def, fastOverrides: { "gpt-5": false } },
      });
      assert.equal(updated.channels.find(c => c.id === "loop")?.models.find(m => m.id === "gpt-5")?.capabilities.supportsFast, false);
    }
  };

  await runDirect(false);
  await runDirect(true);
});

test("Codex 通道：空 serviceTiers 不误杀，真实 cli.probe 探活与切号保留 fastOverrides，真实下发 serviceTierForTurn 与诚实回执/错误映射", async t => {
  let mode = "priority";
  const f = fixture(t);
  const writer = acquireWriter(f);
  const baseFiles = signedInCli(runtimeFiles(writer));
  const files = {
    ...baseFiles,
    managed: { ...baseFiles.managed, describe: () => ({ installed: true, version: "0.161.0", availableVersion: "0.161.0" }) },
    program: () => ({ file: process.execPath, args: [codexFixture(f.root), mode] }),
  };
  const store = openCompanyWithWriter(writer);
  const runtime = createRuntime(store.instanceId, files, 4000);
  t.after(async () => { await runtime.close(); store.close(); });
  const h = { store, f, runtime, files, writer };

  const emptyModels = [
    model("gpt-5.3-codex", { nativeExecution: true, requiresIsolatedHome: true, history: "unknown", supportsFast: false }),
    model("other-model", { nativeExecution: true, requiresIsolatedHome: true, history: "unknown", supportsFast: false }),
  ];
  const baseChannel: ChannelDefinition = { id: "loop", kind: "codex", models: emptyModels };
  await configure(runtime, baseChannel);
  await runtime.change({
    kind: "account.put", expectedRevision: runtime.view().revision,
    account: { channel: "loop", id: "two", auth: "managed", proxyId: null },
  });

  // Real cli.probe populates both accounts' catalogs via reserve.publish (with empty serviceTiers: []).
  await runtime.cli.execute({ kind: "cli.probe", channel: "loop", accountId: "one" });
  await runtime.cli.execute({ kind: "cli.probe", channel: "loop", accountId: "two" });

  // User declares fastOverrides for gpt-5.3-codex only.
  await runtime.change({
    kind: "channel.put", expectedRevision: runtime.view().revision,
    channel: { ...baseChannel, fastOverrides: { "gpt-5.3-codex": true } },
  });
  const afterPut = runtime.view().channels.find(c => c.id === "loop")!;
  assert.equal(afterPut.models.find(m => m.id === "gpt-5.3-codex")?.capabilities.supportsFast, true);
  assert.equal(afterPut.models.find(m => m.id === "other-model")?.capabilities.supportsFast, false);
  const statusAfterPut = runtime.cli.status().codex.accounts["loop:one"]!;
  assert.equal(statusAfterPut.models.find(m => m.id === "gpt-5.3-codex")?.capabilities.supportsFast, true);
  assert.equal(statusAfterPut.models.find(m => m.id === "other-model")?.capabilities.supportsFast, false);

  // Re-probing Codex via cli.probe (empty serviceTiers: []) must NOT wipe fastOverrides in runtimeView OR cliStatus.
  await runtime.cli.execute({ kind: "cli.probe", channel: "loop", accountId: "one" });
  const afterProbe = runtime.view().channels.find(c => c.id === "loop")!;
  assert.equal(afterProbe.models.find(m => m.id === "gpt-5.3-codex")?.capabilities.supportsFast, true);
  assert.equal(afterProbe.models.find(m => m.id === "other-model")?.capabilities.supportsFast, false);
  const statusAfterProbe = runtime.cli.status().codex.accounts["loop:one"]!;
  assert.equal(statusAfterProbe.models.find(m => m.id === "gpt-5.3-codex")?.capabilities.supportsFast, true);
  assert.equal(statusAfterProbe.models.find(m => m.id === "other-model")?.capabilities.supportsFast, false);

  // Switching to account two restores two's catalog WITH fastOverrides applied.
  await runtime.change({
    kind: "account.select", expectedRevision: runtime.view().revision,
    channel: "loop", accountId: "two", drain: "cancel",
  });
  const afterSwitch = runtime.view().channels.find(c => c.id === "loop")!;
  assert.equal(afterSwitch.models.find(m => m.id === "gpt-5.3-codex")?.capabilities.supportsFast, true);
  assert.equal(afterSwitch.models.find(m => m.id === "other-model")?.capabilities.supportsFast, false);
  assert.throws(() => solve(afterSwitch, selection({ model: "other-model", fast: true })), /unsupported_fast/);

  // 1) priority echo -> observed: "fast"
  mode = "priority";
  const t1 = turn(h, selection({ model: "gpt-5.3-codex", fast: true }));
  const r1 = await t1.session.execute(t1.input);
  assert.equal(JSON.parse(r1.text).tier, "priority");
  assert.deepEqual(r1.receipt.route.fast, { requested: true, dispatched: true, observed: "fast" });

  // 2) standard echo -> observed: "standard"
  mode = "standard";
  const t2 = turn(h, selection({ model: "gpt-5.3-codex", fast: true }));
  const r2 = await t2.session.execute(t2.input);
  assert.deepEqual(r2.receipt.route.fast, { requested: true, dispatched: true, observed: "standard" });

  // 3) no echo -> observed: "unconfirmed"
  mode = "unconfirmed";
  const t3 = turn(h, selection({ model: "gpt-5.3-codex", fast: true }));
  const r3 = await t3.session.execute(t3.input);
  assert.deepEqual(r3.receipt.route.fast, { requested: true, dispatched: true, observed: "unconfirmed" });

  // 4) turn/start RPC rejection -> unsupported_fast
  mode = "rpc-reject";
  const t4 = turn(h, selection({ model: "gpt-5.3-codex", fast: true }));
  await assert.rejects(t4.session.execute(t4.input),
    e => e instanceof RuntimeError && e.reason === "unsupported_fast" && e.code === "bad_request");

  // 5) turn/completed turn.error rejection -> unsupported_fast
  mode = "turn-reject";
  const t5 = turn(h, selection({ model: "gpt-5.3-codex", fast: true }));
  await assert.rejects(t5.session.execute(t5.input),
    e => e instanceof RuntimeError && e.reason === "unsupported_fast" && e.code === "bad_request");

  // 6) explicit supportsFast: false from upstream model/list -> blocked even with user fastOverride
  mode = "explicit-false";
  const t6 = turn(h, selection({ model: "gpt-5.3-codex", fast: true }));
  await assert.rejects(t6.session.execute(t6.input),
    e => e instanceof RuntimeError && e.reason === "unsupported_fast");

  // 7) non-empty non-fast serviceTiers: ["default"] -> user fastOverride lets it dispatch to turn/start
  mode = "default-only-override";
  const t7 = turn(h, selection({ model: "gpt-5.3-codex", fast: true }));
  const r7 = await t7.session.execute(t7.input);
  assert.deepEqual(r7.receipt.route.fast, { requested: true, dispatched: true, observed: "fast" });

  // 8) non-empty non-fast serviceTiers: ["default"] WITHOUT user fastOverride -> blocked in confirmModel
  await runtime.change({
    kind: "channel.put", expectedRevision: runtime.view().revision,
    channel: {
      id: "loop", kind: "codex", models: [
        model("gpt-5.3-codex", { nativeExecution: true, requiresIsolatedHome: true, history: "unknown", supportsFast: true }),
        model("other-model", { nativeExecution: true, requiresIsolatedHome: true, history: "unknown", supportsFast: false }),
      ],
    },
  });
  assert.equal(runtime.view().channels.find(c => c.id === "loop")?.models.find(m => m.id === "gpt-5.3-codex")?.capabilities.supportsFast, true);
  mode = "default-only";
  const t8 = turn(h, selection({ model: "gpt-5.3-codex", fast: true }));
  await assert.rejects(t8.session.execute(t8.input),
    e => e instanceof RuntimeError && e.reason === "unsupported_fast");
});

test("Codex 多账号撤销 fastOverrides 零脏残留与恢复上游原生 supportsFast", async t => {
  let mode = "priority";
  const f = fixture(t);
  const writer = acquireWriter(f);
  const baseFiles = signedInCli(runtimeFiles(writer));
  const files = {
    ...baseFiles,
    managed: { ...baseFiles.managed, describe: () => ({ installed: true, version: "0.161.0", availableVersion: "0.161.0" }) },
    program: () => ({ file: process.execPath, args: [codexFixture(f.root), mode] }),
  };
  const store = openCompanyWithWriter(writer);
  const runtime = createRuntime(store.instanceId, files, 4000);
  t.after(async () => { await runtime.close(); store.close(); });

  const emptyModels = [
    model("gpt-5.3-codex", { nativeExecution: true, requiresIsolatedHome: true, history: "unknown", supportsFast: false }),
    model("other-model", { nativeExecution: true, requiresIsolatedHome: true, history: "unknown", supportsFast: false }),
  ];
  const baseChannel: ChannelDefinition = { id: "loop", kind: "codex", models: emptyModels };
  await configure(runtime, baseChannel);
  await runtime.change({
    kind: "account.put", expectedRevision: runtime.view().revision,
    account: { channel: "loop", id: "two", auth: "managed", proxyId: null },
  });

  // Scenario A: empty serviceTiers -> set override true -> re-probe two -> revoke ({} and undefined) -> switch to two -> zero residue
  await runtime.cli.execute({ kind: "cli.probe", channel: "loop", accountId: "one" });
  await runtime.cli.execute({ kind: "cli.probe", channel: "loop", accountId: "two" });
  await runtime.change({
    kind: "channel.put", expectedRevision: runtime.view().revision,
    channel: { ...runtime.view().channels.find(c => c.id === "loop")!, fastOverrides: { "gpt-5.3-codex": true } },
  });
  await runtime.cli.execute({ kind: "cli.probe", channel: "loop", accountId: "two" });
  assert.equal(runtime.cli.status().codex.accounts["loop:two"]?.models.find(m => m.id === "gpt-5.3-codex")?.capabilities.supportsFast, true);

  // Revoke by passing fastOverrides: {} on runtime.view() channel (whose models still carry prior override)
  await runtime.change({
    kind: "channel.put", expectedRevision: runtime.view().revision,
    channel: { ...runtime.view().channels.find(c => c.id === "loop")!, fastOverrides: {} },
  });
  assert.equal(runtime.view().channels.find(c => c.id === "loop")?.models.find(m => m.id === "gpt-5.3-codex")?.capabilities.supportsFast, false);
  assert.equal(runtime.cli.status().codex.accounts["loop:one"]?.models.find(m => m.id === "gpt-5.3-codex")?.capabilities.supportsFast, false);
  await runtime.change({
    kind: "account.select", expectedRevision: runtime.view().revision,
    channel: "loop", accountId: "two", drain: "cancel",
  });
  const twoAfterRevokeEmpty = runtime.view().channels.find(c => c.id === "loop")!;
  assert.equal(twoAfterRevokeEmpty.models.find(m => m.id === "gpt-5.3-codex")?.capabilities.supportsFast, false);
  assert.equal(runtime.cli.status().codex.accounts["loop:two"]?.models.find(m => m.id === "gpt-5.3-codex")?.capabilities.supportsFast, false);
  assert.throws(() => solve(twoAfterRevokeEmpty, selection({ model: "gpt-5.3-codex", fast: true })), /unsupported_fast/);

  // Re-enable, re-probe two, then revoke by deleting fastOverrides (undefined) from runtime.view() channel
  await runtime.change({
    kind: "channel.put", expectedRevision: runtime.view().revision,
    channel: { ...runtime.view().channels.find(c => c.id === "loop")!, fastOverrides: { "gpt-5.3-codex": true } },
  });
  await runtime.cli.execute({ kind: "cli.probe", channel: "loop", accountId: "two" });
  const { fastOverrides: _dropA, ...withoutOverridesA } = runtime.view().channels.find(c => c.id === "loop")!;
  await runtime.change({
    kind: "channel.put", expectedRevision: runtime.view().revision,
    channel: withoutOverridesA,
  });
  assert.equal(runtime.view().channels.find(c => c.id === "loop")?.models.find(m => m.id === "gpt-5.3-codex")?.capabilities.supportsFast, false);
  assert.equal(runtime.cli.status().codex.accounts["loop:two"]?.models.find(m => m.id === "gpt-5.3-codex")?.capabilities.supportsFast, false);

  // Scenario B: upstream returns serviceTiers: [{ id: "priority" }] -> override false -> re-probe -> revoke restores supportsFast: true
  mode = "upstream-priority";
  await runtime.cli.execute({ kind: "cli.probe", channel: "loop", accountId: "two" });
  assert.equal(runtime.view().channels.find(c => c.id === "loop")?.models.find(m => m.id === "gpt-5.3-codex")?.capabilities.supportsFast, true);
  assert.equal(runtime.cli.status().codex.accounts["loop:two"]?.models.find(m => m.id === "gpt-5.3-codex")?.capabilities.supportsFast, true);

  await runtime.change({
    kind: "channel.put", expectedRevision: runtime.view().revision,
    channel: { ...runtime.view().channels.find(c => c.id === "loop")!, fastOverrides: { "gpt-5.3-codex": false } },
  });
  assert.equal(runtime.view().channels.find(c => c.id === "loop")?.models.find(m => m.id === "gpt-5.3-codex")?.capabilities.supportsFast, false);
  await runtime.cli.execute({ kind: "cli.probe", channel: "loop", accountId: "two" });
  assert.equal(runtime.view().channels.find(c => c.id === "loop")?.models.find(m => m.id === "gpt-5.3-codex")?.capabilities.supportsFast, false);
  assert.equal(runtime.cli.status().codex.accounts["loop:two"]?.models.find(m => m.id === "gpt-5.3-codex")?.capabilities.supportsFast, false);

  // Revoke via fastOverrides: {} restores upstream native supportsFast: true
  await runtime.change({
    kind: "channel.put", expectedRevision: runtime.view().revision,
    channel: { ...runtime.view().channels.find(c => c.id === "loop")!, fastOverrides: {} },
  });
  assert.equal(runtime.view().channels.find(c => c.id === "loop")?.models.find(m => m.id === "gpt-5.3-codex")?.capabilities.supportsFast, true);
  assert.equal(runtime.cli.status().codex.accounts["loop:two"]?.models.find(m => m.id === "gpt-5.3-codex")?.capabilities.supportsFast, true);

  // Override false again, re-probe, then revoke via omitting fastOverrides (undefined) -> also restores supportsFast: true
  await runtime.change({
    kind: "channel.put", expectedRevision: runtime.view().revision,
    channel: { ...runtime.view().channels.find(c => c.id === "loop")!, fastOverrides: { "gpt-5.3-codex": false } },
  });
  await runtime.cli.execute({ kind: "cli.probe", channel: "loop", accountId: "two" });
  const { fastOverrides: _dropB, ...withoutOverridesB } = runtime.view().channels.find(c => c.id === "loop")!;
  await runtime.change({
    kind: "channel.put", expectedRevision: runtime.view().revision,
    channel: withoutOverridesB,
  });
  assert.equal(runtime.view().channels.find(c => c.id === "loop")?.models.find(m => m.id === "gpt-5.3-codex")?.capabilities.supportsFast, true);
  assert.equal(runtime.cli.status().codex.accounts["loop:two"]?.models.find(m => m.id === "gpt-5.3-codex")?.capabilities.supportsFast, true);
});
