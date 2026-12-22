import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import net from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { openCompanyWithWriter } from "@pios/company";
import { acquireWriter, commandClient, runtimeFiles, toolFiles } from "@pios/platform";
import { allowedTools, createRuntime } from "@pios/runtime";
import { createPiWorkspaceConfig } from "../packages/pi-adapter/src/index.ts";
import { createToolKit } from "../packages/tools/src/index.ts";
import { createChatApprovals } from "../apps/desktop/chat-approvals.ts";
import { createChatTools } from "../apps/desktop/chat-tools.ts";
import { createGateway, type ActiveAttempt } from "../apps/desktop/gateway.ts";
import { startHost } from "../apps/desktop/host.ts";
import { createLearning } from "../apps/desktop/learning.ts";
import { createMissionWorkspaces } from "../apps/desktop/mission-workspaces.ts";
import { definitions, installedTools } from "../apps/desktop/tool-definitions.ts";
import { createWorkerWorktrees } from "../apps/desktop/worker-worktree.ts";
import { first, profile } from "./company-support.ts";
import { api, array, callTool, chatReply, configure, model, obj, ok, selection, server } from "./runtime-support.ts";
import { setup } from "./scenario.ts";
import { fixture } from "./support.ts";
import { poll } from "./tools-support.ts";

function git(cwd: string, args: readonly string[]): string {
  return execFileSync("git", [...args], {
    cwd, encoding: "utf8",
    env: {
      PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: cwd,
      GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0",
    },
  });
}

function initRepo(dir: string): string {
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "src", "index.ts"), "export const ok = 1;\n");
  git(dir, ["init"]);
  git(dir, ["config", "user.name", "Tester"]);
  git(dir, ["config", "user.email", "tester@example.invalid"]);
  git(dir, ["add", "."]);
  git(dir, ["commit", "-m", "init"]);
  return dir;
}

function closeMockMailSession(sock: net.Socket, reply: string) {
  // A client may close after delivery is acknowledged, before it reads the goodbye.
  sock.once("error", (error: NodeJS.ErrnoException) => { if (error.code !== "ECONNRESET") throw error; });
  sock.end(reply);
}

async function startMockImapServer(t: test.TestContext, expectedUser: string, expectedPass: string) {
  const cnSubject = `=?UTF-8?B?${Buffer.from("项目周报提醒", "utf8").toString("base64")}?=`;
  const cnBody = Buffer.from("你好派司，请整理本周开发进度。", "utf8").toString("base64");
  const rawMail = [
    "From: boss@example.invalid",
    "To: assistant@example.invalid",
    `Subject: ${cnSubject}`,
    "Date: Mon, 21 Dec 2026 09:00:00 +0800",
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    cnBody,
  ].join("\r\n");
  const headerOnly = rawMail.split("\r\n\r\n")[0]! + "\r\n\r\n";

  const srv = net.createServer(sock => {
    sock.write("* OK Mock IMAP Ready\r\n");
    let buf = "";
    sock.on("data", chunk => {
      buf += chunk.toString("utf8");
      for (;;) {
        const idx = buf.indexOf("\r\n");
        if (idx < 0) break;
        const line = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        const space = line.indexOf(" ");
        if (space < 0) continue;
        const tag = line.slice(0, space);
        const cmd = line.slice(space + 1);
        if (/^LOGIN\s+/i.test(cmd)) {
          if (cmd.includes(expectedUser) && cmd.includes(expectedPass)) sock.write(`${tag} OK LOGIN completed\r\n`);
          else sock.write(`${tag} NO invalid credentials\r\n`);
        } else if (/^SELECT\s+/i.test(cmd)) {
          sock.write(`* 1 EXISTS\r\n${tag} OK [READ-WRITE] SELECT completed\r\n`);
        } else if (/^UID SEARCH\b/i.test(cmd)) {
          sock.write(`* SEARCH 101\r\n${tag} OK SEARCH completed\r\n`);
        } else if (/^UID FETCH\s+101\b.*HEADER\.FIELDS/i.test(cmd)) {
          const hBytes = Buffer.byteLength(headerOnly, "utf8");
          sock.write(`* 1 FETCH (UID 101 FLAGS () RFC822.SIZE ${Buffer.byteLength(rawMail)} BODY[HEADER.FIELDS (FROM SUBJECT DATE)] {${hBytes}}\r\n${headerOnly})\r\n${tag} OK FETCH completed\r\n`);
        } else if (/^UID FETCH\s+101\b/i.test(cmd)) {
          const mBytes = Buffer.byteLength(rawMail, "utf8");
          sock.write(`* 1 FETCH (UID 101 FLAGS () BODY[] {${mBytes}}\r\n${rawMail})\r\n${tag} OK FETCH completed\r\n`);
        } else if (/^LOGOUT\b/i.test(cmd)) {
          closeMockMailSession(sock, `* BYE logging out\r\n${tag} OK LOGOUT completed\r\n`);
        } else {
          sock.write(`${tag} BAD unsupported\r\n`);
        }
      }
    });
  });
  await new Promise<void>(resolve => srv.listen(0, "127.0.0.1", () => resolve()));
  t.after(() => new Promise<void>(resolve => srv.close(() => resolve())));
  const addr = srv.address();
  assert(addr && typeof addr === "object");
  return { port: addr.port };
}

