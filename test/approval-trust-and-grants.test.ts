import assert from "node:assert/strict";
import { test } from "node:test";
import { isPiAdminCommandName, isToolsAdminCommandName, type ApprovalId, type MissionId } from "@pios/contracts";
import { classifyChatTrustCategory as chatCat, classifyMissionToolTrustCategory as taskCat,
  createApprovalTrustStore, isHighRiskShellCommand, riskyOriginal } from "../apps/desktop/approval-trust.ts";
import { createChatApprovals } from "../apps/desktop/chat-approvals.ts";
import { binding, chat, harness } from "./company-support.ts";
import { callTool, chatReply, ok } from "./runtime-support.ts";
import { artifact } from "./scenario.ts";
import { connected, lab, poll } from "./tools-support.ts";

test("信任仅限明确白名单，检查原始输入和跨平台高危操作", () => {
  for (const tool of ["pi.write", "pi.edit", "pi.patch"]) {
    assert.equal(chatCat(tool, {}), "workspace_edit");
    assert.equal(taskCat(tool, "tool", {}), "workspace_edit");
    assert.equal(chatCat(tool, {}, true), null);
    assert.equal(taskCat(tool, "tool", {}, true), null);
  }
  for (const tool of ["pi.mail.send", "pi.host.input", "pi.peer.ask", "pi.app.restart", "pi.memory_forget", "pi.desktop.open",
    "pi.runtime.install", "host.input", "desktop.start", "unknown"]) {
    assert.equal(chatCat(tool, {}), null);
    assert.equal(taskCat(tool, "tool", {}), null);
  }
  for (const command of ["rm -rf /tmp/x", "rm -fr *", "git push origin main", "git reset --hard", "git clean -fd",
    "sudo ls", "su root", "mkfs.ext4", "dd if=x", "shutdown", "reboot", "halt", "kill -9 1", "killall test", "pkill foo",
    "chmod -R 700 .", "chown -R user .", "npm publish", "gh release", "gh pr merge", "curl https://example.invalid",
    "wget x", "ssh server", "scp file server:", "rsync a b", "osascript", "security find", "launchctl", "diskutil",
    "reg delete", "Remove-Item -Recurse x"]) {
    for (const k of ["command", "cmd", "input", "summary"]) assert(isHighRiskShellCommand({ [k]: command }), command);
    assert.equal(chatCat("pi.bash", { command }), null);
    assert.equal(taskCat("pi.terminal", "tool", { command }), null);
    assert(riskyOriginal("pi.terminal", { input: " ".repeat(300) + command }));
  }
  for (const tool of ["pi.bash", "pi.terminal"]) assert.equal(chatCat(tool, { command: "npm test" }), "workspace_shell");
  assert.equal(chatCat("pi.browser.act", {}), "browser_action");
  assert.equal(chatCat("pi.app.manage", {}), "app_manage");
  assert.equal(chatCat("pi.mcp.call", { toolName: "read" }), "mcp_call");
  for (const toolName of ["send_mail", "deleteAll", "remove", "publish", "PAY", "transfer", "drop", "destroy", "post"]) {
    assert.equal(chatCat("pi.mcp.call", { toolName }), null);
  }
  for (const kind of ["computer", "outbound", "question", "org"]) assert.equal(taskCat("workspace.write", kind, {}), null);
  assert.equal(taskCat("browser.type", "tool", {}), "browser_action");
  assert.equal(taskCat("sandbox.exec", "tool", { egress: "offline" }), "workspace_shell");
  assert.equal(taskCat("sandbox.exec", "tool", { egress: "proxy" }), null);
  for (const name of ["chat.approval.grants.list", "chat.approval.grants.clear", "chat__approval__grants__clear", "ＣＨＡＴ．ＡＰＰＲＯＶＡＬ．ＧＲＡＮＴＳ．ＬＩＳＴ"]) {
    assert(isPiAdminCommandName(name)); assert(isToolsAdminCommandName(name));
  }
});

