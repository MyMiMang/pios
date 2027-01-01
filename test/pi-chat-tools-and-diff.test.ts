import assert from "node:assert/strict";
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { commandClient } from "@pios/platform";
import { startHost } from "../apps/desktop/host.ts";
import { file, harness, profile, project, worker } from "./company-support.ts";
import { api, array, callTool, chatReply, model, obj, ok, selection, server } from "./runtime-support.ts";
import { currentProviderTurn } from "./scenario.ts";
import { poll } from "./tools-support.ts";
import { fixture } from "./support.ts";

const setup = { executive: profile("派司", selection()), allowedModels: [{ provider: "loop", model: "chat" }] };
// Valid 1x1 transparent PNG
const PNG_1X1_BASE64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

test("Pi 原生工具直达、工作区绑定与 AGENTS.md 注入、聊天审批门禁与自动记记忆", async t => {
  const f = fixture(t);
  const customDir = join(f.testBase, "bound-project");
  mkdirSync(customDir, { recursive: true });
  writeFileSync(join(customDir, "AGENTS.md"), "始终用简洁中文总结改动。");
  writeFileSync(join(customDir, "hello.txt"), "line1\nalpha-target\nline3\n");
  writeFileSync(join(customDir, ".env"), "SECRET_KEY=must-never-read\n");
  const outsideFile = join(f.testBase, "outside.txt");
  writeFileSync(outsideFile, "outside-secret");
  const linkDir = join(f.testBase, "symlink-dir");
  symlinkSync(customDir, linkDir);

  let mode: "reads" | "write-approve" | "edit-deny" | "full-access" | "memory" = "reads";
  let turnIdx = 0;
  let capturedSystem = "";
  const toolReplies: Record<string, unknown>[] = [];

  const mock = await server(t, (body, res) => {
    turnIdx++;
    const { messages, toolMessages } = currentProviderTurn(body);
    if (!capturedSystem) capturedSystem = String(messages[0]?.content ?? "");
    const results = toolMessages.map(m => obj(JSON.parse(String(m.content))));

    if (mode === "reads") {
      if (turnIdx === 1) { callTool(res, "pi.ls", {}, "r1"); return; }
      if (turnIdx === 2) { callTool(res, "pi.read", { path: "hello.txt" }, "r2"); return; }
      if (turnIdx === 3) { callTool(res, "pi.find", { pattern: "*.txt" }, "r3"); return; }
      if (turnIdx === 4) { callTool(res, "pi.grep", { pattern: "alpha-target" }, "r4"); return; }
      if (turnIdx === 5) { callTool(res, "pi.read", { path: ".env" }, "r5"); return; }
      if (turnIdx === 6) { callTool(res, "pi.read", { path: "../outside.txt" }, "r6"); return; }
      toolReplies.push(...results);
      chatReply(res, "只读完成");
      return;
    }
    if (mode === "write-approve") {
      if (turnIdx === 1) { callTool(res, "pi.write", { path: "created.txt", content: "新文件内容\n" }, "w1"); return; }
      toolReplies.push(...results);
      chatReply(res, "写入已批");
      return;
    }
    if (mode === "edit-deny") {
      if (turnIdx === 1) {
        callTool(res, "pi.edit", { path: "created.txt", edits: [{ oldText: "新文件内容", newText: "不应修改" }] }, "e1");
        return;
      }
      toolReplies.push(...results);
      chatReply(res, "编辑已拒");
      return;
    }
    if (mode === "full-access") {
      if (turnIdx === 1) {
        callTool(res, "pi.edit", { path: "created.txt", edits: [{ oldText: "新文件内容", newText: "已放行修改" }] }, "fa1");
        return;
      }
      if (turnIdx === 2) { callTool(res, "pi.bash", { command: "echo pios-bash-ok" }, "fa2"); return; }
      if (turnIdx === 3) { callTool(res, "pi.bash", { command: "cat ~/.ssh/id_rsa" }, "fa3"); return; }
      toolReplies.push(...results);
      chatReply(res, "完全权限完成");
      return;
    }
    if (turnIdx === 1) {
      callTool(res, "pi.memory_remember", { title: "回复风格", content: "优先给出三点结论", kind: "preference" }, "m1");
      return;
    }
    if (turnIdx === 2) {
      callTool(res, "pi.memory_recall", { query: "三点结论", limit: 5 }, "m2");
      return;
    }
    toolReplies.push(...results);
    chatReply(res, "记忆完成");
  });

  const host = await startHost(f);
  t.after(async () => { await host.close(); });
  const call = commandClient(host.bootstrap);

  // 1) Workspace dir get/set validation
  const defWs = ok(await call({ kind: "workspace.dir.get" }));
  assert.equal(defWs.isCustom, false);
  for (const bad of ["relative/path", "/etc", linkDir, join(f.testBase, ".ssh")]) {
    assert.equal((await call({ kind: "workspace.dir.set", path: bad })).ok, false, "Should reject: " + bad);
  }
  const bound = ok(await call({ kind: "workspace.dir.set", path: customDir }));
  assert.equal(bound.isCustom, true);
  assert.equal(bound.path, customDir);
  assert.deepEqual(bound.agentsFiles, ["AGENTS.md"]);

  const ch = ok(await call({ kind: "channel.put", channel: api(mock.url), expectedRevision: 0 }));
  ok(await call({ kind: "account.put", expectedRevision: ch.revision,
    account: { channel: "loop", id: "main", auth: "api_key", proxyId: null }, secret: "offline-key" }));
  ok(await call({ kind: "company.initialize", setup }));

  // 2) Read-only tools + AGENTS.md injection + .env / traversal denial (zero approvals needed)
  mode = "reads"; turnIdx = 0; toolReplies.length = 0;
  const mRead = ok(await call({ kind: "message.submit", message: { clientId: "c-reads", content: "检查工作区" } }));
  const rRead = await poll(async () => ok(await call({ kind: "message.result", messageId: mRead.id })).outputs[0]);
  assert.equal(rRead.text, "只读完成");
  assert(capturedSystem.includes("始终用简洁中文总结改动。"), "AGENTS.md must be injected into system prompt");
  assert(String(toolReplies[0]?.text).includes("hello.txt") && !String(toolReplies[0]?.text).includes(".env"));
  assert(String(toolReplies[1]?.text).includes("alpha-target"));
  assert(String(toolReplies[2]?.text).includes("hello.txt"));
  assert(String(toolReplies[3]?.text).includes("hello.txt:2: alpha-target"));
  assert.equal(toolReplies[4]?.denied, true); // .env blocked
  assert.equal(toolReplies[5]?.denied, true); // ../outside.txt blocked
  assert.equal(ok(await call({ kind: "chat.approvals.list" })).length, 0);

  // 3) fullAccess=false -> pi.write pushes chat.approval stream frame and waits for approval
  mode = "write-approve"; turnIdx = 0; toolReplies.length = 0;
  let streamCursor = ok(await call({ kind: "stream.after", cursor: 0, waitMs: 1 })).nextCursor;
  const mWrite = ok(await call({ kind: "message.submit", message: { clientId: "c-write", chatLane: "brain", content: "写文件" } }));
  const pendingWrite = await poll(async () => ok(await call({ kind: "chat.approvals.list" })).find(c => c.state === "pending"));
  assert.equal(pendingWrite.tool, "pi.write");
  const framesPage = ok(await call({ kind: "stream.after", cursor: streamCursor, waitMs: 500 }));
  assert(framesPage.frames.some(fr => fr.kind === "chat.approval" && fr.approvalId === pendingWrite.id));
  ok(await call({ kind: "chat.approval.respond", id: pendingWrite.id, decision: "approved" }));
  const rWrite = await poll(async () => ok(await call({ kind: "message.result", messageId: mWrite.id })).outputs[0]);
  assert.equal(rWrite.text, "写入已批");
  assert.equal(readFileSync(join(customDir, "created.txt"), "utf8"), "新文件内容\n");

  // 4) fullAccess=false -> pi.edit denied leaves file untouched
  mode = "edit-deny"; turnIdx = 0; toolReplies.length = 0;
  const mDeny = ok(await call({ kind: "message.submit", message: { clientId: "c-deny", chatLane: "brain", content: "拒绝编辑" } }));
  const pendingEdit = await poll(async () => ok(await call({ kind: "chat.approvals.list" })).find(c => c.state === "pending"));
  ok(await call({ kind: "chat.approval.respond", id: pendingEdit.id, decision: "denied" }));
  const rDeny = await poll(async () => ok(await call({ kind: "message.result", messageId: mDeny.id })).outputs[0]);
  assert.equal(rDeny.text, "编辑已拒");
  assert.equal(toolReplies[0]?.denied, true);
  assert.equal(readFileSync(join(customDir, "created.txt"), "utf8"), "新文件内容\n");

  // 5) fullAccess=true -> pi.edit & pi.bash auto-approve, while ~/.ssh remains hard-denied!
  const fullState = ok(await call({ kind: "permissions.full.get" }));
  ok(await call({ kind: "permissions.full.set", expectedRev: fullState.rev, enabled: true }));
  mode = "full-access"; turnIdx = 0; toolReplies.length = 0;
  const mFull = ok(await call({ kind: "message.submit", message: { clientId: "c-full", chatLane: "brain", content: "完全权限执行" } }));
  const rFull = await poll(async () => ok(await call({ kind: "message.result", messageId: mFull.id })).outputs[0]);
  assert.equal(rFull.text, "完全权限完成");
  assert.equal(readFileSync(join(customDir, "created.txt"), "utf8"), "已放行修改\n");
  assert(String(toolReplies[1]?.text).includes("pios-bash-ok"));
  assert.equal(toolReplies[2]?.denied, true); // ~/.ssh/id_rsa blocked even under fullAccess!

  // 6) pi.memory_remember writes real company rule immediately visible in rule.list & pi.memory_recall
  mode = "memory"; turnIdx = 0; toolReplies.length = 0;
  const mMem = ok(await call({ kind: "message.submit", message: { clientId: "c-mem", content: "记住我的偏好" } }));
  const rMem = await poll(async () => ok(await call({ kind: "message.result", messageId: mMem.id })).outputs[0]);
  assert.equal(rMem.text, "记忆完成");
  assert.equal(toolReplies[0]?.saved, true);
  const rules = ok(await call({ kind: "rule.list" }));
  assert(rules.rules.some(r => r.title === "回复风格" && r.content === "优先给出三点结论"));
  assert(JSON.stringify(toolReplies[1]).includes("优先给出三点结论"));

  // Reset workspace dir back to default
  const resetWs = ok(await call({ kind: "workspace.dir.set", path: null }));
  assert.equal(resetWs.isCustom, false);
  assert.equal(resetWs.path, defWs.defaultPath);
});

