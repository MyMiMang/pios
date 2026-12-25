import assert from "node:assert/strict";
import { test } from "node:test";
import { openCompanyWithWriter } from "@pios/company";
import type { ImportedFileRef, RuntimePlatform } from "@pios/contracts";
import { acquireWriter, commandClient, runtimeFiles, toolFiles } from "@pios/platform";
import { createRuntime } from "@pios/runtime";
import { createPiWorkspaceConfig } from "../packages/pi-adapter/src/workspace-config.ts";
import { createToolKit } from "../packages/tools/src/index.ts";
import { briefing } from "../apps/desktop/brief.ts";
import { createChatApprovals } from "../apps/desktop/chat-approvals.ts";
import { createChatTools } from "../apps/desktop/chat-tools.ts";
import { startHost } from "../apps/desktop/host.ts";
import { createLearning } from "../apps/desktop/learning.ts";
import { profile } from "./company-support.ts";
import { api, array, callTool, chatReply, model, obj, ok, selection, server } from "./runtime-support.ts";
import { currentProviderTurn, parseProviderPrompt } from "./scenario.ts";
import { fixture } from "./support.ts";
import { poll } from "./tools-support.ts";

const PNG_1X1_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
const execSetup = {
  executive: profile("派司", selection()),
  allowedModels: ["chat", "lead", "write"].map(m => ({ provider: "loop", model: m })),
};

function toRef(put: ImportedFileRef & Record<string, unknown>): ImportedFileRef {
  return { id: put.id, name: put.name, mediaType: put.mediaType, sizeBytes: put.sizeBytes, sha256: put.sha256 };
}

test("反重力上传 16 KB 中文 Markdown 文档：首屏 100% 完整不截断、带 id 且严守 42k 动态上限", async t => {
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
  const tailMarker = "## 第十章 终极交接验收清单\n- 关键里程碑代码：HANDOVER-FINAL-9981\n";
  const body = "# 项目完整交接文档\n" + "本段落用于模拟真实中文交接说明与技术细节内容。\n".repeat(240) + tailMarker;
  assert(Buffer.byteLength(body, "utf8") >= 16_000, "fixture doc must be >= 16 KB UTF-8");
  const imported = toRef(kit.imports.put({
    name: "handover-16k.md", mediaType: "text/markdown", encoding: "utf8", data: body,
  }));
  const msg = store.submitMessage({ clientId: "agy-16k", content: "请完整审阅这份交接文档", importedFiles: [imported] });
  const run = store.startRun({ kind: "chat", messageId: msg.id });
  const role = store.getRoleVersion(run.roleVersionId);
  const out = briefing(store, run, role, ["pi.read", "pi.attachment.read"], runtime, [], kit);
  assert(out.system.length + 1 + out.prompt.length <= 42_000);
  const payload = obj(JSON.parse(out.prompt));
  const files = array(payload.importedFiles).map(obj);
  assert.equal(files.length, 1);
  assert.equal(files[0]?.id, imported.id);
  assert.equal(files[0]?.truncated, false);
  assert(String(files[0]?.content).includes("HANDOVER-FINAL-9981"));
  assert.equal(String(files[0]?.content), body);
  assert(String(payload.referenceNotice).includes("pi.attachment.read"));
});

