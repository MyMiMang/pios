import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { CompanyError } from "@pios/company";
import { HOST_HANDOFF_RATIO, resolveContextBudget, type ChannelKind, type Cursor, type ModelReceipt, type Run } from "@pios/contracts";
import { createPiWorkspaceConfig } from "@pios/pi-adapter";
import { AGY_MAX_CHARS, allowedTools, RuntimeError, wireName, type AdapterIO, type ExecutionAdapter, type RunBinding, type ToolDefinition } from "@pios/runtime";
import { createRunSession, issue } from "../packages/runtime/src/session.ts";
import { briefing, compileBrief, trimAgyChatPrompt } from "../apps/desktop/brief.ts";
import { computeHandoffFrameHash } from "../apps/desktop/context-handoff.ts";
import { createGateway } from "../apps/desktop/gateway.ts";
import { createCompanyOrchestrator } from "../apps/desktop/orchestrator.ts";
import { definitions, installedTools } from "../apps/desktop/tool-definitions.ts";
import { summarizeToolArgs, summarizeToolOutput } from "../apps/desktop/tool-trace.ts";
import { createWorkerWorktrees } from "../apps/desktop/worker-worktree.ts";
import { chat, file, first, harness, instruction, profile, project, rejects, start, worker } from "./company-support.ts";
import { configure, environment, model, obj, selection, until } from "./runtime-support.ts";

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
function receipt(pick: ModelReceipt["route"]["selected"]): ModelReceipt {
  const usage = { inputTokens: 120, outputTokens: 20 };
  const fast = { requested: pick.fast, dispatched: false, observed: "standard" } as const;
  return {
    route: {
      selected: pick, sent: pick, transport: "openai", providerReportedModel: null, fast,
      accountScope: "fixture" as ModelReceipt["route"]["accountScope"], accountGeneration: 0,
      endpointRef: "fixture" as ModelReceipt["route"]["endpointRef"],
    },
    calls: 1, usage, observations: [{ reportedModel: null, fast, usage }],
  };
}

