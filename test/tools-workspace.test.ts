import assert from "node:assert/strict";
import { CompanyError } from "@pios/company";
import { test } from "node:test";
import {
  existsSync, linkSync, mkdirSync, readFileSync, renameSync, symlinkSync, writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { PRODUCT_MANIFEST as product } from "@pios/contracts";
import { assertTool, allowedTools } from "@pios/runtime";
import { binding, first } from "./company-support.ts";
import { legacy } from "./fixtures/legacy.ts";
import { lab } from "./tools-support.ts";

const names = ["workspace.read", "workspace.list", "workspace.write", "workspace.diff"];

test("工作区：中文分片不割裂，目录/差异只读，替换需单次票据并保持原字节备份，审计不存正文", async t => {
  const h = await lab(t);
  const a = h.open("材料", names);
  const dir = a.ctx.workspaceRoot;
  const file = join(dir, "report.txt");
  const content = "很长的材料\n第二行\n";
  const firstWrite = a.call("workspace.write", { path: "report.txt", content });
  assert(!existsSync(file));
  const card = a.decide();
  assert.equal(card.kind, "tool");
  assert.equal(card.originPath.length, 6);
  assert(!card.action.includes(content));
  const result = await firstWrite;
  assert.equal(result.backup, null);
  assert.equal(readFileSync(file, "utf8"), content);
  assert.throws(() => h.s.respondApproval({ ...binding(card), decision: "approve" }), (error: unknown) =>
      error instanceof CompanyError && error.code === "conflict" && error.presentation?.reason === "approval_already_settled");
  assert.equal((await a.call("workspace.read", { path: "report.txt", limit: 4 })).content, "很");
  assert.deepEqual(await a.call("workspace.read", { path: "report.txt", limit: 2 }),
    { content: "", returnedBytes: 0, size: Buffer.byteLength(content), truncated: true, hash: null });
  assert.deepEqual((await a.call("workspace.list")).entries, [
    { name: "report.txt", size: Buffer.byteLength(content), kind: "file" },
  ]);
  const changed = content.replace("二", "三");
  const diff = await a.call("workspace.diff", { path: "report.txt", content: changed });
  assert.deepEqual(diff, { hash: result.hash, changed: true, firstLine: 2, removed: ["第二行"], added: ["第三行"] });
  assert.equal(readFileSync(file, "utf8"), content);
  const replace = a.call("workspace.write", { path: "report.txt", content: changed, expectedHash: result.hash });
  const next = a.decide();
  assert.notEqual(next.actionDigest, card.actionDigest);
  const update = await replace;
  assert.equal(readFileSync(join(dirname(dir), "originals", String(update.backup)), "utf8"), content);
  assert.equal(readFileSync(file, "utf8"), changed);
  const denied = await a.call("workspace.write", { path: "report.txt", content: "错误覆盖", expectedHash: result.hash });
  assert.equal(denied.code, "conflict");
  const rows = h.db.prepare("SELECT * FROM tool_audit_log WHERE run_id=? ORDER BY seq").all(a.run.id);
  assert.deepEqual(rows.filter(r => r.approval_id === next.id).map(r => r.outcome), ["waiting", "started", "succeeded"]);
  assert(!JSON.stringify(rows).includes("材料"));
  assert.throws(() => h.db.exec("DELETE FROM tool_audit_log"), /permanent/);
  assert.throws(() => h.db.exec("UPDATE tool_audit_log SET created_at=1"), /immutable/);
  assert.equal(a.active.pending.size, 0);
});

test("文件读取和覆盖拒绝跨尝试、父目录穿越、软硬链接、凭据、双产品保护目录及替换后的祖先", async t => {
  const h = await lab(t);
  const a = h.open("文件 A", names), b = h.open("文件 B", names);
  const dir = a.ctx.workspaceRoot;
  writeFileSync(join(b.ctx.workspaceRoot, "secret.txt"), "B 原件");
  symlinkSync(b.ctx.workspaceRoot, join(dir, "redirect"), "dir");
  linkSync(join(b.ctx.workspaceRoot, "secret.txt"), join(dir, "alias.txt"));
  writeFileSync(join(dir, ".env.test"), "not-a-key");
  for (const path of ["../tmp", "a/../x", "a\\..\\x", "．．/目录", "C:/other", "foo:bar", "name\u202ecod", "credentials.yml",
    join(b.ctx.workspaceRoot, "secret.txt"), "redirect/secret.txt", "alias.txt", ".env.test", ".ssh/config",
    "auth.json", "id_rsa", product.productName + "/note", product.dbFileName, ...legacy.paths]) {
    assert.equal((await a.call("workspace.read", { path })).denied, true, path);
    assert.equal((await a.call("workspace.write", { path, content: "不能写入" })).denied, true, path);
  }
  assert.deepEqual((await a.call("workspace.list")).entries, []);
  assert.equal(readFileSync(join(b.ctx.workspaceRoot, "secret.txt"), "utf8"), "B 原件");
  assert.equal(h.s.getConsoleSnapshot().waiting.length, 0);
  mkdirSync(join(dir, "notes"));
  const job = a.call("workspace.write", { path: "notes/new.txt", content: "wrong" });
  renameSync(join(dir, "notes"), join(dir, "old"));
  symlinkSync(b.ctx.workspaceRoot, join(dir, "notes"), "dir");
  const ticket = a.decide();
  assert.equal((await job).denied, true);
  assert(!existsSync(join(b.ctx.workspaceRoot, "new.txt")));
  const recorded = h.s.getMissionTree(a.root.id).approvals.find(x => x.id === ticket.id)!;
  assert.equal(recorded.consumedAt, null);
  assert.equal(recorded.state, "cancelled");
});

test("外部原件只接受宿主签发的精确选择，导入与导出确认分别消费，拒绝错人、改名、乱填路径", async t => {
  const h = await lab(t);
  const a = h.open("A", names), b = h.open("B", names);
  const directory = join(h.f.testBase, "owner-picked");
  mkdirSync(directory);
  const name = "original.txt";
  const doc = join(directory, name);
  writeFileSync(doc, "外部原件");
  const option = { directory, name };
  const forged = { ...option, mode: "import" as const, testBase: directory };
  assert.throws(() => h.kit.selectFile(a.run.id, forged), /Unknown selection/);
  const grant = h.kit.selectFile(a.run.id, { ...option, mode: "import" });
  assert.equal((await b.call("workspace.read", { selection: grant })).denied, true);
  assert.equal((await a.call("workspace.write", { selection: grant, content: "错用途" })).denied, true);
  assert.equal((await a.call("workspace.read", { path: doc })).denied, true);
  const read = a.call("workspace.read", { selection: grant });
  assert.equal(a.decide().kind, "tool");
  assert.equal((await read).content, "外部原件");
  assert.equal((await a.call("workspace.read", { selection: grant })).denied, true);
  const write = h.kit.selectFile(a.run.id, { ...option, mode: "export" });
  const replace = a.call("workspace.write", { selection: write, content: "经本人确认" });
  assert.equal(readFileSync(doc, "utf8"), "外部原件");
  assert.equal(a.decide().kind, "tool");
  const { backup } = await replace;
  assert.equal(readFileSync(doc, "utf8"), "经本人确认");
  assert.equal(readFileSync(join(dirname(a.ctx.workspaceRoot), "originals", String(backup)), "utf8"), "外部原件");
  const stale = h.kit.selectFile(a.run.id, { ...option, mode: "import" });
  renameSync(doc, doc + ".old");
  writeFileSync(doc, "调包");
  assert.equal((await a.call("workspace.read", { selection: stale })).denied, true);
  assert.throws(() => h.kit.selectFile(a.run.id, { ...option, name: "../original.txt", mode: "import" }));
  assert.throws(() => h.kit.selectFile(a.run.id, { ...option, name: ".env", mode: "export" }));
});

test("主管可获得已授予的工具，未绑定或伪造的上下文、运行和字段仍在调用前拒绝", async t => {
  const h = await lab(t);
  const a = h.open("A", ["workspace.read"]);
  const tools = h.kit.catalog();
  assert(!a.names.includes("workspace.write"));
  const read = first(tools.filter(v => v.name === "workspace.read"));
  for (const [run, depth] of [[a.chat, 0], [a.head, 1]] as const) {
    const role = { ...h.s.getRoleVersion(run.roleVersionId), toolCaps: tools.map(x => x.name) };
    const actual = allowedTools(role, run.target, role.toolCaps);
    assert.equal(actual.includes("workspace.read"), depth === 1);
    const ctx = { ...a.ctx, depth, role, target: run.target, toolWhitelist: role.toolCaps };
    if (depth === 1) assert.doesNotThrow(() => assertTool(ctx, "workspace.read"));
    else assert.throws(() => assertTool(ctx, "workspace.read"), /tool_denied/);
    assert.throws(() => read.prepare(ctx, { path: "a" }), /not_granted/);
    await assert.rejects(a.gateway.invoke(ctx, "workspace.read", { path: "a" }));
    assert.throws(() => h.s.beginTool(run.id, "workspace.read", 1, null));
  }
  assert.throws(() => read.prepare({ ...a.ctx }, { path: "a" }), /not_granted/);
  await assert.rejects(a.call("workspace.write", { path: "a", content: "no" }), /tool_denied/);
  await assert.rejects(a.call("workspace.read", { path: "a", run_id: a.head.id }), /forged_identity/);
  await assert.rejects(a.call("workspace.read", { path: "a", authorization: "read" }), /Malformed/);
  assert.equal(h.db.prepare("SELECT count(*) AS n FROM tool_audit_log").get()?.n, 0);
});

test("超长文本按 UTF-8 字节边界截断并拒绝不完整差异；拒绝用户明示否决的写入", async t => {
  const a = (await lab(t)).open("A", names);
  const file = join(a.ctx.workspaceRoot, "a");
  writeFileSync(file, "测".repeat(65000));
  const read = await a.call("workspace.read", { path: "a" });
  assert.equal(read.returnedBytes, 65535);
  assert.equal(read.truncated, true);
  assert.equal(read.hash, null);
  assert.equal((await a.call("workspace.diff", { path: "a", content: "b" })).denied, true);
  const denied = a.call("workspace.write", { path: "a", content: "拒绝" });
  a.decide("reject");
  assert.equal((await denied).denied, true);
  assert.equal(readFileSync(file).length, 195000);
});

test("单次尝试串行：读操作尚未结算时拒绝第二次调用和结项，其他员工仍能独立执行", async t => {
  const h = await lab(t);
  const a = h.open("独立 A", names), b = h.open("独立 B", names);
  const read = a.call("workspace.list");
  const conflict = assert.rejects(a.call("workspace.write", { path: "file", content: "不应审批" }), /in progress/);
  assert.throws(() => a.gateway.conclude(), /Unconfirmed/);
  assert.throws(() => h.s.askTool(a.run.id, "workspace.write", 1, {
    kind: "tool", action: { summary: "不得并发", parameters: {} },
  }), /unresolved/);
  assert.throws(() => h.s.endTool(a.run.id, "workspace.write", null, "denied"), /unresolved/);
  const independent = b.call("workspace.list");
  assert.equal(h.s.getConsoleSnapshot().waiting.length, 0);
  const opened = h.s.scenes().scenes;
  assert.equal(opened.length, 2);
  assert(opened.every(s => s.lastTool?.outcome === "started" && s.step === "workspace.list"));
  assert.deepEqual((await independent).entries, []);
  assert.deepEqual((await read).entries, []);
  await conflict;
  const completed = h.s.scenes().scenes;
  assert(completed.every(s => s.lastTool?.outcome === "succeeded"));
  assert(!existsSync(join(a.ctx.workspaceRoot, "file")));
});
