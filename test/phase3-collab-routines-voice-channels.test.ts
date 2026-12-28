import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { Socket } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { PRODUCT_MANIFEST as product } from "@pios/contracts";
import { commandClient } from "@pios/platform";
import { parseClaudeQuota, parseOpenCodeAuthOutput } from "@pios/runtime";
import { startHost } from "../apps/desktop/host.ts";
import { createVoiceService } from "../apps/desktop/voice.ts";
import { first, profile } from "./company-support.ts";
import { api, array, callTool, chatReply, environment, model, obj, ok, selection, server } from "./runtime-support.ts";
import { artifact, type Scenario } from "./scenario.ts";
import { fixture } from "./support.ts";
import { connected, poll } from "./tools-support.ts";

const baseSetup = {
  executive: profile("派司", selection()),
  allowedModels: ["chat", "lead", "write"].map(m => ({ provider: "loop", model: m })),
};

test("小组组长与专职成员直聊（targetRoleId）：按角色开放工具、流式帧携带角色信息、退休角色拦截", async t => {
  let closeHost: (() => Promise<void>) | undefined;
  t.after(async () => { await closeHost?.(); });
  const f = fixture(t);
  const wsDir = join(f.testBase, "direct-chat-ws");
  mkdirSync(wsDir, { recursive: true });
  writeFileSync(join(wsDir, "data.txt"), "核心指标=98.6%\n");

  const observed: Array<{ system: string; tools: string[]; turn: number }> = [];
  let specialistCalledRead = false;
  const mock = await server(t, (body, res) => {
    const msgs = array(body.messages).map(obj);
    const sys = String(msgs[0]?.content ?? "");
    const tools = array(body.tools ?? []).map(x => String(obj(obj(x).function).name));
    const toolResults = msgs.filter(m => m.role === "tool");
    observed.push({ system: sys, tools, turn: toolResults.length });
    if (sys.includes("数据分析员") && !specialistCalledRead) {
      specialistCalledRead = true;
      callTool(res, "pi.read", { path: "data.txt" }, "sp-r1");
      return;
    }
    if (sys.includes("数据分析员")) {
      const readOut = String(toolResults[0]?.content ?? "");
      chatReply(res, readOut.includes("98.6%") ? "数据分析员直聊确认：98.6%" : "未读到数据");
      return;
    }
    if (sys.includes("研究组长")) {
      chatReply(res, "研究组长直聊回应：收到需求");
      return;
    }
    chatReply(res, "主助理默认回复");
  });

  const host = await startHost(f);
  closeHost = host.close;
  const call = commandClient(host.bootstrap);
  ok(await call({ kind: "workspace.dir.set", path: wsDir }));
  const ch = ok(await call({
    kind: "channel.put",
    channel: api(mock.url, "openai", [model("chat"), model("lead"), model("write")]),
    expectedRevision: 0,
  }));
  ok(await call({
    kind: "account.put", expectedRevision: ch.revision,
    account: { channel: "loop", id: "main", auth: "api_key", proxyId: null }, secret: "offline-key",
  }));
  ok(await call({ kind: "company.initialize", setup: baseSetup }));

  const dept = ok(await call({
    kind: "department.create", name: "研究小组", charter: "负责数据调研",
    head: profile("研究组长", selection({ model: "lead" })),
  }));
  const spec = ok(await call({
    kind: "role.hire", departmentId: dept.id, expectedDepartmentRev: dept.rev,
    profile: profile("数据分析员", selection({ model: "write" })),
  }));

  // 1) Direct chat with department head
  const c0 = ok(await call({ kind: "stream.after", cursor: 0, waitMs: 1 })).nextCursor;
  const mHead = ok(await call({
    kind: "message.submit",
    message: { clientId: "chat-head-1", content: "先同步下调研思路", targetRoleId: dept.head.id },
  }));
  const rHead = await poll(async () => ok(await call({ kind: "message.result", messageId: mHead.id })).outputs[0]);
  assert.equal(rHead.text, "研究组长直聊回应：收到需求");
  assert.equal(ok(await call({ kind: "message.result", messageId: mHead.id })).runs[0]?.roleId, dept.head.id);
  const headStream = ok(await call({ kind: "stream.after", cursor: c0, limit: 200 }));
  assert(headStream.frames.some(fr => fr.kind === "delta" && fr.roleId === dept.head.id && fr.roleTitle === "研究组长"));
  const headReq = observed.find(o => o.system.includes("研究组长"))!;
  assert(headReq.tools.includes("pi__read") && headReq.tools.includes("skill__read"));
  assert(headReq.tools.includes("pi__write") && headReq.tools.includes("pi__bash") && !headReq.tools.includes("mission__open"));
  assert(headReq.tools.includes("pi__team__dispatch") && headReq.tools.includes("pi__team__status"));

  // 2) The specialist can use project files, but cannot dispatch or issue project commands.
  const c1 = headStream.nextCursor;
  const mSpec = ok(await call({
    kind: "message.submit",
    message: { clientId: "chat-spec-1", content: "核对 data.txt 里的指标", targetRoleId: spec.id },
  }));
  const rSpec = await poll(async () => ok(await call({ kind: "message.result", messageId: mSpec.id })).outputs[0]);
  assert.equal(rSpec.text, "数据分析员直聊确认：98.6%");
  assert.equal(ok(await call({ kind: "message.result", messageId: mSpec.id })).runs[0]?.roleId, spec.id);
  const specStream = ok(await call({ kind: "stream.after", cursor: c1, limit: 200 }));
  assert(specStream.frames.some(fr => fr.kind === "started" && fr.roleId === spec.id && fr.roleTitle === "数据分析员"));
  assert(specStream.frames.some(fr => fr.kind === "delta" && fr.roleId === spec.id && fr.roleTitle === "数据分析员"));
  const specReq = observed.find(o => o.system.includes("数据分析员"))!;
  assert(specReq.tools.includes("pi__read") && specReq.tools.includes("pi__write") && !specReq.tools.includes("artifact__submit"));
  assert(!specReq.tools.includes("pi__team__dispatch") && !specReq.tools.includes("pi__team__status"));

  // 3) Retired role cannot be targeted for direct chat
  ok(await call({ kind: "role.retire", roleId: spec.id, expectedRev: spec.rev }));
  const retiredAttempt = await call({
    kind: "message.submit",
    message: { clientId: "chat-retired", content: "已退休不应收件", targetRoleId: spec.id },
  });
  assert.equal(retiredAttempt.ok, false);
});

