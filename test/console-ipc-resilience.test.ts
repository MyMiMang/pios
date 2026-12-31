import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type {
  CompanyEventEnvelope, ConsoleSnapshot, EventPage, Id, InboxMessage, MessageId, Mission,
  MissionId, RunId, SegmentId, UtcMillis,
} from "@pios/contracts";
import { createHostTransport } from "../apps/console/src/api/client.ts";
import { emptyHostSnapshot } from "../apps/console/src/api/host-projection.ts";
import {
  classifyIpcErrorLayer, ConsoleApiError, isLocalIpcErrorCode, isNetworkFailureCode,
  mapErrorCodeToChinese, parseIpcEnvelope, parseRawInvokeError, persistentFailureCode,
  type CommandErrorContext,
} from "../apps/console/src/api/ipc-errors.ts";
import {
  createErrorToastThrottle, createPriorityChannelGate, createReconnectToastGate,
  createResyncScheduler, DESKTOP_MAX_READ_CONCURRENCY, REMOTE_MAX_READ_CONCURRENCY,
  type ResyncTask, type ResyncWave,
} from "../apps/console/src/api/resync-scheduler.ts";
import type { StreamDraft } from "../apps/console/src/api/types.ts";
import {
  computeFullJitterBackoffMs, createLiveSyncMachine, type EventTargetLike,
  type VisibilityTargetLike,
} from "../apps/console/src/state/live-sync-machine.ts";
import {
  classifyStreamRecovery, executeStreamRecovery, shouldRunFullResync,
  type LiveResyncReason,
} from "../apps/console/src/state/useHostLiveSync.ts";
import { buildFullResyncTasks, type ResyncRefreshTargets } from "../apps/console/src/state/useResyncHandlers.ts";

const consoleRoot = fileURLToPath(new URL("../apps/console", import.meta.url));
const BASE_SNAP = emptyHostSnapshot();

function makeEvent(seq: number): CompanyEventEnvelope {
  return {
    seq,
    eventId: `ev-${seq}` as Id<"event">,
    companyId: BASE_SNAP.company.id,
    missionId: null,
    entityType: "message",
    entityId: `msg-${seq}`,
    entityRev: 1,
    kind: "message.replied",
    safeSummary: `msg-${seq}`,
    payload: {},
    createdAt: (1_700_000_000_000 + seq) as UtcMillis,
  };
}

function makeFakeTarget(): {
  readonly target: EventTargetLike;
  readonly emit: (type: string) => void;
  readonly listenerCount: (type?: string) => number;
} {
  const map = new Map<string, Set<() => void>>();
  return {
    target: {
      addEventListener(type, fn) {
        let set = map.get(type);
        if (!set) { set = new Set(); map.set(type, set); }
        set.add(fn);
      },
      removeEventListener(type, fn) { map.get(type)?.delete(fn); },
    },
    emit(type) { for (const fn of [...(map.get(type) ?? [])]) fn(); },
    listenerCount(type) {
      if (type) return map.get(type)?.size ?? 0;
      let total = 0;
      for (const set of map.values()) total += set.size;
      return total;
    },
  };
}

function makeMission(id: string): Mission {
  return {
    id: id as MissionId, depth: 0, companyId: BASE_SNAP.company.id, executiveRoleId: BASE_SNAP.executive.id,
    sourceMessageId: "msg-src" as MessageId, title: `项目 ${id}`, goal: "测试并发限流",
    acceptance: [], hardConstraints: [], rev: 1, epoch: 1, controlState: "active", resultArtifactId: null,
  };
}

