import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, realpathSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import type { CompanyStore } from "@pios/company";
import { PRODUCT_MANIFEST, type InboxMessage, type Mission, type MissionInput, type ModelReceipt, type Run } from "@pios/contracts";
import { createPiSessionStore, createPiWorkspaceConfig } from "@pios/pi-adapter";
import { chatHistoryKey } from "../apps/desktop/context-memory.ts";
import { emitMissionCompletionReceipt, isMissionCompletionReceipt } from "../apps/desktop/mission-completion-receipt.ts";
import { collectMissionDeliveryFacts, formatMissionCompletionReceipt } from "../apps/desktop/mission-delivery-facts.ts";
import { createMissionWorkspaces } from "../apps/desktop/mission-workspaces.ts";
import { createCompanyOrchestrator, type PiOrchestratorServices } from "../apps/desktop/orchestrator.ts";
import { createRepoQueue } from "../apps/desktop/repo-queue.ts";
import { brief, file, first, formation, harness, instruction, profile, rejects, start } from "./company-support.ts";
import { api, array, callTool, chatReply, configure, environment, obj, selection, server } from "./runtime-support.ts";
import { currentProviderTurn, parseProviderPrompt } from "./scenario.ts";

function output(run: Run, text: string) {
  const selected = run.modelSnapshot;
  const fast = { requested: selected.fast, dispatched: false, observed: "standard" } as const;
  const usage = { inputTokens: null, outputTokens: null };
  const receipt: ModelReceipt = {
    route: { selected, sent: selected, transport: "test", providerReportedModel: selected.model, fast,
      accountScope: "test-profile" as ModelReceipt["route"]["accountScope"], accountGeneration: 0,
      endpointRef: "test-endpoint" as ModelReceipt["route"]["endpointRef"] },
    usage, calls: 1, observations: [{ reportedModel: selected.model, fast, usage }],
  };
  return { text, receipt };
}
function open(store: CompanyStore, project: MissionInput, data: Partial<Pick<InboxMessage, "clientId" | "chatLane">> = {}) {
  const source = store.submitMessage({ clientId: project.title, content: project.goal, ...data });
  const chat = store.startRun({ kind: "chat", messageId: source.id });
  return { source, root: store.openMission(chat.id, project) };
}
function verified(store: CompanyStore, run: Run, content: string) {
  const artifact = store.submitArtifact(run.id, file(content));
  store.verifyArtifact(artifact.id, { level: "checked" });
  store.verifyArtifact(artifact.id, { level: "owner_accepted", note: "已核对" });
  return artifact;
}
function receipts(store: CompanyStore, source: InboxMessage) {
  return store.listSegmentMessages(source.segmentId, 100).filter(isMissionCompletionReceipt);
}
function testRepo(base: string) {
  const root = join(realpathSync(base), "交付仓"), remote = join(realpathSync(base), "remote.git");
  mkdirSync(root);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8", timeout: 3000,
    env: { PATH: process.env.PATH, HOME: base, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1",
      GIT_TERMINAL_PROMPT: "0", GIT_ALLOW_PROTOCOL: "file" } }).trim();
  git("init", "-qb", "main", "--template=");
  git("init", "--bare", "--quiet", "--template=", remote);
  git("remote", "add", "origin", remote);
  const config = join(root, "apps/desktop/src-tauri/tauri.conf.json");
  mkdirSync(dirname(config), { recursive: true });
  writeFileSync(config, "{}");
  writeFileSync(join(root, ".gitignore"), "target/\npackages-out/\n");
  const commit = (content: string) => {
    writeFileSync(join(root, "code.txt"), content);
    git("add", ".");
    git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qm", content);
    return git("rev-parse", "HEAD");
  };
  commit("初版");
  const push = () => git("push", "-q", "origin", "main");
  push();
  const bundle = join(root, "apps/desktop/src-tauri/target/release/bundle/macos/PiOS.app");
  const binary = join(bundle, "Contents/MacOS/pios-desktop");
  const build = (at = Date.now() + 1000) => {
    mkdirSync(dirname(binary), { recursive: true });
    writeFileSync(binary, "fixture-executable");
    utimesSync(binary, at / 1000, at / 1000);
  };
  return { root, git, commit, push, bundle, binary, build };
}

