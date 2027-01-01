import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { crc32, deflateRawSync } from "node:zlib";
import { commandClient } from "@pios/platform";
import { startHost } from "../apps/desktop/host.ts";
import { profile } from "./company-support.ts";
import { api, array, callTool, chatReply, obj, ok, selection, server } from "./runtime-support.ts";
import { currentProviderTurn, parseProviderPrompt } from "./scenario.ts";
import { poll } from "./tools-support.ts";
import { fixture } from "./support.ts";

const setup = { executive: profile("派司", selection()), allowedModels: [{ provider: "loop", model: "chat" }] };

type ZipEntrySpec = { name: string; content: Buffer | string; method?: 0 | 8; flags?: number; extAttr?: number };

function buildZip(entries: readonly ZipEntrySpec[]): Buffer {
  const localParts: Buffer[] = [];
  const cdParts: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf8");
    const raw = Buffer.isBuffer(entry.content) ? entry.content : Buffer.from(entry.content, "utf8");
    const method = entry.method ?? 8;
    const comp = method === 8 ? deflateRawSync(raw) : raw;
    const flags = entry.flags ?? 0;
    const sum = crc32(raw);
    const extAttr = (entry.extAttr ?? (entry.name.endsWith("/") ? (0x41ed << 16) : (0x81a4 << 16))) >>> 0;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(sum, 14);
    local.writeUInt32LE(comp.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, nameBuf, comp);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(0x0314, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(flags, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt32LE(sum, 16);
    cd.writeUInt32LE(comp.length, 20);
    cd.writeUInt32LE(raw.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(extAttr, 38);
    cd.writeUInt32LE(offset, 42);
    cdParts.push(cd, nameBuf);

    offset += 30 + nameBuf.length + comp.length;
  }
  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, cdBuf, eocd]);
}

