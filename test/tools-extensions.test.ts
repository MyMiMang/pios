import assert from "node:assert/strict";
import { CompanyError } from "@pios/company";
import { test, type TestContext } from "node:test";
import { chmodSync, linkSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { mcpRegistry, skillRegistry, type McpExtension } from "../packages/tools/src/index.ts";
import { connected, lab } from "./tools-support.ts";
import { array, event, obj, server } from "./runtime-support.ts";

test("技能头与岗位版本分离：跨实例不通用，旧版不漂移、不信任损坏的父版本、标签不当成指令", async t => {
  const h = await lab(t), b = await lab(t);
  const r = h.kit.skills;
  assert.equal(r.head("facts"), null);
  const first = r.publish("facts", "先列出原始资料", 0);
  const pinned = r.freeze([first.ref, "checks.v1"]);
  const next = r.publish("facts", "另附表格", 1);
  assert(Object.isFrozen(first) && Object.isFrozen(pinned.loaded) && Object.isFrozen(pinned.loaded[0]));
  assert.equal(pinned.loaded[0]?.body, first.body);
  assert.deepEqual(pinned.inactive, ["checks.v1"]);
  assert.equal(next.previous, first.sha256);
  assert.deepEqual(r.resolve(first.ref), first);
  assert.deepEqual(r.head("facts"), next);
  assert.deepEqual(r.catalog(), [next.ref]);
  assert.throws(() => r.publish("facts", "越版", 1), /stale_skill/);
  assert.throws(() => r.freeze([first.ref, next.ref]), /invalid_skill_set/);
  assert.throws(() => r.resolve("facts@1:" + "0".repeat(64)), /digest/);
  assert.throws(() => r.publish("../../other", "拒绝", 0));
  const other = b.kit.skills.publish("facts", first.body, 0);
  assert.notEqual(other.ref, first.ref);
  assert.throws(() => b.kit.skills.resolve(first.ref));
  const file = join(h.f.root, "skills", "facts--1.json");
  assert.equal(statSync(file).mode & 0o077, 0);
  writeFileSync(file, JSON.stringify({ ...first, body: "篡改" }));
  assert.throws(() => r.resolve(next.ref), /skill_integrity/);
  assert.throws(() => r.head("facts"), /skill_integrity/);
  assert.deepEqual(r.catalog(), []);
  assert.equal(pinned.loaded[0]?.body, "先列出原始资料");
});

test("真实模型提示只注入岗位钉住的技能版本；上级仅见目录，不把技能内容当成工具权限", async t => {
  const refs: string[] = [];
  const h = await connected(t, { skillRefs: refs }, {}, files => {
    const skills = skillRegistry(files);
    refs.push(skills.publish("audit", "核验原始时间戳（员工旧版）", 0).ref);
    skills.publish("audit", "改用新证据（新岗位版）", 1);
  });
  await h.post("固定做法");
  await h.done("固定做法");
  const workers = h.provider.received.filter(row => row.model === "write");
  assert(workers.length > 0);
  for (const row of h.provider.received) {
    const prompt = String(obj(array(row.messages)[0]).content);
    assert(!prompt.includes("新岗位版"));
    if (row.model === "write") {
      assert(prompt.includes("员工旧版") && prompt.includes(refs[0]!));
      assert(!JSON.stringify(row.tools).includes("host__input"));
    } else {
      assert(!prompt.includes("员工旧版"));
      assert(prompt.includes("audit@2:"));
    }
  }
});

async function extension(t: TestContext, beforeCall?: () => void) {
  const token = "private-only-test-value";
  const calls: string[] = [], sessions = new Set<string>();
  let starts = 0;
  const mock = await server(t, (body, res, req) => {
    assert.equal(req.url, "/mcp");
    assert.equal(req.headers.authorization, "Bearer " + token);
    const session = String(req.headers["mcp-session-id"]);
    if (req.method === "DELETE") {
      assert(sessions.delete(session));
      res.writeHead(204).end();
      return;
    }
    assert.equal(req.method, "POST");
    assert.equal(body.jsonrpc, "2.0");
    const result = (value: unknown) => ({ jsonrpc: "2.0", id: body.id, result: value });
    if (body.method === "initialize") {
      assert.equal(req.headers["mcp-session-id"], undefined);
      const id = "session-" + (++starts);
      sessions.add(id);
      res.writeHead(200, { "Mcp-Session-Id": id, "Content-Type": "application/json" });
      res.end(JSON.stringify(result({ protocolVersion: "2025-06-18", capabilities: { tools: {} } })));
      return;
    }
    assert(sessions.has(session));
    if (body.method === "notifications/initialized") {
      assert.equal(body.id, undefined);
      beforeCall?.();
      res.writeHead(202).end();
      return;
    }
    assert.equal(body.method, "tools/call");
    const params = obj(body.params);
    const label = String(obj(params.arguments).value);
    calls.push(String(params.name) + ":" + label);
    res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8" });
    event(res, { jsonrpc: "2.0", method: "notifications/progress", params: { progress: 1 } });
    event(res, result({ content: [{ type: "text", text: label === "echo" ? token : "已处理" }] }));
    // A real stream need not close its transport after the terminal frame.
  });
  const config: McpExtension = { id: "office", endpoint: mock.url + "/mcp", token, tools: [
    { alias: "lookup", remote: "lookup_v1", risk: "read" },
    { alias: "edit", remote: "edit_v1", risk: "write" },
    { alias: "publish", remote: "send_v1", risk: "outbound" },
  ] };
  return { config, calls, sessions, count: () => starts };
}
const methods = ["mcp.office.lookup", "mcp.office.edit", "mcp.office.publish"];
const args = (value: string) => ({ arguments: { value } });

test("实例私有 MCP：真实本地初始化、会话释放、SSE 与显式三档权限；拒绝重放、冒充和外发越权", async t => {
  const h = await lab(t);
  const ext = await extension(t);
  h.kit.mcp.install(ext.config);
  const a = h.open("扩展", methods), b = h.open("只读", ["mcp.office.lookup"], ["禁止外发"]);
  const path = join(h.f.root, "extensions", "office.json");
  assert.equal(statSync(path).mode & 0o077, 0);
  assert.equal(statSync(join(h.f.root, "extensions")).mode & 0o077, 0);
  assert(!JSON.stringify(h.kit.catalog()).includes(ext.config.token));
  assert.deepEqual(await a.call("mcp.office.lookup", args("甲")), {
    untrusted: true, content: [{ type: "text", text: "已处理" }],
  });
  assert.equal(ext.sessions.size, 0);
  assert.equal(h.s.getConsoleSnapshot().waiting.length, 0);
  await assert.rejects(b.call("mcp.office.edit", args("丙")), /tool_denied/);
  for (const field of ["run_id", "approvalId", "mission_id", "roleId", "execSessionId"]) {
    await assert.rejects(a.call("mcp.office.edit", { arguments: { inner: [{ [field]: "other" }] } }), /forged_identity/);
  }
  const write = a.call("mcp.office.edit", args("内部材料"));
  assert.equal(ext.count(), 1);
  const card = a.decide();
  assert.equal(card.kind, "tool");
  assert(!JSON.stringify(card).includes("内部材料"));
  assert.equal((await write).untrusted, true);
  assert.throws(() => a.decide("approve", card), (error: unknown) =>
      error instanceof CompanyError && error.code === "conflict" && error.presentation?.reason === "approval_already_settled");
  const denied = a.call("mcp.office.publish", args("不发"));
  assert.equal(a.decide("reject").kind, "outbound");
  assert.equal((await denied).denied, true);
  const send = a.call("mcp.office.publish", args("确认外发"));
  assert.equal(a.decide().kind, "outbound");
  assert.equal((await send).untrusted, true);
  const c = h.open("受限", methods, ["不得外发"]);
  await assert.rejects(c.call("mcp.office.publish", args("不应送出")), /forbids/);
  assert.deepEqual(ext.calls, ["lookup_v1:甲", "edit_v1:内部材料", "send_v1:确认外发"]);
  assert.equal(ext.count(), 3);
  assert.equal(ext.sessions.size, 0);
  const audit = JSON.stringify(h.db.prepare("SELECT * FROM tool_audit_log").all());
  assert(!audit.includes(ext.config.token) && !audit.includes("内部材料"));
});

test("扩展配置默认拒绝：风险缺失、改目标、配置换版、权限放宽、篡改记录与文件硬链接", async t => {
  const h = await lab(t), mcp = mcpRegistry(h.files);
  const ext = await extension(t);
  const { config } = ext;
  assert.throws(() => mcp.install({ ...config, endpoint: "https://invalid.example/mcp" }), /loopback/);
  assert.throws(() => mcp.install({ ...config, endpoint: config.endpoint + "?extra=1" }));
  assert.throws(() => mcp.install({ ...config, tools: [config.tools[0]!, config.tools[0]!] }));
  const incomplete = structuredClone(config);
  Reflect.deleteProperty(incomplete.tools[0]!, "risk");
  assert.throws(() => mcp.install(incomplete));
  mcp.install(config);
  const a = h.open("换版", methods);
  const call = a.call("mcp.office.edit", args("文件"));
  mcp.install({ ...config, token: "another-private-test-token" });
  const card = a.decide();
  assert.equal((await call).reason, "mcp_configuration_changed");
  assert.equal(h.s.getMissionTree(a.root.id).approvals.find(c => c.id === card.id)?.consumedAt, null);
  assert.equal(ext.count(), 0);
  const file = join(h.f.root, "extensions", "office.json");
  const raw = readFileSync(file, "utf8");
  if (process.platform !== "win32") {
    chmodSync(file, 0o644);
    assert.throws(() => mcp.tools());
    chmodSync(file, 0o600);
  }
  const link = join(h.f.testBase, "extension-link");
  linkSync(file, link);
  assert.throws(() => mcp.tools());
  unlinkSync(link);
  writeFileSync(file, raw.replace("edit_v1", "other"));
  assert.throws(() => mcp.tools(), /invalid_mcp_profile/);
  const catalog = h.kit.catalog().map(x => x.name);
  assert(!catalog.includes("mcp.office.edit") && catalog.includes("workspace.list"));
});

test("扩展回传认证材料不能进入模型；已领票的调用不重试、不伪报成功", async t => {
  const h = await lab(t), ext = await extension(t);
  h.kit.mcp.install(ext.config);
  const a = h.open("结果未明", methods);
  const call = a.call("mcp.office.edit", args("echo"));
  const id = a.decide().id;
  await assert.rejects(call, /mcp_unconfirmed/);
  assert.deepEqual([...a.active.pending], ["mcp.office.edit:" + id]);
  assert.equal(h.s.scenes().scenes[0]?.lastTool?.outcome, "unknown");
  assert.equal(ext.sessions.size, 0);
  assert.equal(ext.calls.length, 1);
});

test("扩展握手期间替换配置或变更策略：不发送实际动作，旧会话只做定向释放", async t => {
  const h = await lab(t);
  let change: () => void = () => h.policy({ askBeforeEditFile: false });
  const ext = await extension(t, () => { change(); });
  const { mcp } = h.kit;
  mcp.install(ext.config);
  for (const label of ["旧策略", "旧配置"]) {
    const a = h.open(label, methods);
    const op = a.call("mcp.office.edit", args(label));
    const id = a.decide().id;
    await assert.rejects(op, /mcp_unconfirmed/);
    assert(a.active.pending.has("mcp.office.edit:" + id));
    assert.equal(ext.sessions.size, 0);
    assert.deepEqual(ext.calls, []);
    change = () => {
      mcp.install({ ...ext.config, token: "second-local-only-fixture" });
    };
  }
  assert.equal(ext.count(), 2);
});