async function startMockSmtpServer(t: test.TestContext, expectedUser: string, expectedPass: string) {
  const received: Array<{ from: string; to: string; data: string }> = [];
  const srv = net.createServer(sock => {
    sock.write("220 mock.smtp.local ESMTP\r\n");
    let buf = "";
    let state: "cmd" | "auth_user" | "auth_pass" | "data" = "cmd";
    let authUser = "";
    let current = { from: "", to: "", data: "" };
    sock.on("data", chunk => {
      buf += chunk.toString("utf8");
      for (;;) {
        if (state === "data") {
          const endIdx = buf.indexOf("\r\n.\r\n");
          if (endIdx < 0) break;
          current.data = buf.slice(0, endIdx);
          buf = buf.slice(endIdx + 5);
          received.push({ ...current });
          state = "cmd";
          sock.write("250 2.0.0 queued\r\n");
          continue;
        }
        const idx = buf.indexOf("\r\n");
        if (idx < 0) break;
        const line = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        if (state === "auth_user") {
          authUser = Buffer.from(line, "base64").toString("utf8");
          state = "auth_pass";
          sock.write("334 UGFzc3dvcmQ6\r\n");
        } else if (state === "auth_pass") {
          const pass = Buffer.from(line, "base64").toString("utf8");
          state = "cmd";
          if (authUser === expectedUser && pass === expectedPass) sock.write("235 2.7.0 Authentication successful\r\n");
          else sock.write("535 5.7.8 Auth failed\r\n");
        } else if (/^EHLO\b/i.test(line)) {
          sock.write("250-mock.smtp.local\r\n250 AUTH LOGIN\r\n");
        } else if (/^AUTH LOGIN\b/i.test(line)) {
          state = "auth_user";
          sock.write("334 VXNlcm5hbWU6\r\n");
        } else if (/^MAIL FROM:/i.test(line)) {
          current = { from: line.slice(10).trim(), to: "", data: "" };
          sock.write("250 OK\r\n");
        } else if (/^RCPT TO:/i.test(line)) {
          current.to = line.slice(8).trim();
          sock.write("250 OK\r\n");
        } else if (/^DATA$/i.test(line)) {
          state = "data";
          sock.write("354 End data with <CR><LF>.<CR><LF>\r\n");
        } else if (/^QUIT$/i.test(line)) {
          closeMockMailSession(sock, "221 Bye\r\n");
        } else {
          sock.write("250 OK\r\n");
        }
      }
    });
  });
  await new Promise<void>(resolve => srv.listen(0, "127.0.0.1", () => resolve()));
  t.after(() => new Promise<void>(resolve => srv.close(() => resolve())));
  const addr = srv.address();
  assert(addr && typeof addr === "object");
  return { port: addr.port, received };
}