test("会话放行仅解挂同类安全卡，不解挂强制确认、高风险或另一类；撤回及换策略立即生效", async t => {
  const { store } = harness(t), run = chat(store, "会话授权"), service = createChatApprovals(store, () => {});
  const signal = new AbortController().signal;
  const ask = (command: string, tool = "pi.bash", forceConfirm = false) => service.gate({ run, signal, tool, summary: command,
    parameters: { command }, forceConfirm });
  const first = ask("npm test"), id = service.list()[0]!.id, second = ask("npm run typecheck");
  const forced = ask("npm test", "pi.bash", true), risk = ask("rm -rf tmp"), other = ask("write", "pi.write");
  service.respond(id, "approved", undefined, "session");
  assert((await first).approved && (await second).approved);
  assert.deepEqual(await ask("git status"), { approved: true, auto: true });
  assert.equal(service.list().filter(c => c.state === "pending").length, 3);
  const high = ask("git push");
  assert.equal(service.list()[0]!.trustCategory, undefined);
  assert.equal(service.clearGrants({ scope: "session" }).grants.length, 0);
  const next = ask("npm test");
  assert.equal(service.list()[0]!.state, "pending");
  service.respond(service.list()[0]!.id, "approved", undefined, "session");
  await next;
  store.setToolsPolicy(store.toolsPolicy().rev, { askBeforeEditFile: true });
  assert.equal(service.listGrants().grants.length, 0);
  const again = ask("npm test");
  service.clearAll();
  for (const denied of [forced, risk, other, high, again]) assert(!(await denied).approved);
});

test("项目代次、策略版本、定向清除、过期与重启隔离", () => {
  const s = createApprovalTrustStore(), a = "a" as MissionId, b = "b" as MissionId, id = "card" as ApprovalId;
  s.grantChat("workspace_edit", 1);
  for (const mission of [a, b]) s.grantMission(mission, 1, "workspace_edit", 1);
  assert(!s.hasMissionGrant(a, 2, "workspace_edit", 1));
  assert(!s.hasMissionGrant(a, 1, "workspace_edit", 2));
  s.clear({ missionId: b });
  assert(!s.hasMissionGrant(b, 1, "workspace_edit", 1));
  assert(s.hasMissionGrant(a, 1, "workspace_edit", 1));
  s.rememberPendingMissionCard(id, a, 1, "workspace_edit", Date.now() - 1);
  assert(!s.consumePendingMissionCard(id));
  s.rememberPendingMissionCard(id, a, 1, "workspace_edit", Date.now() + 1000);
  assert.deepEqual(s.snapshot(1, new Set()).missionTrustable, {});
  s.revokeMission(a);
  assert(!s.consumePendingMissionCard(id));
  assert.equal(s.snapshot(1).grants.length, 1);
  assert.deepEqual(createApprovalTrustStore().snapshot(1).grants, []);
});

test("真实聊天 IPC：会话授权、撤销、政策及完全权限切换", async t => {
  let n = 0;
  const h = await connected(t, { question(_, res) {
    n++;
    if (n % 2) callTool(res, "pi.write", { path: `trust-${n}.txt`, content: "hello" }, `w${n}`);
    else chatReply(res, "完成");
    return true;
  } });
  const list = async () => ok(await h.call({ kind: "chat.approval.grants.list" })).grants;
  async function write(label: string, ask: boolean) {
    const msg = ok(await h.call({ kind: "message.submit", message: { clientId: label, content: label, chatLane: "brain" } }));
    if (ask) {
      const c = await poll(async () => ok(await h.call({ kind: "chat.approvals.list" })).find(x => x.state === "pending"));
      assert.equal(c.trustLabel, "修改工作区文件");
      ok(await h.call({ kind: "chat.approval.respond", id: c.id, decision: "approved", scope: "session" }));
    }
    await poll(async () => ok(await h.call({ kind: "message.result", messageId: msg.id })).outputs[0]);
  }
  await write("首次", true);
  assert.equal((await list())[0]?.scope, "session");
  await write("会话自动", false);
  assert.deepEqual(ok(await h.call({ kind: "chat.approval.grants.clear", category: "workspace_edit" })).grants, []);
  await write("撤回后", true);
  ok(await h.call({ kind: "tools.policy.set", expectedRev: 1, patch: { askBeforeEditFile: true } }));
  assert.equal((await list()).length, 0);
  await write("策略变更后", true);
  ok(await h.call({ kind: "permissions.full.set", expectedRev: 1, enabled: true }));
  assert.equal((await list()).length, 0);
});

