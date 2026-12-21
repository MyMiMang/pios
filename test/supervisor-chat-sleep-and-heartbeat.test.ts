import assert from "node:assert/strict";
import type { ServerResponse } from "node:http";
import { test } from "node:test";
import { isToolsAdminCommandName, type ChannelKind, type Run } from "@pios/contracts";
import { allowedTools, createRuntime, RuntimeError } from "@pios/runtime";
import type { ActiveAttempt } from "../apps/desktop/gateway.ts";
import { createSupervisor, WATCHDOG } from "../apps/desktop/supervisor.ts";
import { profile as validateProfile } from "../packages/company/src/validate.ts";
import { createPiDirectPerform } from "../packages/pi-adapter/src/index.ts";
import { readTurn } from "../packages/runtime/src/api-response.ts";
import { chat, first, harness, instruction, profile, project } from "./company-support.ts";
import { api, chatReply, configure, environment, event, turn, until, server } from "./runtime-support.ts";

function liveAttempt(run: Run): ActiveAttempt {
  return { run, controller: new AbortController(), pending: new Set(), ended: Promise.resolve() };
}

test("standalone chat stalls and timeouts leave diagnoses without opening supervisory incidents", t => {
  const h = harness(t), { store } = h;
  const sup = createSupervisor(store, () => assert.fail("Standalone chat cannot pause a mission"), () => {});
  const stalled = chat(store, "standalone-stalled");
  const live = liveAttempt(stalled);
  sup.heartbeat(stalled, "thinking");
  sup.sweep(h.clock() + WATCHDOG.stallMs, new Map([[stalled.execSessionId, live]]), () => {});
  assert(live.controller.signal.aborted);

  const timedOut = chat(store, "standalone-timeout");
  sup.fail(timedOut, { error: new RuntimeError("request_timeout", "unavailable") });
  for (const [run, key, signal] of [[stalled, "stalled", "blocker"], [timedOut, "request_timeout", "failure"]] as const) {
    assert.equal(store.getRun(run.id).state, "failed");
    assert.equal(store.getRun(run.id).failureKey, key);
    assert.equal(store.listDiagnoses().find(d => d.runId === run.id)?.signal, signal);
    assert(store.getEventsAfter(0).events.some(e => e.entityId === run.id && e.kind === "run.failed"));
  }
  assert.deepEqual(store.listIncidents(), []);
});

test("a stalled mission task still creates a supervisory incident and wakes scheduling", t => {
  const h = harness(t), { store } = h;
  const p = project(store, "stalled-mission");
  const scheduled: string[] = [];
  const sup = createSupervisor(store, () => {}, id => scheduled.push(id));
  const live = liveAttempt(p.head);
  sup.heartbeat(p.head, "thinking");
  // The head is configured for high thinking; the tool phase retains the base stall budget.
  sup.heartbeat(p.head, "tool");
  sup.sweep(h.clock() + WATCHDOG.stallMs, new Map([[p.head.execSessionId, live]]), () => {});

  assert(live.controller.signal.aborted);
  assert.equal(store.getRun(p.head.id).failureKey, "stalled");
  const incident = first(store.getMissionTree(p.root.id).incidents);
  assert.equal(incident.runId, p.head.id);
  assert.equal(incident.kind, "stalled");
  assert.equal(incident.state, "escalated");
  assert.equal(incident.escalatedTo, "executive");
  assert(scheduled.includes(p.root.id));
});

for (const renew of [false, true]) {
  test(`timer absorbs a sleep jump and enforces the awake stall budget (${renew ? "new heartbeat" : "no heartbeat"})`, t => {
    const h = harness(t), { store } = h;
    const sup = createSupervisor(store, () => {}, () => {});
    const run = chat(store, `timer-sleep-${renew}`);
    const live = liveAttempt(run);
    const active = new Map([[run.execSessionId, live]]);
    const poll = () => sup.sweep(h.clock(), active, () => {}, { fromTimer: true });
    const healthy = () => {
      assert.equal(store.getRun(run.id).state, "running");
      assert.equal(live.controller.signal.aborted, false);
    };
    sup.heartbeat(run, "thinking");
    poll();
    h.tick(WATCHDOG.pollMs);
    poll();
    h.tick(15 * 60_000);
    poll();
    healthy();

    // A new heartbeat supersedes the old credit, including a pulse recorded outside the supervisor.
    if (renew) assert.equal(store.recordHeartbeat(run.id, "streaming")?.lastHeartbeatAt, h.clock());
    const initialAwakeMs = renew ? 0 : 2 * WATCHDOG.pollMs;
    for (let awakeMs = initialAwakeMs; awakeMs < WATCHDOG.stallMs; awakeMs += WATCHDOG.pollMs) {
      healthy();
      h.tick(WATCHDOG.pollMs);
      poll();
    }
    assert.equal(store.getRun(run.id).failureKey, "stalled");
    assert(live.controller.signal.aborted);
  });
}

test("Chat Completions reports activity for hidden reasoning and tool argument fragments without emitting them", () => {
  let beats = 0;
  const reader = readTurn({ account: { channel: { kind: "openai" } }, assertLive() {},
    activity() { beats++; }, delta() { assert.fail("No visible text expected"); } }, 0);
  const frame = (delta: Record<string, unknown>, finish_reason?: string) =>
    reader.push("message", { choices: [{ delta, finish_reason }] });

  frame({ role: "assistant", reasoning_content: "", tool_calls: [] });
  assert.equal(beats, 0);
  frame({ reasoning_content: "thinking" });
  frame({ reasoning: "more" });
  assert.equal(beats, 2);
  assert.equal(reader.emitted(), false, "hidden activity is not a visible result or a tool effect");
  frame({ tool_calls: [{ index: 0, id: "call-1", function: { name: "pi__read", arguments: '{"path":' } }] });
  frame({ tool_calls: [{ index: 0, function: { arguments: '"draft.md"}' } }] }, "tool_calls");
  assert.equal(beats, 4);
  assert.deepEqual(reader.finish().calls, [{ id: "call-1", name: "pi__read", args: { path: "draft.md" } }]);
});