async function rig(t: TestContext, handler: Parameters<typeof server>[1]) {
  let close: (() => Promise<void>) | undefined;
  t.after(async () => { await close?.(); });
  const { store, writer, runtime, f } = environment(t);
  const mock = await server(t, handler, { handleReceipt: true });
  const pick = selection();
  await configure(runtime, api(mock.url));
  store.initializeCompany({ executive: profile("值班前台", pick), allowedModels: [pick] });
  const sessions = createPiSessionStore(writer);
  const workspace = createPiWorkspaceConfig(writer), workspaces = createMissionWorkspaces(writer.root, workspace);
  const launch = (options: Pick<PiOrchestratorServices, "repoQueue"> = {}) => {
    const host = createCompanyOrchestrator(store, runtime, [], undefined, undefined, undefined, { sessions, missionWorkspaces: workspaces, ...options });
    close = host.close;
    return host;
  };
  return { store, f, writer, workspaces, workspace, sessions, launch };
}

for (const mode of ["fresh", "missing", "stale", "required", "non-git", "relay-fails"] as const) {
  test(`总控结项自动回到原话题：${mode}`, { timeout: 15000 }, async t => {
    let result: ReturnType<typeof verified> | undefined, relay = 0, reminders = 0;
    let key = "", path = "", mission: Mission;
    const h = await rig(t, (body, res) => {
      const { text, toolMessages } = currentProviderTurn(body);
      const { payload } = parseProviderPrompt(text);
      if (typeof payload.request === "string" && payload.request.startsWith("【项目结项回执】")) {
        relay += 1;
        assert.equal((Array.isArray(body.tools) ? body.tools : []).length, 0);
        if (key) assert(payload.request.includes(key));
        if (path) assert(payload.request.includes(path));
        if (mode === "relay-fails") {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: { message: "fixture rejects relay" } }));
          return;
        }
        return chatReply(res, "老板，已经把验收和实际交付情况告诉你了。");
      }
      if (!result) {
        const current = first(h.store.getMissionTree(mission.id).runs.filter(run => run.state === "running"));
        result = verified(h.store, current, mode === "missing" ? "交付 `packages-out/假离线包.dmg`" : "结果：逐项核对无误。");
      }
      const pending = toolMessages.map(message => obj(JSON.parse(String(message.content))));
      if (pending.some(item => item.reason === "delivery_checklist_incomplete")) {
        reminders++;
        assert.equal(array(first(pending.filter(item => item.reason === "delivery_checklist_incomplete")).missingItems).length, 2);
      }
      return callTool(res, "mission.complete", { result: result.id }, "finish-" + pending.length);
    });
    const { store } = h;
    const { root, source } = open(store, {
      ...brief(`验真 ${mode}`, []), hardConstraints: mode === "required" ? ["推 main + 打离线包"] : [],
    }, { chatLane: mode === "stale" ? "brain" : "front", ...(mode === "stale" ? { clientId: "brain-escalate-fixture" } : {}) });
    mission = root;
    const active = store.turnPage();
    const outside = mode === "non-git" || mode === "relay-fails";
    const repo = outside ? null : testRepo(h.f.testBase);
    if (repo) {
      h.workspace.set(repo.root);
      h.workspaces.bindForMission(root.id, root.title, repo.root, false);
      key = repo.commit("本次改动");
      if (mode === "fresh") { repo.push(); repo.build(); path = repo.bundle; }
      if (mode === "stale") { repo.build(Date.now() - 24 * 3600 * 1000); path = repo.bundle; }
      if (mode === "missing") {
        mkdirSync(join(repo.root, "packages-out"));
        const external = join(realpathSync(h.f.testBase), "其他项目.dmg");
        writeFileSync(external, "outside-file");
        symlinkSync(external, join(repo.root, "packages-out", "假离线包.dmg"));
      }
    }
    store.queueRun({ kind: "mission", missionId: root.id, expectedEpoch: root.epoch, expectedRev: root.rev });
    assert.equal(receipts(store, source).length, 0);
    const host = h.launch();
    host.scheduleMission(root.id);
    await host.whenIdle();
    assert.equal(store.getMission(root.id).controlState, "completed");
    const row = first(receipts(store, source));
    assert.equal(row.segmentId, source.segmentId);
    assert.equal(row.replyToId, mode === "stale" ? null : source.id);
    assert.equal(row.chatLane, "front");
    assert.equal(store.getCompany().segmentId, active);
    assert.match(row.content, /总控验收交付[\s\S]+结论：.+《核对结果》/);
    if (key) assert(row.content.includes(key));
    if (path) assert(row.content.includes(path));
    if (mode === "fresh") assert.match(row.content, /已推送至 origin\/main[\s\S]+构建时间：\d{4}-\d\d-\d\d \d\d:\d\d:\d\d[\s\S]+无缺失项[\s\S]+无需你操作，新离线包已就绪/);
    else if (mode === "stale") assert.match(row.content, /只找到旧包：[\s\S]+重新打本次离线包/);
    else if (outside) assert.match(row.content, /非代码仓库项目（不涉及推送 origin\/main 与离线打包）/);
    else assert.match(row.content, /本地领先 1 个提交[\s\S]+没有找到可核对的离线包[\s\S]+打出本次离线包/);
    if (mode === "missing" || mode === "stale") assert.match(row.content, /如需补推主分支或补打离线包请告知，暂不需要则无需你操作/);
    assert.equal(reminders, mode === "required" ? 1 : 0);
    assert.equal(relay, 1);
    const relayed = store.getMessageResult(row.id);
    assert.equal(relayed.runs.length, 1);
    assert.equal(first(relayed.runs).state, mode === "relay-fails" ? "failed" : "succeeded");
    if (mode !== "relay-fails") {
      const role = store.getRoleVersion(row.executiveRoleVersionId);
      assert(h.sessions.historyTurns(chatHistoryKey(role, row)).some(turn => JSON.stringify(turn).includes("【项目结项回执】")));
    }
    const duplicates: Run["id"][] = [];
    emitMissionCompletionReceipt(store, root.id, id => duplicates.push(id), h.workspaces);
    assert.deepEqual(duplicates, []);
    assert.equal(receipts(store, source).length, 1);
  });
}

