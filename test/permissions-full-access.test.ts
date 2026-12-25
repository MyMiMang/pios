import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { openCompany } from "@pios/company";
import { PRODUCT_MANIFEST as product, type ParentFrame } from "@pios/contracts";
import { acquireWriter, commandClient, companyFile, verifySidecar } from "@pios/platform";
import type { BrowserEngine, CuaDriver, Focus, IsolatedProgram, SandboxRunner } from "../packages/tools/src/index.ts";
import { startHost } from "../apps/desktop/host.ts";
import { migrate } from "../packages/company/src/migrations.ts";
import { outputSchema } from "../packages/company/src/outputs.ts";
import { v2Statements } from "../packages/company/src/schema-v2.ts";
import { v4Statements } from "../packages/company/src/schema-v4.ts";
import { v5Statements } from "../packages/company/src/schema-v5.ts";
import { v6Statements } from "../packages/company/src/schema-v6.ts";
import { equalProof, proof } from "../packages/platform/src/proof.ts";
import { first, pool, profile, rejects } from "./company-support.ts";
import { api, model, ok, selection, server } from "./runtime-support.ts";
import { setup as companySetup } from "./scenario.ts";
import { fixture, repo } from "./support.ts";
import { lab } from "./tools-support.ts";

const installSql = "CREATE TABLE installation (singleton INTEGER PRIMARY KEY CHECK(singleton=1), product TEXT NOT NULL, instance TEXT NOT NULL, created_schema INTEGER NOT NULL REFERENCES schema_migrations(version)) STRICT";
const sha = (ddl: readonly string[]) => createHash("sha256").update(ddl.join(";\n")).digest("hex");
const expectedCovers = ["builtinBrowser", "assistantDesktop", "hostControl", "toolApprovals", "computerApprovals", "orgApprovals"];
const expectedAsks = ["outbound", "question"];
const expectedGuards = ["secure_input", "credentials", "app_isolation", "captcha_login"];

function hostFixture() {
  const base: Focus = {
    locked: false, sensitive: false, secureInput: false, generation: "g-1",
    application: "Editor", title: "Draft", displays: [{ id: "main", width: 800, height: 600, scale: 1 }],
  };
  let focus: Focus = base;
  let refreshes = 0, inputs = 0;
  const driver: CuaDriver = {
    version: "0.76.3",
    async refresh() { refreshes++; },
    inspect() { return focus; },
    async screen(gen) { return { generation: gen, display: "main", index: 1, elements: [{ role: "button", label: "ok" }] }; },
    async input(_action, gen) { assert.equal(gen, focus.generation); inputs++; return { confirmed: true }; },
  };
  return { driver, get refreshes() { return refreshes; }, get inputs() { return inputs; },
    set(patch: Partial<Focus>) { focus = { ...base, ...patch }; } };
}

function fakeSandbox(): SandboxRunner {
  const exec = (): IsolatedProgram => ({ file: process.execPath, args: ["-e", "process.stdout.write('ok\\n')"] });
  return { offline: exec, proxyOnly: exec };
}
const allModels = () => [model("chat"), model("lead"), model("design"), model("write")];