// 1. Dual-budget compiler + brief.ts:227 top-level ...progress fix + bare chat hard limit
test("dual-budget compiler: Tier 6->5->4 <=75% soft target, top-level progress fix, 100% hard verdict, bare chat no-truncate", t => {
  const system = "安全约束与执行规则".repeat(40);
  const bigProgress = {
    root: { id: "m1", title: "项目", goal: "目标", controlState: "active", rev: 1, extraHuge: "冗余".repeat(8_000) },
    children: [1, 2, 3].map(i => ({
      id: `t-${i}`, title: `任务-${i}`, state: "review", rev: 1, departmentId: "d1",
      owner: { id: `r-${i}`, title: "专员", modelRoute: { provider: "p", model: "m" } },
      result: { id: `art-${i}`, preview: "正文预览".repeat(3_000), truncated: false, level: "checked" },
      subtasks: Array.from({ length: 12 }, (_, k) => ({ id: `sub-${i}-${k}`, title: "子项".repeat(120) })),
      peerReviews: [{ decision: "pass", note: "复核记录".repeat(100) }],
    })),
    dependencies: [{ prerequisite: "t-1", dependent: "t-2", extra: "冗余".repeat(2_000) }],
  };
  const payload = {
    goal: "交付目标", hardConstraints: ["硬约束不可删改"],
    recalledMemories: Array.from({ length: 8 }, (_, i) => ({ title: `记忆${i}`, content: "旧记忆".repeat(400) })),
    recalledMemoriesNotice: "召回说明", otherLaneContext: { summary: "旁路".repeat(1_000) },
    conversationHistory: "历史消息😀".repeat(6_000),
    contextBaseline: {
      learning: {
        company: [{ title: "硬规", kind: "rule", content: "必须遵守".repeat(20) }, { title: "偏好", kind: "preference", content: "非硬规冗余".repeat(2_000) }],
        private: ["私有冗余".repeat(2_000)],
      },
    },
    selfHealContext: "自愈详情".repeat(2_000),
    ownerDecisions: [
      { id: "d1", taskId: "t1", question: "旧问题", selectedOptionId: "a", options: [{ id: "a", label: "旧A" }, { id: "b", label: "旧B" }], ownerAnswer: "旧答复", proposedPlan: "旧方案".repeat(1_500), nextStep: "旧步" },
      { id: "d2", taskId: "t1", question: "最新问题", selectedOptionId: "keep", options: [{ id: "keep", label: "保留最新选项" }, { id: "drop", label: "未选项" }], ownerAnswer: "最新拍板答复", proposedPlan: "新方案", nextStep: "执行最新步" },
    ],
    ...bigProgress,
  };
  const compiled = compileBrief({
    system, payload, channelKind: "antigravity", model: "unknown", capabilities: { canReadArtifact: id => id === "art-1" },
  });
  assert.equal(compiled.status, "fit");
  assert(compiled.chars <= compiled.softChars && compiled.tokens <= compiled.softTokens);
  assert(compiled.appliedTiers.includes(6) && compiled.appliedTiers.includes(5));
  const parsed = obj(JSON.parse(compiled.serialized));
  assert.deepEqual(parsed.hardConstraints, ["硬约束不可删改"]);
  assert.equal("extraHuge" in obj(parsed.root), false);
  const children = parsed.children as Record<string, unknown>[];
  assert.equal(children.length, 3);
  assert.equal("subtasks" in children[0]!, false);
  assert.equal("preview" in obj(children[0]!.result), false);
  assert.deepEqual(obj(children[0]!.result).pointer, { tool: "artifact.read", id: "art-1", offsetBytes: 0 });
  assert.equal("pointer" in obj(children[1]!.result), false);
  assert.equal((parsed.ownerDecisions as Record<string, unknown>[]).at(-1)?.ownerAnswer, "最新拍板答复");

  // Legacy trimAgyChatPrompt also fixes top-level ...progress compaction (brief.ts:227).
  const hugeTopProgress = { ...bigProgress, root: { ...bigProgress.root, extraHuge: "冗余".repeat(60_000) } };
  const legacyParsed = obj(JSON.parse(trimAgyChatPrompt(system, { goal: "目标", ...hugeTopProgress })));
  assert.equal("extraHuge" in obj(legacyParsed.root), false);
  assert.equal("subtasks" in (legacyParsed.children as Record<string, unknown>[])[0]!, false);

  // Between 75% soft target and 100% hard limit with irreducible core -> still returns fit.
  const tight = compileBrief({ system: "s", payload: { goal: "x".repeat(82_000) }, channelKind: "antigravity", model: "gemini-3-pro" });
  assert.equal(tight.status, "fit");
  assert(tight.chars > tight.softChars && tight.chars <= tight.hardChars);

  // CJK token dimension guard under small contextWindowTokens + priorTurns + imagesCount.
  const tokenGuarded = compileBrief({
    system: "系统", payload: { goal: "目标", recalledMemories: [{ title: "m", content: "中文占三字节".repeat(900) }] },
    channelKind: "openai", model: "gpt-4o", contextWindowTokens: 6_000, imagesCount: 1,
    priorTurns: [{ role: "user", text: "前轮中文".repeat(200) }],
  });
  assert.equal(tokenGuarded.status, "fit");
  assert(tokenGuarded.tokens <= tokenGuarded.softTokens);
  assert.equal("recalledMemories" in obj(JSON.parse(tokenGuarded.serialized)), false);

  // Bare chat request exceeding Antigravity 100k hard limit MUST NOT be truncated; fails with context_budget_exceeded.
  const hugeBare = compileBrief({ system, payload: { request: "原话绝不截断" + "A".repeat(AGY_MAX_CHARS) }, channelKind: "antigravity", model: "gemini-3-pro" });
  assert.equal(hugeBare.status, "invalidConfig");
  assert.equal(hugeBare.reason, "context_budget_exceeded");

  const h = environment(t);
  const pick = selection({ provider: "agy", model: "gemini-3-pro" });
  h.store.initializeCompany({ executive: profile("派司", pick), allowedModels: [pick] });
  const runtimeMock = {
    ...h.runtime,
    view: () => ({ ...h.runtime.view(), channels: [{ id: "agy", kind: "antigravity" as const, models: [] }] }),
    staffingOptions: () => [],
  };
  const bareMsg = h.store.submitMessage({ clientId: "bare-oversize", content: "原话" + "B".repeat(AGY_MAX_CHARS) });
  const bareRun = h.store.startRun({ kind: "chat", messageId: bareMsg.id });
  assert.throws(
    () => briefing(h.store, bareRun, h.store.getRoleVersion(bareRun.roleVersionId), [], runtimeMock, []),
    (err: unknown) => err instanceof RuntimeError && err.reason === "context_budget_exceeded",
  );
});