test("成长自动复盘 evolution.reflect（无证据不造假 + 去重）与采纳/撤回真生效（规矩与技能）", async t => {
  let reflectionRequests = 0;
  const revisionScenario: Scenario = {
    capabilities: [], returnFirst: true,
    reflect(input, res) {
      reflectionRequests++;
      const kinds = array(input.evidence).map(row => obj(row).kind);
      assert(kinds.includes("task_return") && kinds.includes("artifact_revision"));
      chatReply(res, "[]"); // No model proposals: exercise the deterministic fallback through adoption and rollback.
    },
    worker(goal, m, res, _results, prompt) {
      const child = obj(prompt.assignment);
      if (!child.reviewNote) callTool(res, "artifact.submit", { artifact: artifact(goal + "-" + m) });
      else callTool(res, "artifact.revise", {
        parentId: first(array(child.prior).map(obj)).id,
        artifact: artifact(goal + "-补充出处"),
      });
      return true;
    },
  };
  const { call, post, done } = await connected(t, revisionScenario);

  // 1) Zero evidence -> never fabricates proposals
  const emptyReflect = ok(await call({ kind: "evolution.reflect" }));
  assert.deepEqual(emptyReflect, { created: [], skippedReason: "no_new_evidence" });
  assert.equal(reflectionRequests, 0);

  // 2) Run a real mission with a task return & artifact revision
  await post("季度复盘材料");
  await done("季度复盘材料");

  // 3) First reflect synthesizes grounded proposals; second reflect deduplicates cleanly
  const firstReflect = ok(await call({ kind: "evolution.reflect" }));
  assert.equal(firstReflect.skippedReason, null);
  assert(firstReflect.created.length >= 2, "expected rule (task_return) and skill (artifact_revision) proposals");
  const secondReflect = ok(await call({ kind: "evolution.reflect" }));
  assert.deepEqual(secondReflect, { created: [], skippedReason: "no_new_evidence" });
  assert.equal(reflectionRequests, 1);

  // 4) Rule proposal: verify -> adopt -> creates enabled company rule -> revert -> disables rule
  const ruleProp = firstReflect.created.find(p => p.kind === "rule");
  assert(ruleProp, "expected rule proposal from task_return");
  const verifiedRule = ok(await call({ kind: "evolution.verify", id: ruleProp.id, expectedRev: ruleProp.rev }));
  assert.equal(verifiedRule.status, "verified");
  const adoptedRule = ok(await call({ kind: "evolution.adopt", id: ruleProp.id, expectedRev: verifiedRule.rev }));
  assert.equal(adoptedRule.status, "adopted");

  const rulesAfterAdopt = ok(await call({ kind: "rule.list" })).rules;
  const linkedRule = rulesAfterAdopt.find(r => r.content === ruleProp.proposedChange);
  assert(linkedRule && linkedRule.enabled === true, "adopted rule proposal must land in company rulebook");
  const effectsAfterAdopt = ok(await call({ kind: "evolution.effects" }));
  const ruleEffect = effectsAfterAdopt.find(e => e.proposalId === ruleProp.id);
  assert(ruleEffect && ruleEffect.status === "active" && ruleEffect.ruleId === linkedRule.id);

  const revertedRule = ok(await call({ kind: "evolution.revert", id: ruleProp.id, expectedRev: adoptedRule.rev }));
  assert.equal(revertedRule.status, "reverted");
  const rulesAfterRevert = ok(await call({ kind: "rule.list" })).rules;
  const disabledRule = rulesAfterRevert.find(r => r.id === linkedRule.id);
  assert(disabledRule && disabledRule.enabled === false, "reverted proposal must disable associated rule");
  const ruleEffectReverted = ok(await call({ kind: "evolution.effects" })).find(e => e.proposalId === ruleProp.id);
  assert(ruleEffectReverted && ruleEffectReverted.status === "reverted" && ruleEffectReverted.revertedAt !== null);

  // 5) Skill proposal: verify -> adopt -> publishes skill version -> revert -> publishes rollback version
  const skillProp = firstReflect.created.find(p => p.kind === "skill");
  assert(skillProp, "expected skill proposal from artifact_revision");
  const verifiedSkill = ok(await call({ kind: "evolution.verify", id: skillProp.id, expectedRev: skillProp.rev }));
  const adoptedSkill = ok(await call({ kind: "evolution.adopt", id: skillProp.id, expectedRev: verifiedSkill.rev }));
  const skillEffect = ok(await call({ kind: "evolution.effects" })).find(e => e.proposalId === skillProp.id);
  assert(skillEffect && skillEffect.status === "active" && skillEffect.skillId && skillEffect.skillVersion === 1);
  assert(ok(await call({ kind: "skills.list" })).some(s => s.id === skillEffect.skillId));

  ok(await call({ kind: "evolution.revert", id: skillProp.id, expectedRev: adoptedSkill.rev }));
  const skillReverted = ok(await call({ kind: "evolution.effects" })).find(e => e.proposalId === skillProp.id);
  assert(skillReverted && skillReverted.status === "reverted" && skillReverted.skillVersion === 2);
});