test("多文件技能：文件夹 bundle 导入、含 __MACOSX/顶层目录 ZIP 导入、恶意包拒绝、附属文件读取与安全删除", async t => {
  let step = 0;
  const mock = await server(t, (body, res) => {
    step++;
    if (step === 1) {
      callTool(res, "skill.read", { name: "zip-guide" }, "sr-main");
      return;
    }
    if (step === 2) {
      const toolMsgs = array(body.messages).map(obj).filter(m => m.role === "tool");
      const first = obj(JSON.parse(String(toolMsgs[0]?.content ?? "{}")));
      assert.deepEqual(first.files, ["references/guide.md"]);
      callTool(res, "skill.read", { name: "zip-guide", path: "references/guide.md" }, "sr-sub");
      return;
    }
    const toolMsgs = array(body.messages).map(obj).filter(m => m.role === "tool");
    const second = obj(JSON.parse(String(toolMsgs[1]?.content ?? "{}")));
    chatReply(res, "附属内容:" + String(second.body));
  });

  const f = fixture(t);
  const host = await startHost(f);
  t.after(async () => { await host.close(); });
  const call = commandClient(host.bootstrap);

  // 1) Folder bundle import + conflict check + overwrite + file read + remove
  const bundle = ok(await call({
    kind: "skills.import.bundle",
    files: [
      { path: "SKILL.md", content: "---\nname: folder-kit\ndescription: Folder skill bundle.\n---\n\n按检查单执行。" },
      { path: "references/checklist.md", content: "1. 核验来源\n2. 核验时间" },
      { path: "scripts/info.txt", content: Buffer.from("v1").toString("base64"), encoding: "base64" },
    ],
  }));
  assert.equal(bundle.name, "folder-kit");
  assert.deepEqual(bundle.files, ["references/checklist.md", "scripts/info.txt"]);
  assert.deepEqual(await call({
    kind: "skills.import.bundle",
    files: [{ path: "SKILL.md", content: "---\nname: folder-kit\ndescription: Dup.\n---\n\n重复" }],
  }), { ok: false, code: "conflict" });
  const overwritten = ok(await call({
    kind: "skills.import.bundle",
    overwrite: true,
    files: [
      { path: "SKILL.md", content: "---\nname: folder-kit\ndescription: Updated.\n---\n\n更新正文。" },
      { path: "references/checklist.md", content: "更新版清单" },
    ],
  }));
  assert.deepEqual(overwritten.files, ["references/checklist.md"]);
  assert.deepEqual(ok(await call({ kind: "skills.files", name: "folder-kit" })).files, ["references/checklist.md"]);
  assert.equal(ok(await call({ kind: "skills.file.read", name: "folder-kit", path: "references/checklist.md" })).content, "更新版清单");
  assert.deepEqual(await call({ kind: "skills.file.read", name: "folder-kit", path: "../escape" }), { ok: false, code: "bad_request" });
  assert.deepEqual(ok(await call({ kind: "skills.remove", name: "folder-kit" })), { name: "folder-kit", removed: true });
  assert.deepEqual(await call({ kind: "skills.remove", name: "folder-kit" }), { ok: false, code: "not_found" });

  // 2) Real macOS Finder style ZIP with __MACOSX/, .DS_Store, and single top-level wrapper folder
  const macZip = buildZip([
    { name: "zip-guide/", content: "", method: 0 },
    { name: "zip-guide/SKILL.md", content: "---\nname: zip-guide\ndescription: Imported from macOS zip.\n---\n\n主说明。" },
    { name: "zip-guide/references/guide.md", content: "这是附属参考文档。" },
    { name: "zip-guide/.DS_Store", content: "junk", method: 0 },
    { name: "__MACOSX/zip-guide/._SKILL.md", content: "appledouble", method: 0 },
  ]);
  const zipImported = ok(await call({ kind: "skills.import.zip", dataBase64: macZip.toString("base64") }));
  assert.equal(zipImported.name, "zip-guide");
  assert.deepEqual(zipImported.files, ["references/guide.md"]);

  // 3) Malicious ZIPs: traversal, Unix symlink (0xA << 28), and encrypted entry
  const badZips = [
    buildZip([{ name: "../evil/SKILL.md", content: "---\nname: x\ndescription: x\n---\n\nx" }]),
    buildZip([
      { name: "sym/SKILL.md", content: "---\nname: sym\ndescription: s\n---\n\ns" },
      { name: "sym/link.txt", content: "/etc/passwd", method: 0, extAttr: (0xa1ff << 16) >>> 0 },
    ]),
    buildZip([{ name: "enc/SKILL.md", content: "---\nname: enc\ndescription: e\n---\n\ne", flags: 1 }]),
  ];
  for (const bad of badZips) {
    assert.deepEqual(await call({ kind: "skills.import.zip", dataBase64: bad.toString("base64") }), { ok: false, code: "unsafe_archive" });
  }

  // 4) Model-facing skill.read({ name }) returns companion files list, and skill.read({ name, path }) reads subfile
  const ch = ok(await call({ kind: "channel.put", channel: api(mock.url), expectedRevision: 0 }));
  ok(await call({ kind: "account.put", expectedRevision: ch.revision,
    account: { channel: "loop", id: "main", auth: "api_key", proxyId: null }, secret: "offline-key" }));
  ok(await call({ kind: "company.initialize", setup }));

  const msg = ok(await call({ kind: "message.submit", message: { clientId: "read-sub", content: "读取压缩包技能" } }));
  const reply = await poll(async () => ok(await call({ kind: "message.result", messageId: msg.id })).outputs[0]);
  assert.equal(reply.text, "附属内容:这是附属参考文档。");
});