// 2. mission.origin_read: paging, UTF-16 surrogate safety, ledger cursors, strict project binding & trace privacy
test("mission.origin_read: lossless multi-page source & supplement read, UTF-16 surrogate safety, cursor & access guards", async t => {
  const h = environment(t);
  const pick = selection({ provider: "agy", model: "unknown" });
  h.store.initializeCompany({ executive: profile("总控大脑", pick), allowedModels: [pick] });
  const longOrigin = "首部约束" + "甲😀乙🔥丙".repeat(4_500) + "尾部必读";
  const longSupplement = "补充头" + "🌟补充正文".repeat(3_500) + "补充尾";
  const sourceMsg = h.store.submitMessage({ clientId: "long-origin-1", content: longOrigin });
  const sourceChat = h.store.startRun({ kind: "chat", messageId: sourceMsg.id });
  const root = h.store.openMission(sourceChat.id, {
    title: "长原件项目", goal: "原件分页验真", hardConstraints: ["绝不篡改原话"],
    acceptance: [{ id: "facts", requirement: "核对完整原件", check: "校验哈希" }],
    assignments: [{ department: { name: "研发部", kind: "standing", charter: "研发", head: profile("组长", pick) }, task: instruction("组长任务") }],
  });
  const headTask = first(h.store.getMissionTree(root.id).tasks);
  const { supplement: supReceipt } = h.store.acceptMessage({ clientId: "sup-1", content: longSupplement, targetMissionId: root.id, expectedEpoch: root.epoch });
  assert(supReceipt);

  const otherRoot = h.store.openMission(chat(h.store, "另一项目原话").id, {
    title: "另一项目", goal: "隔离", hardConstraints: [], acceptance: [{ id: "facts", requirement: "x", check: "x" }],
    assignments: [{ department: { name: "他部", kind: "standing", charter: "他部", head: profile("他组长", pick) }, task: instruction("他任务") }],
  });
  const otherSupCursor = h.store.acceptMessage({ clientId: "sup-other", content: "他项目补充", targetMissionId: otherRoot.id, expectedEpoch: otherRoot.epoch }).supplement!.cursor;

  // Policy: intrinsic to department head & mission executive; absent on specialist & executive chat.
  const headRun = start(h.store, root, headTask);
  const headRole = h.store.getRoleVersion(headRun.roleVersionId);
  const execRole = h.store.getRole(h.store.getCompany().executiveRoleId).profile;
  const specTask = first(h.store.staffAndAssign(headRun.id, [{ hire: profile("专员", pick), task: instruction("子任务") }]));
  const specRun = start(h.store, root, specTask);
  const specRole = h.store.getRoleVersion(specRun.roleVersionId);
  assert(allowedTools(headRole, headRun.target, []).includes("mission.origin_read"));
  assert(allowedTools(execRole, { kind: "mission", missionId: root.id }, []).includes("mission.origin_read"));
  assert(!allowedTools(specRole, specRun.target, []).includes("mission.origin_read"));
  assert(!allowedTools(execRole, { kind: "chat", messageId: root.sourceMessageId }, []).includes("mission.origin_read"));

  // Rejections: specialist denied, arbitrary messageId rejected, cross-mission/non-existent supplementCursor rejected.
  rejects("denied", () => h.store.readMissionOriginSegment(specRun.id, { target: "source" }));
  rejects("bad_request", () => h.store.readMissionOriginSegment(headRun.id, { messageId: root.sourceMessageId } as unknown as Record<string, never>));
  rejects("not_found", () => h.store.readMissionOriginSegment(headRun.id, { target: "supplement", supplementCursor: otherSupCursor }));
  rejects("not_found", () => h.store.readMissionOriginSegment(headRun.id, { target: "supplement", supplementCursor: 999_999 }));

  // Multi-page lossless source read with surrogate pair boundary validation (maxChars=257 forces surrogate boundary hits).
  let offset = 0, joinedSource = "";
  const loneSurrogate = /(?:^|[^\ud800-\udbff])[\udc00-\udfff]|[\ud800-\udbff](?:$|[^\udc00-\udfff])/;
  for (;;) {
    const page = h.store.readMissionOriginSegment(headRun.id, { target: "source", offsetChars: offset, maxChars: 257 });
    assert.equal(page.target, "source");
    assert.equal(page.supplementCursor, null);
    assert.equal(page.contentHash, sha256(longOrigin));
    assert(!loneSurrogate.test(page.content), "page must never split a UTF-16 surrogate pair");
    joinedSource += page.content;
    if (!page.hasMore) break;
    assert(page.nextOffsetChars > offset);
    offset = page.nextOffsetChars;
  }
  assert.equal(joinedSource, longOrigin);

  // Partial supplement read persists cursor in events table and never leaks body into events or tool-trace.
  const supPage1 = h.store.readMissionOriginSegment(headRun.id, { target: "supplement", supplementCursor: supReceipt.cursor, offsetChars: 0, maxChars: 512 });
  assert.equal(supPage1.contentHash, sha256(longSupplement));
  assert.equal(supPage1.hasMore, true);
  assert(!loneSurrogate.test(supPage1.content));
  const cursors = h.store.missionOriginReadCursors(root.id, root.epoch, "task", headTask.id, headTask.rev);
  assert.equal(cursors.source, longOrigin.length);
  assert.equal(cursors.supplements[String(supReceipt.cursor)], supPage1.nextOffsetChars);
  const originEvents = h.store.getEventsAfter(0 as Cursor, 500).events.filter(e => e.kind === "mission.origin_read");
  assert(originEvents.length >= 2 && originEvents.every(e => !JSON.stringify(e).includes("首部约束") && !JSON.stringify(e).includes("补充头")));

  assert(!summarizeToolArgs({ target: "supplement", supplementCursor: supReceipt.cursor, offsetChars: 0, maxChars: 512 }, "mission.origin_read").includes("补充头"));
  const traceSummary = summarizeToolOutput(supPage1, "mission.origin_read");
  assert.equal(traceSummary.failed, false);
  assert(!traceSummary.preview.includes("补充头") && /已分段读取项目原件/.test(traceSummary.preview));

  // briefing() folds oversized head origin & supplement into lossless mission.origin_read pointers with persisted readCursor.
  const runtimeMock = {
    ...h.runtime,
    view: () => ({ ...h.runtime.view(), channels: [{ id: "agy", kind: "antigravity" as const, models: [] }] }),
    staffingOptions: () => [],
  };
  const headBrief = briefing(h.store, headRun, headRole, allowedTools(headRole, headRun.target, []), runtimeMock, [], undefined, undefined, undefined, {
    supplements: h.store.missionSupplementsForRun(headRun.id).entries, contextWindowTokens: 16_000,
  });
  const headPrompt = obj(JSON.parse(headBrief.prompt));
  assert.equal("ownerOriginalRequest" in headPrompt, false);
  const ownerPtr = obj(headPrompt.ownerOriginPointer);
  assert.deepEqual([ownerPtr.truncated, ownerPtr.totalChars, ownerPtr.contentHash, ownerPtr.readCursor], [true, longOrigin.length, sha256(longOrigin), longOrigin.length]);
  assert.deepEqual(ownerPtr.pointer, { tool: "mission.origin_read", target: "source", offsetChars: longOrigin.length, maxChars: 8_000 });
  const supPtr = obj(obj((headPrompt.missionSupplements as Record<string, unknown>[])[0]).request);
  assert.deepEqual(supPtr.pointer, {
    tool: "mission.origin_read", target: "supplement", supplementCursor: supReceipt.cursor, offsetChars: supPage1.nextOffsetChars, maxChars: 8_000,
  });

  // Gateway rejects messageId via schema validation and routes valid mission.origin_read calls.
  const names = allowedTools(headRole, headRun.target, []);
  const gw = createGateway(h.store, h.runtime, { run: headRun, controller: new AbortController(), pending: new Set(), ended: Promise.resolve() },
    new Map(), definitions(names, installedTools([])), installedTools([]));
  const ctx = {
    instanceId: h.store.instanceId, companyId: h.store.getCompany().id, missionId: root.id, missionEpoch: root.epoch,
    target: headRun.target, targetRev: headRun.targetRev, runId: headRun.id, attempt: headRun.attempt,
    execSessionId: headRun.execSessionId, roleId: headRun.roleId, roleVersionId: headRun.roleVersionId, role: headRole,
    depth: 1 as const, modelRoute: { selected: pick, sent: pick, transport: "openai" as const, providerReportedModel: null,
      fast: { requested: false, dispatched: false, observed: "unconfirmed" as const },
      accountScope: "fixture" as ModelReceipt["route"]["accountScope"], accountGeneration: 0,
      endpointRef: "fixture" as ModelReceipt["route"]["endpointRef"] },
    accountGeneration: 0, toolWhitelist: names, workspaceRoot: "/tmp", abortSignal: new AbortController().signal, oneShot: false,
  };
  await assert.rejects(gw.invoke(ctx, "mission.origin_read", { messageId: root.sourceMessageId }), (e: unknown) => e instanceof CompanyError && e.code === "bad_request");
  assert.equal(obj((await gw.invoke(ctx, "mission.origin_read", { target: "source", offsetChars: 0, maxChars: 256 })).value).totalChars, longOrigin.length);
});