test("端到端免审批分页读 150 KB 大文档 + 同话题追问轮凭 segmentAttachments 回读（未绑定工作目录）", async t => {
  let closeHost: (() => Promise<void>) | undefined;
  t.after(async () => { await closeHost?.(); });
  const f = fixture(t);

  const endingTag = "===END-OF-150KB-DOC-TOKEN-7742===";
  const bigDoc = "开头标题\n" + ("中段正文说明ABCDEFG🚀\n".repeat(5200)) + endingTag;
  assert(Buffer.byteLength(bigDoc, "utf8") >= 150_000);

  let mode: "big" | "followup" = "big";
  let turn = 0;
  let bigId = "";
  let firstPromptHasTruncated = false;
  let followPromptSegmentIds: string[] = [];
  let followPromptIncludesPng = false;
  let pageCount = 0;
  let lastChunkContent = "";
  let sawReadContentOnFollowup = "";

  const mock = await server(t, (body, res) => {
    const { text, toolMessages } = currentProviderTurn(body);
    const { payload: userPayload } = parseProviderPrompt(text);
    const toolResults = toolMessages.map(m => obj(JSON.parse(String(m.content))));
    turn += 1;

    if (mode === "big") {
      if (turn === 1) {
        const files = array(userPayload.importedFiles).map(obj);
        const textFile = files.find(x => x.name === "spec-150k.md")!;
        bigId = String(textFile.id ?? "");
        firstPromptHasTruncated = textFile.truncated === true;
        callTool(res, "pi.attachment.read", { id: bigId, offsetChars: 0, maxChars: 24_000 }, "att-1");
        return;
      }
      const last = toolResults.at(-1)!;
      pageCount += 1;
      lastChunkContent = String(last.content ?? "");
      if (last.hasMore === true && typeof last.nextOffsetChars === "number") {
        callTool(res, "pi.attachment.read", {
          id: bigId, offsetChars: last.nextOffsetChars, maxChars: 24_000,
        }, `att-${pageCount + 1}`);
        return;
      }
      chatReply(res, lastChunkContent.includes(endingTag)
        ? `已分页读完全文，结尾标记为 ${endingTag}`
        : "未读到结尾标记");
      return;
    }

    if (turn === 1) {
      const segFiles = array(userPayload.segmentAttachments).map(obj);
      followPromptSegmentIds = segFiles.map(x => String(x.id ?? ""));
      followPromptIncludesPng = segFiles.some(x => String(x.mediaType).startsWith("image/"));
      callTool(res, "pi.attachment.read", { id: followPromptSegmentIds[0]!, offsetChars: 0, maxChars: 200 }, "fu-1");
      return;
    }
    sawReadContentOnFollowup = String(toolResults.at(-1)?.content ?? "");
    chatReply(res, sawReadContentOnFollowup.includes("开头标题") ? "追问轮已成功回读原文档" : "追问轮回读失败");
  });

  const host = await startHost(f);
  closeHost = host.close;
  const call = commandClient(host.bootstrap);
  const ch = ok(await call({
    kind: "channel.put",
    channel: api(mock.url, "openai", [model("chat"), model("lead"), model("write")]),
    expectedRevision: 0,
  }));
  ok(await call({
    kind: "account.put", expectedRevision: ch.revision,
    account: { channel: "loop", id: "main", auth: "api_key", proxyId: null }, secret: "k",
  }));
  ok(await call({ kind: "company.initialize", setup: execSetup }));
  // Intentionally do NOT bind any custom workspace directory.

  const bigRef = toRef(ok(await call({
    kind: "import.put", name: "spec-150k.md", mediaType: "text/markdown", encoding: "utf8", data: bigDoc,
  })));
  const pngRef = toRef(ok(await call({
    kind: "import.put", name: "shot.png", mediaType: "image/png", encoding: "base64", data: PNG_1X1_B64,
  })));

  // Round 1: 150 KB text doc + PNG image, zero approval cards
  const m1 = ok(await call({
    kind: "message.submit",
    message: { clientId: "big-1", content: "读到文档最末尾并告诉我结尾标记", importedFiles: [bigRef, pngRef] },
  }));
  const r1 = await poll(async () => ok(await call({ kind: "message.result", messageId: m1.id })).outputs[0]);
  assert.equal(firstPromptHasTruncated, true);
  assert(pageCount >= 2, `expected multi-page read, got ${pageCount}`);
  assert(r1.text.includes(endingTag));
  assert.deepEqual(ok(await call({ kind: "chat.approvals.list" })), [], "pi.attachment.read must require zero approvals");

  // Round 2: Follow-up in same segment with NO importedFiles -> segmentAttachments exposes text doc (not PNG!)
  mode = "followup";
  turn = 0;
  const m2 = ok(await call({
    kind: "message.submit",
    message: { clientId: "big-followup", content: "再回看一下刚才文档的开头标题" },
  }));
  const r2 = await poll(async () => ok(await call({ kind: "message.result", messageId: m2.id })).outputs[0]);
  assert.deepEqual(followPromptSegmentIds, [bigRef.id]);
  assert.equal(followPromptIncludesPng, false);
  assert.equal(r2.text, "追问轮已成功回读原文档");
  assert.deepEqual(ok(await call({ kind: "chat.approvals.list" })), []);
});