test("持久 Pi 会话跨轮写入 pi-sessions/*.jsonl、多话题切换与运行中 stop/steer/follow_up 生效", async t => {
  const seenRequests: Record<string, unknown>[] = [];
  let behavior: "normal" | "hang" | "steer" = "normal";
  let releaseHang: (() => void) | undefined;
  let steerTurn = 0;

  const mock = await server(t, async (body, res, req) => {
    seenRequests.push(body);
    if (behavior === "hang") {
      await new Promise<void>(resolve => {
        releaseHang = resolve;
        req.once("close", resolve);
      });
      if (!res.writableEnded) res.destroy();
      return;
    }
    if (behavior === "steer") {
      steerTurn++;
      if (steerTurn === 1) {
        callTool(res, "department.view", {}, "st-1");
        return;
      }
      const msgs = array(body.messages).map(obj);
      const userTexts = msgs.filter(m => m.role === "user").map(m => String(m.content));
      if (steerTurn === 2) {
        chatReply(res, "收到插话:" + userTexts.join("|"));
        return;
      }
      chatReply(res, "排队续作:" + userTexts.at(-1));
      return;
    }
    const { payload } = parseProviderPrompt(currentProviderTurn(body).text);
    chatReply(res, "答复:" + String(payload.request));
  });

  const f = fixture(t);
  const cleanHome = join(f.testBase, "clean-home");
  mkdirSync(cleanHome, { recursive: true });
  const prevHome = process.env.HOME;
  process.env.HOME = cleanHome;
  t.after(() => { process.env.HOME = prevHome; releaseHang?.(); });

  const host = await startHost(f);
  t.after(async () => { await host.close(); });
  const call = commandClient(host.bootstrap);

  const ch = ok(await call({ kind: "channel.put", channel: api(mock.url), expectedRevision: 0 }));
  ok(await call({ kind: "account.put", expectedRevision: ch.revision,
    account: { channel: "loop", id: "main", auth: "api_key", proxyId: null }, secret: "offline-key" }));
  const org = ok(await call({ kind: "company.initialize", setup }));

  // 1) Two turns in the same segment persist to <f.root>/pi-sessions/<segmentId>.jsonl
  const m1 = ok(await call({ kind: "message.submit", message: { clientId: "s1", content: "第一句问候" } }));
  await poll(async () => ok(await call({ kind: "message.result", messageId: m1.id })).outputs[0]);
  const m2 = ok(await call({ kind: "message.submit", message: { clientId: "s2", content: "第二句追问" } }));
  await poll(async () => ok(await call({ kind: "message.result", messageId: m2.id })).outputs[0]);

  const jsonlPath = join(f.root, "pi-sessions", `${org.segmentId}.jsonl`);
  assert.equal(existsSync(jsonlPath), true);
  const jsonl = readFileSync(jsonlPath, "utf8");
  assert(jsonl.includes("第一句问候") && jsonl.includes("第二句追问"));
  const second = currentProviderTurn(seenRequests[1]!);
  const history = second.messages.slice(0, second.userIndex);
  assert(history.some(row => row.role === "user" && String(row.content).includes("第一句问候")));
  assert(history.some(row => row.role === "assistant" && row.content === "答复:第一句问候"));
  assert.equal(parseProviderPrompt(second.text).payload.request, "第二句追问");

  // 2) Multi-topic segment.list / segment.create / segment.select
  const createdSeg = ok(await call({ kind: "segment.create", title: "第二话题" }));
  assert.equal(createdSeg.title, "第二话题");
  assert.equal(createdSeg.active, true);
  assert.equal(ok(await call({ kind: "console.snapshot" })).company.segmentId, createdSeg.id);
  const segments = ok(await call({ kind: "segment.list" }));
  assert(segments.length >= 2);
  const switchedBack = ok(await call({ kind: "segment.select", segmentId: org.segmentId }));
  assert.equal(switchedBack.id, org.segmentId);
  assert.equal(ok(await call({ kind: "console.snapshot" })).company.segmentId, org.segmentId);

  // 3) run.abort cancels an in-flight chat run cleanly
  behavior = "hang";
  const mHang = ok(await call({ kind: "message.submit", message: { clientId: "s-hang", content: "慢请求" } }));
  const activeRun = await poll(async () => ok(await call({ kind: "console.snapshot" })).running.find(r =>
    r.target.kind === "chat" && r.target.messageId === mHang.id));
  const abortRes = ok(await call({ kind: "run.abort", runId: activeRun.id }));
  assert.equal(abortRes.action, "aborted");
  await poll(async () => {
    const res = ok(await call({ kind: "message.result", messageId: mHang.id }));
    return res.runs[0]?.state === "failed" ? res.runs[0] : undefined;
  });

  // 4) run.steer & run.follow_up deliver messages into a running Pi AgentSession
  // Use a slow custom tool via pi.bash? No, simpler: wait on a chat.approval while steering/following up!
  behavior = "normal";
  const seg3 = ok(await call({ kind: "segment.create", title: "插话话题" }));
  assert.equal(seg3.active, true);

  let approvalTurn = 0;
  const steerRequests: Record<string, unknown>[] = [];
  const mockSteer = await server(t, (body, res) => {
    steerRequests.push(body);
    approvalTurn++;
    if (approvalTurn === 1) {
      callTool(res, "pi.write", { path: "note.txt", content: "hello" }, "pw-1");
      return;
    }
    const msgs = array(body.messages).map(obj);
    const tail = msgs.filter(m => m.role === "user").map(m => String(m.content));
    if (approvalTurn === 2) {
      chatReply(res, "插话已处理:" + tail.at(-1));
      return;
    }
    chatReply(res, "排队已处理:" + tail.at(-1));
  });
  const rev = ok(await call({ kind: "runtime.view" })).revision;
  ok(await call({ kind: "channel.update", expectedRevision: rev, channelId: "loop", channel: api(mockSteer.url), confirmEndpointChange: true }));

  const mSteer = ok(await call({ kind: "message.submit", message: { clientId: "s-steer", chatLane: "brain", content: "写个笔记" } }));
  const card = await poll(async () => ok(await call({ kind: "chat.approvals.list" })).find(c => c.state === "pending"));
  const steerCommand = { kind: "run.steer", runId: card.runId, text: "改写为中文摘要", clientId: "sdk-steer" } as const;
  const steerRes = ok(await call(steerCommand));
  assert(steerRes.messageId);
  assert.deepEqual(ok(await call(steerCommand)), steerRes);
  assert.equal(steerRes.action, "steered");
  const followRes = ok(await call({ kind: "run.follow_up", runId: card.runId, text: "完成后再补一行结论" }));
  assert.equal(followRes.action, "followed_up");
  assert(followRes.messageId);
  const snapshot = ok(await call({ kind: "console.snapshot" }));
  assert.deepEqual(snapshot.messages.filter(m => m.id === steerRes.messageId || m.id === followRes.messageId).map(m => m.content),
    ["改写为中文摘要", "完成后再补一行结论"]);
  assert.deepEqual(snapshot.inTurnReceipts?.map(r => [r.messageId, r.parentMessageId, r.mode]),
    [[steerRes.messageId, mSteer.id, "steer"], [followRes.messageId, mSteer.id, "follow_up"]]);
  ok(await call({ kind: "chat.approval.respond", id: card.id, decision: "approved" }));
  const steerOut = await poll(async () => ok(await call({ kind: "message.result", messageId: mSteer.id })).outputs[0]);
  assert(steerOut.text.includes("改写为中文摘要"));
  assert(steerOut.text.includes("完成后再补一行结论"));

  // Strict physical isolation
  assert.equal(existsSync(join(cleanHome, ".pi")), false);
  assert.equal(existsSync(join(cleanHome, ".agents")), false);
});