// 3. Capability-aware zero-escalation pointerization: artifact.read scope + importedFiles vs materials
test("capability-aware pointerization: zero escalation on artifact.read and importedFiles vs materials", t => {
  const { store } = harness(t);
  const p = project(store, "跨部门权限");
  const wA = worker(store, p);
  const artA = store.submitArtifact(wA.employee.id, { ...file("A正文".repeat(1_000)), title: "部门A成品" });
  store.verifyArtifact(artA.id, { level: "checked" });
  const pick = p.head.modelSnapshot;
  const execRun = start(store, p.root);
  const deptBTask = store.assignDepartment(execRun.id, {
    department: { name: "部门B", kind: "standing", charter: "B", head: profile("B组长", pick) }, task: instruction("B任务"),
  });
  const headB = start(store, p.root, deptBTask);
  const specBTask = first(store.staffAndAssign(headB.id, [{ hire: { ...profile("B专员", pick), toolCaps: ["artifact.read"] }, task: instruction("B子任务") }]));
  const specB = start(store, p.root, specBTask);

  assert.equal(store.canReadArtifact(wA.employee.id, artA.id), true);
  assert.equal(store.canReadArtifact(p.head.id, artA.id), true);
  assert.equal(store.canReadArtifact(execRun.id, artA.id), true);
  assert.equal(store.canReadArtifact(specB.id, artA.id), false);
  assert.equal(store.canReadArtifact(headB.id, artA.id), false);

  const artPayload = {
    goal: "交付",
    prerequisites: [{ title: "前置", result: { id: artA.id, preview: "前置大段".repeat(3_000), truncated: false } }],
    assignment: { id: "t", title: "任务", instructions: "指令", prior: [{ id: artA.id, preview: "历史草稿".repeat(3_000), version: 1, kind: "draft" }] },
    original: { id: artA.id, preview: "续改原件".repeat(3_000), truncated: false },
  };
  const authorized = compileBrief({
    system: "s", payload: artPayload, channelKind: "openai", model: "gpt-4o", contextWindowTokens: 12_000,
    capabilities: { canReadArtifact: id => store.canReadArtifact(wA.employee.id, id as typeof artA.id) },
  });
  assert.equal(authorized.status, "fit");
  const authParsed = obj(JSON.parse(authorized.serialized));
  assert.deepEqual(obj((authParsed.prerequisites as Record<string, unknown>[])[0]!.result).pointer, { tool: "artifact.read", id: artA.id, offsetBytes: 0 });
  assert.deepEqual(obj((obj(authParsed.assignment).prior as Record<string, unknown>[])[0]).pointer, { tool: "artifact.read", id: artA.id, offsetBytes: 0 });
  assert.deepEqual(obj(authParsed.original).pointer, { tool: "artifact.read", id: artA.id, offsetBytes: 0 });

  for (const caps of [{ canReadArtifact: (id: string) => store.canReadArtifact(specB.id, id as typeof artA.id) }, {}]) {
    const denied = compileBrief({ system: "s", payload: artPayload, channelKind: "openai", model: "gpt-4o", contextWindowTokens: 12_000, capabilities: caps });
    assert.equal(denied.status, "fit");
    assert(!denied.serialized.includes("artifact.read"));
  }

  const chatPayload = {
    request: "请阅读附件和材料",
    importedFiles: [{ id: "imp-1", name: "a.txt", mediaType: "text/plain", sizeBytes: 40_000, content: "附件内容".repeat(5_000), truncated: false }],
    materials: [{ id: artA.id, preview: "材料预览".repeat(5_000), truncated: false }],
  };
  const withAttach = compileBrief({ system: "s", payload: chatPayload, channelKind: "openai", model: "gpt-4o", contextWindowTokens: 10_000, capabilities: { canReadAttachment: true } });
  assert.equal(withAttach.status, "fit");
  const waParsed = obj(JSON.parse(withAttach.serialized));
  assert.deepEqual(obj((waParsed.importedFiles as Record<string, unknown>[])[0]).pointer, { tool: "pi.attachment.read", id: "imp-1", offsetChars: 0, maxChars: 8_000 });
  const mat0 = obj((waParsed.materials as Record<string, unknown>[])[0]);
  assert.equal("pointer" in mat0, false);
  assert(!JSON.stringify(mat0).includes("pi.attachment.read"));

  const withoutAttach = compileBrief({ system: "s", payload: chatPayload, channelKind: "openai", model: "gpt-4o", contextWindowTokens: 10_000, capabilities: { canReadAttachment: false } });
  assert.equal(withoutAttach.status, "fit");
  assert(!withoutAttach.serialized.includes("pi.attachment.read"));
});