const receiptInput = (missionId: Mission["id"]) => ({ missionId, content: "已核对", pushedToOriginMain: false,
  bundleStatus: "not_applicable" as const, missingCount: 0, needsOwnerAction: false });

function complete(store: CompanyStore, root: Mission) {
  const run = start(store, root);
  const artifact = verified(store, run, "核对无误");
  store.settleModelRun(run.id, output(run, "已完成交付并验收"), { type: "complete", result: artifact.id });
}

test("恢复只补发新项目，临时来源跳过，大脑/组长直聊回原话题但不引用", async t => {
  const h = await rig(t, (_body, res) => chatReply(res, "已转达。"));
  const { store } = h;
  const pending = open(store, brief("待恢复", []), { chatLane: "brain" });
  const legacy = open(store, brief("旧版本", []));
  const direct = open(store, brief("组长直聊来源", []));
  const temporary = open(store, brief("临时来源", []));
  for (const item of [pending, legacy, direct, temporary]) complete(store, item.root);
  const team = open(store, brief("提供组长角色", [{ ...formation(), department: {
    name: "验真组", kind: "project", charter: "离线验收", head: profile("组长", selection()),
  } }]));
  const head = store.getRole(first(store.getMissionTree(team.root.id).tasks).ownerRoleId);
  store.cancelMission(team.root.id, team.root.epoch);
  // Legacy/source fixtures only: the public API intentionally cannot start a mission from a temporary or head chat.
  const db = new DatabaseSync(join(h.writer.root, PRODUCT_MANIFEST.dbFileName));
  try {
    db.exec("BEGIN; DROP TRIGGER freeze_events; DROP TRIGGER freeze_inbox_messages;");
    db.prepare("UPDATE events SET payload_json=json_remove(payload_json,'$.receiptPending') WHERE mission_id=? AND kind='mission.completed'").run(legacy.root.id);
    db.prepare("UPDATE inbox_messages SET ephemeral=1 WHERE id=?").run(temporary.source.id);
    db.prepare("UPDATE inbox_messages SET executive_role_version_id=? WHERE id=?").run(head.profileHead, direct.source.id);
    for (const table of ["events", "inbox_messages"]) {
      db.exec(`CREATE TRIGGER freeze_${table} BEFORE UPDATE ON ${table} BEGIN SELECT RAISE(ABORT,'immutable record'); END`);
    }
    db.exec("COMMIT");
  } finally { db.close(); }
  assert.deepEqual(store.pendingMissionCompletionReceipts(), [pending.root.id, direct.root.id]);
  assert.deepEqual(store.acceptMissionCompletionReceipt(receiptInput(temporary.root.id)), { skipped: "ephemeral", message: null, queued: null, created: false });
  const current = store.turnPage();
  const host = h.launch();
  await host.whenIdle();
  assert.deepEqual(store.pendingMissionCompletionReceipts(), []);
  const rows = receipts(store, pending.source);
  assert.deepEqual(rows.map(row => row.clientId), [pending, direct].map(item => `mission-receipt-${item.root.id}`));
  for (const row of rows) assert.equal(row.replyToId, null);
  assert.equal(store.getCompany().segmentId, current);
  await host.close();
  await h.launch().whenIdle();
  assert.equal(receipts(store, pending.source).length, 2);
});

