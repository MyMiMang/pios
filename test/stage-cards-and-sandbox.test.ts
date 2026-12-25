import assert from "node:assert/strict";
import { existsSync, lstatSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { PRODUCT_MANIFEST as product, isStageCardCommandName, validPort, type BusinessCommand, type StageCard } from "@pios/contracts";
import { commandClient } from "@pios/platform";
import { allowedTools, assertTool } from "@pios/runtime";
import { startHost } from "../apps/desktop/host.ts";
import { createStageCards, STAGE_PRESENT_TOOL_DEFINITION as definition, STAGE_PRESENT_TOOL_NAME as present } from "../apps/desktop/stage-cards.ts";
import { createStageSandbox } from "../apps/desktop/stage-sandbox.ts";
import { createStream } from "../apps/desktop/stream.ts";
import { definitions, installedTools } from "../apps/desktop/tool-definitions.ts";
import { first, profile, rejects } from "./company-support.ts";
import { api, array, callTool, chatReply, configure, environment, obj, ok, selection, server, turn, type Json } from "./runtime-support.ts";
import { artifact, type Scenario } from "./scenario.ts";
import { connected, poll } from "./tools-support.ts";

const ownerNames = ["stage.cards.list", "stage.cards.remove", "stage.card.sandbox"] as const;
const legacyBadNames = ["stage__cards__list", "STAGE.card__sandbox"];
const comparison = { cardId: "comparison", title: " 方案对比 ", subtitle: " 离线样本 ", kind: "comparison",
  spec: { columns: [{ key: "basic", label: " 基础 ", align: "right" }, { key: "plus", label: "进阶", emphasis: true }],
    rows: [{ id: "price", label: "成本", cells: { basic: " 低 ", plus: { text: " 中 ", tone: "warn", note: " 仅样本 ", sortValue: 5 } } }],
    recommendedColumn: "basic", verdict: " 先做基础方案 " } };
const chart = { kind: "chart", title: "进度图", focus: false,
  spec: { chartType: "line", categories: ["周一", "周二"], series: [{ id: "counts", label: "次数", values: [4, null] }],
    metrics: [{ label: "合计", value: " 4 " }] } };
const metric = { kind: "chart", title: "汇总", spec: { chartType: "metric", metrics: [{ label: "总数", value: "7" }] } };
const interactive = { cardId: "estimate", kind: "interactive", title: "估算", spec: {
  controls: [{ kind: "toggle", id: "enabled", label: "启用", defaultValue: true },
    { kind: "segment", id: "plan", label: "档位", defaultValue: "A", options: [{ value: "A", label: "甲" }, { value: "B", label: "乙" }] },
    { kind: "slider", id: "count", label: "人数", min: 1, max: 10, defaultValue: 4 },
    { kind: "number", id: "rate", label: "单价", min: 1, defaultValue: 3 },
    { kind: "checklist", id: "items", label: "核对", items: [{ id: "amount", label: "金额", checked: true }] }],
  outputs: [{ id: "total", label: "总价", formula: "round(max(count, 1) * rate)", precision: 0 }],
} };
const prototype = { cardId: "preview", title: "离线界面", kind: "prototype", spec: {
  html: '<button id="draft">准备草稿</button>', css: '.sample::after { content: "</style>"; }',
  js: 'const marker = "</script>"; document.getElementById("draft").textContent = marker;',
} };

function http(url: string, options: Parameters<typeof request>[1] = {}) {
  return new Promise<{ status: number | undefined; headers: Record<string, string | string[] | undefined>; body: string }>((resolve, reject) => {
    const req = request(url, { agent: false, signal: AbortSignal.timeout(3000), ...options }, res => {
      res.setEncoding("utf8");
      let body = "";
      res.on("data", chunk => { body += chunk; });
      res.once("error", reject).once("end", () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.once("error", reject).end();
  });
}
function toolNames(body: Json) { return array(body.tools ?? []).map(tool => String(obj(obj(tool).function).name)); }
function toolReplies(body: Json) {
  return array(body.messages).map(obj).filter(row => row.role === "tool").map(row => JSON.parse(String(row.content)) as unknown);
}
const wire = (name: string) => name.replaceAll(".", "__");

function conversationCases(cases: Record<string, Json>): Scenario {
  const sent = new Set<string>();
  return { question(text, res) {
    if (!Object.hasOwn(cases, text)) return false;
    if (sent.has(text)) chatReply(res, "卡片已处理");
    else { sent.add(text); callTool(res, present, cases[text]!, "stage-call"); }
    return true;
  } };
}

async function settled(call: ReturnType<typeof commandClient>, content: string,
  target: Extract<BusinessCommand, { kind: "chat.send" }>["target"] = { kind: "front" }) {
  const message = ok(await call({ kind: "chat.send", target, message: { clientId: content, content } }));
  const result = await poll(async () => {
    const value = ok(await call({ kind: "message.result", messageId: message.id }));
    return value.runs.some(run => ["failed", "succeeded", "cancelled"].includes(run.state)) ? value : undefined;
  });
  assert(result.outputs.length > 0, JSON.stringify(result.runs.map(run => [run.state, run.failureKey])));
  return { message, run: first(result.runs) };
}

function assertPreviewUrl(view: { url: string; expiresAt: number }, issued: number) {
  const parsed = new URL(view.url);
  assert.equal(parsed.protocol, "http:");
  assert.equal(parsed.hostname, product.host);
  assert(Number(parsed.port) >= 1024 && validPort(Number(parsed.port)));
  assert.match(parsed.pathname, /^\/stage\/[0-9a-f]{64}$/);
  assert(view.expiresAt >= issued + 600_000 && view.expiresAt <= Date.now() + 600_000);
  return parsed;
}

test("认证主台保存四类卡、同键修订并推流；回环沙箱验票、即刻撤销，重开读取持久卡", async t => {
  const update = { ...prototype, title: "离线界面新版", spec: { ...prototype.spec, viewport: "mobile" } };
  const { call, host, f, provider } = await connected(t, conversationCases({ 比较两案: comparison, 看进度: chart,
    试算: interactive, 看界面: prototype, 更新界面: update }));
  const firstChat = await settled(call, "比较两案");
  const series = await settled(call, "看进度", { kind: "brain" });
  await settled(call, "试算");
  const original = await settled(call, "看界面");
  const load = () => call({ kind: "stage.cards.list", segmentId: firstChat.message.segmentId }).then(ok);
  const cards = await load();
  assert.equal(cards.length, 4);
  const table = cards.find(card => card.kind === "comparison");
  assert(table);
  assert.equal(table.title, "方案对比");
  assert.equal(table.subtitle, "离线样本");
  assert.equal(table.focus, true);
  assert.equal(table.spec.columns[0]?.label, "基础");
  assert.deepEqual(table.spec.rows[0]?.cells, { basic: "低", plus: { text: "中", tone: "warn", note: "仅样本", sortValue: 5 } });
  assert.equal(table.messageId, firstChat.message.id);
  assert.equal(table.roleId, firstChat.run.roleId);
  assert.equal(table.roleTitle, "总经理");
  const line = cards.find(card => card.kind === "chart");
  assert(line);
  assert.match(line.id, /^card-[0-9a-f-]{36}$/);
  assert.equal(line.messageId, series.message.id);
  assert.equal(line.focus, false);
  assert.deepEqual(line.spec.series?.[0]?.values, [4, null]);
  assert.equal(line.spec.metrics?.[0]?.value, "4");
  const form = cards.find(card => card.kind === "interactive");
  assert(form);
  assert.equal(form.spec.controls.length, 5);
  assert.equal(form.spec.outputs?.[0]?.formula, "round(max(count, 1) * rate)");
  const initial = cards.find(card => card.kind === "prototype");
  assert(initial);
  assert.equal(initial.revision, 1);
  assert.equal(initial.spec.viewport, "auto");
  const page = ok(await call({ kind: "stream.after", cursor: 0, limit: 200 }));
  const frame = page.frames.find(frame => frame.kind === "stage.card" && frame.card.id === initial.id);
  assert(frame?.kind === "stage.card");
  assert.deepEqual(frame.card, initial);
  assert.equal(frame.runId, original.run.id);
  assert.equal(frame.attempt, original.run.attempt);
  assert.equal(frame.messageId, original.message.id);
  assert.equal(frame.segmentId, original.message.segmentId);
  assert.equal(frame.missionId, null);
  assert.equal(frame.text, "");
  assert(provider.received.flatMap(toolReplies).some(value => obj(value).cardId === initial.id));
  assert.equal(ok(await call({ kind: "stage.cards.list", limit: 1 })).length, 1);
  const oldFile = join(f.root, "run", "stage-cards.json");
  assert.equal(lstatSync(oldFile).mode & 0o777, 0o600);
  assert.deepEqual(await call({ kind: "stage.card.sandbox", cardId: table.id }), { ok: false, code: "bad_request" });
  assert.deepEqual(await call({ kind: "stage.card.sandbox", cardId: initial.id, theme: "sepia" } as unknown as BusinessCommand),
    { ok: false, code: "bad_request" });
  assert.deepEqual(await call({ kind: "stage.cards.remove", cardId: "../not-a-card" }), { ok: false, code: "bad_request" });

  const now = Date.now();
  const ticket = ok(await call({ kind: "stage.card.sandbox", cardId: initial.id, theme: "light" }));
  const parsed = assertPreviewUrl(ticket, now);
  const dark = ok(await call({ kind: "stage.card.sandbox", cardId: initial.id }));
  assert.equal(ticket.cardId, initial.id);
  assert.equal(ticket.revision, 1);
  assert.notEqual(dark.url, ticket.url);
  assert.match((await http(dark.url)).body, /<html[^>]*data-theme="dark"/);
  const response = await http(ticket.url);
  assert.equal(response.status, 200);
  const csp = String(response.headers["content-security-policy"]);
  for (const policy of ["default-src 'none'", "connect-src 'none'", "sandbox allow-scripts", "form-action 'none'",
    `frame-ancestors ${product.desktopOrigin} ${product.windowsOrigin} http://${product.host}:*`]) assert(csp.includes(policy), csp);
  assert.equal(response.headers["cache-control"], "no-store");
  assert.equal(response.headers["referrer-policy"], "no-referrer");
  assert.equal(response.headers["x-content-type-options"], "nosniff");
  assert.match(response.body, /<html[^>]*data-theme="light"/);
  for (const token of ["--bg-canvas", "--text-primary", "--border-hairline", "--ok", "--font-sans", "pios:stage:theme",
    "pios:stage:action", "pios:stage:height"]) assert(response.body.includes(token), token);
  assert(response.body.includes("<\\/style>"));
  assert(response.body.includes("\\u003c/script>"));
  assert.equal(response.body.match(/<\/style>/g)?.length, 2);
  assert.equal(response.body.match(/<\/script>/g)?.length, 1);
  for (const options of [{ method: "POST" }, { headers: { host: "localhost:" + parsed.port } },
    { headers: { "Content-Length": "1" } }, { headers: { Expect: "100-continue" } },
    { headers: { Upgrade: "websocket", Connection: "upgrade" } }, { headers: { "Transfer-Encoding": "chunked" } }]) {
    assert.equal((await http(ticket.url, options)).status, 404, JSON.stringify(options));
  }
  assert.equal((await http(ticket.url + "?extra=1")).status, 404);
  const revisedChat = await settled(call, "更新界面");
  const revised = (await load()).find(card => card.id === initial.id);
  assert(revised?.kind === "prototype");
  assert.equal(revised.revision, 2);
  assert.equal(revised.createdAt, initial.createdAt);
  assert(revised.updatedAt >= initial.updatedAt);
  assert.equal(revised.messageId, revisedChat.message.id);
  assert.equal(revised.spec.viewport, "mobile");
  assert.equal((await http(ticket.url)).status, 404);
  assert.equal((await http(dark.url)).status, 404);
  const current = ok(await call({ kind: "stage.card.sandbox", cardId: revised.id }));
  assert.equal(current.revision, 2);
  assert.deepEqual(ok(await call({ kind: "stage.cards.remove", cardId: revised.id })), { removed: true, cardId: revised.id });
  assert.deepEqual(ok(await call({ kind: "stage.cards.remove", cardId: revised.id })), { removed: false, cardId: revised.id });
  assert.equal((await http(current.url)).status, 404);
  assert.deepEqual(await call({ kind: "stage.card.sandbox", cardId: revised.id }), { ok: false, code: "not_found" });
  const nextSegment = ok(await call({ kind: "segment.turn" }));
  assert.notEqual(nextSegment, firstChat.message.segmentId);
  assert.deepEqual(ok(await call({ kind: "stage.cards.list", segmentId: nextSegment })), []);

  const expected = await load();
  await host.close();
  await assert.rejects(http(current.url), { code: "ECONNREFUSED" });
  const reopened = await startHost(f);
  try { assert.deepEqual(ok(await commandClient(reopened.bootstrap)({ kind: "stage.cards.list" })), expected); }
  finally { await reopened.close(); }
});

test("前后台角色实走模型与工具网关；项目卡按事项过滤，主台命令不进入执行目录", async t => {
  const options = conversationCases({ 前台展示: metric, 后台展示: metric, 组长展示: metric, 专员展示: metric });
  options.capabilities = [];
  options.worker = (goal, _model, res, output) => {
    if (!output.length) callTool(res, present, { ...metric, cardId: "worker-task" });
    else { assert.equal(obj(output[0]).ok, true); callTool(res, "artifact.submit", { artifact: artifact(goal + "-write") }, "stage-deliver"); }
    return true;
  };
  options.delivery = (lead, res, result, output) => {
    const cardId = lead ? "head-task" : "brain-project";
    if (output.some(value => obj(value).cardId === cardId)) callTool(res, lead ? "task.report" : "mission.complete", { result }, "stage-deliver");
    else callTool(res, present, { ...metric, cardId }, "stage-present");
  };
  const h = await connected(t, options);
  const { call } = h;
  const dept = ok(await call({ kind: "department.create", name: "策划小组", charter: "离线展板",
    head: profile("策划组长", selection({ model: "lead" })) }));
  const worker = ok(await call({ kind: "role.hire", departmentId: dept.id, expectedDepartmentRev: dept.rev,
    profile: { ...profile("write", selection({ model: "write" })), toolCaps: [] } }));
  options.reuse = dept.id;
  for (const [content, target] of [["前台展示", { kind: "front" }], ["后台展示", { kind: "brain" }],
    ["组长展示", { kind: "role", roleId: dept.head.id }], ["专员展示", { kind: "role", roleId: worker.id }]] as const) {
    const { message, run } = await settled(call, content, target);
    const card = ok(await call({ kind: "stage.cards.list" })).find(card => card.messageId === message.id);
    assert(card && card.roleId === run.roleId && card.missionId === null, content);
  }
  const title = "展板验收";
  const opening = ok(await call({ kind: "chat.send", target: { kind: "brain" }, message: { clientId: title, content: title } }));
  const mission = await h.done(title);
  const projects = ok(await call({ kind: "stage.cards.list", missionId: mission.id, segmentId: opening.segmentId }));
  assert.deepEqual(projects.map(card => card.id).sort(), ["brain-project", "head-task", "worker-task"]);
  assert(projects.every(card => card.missionId === mission.id && card.messageId === opening.id));
  assert.equal(projects.find(card => card.id === "head-task")?.roleId, dept.head.id);
  assert.equal(projects.find(card => card.id === "worker-task")?.roleId, worker.id);
  assert.equal(ok(await call({ kind: "stage.cards.list" })).length, 7);
  for (const request of h.provider.received) {
    const tools = toolNames(request);
    assert(tools.includes(wire(present)), JSON.stringify(tools));
    for (const name of ownerNames) assert(!tools.includes(wire(name)), name);
  }
  const tree = ok(await call({ kind: "mission.tree", missionId: mission.id }));
  const frames = ok(await call({ kind: "stream.after", cursor: 0, limit: 500 })).frames.filter(frame => frame.kind === "stage.card");
  for (const card of projects) {
    const frame = frames.find(frame => frame.card.id === card.id);
    assert(frame && tree.runs.some(run => run.id === frame.runId && run.roleId === card.roleId && run.attempt === frame.attempt));
  }
});

test("卡片校验封住越权字段、离线红线、过大载荷与非声明式运算；无效调用不推流", async t => {
  const h = environment(t), fake = await server(t, () => assert.fail("不应调用模型"));
  await configure(h.runtime, api(fake.url));
  const { session } = turn(h, selection(), [present]);
  try {
    const accepted: StageCard[] = [];
    const stage = createStageCards(h.writer.root, h.store, card => accepted.push(card), () => {});
    const ctx = session.context;
    assert(Buffer.byteLength(JSON.stringify(definition.inputSchema)) <= 2560);
    for (const name of [...ownerNames, ...legacyBadNames]) {
      assert(isStageCardCommandName(name));
      assert(!allowedTools({ ...ctx.role, toolCaps: [name, present] }, ctx.target, [name, present]).includes(name));
      assert.throws(() => assertTool({ ...ctx, toolWhitelist: [name] }, name), /tool_denied/);
      assert.throws(() => installedTools([{ ...definition, name, authorization: "read", async execute() {} }]), /Owner command/);
      assert.throws(() => definitions([name], new Map()), /Owner command/);
    }
    const deny = (args: unknown) => {
      const result = stage.present(ctx, args);
      assert.equal(result.ok, false, JSON.stringify(result));
      assert.equal(result.code, "bad_request");
      assert.match(result.reason, /[\p{Script=Han}]/u);
    };
    for (const source of [
      { html: '<script src="https://example.invalid/x.js"></script>' },
      { html: '<link href="//example.invalid/x.css" rel="stylesheet">' },
      { css: '@import url(http://example.invalid/x.css)' },
      { html: '<iframe title="外部"></iframe>' }, { html: '<a href="javascript:void(0)">链接</a>' },
      { html: '<img src="https&#58;//example.invalid/image.png">' },
      { html: '<meta content="0" http-equiv="refresh">' }, { html: '<base href="#">' },
      ...["fetch", "XMLHttpRequest", "WebSocket", "EventSource", "sendBeacon", "importScripts", "window.open", "document.cookie",
        "__TAURI__", "localStorage", "sessionStorage", "indexedDB", "parent.location", "top.location", "document.domain"].map(js => ({ js })),
    ]) deny({ ...prototype, spec: { ...prototype.spec, ...source } });
    deny({ ...prototype, spec: { html: "中".repeat(55_000) } });
    deny({ ...prototype, spec: { html: "中".repeat(33_000) } });
    deny({ ...comparison, runId: ctx.runId });
    deny({ ...comparison, roleId: ctx.roleId });
    deny({ ...comparison, missionId: null });
    deny({ ...comparison, segmentId: null });
    deny({ ...comparison, messageId: "foreign" });
    deny({ ...comparison, spec: { ...comparison.spec, rows: [{ id: "x", label: "x", cells: JSON.parse('{"__proto__":"x"}') }] } });
    deny({ ...chart, spec: { ...chart.spec, series: [{ id: "counts", label: "次数", values: [1] }] } });
    deny({ ...interactive, spec: { ...interactive.spec, outputs: [{ id: "bad", label: "不合法", formula: "unknown(count)" }] } });
    deny({ ...interactive, spec: { ...interactive.spec, controls: [interactive.spec.controls[0], interactive.spec.controls[0]] } });
    assert.deepEqual(accepted, []);
    assert.equal(existsSync(join(h.writer.root, "run", "stage-cards.json")), false);
  } finally {
    session.abort();
  }
});

test("一次性轮次卡片只进临时缓存和流，不写卡片文件，临时原型可取票", async t => {
  const h = environment(t), fake = await server(t, () => assert.fail("不应调用模型"));
  await configure(h.runtime, api(fake.url));
  const { session, run } = turn(h, selection(), [], new AbortController(), true);
  const sandbox = createStageSandbox();
  try {
    const stream = createStream(h.store.bootId);
    const stage = createStageCards(h.writer.root, h.store, stream.stageCard, sandbox.revoke);
    const file = join(h.writer.root, "run", "stage-cards.json");
    assert.deepEqual(session.context.toolWhitelist, []);
    // Use the actual temporary ledger context at the storage boundary without bypassing the runtime's no-tools gate.
    const result = stage.present(session.context, prototype);
    assert(!existsSync(file));
    const frame = first(stream.after(0).frames);
    assert(frame.kind === "stage.card");
    assert.deepEqual(result, { ok: true, cardId: "preview", revision: 1, kind: "prototype",
      title: prototype.title, updatedAt: frame.card.updatedAt });
    assert.equal(frame.card.ephemeral, true);
    assert.equal(frame.runId, run.id);
    assert.equal(frame.messageId, run.target.kind === "chat" ? run.target.messageId : null);
    const ticket = await sandbox.issue(stage.get(prototype.cardId));
    assert.equal((await http(ticket.url)).status, 200);
    for (let i = 0; i < 8; i++) assert(stage.present(session.context, { ...metric, cardId: `tmp-${i}` }).ok);
    assert.equal((await http(ticket.url)).status, 404);
    rejects("not_found", () => stage.get(prototype.cardId));
    assert.deepEqual(stage.list(), []);
    assert(!existsSync(file));
  } finally {
    session.abort();
    await sandbox.close();
  }
});

test("常规卡片容量有界，持久化不会跟随被替换的符号链接", async t => {
  const h = environment(t), fake = await server(t, () => assert.fail("不应调用模型"));
  await configure(h.runtime, api(fake.url));
  const { session } = turn(h, selection(), [present]);
  try {
    const removed: string[] = [];
    const stage = createStageCards(h.writer.root, h.store, () => {}, id => removed.push(id));
    for (let i = 0; i < 41; i++) assert(stage.present(session.context, { ...metric, cardId: `saved-${i}` }).ok);
    assert.equal(stage.list().length, 40);
    assert.deepEqual(removed, ["saved-0"]);
    rejects("not_found", () => stage.get("saved-0"));
    const { renameSync, symlinkSync, readFileSync } = await import("node:fs");
    const file = join(h.writer.root, "run", "stage-cards.json"), outside = join(h.f.testBase, "sentinel.txt");
    writeFileSync(outside, "untouched");
    renameSync(file, file + ".saved");
    symlinkSync(outside, file);
    assert.equal(stage.present(session.context, { ...metric, cardId: "extra" }).ok, false);
    assert.equal(readFileSync(outside, "utf8"), "untouched");
  } finally {
    session.abort();
  }
});