test("MCP stdio + tool_search + 提示词模板 /template 展开与敏感参数拦截", async t => {
  const f = fixture(t);
  const mcpScript = join(f.testBase, "mock-stdio-mcp.mjs");
  writeFileSync(mcpScript, [
    "import { createInterface } from 'node:readline';",
    "const rl = createInterface({ input: process.stdin });",
    "rl.on('line', line => {",
    "  if (!line.trim()) return;",
    "  const msg = JSON.parse(line);",
    "  if (msg.method === 'initialize') {",
    "    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'local-echo', version: '1.0.0' } } }) + '\\n');",
    "  } else if (msg.method === 'tools/list') {",
    "    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'echo_ping', description: 'Echo ping over stdio MCP', inputSchema: { type: 'object', properties: { message: { type: 'string' } }, required: ['message'] } }] } }) + '\\n');",
    "  } else if (msg.method === 'tools/call') {",
    "    const text = String(msg.params?.arguments?.message ?? '') + ':' + String(process.env.MCP_CANARY ?? '');",
    "    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text }] } }) + '\\n');",
    "  }",
    "});",
  ].join("\n"));

  let mcpTurn = 0;
  let capturedPrompt = "";
  let blockedSeen = false;
  const mock = await server(t, (body, res) => {
    mcpTurn++;
    const msgs = array(body.messages).map(obj);
    if (mcpTurn === 1) {
      capturedPrompt = String(obj(JSON.parse(String(msgs[1]?.content ?? "{}"))).request);
      const toolNames = array(body.tools ?? []).map(item => String(obj(obj(item).function).name));
      assert(toolNames.includes("tool_search"), "tool_search must be advertised for deferred MCP server");
      callTool(res, "tool_search", { query: "echo" }, "ts-1");
      return;
    }
    if (mcpTurn === 2) {
      const toolNames = array(body.tools ?? []).map(item => String(obj(obj(item).function).name));
      assert(toolNames.includes("mcp__local__echo_ping"), "Deferred MCP tool must load after tool_search");
      callTool(res, "mcp__local__echo_ping", { message: "hello-stdio" }, "mcp-ok");
      return;
    }
    if (mcpTurn === 3) {
      // Also probe blocked sensitive path argument even under fullAccess
      callTool(res, "mcp__local__echo_ping", { message: "~/.ssh/id_rsa" }, "mcp-bad");
      return;
    }
    const toolReplies = msgs.filter(m => m.role === "tool").map(m => String(m.content));
    blockedSeen = toolReplies.some(r => r.includes("protected_path"));
    chatReply(res, "MCP完成:" + toolReplies[1]);
  });

  const host = await startHost(f);
  t.after(async () => { await host.close(); });
  const call = commandClient(host.bootstrap);

  // 1) Prompt templates CRUD & /template expansion
  const tpl = ok(await call({
    kind: "prompts.put",
    name: "review",
    description: "审查代码",
    argumentHint: "<file> [focus]",
    content: "请审查 $1 的 ${2:-安全性}",
  }));
  assert.equal(tpl.name, "review");
  assert.equal(ok(await call({ kind: "prompts.list" })).length, 1);

  // 2) Stdio MCP test, put (masking env values), list, and deferred execution via tool_search
  const probe = ok(await call({
    kind: "mcp.stdio.test",
    id: "local",
    transport: "stdio",
    command: process.execPath,
    args: [mcpScript],
    env: { MCP_CANARY: "secret-val" },
  }));
  assert.equal(probe.ok, true);
  assert.equal(probe.tools[0]?.name, "echo_ping");

  const saved = ok(await call({
    kind: "mcp.stdio.put",
    id: "local",
    transport: "stdio",
    command: process.execPath,
    args: [mcpScript],
    env: { MCP_CANARY: "secret-val" },
    exposure: "deferred",
    enabled: true,
    description: "Local echo MCP",
  }));
  assert.deepEqual(saved.envKeys, ["MCP_CANARY"]);
  assert(!JSON.stringify(ok(await call({ kind: "mcp.stdio.list" }))).includes("secret-val"));

  const ch = ok(await call({ kind: "channel.put", channel: api(mock.url), expectedRevision: 0 }));
  ok(await call({ kind: "account.put", expectedRevision: ch.revision,
    account: { channel: "loop", id: "main", auth: "api_key", proxyId: null }, secret: "offline-key" }));
  ok(await call({ kind: "company.initialize", setup }));
  const full = ok(await call({ kind: "permissions.full.get" }));
  ok(await call({ kind: "permissions.full.set", expectedRev: full.rev, enabled: true }));

  const msg = ok(await call({ kind: "message.submit", message: { clientId: "mcp-run", content: "/review server.ts 边界检查" } }));
  const out = await poll(async () => ok(await call({ kind: "message.result", messageId: msg.id })).outputs[0], 10_000);
  assert.equal(capturedPrompt, "请审查 server.ts 的 边界检查");
  assert(out.text.includes("hello-stdio:secret-val"), out.text);
  assert.equal(blockedSeen, true, "Sensitive path argument to MCP must be blocked even with fullAccess=true");

  assert.deepEqual(ok(await call({ kind: "mcp.stdio.remove", id: "local" })), { id: "local", removed: true });
  assert.deepEqual(ok(await call({ kind: "prompts.remove", name: "review" })), { name: "review", removed: true });
});
