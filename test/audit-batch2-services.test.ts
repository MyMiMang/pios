import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { basename, dirname, join } from "node:path";
import { test } from "node:test";
import { openCompanyWithWriter } from "@pios/company";
import { PRODUCT_MANIFEST, type ProposalView, type RuntimePlatform } from "@pios/contracts";
import { acquireWriter, commandClient, runtimeFiles, toolFiles, type DesktopCli } from "@pios/platform";
import { createRuntime } from "@pios/runtime";
import { createToolKit, type BrowserEngine, type DesktopEngine, type ToolEngines } from "../packages/tools/src/index.ts";
import { createPiSessionStore } from "../packages/pi-adapter/src/session-store.ts";
import { createDesktopExchange } from "../packages/platform/src/desktop-exchange.ts";
import { type HindsightFixture } from "../packages/platform/src/hindsight-install.ts";
import { matchesWhitelistedTool } from "../packages/runtime/src/acp.ts";
import { briefing } from "../apps/desktop/brief.ts";
import { createEvolutionEffects } from "../apps/desktop/evolution-reflect.ts";
import { validateWebhookUrl } from "../apps/desktop/ext-channels.ts";
import { createManagedHindsight } from "../apps/desktop/hindsight.ts";
import { startHost } from "../apps/desktop/host.ts";
import { macosSayTimeoutMs, parseMacosVoices, pickMacosVoice } from "../apps/desktop/voice.ts";
import { profile } from "./company-support.ts";
import { archive, quote } from "./runtime-cli-fixtures.ts";
import { api, array, callTool, chatReply, model, obj, ok, selection, server, type Json } from "./runtime-support.ts";
import { currentProviderTurn } from "./scenario.ts";
import { fixture, repo } from "./support.ts";
import { hash, zip } from "./tools-driver-support.ts";
import { poll } from "./tools-support.ts";

const execSetup = {
  executive: profile("派司", selection()),
  allowedModels: ["chat", "lead", "write"].map(m => ({ provider: "loop", model: m })),
};