test("默认总目录按项目自动建独立子文件夹，并支持完全权限下按项目直连外部 Git 仓 worktree", async t => {
  const f = fixture(t);
  const writer = acquireWriter(f);
  const s = openCompanyWithWriter(writer, f);
  t.after(() => s.close());

  const piWorkspace = createPiWorkspaceConfig(writer);
  const missionWorkspaces = createMissionWorkspaces(writer.root, piWorkspace);
  const worktrees = createWorkerWorktrees(writer.root, piWorkspace, missionWorkspaces);

  // 1) Default hub (non-git) auto-creates distinct subfolders per mission and lists them in get()
  const hubDir = piWorkspace.resolvedDir();
  assert.equal(piWorkspace.get().isGitRepo, false);
  const m1 = missionWorkspaces.bindForMission("mission_aaa111" as never, "贪吃蛇网页", null, false);
  const m2 = missionWorkspaces.bindForMission("mission_bbb222" as never, "数据分析脚本", null, false);
  assert.equal(m1.autoCreated, true);
  assert.equal(m2.autoCreated, true);
  assert.notEqual(m1.projectDir, m2.projectDir);
  assert.ok(m1.projectDir.startsWith(hubDir) && existsSync(m1.projectDir));
  assert.ok(m2.projectDir.startsWith(hubDir) && existsSync(m2.projectDir));

  const view = piWorkspace.get();
  assert.equal(view.isGitRepo, false);
  assert.ok((view.projects ?? []).length >= 2);
  assert.ok(view.projects?.some(p => p.path === m1.projectDir));
  assert.ok(view.projects?.some(p => p.path === m2.projectDir));

  // 2) Explicit external repo rejected without fullAccess, allowed with fullAccess & gets worktree without changing global dir
  const extRepo = initRepo(join(f.testBase, "external-repo"));
  assert.throws(() => missionWorkspaces.validateRequested(extRepo, false));
  const validated = missionWorkspaces.validateRequested(extRepo, true);
  assert.equal(validated, extRepo);

  const runtime = createRuntime(s.instanceId, runtimeFiles(writer));
  const mock = await server(t, () => assert.fail("No HTTP expected"));
  await configure(runtime, api(mock.url, "openai", [model("chat"), model("lead"), model("write")]));
  s.initializeCompany(setup);
  s.setFullAccess(s.fullAccessState().rev, true);

  const msg = s.submitMessage({ clientId: "m-ext", content: "修改外部仓库" });
  const chat = s.startRun({ kind: "chat", messageId: msg.id });
  const root = s.openMission(chat.id, {
    title: "外部仓升级", goal: "升级 external-repo", hardConstraints: [],
    acceptance: [{ id: "c1", requirement: "完成改动", check: "查看 diff" }],
    assignments: [{
      department: { name: "工程组", kind: "standing", charter: "代码开发", head: profile("组长", selection({ model: "lead" })) },
      task: { title: "执行", instructions: "改文件", criteriaIds: ["c1"] },
    }],
  });
  missionWorkspaces.bindForMission(root.id, root.title, extRepo, true);

  const parentTask = first(s.getMissionTree(root.id).tasks);
  const headRun = s.startRun({ kind: "task", taskId: parentTask.id, expectedRev: 1, expectedEpoch: 1 });
  const childTask = first(s.staffAndAssign(headRun.id, [{
    task: { title: "修改 index.ts", instructions: "修改", criteriaIds: ["c1"] },
    hire: { ...profile("专员", selection({ model: "write" })), toolCaps: ["pi.read", "pi.edit", "pi.write", "pi.bash"] },
  }]));
  const workerRun = s.startRun({ kind: "task", taskId: childTask.id, expectedRev: 1, expectedEpoch: 1 });
  const workerRole = s.getRoleVersion(workerRun.roleVersionId);

  const wt = worktrees.prepareForRun(workerRun, workerRole);
  assert.ok(wt, "External repo bound at mission level must automatically spawn an isolated Git worktree");
  assert.equal(wt.repoRoot, extRepo);
  assert.notEqual(wt.worktreePath, extRepo);
});