const sessionTools = ["task.view", "task.handoff"].map(name => ({ name, description: "Fixture", inputSchema: { type: "object" } })) satisfies ToolDefinition[];
function openSession(kind: ChannelKind, perform: (io: AdapterIO) => Promise<void>, contextWindowTokens = 1_000) {
  const m = { provider: "fixture", model: "fixture", thinking: null, fast: false } as const;
  const abortSignal = new AbortController().signal;
  const role = { id: "version", roleId: "role", kind: "head", modelRoute: m, toolCaps: [] } as unknown as RunBinding["role"];
  const run = {
    id: "run", roleId: role.roleId, roleVersionId: role.id, target: { kind: "task", taskId: "task" },
    targetRev: 1, execSessionId: "session", attempt: 1, missionId: "mission", missionEpoch: 1, modelSnapshot: m, state: "running",
  } as unknown as Run;
  const account = {
    channel: { kind, id: "fixture", models: [] }, capabilities: { supportsAbort: true, supportsTools: true },
    sent: m, entry: { scope: "test", profile: { id: "test" } }, generation: 1, signal: abortSignal,
    assertCurrent() {}, release() {}, proxy: null,
  };
  const adapter: ExecutionAdapter = {
    id: "fixture", capabilities: () => account.capabilities as never,
    async *execute(_ctx, _sig, io) { await perform(io); yield { kind: "finished", outcome: "success" }; },
  };
  const ctx = issue("instance", {
    companyId: "company" as RunBinding["companyId"], run, role, tools: sessionTools.map(x => x.name),
    abortSignal, oneShot: false, ephemeral: false, assertLive() {}, handoffSupported: true, freshSession: true, contextWindowTokens,
  }, {
    account: account as never, files: {} as never, attempt: { cwd: process.cwd(), dispose() {} } as never,
    adapter, timeoutMs: 5_000, assertLive() {}, stop: new AbortController(),
  });
  return createRunSession(ctx);
}