test("1. 同 bootId 单次瞬断不触发 fullResync 风暴、不清空 drafts，仅走增量追平", async () => {
  assert.equal(classifyStreamRecovery({ bootChanged: true, reconnected: false, gap: false }), "boot");
  assert.equal(classifyStreamRecovery({ bootChanged: false, reconnected: true, gap: false }), "reconnect");
  assert.equal(classifyStreamRecovery({ bootChanged: false, reconnected: false, gap: true }), "gap");
  assert.equal(classifyStreamRecovery({ bootChanged: false, reconnected: false, gap: false }), null);
  assert.equal(shouldRunFullResync("reconnect"), false);
  assert.equal(shouldRunFullResync(null), false);
  assert.equal(shouldRunFullResync("boot"), true);
  assert.equal(shouldRunFullResync("gap"), true);

  const draft: StreamDraft = {
    key: "run-1:1", runId: "run-1" as RunId, attempt: 1, messageId: "msg-1" as MessageId,
    missionId: null, text: "正在流式生成的回复内容",
  };
  const drafts = new Map<string, StreamDraft>([[draft.key, draft]]);
  let flushCount = 0, clearHostActionsCount = 0, fullResyncCalls = 0, reconcileCalls = 0, cursor = 10;
  const lostReasons: LiveResyncReason[] = [];
  const incrementalBatches: Array<{ readonly outageDurationMs: number; readonly count: number }> = [];
  const eventPagesRequested: Array<{ readonly cursor: number; readonly waitMs: number | undefined }> = [];

  const outcome = await executeStreamRecovery({
    reason: "reconnect", bootChanged: false, outageDurationMs: 900, initialized: true,
    drafts, flushDrafts: () => { flushCount += 1; }, clearHostActions: () => { clearHostActionsCount += 1; },
    emitStreamLost: r => { lostReasons.push(r); },
    getEventCursor: () => cursor, setEventCursor: next => { cursor = next; },
    eventsAfter: async (c, waitMs): Promise<EventPage> => {
      eventPagesRequested.push({ cursor: c, waitMs });
      return { events: [makeEvent(11), makeEvent(12)], nextCursor: 12, hasMore: false, watermark: 12 };
    },
    onReconcile: async () => { reconcileCalls += 1; return 12; },
    onIncrementalRecover: async meta => {
      incrementalBatches.push({ outageDurationMs: meta.outageDurationMs, count: meta.events.length });
      return 12;
    },
    onFullResync: async () => { fullResyncCalls += 1; return 99; },
  });

  assert.deepEqual(outcome, { mode: "incremental", skipCurrentFrames: false });
  assert.equal(fullResyncCalls, 0, "同 bootId 瞬断绝不触发 fullResync");
  assert.equal(reconcileCalls, 0, "由 onIncrementalRecover 统一承接单次受控对账");
  assert.equal(drafts.size, 1, "同 bootId 瞬断绝不清空进行中 drafts");
  assert.equal(drafts.get(draft.key)?.text, "正在流式生成的回复内容");
  assert.equal(flushCount, 0);
  assert.equal(clearHostActionsCount, 0);
  assert.deepEqual(lostReasons, []);
  assert.deepEqual(eventPagesRequested, [{ cursor: 10, waitMs: 0 }]);
  assert.equal(cursor, 12);
  assert.deepEqual(incrementalBatches, [{ outageDurationMs: 900, count: 2 }]);

  for (const reason of ["boot", "gap"] as const) {
    const bootDrafts = new Map<string, StreamDraft>([[draft.key, draft]]);
    let bootFullCalls = 0, bootClearActions = 0, bootCursor = 12;
    const bootLost: LiveResyncReason[] = [];
    const bootOutcome = await executeStreamRecovery({
      reason, bootChanged: reason === "boot", outageDurationMs: 4200, initialized: true,
      drafts: bootDrafts, flushDrafts: () => {}, clearHostActions: () => { bootClearActions += 1; },
      emitStreamLost: r => { bootLost.push(r); },
      getEventCursor: () => bootCursor, setEventCursor: next => { bootCursor = next; },
      onReconcile: async () => 12,
      onFullResync: async () => { bootFullCalls += 1; return 55; },
    });
    assert.deepEqual(bootOutcome, { mode: "full", skipCurrentFrames: true });
    assert.equal(bootFullCalls, 1);
    assert.equal(bootDrafts.size, 0);
    assert.equal(bootClearActions, 1);
    assert.deepEqual(bootLost, [reason]);
    assert.equal(bootCursor, 55);
  }
});