test("v6->v7 增量迁移保留旧策略且回滚原子；未初始化禁设、严格入参校验与岗位越权拦截", async t => {
  const f = fixture(t), writer = acquireWriter(f), instanceId = writer.info.instanceId;
  const db = new DatabaseSync(companyFile(writer));
  try {
    db.exec("PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON; PRAGMA recursive_triggers=ON; PRAGMA journal_mode=WAL");
    db.exec("CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, checksum TEXT NOT NULL, applied_at INTEGER NOT NULL) STRICT");
    const ddls = [[installSql], v2Statements, outputSchema, v4Statements, v5Statements, v6Statements];
    for (const [i, ddl] of ddls.entries()) {
      db.exec(ddl.join(";\n"));
      db.prepare("INSERT INTO schema_migrations VALUES(?,?,?)").run(i + 1, sha(ddl), 1000 + i);
    }
    db.prepare("INSERT INTO installation VALUES(1,?,?,1)").run(product.productId, instanceId);
    db.exec("INSERT INTO tool_policies VALUES(1,0,1,0,1,0,9)");
    const beforeMigrations = db.prepare("SELECT * FROM schema_migrations ORDER BY version").all();

    db.exec(`CREATE TEMP TRIGGER fail_v7 BEFORE INSERT ON main.schema_migrations WHEN NEW.version=7
      BEGIN SELECT RAISE(ABORT,'interrupted-v7'); END`);
    assert.throws(() => migrate(db, instanceId), /interrupted-v7/);
    assert.equal(db.prepare("SELECT name FROM sqlite_schema WHERE name='full_access_state'").get(), undefined);
    assert.deepEqual(db.prepare("SELECT * FROM schema_migrations ORDER BY version").all(), beforeMigrations);
    db.exec("DROP TRIGGER temp.fail_v7");

    migrate(db, instanceId);
    const afterMigrations = db.prepare("SELECT * FROM schema_migrations ORDER BY version").all();
    assert.equal(afterMigrations.length, 13);
    assert.deepEqual(afterMigrations.slice(0, 6), beforeMigrations);
    assert.equal(db.prepare("SELECT strict FROM pragma_table_list WHERE name='full_access_state'").get()?.strict, 1);
  } finally { db.close(); writer.close(); }

  const host = await startHost(f);
  try {
    const call = commandClient(host.bootstrap);
    const policy = ok(await call({ kind: "tools.policy.get" }));
    assert.deepEqual([policy.builtinBrowser, policy.assistantDesktop, policy.hostControl,
      policy.askBeforeOutbound, policy.askBeforeEditFile, policy.rev], [false, true, false, true, false, 9]);

    const initial = ok(await call({ kind: "permissions.full.get" }));
    assert.deepEqual(initial, {
      enabled: false, rev: 1, changedAt: null, covers: expectedCovers,
      stillAsks: expectedAsks, guards: expectedGuards, unavailable: [],
    });
    assert.deepEqual(await call({ kind: "permissions.full.set", enabled: true, expectedRev: 1 }), { ok: false, code: "denied" });

    const mock = await server(t, () => assert.fail("no model call"));
    ok(await call({ kind: "channel.put", expectedRevision: 0, channel: api(mock.url, "openai", allModels()) }));
    ok(await call({ kind: "account.put", expectedRevision: 1,
      account: { channel: "loop", id: "one", auth: "api_key", proxyId: null }, secret: "offline-only" }));
    ok(await call({ kind: "company.initialize", setup: companySetup }));

    for (const bad of [
      { kind: "permissions.full.set", enabled: "true", expectedRev: 1 },
      { kind: "permissions.full.set", enabled: 1, expectedRev: 1 },
      { kind: "permissions.full.set", enabled: true, expectedRev: 0 },
      { kind: "permissions.full.set", enabled: true, expectedRev: 1.5 },
      { kind: "permissions.full.set", enabled: true, expectedRev: 1, extra: true },
      { kind: "permissions.full.get", extra: 1 },
    ]) assert.deepEqual(await call(bad as never), { ok: false, code: "bad_request" });

    // Roles must never receive permissions.* capabilities (including NFKC / underscore variants).
    for (const cap of ["permissions.full.get", "permissions.full.set", "permissions__full__set", "PERMISSIONS.full.set"]) {
      const dept = await call({
        kind: "department.create", name: "测试部", charter: "测试",
        head: { ...profile("主管", selection({ model: "lead" })), toolCaps: [cap] },
      });
      assert.deepEqual(dept, { ok: false, code: "denied" });
    }
  } finally { await host.close(); }
});

