import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, readFileSync, readdirSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { CompanyError, openCompany } from "@pios/company";
import { isPiAdminCommandName, isToolsAdminCommandName, type ContextDiagnosticSummary, type RoleId } from "@pios/contracts";
import { commandClient } from "@pios/platform";
import { createToolConclusionLedger, RuntimeError } from "@pios/runtime";
import { failureContextOptions } from "../apps/desktop/context-handoff.ts";
import type { ActiveAttempt } from "../apps/desktop/gateway.ts";
import { startHost } from "../apps/desktop/host.ts";
import { createRoleAvatars } from "../apps/desktop/role-avatars.ts";
import { createSelfHealController } from "../apps/desktop/self-heal.ts";
import { createSupervisor, WATCHDOG } from "../apps/desktop/supervisor.ts";
import { harness, pool, profile, project, start, worker } from "./company-support.ts";
import { api, callTool, configure, environment, ok, server, turn, until } from "./runtime-support.ts";
import { fixture } from "./support.ts";

const roleId = () => randomUUID() as RoleId;
test("头像懒加载、原子替换、私有权限、重开恢复、清除和显式清理", t => {
  const { root } = fixture(t), dir = join(root, "run"), file = join(dir, "role-avatars.json");
  const avatars = createRoleAvatars(root), a = roleId(), b = roleId();
  assert.deepEqual(avatars.list(), {});
  assert(!existsSync(root));
  avatars.set(a, "cat-01");
  const before = lstatSync(file), snapshot = avatars.list();
  assert(Object.isFrozen(snapshot));
  avatars.set(b, "bird");
  if (process.platform !== "win32") {
    assert.equal(before.mode & 0o777, 0o600);
    assert.notEqual(lstatSync(file).ino, before.ino);
  }
  assert.deepEqual(snapshot, { [a]: "cat-01" });
  assert.deepEqual(createRoleAvatars(root).list(), { [a]: "cat-01", [b]: "bird" });
  for (const id of ["", "a", "A2", "2x", "a".repeat(33), "a ", "a\nb", "a\0b", "a/b", "a\\b", "https://invalid", "<img>"]) {
    assert.throws(() => avatars.set(a, id), e => e instanceof CompanyError && e.code === "bad_request" && e.message === "无效的头像标识");
  }
  avatars.prune(new Set([a]));
  assert.deepEqual(avatars.list(), snapshot);
  assert.deepEqual(avatars.set(a, null), { roleId: a, avatarId: null });
  assert.equal(readFileSync(file, "utf8"), "{}");
  assert.deepEqual(readdirSync(dir), ["role-avatars.json"]);
  writeFileSync(file, " ".repeat(262145));
  assert.throws(() => avatars.list());
  assert.throws(() => avatars.set(a, "ok"));
  assert.equal(lstatSync(file).size, 262145);
  if (process.platform !== "win32") {
    unlinkSync(file);
    const other = join(root, "other");
    writeFileSync(other, "{}"); symlinkSync(other, file);
    assert.throws(() => avatars.set(a, "ok"));
    assert.equal(readFileSync(other, "utf8"), "{}");
  }
});

test("真实宿主命令为总管、组长和专员独立设头像，拒绝未知角色及工具别名", async t => {
  const f = fixture(t), store = openCompany(f);
  const ids: RoleId[] = [];
  try {
    store.initializeCompany({ executive: profile("总管"), allowedModels: pool });
    const p = project(store, "角色头像"), w = worker(store, p);
    ids.push(store.getCompany().executiveRoleId, p.head.roleId, w.employee.roleId);
  } finally { store.close(); }
  const host = await startHost(f);
  try {
    const call = commandClient(host.bootstrap), expected: Record<string, string> = {};
    for (const [i, roleId] of ids.entries()) {
      const avatarId = `avatar-${i}`;
      expected[roleId] = avatarId;
      assert.deepEqual(ok(await call({ kind: "role.avatar.set", roleId, avatarId })), { roleId, avatarId });
    }
    assert.deepEqual(ok(await call({ kind: "role.avatar.list" })), expected);
    assert.deepEqual(await call({ kind: "role.avatar.set", roleId: roleId(), avatarId: "bird" }), { ok: false, code: "not_found" });
    assert.deepEqual(await call({ kind: "role.avatar.set", roleId: ids[0]!, avatarId: "../bad" }), { ok: false, code: "bad_request" });
    ok(await call({ kind: "role.avatar.set", roleId: ids[1]!, avatarId: null }));
    delete expected[ids[1]!];
    assert.deepEqual(ok(await call({ kind: "role.avatar.list" })), expected);
    for (const name of ["role.avatar.list", "role__avatar__set", "ＲＯＬＥ．ＡＶＡＴＡＲ．ＳＥＴ"]) {
      assert(isPiAdminCommandName(name)); assert(isToolsAdminCommandName(name));
    }
  } finally { await host.close(); }
});