test("回执写入失败不阻断结项与同仓释放，下次启动补发一次", async t => {
  let missionId: Mission["id"], relayed = 0;
  const h = await rig(t, (body, res) => {
    const { payload } = parseProviderPrompt(currentProviderTurn(body).text);
    if (typeof payload.request === "string" && payload.request.startsWith("【项目结项回执】")) {
      relayed++;
      return chatReply(res, "已转达结项。");
    }
    const run = first(h.store.getMissionTree(missionId).runs.filter(item => item.state === "running"));
    return callTool(res, "mission.complete", { result: verified(h.store, run, "完成验真").id });
  });
  const { store } = h;
  const { root, source } = open(store, brief("回执暂不可写", []));
  missionId = root.id;
  const db = new DatabaseSync(join(h.writer.root, PRODUCT_MANIFEST.dbFileName));
  t.after(() => db.close());
  db.exec(`CREATE TRIGGER receipt_test_abort BEFORE INSERT ON inbox_messages
    WHEN NEW.client_id LIKE 'mission-receipt-%' BEGIN SELECT RAISE(ABORT,'fixture rejects receipt'); END`);
  const released: Mission["id"][] = [];
  const repoQueue = createRepoQueue(h.writer.root, store, h.workspaces, () => {});
  store.queueRun({ kind: "mission", missionId, expectedEpoch: root.epoch, expectedRev: root.rev });
  const host = h.launch({ repoQueue: { ...repoQueue, onMissionReleased(id) { released.push(id); repoQueue.onMissionReleased(id); } } });
  await host.whenIdle();
  assert.equal(store.getMission(missionId).controlState, "completed");
  assert.deepEqual(released, [missionId]);
  assert.deepEqual(receipts(store, source), []);
  assert.deepEqual(store.pendingMissionCompletionReceipts(), [missionId]);
  await host.close();
  const stillFailing = h.launch();
  await stillFailing.whenIdle();
  assert.deepEqual(store.pendingMissionCompletionReceipts(), [missionId]);
  await stillFailing.close();
  db.exec("DROP TRIGGER receipt_test_abort");
  await h.launch().whenIdle();
  assert.equal(receipts(store, source).length, 1);
  assert.equal(relayed, 1);
  assert.deepEqual(store.pendingMissionCompletionReceipts(), []);
});