test("完全权限下小组成员真正放开本机非受保护目录读写与 Shell，同时严守敏感凭据与运行数据红线", async t => {
  const f = fixture(t);
  const writer = acquireWriter(f);
  const s = openCompanyWithWriter(writer, f);
  t.after(() => s.close());

  const outsideDir = join(f.testBase, "user-outside-folder");
  mkdirSync(outsideDir, { recursive: true });
  const outsideFile = join(outsideDir, "note.txt");
  writeFileSync(outsideFile, "hello-outside\n");
  writeFileSync(join(outsideDir, ".env"), "SECRET=never\n");

  const runtime = createRuntime(s.instanceId, runtimeFiles(writer));
  const mock = await server(t, () => assert.fail("No HTTP expected"));
  await configure(runtime, api(mock.url, "openai", [model("chat"), model("lead"), model("write")]));
  s.initializeCompany(setup);

  const kit = createToolKit(toolFiles(writer), s, {});
  const piWorkspace = createPiWorkspaceConfig(writer);
  const missionWorkspaces = createMissionWorkspaces(writer.root, piWorkspace);
  const approvals = createChatApprovals(s, () => {});
  const learning = createLearning(s);
  const chatTools = createChatTools(
    writer.root, s, piWorkspace, approvals, learning, {}, kit.imports, undefined,
    ctx => missionWorkspaces.dirForMission(ctx.missionId) ?? (s.fullAccessState().enabled ? piWorkspace.resolvedDir() : ctx.workspaceRoot),
  );
  t.after(async () => { await chatTools.close(); });

  const msg = s.submitMessage({ clientId: "fa-staff", content: "处理本机文件" });
  const chat = s.startRun({ kind: "chat", messageId: msg.id });
  const root = s.openMission(chat.id, {
    title: "本机整理", goal: "读写外部普通文件夹", hardConstraints: [],
    acceptance: [{ id: "c1", requirement: "完成读写", check: "检查内容" }],
    assignments: [{
      department: { name: "执行组", kind: "standing", charter: "自动化", head: profile("组长", selection({ model: "lead" })) },
      task: { title: "整理", instructions: "整理文件", criteriaIds: ["c1"] },
    }],
  });
  const parentTask = first(s.getMissionTree(root.id).tasks);
  const headRun = s.startRun({ kind: "task", taskId: parentTask.id, expectedRev: 1, expectedEpoch: 1 });
  const childTask = first(s.staffAndAssign(headRun.id, [{
    task: { title: "文件读写", instructions: "处理文件", criteriaIds: ["c1"] },
    hire: { ...profile("自动专员", selection({ model: "write" })), toolCaps: ["pi.read", "pi.write", "pi.bash"] },
  }]));

  // Enable fullAccess: specialist reads & writes outsideDir with zero manual approvals, but still blocked on .env & runtime DB
  s.setFullAccess(s.fullAccessState().rev, true);
  const workerRun = s.startRun({ kind: "task", taskId: childTask.id, expectedRev: 1, expectedEpoch: 1 });
  const workerRole = s.getRoleVersion(workerRun.roleVersionId);
  const workerTools = installedTools([...kit.catalog(), ...chatTools.specialistHostTools]);
  const workerNames = allowedTools(workerRole, workerRun.target, [...workerTools.keys()]);
  const workerActive: ActiveAttempt = { run: workerRun, controller: new AbortController(), pending: new Set(), ended: Promise.resolve() };
  const session = runtime.createRunSession({
    run: workerRun, role: workerRole, companyId: s.getCompany().id, tools: workerNames,
    oneShot: false, ephemeral: false, abortSignal: workerActive.controller.signal,
    assertLive() { assert.equal(s.getRun(workerRun.id).state, "running"); },
  });
  kit.attach(session.context, session.fixedEgress());
  const gw = createGateway(s, runtime, workerActive, new Map(), definitions(workerNames, workerTools), workerTools, undefined, chatTools);
  try {
    const readRes = obj((await gw.invoke(session.context, "pi.read", { path: outsideFile })).value);
    assert.match(String(readRes.text ?? ""), /hello-outside/);

    const createdPath = join(outsideDir, "by-specialist.txt");
    await gw.invoke(session.context, "pi.write", { path: createdPath, content: "specialist-full-access-ok\n" });
    assert.equal(readFileSync(createdPath, "utf8"), "specialist-full-access-ok\n");

    const bashRes = obj((await gw.invoke(session.context, "pi.bash", { command: `cat "${createdPath}"` })).value);
    assert.match(String(bashRes.text ?? ""), /specialist-full-access-ok/);

    // Hard red lines MUST still deny even for fullAccess specialist, and return structured denial without freezing mission
    const envDeny = obj((await gw.invoke(session.context, "pi.read", { path: join(outsideDir, ".env") })).value);
    assert.equal(envDeny.ok, false);
    assert.equal(envDeny.denied, true);
    const dbDeny = obj((await gw.invoke(session.context, "pi.read", { path: join(writer.root, "pios-company.sqlite") })).value);
    assert.equal(dbDeny.ok, false);
    assert.equal(dbDeny.denied, true);
    const sshDeny = obj((await gw.invoke(session.context, "pi.bash", { command: "cat ~/.ssh/id_rsa" })).value);
    assert.equal(sshDeny.ok, false);
    assert.equal(sshDeny.denied, true);
    assert.equal(workerActive.pending.size, 0);
  } finally {
    await kit.finish(workerRun.id);
    session.abort();
  }
});