test("2. 真重启/断层分级限流：Critical -> Visible -> Background 三波次、并发严格 <=4/<=3 且去重可取消", async () => {
  for (const [topology, cap] of [["desktop", DESKTOP_MAX_READ_CONCURRENCY], ["remote", REMOTE_MAX_READ_CONCURRENCY]] as const) {
    let active = 0, maxActive = 0, capturedCursor = 0;
    const timeline: Array<{ readonly phase: "start" | "end"; readonly wave: ResyncWave; readonly key: string }> = [];
    const execCount = new Map<string, number>();

    const makeStub = (wave: ResyncWave, key: string) => async () => {
      execCount.set(key, (execCount.get(key) ?? 0) + 1);
      active += 1;
      if (active > maxActive) maxActive = active;
      timeline.push({ phase: "start", wave, key });
      await new Promise(r => setTimeout(r, 8));
      timeline.push({ phase: "end", wave, key });
      active -= 1;
    };

    const targets: ResyncRefreshTargets = {
      refreshProjectionFull: async () => { await makeStub("critical", "projection.full")(); return 88; },
      refreshPermissions: makeStub("critical", "permissions"),
      refreshChatApprovals: makeStub("critical", "piSession.chatApprovals"),
      refreshDesktop: makeStub("visible", "desktop"),
      refreshSegments: makeStub("visible", "piSession.segments"),
      refreshApprovalGrants: makeStub("visible", "piSession.approvalGrants"),
      refreshToolTraces: makeStub("visible", "coordination.toolTraces"),
      refreshWorkProgress: makeStub("visible", "coordination.workProgress"),
      refreshChatRoutes: makeStub("visible", "coordination.chatRoutes"),
      refreshDiagnoses: makeStub("visible", "coordination.diagnoses"),
      refreshWorktrees: makeStub("visible", "coordination.worktrees"),
      refreshStageCards: makeStub("visible", "stageCards.cards"),
      refreshCli: makeStub("background", "modelWorkbench.cli"),
      refreshDriver: makeStub("background", "toolsAdmin.driver"),
      refreshRuntime: makeStub("background", "modelWorkbench.runtime"),
      refreshHindsight: makeStub("background", "hindsight.status"),
      refreshWorkspaceDir: makeStub("background", "piSettings.workspaceDir"),
      refreshDepartmentWorkspaces: makeStub("background", "piSettings.departmentWorkspaces"),
      refreshRoutines: makeStub("background", "phase3.routines"),
      refreshExtChannels: makeStub("background", "phase3.extChannels"),
      refreshVoiceConfig: makeStub("background", "phase3.voiceConfig"),
      refreshLocalAsrStatus: makeStub("background", "phase3.localAsr"),
      refreshLocalTtsStatus: makeStub("background", "phase3.localTts"),
      refreshLocalKwsStatus: makeStub("background", "phase3.localKws"),
    };

    const tasks = buildFullResyncTasks(
      targets, { bootChanged: true, outageDurationMs: 4000, initialized: true }, c => { capturedCursor = c; },
    );
    const scheduler = createResyncScheduler({ topology });
    const [r1, r2, r3] = await Promise.all([
      scheduler.schedule(tasks, { coalesceKey: "resync:boot" }),
      scheduler.schedule(tasks, { coalesceKey: "resync:boot" }),
      scheduler.schedule(tasks, { coalesceKey: "resync:boot" }),
    ]);

    assert.equal(r1, r2, "并发重复触发必须共享同一 single-flight 结果");
    assert.equal(r2, r3);
    assert.equal(r1.aborted, false);
    assert.deepEqual(r1.wavesExecuted, ["critical", "visible", "background"]);
    assert.equal(r1.completedKeys.length, tasks.length);
    assert.equal(r1.failedKeys.length, 0);
    assert.equal(capturedCursor, 88);
    assert.ok(maxActive <= cap, `${topology} 实测并发读数 ${maxActive} 超出上限 ${cap}`);
    assert.ok(maxActive >= 2, `${topology} 波次内应保持受控并发，实测 ${maxActive}`);
    for (const [key, count] of execCount.entries()) {
      assert.equal(count, 1, `任务 ${key} 不应因并发触发而重复执行（实测 ${count}）`);
    }

    const lastEnd = (w: ResyncWave) =>
      timeline.reduce((idx, item, i) => (item.wave === w && item.phase === "end" ? i : idx), -1);
    const firstStart = (w: ResyncWave) => timeline.findIndex(item => item.wave === w && item.phase === "start");
    assert.ok(lastEnd("critical") < firstStart("visible"), "critical 波次必须全部结束后才进入 visible");
    assert.ok(lastEnd("visible") < firstStart("background"), "visible 波次必须全部结束后才进入 background");
  }

  // Abort cancels queued waves cleanly
  const abortScheduler = createResyncScheduler({ topology: "desktop" });
  const bgStarted: string[] = [];
  const abortTasks: ResyncTask[] = [
    { key: "crit-1", wave: "critical", run: async () => { await new Promise(r => setTimeout(r, 10)); abortScheduler.abort(); } },
    { key: "bg-1", wave: "background", run: async () => { bgStarted.push("bg-1"); } },
  ];
  const abortRes = await abortScheduler.schedule(abortTasks, { coalesceKey: "resync:abort-test" });
  assert.equal(abortRes.aborted, true);
  assert.deepEqual(bgStarted, []);
  assert.deepEqual(abortRes.skippedKeys, ["bg-1"]);

  // VIP write lane bypasses saturated read semaphore
  const gate = createPriorityChannelGate({ maxReadConcurrency: 2 });
  const releaseSlowReads: Array<() => void> = [];
  const slow1 = gate.runRead(() => new Promise<string>(r => { releaseSlowReads.push(() => r("r1")); }));
  const slow2 = gate.runRead(() => new Promise<string>(r => { releaseSlowReads.push(() => r("r2")); }));
  let queuedReadStarted = false;
  const slow3 = gate.runRead(async () => { queuedReadStarted = true; return "r3"; });
  assert.equal(await gate.runVipWrite(async () => "vip_ok"), "vip_ok");
  assert.equal(queuedReadStarted, false, "VIP 写不受满载读信号量阻塞");
  for (const fn of releaseSlowReads) fn();
  assert.deepEqual(await Promise.all([slow1, slow2, slow3]), ["r1", "r2", "r3"]);

  // createHostTransport enforces bounded read concurrency on desktop (<=4) & remote (<=3)
  for (const [topology, cap] of [["desktop", 4], ["remote", 3]] as const) {
    let inFlight = 0, maxInFlight = 0;
    const missions = ["m1", "m2", "m3", "m4", "m5", "m6"].map(makeMission);
    const messages: InboxMessage[] = ["u1", "u2", "u3", "u4", "u5", "u6"].map((id, i) => ({
      id: id as MessageId, clientId: `c-${id}`, requestHash: `h-${id}`,
      segmentId: BASE_SNAP.company.segmentId as SegmentId, ephemeral: false, replyToId: null,
      targetMissionId: null, targetEpoch: null, executiveRoleVersionId: BASE_SNAP.executive.profileHead,
      executiveModelSnapshot: BASE_SNAP.executive.profile.modelRoute, content: `消息 ${i}`, attachments: [], createdAt: 1000 + i,
    }));
    const snap: ConsoleSnapshot = { ...BASE_SNAP, missions, messages };
    const policy = { builtinBrowser: false, assistantDesktop: false, hostControl: false, askBeforeOutbound: true, askBeforeEditFile: true, rev: 1, conflictWarning: "" };
    const invoke = async (_cmd: string, args?: Readonly<Record<string, unknown>>) => {
      const kind = ((args?.command as { readonly kind?: string } | undefined)?.kind) ?? "";
      inFlight += 1;
      if (inFlight > maxInFlight) maxInFlight = inFlight;
      await new Promise(r => setTimeout(r, 6));
      inFlight -= 1;
      const ok = (value: unknown) => ({ ok: true, value });
      if (kind === "runtime.view") return ok({ revision: 1, channels: [], accounts: [], proxies: [] });
      if (kind === "cli.status") return ok({ channels: [] });
      if (kind === "tools.policy.get") return ok(policy);
      if (kind === "tools.capabilities") return ok({ builtinBrowser: { state: "unavailable" }, assistantDesktop: { state: "unavailable" }, hostControl: { state: "unavailable" } });
      if (kind === "host.driver.status") return ok({ supported: true, installed: false, operation: null });
      if (kind === "skills.catalog") return ok({ skills: [], sources: [] });
      if (kind === "console.snapshot") return ok(snap);
      if (kind === "rule.list") return ok({ rulesEpoch: 1, rules: [] });
      if (kind === "evolution.list") return ok({ proposals: [], evidence: [] });
      if (kind === "scene.list") return ok({ scenes: [], policy });
      if (kind === "events.after") return ok({ events: [], nextCursor: 1, hasMore: false, watermark: 1 });
      if (kind === "mission.tree") return ok({ root: missions[0], tasks: [], dependencies: [], runs: [], outputs: [], approvals: [], artifacts: [], cursor: 1, incidents: [], heartbeats: [], unresolvedEffects: [], reviews: [] });
      if (kind === "message.result") return ok({ runs: [{ id: "r-ok" as Id<"run">, state: "succeeded", createdAt: 1000 }], outputs: [] });
      return ok([]);
    };
    const tr = createHostTransport(invoke, { topology });
    await tr.forceFullSync!();
    assert.ok(maxInFlight <= cap, `createHostTransport(${topology}) 实测在途并发 ${maxInFlight} 超过上限 ${cap}`);
  }
});

