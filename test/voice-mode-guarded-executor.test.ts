import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import type { Focus, HostWitnessSnapshot, Run, RunId } from "../packages/contracts/src/index.ts";
import { hostPlatform } from "../packages/platform/src/index.ts";
import { acquireHostInputLease } from "../packages/tools/src/host-backend.ts";
import type { CuaDriver } from "../packages/tools/src/host-cua.ts";
import { executeGuardedHost, type GuardedHostContext } from "../apps/desktop/host-action-executor.ts";
import { createHostActionGuard } from "../apps/desktop/host-witness-bridge.ts";
import { createChatApprovals } from "../apps/desktop/chat-approvals.ts";
import type { CompanyStore } from "../packages/company/src/index.ts";
import { runFastRound, safeTarget } from "../apps/desktop/voice-mode-runner.ts";

const signal = () => new AbortController().signal;
const run = { id: randomUUID() as RunId, attempt: 1, target: { kind: "chat", messageId: randomUUID() } } as Run;
const read = { name: "pi.host.screen", args: {} } as const;
const click = { name: "pi.host.input", args: { kind: "click", display: "primary", x: 2, y: 4 } } as const;
const focus: Focus = { locked: false, sensitive: false, secureInput: false, application: "Notes", title: "Work", generation: "focus",
  displays: [{ id: "primary", width: 512, height: 512, scale: 1 }] };
function fixture() {
  let os: Partial<HostWitnessSnapshot> = {}, count = 0;
  const pending = Promise.withResolvers<string>(), dispatched = Promise.withResolvers<void>();
  const frames: string[] = [];
  const store = { fullAccessState: () => ({ enabled: true }) } as CompanyStore;
  const approvals = createChatApprovals(store, card => { if (card.state === "pending") pending.resolve(card.id); });
  const driver: CuaDriver = {
    version: "0.76.3", inspect: () => focus,
    async screen() { return { generation: "focus", display: "primary", index: 1, elements: [] }; },
    async input() { count++; dispatched.resolve(); return { confirmed: true }; },
  };
  const guard = createHostActionGuard({ async sample(): Promise<HostWitnessSnapshot> {
    return { platform: hostPlatform(), supported: true, locked: false, secureInput: false, sensitive: false,
      frontmostPid: 4, frontmostWindowId: 8, frontmostApp: "Notes", frontmostTitle: "Work", focusGeneration: "fixture",
      humanInputActive: false, humanIdleMs: 10_000, blockedReasons: [], sampledAtMs: Date.now(), ...os };
  } });
  const context: GuardedHostContext = { run, signal: signal(), assertLive() {}, enabled: () => true, driver, approvals,
    hostGuard: { guard, onFrame: (_run, _call, phase) => frames.push(phase) } };
  return { context, pending, dispatched, approvals, frames, count: () => count, change: (patch: Partial<HostWitnessSnapshot>) => { os = patch; } };
}

test("guarded fast dispatch requires a real full-access card and does not wait for the model EOF", async () => {
  const f = fixture(), eof = Promise.withResolvers<void>();
  let streamEnded = false;
  const operation = runFastRound(async (_abort, feed) => {
    feed(Buffer.from(JSON.stringify({ n: 1, op: "input", args: click.args }) + "\n"));
    await eof.promise; streamEnded = true; feed(Buffer.from('{"n":2,"op":"end"}\n'));
  }, async (_action, abort) => {
    assert.deepEqual(await executeGuardedHost(click, { ...f.context, signal: abort, source: "fast", expectedGeneration: "focus" }), { value: { confirmed: true } });
  }, signal());
  const id = await f.pending.promise;
  assert.equal(f.count(), 0); assert.equal(streamEnded, false); assert.deepEqual(f.frames, []);
  f.approvals.respond(id, "approved");
  await f.dispatched.promise;
  assert.equal(streamEnded, false);
  eof.resolve(); await operation;
  assert.deepEqual(f.frames, ["started", "ended"]);
});

test("shared executor refuses stale attempts, disabled host, missing approval capabilities, and occupied lease", async () => {
  const f = fixture();
  const disabled = await executeGuardedHost(read, { ...f.context, enabled: () => false });
  assert.equal((disabled.value as { reason: string }).reason, "host_disabled");
  const expired = await executeGuardedHost(read, { ...f.context, assertLive() { throw new Error("expired"); } });
  assert.equal((expired.value as { reason: string }).reason, "witness_unavailable");
  await assert.rejects(executeGuardedHost(click, { ...f.context, source: "agent" }), /permission_missing/);
  await assert.rejects(executeGuardedHost({ name: "pi.host.app", args: { action: "clipboard_read" } },
    { ...f.context, source: "fast" }), /disallowed_tool/);
  const held = acquireHostInputLease("another-actor");
  try {
    for (const source of [undefined, "fast", "agent"] as const) {
      const reply = executeGuardedHost(read, { ...f.context, ...(source ? { source } : {}), begin() {} });
      if (source === "agent") await assert.rejects(reply, /lease_busy/);
      else assert.equal(((await reply).value as { reason: string }).reason, "lease_busy");
    }
  } finally { held.release(); }
  assert.deepEqual(f.frames, []);
});

test("locking, secure input, sensitive window, human takeover and focus drift stop a fast write", async () => {
  for (const patch of [{ locked: true }, { secureInput: true }, { sensitive: true }, { humanInputActive: true }, { frontmostWindowId: 11 }]) {
    const f = fixture();
    const operation = executeGuardedHost(click, { ...f.context, source: "fast", expectedGeneration: "focus" });
    const id = await f.pending.promise;
    f.change(patch as Partial<HostWitnessSnapshot>);
    f.approvals.respond(id, "approved");
    assert.equal(((await operation).value as { ok: boolean }).ok, false);
    assert.equal(f.count(), 0); assert.deepEqual(f.frames, []);
  }
});

test("fast target requires positive editable/visible evidence; sensitive hits are never actionable", () => {
  const frame = { x: 0, y: 0, width: 20, height: 20 };
  const base = { application: "Notes", title: "Work", generation: "guarded", display: "primary" };
  const action = { n: 1, op: "input", args: click.args } as const;
  const element = { role: "AXButton", enabled: true, frame };
  assert.equal(safeTarget(action, { ...base, elements: [{ ...element, label: "Expand outline" }] }), true);
  for (const label of ["批准审批", "Login", "验证码", "Send", "API key", "权限授权"]) {
    assert.equal(safeTarget(action, { ...base, elements: [{ ...element, label }] }), false);
  }
  assert.equal(safeTarget(action, { ...base, elements: [] }), false);
});