test("未收尾条目优先于活动终端；危险命令先警示，隐藏敏感目标并限制容量", () => {
  const ledger = createToolConclusionLedger();
  ledger.record("pi.terminal", { action: "start" }, { value: { id: "term", running: true } });
  for (const cmd of ["git push origin main", "git reset --hard", "rm -rf tmp", "npm publish", "docker rm x", "deploy", "curl -X POST x", "curl -d body"]) {
    ledger.startInFlight("a", "pi.bash", { command: cmd + " Bearer syntheticHidden" });
    assert.match(ledger.lines(1)[0]!, /含潜在副作用.*切勿盲目重放/);
    assert(!ledger.formatForCompaction().includes("syntheticHidden"));
    assert(ledger.formatForCheckpoint().startsWith(ledger.interruptedLines()[0]!));
    assert(ledger.formatForCompaction().startsWith(ledger.interruptedLines()[0]!));
  }
  ledger.startInFlight("a", "pi.terminal", { action: "write", terminalId: "term", input: "rm -rf privateInput" });
  assert.match(ledger.lines()[0]!, /含潜在副作用.*term/);
  assert(!ledger.formatForCheckpoint().includes("privateInput"));
  ledger.startInFlight("a", "sandbox.exec", { language: "python", code: "deploy(privateSource)" });
  assert.match(ledger.lines()[0]!, /含潜在副作用.*python/);
  assert(!ledger.formatForCheckpoint().includes("privateSource"));
  ledger.finishInFlight("a");
  assert.match(ledger.lines()[0]!, /运行中/);
  for (const name of ["pi.vault.get", "pi.memory_recall", "pi.mail.read", "pi.host.screen", "pi.host.app"]) {
    ledger.startInFlight(name, name, { action: "clipboard_read", path: "hiddenTarget", name: "hiddenTarget", command: "git push" });
  }
  assert.doesNotMatch(ledger.formatForCheckpoint(), /hiddenTarget|git push/);
  for (let i = 0; i < 40; i++) ledger.startInFlight(String(i), "pi.read", { path: `file-${i}` });
  assert.equal(ledger.interruptedLines().length, 32);
  assert.match(ledger.interruptedLines(1)[0]!, /尚未返回.*file-39/);
  assert(!ledger.interruptedLines().some(line => line.includes("file-7")));
});

for (const abort of [true, false]) test(`真实会话：${abort ? "中止保留未返回操作" : "普通异常结算后消除未返回标志"}`, async t => {
  const mock = await server(t, (_, res) => callTool(res, "pi.read", { path: "unfinished.ts" }));
  const h = environment(t);
  await configure(h.runtime, api(mock.url));
  const { session, input, controller } = turn(h, undefined, ["pi.read"]);
  let seen = "";
  await assert.rejects(session.execute({ ...input, async invoke() {
    seen = session.diagnostics().toolConclusions.join("\n");
    if (abort) controller.abort();
    throw new RuntimeError("tool_spin");
  } }));
  assert.match(seen, /尚未返回.*unfinished.ts/);
  const lines = session.diagnostics().toolConclusions.join("\n");
  assert.equal(lines.includes("尚未返回"), abort);
  assert.match(lines, /unfinished.ts/);
});