test("3. LiveSync 状态机退避（Full Jitter + retryAfterMs 下界）、后台暂停、即时唤醒与对称销毁", async () => {
  assert.equal(computeFullJitterBackoffMs({ attempt: 1, baseMs: 400, capMs: 12_000, random: () => 0 }), 0);
  assert.equal(computeFullJitterBackoffMs({ attempt: 1, baseMs: 400, capMs: 12_000, random: () => 1 }), 400);
  assert.equal(computeFullJitterBackoffMs({ attempt: 3, baseMs: 400, capMs: 12_000, random: () => 0.5 }), 800);
  assert.equal(computeFullJitterBackoffMs({ attempt: 10, baseMs: 400, capMs: 12_000, random: () => 1 }), 12_000);
  assert.equal(computeFullJitterBackoffMs({ attempt: 1, baseMs: 400, capMs: 12_000, retryAfterMs: 1500, random: () => 0 }), 1500);
  assert.equal(computeFullJitterBackoffMs({ attempt: 1, baseMs: 400, capMs: 12_000, retryAfterMs: 1500, random: () => 1 }), 1500);
  assert.equal(computeFullJitterBackoffMs({ attempt: 3, baseMs: 400, capMs: 12_000, retryAfterMs: 500, random: () => 0 }), 500);
  assert.equal(computeFullJitterBackoffMs({ attempt: 3, baseMs: 400, capMs: 12_000, retryAfterMs: 500, random: () => 1 }), 1600);
  const mid = computeFullJitterBackoffMs({ attempt: 3, baseMs: 400, capMs: 12_000, retryAfterMs: 500, random: () => 0.5 });
  assert.ok(mid >= 500 && mid <= 1600);

  let clock = 10_000, nextTimerId = 1, visibilityState = "hidden";
  const win = makeFakeTarget();
  const docTargetBase = makeFakeTarget();
  const docTarget: VisibilityTargetLike = { ...docTargetBase.target, get visibilityState() { return visibilityState; } };
  const activeTimers = new Map<number, () => void>();

  const machine = createLiveSyncMachine({
    baseMs: 400, capMs: 12_000, offlineThreshold: 3, now: () => clock, random: () => 0.5,
    setTimeoutFn: fn => { const id = nextTimerId++; activeTimers.set(id, fn); return id as unknown as ReturnType<typeof setTimeout>; },
    clearTimeoutFn: handle => { activeTimers.delete(handle as unknown as number); },
    windowTarget: win.target, documentTarget: docTarget,
  });

  assert.equal(machine.getSnapshot().phase, "connected");
  assert.equal(machine.shouldPauseBackgroundLoops(), false);
  assert.equal(win.listenerCount("online"), 1);
  assert.equal(win.listenerCount("offline"), 1);
  assert.equal(docTargetBase.listenerCount("visibilitychange"), 1);

  assert.equal(machine.recordFailure(new ConsoleApiError("ipc_busy", "general", undefined, undefined, 700)), 700);
  assert.equal(machine.getSnapshot().phase, "reconnecting");
  assert.equal(machine.getSnapshot().retryAfterMs, 700);
  assert.equal(machine.shouldPauseBackgroundLoops(), true);

  clock += 1000;
  machine.recordFailure(new ConsoleApiError("ipc_restarting"));
  assert.equal(machine.getSnapshot().phase, "restarting");
  assert.equal(machine.shouldPauseBackgroundLoops(), true);

  const visWait = machine.waitForBackoff(60_000);
  assert.equal(activeTimers.size, 1);
  visibilityState = "visible";
  docTargetBase.emit("visibilitychange");
  assert.equal(await visWait, true);
  assert.equal(activeTimers.size, 0);

  win.emit("offline");
  assert.equal(machine.getSnapshot().phase, "offline");
  const onlineWait = machine.waitForBackoff(60_000);
  assert.equal(activeTimers.size, 1);
  win.emit("online");
  assert.equal(await onlineWait, true);
  assert.equal(machine.getSnapshot().phase, "reconnecting");
  assert.equal(activeTimers.size, 0);

  let connectedWoke = false;
  const connWait = machine.waitUntilConnected().then(ok => { connectedWoke = ok; return ok; });
  assert.equal(connectedWoke, false);
  clock += 2200;
  const report = machine.recordSuccess();
  assert.equal(await connWait, true);
  assert.equal(report.wasDisconnected, true);
  assert.equal(report.outageDurationMs, 3200);
  assert.equal(machine.getSnapshot().phase, "connected");
  assert.equal(machine.shouldPauseBackgroundLoops(), false);

  machine.recordFailure(new ConsoleApiError("unavailable"));
  const pendingBeforeDispose = machine.waitForBackoff(30_000);
  assert.equal(activeTimers.size, 1);
  machine.dispose();
  assert.equal(await pendingBeforeDispose, false);
  assert.equal(activeTimers.size, 0);
  assert.equal(win.listenerCount(), 0);
  assert.equal(docTargetBase.listenerCount(), 0);
});