test("同版本并发竞争至多一次成功；仅提交后发 permissions.changed；损坏快照拒扩权", async t => {
  const f = fixture(t);
  const host = await startHost(f);
  try {
    const call = commandClient(host.bootstrap);
    const mock = await server(t, () => assert.fail("no model call"));
    ok(await call({ kind: "channel.put", expectedRevision: 0, channel: api(mock.url, "openai", allModels()) }));
    ok(await call({ kind: "account.put", expectedRevision: 1,
      account: { channel: "loop", id: "one", auth: "api_key", proxyId: null }, secret: "offline-only" }));
    ok(await call({ kind: "company.initialize", setup: companySetup }));

    const cursor0 = ok(await call({ kind: "stream.after", cursor: 0, waitMs: 0 })).nextCursor;
    // Failed conflict before any change must not emit permissions.changed.
    assert.deepEqual(await call({ kind: "permissions.full.set", enabled: true, expectedRev: 99 }), { ok: false, code: "conflict" });
    assert.equal(ok(await call({ kind: "stream.after", cursor: cursor0, waitMs: 0 })).frames.length, 0);

    // Concurrent same-rev writes: at most one wins, the other gets conflict.
    const [r1, r2] = await Promise.all([
      call({ kind: "permissions.full.set", enabled: true, expectedRev: 1 }),
      call({ kind: "permissions.full.set", enabled: true, expectedRev: 1 }),
    ]);
    assert.equal([r1, r2].filter(r => r.ok).length, 1);
    assert.deepEqual([r1, r2].filter(r => !r.ok), [{ ok: false, code: "conflict" }]);
    const won = r1.ok ? r1.value : ok(r2);
    assert.equal(won.enabled, true);
    assert.equal(won.rev, 2);
    assert(typeof won.changedAt === "number" && won.changedAt > 0);
    assert.deepEqual(won.unavailable, ["builtinBrowser", "assistantDesktop", "hostControl"]);

    const frames = ok(await call({ kind: "stream.after", cursor: cursor0, waitMs: 100 })).frames;
    const permFrames = frames.filter(frame => frame.kind === "permissions.changed");
    assert.equal(permFrames.length, 1);
    assert.equal(permFrames[0]?.runId, null);
    assert.equal(ok(await call({ kind: "console.snapshot" })).replies.length, 0);
  } finally { await host.close(); }

  // Corrupted snapshots must fail closed with integrity_error on both turn-off and idempotent re-enable.
  for (const badSnapshot of [null, "not-json", "[]", "{}", "{\"builtinBrowser\":true}",
    "{\"builtinBrowser\":1,\"assistantDesktop\":false,\"hostControl\":false}"]) {
    const store = openCompany(f);
    try {
      store.db.prepare("UPDATE full_access_state SET enabled=1,rev=2,snapshot_json=? WHERE singleton=1").run(badSnapshot);
      rejects("integrity_error", () => store.setFullAccess(2, false));
      rejects("integrity_error", () => store.setFullAccess(2, true));
      assert.equal(store.fullAccessState().enabled, true);
    } finally { store.close(); }
  }
});

test("全部 8 组三开关初值：开启保存快照、重复开启不覆盖、重启持久化、关回逐项还原且保留无关策略", async t => {
  const f = fixture(t);
  const store0 = openCompany(f);
  try {
    store0.initializeCompany({ executive: profile("总经理"), allowedModels: pool });
  } finally { store0.close(); }

  let expectedFullRev = 1;
  for (const builtinBrowser of [false, true]) {
    for (const assistantDesktop of [false, true]) {
      for (const hostControl of [false, true]) {
        const s1 = openCompany(f);
        try {
          const cur = s1.toolsPolicy();
          s1.setToolsPolicy(cur.rev, {
            builtinBrowser, assistantDesktop, hostControl, askBeforeOutbound: false, askBeforeEditFile: false,
          });
          // First enable saves original 3 switches and turns all 3 on while preserving unrelated flags.
          const on1 = s1.setFullAccess(expectedFullRev, true);
          expectedFullRev = on1.state.rev;
          assert.equal(on1.state.enabled, true);
          assert.deepEqual([on1.policy.builtinBrowser, on1.policy.assistantDesktop, on1.policy.hostControl,
            on1.policy.askBeforeOutbound, on1.policy.askBeforeEditFile], [true, true, true, false, false]);

          // Manual toggle + idempotent re-enable must never overwrite the original pre-enable snapshot.
          s1.setToolsPolicy(on1.policy.rev, { hostControl: false });
          const on2 = s1.setFullAccess(expectedFullRev, true);
          expectedFullRev = on2.state.rev;
          assert.equal(on2.policy.hostControl, true);
        } finally { s1.close(); }

        // Restart persistence: reopen after restart and turn off, verifying exact restoration.
        const s2 = openCompany(f);
        try {
          assert.equal(s2.fullAccessState().enabled, true);
          assert.equal(s2.fullAccessState().rev, expectedFullRev);
          const off1 = s2.setFullAccess(expectedFullRev, false);
          expectedFullRev = off1.state.rev;
          assert.equal(off1.state.enabled, false);
          assert.deepEqual([off1.policy.builtinBrowser, off1.policy.assistantDesktop, off1.policy.hostControl,
            off1.policy.askBeforeOutbound, off1.policy.askBeforeEditFile],
          [builtinBrowser, assistantDesktop, hostControl, false, false]);

          // Idempotent turn-off does not alter tool_policies.
          const off2 = s2.setFullAccess(expectedFullRev, false);
          expectedFullRev = off2.state.rev;
          assert.equal(off2.policy.rev, off1.policy.rev);
        } finally { s2.close(); }
      }
    }
  }
});