test("pi.attachment.read 安全隔离：跨话题/未挂载/临时对话/跨直聊角色/二进制/非法 id 全拒，同角色改配置后仍可读", async t => {
  const f = fixture(t);
  const writer = acquireWriter(f);
  const store = openCompanyWithWriter(writer, f);
  t.after(() => store.close());
  store.initializeCompany(execSetup);
  const kit = createToolKit(toolFiles(writer), store);
  const workspace = createPiWorkspaceConfig(writer);
  const approvals = createChatApprovals(store, () => {});
  const learning = createLearning(store);
  const chatTools = createChatTools(writer.root, store, workspace, approvals, learning, {}, kit.imports);

  const dept = store.ownerCreateDepartment("分析组", "数据分析", profile("分析组长", selection({ model: "lead" })));
  const execDoc = toRef(kit.imports.put({ name: "exec.md", mediaType: "text/markdown", encoding: "utf8", data: "主助理机密资料" }));
  const roleDoc = toRef(kit.imports.put({ name: "role.md", mediaType: "text/markdown", encoding: "utf8", data: "分析组长专属资料" }));
  const unattachedDoc = toRef(kit.imports.put({ name: "orphan.md", mediaType: "text/markdown", encoding: "utf8", data: "从未发送给对话的导入文件" }));
  const pngDoc = toRef(kit.imports.put({ name: "pic.png", mediaType: "image/png", encoding: "base64", data: PNG_1X1_B64 }));

  // Segment 1: main executive message with execDoc + pngDoc, and direct head chat with roleDoc
  const mExec1 = store.submitMessage({ clientId: "sec-exec-1", content: "主聊附件", importedFiles: [execDoc, pngDoc] });
  const mRole1 = store.submitMessage({ clientId: "sec-role-1", content: "组长附件", targetRoleId: dept.head.id, importedFiles: [roleDoc] });
  // Update head role profile (creates new role_version for same roleId)
  store.ownerUpdateRole(dept.head.id, dept.head.rev, { ...profile("分析组长", selection({ model: "lead" })), persona: "升级版组长" });
  const mRole2 = store.submitMessage({ clientId: "sec-role-2", content: "组长追问", targetRoleId: dept.head.id });
  const mEphemeral = store.submitMessage({ clientId: "sec-eph-1", content: "临时提问", ephemeral: true });

  const rt = createRuntime(store.instanceId, runtimeFiles(writer));
  await rt.change({
    kind: "channel.put", expectedRevision: 0,
    channel: api("http://127.0.0.1:19999", "openai", [model("chat"), model("lead"), model("write")]),
  });
  await rt.change({
    kind: "account.put", expectedRevision: 1,
    account: { channel: "loop", id: "main", auth: "api_key", proxyId: null }, secret: "k",
  });

  const invokeOnMessage = async (messageId: typeof mExec1.id, args: Record<string, unknown>) => {
    const run = store.startRun({ kind: "chat", messageId });
    const role = store.getRoleVersion(run.roleVersionId);
    const session = rt.createRunSession({
      companyId: store.getCompany().id, run, role, tools: ["pi.attachment.read"],
      abortSignal: new AbortController().signal, oneShot: false, ephemeral: false, assertLive() {},
    });
    try {
      const reply = await chatTools.invokeChatTool(session.context, run, "pi.attachment.read", args, null);
      return obj(reply.value);
    } finally {
      session.abort();
      store.finishRun(run.id);
    }
  };

  // 1) Main executive can read execDoc, CANNOT read unattachedDoc / roleDoc / binary pngDoc / invalid id
  const okExec = await invokeOnMessage(mExec1.id, { id: execDoc.id });
  assert.equal(okExec.content, "主助理机密资料");
  assert.equal(okExec.hasMore, false);

  const mExecCheck = store.submitMessage({ clientId: "sec-exec-2", content: "主聊边界检查" });
  const badUnattached = await invokeOnMessage(mExecCheck.id, { id: unattachedDoc.id });
  assert.equal(badUnattached.reason, "attachment_not_in_conversation");
  const mExecCheck2 = store.submitMessage({ clientId: "sec-exec-3", content: "主聊跨角色检查" });
  const badCrossRole = await invokeOnMessage(mExecCheck2.id, { id: roleDoc.id });
  assert.equal(badCrossRole.reason, "attachment_not_in_conversation");
  const mExecCheck3 = store.submitMessage({ clientId: "sec-exec-4", content: "二进制检查" });
  const badBinary = await invokeOnMessage(mExecCheck3.id, { id: pngDoc.id });
  assert.equal(badBinary.reason, "binary_attachment");
  const mExecCheck4 = store.submitMessage({ clientId: "sec-exec-5", content: "非法 id 检查" });
  const badId = await invokeOnMessage(mExecCheck4.id, { id: "../etc/passwd" });
  assert.equal(badId.reason, "invalid_attachment_id");

  // 2) Ephemeral message cannot read non-own segment attachments
  const badEph = await invokeOnMessage(mEphemeral.id, { id: execDoc.id });
  assert.equal(badEph.reason, "attachment_not_in_conversation");

  // 3) Direct role chat after role.update can read its own earlier roleDoc, CANNOT read execDoc
  const okRole = await invokeOnMessage(mRole2.id, { id: roleDoc.id });
  assert.equal(okRole.content, "分析组长专属资料");
  const mRole3 = store.submitMessage({ clientId: "sec-role-3", content: "组长越权读主聊", targetRoleId: dept.head.id });
  const badRoleCross = await invokeOnMessage(mRole3.id, { id: execDoc.id });
  assert.equal(badRoleCross.reason, "attachment_not_in_conversation");

  // 4) Cross-segment after turnPage cannot read old segment attachments
  store.turnPage();
  const mNewSeg = store.submitMessage({ clientId: "sec-seg2", content: "新话题越权读旧话题" });
  const badCrossSeg = await invokeOnMessage(mNewSeg.id, { id: execDoc.id });
  assert.equal(badCrossSeg.reason, "attachment_not_in_conversation");
  void mRole1;
});
