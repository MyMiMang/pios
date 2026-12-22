import assert from "node:assert/strict";
import { test } from "node:test";
import { createStream } from "../apps/desktop/stream.ts";
import { createSupervisor, WATCHDOG } from "../apps/desktop/supervisor.ts";
import type { Run } from "../packages/contracts/src/index.ts";
import { binding, chat, first, harness, project, worker } from "./company-support.ts";

function addTrace(stream: ReturnType<typeof createStream>, run: Run, callId: string) {
  stream.toolTrace(run, { kind: "tool.end", callId, tool: "pi.read", argsSummary: "", status: "ok" });
}

const ids = (prefix: string, start: number, end: number) =>
  Array.from({ length: end - start }, (_, i) => `${prefix}-${start + i}`);

test("role tool traces survive another member flooding the cache, with chronological and scoped queries", t => {
  const { store } = harness(t);
  const p = project(store, "轨迹保底");
  const a = p.head, b = worker(store, p).employee;
  const direct = { ...chat(store, "直接会话"), roleId: a.roleId };
  const stream = createStream("test-boot");
  for (const id of ids("a", 0, 90)) addTrace(stream, a, id);
  for (const id of ids("b", 0, 1_200)) addTrace(stream, b, id);
  const list = (filter: Parameters<typeof stream.recentToolTraces>[0]) =>
    stream.recentToolTraces(filter).map(trace => trace.callId);

  assert.deepEqual(list({ roleId: a.roleId, limit: 200 }), ids("a", 0, 90));
  assert.deepEqual(list({ roleId: b.roleId, missionId: p.root.id, limit: 500 }), ids("b", 1_000, 1_200));
  assert.equal(list({ roleId: a.roleId }).length, 80);
  assert.throws(() => list({ limit: 0 }), /invalid_trace_limit/);

  addTrace(stream, direct, "direct");
  assert(direct.target.kind === "chat");
  assert.deepEqual(list({ roleId: a.roleId, messageId: direct.target.messageId }), ["direct"]);
  assert.deepEqual(list({ missionId: p.root.id, messageId: direct.target.messageId }), []);
  assert.deepEqual(list({ roleId: a.roleId, missionId: p.root.id, limit: 200 }), ids("a", 0, 90));
});

test("tool traces fall back to global FIFO when the hard cap cannot fit every role's reserve", t => {
  const { store } = harness(t);
  const run = project(store, "轨迹硬上限").head;
  const stream = createStream("test-boot");
  for (let role = 0; role < 16; role++) {
    const member = { ...run, roleId: `test-role-${role}` as Run["roleId"] };
    for (const id of ids(`r${role}`, 0, 80)) addTrace(stream, member, id);
  }
  assert.deepEqual(stream.recentToolTraces({ roleId: "test-role-0" as Run["roleId"] }), []);
  assert.deepEqual(stream.recentToolTraces({ roleId: "test-role-1" as Run["roleId"] }).map(t => t.callId), ids("r1", 0, 80));
});

function supervisedProject(t: Parameters<typeof harness>[0]) {
  const h = harness(t), { store } = h;
  const { head } = project(store, "执行心跳");
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: h.clock() });
  const supervisor = createSupervisor(store, () => {}, () => {});
  const beat = () => first(store.listActiveHeartbeats().filter(b => b.runId === head.id));
  return { ...h, head, supervisor, beat };
}

test("duringTool stores and renews the tool detail, then clears it even on error", async t => {
  const h = supervisedProject(t), { head, supervisor, beat } = h;
  const failed = new Error("test tool failed");
  await assert.rejects(supervisor.duringTool(head, new AbortController().signal, async () => {
    const initial = beat();
    assert.equal(initial.phase, "tool");
    assert.equal(initial.detail, "pi.read");
    h.tick(WATCHDOG.toolPulseMs);
    t.mock.timers.tick(WATCHDOG.toolPulseMs);
    assert.equal(beat().lastHeartbeatAt, initial.lastHeartbeatAt + WATCHDOG.toolPulseMs);
    assert.equal(beat().detail, "pi.read");
    throw failed;
  }, "pi.read"), error => error === failed);
  assert.equal(beat().phase, "thinking");
  assert.equal(beat().detail, null);
});

test("same-second heartbeat updates changes to detail, not repeats or implicit thinking after streaming", t => {
  const h = supervisedProject(t), { head, supervisor, beat } = h;
  function advance() { h.tick(100); t.mock.timers.tick(100); }
  supervisor.heartbeat(head, "tool", "pi.read");
  assert.equal(beat().detail, "pi.read");
  advance();
  const previous = beat();
  supervisor.heartbeat(head, "tool", "pi.read");
  assert.deepEqual(beat(), previous);
  supervisor.heartbeat(head, "tool", "pi.grep");
  assert.equal(beat().detail, "pi.grep");
  assert.equal(beat().updatedAt, h.clock());
  advance();
  supervisor.heartbeat(head, "tool", "pi.read /tmp/private.txt");
  assert.equal(beat().detail, null);
  supervisor.heartbeat(head, "tool", "ghp_123456789012345678901234.pi");
  assert.equal(beat().detail, null);
  supervisor.heartbeat(head, "tool", ` pi.${"a".repeat(125)} `);
  assert.equal(beat().detail, `pi.${"a".repeat(117)}`);
  supervisor.heartbeat(head, "streaming");
  supervisor.activity(head);
  assert.equal(beat().phase, "streaming");
  assert.equal(beat().detail, null);
  supervisor.heartbeat(head, "thinking");
  assert.equal(beat().phase, "thinking");
});

test("gateway phase callbacks preserve the active tool name across an approval round trip", async t => {
  const { store, head, supervisor, beat } = supervisedProject(t);
  const gatewayHeartbeat = (phase: Parameters<typeof supervisor.toolHeartbeat>[1]) => supervisor.toolHeartbeat(head, phase);
  function expectTool(phase: "tool" | "waiting_approval") {
    gatewayHeartbeat(phase);
    assert.equal(beat().phase, phase);
    assert.equal(beat().detail, "approval.request");
  }
  await supervisor.duringTool(head, new AbortController().signal, async () => {
    expectTool("tool");
    const card = store.createApproval({ runId: head.id, kind: "question", expiresAt: Date.now() + 10_000,
      action: { summary: "确认测试数据", parameters: {} } });
    assert.equal(store.getRun(head.id).state, "waiting_approval");
    expectTool("waiting_approval");
    store.respondApproval({ ...binding(card), decision: "answer", answer: "已确认" });
    assert.equal(store.getRun(head.id).state, "running");
    expectTool("tool");
  }, "approval.request");
  assert.equal(beat().phase, "thinking");
  assert.equal(beat().detail, null);
  gatewayHeartbeat("tool");
  assert.equal(beat().detail, null);
});