test("定时任务完整 CRUD、routine.run_now 触发真实派司对话、重启持久留痕与宿主干净关闭", async t => {
  let closeHost: (() => Promise<void>) | undefined;
  t.after(async () => { await closeHost?.(); });
  const f = fixture(t);
  const mock = await server(t, (_body, res) => { chatReply(res, "定时巡检已完成"); });

  const host = await startHost(f);
  closeHost = host.close;
  const call = commandClient(host.bootstrap);
  const ch = ok(await call({ kind: "channel.put", channel: api(mock.url), expectedRevision: 0 }));
  ok(await call({
    kind: "account.put", expectedRevision: ch.revision,
    account: { channel: "loop", id: "main", auth: "api_key", proxyId: null }, secret: "offline-key",
  }));
  ok(await call({
    kind: "company.initialize",
    setup: { executive: profile("派司", selection()), allowedModels: [{ provider: "loop", model: "chat" }] },
  }));

  // Reject out-of-range interval
  assert.equal((await call({
    kind: "routine.put", name: "非法频率", prompt: "测试", schedule: { kind: "interval", everyMinutes: 1 },
  })).ok, false);

  const created = ok(await call({
    kind: "routine.put", name: "每日晨报", prompt: "汇总今日待办",
    schedule: { kind: "daily", hour: 9, minute: 30 }, enabled: true,
  }));
  assert.equal(created.enabled, true);
  assert(created.nextRunAt !== null && created.nextRunAt > Date.now());

  const toggledOff = ok(await call({ kind: "routine.toggle", id: created.id, enabled: false }));
  assert.equal(toggledOff.enabled, false);
  assert.equal(toggledOff.nextRunAt, null);

  const toggledOn = ok(await call({ kind: "routine.toggle", id: created.id, enabled: true }));
  assert.equal(toggledOn.enabled, true);
  assert(toggledOn.nextRunAt !== null);

  const ran = ok(await call({ kind: "routine.run_now", id: created.id }));
  assert(ran.messageId !== null);
  assert.equal(ran.routine.lastStatus, "ok");
  assert.equal(ran.routine.history.length, 1);
  assert.equal(ran.routine.history[0]?.messageId, ran.messageId);
  const output = await poll(async () => ok(await call({ kind: "message.result", messageId: ran.messageId! })).outputs[0]);
  assert.equal(output.text, "定时巡检已完成");

  // Persists across restart and deletes cleanly
  await host.close();
  closeHost = undefined;
  const reopened = await startHost(f);
  closeHost = reopened.close;
  const call2 = commandClient(reopened.bootstrap);
  const listed = ok(await call2({ kind: "routine.list" }));
  assert.equal(listed.length, 1);
  assert.equal(listed[0]?.id, created.id);
  assert.equal(listed[0]?.history.length, 1);
  assert.deepEqual(ok(await call2({ kind: "routine.remove", id: created.id })), { id: created.id, removed: true });
  assert.equal(ok(await call2({ kind: "routine.list" })).length, 0);
});