// 4a. Session-level 5-condition safe-point verification (positive + all anti-cases)
test("host_handoff 5-condition safe-point: exhausted API triggers; 0-tool, failed-tool, ratio<0.90, and unexhausted API reject", async () => {
  const spec = resolveContextBudget("openai", "fixture", 1_000);
  const budgetTokens = spec.contextWindowTokens - spec.maxOutputTokens - spec.reserveTokens;
  const above90 = Math.ceil(budgetTokens * HOST_HANDOFF_RATIO) + 5;
  const between85And90 = Math.floor(budgetTokens * 0.87);

  let adoptedCount = 0, apiTurn = 0;
  const okSession = openSession("openai", async io => {
    apiTurn++;
    io.dispatched(false);
    if (apiTurn === 1) {
      await io.tool("c1", wireName("task.view"), {});
      io.liveUsage?.({ inputTokens: above90, outputTokens: 0 });
      io.markCompactionExhausted?.();
    }
    io.observed(null, null, { inputTokens: above90, outputTokens: 1 }, { inputTokens: above90, outputTokens: 1 });
  });
  const okRes = await okSession.execute({
    system: "s", prompt: "p", tools: sessionTools,
    async invoke() { return { value: { ok: true, items: [1] } }; },
    onDelta() {},
    onHostHandoff(state) {
      adoptedCount++;
      assert.equal(state.successfulBusinessToolCount, 1);
      assert((state.budget.ratio ?? 0) >= HOST_HANDOFF_RATIO);
      return true;
    },
  });
  assert.deepEqual([adoptedCount, okRes.hostHandedOff, apiTurn], [1, true, 2]);

  // Anti-cases: 0 tools, only failed tools, ratio<0.90, unexhausted direct API.
  let called = 0;
  await assert.rejects(openSession("codex", async io => {
    io.dispatched(false);
    io.liveUsage?.({ inputTokens: above90, outputTokens: 0 });
    io.observed(null, null, { inputTokens: above90, outputTokens: 1 }, { inputTokens: above90, outputTokens: 1 });
  }).execute({
    system: "s", prompt: "p", tools: sessionTools, async invoke() { return { value: { ok: true } }; },
    onDelta() {}, onHostHandoff() { called++; return true; },
  }), /context_too_long/);

  for (const badVal of [{ ok: false, error: "fail" }, { denied: true }, { success: false }, { isError: true }]) {
    let badTurn = 0;
    await assert.rejects(openSession("codex", async io => {
      badTurn++;
      io.dispatched(false);
      if (badTurn === 1) await io.tool("bad1", wireName("task.view"), {});
      io.liveUsage?.({ inputTokens: above90, outputTokens: 0 });
      io.observed(null, null, { inputTokens: above90, outputTokens: 1 }, { inputTokens: above90, outputTokens: 1 });
    }).execute({
      system: "s", prompt: "p", tools: sessionTools, async invoke() { return { value: badVal }; },
      onDelta() {}, onHostHandoff() { called++; return true; },
    }), /context_too_long/);
  }

  let lowTurn = 0;
  await assert.rejects(openSession("codex", async io => {
    lowTurn++;
    io.dispatched(false);
    if (lowTurn === 1) await io.tool("ok1", wireName("task.view"), {});
    io.liveUsage?.({ inputTokens: between85And90, outputTokens: 0 });
    io.observed(null, null, { inputTokens: between85And90, outputTokens: 1 }, { inputTokens: between85And90, outputTokens: 1 });
  }).execute({
    system: "s", prompt: "p", tools: sessionTools, async invoke() { return { value: { ok: true } }; },
    onDelta() {}, onHostHandoff() { called++; return true; },
  }), /context_too_long/);

  const unexRes = await openSession("openai", async io => {
    io.dispatched(false);
    await io.tool("ok1", wireName("task.view"), {});
    io.liveUsage?.({ inputTokens: above90, outputTokens: 0 });
    io.observed(null, null, { inputTokens: above90, outputTokens: 1 }, { inputTokens: above90, outputTokens: 1 });
  }).execute({
    system: "s", prompt: "p", tools: sessionTools, async invoke() { return { value: { ok: true } }; },
    onDelta() {}, onHostHandoff() { called++; return true; },
  });
  assert.equal(called, 0);
  assert.equal(unexRes.hostHandedOff, undefined);
});

const hostHandoffCli = String.raw`
const fs = require('node:fs'), { join } = require('node:path');
const [mode, log, finalJson] = process.argv.slice(1);
const send = value => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...value }) + '\n');
const record = value => fs.appendFileSync(log, JSON.stringify(value) + '\n');
let thread, turn, model, worktree, opened = 0;
const update = (method, value) => send({ method, params: { threadId: thread, ...value } });
const usage = inputTokens => update('thread/tokenUsage/updated', { tokenUsage: { last: { inputTokens, outputTokens: 2 } } });
const complete = () => update('turn/completed', { turn: { id: turn, status: 'completed' } });
const tool = (id, name, args) => send({ id, method: 'item/tool/call', params: { threadId: thread, turnId: turn, callId: String(id), tool: name, arguments: args } });
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const row = JSON.parse(line), p = row.params;
  if (row.result && row.id >= 100) {
    if (row.id === 100) { usage(170000); update('item/agentMessage/delta', { turnId: turn, delta: '继续输出' }); return complete(); }
    if (row.id === 201) {
      const parsed = JSON.parse(row.result.contentItems[0].text);
      return tool(202, 'task__report', { result: parsed.id, completeMission: true });
    }
    return complete();
  }
  if (!p || row.id == null) return;
  const done = result => send({ id: row.id, result });
  if (row.method === 'initialize') return done({});
  if (row.method === 'model/list') return done({ data: ['worker', 'parent'].map(id => ({ id, model: id, inputModalities: ['text'], supportedReasoningEfforts: [] })) });
  if (row.method === 'thread/start' || row.method === 'thread/resume') {
    thread = p.threadId || require('node:crypto').randomUUID(); model = p.model;
    record({ method: row.method, thread, model });
    return done({ thread: { id: thread }, model });
  }
  if (row.method !== 'turn/start') return;
  turn = 'turn-' + ++opened;
  const prompt = p.input[0].text;
  done({ turn: { id: turn } });
  if (mode === 'head_sup') {
    if (model !== 'parent') return;
    record({ model, prompt });
    if (prompt.includes('【上下文交棒】')) { usage(170000); update('item/agentMessage/delta', { turnId: turn, delta: '无视交棒' }); return complete(); }
    const data = JSON.parse(prompt);
    if (!data.isContinuation && data.missionSupplements && !fs.existsSync(log + '.handed')) {
      fs.writeFileSync(log + '.handed', '1'); usage(170000); return tool(100, 'task__view', {});
    }
    return tool(201, 'artifact__submit', JSON.parse(finalJson));
  }
  if (model !== 'worker') return;
  record({ model, prompt, thread });
  if (prompt.includes('【上下文交棒】')) { usage(170000); update('item/agentMessage/delta', { turnId: turn, delta: '无视交棒' }); return complete(); }
  const data = JSON.parse(prompt);
  worktree = data.gitWorkspace.worktreePath;
  if (mode === 'loop') { usage(170000); return tool(100, 'text__count', { text: 'noop' }); }
  const filePath = join(worktree, 'progress.txt');
  if (data.isContinuation && fs.existsSync(filePath)) {
    if (fs.readFileSync(filePath, 'utf8') !== 'saved-by-host') throw Error('missing saved worktree state');
    return tool(104, 'artifact__submit', JSON.parse(finalJson));
  }
  fs.writeFileSync(filePath, 'saved-by-host');
  usage(170000);
  return tool(100, 'text__count', { text: 'work-done' });
});
`;