test("派司专属加密密码箱与独立工作邮箱：密文隔离、免打扰收读信、完全权限下发信仍强制确认", async t => {
  const f = fixture(t);
  const imap = await startMockImapServer(t, "assistant@example.invalid", "super-secret-mail-token");
  const smtp = await startMockSmtpServer(t, "assistant@example.invalid", "super-secret-mail-token");

  let mode: "inspect" | "send-deny" | "send-approve" = "inspect";
  let turnIdx = 0;
  const replies: Record<string, unknown>[] = [];
  const mock = await server(t, (body, res) => {
    turnIdx += 1;
    const msgs = array(body.messages).map(obj);
    const results = msgs.filter(m => m.role === "tool").map(m => obj(JSON.parse(String(m.content ?? "{}"))));
    if (mode === "inspect") {
      if (turnIdx === 1) { callTool(res, "pi.vault.list", {}, "v1"); return; }
      if (turnIdx === 2) { callTool(res, "pi.mail.list", { limit: 5 }, "v2"); return; }
      if (turnIdx === 3) { callTool(res, "pi.mail.read", { uid: 101 }, "v3"); return; }
      replies.push(...results);
      chatReply(res, "已自动查收工作邮件");
      return;
    }
    if (turnIdx === 1) {
      callTool(res, "pi.mail.send", {
        to: "partner@example.invalid",
        subject: "进度同步",
        text: "本周任务已全部完成。",
      }, "s1");
      return;
    }
    replies.push(...results);
    chatReply(res, mode === "send-deny" ? "已取消外发" : "邮件已发送");
  });

  const host = await startHost(f);
  t.after(async () => { await host.close(); });
  const call = commandClient(host.bootstrap);

  const ch = ok(await call({ kind: "channel.put", channel: api(mock.url), expectedRevision: 0 }));
  ok(await call({
    kind: "account.put", expectedRevision: ch.revision,
    account: { channel: "loop", id: "main", auth: "api_key", proxyId: null }, secret: "offline-key",
  }));
  ok(await call({ kind: "company.initialize", setup: { executive: profile("派司", selection()), allowedModels: [{ provider: "loop", model: "chat" }] } }));

  // Turn ON fullAccess before testing mail!
  const fa = ok(await call({ kind: "permissions.full.get" }));
  ok(await call({ kind: "permissions.full.set", expectedRev: fa.rev, enabled: true }));

  // Save dedicated mailbox into encrypted vault
  const saved = ok(await call({
    kind: "vault.put",
    entry: {
      label: "派司工作邮箱",
      kind: "mailbox",
      email: "assistant@example.invalid",
      username: "assistant@example.invalid",
      imapHost: "127.0.0.1",
      imapPort: imap.port,
      imapTls: false,
      smtpHost: "127.0.0.1",
      smtpPort: smtp.port,
      smtpTls: false,
      secret: "super-secret-mail-token",
      notes: "专用于接收项目通知",
    },
  }));
  assert.equal(saved.hasSecret, true);

  // Plaintext secret MUST NOT appear in assistant-vault.json
  const dataDir = f.env.PIOS_DATA_DIR!;
  const rawMeta = readFileSync(join(dataDir, "assistant-vault.json"), "utf8");
  assert.ok(!rawMeta.includes("super-secret-mail-token"), "Secret must never be stored in plaintext metadata");
  assert.ok(existsSync(join(dataDir, "assistant-vault-secrets.enc")), "Encrypted SecretBox file must exist");

  // Test IMAP connectivity via IPC
  const tested = ok(await call({ kind: "vault.test", id: saved.id }));
  assert.equal(tested.lastTestOk, true);

  // 1) Read-only vault list + inbox list + read message execute automatically with ZERO approvals
  mode = "inspect"; turnIdx = 0; replies.length = 0;
  const m1 = ok(await call({ kind: "message.submit", message: { clientId: "mail-1", content: "看看邮箱里有什么新邮件" } }));
  const r1 = await poll(async () => ok(await call({ kind: "message.result", messageId: m1.id })).outputs[0]);
  assert.equal(r1.text, "已自动查收工作邮件");
  assert.equal(ok(await call({ kind: "chat.approvals.list" })).length, 0);
  assert.ok(!JSON.stringify(replies).includes("super-secret-mail-token"), "Secret must never leak into tool replies");
  const listReply = replies[1]!;
  const msgs = array(listReply.messages).map(obj);
  assert.equal(msgs[0]?.subject, "项目周报提醒");
  const readReply = replies[2]!;
  assert.match(String(readReply.body ?? ""), /你好派司，请整理本周开发进度/);
  assert.match(String(readReply.untrustedNotice ?? ""), /外部发件人/);

  // 2) Outbound pi.mail.send MUST still require owner confirmation EVEN WITH fullAccess=true!
  mode = "send-deny"; turnIdx = 0; replies.length = 0;
  const m2 = ok(await call({ kind: "message.submit", message: { clientId: "mail-2", content: "发一封进度邮件" } }));
  const pendingDeny = await poll(async () => ok(await call({ kind: "chat.approvals.list" })).find(c => c.state === "pending" && c.tool === "pi.mail.send"));
  ok(await call({ kind: "chat.approval.respond", id: pendingDeny.id, decision: "denied" }));
  const r2 = await poll(async () => ok(await call({ kind: "message.result", messageId: m2.id })).outputs[0]);
  assert.equal(r2.text, "已取消外发");
  assert.equal(smtp.received.length, 0);

  // 3) Approving pi.mail.send delivers the email through local SMTP
  mode = "send-approve"; turnIdx = 0; replies.length = 0;
  const m3 = ok(await call({ kind: "message.submit", message: { clientId: "mail-3", content: "确认发送进度邮件" } }));
  const pendingOk = await poll(async () => ok(await call({ kind: "chat.approvals.list" })).find(c => c.state === "pending" && c.tool === "pi.mail.send"));
  ok(await call({ kind: "chat.approval.respond", id: pendingOk.id, decision: "approved" }));
  const r3 = await poll(async () => ok(await call({ kind: "message.result", messageId: m3.id })).outputs[0]);
  assert.equal(r3.text, "邮件已发送");
  assert.equal(smtp.received.length, 1);
  assert.match(smtp.received[0]!.to, /partner@example\.invalid/);
  assert.match(smtp.received[0]!.data, /Content-Type: text\/plain; charset=UTF-8/);

  // 4) Remove cleans up metadata & vault list
  ok(await call({ kind: "vault.remove", id: saved.id }));
  assert.equal(ok(await call({ kind: "vault.list" })).length, 0);
});