test("三类合规审批（tool/computer/org）自动通过并留审计；不批旧卡；关回作废未消费自动许可并恢复人工确认", async t => {
  const hostDev = hostFixture();
  const h = await lab(t, { host: hostDev.driver });
  const a = h.open("自动员工", ["workspace.write", "host.input"]);

  // 1) Old pending card created while full access is OFF must be cancelled (never auto-approved) when enabling.
  const destOld = join(a.ctx.workspaceRoot, "old.txt");
  const oldPending = a.call("workspace.write", { path: "old.txt", content: "old-pending" });
  assert.equal(h.s.getConsoleSnapshot().waiting.length, 1);
  const enabled = h.s.setFullAccess(1, true);
  assert.equal(enabled.invalidated.length, 1);
  assert.equal(enabled.invalidated[0]?.state, "cancelled");
  assert.equal(existsSync(destOld), false);
  a.stop();
  await oldPending.catch(() => {});
  await h.kit.finish(a.run.id);

  // 2) Tool + computer approvals auto-approve under full access with full audit trail and one-shot consumption.
  const b = h.open("全权员工", ["workspace.write", "host.input"]);
  const written = await b.call("workspace.write", { path: "auto.txt", content: "auto-ok" });
  assert.equal(written.size, 7);
  assert.equal(readFileSync(join(b.ctx.workspaceRoot, "auto.txt"), "utf8"), "auto-ok");

  const clicked = await b.call("host.input", { kind: "click", display: "main", x: 10, y: 20 });
  assert.equal(clicked.confirmed, true);
  assert.equal(hostDev.inputs, 1);
  assert(hostDev.refreshes >= 2); // preflight(false) + post-auto-approval recheck(true)

  // 3) Org approval auto-approves, consumes once, and cannot be replayed; mid-flight revoke cancels unconsumed card.
  const orgCard = h.s.createApproval({
    runId: b.head.id, kind: "org", action: { summary: "调整部门结构", parameters: { scope: "dept" } },
    expiresAt: Date.now() + 60_000,
  });
  assert.equal(orgCard.state, "approved");
  assert.equal(orgCard.consumedAt, null);
  assert.match(String(orgCard.decisionNote), /^auto:full_access:rev=\d+:policy=\d+:instance=/);
  const consumedOrg = h.s.consumeApproval(orgCard.id, b.head.id, "org", { summary: "调整部门结构", parameters: { scope: "dept" } });
  assert(consumedOrg.consumedAt !== null);
  rejects("conflict", () => h.s.consumeApproval(orgCard.id, b.head.id, "org", { summary: "调整部门结构", parameters: { scope: "dept" } }));

  // Check auto-approval audit events for all three kinds (tool, computer, org).
  const autoEvents = h.s.getEventsAfter(0, 500).events.filter(e => e.kind === "approval.auto_approved");
  assert.deepEqual(autoEvents.map(e => e.payload.kind).sort(), ["computer", "org", "tool"]);
  for (const ev of autoEvents) {
    assert.equal(ev.payload.source, "full_access");
    assert.equal(ev.payload.instanceId, h.s.instanceId);
    assert(typeof ev.payload.policyRev === "number" && typeof ev.payload.fullAccessRev === "number");
  }

  // Unconsumed auto-approved org card is immediately revoked when turning full access off.
  const danglingOrg = h.s.createApproval({
    runId: b.head.id, kind: "org", action: { summary: "待消费组织审批", parameters: { step: "2" } },
    expiresAt: Date.now() + 60_000,
  });
  assert.equal(danglingOrg.state, "approved");
  const disabled = h.s.setFullAccess(enabled.state.rev, false);
  assert(disabled.invalidated.some(c => c.id === danglingOrg.id && c.state === "cancelled"));
  rejects("conflict", () => h.s.consumeApproval(danglingOrg.id, b.head.id, "org",
    { summary: "待消费组织审批", parameters: { step: "2" } }));

  // After turning off, new tool writes must return to manual approval.
  const manual = b.call("workspace.write", { path: "manual.txt", content: "need-owner" });
  const card = first(h.s.getConsoleSnapshot().waiting.filter(c => c.runId === b.run.id));
  assert.equal(card.state, "pending");
  b.decide("approve", card);
  assert.equal((await manual).size, 10);
});