test("OpenCode auth list 真实身份提取（含 ANSI/多行/凭据过滤）与 Claude Code 额度核实解析", () => {
  const multiProvider = [
    "\x1b[90m┌\x1b[0m  Credentials ~/.local/share/opencode/auth.json",
    "│",
    "●  \x1b[36mAnthropic\x1b[0m oauth",
    "│",
    "●  \x1b[36mOpenAI\x1b[0m api",
    "│",
    "└  \x1b[32m2 credentials\x1b[0m",
  ].join("\n");
  assert.deepEqual(parseOpenCodeAuthOutput(multiProvider), { loggedIn: true, identity: "Anthropic,OpenAI" });

  const withEmail = "┌  Credentials\n●  OpenAI (\x1b[1mdev-user@example.invalid\x1b[0m) oauth\n└  1 credential\n";
  assert.deepEqual(parseOpenCodeAuthOutput(withEmail), { loggedIn: true, identity: "dev-user@example.invalid" });

  const secretLeak = "┌  Credentials\n●  sk-should-never-leak-123456\n●  eyJhbGciOiJIUzI1NiJ9.payload\n└  1 credential\n";
  assert.deepEqual(parseOpenCodeAuthOutput(secretLeak), { loggedIn: true, identity: null });

  assert.deepEqual(parseOpenCodeAuthOutput("└  \x1b[32m1 credential\x1b[0m"), { loggedIn: true, identity: null });
  assert.deepEqual(parseOpenCodeAuthOutput("└  0 credentials"), { loggedIn: false, identity: null });

  // Claude Code quota parser: parses official fields when present, returns null when absent.
  assert.equal(parseClaudeQuota({ account: { email: "a@example.invalid" } }), null);
  const parsedQuota = parseClaudeQuota({
    account: { subscriptionType: "max" },
    rateLimits: {
      five_hour: { used_percent: 20, resets_at: "2026-12-18T12:00:00Z" },
      weekly: { remaining_fraction: 0.75, resets_at: "2026-12-25T00:00:00Z" },
    },
  }, 1_766_000_000_000);
  assert(parsedQuota !== null);
  assert.equal(parsedQuota.tier, "max");
  assert.equal(parsedQuota.groups[0]?.buckets.length, 2);
  assert.equal(parsedQuota.groups[0]?.buckets[0]?.remainingPercent, 80);
  assert.equal(parsedQuota.groups[0]?.buckets[1]?.remainingPercent, 75);
});