test("前端 WorkspaceDirCard 项目目录列表与 AssistantVaultSection 渲染（无原生 select）", async t => {
  const consoleRoot = fileURLToPath(new URL("../apps/console", import.meta.url));
  const virtualId = "/@step2-ui-harness.tsx";
  const harnessSource = `
    import { createElement } from "react";
    import { renderToStaticMarkup } from "react-dom/server";
    import { WorkspaceDirCard } from "/src/components/WorkspaceDirCard.tsx";
    import { AssistantVaultSection } from "/src/components/AssistantVaultSection.tsx";
    export const renderWorkspace = (props) => renderToStaticMarkup(createElement(WorkspaceDirCard, props));
    export const renderVault = (props) => renderToStaticMarkup(createElement(AssistantVaultSection, props));
  `;
  const vite = await createServer({
    root: consoleRoot,
    configFile: false,
    logLevel: "error",
    server: { middlewareMode: true, hmr: false, ws: false },
    appType: "custom",
    optimizeDeps: { noDiscovery: true },
    plugins: [{
      name: "step2-ui-harness",
      resolveId(id) { return id === virtualId ? virtualId : null; },
      load(id) { return id === virtualId ? harnessSource : null; },
    }],
  });
  t.after(async () => { await vite.close(); });

  const mod = (await vite.ssrLoadModule(virtualId)) as {
    renderWorkspace: (props: Record<string, unknown>) => string;
    renderVault: (props: Record<string, unknown>) => string;
  };
  const wsHtml = mod.renderWorkspace({
    workspaceDir: {
      path: "/Users/demo/PiOS",
      defaultPath: "/Users/demo/PiOS",
      isCustom: false,
      isGitRepo: false,
      agentsFiles: [],
      projects: [
        { name: "贪吃蛇网页-a1b2c3", path: "/Users/demo/PiOS/贪吃蛇网页-a1b2c3", isGitRepo: false, agentsFiles: [], updatedAt: 1000 },
        { name: "pios", path: "/Users/demo/PiOS/pios", isGitRepo: true, agentsFiles: ["AGENTS.md"], updatedAt: 2000 },
      ],
    },
    busy: false,
    onRefresh: async () => null,
    onSave: async () => ({ ok: false, message: "" }),
  });
  assert.match(wsHtml, /默认总文件夹/);
  assert.match(wsHtml, /贪吃蛇网页-a1b2c3/);
  assert.match(wsHtml, /pios · Git/);
  assert.doesNotMatch(wsHtml, /<select\b/i);

  const vaultHtml = mod.renderVault({
    phase3: {
      vaultEntries: [{
        id: "vault_1", label: "派司工作邮箱", kind: "mailbox", email: "bot@example.com", service: null,
        username: "bot@example.com", endpoint: null, imapHost: "imap.qq.com", imapPort: 993, imapTls: true,
        smtpHost: "smtp.qq.com", smtpPort: 465, smtpTls: true, proxyId: null, notes: "收项目邮件",
        hasSecret: true, createdAt: 1, updatedAt: 1, lastTestedAt: 2, lastTestOk: true, lastError: null,
      }],
      vaultBusyKey: null,
      refreshVaultEntries: async () => [],
      saveVaultEntry: async () => ({ ok: false, message: "" }),
      removeVaultEntry: async () => false,
      testVaultEntry: async () => ({ ok: false, message: "" }),
    },
  });
  assert.match(vaultHtml, /派司专属加密密码箱/);
  assert.match(vaultHtml, /bot@example\.com/);
  assert.match(vaultHtml, /已加密托管/);
  assert.match(vaultHtml, /连接正常/);
  assert.doesNotMatch(vaultHtml, /<select\b/i);
});