test("4. Reconnect Toast Gate（<2.5s 静默、30s 冷却）与断连本机报错节流", () => {
  let now = 100_000;
  const gate = createReconnectToastGate({ now: () => now });
  assert.equal(gate.shouldNotify(0), false);
  assert.equal(gate.shouldNotify(800), false);
  assert.equal(gate.shouldNotify(2499), false);
  assert.equal(gate.getLastShownAt(), null);

  assert.equal(gate.shouldNotify(2500), true);
  assert.equal(gate.getLastShownAt(), 100_000);
  now += 5_000;
  assert.equal(gate.shouldNotify(5000), false);
  now += 24_999;
  assert.equal(gate.shouldNotify(4000), false);
  now += 1;
  assert.equal(gate.shouldNotify(3000), true);
  assert.equal(gate.getLastShownAt(), 130_000);

  let errNow = 50_000;
  const throttle = createErrorToastThrottle({ cooldownMs: 8_000, now: () => errNow });
  assert.equal(throttle.shouldShow("ipc_busy"), true);
  errNow += 2_000;
  assert.equal(throttle.shouldShow("ipc_busy"), false);
  assert.equal(throttle.shouldShow("ipc_restarting"), true);
  errNow += 6_000;
  assert.equal(throttle.shouldShow("ipc_busy"), true);
});