async function runHostHandoffE2E(t: TestContext, mode: "recover" | "loop" | "head_sup") {
  let close = async () => {};
  t.after(() => close());
  const finalDoc = { artifact: { title: "终稿", kind: "deliverable", mediaType: "text/plain", content: "已完成" } };
  let log = "";
  const h = environment(t, {
    signedInCli: true,
    program: () => ({ file: process.execPath, args: ["-e", hostHandoffCli, mode, log, JSON.stringify(finalDoc)] }),
  });
  const { store, runtime, writer, f } = h;
  const base = realpathSync(f.testBase), repository = join(base, "repo");
  log = join(base, "cli.log");
  const wModel = model("worker", { requiresIsolatedHome: true, nativeExecution: true });
  const pModel = model("parent", { requiresIsolatedHome: true, nativeExecution: true });
  const pick = selection({ model: "parent" }), wPick = selection({ model: "worker" });
  await configure(runtime, { id: "loop", kind: "codex", models: [wModel, pModel] });
  store.initializeCompany({ executive: profile("总控", pick), allowedModels: [pick, wPick] });
  const dept = store.ownerCreateDepartment("研发组", "交付", profile("组长", pick));
  const root = store.openMission(chat(store, "原话").id, {
    title: "宿主交棒测试", goal: "完成交付", hardConstraints: ["离线"],
    acceptance: [{ id: "facts", requirement: "交付", check: "验真" }],
    assignments: [{ department: { reuse: dept.id }, task: instruction("组长任务") }],
  });
  const headTask = first(store.getMissionTree(root.id).tasks);
  let targetTaskId = headTask.id, supplementCursor: number | null = null;
  if (mode === "head_sup") {
    supplementCursor = store.acceptMessage({ clientId: "head-sup", content: "关键补充要求：务必写明版本号", targetMissionId: root.id, expectedEpoch: root.epoch }).supplement!.cursor;
  } else {
    const lead = start(store, root, headTask);
    const specTask = first(store.staffAndAssign(lead.id, [{ hire: { ...profile("专员", wPick), toolCaps: ["text.count", "pi.read"] }, task: instruction("专员任务") }]));
    store.settleModelRun(lead.id, { text: "已派工", receipt: receipt(pick) }, { type: "yield" });
    targetTaskId = specTask.id;
  }
  mkdirSync(repository);
  const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
  git(repository, "init", "-b", "main");
  git(repository, "config", "user.name", "PiOS Fixture");
  git(repository, "config", "user.email", "fixture@example.invalid");
  git(repository, "commit", "--allow-empty", "-m", "base");
  const workspace = createPiWorkspaceConfig(writer);
  workspace.set(repository);
  const worktrees = createWorkerWorktrees(writer.root, workspace);
  const scheduler = createCompanyOrchestrator(store, runtime, [], undefined, undefined, undefined, {
    workspace, worktrees, selfHeal: { backoffMs: [5, 5] },
  });
  close = scheduler.close;
  scheduler.scheduleMission(root.id);
  const runs = () => store.getMissionTree(root.id).runs.filter(r => r.target.kind === "task" && r.target.taskId === targetTaskId);
  const events = () => store.getEventsAfter(0 as Cursor, 500).events.filter(e => e.missionId === root.id);
  const cliLog = () => readFileSync(log, "utf8").trim().split("\n").map(line => obj(JSON.parse(line)));
  return { store, root, headTask, targetTaskId, supplementCursor, worktrees, git, repository, runs, events, cliLog };
}