test("云端播报发请求前先停止正在运行的 macOS say", async t => {
  const { writer, runtime } = environment(t);
  const signals: Array<NodeJS.Signals | number | undefined> = [];
  const mock = await server(t, (body, res, req) => {
    assert.equal(req.url, "/v1/audio/speech");
    assert.equal(body.input, "新的云端播报");
    assert.deepEqual(signals, ["SIGTERM"]);
    res.writeHead(200, { "Content-Type": "audio/mpeg" });
    res.end("offline-audio");
  });
  const spawned = Promise.withResolvers<void>();
  const child = new EventEmitter();
  const voice = createVoiceService(writer, runtime, {
    platform: "darwin",
    loadVoices: async () => [],
    spawnSay() {
      spawned.resolve();
      return {
        exitCode: null, signalCode: null,
        kill(signal) {
          signals.push(signal);
          queueMicrotask(() => child.emit("close", null, signal));
          return true;
        },
        onError: listener => { child.once("error", listener); },
        onClose: listener => { child.once("close", listener); },
      };
    },
  });
  t.after(() => { voice.stop(); });
  await voice.setConfig({ enabled: true, ttsMode: "macos_say", ttsVoice: "Tingting" });
  const local = voice.speak("旧的本机播报");
  await spawned.promise;
  await voice.setConfig({ ttsMode: "openai_compat", endpoint: mock.url + "/v1" });
  const [spoken] = await Promise.all([voice.speak("新的云端播报"), assert.rejects(local, { code: "cancelled" })]);
  assert.equal(spoken.mode, "openai_compat");
  assert.equal(spoken.audioBase64, Buffer.from("offline-audio").toString("base64"));
});