test("真实项目 IPC：两名专员同类挂卡、后续写入逐票审计并消费，拒绝伪造绑定", async t => {
  const h = await connected(t, { two: true, capability: "workspace.write", worker(goal, model, res, replies) {
    if (replies.length < 2) callTool(res, "workspace.write", { path: `${model}-${replies.length}.txt`, content: "ok" }, `w${replies.length}`);
    else callTool(res, "artifact.submit", { artifact: artifact(goal + "-" + model) }, "report");
    return true;
  } });
  await h.post("项目授权");
  const card = await h.card("项目授权");
  await poll(async () => (await h.view()).waiting.length === 2 ? true : undefined);
  const list = async () => ok(await h.call({ kind: "chat.approval.grants.list" }));
  assert.equal(Object.keys((await list()).missionTrustable).length, 2);
  const response = { ...binding(card), decision: "approve" as const };
  assert(!(await h.call({ kind: "decision.respond", response: { ...response, expectedEpoch: 99 }, trustScope: "mission" })).ok);
  assert.equal((await list()).grants.length, 0);
  ok(await h.call({ kind: "decision.respond", response, trustScope: "mission" }));
  await h.done("项目授权");
  const tree = ok(await h.call({ kind: "mission.tree", missionId: card.missionId }));
  assert.equal(tree.approvals.length, 4);
  assert(tree.approvals.every(c => c.consumedAt !== null));
  assert.equal(tree.approvals.filter(c => c.decisionNote?.startsWith("auto:session_trust:cat=workspace_edit:epoch=1:policy=1")).length, 3);
  const events = ok(await h.call({ kind: "events.after", cursor: 0, limit: 500 })).events;
  assert.equal(events.filter(e => e.kind === "approval.auto_approved" && e.payload.source === "session_trust").length, 2);
  assert.deepEqual((await list()).missionTrustable, {});
});

for (const kind of ["mission.pause", "mission.cancel"] as const) test(`${kind} 撤销项目授权`, async t => {
  const h = await connected(t, { capability: "workspace.write", worker(_, __, res, replies) {
    if (!replies.length) callTool(res, "workspace.write", { path: "a.txt", content: "ok" });
    else callTool(res, "approval.request", { approval: { kind: "question", action: { summary: "请确认", parameters: {} } } }, "q");
    return true;
  } });
  await h.post(kind);
  const card = await h.card(kind);
  ok(await h.call({ kind: "decision.respond", response: { ...binding(card), decision: "approve" }, trustScope: "mission" }));
  const list = async () => ok(await h.call({ kind: "chat.approval.grants.list" })).grants;
  assert.equal((await list()).length, 1);
  const missionId = card.missionId;
  const paused = ok(await h.call({ kind: "mission.pause", missionId, expectedEpoch: card.missionEpoch }));
  if (kind === "mission.cancel") {
    await poll(async () => ok(await h.call({ kind: "mission.tree", missionId })).root.controlState === "paused" ? true : undefined);
    assert.equal(ok(await h.call({ kind, missionId, expectedEpoch: paused.mission.epoch })).controlState, "cancelled");
  }
  assert.equal((await list()).length, 0);
});

test("账本拒绝用信任备注跳过强制审批、外发、电脑、组织或非离线操作", async t => {
  const h = await lab(t);
  for (const [i, kind] of (["computer", "outbound", "org", "tool", "tool"] as const).entries()) {
    const a = h.open(`边界${i}`, ["text.count"]);
    const card = h.s.askTool(a.run.id, "text.count", 1, { kind, action: { summary: "核对", parameters: { egress: i === 3 ? "proxy" : "offline" } } },
      { sessionTrustNote: "auto:session_trust:cat=workspace_edit:epoch=1:policy=1", forceConfirm: i === 4 });
    assert.equal(card.state, "pending");
    a.stop();
  }
});