test("5. 错误语义三层分离、原始 Rust 错误码与 retryAfterMs 完整透传", async () => {
  const localCodes = ["ipc_busy", "ipc_restarting", "ipc_timeout", "unavailable", "transport_error"] as const;
  const remoteCodes = ["transport_failed", "proxy_unavailable", "request_timeout"] as const;
  const contexts: readonly CommandErrorContext[] = [
    "general", "runtime_settings", "cli_manage", "host_driver", "permissions", "run_control", "voice",
  ];

  for (const code of localCodes) {
    assert.equal(classifyIpcErrorLayer(code), "local_ipc");
    assert.equal(isLocalIpcErrorCode(code), true);
    if (code !== "transport_error") assert.equal(isNetworkFailureCode(code), false);
    for (const ctx of contexts) {
      const msg = mapErrorCodeToChinese(code, ctx);
      assert.ok(msg.length > 0);
      assert.doesNotMatch(msg, /所选模型渠道|模型渠道|代理|外网/, `${code} (${ctx}) leaked remote/model copy: ${msg}`);
    }
  }
  assert.match(mapErrorCodeToChinese("ipc_busy"), /本机服务正忙/);
  assert.match(mapErrorCodeToChinese("ipc_restarting"), /本机服务正在启动或恢复/);
  assert.match(mapErrorCodeToChinese("ipc_timeout"), /本机服务响应超时.*原操作已保留/);
  assert.match(mapErrorCodeToChinese("unavailable"), /暂时连不上本机服务/);
  assert.match(mapErrorCodeToChinese("transport_error"), /暂时连不上本机服务/);

  for (const code of remoteCodes) {
    assert.equal(classifyIpcErrorLayer(code), "remote_network");
    assert.equal(isLocalIpcErrorCode(code), false);
    assert.equal(isNetworkFailureCode(code), true);
    assert.match(mapErrorCodeToChinese(code, "general"), /外网|代理|模型渠道|网络/);
  }
  assert.equal(classifyIpcErrorLayer("conflict"), "domain");
  assert.equal(classifyIpcErrorLayer("bad_request"), "domain");

  assert.deepEqual(parseIpcEnvelope({ ok: false, code: "ipc_busy", retryAfterMs: 500 }), { ok: false, code: "ipc_busy", retryAfterMs: 500 });
  assert.deepEqual(parseIpcEnvelope({ ok: false, code: "ipc_restarting", retryAfterMs: 1200 }), { ok: false, code: "ipc_restarting", retryAfterMs: 1200 });
  assert.deepEqual(parseIpcEnvelope({ ok: false, code: "ipc_timeout" }), { ok: false, code: "ipc_timeout" });

  const apiErr = new ConsoleApiError("ipc_busy", "general", undefined, undefined, 500);
  assert.equal(apiErr.code, "ipc_busy");
  assert.equal(apiErr.layer, "local_ipc");
  assert.equal(apiErr.retryAfterMs, 500);
  assert.equal(apiErr.needsRefresh, false);
  assert.equal(persistentFailureCode(apiErr), null);
  assert.equal(persistentFailureCode(new ConsoleApiError("ipc_restarting")), null);
  assert.equal(persistentFailureCode(new ConsoleApiError("ipc_timeout")), null);

  assert.deepEqual(parseRawInvokeError("ipc_busy"), { code: "ipc_busy" });
  assert.deepEqual(parseRawInvokeError("ipc_restarting"), { code: "ipc_restarting" });
  assert.deepEqual(parseRawInvokeError("ipc_timeout"), { code: "ipc_timeout" });
  assert.deepEqual(parseRawInvokeError("unavailable"), { code: "unavailable" });
  assert.deepEqual(parseRawInvokeError("identity_mismatch"), { code: "identity_mismatch" });
  assert.deepEqual(parseRawInvokeError("ipc_busy:750"), { code: "ipc_busy", retryAfterMs: 750 });
  assert.deepEqual(parseRawInvokeError(JSON.stringify({ ok: false, code: "ipc_busy", retryAfterMs: 650 })), { code: "ipc_busy", retryAfterMs: 650 });
  assert.deepEqual(parseRawInvokeError(new Error("socket hang up")), { code: "transport_error" });

  for (const rawReject of ["ipc_busy", "ipc_restarting", "ipc_timeout", "unavailable", "identity_mismatch"] as const) {
    const tr = createHostTransport(async () => { throw rawReject; });
    await assert.rejects(
      tr.getCliStatus!(),
      (err: unknown) => err instanceof ConsoleApiError && err.code === rawReject,
      `Tauri rejection "${rawReject}" must not be flattened into transport_error`,
    );
  }
  const busyTr = createHostTransport(async () => ({ ok: false, code: "ipc_busy", retryAfterMs: 500 }));
  await assert.rejects(
    busyTr.getCliStatus!(),
    (err: unknown) => err instanceof ConsoleApiError
      && err.code === "ipc_busy" && err.layer === "local_ipc"
      && err.retryAfterMs === 500 && !/所选模型渠道|代理/.test(err.userMessage),
  );
});

test("6. 波次 1-D 文件行数与静态 hygiene 守卫", () => {
  const limits: readonly [string, number][] = [
    ["src/api/ipc-transport-errors.ts", 300],
    ["src/api/ipc-domain-errors.ts", 300],
    ["src/api/ipc-errors.ts", 350],
    ["src/api/resync-scheduler.ts", 350],
    ["src/api/host-hydrate-aux.ts", 320],
    ["src/api/client.ts", 520],
    ["src/state/live-sync-machine.ts", 320],
    ["src/state/useResyncHandlers.ts", 350],
    ["src/state/useHostLiveSync.ts", 500],
    ["src/state/useConsoleApp.ts", 470],
  ];
  for (const [rel, maxLines] of limits) {
    const src = readFileSync(join(consoleRoot, rel), "utf8");
    const lines = (src.endsWith("\n") ? src.slice(0, -1) : src).split("\n");
    assert.ok(lines.length <= maxLines, `${rel} has ${lines.length} lines (limit ${maxLines})`);
    assert.ok(!lines.some(l => /[ \t]$/.test(l)), `${rel} has trailing whitespace`);
    assert.ok(!/(?::\s*any\b|\bas\s+any\b)/.test(src), `${rel} uses explicit any`);
  }
});
