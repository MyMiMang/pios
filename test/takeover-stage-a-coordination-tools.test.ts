import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createAsyncWork, readOnlyWork, searchWorkspace } from "../apps/desktop/async-work.ts";
import { openCompany } from "@pios/company";
import { validateArguments, type Obj, type RunContext } from "@pios/runtime";
import type { CoordinationCommand, SegmentId } from "../packages/contracts/src/index.ts";
import { createPiSessionStore } from "../packages/pi-adapter/src/session-store.ts";
import { createCoordinationHandlers } from "../apps/desktop/coordination-commands.ts";
import { createCoordinationTools } from "../apps/desktop/coordination-tools.ts";
import type { MissionWorkspacesService } from "../apps/desktop/mission-workspaces.ts";
import { createCompanyOrchestrator } from "../apps/desktop/orchestrator.ts";
import { createStream } from "../apps/desktop/stream.ts";
import { traceToolInvoke } from "../apps/desktop/tool-trace.ts";
import { brief, chat, first, pool, profile, taskRequest } from "./company-support.ts";
import { api, chatReply, configure, environment, selection, server, until } from "./runtime-support.ts";
import { fixture } from "./support.ts";

test("workspace search is literal, bounded to the chosen subtree, and skips protected paths and links", async () => {
  const root = await mkdtemp(join(await realpath(tmpdir()), "stage-a-work-"));
  try {
    for (const dir of ["src", "runtime", "node_modules"]) await mkdir(join(root, dir));
    await writeFile(join(root, "src", "source.txt"), "ordinary\nliteral a.*b\n");
    for (const file of ["runtime/work.txt", "node_modules/dep.txt", "writer.lock", "auth.json", "large.txt"]) {
      await writeFile(join(root, file), file === "large.txt" ? "x".repeat(140_000) + "a.*b" : "a.*b");
    }
    if (process.platform !== "win32") await symlink(join(root, "src"), join(root, "linked"));
    const signal = new AbortController().signal;
    const expected = `src${process.platform === "win32" ? "\\" : "/"}source.txt:2: literal a.*b`;
    assert.equal(await searchWorkspace(root, "a.*b", undefined, signal), expected);
    assert.equal(await searchWorkspace(root, "a.*b", "src", signal), expected);
    for (const dir of ["runtime", "..", root, ...(process.platform === "win32" ? [] : ["linked"])]) {
      await assert.rejects(searchWorkspace(root, "a.*b", dir, signal));
    }
    await assert.rejects(searchWorkspace(root, "a.*b", undefined, AbortSignal.abort()), { name: "AbortError" });
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("async work lists and cancels by segment", async () => {
  const one = "segment-one" as SegmentId;
  const two = "segment-two" as SegmentId;
  const work = createAsyncWork(readOnlyWork(), () => {});
  try {
    const job = work.create(one, { kind: "workspace_search", query: "literal", title: "Scoped read" }, undefined, await realpath(tmpdir()));
    assert.equal(work.list(one)[0]?.title, "Scoped read");
    assert.deepEqual(work.list(two), []);
    assert.throws(() => work.cancel(job.id, two));
    assert.equal(work.cancel(job.id, one).phase, "cancelling");
  } finally { await work.close(); }
});

test("coordination dispatch enforces executive chat, segment scope, and one-way escalation", async t => {
  const store = openCompany(fixture(t));
  const work = createAsyncWork(readOnlyWork(), () => {});
  try {
    store.initializeCompany({ executive: profile("Front"), allowedModels: pool });
    const front = store.submitMessage({ clientId: "stage-a-front", content: "Plan the work" });
    const run = store.startRun({ kind: "chat", messageId: front.id });
    const ctx = { target: run.target, role: store.getRoleVersion(run.roleVersionId), workspaceRoot: await realpath(tmpdir()),
      abortSignal: new AbortController().signal } as RunContext;
    const submissions: ReturnType<typeof store.submitMessage>[] = [];
    const tools = createCoordinationTools(store, work, {} as MissionWorkspacesService, {
      submitMessage(input) { const msg = store.submitMessage(input); submissions.push(msg); return msg; },
      submitBrainEscalation(input) { const msg = store.acceptBrainEscalation(input).message; submissions.push(msg); return msg; },
      scheduleMission() {},
    });
    const invoke = async (name: string, args: Obj = {}) => (await tools.invoke(ctx, run, name, args)).value;
    assert.deepEqual(tools.definitions.find(d => d.name === "pi.async_task.cancel")?.inputSchema.required, ["id"]);
    const foreign = work.create("foreign-segment" as SegmentId, { kind: "workspace_search", query: "needle" }, undefined, ctx.workspaceRoot);
    assert.deepEqual(await invoke("pi.async_task.list"), []);
    await assert.rejects(() => invoke("pi.async_task.cancel", { id: foreign.id }));
    await assert.rejects(() => invoke("pi.async_task.list", { segmentId: foreign.segmentId }));
    await assert.rejects(() => invoke("pi.async_task.start", { taskKind: "file", importId: "not-authorized" }));
    assert.throws(() => tools.invoke({ ...ctx, role: { ...ctx.role, kind: "specialist" } }, run, "pi.async_task.list", {}));
    const escalation = { goal: "Plan it", reason: "cross_department" };
    assert.equal(tools.visible("pi.brain.escalate", "brain"), false);
    assert.equal(tools.visible("pi.brain.escalate", "front"), true);
    assert.deepEqual(await invoke("pi.brain.escalate", escalation), { ok: true, escalated: true,
      brainMessageId: submissions[0]?.id, effectiveModel: submissions[0]?.executiveModelSnapshot });
    assert.equal(submissions[0]?.segmentId, front.segmentId);
    assert.equal(submissions[0]?.chatLane, "brain");
    await assert.rejects(() => invoke("pi.brain.escalate", escalation));
    assert.equal(submissions.length, 1);
  } finally { await work.close(); store.close(); }
});

test("workspace_search dispatched from chat uses the bound project instead of the run sandbox", async t => {
  const store = openCompany(fixture(t));
  const work = createAsyncWork(readOnlyWork(), () => {});
  const root = await mkdtemp(join(await realpath(tmpdir()), "stage-a-bound-"));
  try {
    const bound = join(root, "project"), sandbox = join(root, "sandbox");
    await mkdir(bound);
    await mkdir(sandbox);
    await writeFile(join(bound, "project.txt"), "stage-a-needle in the project\n");
    store.initializeCompany({ executive: profile("Front"), allowedModels: pool });
    const message = store.submitMessage({ clientId: "stage-a-bound-search", content: "Find the reference" });
    const run = store.startRun({ kind: "chat", messageId: message.id });
    const ctx = { target: run.target, role: store.getRoleVersion(run.roleVersionId), workspaceRoot: sandbox,
      abortSignal: new AbortController().signal } as RunContext;
    const tools = createCoordinationTools(store, work, {} as MissionWorkspacesService, {
      submitMessage: input => store.submitMessage(input), scheduleMission() {}, resolveWorkspaceRoot: () => bound,
    });
    tools.invoke(ctx, run, "pi.async_task.start", { taskKind: "workspace_search", query: "stage-a-needle" });
    const result = () => work.list(message.segmentId)[0];
    await until(() => !!result()?.summary);
    assert.equal(result()?.phase, "completed");
    assert.match(result()?.summary?.preview ?? "", /project\.txt:1: stage-a-needle in the project/);
  } finally { await work.close(); store.close(); await rm(root, { recursive: true, force: true }); }
});

test("standing route creates and schedules a project in the current segment", async t => {
  const store = openCompany(fixture(t));
  const work = createAsyncWork(readOnlyWork(), () => {});
  try {
    store.initializeCompany({ executive: profile("Front"), allowedModels: pool });
    const dept = store.ownerCreateDepartment("Delivery", "Recurring work", profile("Lead"));
    const message = store.submitMessage({ clientId: "stage-a-standing", content: "Weekly report" });
    const run = store.startRun({ kind: "chat", messageId: message.id });
    const ctx = { target: run.target, role: store.getRoleVersion(run.roleVersionId), abortSignal: new AbortController().signal } as RunContext;
    const scheduled: string[] = [];
    const workspaces = { dirForDepartment: () => null, dirForMission: () => "/fixture",
      bindForMission: () => ({ projectDir: "/fixture" }) } as unknown as MissionWorkspacesService;
    const tools = createCoordinationTools(store, work, workspaces, {
      submitMessage: input => store.submitMessage(input), scheduleMission: id => { scheduled.push(id); },
    });
    const args = { departmentId: dept.id, title: "Report", goal: "Summarize delivery", hardConstraints: ["Internal only"],
      acceptance: [{ id: "c1", requirement: "Include progress", check: "Read report" }],
      taskTitle: "Write report", taskInstructions: "Summarize key updates" };
    const definition = tools.definitions.find(d => d.name === "pi.standing.route");
    const acceptanceSchema = (definition?.inputSchema.properties as Obj).acceptance as Obj;
    assert.deepEqual((acceptanceSchema.items as Obj).required, ["id", "requirement", "check"]);
    for (const strict of [true, false]) validateArguments(args, 0, strict);
    const reply = (await tools.invoke(ctx, run, "pi.standing.route", args)).value as { projectId: string; departmentId: string; route: string };
    assert.equal(reply.route, "standing");
    assert.equal(reply.departmentId, dept.id);
    assert.deepEqual(scheduled, [reply.projectId]);
  } finally { await work.close(); store.close(); }
});

test("diagnosis tool updates pending records in place and never overwrites a reviewed proposal", async t => {
  const store = openCompany(fixture(t));
  const work = createAsyncWork(readOnlyWork(), () => {});
  try {
    store.initializeCompany({ executive: profile("Brain"), allowedModels: pool });
    const message = store.submitMessage({ clientId: "stage-a-diagnosis", content: "Review execution", chatLane: "brain" });
    const run = store.startRun({ kind: "chat", messageId: message.id });
    const ctx = { target: run.target, role: store.getRoleVersion(run.roleVersionId), abortSignal: new AbortController().signal } as RunContext;
    const tools = createCoordinationTools(store, work, {} as MissionWorkspacesService, {
      submitMessage: input => store.submitMessage(input), scheduleMission() {},
    });
    const args = { signal: "failure", category: "design", summary: "Bad transition" };
    const record = async (data: Obj) => (await tools.invoke(ctx, run, "pi.diagnosis.record", data)).value;
    await assert.rejects(() => record(args));
    await assert.rejects(() => record({ ...args, category: "operation", summary: "bad\x00char" }), { code: "bad_request" });
    await assert.rejects(() => record({ ...args, category: "operation", targetRunId: "missing-run" }));
    assert.equal((await record({ ...args, category: "operation" }) as { proposal: unknown }).proposal, null);
    const before = store.listDiagnoses()[0]!;
    const summary = "Broken transition\r\n\tstate changed twice";
    const candidate = { ...args, summary, proposalTitle: "Inspect transition", proposalSuggestion: "Recheck state\n\tnote overlaps" };
    await assert.rejects(() => record({ ...candidate, proposalTitle: "Not\nallowed" }), { code: "bad_request" });
    await assert.rejects(() => record({ ...candidate, proposalSuggestion: "bad\x00char" }), { code: "bad_request" });
    assert.throws(() => store.submitDiagnosis({ ...candidate, targetRunId: run.id, signal: "failure", category: "design", summary: "bad\u200bchar" }), { code: "bad_request" });
    await record(candidate);
    const pending = store.listDiagnoses()[0]!;
    assert.equal(pending.id, before.id);
    assert.equal(pending.summary, summary);
    assert.deepEqual(pending.proposal, { status: "pending", title: candidate.proposalTitle, suggestion: candidate.proposalSuggestion });
    const reviewed = store.reviewDiagnosis(pending.id, "reviewed");
    assert.deepEqual(await record({ ...candidate, summary: "Changed summary" }), reviewed);
    assert.deepEqual(store.listDiagnoses(), [reviewed]);
  } finally { await work.close(); store.close(); }
});

test("mission controls publish department progress without triggering desktop status probes", async t => {
  const { store, runtime } = environment(t);
  store.initializeCompany({ executive: profile("Front"), allowedModels: pool });
  const host = createCompanyOrchestrator(store, runtime);
  try {
    const source = chat(store, "stage-a-progress");
    const mission = store.openMission(source.id, brief("Check mission controls"));
    const task = first(store.getMissionTree(mission.id).tasks);
    store.queueRun(taskRequest(mission, task));
    let cursor = host.streamAfter(0, 500).watermark;
    function progress() {
      const page = host.streamAfter(cursor, 500);
      cursor = page.nextCursor;
      assert(!page.frames.some(frame => frame.kind === "desktop.changed"));
      const frames = page.frames.flatMap(frame => frame.kind === "work.progress" && frame.work.kind === "department" ? [frame] : []);
      const frame = first(frames);
      assert.equal(frames.length, 1);
      assert.equal(frame.missionId, mission.id);
      assert.equal(frame.messageId, mission.sourceMessageId);
      assert.equal(frame.segmentId, store.getMessage(mission.sourceMessageId).segmentId);
      assert(frame.work.kind === "department");
      assert.equal(frame.work.task.taskId, task.id);
      return frame.work.task;
    }
    const paused = host.pauseMission(mission.id, mission.epoch).mission;
    const frozen = progress();
    assert.equal(frozen.missionState, "paused");
    assert.equal(frozen.phase, "已暂停");
    assert.equal(frozen.active, false);
    const resumed = host.resumeMission(mission.id, paused.epoch);
    const running = progress();
    assert.equal(running.missionState, "active");
    assert.equal(running.active, true);
    host.cancelMission(mission.id, resumed.epoch);
    const cancelled = progress();
    assert.equal(cancelled.missionState, "cancelled");
    assert.equal(cancelled.phase, "已取消");
    assert.equal(cancelled.active, false);
    assert.equal(cancelled.summary?.status, "cancelled");
  } finally { await host.close(); }
});

test("brain turns persist privately without adding a topic to the sidebar index", async t => {
  const upstream = await server(t, (_body, res) => chatReply(res, "Stage A response"));
  const { store, runtime, writer } = environment(t);
  await configure(runtime, api(upstream.url));
  const pick = selection();
  store.initializeCompany({ executive: profile("Front", pick), allowedModels: [pick] });
  const sessions = createPiSessionStore(writer);
  const host = createCompanyOrchestrator(store, runtime, [], undefined, undefined, undefined, { sessions });
  try {
    const front = host.submitMessage({ clientId: "stage-a-index-front", content: "Public conversation" });
    await host.whenIdle();
    assert.deepEqual(sessions.list().map(row => row.id), [front.segmentId]);
    const brain = host.submitMessage({ clientId: "stage-a-index-brain", content: "Private deliberation",
      segmentId: front.segmentId, chatLane: "brain" });
    await host.whenIdle();
    assert.equal(store.getMessageResult(brain.id).outputs.length, 1);
    assert.match(sessions.historySummary(`brain-${front.segmentId}` as SegmentId), /Stage A response/);
    assert.deepEqual(sessions.list().map(row => row.id), [front.segmentId]);
  } finally { await host.close(); }
});

test("tool trace frames redact private keys, tokens, and nested secret or content fields", async t => {
  const store = openCompany(fixture(t));
  try {
    store.initializeCompany({ executive: profile("Front"), allowedModels: pool });
    const message = store.submitMessage({ clientId: "stage-a-trace-redaction", content: "Check redaction" });
    const run = store.startRun({ kind: "chat", messageId: message.id });
    const stream = createStream("redaction");
    async function trace(value: unknown, args: Obj = {}, tool = "pi.bash") {
      await traceToolInvoke(stream, run, "Front", message.segmentId, tool, args, async () => ({ value }));
      const end = stream.after(0).frames.at(-1);
      assert(end?.kind === "tool.end");
      return end;
    }
    const complete = "-----BEGIN OPENSSH PRIVATE KEY-----\nfixture-complete-key\n-----END OPENSSH PRIVATE KEY-----";
    const truncated = "-----BEGIN PRIVATE KEY-----\nfixture-truncated-key";
    const jwt = `eyJ${"a".repeat(14)}.${"b".repeat(14)}.${"c".repeat(14)}`;
    const prefixed = ["AKIA" + "A".repeat(16), "sk_test_" + "b".repeat(16), "npm_" + "c".repeat(24),
      "ghp_" + "d".repeat(24), "sk-proj-" + "e".repeat(24), "xoxb-" + "9".repeat(24)];
    const stdout = await trace({ stdout: `${complete}\n${jwt} ${prefixed.join(" ")} Bearer fixture-bearer-value\n${truncated}` },
      { command: 'tool password="fixture password" client_secret=fixture-client-secret' });
    assert.equal(stdout.status, "ok");
    assert.equal(stdout.outputPreview, "[PRIVATE KEY REDACTED] *** *** *** *** *** *** *** Bearer *** [PRIVATE KEY REDACTED]");
    assert.match(stdout.argsSummary, /password=\*\*\*.*client_secret=\*\*\*/);
    assert.doesNotMatch(stdout.argsSummary, /fixture password|fixture-client-secret/);

    const nested = await trace({ public: { details: [{ secret: "fixture-nested-secret", body: "fixture-nested-body",
      label: "public label", deep: { uninspected: "fixture-too-deep" } }] } },
      { options: { credentials: { label: "fixture-nested-args" }, public: "visible" } });
    assert.match(nested.outputPreview ?? "", /"secret":"\*\*\*".*"body":"\*\*\*".*public label/);
    assert.match(nested.argsSummary, /visible/);
    assert.doesNotMatch(JSON.stringify(nested), /fixture-nested|fixture-too-deep/);

    const failed = await trace({ ok: false, reason: '{"client_secret":"fixture-json-secret"} ' + "x".repeat(260),
      stdout: "fixture-failed-output" }, {}, "pi.mail.read");
    assert.equal(failed.status, "error");
    assert.equal(failed.outputPreview?.length, 240);
    assert.match(failed.outputPreview ?? "", /"client_secret":"\*\*\*"/);
    assert.doesNotMatch(JSON.stringify(failed), /fixture-json-secret|fixture-failed-output/);
  } finally { store.close(); }
});

test("tool traces keep content-bearing successes and arguments out of both stream and trace history", async t => {
  const store = openCompany(fixture(t));
  try {
    store.initializeCompany({ executive: profile("Front"), allowedModels: pool });
    const message = store.submitMessage({ clientId: "stage-a-trace-private", content: "Check private previews" });
    const run = store.startRun({ kind: "chat", messageId: message.id });
    const stream = createStream("private-previews");
    const raw = "fixture-private-body-never-in-a-trace";
    const files = { content: raw, body: raw, html: raw, text: raw, newText: raw, oldText: raw,
      data: raw, base64: raw, pem: raw, cert: raw, key: raw, attachments: [raw] };
    const cases: ReadonlyArray<readonly [string, Obj, unknown, string]> = [
      ["pi.read", { path: "notes.txt" }, raw, `已读取内容（共 ${raw.length} 字符，正文未写入轨迹）`],
      ["pi.attachment.read", { id: "import-fixture" }, { text: raw, returnedChars: raw.length },
        `已读取内容（共 ${raw.length} 字符，正文未写入轨迹）`],
      ["pi.mail.read", { uid: "mail-fixture" }, { text: raw, html: raw, summary: raw }, "已读取邮件正文（轨迹中已隐藏正文）"],
      ["pi.host.app", { action: "clipboard_read" }, { clipboard: raw, stdout: raw }, "已读取剪贴板（轨迹中已隐藏内容）"],
      ["pi.write", { path: "notes.txt" }, { text: raw, message: raw }, "已写入文件"],
      ["pi.edit", { path: "notes.txt" }, { body: raw }, "已更新文件"],
      ["pi.vault.list", {}, [{ password: raw, label: raw }], "已获取密码箱条目摘要（敏感信息已隐藏）"],
    ];
    for (const [tool, args, value, preview] of cases) {
      const reply = await traceToolInvoke(stream, run, "Front", message.segmentId, tool,
        { ...files, ...args }, async () => ({ value }));
      assert.equal(reply.value, value);
      const end = stream.after(0).frames.at(-1);
      assert(end?.kind === "tool.end");
      assert.equal(end.status, "ok");
      assert.equal(end.outputPreview, preview);
    }
    assert.doesNotMatch(JSON.stringify({ stream: stream.after(0).frames, history: stream.recentToolTraces() }), new RegExp(raw));
  } finally { store.close(); }
});

test("chat.history requires a segment for shared lanes and supports unscoped member history", async t => {
  type HistoryCommand = Extract<CoordinationCommand, { kind: "chat.history" }>;
  type MissingSegment<Lane extends "front" | "brain"> =
    { kind: "chat.history"; target: { kind: Lane } } extends HistoryCommand ? false : true;
  const required: [MissingSegment<"front">, MissingSegment<"brain">] = [true, true];
  assert.deepEqual(required, [true, true]);

  const { store, runtime } = environment(t);
  const host = createCompanyOrchestrator(store, runtime);
  const work = createAsyncWork(readOnlyWork(), () => {});
  try {
    store.initializeCompany({ executive: profile("Front"), allowedModels: pool });
    store.ownerCreateDepartment("Delivery", "History scope", profile("Lead"));
    const member = store.chatTargets().find(target => target.kind === "role");
    assert(member?.kind === "role");
    const front = store.submitMessage({ clientId: "stage-a-history-front", content: "Front history" });
    const brain = store.submitMessage({ clientId: "stage-a-history-brain", content: "Brain history",
      segmentId: front.segmentId, chatLane: "brain" });
    const direct = store.submitMessage({ clientId: "stage-a-history-role", content: "Member history", targetRoleId: member.roleId });
    const handle = createCoordinationHandlers(store, runtime, host, work);
    for (const [command, msg] of [
      [{ kind: "chat.history", target: { kind: "front" }, segmentId: front.segmentId, limit: 1 }, front],
      [{ kind: "chat.history", target: { kind: "brain" }, segmentId: front.segmentId }, brain],
      [{ kind: "chat.history", target: { kind: "role", roleId: member.roleId } }, direct],
    ] as const satisfies readonly (readonly [HistoryCommand, typeof front])[]) {
      assert.deepEqual(handle(command), [{ message: store.getMessage(msg.id), result: store.getMessageResult(msg.id) }]);
    }
    assert.deepEqual(handle({ kind: "chat.history", target: { kind: "brain" }, segmentId: front.segmentId, before: brain.id }), []);
    assert.throws(() => store.chatHistory({ kind: "front" }), { code: "bad_request" });
    assert.throws(() => store.chatHistory({ kind: "brain" }), { code: "bad_request" });
  } finally { await work.close(); await host.close(); }
});