test("chat-tools：合规浏览器目录、脱敏、普通工具错误不炸整轮、策略关闸、桌面合并审批与全权限自动放行", async t => {
  let closeHost: (() => Promise<void>) | undefined;
  t.after(async () => { await closeHost?.(); });
  const f = fixture(t);
  const wsDir = join(f.testBase, "ct-ws");
  mkdirSync(wsDir, { recursive: true });
  writeFileSync(join(wsDir, "note.txt"), "hello world\n");

  const openedDirs: string[] = [];
  let browserClosed = 0;
  let desktopConnected = false;
  let desktopConnectCount = 0;
  const browser: BrowserEngine = {
    available: () => true,
    launch({ dataDir }) {
      openedDirs.push(dataDir);
      assert.equal(basename(dataDir), "browser");
      assert.match(basename(dirname(dataDir)), /^[0-9a-f]{64}$/);
      assert.equal(basename(dirname(dirname(dataDir))), "attempts");
      assert(existsSync(dataDir));
      return {
        async perform(action) {
          const base = action.kind === "open" ? action.url : "http://127.0.0.1:8080/page";
          return {
            revision: "rev-1",
            url: `${base}?token=secret123#frag`,
            title: "示例页\u0007",
            elements: [
              { ref: "e1", role: "text", label: "API token" },
              { ref: "e2", role: "button", label: "提交按钮" },
            ],
          };
        },
        async handToOwner() {},
        async returnToAgent() {
          return { revision: "rev-2", url: "http://127.0.0.1:8080/done", title: "完成", elements: [] };
        },
        async close() { browserClosed++; },
      };
    },
  };
  const desktop: DesktopEngine = {
    available: () => true,
    create(identity) {
      return {
        identity,
        async ready() {
          desktopConnected = true;
          desktopConnectCount++;
        },
        driver: {
          version: "0.76.3",
          inspect() {
            return {
              locked: false, sensitive: false, secureInput: false,
              application: "Firefox", title: "PiOS Docs", generation: "gen-1",
              displays: [{ id: "main", width: 1280, height: 720, scale: 1 }],
            };
          },
          async screen() {
            return {
              generation: "gen-1", index: 1, display: "main",
              elements: [{ label: "文档正文", role: "text" }],
            };
          },
          async input() { return { confirmed: true }; },
        },
        async close() { desktopConnected = false; },
      };
    },
  };

  let step = 0;
  let seenReadErr = "";
  let seenEditErr = "";
  let seenBrowserOut = "";
  let seenScreenOut = "";
  const mock = await server(t, (body, res) => {
    const msgs = array(body.messages).map(obj);
    const toolMsgs = msgs.filter(m => m.role === "tool");
    step++;
    if (step === 1) { callTool(res, "pi.read", { path: "does-not-exist.txt" }, "t1"); return; }
    if (step === 2) {
      seenReadErr = String(toolMsgs.at(-1)?.content ?? "");
      callTool(res, "pi.edit", { path: "note.txt", edits: [{ oldText: "NOT_PRESENT", newText: "y" }] }, "t2");
      return;
    }
    if (step === 3) {
      seenEditErr = String(toolMsgs.at(-1)?.content ?? "");
      callTool(res, "pi.browser.open", { url: "http://127.0.0.1:8080/docs" }, "t3");
      return;
    }
    if (step === 4) {
      seenBrowserOut = String(toolMsgs.at(-1)?.content ?? "");
      callTool(res, "pi.desktop.input", { kind: "click", display: "main", x: 10, y: 20 }, "t4");
      return;
    }
    if (step === 5) { callTool(res, "pi.desktop.screen", {}, "t5"); return; }
    seenScreenOut = String(toolMsgs.at(-1)?.content ?? "");
    chatReply(res, "全部工具容错与桌面合并审批均完成");
  });

  const engines: ToolEngines = { browser, desktop };
  const host = await startHost(f, engines);
  closeHost = host.close;
  const call = commandClient(host.bootstrap);
  ok(await call({ kind: "workspace.dir.set", path: wsDir }));
  const ch = ok(await call({ kind: "channel.put", channel: api(mock.url, "openai", [model("chat"), model("lead"), model("write")]), expectedRevision: 0 }));
  ok(await call({ kind: "account.put", expectedRevision: ch.revision, account: { channel: "loop", id: "main", auth: "api_key", proxyId: null }, secret: "k" }));
  ok(await call({ kind: "company.initialize", setup: execSetup }));
  const pol = ok(await call({ kind: "tools.policy.get" }));
  ok(await call({
    kind: "tools.policy.set", expectedRev: pol.rev,
    patch: { builtinBrowser: true, assistantDesktop: true },
  }));

  const msg = ok(await call({ kind: "message.submit", message: { clientId: "ct-1", chatLane: "brain", content: "测试容错与桌面" } }));
  // Approve pi.edit & pi.browser.open manually (preserving user note), then auto-approve merged pi.desktop.input via full access!
  const editCard = await poll(async () => ok(await call({ kind: "chat.approvals.list" })).find(c => c.state === "pending" && c.tool === "pi.edit"));
  const editRes = ok(await call({ kind: "chat.approval.respond", id: editCard.id, decision: "approved", note: "允许测试编辑" }));
  assert.equal(editRes.state, "approved");

  const browserCard = await poll(async () => ok(await call({ kind: "chat.approvals.list" })).find(c => c.state === "pending" && c.tool === "pi.browser.open"));
  ok(await call({ kind: "chat.approval.respond", id: browserCard.id, decision: "approved" }));

  const desktopCard = await poll(async () => ok(await call({ kind: "chat.approvals.list" })).find(c => c.state === "pending" && c.tool === "pi.desktop.input"));
  assert(desktopCard.summary.includes("pi.desktop.input"));
  // Toggle builtinBrowser off while browser is actively open -> reconcilePolicy immediately closes active chat browser!
  assert.equal(browserClosed, 0);
  const pol2 = ok(await call({ kind: "tools.policy.get" }));
  ok(await call({ kind: "tools.policy.set", expectedRev: pol2.rev, patch: { builtinBrowser: false } }));
  assert.equal(browserClosed, 1);

  const fa = ok(await call({ kind: "permissions.full.get" }));
  ok(await call({ kind: "permissions.full.set", expectedRev: fa.rev, enabled: true }));

  const out = await poll(async () => ok(await call({ kind: "message.result", messageId: msg.id })).outputs[0]);
  assert.equal(out.text, "全部工具容错与桌面合并审批均完成");
  assert.equal(desktopConnectCount, 1);
  assert.equal(openedDirs.length, 1);
  assert(!existsSync(openedDirs[0]!), "browser attempt dir cleaned on finishRun");
  assert(browserClosed >= 1);

  const readParsed = obj(JSON.parse(seenReadErr));
  assert.equal(readParsed.ok, false);
  const editParsed = obj(JSON.parse(seenEditErr));
  assert.equal(editParsed.ok, false);

  assert(!seenBrowserOut.includes("secret123"), "query stripped from browser URL");
  assert(!seenBrowserOut.includes("#frag"), "hash stripped from browser URL");
  assert(!seenBrowserOut.includes("API token"), "sensitive element filtered out");
  assert(seenBrowserOut.includes("提交按钮"));

  const screenParsed = obj(JSON.parse(seenScreenOut));
  assert.equal(screenParsed.application, "Firefox");
  assert.equal(screenParsed.title, "PiOS Docs");
  assert.equal(desktopConnected, false);
});