function diagnostics(): ContextDiagnosticSummary {
  const ledger = createToolConclusionLedger();
  ledger.startInFlight("cmd", "pi.terminal", { command: "git push origin main" });
  return { channelKind: "codex", model: "test", usedTokens: 1, budgetTokens: 5000, ratio: 0.01, watermark: "safe", source: "usage",
    framedChars: 120, calls: 1, lastToolName: "pi.terminal", handoffTriggered: false,
    toolConclusions: [...ledger.lines(), "Bearer syntheticHidden", ...Array<string>(14).fill("长".repeat(240))] };
}

for (const reason of ["stalled", "tool_spin", "run_budget_exceeded"] as const) test(`${reason} 监管保存现场，按既有策略续跑`, async t => {
  const { store, clock } = harness(t), p = project(store, "失败续跑"), { employee: run, child } = worker(store, p);
  let woke = false;
  const heal = createSelfHealController(store, () => { woke = true; }, { backoffMs: [0] });
  t.after(heal.dispose);
  const supervisor = createSupervisor(store, () => assert.fail("unexpected pause"), () => {}, {
    onRunFailed: heal.handleL1Failure, taskMaxRunMs: 5000,
  });
  if (reason === "tool_spin") {
    const error = new RuntimeError(reason);
    supervisor.fail(run, { error, ...failureContextOptions(store, run, error, diagnostics()) });
  } else {
    const live: ActiveAttempt = { run, controller: new AbortController(), ended: Promise.resolve(), pending: new Set(), diagnostics };
    supervisor.heartbeat(run, "tool");
    supervisor.sweep(clock() + (reason === "stalled" ? WATCHDOG.stallMs + 1 : 6000), new Map([[run.execSessionId, live]]), () => {});
    assert(live.controller.signal.aborted);
  }
  const failed = store.getRun(run.id), checkpoint = failed.checkpoint;
  assert.equal(failed.failureKey, reason);
  assert.equal(checkpoint?.kind, "interrupted_context");
  assert.equal(checkpoint.lastToolName, "pi.terminal");
  assert(checkpoint.toolConclusions && checkpoint.toolConclusions.length <= 1800);
  assert.doesNotMatch(checkpoint.toolConclusions, /syntheticHidden/);
  assert.match(checkpoint.toolConclusions, /切勿盲目重放.*git push/);
  if (reason === "run_budget_exceeded") return;
  await until(() => woke);
  const retry = start(store, p.root, store.getTask(child.id));
  const brief = heal.buildRetryBriefAddon(retry);
  assert.match(brief ?? "", /上次中断前工具现场.*严禁盲目重放副作用.*\n.*git push/);
  assert(!brief?.includes("syntheticHidden"));
});

test("超时及连续失败的现场合法化；不改正式交棒、用户取消或无结论路径", t => {
  const { store } = harness(t), p = project(store, "保留交接"), { employee: run } = worker(store, p);
  const options = (reason: string) => failureContextOptions(store, run, new RuntimeError(reason), { ...diagnostics(), lastToolName: "invalid name" });
  for (const reason of ["timeout", "tool_error_loop"]) assert.equal(options(reason).fallbackCheckpoint?.lastToolName, "none");
  assert.deepEqual(options("cancelled"), {});
  assert.deepEqual(failureContextOptions(store, run, new RuntimeError("timeout")), {});
  const note = { kind: "handoff", nextStep: "核查结果" };
  store.saveCheckpoint(run.id, note);
  createSupervisor(store, () => {}, () => {}).fail(run, { error: new RuntimeError("tool_spin"), ...options("tool_spin") });
  assert.deepEqual(store.getRun(run.id).checkpoint, note);
});

test("未确认副作用仍触发暂停，保存现场不授予自动重试", t => {
  const { store } = harness(t), p = project(store, "先核实"), { employee: run } = worker(store, p);
  let paused = false;
  const supervisor = createSupervisor(store, () => { paused = true; }, () => assert.fail("不应重新调度"), {
    onRunFailed: () => assert.fail("不应自愈"),
  });
  const error = new RuntimeError("timeout");
  supervisor.fail(run, { error, pending: 1, ...failureContextOptions(store, run, error, diagnostics()) });
  assert(paused);
  assert.equal(store.getRun(run.id).checkpoint?.kind, "interrupted_context");
  assert(store.getMissionTree(p.root.id).incidents.some(i => i.kind === "unknown_effects"));
});