test("语音引擎（凭据加密不回显 + 回环 speak/transcribe）与外部渠道（Webhook/Feishu/Telegram + 离线拦截）", async t => {
  let closeHost: (() => Promise<void>) | undefined;
  t.after(async () => { await closeHost?.(); });
  const f = fixture(t);

  const hits: Array<{ path: string; headers: Record<string, string | string[] | undefined>; body: Buffer }> = [];
  let connections = 0;
  const sockets = new Set<Socket>();
  const mockApi = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      hits.push({ path: req.url ?? "", headers: req.headers, body });
      if (req.url === "/v1/audio/speech") {
        res.writeHead(200, { "Content-Type": "audio/mpeg" });
        res.end(Buffer.from("FAKE-MP3-AUDIO-BYTES"));
        return;
      }
      if (req.url === "/v1/audio/transcriptions") {
        assert(String(req.headers["content-type"] ?? "").startsWith("multipart/form-data; boundary="));
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ text: "你好，派司语音识别通过" }));
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });
  });
  mockApi.on("connection", s => {
    connections += 1;
    sockets.add(s);
    s.once("close", () => sockets.delete(s));
  });
  await new Promise<void>(resolve => mockApi.listen(0, product.host, () => resolve()));
  const addr = mockApi.address();
  assert(addr && typeof addr !== "string");
  const baseUrl = `http://${product.host}:${addr.port}`;
  t.after(async () => {
    for (const s of sockets) s.destroy();
    await new Promise<void>(r => mockApi.close(() => r()));
  });

  const host = await startHost(f);
  closeHost = host.close;
  const call = commandClient(host.bootstrap);

  // 1) Voice config encrypted secret never echoes or lands plaintext on disk
  const voiceKey = "sk-voice-super-secret-999";
  const vCfg = ok(await call({
    kind: "voice.config.set",
    patch: {
      enabled: true, ttsMode: "openai_compat", sttMode: "openai_compat",
      endpoint: baseUrl + "/v1", ttsModel: "tts-1", sttModel: "whisper-1",
      ttsVoice: "alloy", apiKey: voiceKey,
    },
  }));
  assert.equal(vCfg.hasApiKey, true);
  assert(!JSON.stringify(vCfg).includes(voiceKey));
  assert(!readFileSync(join(f.root, "voice-config.json"), "utf8").includes(voiceKey));
  assert(!readFileSync(join(f.root, "voice-secrets.enc"), "utf8").includes(voiceKey));

  const spoken = ok(await call({ kind: "voice.speak", text: "你好派司" }));
  assert.equal(spoken.mode, "openai_compat");
  assert.equal(Buffer.from(spoken.audioBase64 ?? "", "base64").toString("utf8"), "FAKE-MP3-AUDIO-BYTES");
  const speechHit = hits.find(h => h.path === "/v1/audio/speech")!;
  assert.equal(speechHit.headers.authorization, "Bearer " + voiceKey);

  // Exercise >2 MiB audio payload over X-Pios-Import-Proof
  const audioPayload = Buffer.alloc(2_200_000, 0x33).toString("base64");
  const stt = ok(await call({ kind: "voice.transcribe", audioBase64: audioPayload, mediaType: "audio/wav" }));
  assert.equal(stt.text, "你好，派司语音识别通过");
  assert.equal(stt.model, "whisper-1");

  // Keep a valid cloud endpoint configured: rejected modes must not contact it.
  const providerTraffic = () => ({ connections, requests: hits.length });
  const expectedTraffic = providerTraffic();
  const blockedModes = [
    { enabled: true, sttMode: "local_streaming", detail: "当前已设为本地流式识别，不走云端转写接口；请直接使用本机流式语音或在语音设置中改回自定义接口。" },
    { enabled: true, sttMode: "off", detail: "语音识别未开启，请在语音设置中开启并配置识别服务。" },
    { enabled: false, sttMode: "local_streaming", detail: "语音总开关未开启，请先在语音设置中开启。" },
  ] as const;
  for (const { detail, ...patch } of blockedModes) {
    ok(await call({ kind: "voice.config.set", patch }));
    const result = await call({ kind: "voice.transcribe", audioBase64: "YXVkaW8=", mediaType: "audio/wav" });
    assert.deepEqual(result, { ok: false, code: "conflict", detail });
    assert.deepEqual(providerTraffic(), expectedTraffic);
  }
  ok(await call({ kind: "voice.config.set", patch: { enabled: true, sttMode: "openai_compat" } }));

  // 2) External channels: Webhook + Feishu + Telegram over loopback with encrypted secrets
  const webhookSecret = "whsec-test-only-123";
  const feishuSecret = "feishu-sign-secret-456";
  const telegramToken = "123456:ABC-telegram-secret";

  const wh = ok(await call({
    kind: "ext.channels.put",
    channel: { name: "本地 Webhook", kind: "webhook", endpoint: baseUrl + "/webhook", secret: webhookSecret },
  }));
  const fsCh = ok(await call({
    kind: "ext.channels.put",
    channel: { name: "飞书群", kind: "feishu", endpoint: baseUrl + "/feishu", secret: feishuSecret },
  }));
  const tg = ok(await call({
    kind: "ext.channels.put",
    channel: { name: "Telegram 群", kind: "telegram", endpoint: baseUrl, chatId: "-10012345", secret: telegramToken },
  }));

  const listedChannels = ok(await call({ kind: "ext.channels.list" }));
  assert.equal(listedChannels.length, 3);
  assert(listedChannels.every(c => c.hasSecret === true));
  const diskConfig = readFileSync(join(f.root, "ext-channels.json"), "utf8");
  const diskEnc = readFileSync(join(f.root, "ext-channels-secrets.enc"), "utf8");
  for (const s of [webhookSecret, feishuSecret, telegramToken]) {
    assert(!JSON.stringify(listedChannels).includes(s));
    assert(!diskConfig.includes(s));
    assert(!diskEnc.includes(s));
  }

  // Test & Send for Webhook (verifies HMAC signature)
  const whTested = ok(await call({ kind: "ext.channels.test", id: wh.id }));
  assert.equal(whTested.lastTestOk, true);
  const whSend = ok(await call({ kind: "ext.channels.send", id: wh.id, text: "上线通知" }));
  assert.equal(whSend.ok, true);
  const whHit = hits.filter(h => h.path === "/webhook").at(-1)!;
  const expectedSig = "sha256=" + createHmac("sha256", webhookSecret).update(whHit.body).digest("hex");
  assert.equal(whHit.headers["x-pios-signature"], expectedSig);

  // Test & Send for Feishu (verifies msg_type + sign)
  assert.equal(ok(await call({ kind: "ext.channels.test", id: fsCh.id })).lastTestOk, true);
  assert.equal(ok(await call({ kind: "ext.channels.send", id: fsCh.id, text: "飞书消息" })).ok, true);
  const fsHit = JSON.parse(hits.filter(h => h.path === "/feishu").at(-1)!.body.toString("utf8")) as Record<string, unknown>;
  assert.equal(fsHit.msg_type, "text");
  assert(typeof fsHit.sign === "string" && fsHit.sign.length > 10);

  // Test & Send for Telegram (verifies bot token path & chat_id)
  assert.equal(ok(await call({ kind: "ext.channels.test", id: tg.id })).lastTestOk, true);
  assert.equal(ok(await call({ kind: "ext.channels.send", id: tg.id, text: "TG 消息" })).ok, true);
  const tgHit = hits.filter(h => h.path.startsWith("/bot")).at(-1)!;
  assert.equal(tgHit.path, `/bot${encodeURIComponent(telegramToken)}/sendMessage`);
  const tgBody = JSON.parse(tgHit.body.toString("utf8")) as { chat_id: string; text: string };
  assert.equal(tgBody.chat_id, "-10012345");
  assert.equal(tgBody.text, "TG 消息");

  // 3) Offline mode strictly blocks non-loopback endpoints for both ext.channels and voice!
  const remoteCh = ok(await call({
    kind: "ext.channels.put",
    channel: { name: "外网阻断测试", kind: "webhook", endpoint: "https://example.invalid/hook" },
  }));
  assert.deepEqual(await call({ kind: "ext.channels.test", id: remoteCh.id }), { ok: false, code: "denied" });
  assert.deepEqual(await call({ kind: "ext.channels.send", id: remoteCh.id, text: "不得外发" }), { ok: false, code: "denied" });

  ok(await call({ kind: "voice.config.set", patch: { endpoint: "https://example.invalid/v1" } }));
  assert.deepEqual(await call({ kind: "voice.speak", text: "不得连外网" }), { ok: false, code: "denied" });

  ok(await call({ kind: "ext.channels.remove", id: remoteCh.id }));
});