test("orchestrator/stream/commands/views：主动取消 cancelled、stream segmentId、直聊持久化、翻篇同步、null 可选字段与 roleVersionOwners", async t => {
  let closeHost: (() => Promise<void>) | undefined;
  t.after(async () => { await closeHost?.(); });
  const f = fixture(t);
  let releaseAbortReq: (() => void) | undefined;
  let directRound = 0;
  let secondDirectHistory: Json[] = [];
  const mock = await server(t, (body, res, req) => {
    const { messages, userIndex, text: userPrompt } = currentProviderTurn(body);
    const sys = String(messages[0]?.content ?? "");
    if (userPrompt.includes("慢请求等待中止")) {
      req.once("close", () => { releaseAbortReq?.(); });
      // Hold open until aborted by run.abort
      return;
    }
    if (sys.includes("研究组长")) {
      directRound++;
      if (directRound === 1) {
        chatReply(res, "组长第一轮独家结论：ALPHA-99");
        return;
      }
      secondDirectHistory = messages.slice(0, userIndex);
      const remembered = secondDirectHistory.some(row => row.role === "assistant" && String(row.content).includes("ALPHA-99"));
      chatReply(res, remembered ? "组长记住首轮结论" : "组长失忆了");
      return;
    }
    chatReply(res, "派司主聊回复");
  });

  const host = await startHost(f);
  closeHost = host.close;
  const call = commandClient(host.bootstrap);
  const ch = ok(await call({ kind: "channel.put", channel: api(mock.url, "openai", [model("chat"), model("lead"), model("write")]), expectedRevision: 0 }));
  ok(await call({ kind: "account.put", expectedRevision: ch.revision, account: { channel: "loop", id: "main", auth: "api_key", proxyId: null }, secret: "k" }));
  ok(await call({ kind: "company.initialize", setup: execSetup }));

  const dept = ok(await call({
    kind: "department.create", name: "调研组", charter: "专题调研",
    head: profile("研究组长", selection({ model: "lead" })),
  }));
  const origHeadVersion = dept.head.profileHead;
  const updatedHead = ok(await call({
    kind: "role.update", roleId: dept.head.id, expectedRev: dept.head.rev,
    profile: { ...profile("研究组长", selection({ model: "lead" })), persona: "严谨的数据调研组长" },
  }));
  assert.notEqual(updatedHead.profileHead, origHeadVersion);
  const snap = ok(await call({ kind: "console.snapshot" }));
  assert.equal(snap.roleVersionOwners?.[origHeadVersion], dept.head.id);
  assert.equal(snap.roleVersionOwners?.[updatedHead.profileHead], dept.head.id);
  const initialSeg = snap.company.segmentId;

  // 1) Direct role chat round 1 -> segment.turn -> direct role chat round 2 remembers round 1 and never pollutes segment.list
  const c0 = ok(await call({ kind: "stream.after", cursor: 0, waitMs: 1 })).nextCursor;
  const m1 = ok(await call({
    kind: "message.submit",
    message: { clientId: "dir-1", content: "先给个调研编号", targetRoleId: dept.head.id },
  }));
  const r1 = await poll(async () => ok(await call({ kind: "message.result", messageId: m1.id })).outputs[0]);
  assert.equal(r1.text, "组长第一轮独家结论：ALPHA-99");
  const frames = ok(await call({ kind: "stream.after", cursor: c0, limit: 200 })).frames;
  assert(frames.some(fr => fr.kind === "delta" && fr.segmentId === initialSeg && fr.roleId === dept.head.id));

  // segment.turn syncs into pi-sessions list
  const turnedSeg = ok(await call({ kind: "segment.turn" }));
  const segList = ok(await call({ kind: "segment.list" }));
  assert(segList.some(s => s.id === turnedSeg && s.active));
  assert(!segList.some(s => s.id.startsWith("direct-")), "direct role chat must not pollute segment.list");

  // Direct chat round 2 after main page turn still has round 1 history labeled 研究组长
  const m2 = ok(await call({
    kind: "message.submit",
    message: { clientId: "dir-2", content: "刚刚的编号是什么", targetRoleId: dept.head.id },
  }));
  const r2 = await poll(async () => ok(await call({ kind: "message.result", messageId: m2.id })).outputs[0]);
  assert.equal(r2.text, "组长记住首轮结论");
  assert.match(String(secondDirectHistory[0]?.content), /研究组长/);
  assert(secondDirectHistory.some(row => row.role === "assistant" && row.content === r1.text));

  // segment.select recovers earlier SQLite-known segment; segment.remove blocks removing sole active segment
  const recovered = ok(await call({ kind: "segment.select", segmentId: initialSeg }));
  assert.equal(recovered.id, initialSeg);
  ok(await call({ kind: "segment.remove", segmentId: turnedSeg }));
  const soleErr = await call({ kind: "segment.remove", segmentId: initialSeg });
  assert.deepEqual(soleErr, { ok: false, code: "conflict" });

  // decode() treats null optional fields as omitted
  assert.equal((await call({ kind: "memory.search", query: "核对", limit: null, layer: null, scope: null } as never)).ok, true);
  assert.equal((await call({ kind: "run.abort", runId: null } as never)).ok, true);
  assert.equal((await call({ kind: "segment.create", title: null } as never)).ok, true);

  // Active run stopped by user -> failureKey === "cancelled"
  const mSlow = ok(await call({ kind: "message.submit", message: { clientId: "slow-1", content: "慢请求等待中止" } }));
  const runningRun = await poll(async () => {
    const res = ok(await call({ kind: "message.result", messageId: mSlow.id }));
    return res.runs.find(r => r.state === "running");
  });
  const abortRes = ok(await call({ kind: "run.abort", runId: runningRun.id }));
  assert.equal(abortRes.ok, true);
  assert.equal(abortRes.action, "aborted");
  const failedRun = await poll(async () => {
    const res = ok(await call({ kind: "message.result", messageId: mSlow.id }));
    return res.runs.find(r => r.id === runningRun.id && r.state === "failed");
  });
  assert.equal(failedRun.failureKey, "cancelled");
});