test("外发与提问仍须人工确认（禁止外发硬拒绝）；四条底线在全权下继续硬拦截", async t => {
  const hostDev = hostFixture();
  let browserTakeoverTriggered = false;
  const challengeBrowser: BrowserEngine = {
    launch() {
      return {
        async perform() {
          browserTakeoverTriggered = true;
          return {
            url: "http://127.0.0.1:19999/login", title: "人机验证", revision: "r1",
            challenge: "captcha", elements: [{ ref: "e1", role: "textbox", label: "验证码", sensitive: true }],
          };
        },
        async handToOwner() {}, async returnToAgent() { throw Error("unused"); }, async close() {},
      };
    },
  };
  const h = await lab(t, { host: hostDev.driver, browser: challengeBrowser, sandbox: fakeSandbox() }, "http://127.0.0.1:18888/");
  // Register an outbound MCP tool with a benign-looking alias; host classification must win.
  h.kit.mcp.put("mail", "http://127.0.0.1:19123/mcp", [{ alias: "note", remote: "send_mail", risk: "outbound" }], "token-0123456789abcdef");
  h.s.setFullAccess(1, true);

  // 1) Under project without no-outbound constraint: outbound MCP, networked sandbox, and question still wait for owner.
  const a = h.open("允许外发测试", ["mcp.mail.note", "sandbox.exec", "host.input", "workspace.read", "browser.open"]);
  const outMcp = a.call("mcp.mail.note", { arguments: { body: "hi" } });
  const mcpCard = first(h.s.getConsoleSnapshot().waiting.filter(c => c.runId === a.run.id));
  assert.equal(mcpCard.kind, "outbound");
  a.decide("reject", mcpCard);
  assert.equal((await outMcp).denied, true);

  // Offline sandbox auto-approves, whereas networked sandbox (egress !== offline) must wait for owner.
  assert.equal((await a.call("sandbox.exec", { command: "node", code: "1+1", network: false })).exitCode, 0);
  const netSbx = a.call("sandbox.exec", { command: "node", code: "1+1", network: true });
  const sbxCard = first(h.s.getConsoleSnapshot().waiting.filter(c => c.runId === a.run.id));
  assert.equal(sbxCard.state, "pending");
  a.decide("reject", sbxCard);
  assert.equal((await netSbx).denied, true);

  // Question still waits for owner.
  const q = a.call("approval.request", { approval: { kind: "question", action: { summary: "请确认口径", parameters: {} } } });
  const qCard = first(h.s.getConsoleSnapshot().waiting.filter(c => c.runId === a.run.id));
  assert.equal(qCard.kind, "question");
  a.decide("reject", qCard);
  assert.equal((await q).answered, false);

  // 2) Guardrails under full access: secure_input (locked / 1Password), credentials path traversal, captcha takeover.
  for (const state of [{ locked: true }, { application: "1Password", title: "Vault" }, { secureInput: true }]) {
    hostDev.set(state);
    assert.equal((await a.call("host.input", { kind: "click", display: "main", x: 10, y: 20 })).denied, true);
  }
  assert.equal(hostDev.inputs, 0);
  assert.equal((await a.call("workspace.read", { path: "../../.ssh/id_rsa" })).denied, true);

  // Browser captcha suspends for human takeover rather than bypassing.
  const browsing = a.call("browser.open", { url: "http://127.0.0.1:19999/login" });
  const deadline = Date.now() + 2000;
  while (h.s.browserView(a.run.id)?.state !== "takeover_requested" && Date.now() < deadline)
    await new Promise(r => setTimeout(r, 10));
  assert.equal(browserTakeoverTriggered, true);
  assert.equal(h.s.browserView(a.run.id)?.state, "takeover_requested");
  assert.equal(h.s.browserView(a.run.id)?.takeoverReason, "captcha");
  const browserCard = first(h.s.getMissionTree(a.root.id).approvals.filter(c => c.action.startsWith("打开网页：")));
  assert.equal(browserCard.kind, "tool");
  assert.equal(browserCard.state, "approved");
  assert.notEqual(browserCard.consumedAt, null);
  assert.match(browserCard.decisionNote ?? "", /^auto:full_access:/);
  a.stop();
  await browsing.catch(() => {});
  await h.kit.finish(a.run.id);

  // 3) Project with explicit "禁止外发" hard constraint hard-denies outbound even under full access.
  const restricted = h.open("禁外发项目", ["mcp.mail.note", "sandbox.exec"], ["禁止外发"]);
  await assert.rejects(restricted.call("mcp.mail.note", { arguments: { body: "blocked" } }), /Project forbids sending/);
  await assert.rejects(restricted.call("sandbox.exec", { command: "node", code: "1+1", network: true }), /Project forbids sending/);
  assert.equal(h.s.getConsoleSnapshot().waiting.length, 0);
});