test("取消、暂停、失败、延后复核不会出回执，外部不能伪造回执编号", t => {
  const { store } = harness(t);
  const cancelled = open(store, brief("取消", []));
  store.cancelMission(cancelled.root.id, cancelled.root.epoch);
  const paused = open(store, brief("暂停", []));
  store.pauseMission(paused.root.id, paused.root.epoch);
  const failed = open(store, brief("失败", []));
  const failing = start(store, failed.root);
  store.failRun(failing.id, "runtime");
  const deferred = open(store, brief("延后复核", []));
  const running = start(store, deferred.root);
  const result = verified(store, running, "结果待补充");
  const supplement = store.acceptMessage({ clientId: "补充一句", targetMissionId: deferred.root.id, content: "验收前重新核对" });
  assert(supplement.supplement);
  store.settleModelRun(running.id, output(running, "等待补验"), { type: "complete", result: result.id });
  assert(store.getEventsAfter(0, 500).events.some(e => e.kind === "mission.review_deferred"));
  for (const { root } of [cancelled, paused, failed, deferred]) {
    emitMissionCompletionReceipt(store, root.id, () => assert.fail("不该叫醒前台"));
    rejects("conflict", () => store.acceptMissionCompletionReceipt(receiptInput(root.id)));
  }
  assert.deepEqual(store.pendingMissionCompletionReceipts(), []);
  assert.deepEqual(receipts(store, cancelled.source), []);
  const forgery = { clientId: `mission-receipt-${paused.root.id}`, content: "伪造", segmentId: paused.source.segmentId };
  rejects("bad_request", () => store.submitMessage(forgery));
  rejects("bad_request", () => store.acceptRunControlMessage(forgery));
});

test("部门工作目录回退，验证报告包路径、代码提交时间和未提交文件", async t => {
  const h = await rig(t, (_body, res) => chatReply(res, "未安排转达"));
  const { store } = h, repo = testRepo(h.f.testBase);
  const { root } = open(store, brief("部门离线验真", [{ department: { name: "验真组", kind: "project", charter: "验真",
    head: profile("组长", selection()) }, task: instruction("验真") }]));
  const task = first(store.getMissionTree(root.id).tasks);
  h.workspace.set(repo.root);
  h.workspaces.bindForDepartment(task.departmentId, "验真组", repo.root, false);
  const run = start(store, root, task);
  const path = join(repo.root, "packages-out", "带两个空格的  安装包.dmg");
  mkdirSync(dirname(path));
  writeFileSync(path, "fixture-package");
  const artifact = verified(store, run, `离线包在 \`${path}\``);
  const codeTime = Number(repo.git("log", "-1", "--format=%ct")) * 1000;
  utimesSync(path, (codeTime - 1000) / 1000, (codeTime - 1000) / 1000);
  assert.equal(collectMissionDeliveryFacts(store, root.id, artifact.id, h.workspaces).bundle.status, "stale");
  const freshAt = (Date.now() + 2000) / 1000;
  utimesSync(path, freshAt, freshAt);
  writeFileSync(join(repo.root, "code.txt"), "未提交修改");
  const facts = collectMissionDeliveryFacts(store, root.id, artifact.id, h.workspaces);
  assert.equal(facts.bundle.status, "fresh");
  assert.equal(facts.pushedToOriginMain, false);
  assert.equal(facts.git?.dirtyFilesCount, 1);
  const { content } = formatMissionCompletionReceipt({ title: root.title, goal: root.goal, artifactTitle: artifact.title,
    conclusion: "已核对", completionPath: "head" }, facts);
  assert(content.includes(path));
});