test("图片多模态透传进 RunInput.images、artifact.diff 逐行对比与 artifact.read/import.read 返回 imageDataUrl", async t => {
  // Part A: Artifact diff + artifact.read imageDataUrl
  const h = harness(t);
  const s = h.store;
  const p = project(s, "对比项目");
  const w = worker(s, p);
  const v1 = s.submitArtifact(w.employee.id, file("第一行\n旧第二行\n第三行"));
  const v2 = s.reviseDeliverable(w.employee.id, v1.id, file("第一行\n新第二行\n第三行\n新增第四行"));
  const imgArt = s.submitArtifact(w.employee.id, {
    title: "截图.png",
    kind: "deliverable",
    mediaType: "image/png",
    content: Buffer.from(PNG_1X1_BASE64, "base64"),
  });
  s.close();

  const captured: Record<string, unknown>[] = [];
  const mock = await server(t, (body, res) => {
    captured.push(body);
    chatReply(res, "已看图");
  });

  const host = await startHost(h.f);
  t.after(async () => { await host.close(); });
  const call = commandClient(host.bootstrap);

  // Verify artifact.diff line-by-line hunks
  const diff = ok(await call({ kind: "artifact.diff", id: v2.id }));
  assert.equal(diff.fromId, v1.id);
  assert.equal(diff.fromVersion, 1);
  assert.equal(diff.toId, v2.id);
  assert.equal(diff.toVersion, 2);
  assert.equal(diff.added, 2);
  assert.equal(diff.removed, 1);
  assert.deepEqual(diff.hunks, [
    { kind: "same", text: "第一行" },
    { kind: "del", text: "旧第二行" },
    { kind: "add", text: "新第二行" },
    { kind: "same", text: "第三行" },
    { kind: "add", text: "新增第四行" },
  ]);

  // Verify artifact.read returns imageDataUrl for PNG and artifact.diff rejects binary PNG
  const artPreview = ok(await call({ kind: "artifact.read", id: imgArt.id }));
  assert.equal(artPreview.isText, false);
  assert.equal(artPreview.imageDataUrl, `data:image/png;base64,${PNG_1X1_BASE64}`);
  assert.deepEqual(await call({ kind: "artifact.diff", id: imgArt.id }), { ok: false, code: "bad_request" });

  // Part B: import.read returns imageDataUrl and multimodal image passes into model HTTP request
  const f2 = fixture(t);
  const host2 = await startHost(f2);
  t.after(async () => { await host2.close(); });
  const call2 = commandClient(host2.bootstrap);

  const importedPng = ok(await call2({
    kind: "import.put",
    name: "pixel.png",
    mediaType: "image/png",
    encoding: "base64",
    data: PNG_1X1_BASE64,
  }));
  const impPreview = ok(await call2({ kind: "import.read", id: importedPng.id }));
  assert.equal(impPreview.imageDataUrl, `data:image/png;base64,${PNG_1X1_BASE64}`);

  const ch = ok(await call2({
    kind: "channel.put",
    channel: api(mock.url, "openai", [model("chat", { supportsImageInput: true })]),
    expectedRevision: 0,
  }));
  ok(await call2({ kind: "account.put", expectedRevision: ch.revision,
    account: { channel: "loop", id: "main", auth: "api_key", proxyId: null }, secret: "offline-key" }));
  ok(await call2({ kind: "company.initialize", setup }));

  const imgMsg = ok(await call2({
    kind: "message.submit",
    message: {
      clientId: "img-turn",
      content: "看看这张图",
      importedFiles: [{
        id: importedPng.id, name: importedPng.name, mediaType: importedPng.mediaType,
        sizeBytes: importedPng.sizeBytes, sha256: importedPng.sha256,
      }],
    },
  }));
  const imgOut = await poll(async () => ok(await call2({ kind: "message.result", messageId: imgMsg.id })).outputs[0]);
  assert.equal(imgOut.text, "已看图");
  const userMsg = obj(array(captured[0]?.messages)[1]);
  const parts = array(userMsg.content).map(obj);
  assert(parts.some(pt => pt.type === "image_url" &&
    obj(pt.image_url).url === `data:image/png;base64,${PNG_1X1_BASE64}`), "Image data URL must reach model payload");
});