// 4b. E2E CLI host_handoff + worktree preservation + fresh continuation + zero-progress frameHash breaker
test("host_handoff E2E: CLI ignores handoff nudge at >=90% -> host saves worktree & checked draft -> fresh thread completes", async t => {
  const h = await runHostHandoffE2E(t, "recover");
  await until(() => h.runs()[1]?.state === "succeeded", 10_000);
  const [run1, run2] = h.runs();
  assert(run1 && run2);
  assert.deepEqual([run1.state, run1.checkpoint?.kind, run1.checkpoint?.trigger, run1.checkpoint?.phase], ["succeeded", "host_handoff", "host_rotate", "rotating"]);
  assert(run1.checkpoint?.frameHash?.length === 64);

  const handoffEv = first(h.events().filter(e => e.kind === "task.handoff"));
  assert.deepEqual([handoffEv.payload.runId, handoffEv.payload.trigger, handoffEv.payload.phase], [run1.id, "host_rotate", "rotating"]);
  const draft = h.store.getMissionTree(h.root.id).artifacts.find(a => a.id === handoffEv.payload.artifactId);
  assert(draft?.kind === "draft" && draft.verificationLevel === "checked");

  const entry = h.worktrees.forTask(h.targetTaskId);
  assert(entry && h.git(entry.worktreePath, "show", "HEAD:progress.txt") === "saved-by-host");
  const starts = h.cliLog().filter(x => x.method === "thread/start" && x.model === "worker");
  assert.equal(starts.length, 2);
  assert.notEqual(starts[0]?.thread, starts[1]?.thread);
  assert.equal(h.store.getMissionTree(h.root.id).incidents.length, 0);
});

test("host_handoff zero-progress frameHash circuit breaker stops identical consecutive host_handoff immediately", async t => {
  const h1 = computeHandoffFrameHash({ taskFingerprint: "t1", worktreeHead: "abc", dirtyFiles: ["b.ts", "a.ts"], draftCount: 0, originReadCursors: { source: 0, supplements: {} } });
  const h2 = computeHandoffFrameHash({ taskFingerprint: "t1", worktreeHead: "abc", dirtyFiles: ["a.ts", "b.ts"], draftCount: 0, originReadCursors: { source: 0, supplements: {} } });
  const h3 = computeHandoffFrameHash({ taskFingerprint: "t1", worktreeHead: "abc", dirtyFiles: ["a.ts", "b.ts"], draftCount: 0, originReadCursors: { source: 8_000, supplements: {} } });
  assert.equal(h1, h2);
  assert.notEqual(h1, h3);

  const h = await runHostHandoffE2E(t, "loop");
  await until(() => h.runs().length >= 2 && h.runs()[1]?.state === "failed", 10_000);
  const [run1, run2] = h.runs();
  assert.deepEqual([run1?.state, run1?.checkpoint?.kind, run2?.state, run2?.failureKey], ["succeeded", "host_handoff", "failed", "circuit_open"]);
  assert.equal(h.events().filter(e => e.kind === "task.handoff").length, 1);
});

// 5. handoff never consumes supplementThrough (ledger guard + E2E head host_handoff -> continuation -> normal consume)
test("handoff never consumes supplementThrough; continuation leaves unread supplement for normal attempt consumption", async t => {
  const { store } = harness(t);
  const p = project(store, "补充不丢失");
  const supCursor = store.acceptMessage({ clientId: "sup-ledger", content: "必须保留给续跑后消费", targetMissionId: p.root.id, expectedEpoch: p.root.epoch }).supplement!.cursor;
  assert.equal(store.missionSupplementsForRun(p.head.id).through, supCursor);

  store.settleModelRun(
    p.head.id,
    { text: "交棒", receipt: receipt(p.head.modelSnapshot), supplementThrough: supCursor },
    { type: "handoff", trigger: "host_rotate", phase: "rotating", checkpoint: { kind: "host_handoff", frameHash: "hash-1", summary: "交棒", nextStep: "续跑" } },
  );
  assert.equal(store.getEventsAfter(0 as Cursor, 500).events.filter(e => e.missionId === p.root.id && e.kind === "mission.supplement_consumed").length, 0);
  const nextHead = start(store, p.root, p.parent);
  assert.equal(store.missionSupplementsForRun(nextHead.id).through, supCursor);
  assert.equal(store.missionSupplementsForRun(nextHead.id).entries[0]?.message.content, "必须保留给续跑后消费");

  const e2e = await runHostHandoffE2E(t, "head_sup");
  await until(() => e2e.store.getMission(e2e.root.id).controlState === "completed", 12_000);
  const headRuns = e2e.runs();
  assert(headRuns.length >= 3 && headRuns[0]?.checkpoint?.kind === "host_handoff");
  const missionEvents = e2e.events();
  const handoffSeq = first(missionEvents.filter(e => e.kind === "task.handoff")).seq;
  const consumed = missionEvents.filter(e => e.kind === "mission.supplement_consumed");
  assert.equal(consumed.length, 1);
  assert(consumed[0]!.seq > handoffSeq && consumed[0]!.entityId !== headRuns[0]!.id && consumed[0]!.payload.through === e2e.supplementCursor);

  const prompts = e2e.cliLog().filter(x => x.model === "parent" && typeof x.prompt === "string" && String(x.prompt).startsWith("{"));
  const normalPromptsWithSup = prompts.filter(x => {
    const parsed = obj(JSON.parse(String(x.prompt)));
    return !parsed.isContinuation && JSON.stringify(parsed.missionSupplements ?? []).includes("关键补充要求：务必写明版本号");
  });
  assert(normalPromptsWithSup.length >= 2);
});