test("brief：Antigravity 渠道 60k 字符动态预算裁剪大历史与多份大附件", async t => {
  const f = fixture(t);
  const writer = acquireWriter(f);
  const store = openCompanyWithWriter(writer, f);
  t.after(() => store.close());
  const runtime = createRuntime(store.instanceId, runtimeFiles(writer));
  await runtime.change({
    kind: "channel.put", expectedRevision: 0,
    channel: {
      id: "agy", kind: "antigravity",
      models: [{
        id: "gemini-2.5-pro", platform: process.platform as RuntimePlatform,
        capabilities: {
          supportsTools: true, supportsStreaming: true, supportsFast: false,
          nativeExecution: true, requiresIsolatedHome: true, supportsAbort: true,
          supportsImageInput: true, exactThinkingLevels: [], history: "retained",
        },
      }],
    },
  });
  await runtime.change({
    kind: "account.put", expectedRevision: 1,
    account: { channel: "agy", id: "a1", auth: "google_official", proxyId: null },
  });
  const agySel = { provider: "agy", model: "gemini-2.5-pro", fast: false, thinking: null };
  store.initializeCompany({
    executive: profile("派司", agySel),
    allowedModels: [{ provider: "agy", model: "gemini-2.5-pro" }],
  });
  const kit = createToolKit(toolFiles(writer), store);
  const sessions = createPiSessionStore(writer);
  const seg = store.getCompany().segmentId;
  for (let i = 0; i < 12; i++) {
    sessions.recordTurn(seg, `第${i}轮问题 ` + "问".repeat(800), `第${i}轮答复 ` + "答".repeat(800), { appendJsonl: true });
  }
  const bigFiles = [1, 2, 3].map(i => {
    const put = kit.imports.put({
      name: `handover-${i}.md`, mediaType: "text/markdown", encoding: "utf8",
      data: `# 交接文档 ${i}\n` + "文档正文数据内容".repeat(2500),
    });
    return { id: put.id, name: put.name, mediaType: put.mediaType, sizeBytes: put.sizeBytes, sha256: put.sha256 };
  });
  const msg = store.submitMessage({
    clientId: "agy-budget-1", content: "请基于附件和历史继续推进",
    importedFiles: bigFiles,
  });
  const run = store.startRun({ kind: "chat", messageId: msg.id });
  const role = store.getRoleVersion(run.roleVersionId);
  const result = briefing(store, run, role, ["pi.read", "pi.write", "pi.bash"], runtime, [], kit, undefined, undefined, {
    piSessions: sessions, supportsImageInput: true,
  });
  assert(result.system.length + 1 + result.prompt.length <= 42_000,
    `AGY prompt exceeded budget: ${result.system.length + 1 + result.prompt.length}`);
  const parsed = obj(JSON.parse(result.prompt));
  assert.equal(parsed.request, "请基于附件和历史继续推进");
});