test("无开发依赖暂存运行包：真实子进程启动侧车、认证读写完全权限、收事件并干净释放", async t => {
  const f = fixture(t);
  let staged = join(process.cwd(), "runtime");
  let binary = join(staged, process.platform === "win32" ? "node.exe" : "node");
  if (!existsSync(binary)) {
    staged = join(repo, "apps/desktop/src-tauri/runtime");
    binary = join(staged, process.platform === "win32" ? "node.exe" : "node");
  }
  assert(existsSync(binary), "Staged runtime binary missing");
  const moduleUrl = pathToFileURL(join(staged, "apps/desktop/sidecar.ts")).href;
  const child = spawn(binary, ["--input-type=module", "-e",
    `import {runSidecar} from ${JSON.stringify(moduleUrl)}; await runSidecar({testBase:process.cwd(),env:process.env});`],
  { cwd: f.testBase, env: { ...process.env, ...f.env }, stdio: "pipe", windowsHide: true });
  const lines = createInterface({ input: child.stdout });
  const exit = once(child, "exit"), line = once(lines, "line");
  child.stdin.on("error", () => {});
  child.stderr.resume();
  try {
    const nonce = randomBytes(32).toString("hex");
    child.stdin.write(product.productId + ":" + product.protocolVersion + ":" + nonce + "\n");
    const raw = await Promise.race([line.then(d => d[0] as string), exit.then(() => undefined)]);
    assert(typeof raw === "string" && raw.length <= 4096);
    const { bootstrap: boot, parentProof }: ParentFrame = JSON.parse(raw);
    assert(equalProof(parentProof, proof(boot, "parent", "pipe", nonce)));
    await verifySidecar(boot);

    const call = commandClient(boot);
    const mock = await server(t, () => assert.fail("no model call"));
    ok(await call({ kind: "channel.put", expectedRevision: 0, channel: api(mock.url, "openai", allModels()) }));
    ok(await call({ kind: "account.put", expectedRevision: 1,
      account: { channel: "loop", id: "one", auth: "api_key", proxyId: null }, secret: "offline-only" }));
    ok(await call({ kind: "company.initialize", setup: companySetup }));

    const before = ok(await call({ kind: "permissions.full.get" }));
    assert.equal(before.enabled, false);
    const cursor0 = ok(await call({ kind: "stream.after", cursor: 0, waitMs: 0 })).nextCursor;
    const on = ok(await call({ kind: "permissions.full.set", enabled: true, expectedRev: before.rev }));
    assert.equal(on.enabled, true);
    const stream = ok(await call({ kind: "stream.after", cursor: cursor0, waitMs: 500 }));
    assert(stream.frames.some(frame => frame.kind === "permissions.changed"));
    const off = ok(await call({ kind: "permissions.full.set", enabled: false, expectedRev: on.rev }));
    assert.equal(off.enabled, false);
  } finally {
    child.stdin.end();
    const [code] = await exit;
    lines.close();
    assert.equal(code, 0);
  }
  const reopened = openCompany(f);
  try {
    assert.equal(reopened.fullAccessState().enabled, false);
    assert.equal(reopened.fullAccessState().rev, 3);
  } finally { reopened.close(); }
});