test("Responses, Anthropic and Gemini renew activity during hidden streaming frames", () => {
  const cases: Array<[ChannelKind, Record<string, unknown>[]]> = [
    ["openai-responses", [
      { type: "response.output_item.added", item: { type: "function_call" } },
      { type: "response.function_call_arguments.delta", delta: '{"path":' },
      { type: "response.reasoning_summary_text.delta", delta: "summary" },
    ]],
    ["anthropic", [
      { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "thinking" } },
      { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "fixture" } },
      { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "call-1", name: "pi__read" } },
      { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"path":' } },
    ]],
    ["gemini", [
      { candidates: [{ content: { parts: [{ text: "thinking", thought: true }] } }] },
      { candidates: [{ content: { parts: [{ functionCall: { name: "pi__read", args: {} } }] } }] },
    ]],
  ];
  for (const [kind, frames] of cases) {
    let beats = 0;
    const reader = readTurn({ account: { channel: { kind } }, assertLive() {},
      activity() { beats++; }, delta() { assert.fail(`${kind}: hidden frame emitted text`); } }, 0);
    for (const [index, frame] of frames.entries()) {
      reader.push("message", frame);
      assert.equal(beats, index + 1, `${kind} frame ${index + 1}`);
    }
  }
});

test("Pi stream renews activity before its first 512 buffered characters become visible", async t => {
  const h = environment(t);
  const runtime = createRuntime(h.store.instanceId, h.files, undefined, undefined, { directPerform: createPiDirectPerform() });
  const half = "x".repeat(256);
  let response: ServerResponse | undefined;
  const output = (res: ServerResponse, content: string, finish_reason: "stop" | null = null) =>
    event(res, { choices: [{ delta: { content }, finish_reason }] });
  const mock = await server(t, (_body, res) => {
    response = res;
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    output(res, half);
  });
  await configure(runtime, api(mock.url));
  const { session, input } = turn({ ...h, runtime }, undefined, ["pi.read"]);
  t.after(() => session.abort());
  const trace: string[] = [];
  const result = session.execute({ ...input, onActivity() { trace.push("activity"); }, onDelta(text) { trace.push(text); } });
  await until(() => trace.length > 0);
  assert.deepEqual(trace, ["activity"]);
  assert(response);
  output(response, half);
  await until(() => trace.length > 1);
  assert.deepEqual(trace, ["activity", "activity"]);
  output(response, "!");
  await until(() => trace.length > 3);
  assert.deepEqual(trace, ["activity", "activity", "activity", half + half + "!"]);
  output(response, "done", "stop");
  response.end("data: [DONE]\n\n");
  assert.equal((await result).text, half + half + "!done");
  assert.equal(trace.at(-1), "done");
  assert.equal(trace.filter(entry => entry === "activity").length, 3);
});

test("direct API renews activity between a transient 503 and the retried request", async t => {
  const h = environment(t);
  let requests = 0;
  const trace: string[] = [];
  const mock = await server(t, (_body, res) => {
    trace.push(`request-${++requests}`);
    if (requests === 1) {
      res.writeHead(503, { "Content-Type": "application/json" }).end(JSON.stringify({ error: "busy" }));
      return;
    }
    chatReply(res, "recovered");
  });
  await configure(h.runtime, api(mock.url));
  const { session, input } = turn(h);
  const result = await session.execute({ ...input, onActivity() { trace.push("activity"); }, onDelta(text) { trace.push(text); } });
  assert.equal(result.text, "recovered");
  assert.deepEqual(trace, ["request-1", "activity", "request-2", "recovered"]);
});

test("default team capabilities validate and can be selected without exposing owner commands", t => {
  const { store } = harness(t);
  const toolCaps = [
    "workspace.list", "workspace.read", "workspace.diff", "workspace.write",
    "pi.ls", "pi.find", "pi.grep", "pi.read", "pi.edit", "pi.write", "pi.bash", "text.count", "artifact.read",
    "browser.open", "browser.snapshot", "browser.click", "browser.type", "sandbox.exec",
    "desktop.attach", "desktop.screen", "desktop.input", "desktop.detach", "host.screen", "host.input", "pi.host.app",
    "pi.vault.list", "pi.mail.list", "pi.mail.read", "pi.mail.send",
  ];
  const dangerous = ["artifact__read", "desktop.start", "host.driver.install", "mcp.put", "permissions.full.set"];
  const p = project(store, "default-capabilities");
  const hire = validateProfile(store.getCompany(), { ...profile("岗位"), toolCaps });
  assert.deepEqual(hire.toolCaps, toolCaps);
  const child = first(store.staffAndAssign(p.head.id, [{ task: instruction("核对"), hire }]));
  const role = store.getRoleVersion(store.getRole(child.ownerRoleId).profileHead);
  const names = allowedTools(role, { kind: "task", taskId: child.id }, [...toolCaps, ...dangerous]);
  assert.deepEqual(toolCaps.filter(name => !names.includes(name)), []);
  // Only the exact shared name maps to the scoped artifact paginator; the owner preview stays protected.
  assert.deepEqual(toolCaps.filter(isToolsAdminCommandName), ["artifact.read"]);
  assert(dangerous.every(isToolsAdminCommandName));
  assert(dangerous.every(name => !names.includes(name)));
  assert(!allowedTools(role, { kind: "task", taskId: child.id }, []).includes("pi.mail.send"));
});