test("routines 与 ext-channels：定时任务结算回写并推送带 query 的 Webhook、飞书/Telegram 业务错误拦截", async t => {
  let closeHost: (() => Promise<void>) | undefined;
  t.after(async () => { await closeHost?.(); });
  const f = fixture(t);

  const webhookReceived: Array<{ url: string; body: Record<string, unknown> }> = [];
  const extServer = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
    const parsed = obj(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"));
    const reqUrl = req.url ?? "";
    if (reqUrl.startsWith("/dingtalk?")) {
      webhookReceived.push({ url: reqUrl, body: parsed });
      res.writeHead(200, { "Content-Type": "application/json" }).end('{"errcode":0,"errmsg":"ok"}');
      return;
    }
    if (reqUrl === "/feishu-code-err") {
      res.writeHead(200, { "Content-Type": "application/json" }).end('{"code":19021,"msg":"sign match fail"}');
      return;
    }
    if (reqUrl === "/feishu-status-err") {
      res.writeHead(200, { "Content-Type": "application/json" }).end('{"StatusCode":19024,"StatusMessage":"keyword missing"}');
      return;
    }
    if (reqUrl.includes("/sendMessage")) {
      res.writeHead(200, { "Content-Type": "application/json" }).end('{"ok":false,"description":"chat not found"}');
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>(resolve => extServer.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>(resolve => extServer.close(() => resolve())));
  const extPort = (extServer.address() as { port: number }).port;
  const extBase = `http://127.0.0.1:${extPort}`;

  const mock = await server(t, (_body, res) => { chatReply(res, "每日巡检完成：各项指标正常"); });
  const host = await startHost(f);
  closeHost = host.close;
  const call = commandClient(host.bootstrap);
  const ch = ok(await call({
    kind: "channel.put", channel: api(mock.url, "openai", [model("chat"), model("lead"), model("write")]),
    expectedRevision: 0,
  }));
  ok(await call({
    kind: "account.put", expectedRevision: ch.revision,
    account: { channel: "loop", id: "main", auth: "api_key", proxyId: null }, secret: "k",
  }));
  ok(await call({ kind: "company.initialize", setup: execSetup }));

  // Webhook with ?access_token query accepted & delivered with query intact
  const ding = ok(await call({
    kind: "ext.channels.put",
    channel: {
      id: "ding-hook", name: "钉钉群机器人", kind: "webhook",
      endpoint: `${extBase}/dingtalk?access_token=tok_abc123&sign=xyz`,
    },
  }));
  assert(ding.endpoint?.includes("access_token=tok_abc123"));

  const rtn = ok(await call({
    kind: "routine.put",
    name: "每日早报巡检", prompt: "汇总今日状态",
    schedule: { kind: "daily", hour: 9, minute: 0 }, notifyChannelId: "ding-hook",
  }));
  ok(await call({ kind: "routine.run_now", id: rtn.id }));

  const delivered = await poll(async () => webhookReceived[0]);
  assert.equal(delivered.url, "/dingtalk?access_token=tok_abc123&sign=xyz");
  assert(String(delivered.body.text).includes("每日早报巡检"));
  assert(String(delivered.body.text).includes("每日巡检完成：各项指标正常"));

  const updatedRtn = await poll(async () => {
    const found = ok(await call({ kind: "routine.list" })).find(r => r.id === rtn.id);
    if (found?.history[0]?.detail.includes("已推送通知渠道")) return found;
  });
  assert.equal(updatedRtn.lastStatus, "ok");
  assert(updatedRtn.history[0]!.detail.includes("每日巡检完成"));

  // Feishu & Telegram business errors reject with provider_rejected
  ok(await call({
    kind: "ext.channels.put",
    channel: { id: "fs-1", name: "飞书1", kind: "feishu", endpoint: `${extBase}/feishu-code-err` },
  }));
  assert.deepEqual(await call({ kind: "ext.channels.send", id: "fs-1", text: "test" }), { ok: false, code: "provider_rejected" });
  ok(await call({
    kind: "ext.channels.put",
    channel: { id: "fs-2", name: "飞书2", kind: "feishu", endpoint: `${extBase}/feishu-status-err` },
  }));
  assert.deepEqual(await call({ kind: "ext.channels.send", id: "fs-2", text: "test" }), { ok: false, code: "provider_rejected" });
  ok(await call({
    kind: "ext.channels.put",
    channel: { id: "tg-1", name: "TG", kind: "telegram", endpoint: extBase, chatId: "1001", secret: "bot-sec" },
  }));
  assert.deepEqual(await call({ kind: "ext.channels.send", id: "tg-1", text: "test" }), { ok: false, code: "provider_rejected" });

  // validateWebhookUrl security boundaries
  assert.equal(validateWebhookUrl("https://oapi.dingtalk.com/robot/send?access_token=abc").search, "?access_token=abc");
  assert.throws(() => validateWebhookUrl("http://example.com/hook"), /Invalid webhook endpoint/);
  assert.throws(() => validateWebhookUrl("https://u:p@example.com/hook"), /Invalid webhook endpoint/);
  assert.throws(() => validateWebhookUrl("https://example.com/hook#frag"), /Invalid webhook endpoint/);
  assert.throws(() => validateWebhookUrl("https://example.com/../secret"), /Invalid webhook endpoint/);
  assert.throws(() => validateWebhookUrl(`http://127.0.0.1:${PRODUCT_MANIFEST.forbiddenLegacyPorts[0]}/hook`), /forbidden_port/);
});

test("voice、hindsight 跳 CLI、evolution-reflect、desktop-exchange 防复活与 acp 参数标题匹配", async t => {
  // 1) Voice defaults, Tingting fallback, voice.stop, dynamic timeout
  const voices = parseMacosVoices([
    "Alex                en_US    # Most people recognize me by my voice.",
    "Tingting            zh_CN    # 您好，我叫Tingting。",
    "Meijia              zh_TW    # 你好",
  ].join("\n"));
  assert.equal(pickMacosVoice("Ting-Ting", voices), "Tingting");
  assert.equal(pickMacosVoice("MissingVoice", voices), "Tingting");
  const zhOnly = parseMacosVoices("Eddy (Chinese (China mainland)) zh_CN # hi\nAlex en_US # hi\n");
  assert.equal(pickMacosVoice("Tingting", zhOnly), "Eddy (Chinese (China mainland))");
  assert.equal(pickMacosVoice("Tingting", parseMacosVoices("Alex en_US # hi\n")), null);
  assert.equal(macosSayTimeoutMs(10), 30_000);
  assert.equal(macosSayTimeoutMs(200), 80_000);
  assert.equal(macosSayTimeoutMs(2000), 180_000);

  // 2) ACP matchesWhitelistedTool with argument suffixes vs non-whitelisted / CLI built-ins
  const allowed = new Set(["pi__read", "company_reply"]);
  assert.equal(matchesWhitelistedTool("mcp_pios_pi__read (path=a.ts)", allowed), true);
  assert.equal(matchesWhitelistedTool("mcp__pios__pi__read(path=a.ts)", allowed), true);
  assert.equal(matchesWhitelistedTool("pios: pi__read path=a.ts", allowed), true);
  assert.equal(matchesWhitelistedTool("pios: company_reply: ok", allowed), true);
  assert.equal(matchesWhitelistedTool("read_file (path=a.ts)", allowed), false);
  assert.equal(matchesWhitelistedTool("mcp_pios_pi__read_evil (path=a.ts)", allowed), false);
  assert.equal(matchesWhitelistedTool("pi__read (path=a.ts)", allowed), false);

  // 3) Desktop exchange: live push & syncStagedToContainer do not keep staged copy to resurrect deleted files
  const fEx = fixture(t);
  const wEx = acquireWriter(fEx);
  const exchange = createDesktopExchange(wEx);
  const containerFiles = new Map<string, Buffer>();
  const mockCli: DesktopCli = async (args, opts) => {
    const script = args[7] ?? "";
    const name = args[10] ?? "";
    if (script.includes("cat >")) {
      const payload = typeof opts?.stdin === "string" ? Buffer.from(opts.stdin) : (opts?.stdin ?? Buffer.alloc(0));
      containerFiles.set(name, Buffer.from(payload));
      return "";
    }
    return "";
  };
  await exchange.push("staged-before.txt", Buffer.from("staged").toString("base64"), null);
  assert.deepEqual((await exchange.list(null)).files.map(x => x.name), ["staged-before.txt"]);
  await exchange.syncStagedToContainer(mockCli, "ctr-1");
  assert(containerFiles.has("staged-before.txt"));
  assert.deepEqual((await exchange.list(null)).files, [], "synced staged file must be removed so deletion cannot resurrect");

  await exchange.push("live-only.txt", Buffer.from("live").toString("base64"), { cli: mockCli, containerId: "ctr-1" });
  assert(containerFiles.has("live-only.txt"));
  assert.deepEqual((await exchange.list(null)).files, [], "live push must not leave staged copy");
  containerFiles.delete("live-only.txt");
  await exchange.syncStagedToContainer(mockCli, "ctr-1");
  assert(!containerFiles.has("live-only.txt"), "deleted container file must not resurrect on restart");

  // 4) Evolution effects: YAML description uses JSON.stringify and failed apply writes no fake active effect
  const fEvo = fixture(t);
  const wEvo = acquireWriter(fEvo);
  const sEvo = openCompanyWithWriter(wEvo, fEvo);
  t.after(() => sEvo.close());
  sEvo.initializeCompany(execSetup);
  const kitEvo = createToolKit(toolFiles(wEvo), sEvo);
  const localEvo = sEvo.learning({
    publishable: () => true, permits: () => true,
  } as unknown as Parameters<typeof sEvo.learning>[0]);
  const tracker = createEvolutionEffects(wEvo, localEvo, kitEvo);
  const baseProp: ProposalView = {
    id: "prop-yaml" as ProposalView["id"], proposer: sEvo.getCompany().executiveRoleId,
    scope: { companyId: sEvo.getCompany().id, layer: "company", kind: "rule" }, kind: "skill", subject: "yaml-quote",
    title: '核对: "双引号" 与 # 井号', problemSummary: "p", proposedChange: "提交前核对 YAML 转义。",
    checks: ["format"], active: true, evidence: ["ev-1" as ProposalView["evidence"][0]], status: "adopted", rev: 1,
    target: { subject: "subj-1" as ProposalView["target"]["subject"], version: "v1" as ProposalView["patch"], previous: null, rev: 1 },
    patch: "v1" as ProposalView["patch"], evaluation: null, trial: null, applied: null, rollbackRef: null,
    createdAt: Date.now(), updatedAt: Date.now(),
  };
  tracker.onAdopt(baseProp, () => {});
  const skill = kitEvo.skills.get("evo-yaml-quote");
  assert(skill.body.includes(`description: ${JSON.stringify(baseProp.title)}`));
  assert.equal(tracker.list().length, 1);

  const trackerNoKit = createEvolutionEffects(wEvo, localEvo, undefined);
  trackerNoKit.onAdopt({ ...baseProp, id: "prop-fail" as ProposalView["id"], subject: "fail-skill" }, () => {});
  assert(!trackerNoKit.list().some(e => e.proposalId === ("prop-fail" as ProposalView["id"])), "must not record fake active effect");

  // 5) Hindsight choose() skips executive CLI channel and falls back to direct API channel
  const fHs = fixture(t);
  const wHs = acquireWriter(fHs);
  const sHs = openCompanyWithWriter(wHs, fHs);
  const apiHits: string[] = [];
  const apiMock = await server(t, (body, res) => { apiHits.push(String(body.model ?? "")); chatReply(res, '{"facts":[]}'); });
  const rtHs = createRuntime(sHs.instanceId, runtimeFiles(wHs));
  await rtHs.change({
    kind: "channel.put", expectedRevision: 0,
    channel: {
      id: "agy-cli", kind: "antigravity",
      models: [{
        id: "gemini-2.5-pro", platform: process.platform as RuntimePlatform,
        capabilities: {
          supportsTools: true, supportsStreaming: true, supportsFast: false, nativeExecution: true,
          requiresIsolatedHome: true, supportsAbort: true, supportsImageInput: true, exactThinkingLevels: [], history: "retained",
        },
      }],
    },
  });
  await rtHs.change({ kind: "account.put", expectedRevision: 1, account: { channel: "agy-cli", id: "c1", auth: "google_official", proxyId: null } });
  await rtHs.change({ kind: "channel.put", expectedRevision: 2, channel: { id: "direct", kind: "openai", models: [model("mem-api")], endpoint: apiMock.url } });
  await rtHs.change({ kind: "account.put", expectedRevision: 3, account: { channel: "direct", id: "d1", auth: "api_key", proxyId: null }, secret: "k" });
  sHs.initializeCompany({
    executive: profile("派司", { provider: "agy-cli", model: "gemini-2.5-pro", fast: false, thinking: null }),
    allowedModels: [{ provider: "agy-cli", model: "gemini-2.5-pro" }, { provider: "direct", model: "mem-api" }],
  });
  const uvScript = "#!/bin/sh\nexec " + [process.execPath, join(repo, "test", "fixtures", "hindsight-uv.mjs")].map(quote).join(" ") + ' "$0" "$@"\n';
  const tar = archive({ name: "uv-test/uv", content: uvScript });
  const whl = zip({ name: "uv-0.13.7.data/scripts/uv", contents: uvScript });
  const dist = await server(t, (_b, res) => { res.end(tar); });
  const hsFixture: HindsightFixture = {
    origin: dist.url, healthMs: 60_000,
    release: { url: dist.url + "/uv", sha256: hash(tar), entry: "uv-test/uv", wheel: "uv.whl", wheelSha256: hash(whl) },
  };
  const hs = createManagedHindsight(wHs, sHs, rtHs, hsFixture);
  try {
    await hs.execute({ kind: "memory.hindsight.configure", patch: { enabled: true, reranker: "off" } });
    await hs.execute({ kind: "memory.hindsight.install" });
    const ready = await poll(async () => {
      const st = await hs.execute({ kind: "memory.hindsight.status" });
      return !st.operation && st.state !== "off" ? st : undefined;
    }, 8000);
    assert.equal(ready.state, "ready", JSON.stringify(ready));
    assert.equal(apiHits[0], "mem-api");
    await hs.execute({ kind: "memory.hindsight.stop" });
  } finally {
    await hs.close();
    sHs.close();
  }

  // 6) Host voice.config.get default & voice.stop idle
  const hostVoice = await startHost(fixture(t));
  t.after(async () => { await hostVoice.close(); });
  const callVoice = commandClient(hostVoice.bootstrap);
  assert.equal(ok(await callVoice({ kind: "voice.config.get" })).ttsVoice, "Tingting");
  assert.deepEqual(ok(await callVoice({ kind: "voice.stop" })), { stopped: false });
});
