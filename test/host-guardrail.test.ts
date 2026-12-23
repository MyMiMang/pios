import assert from "node:assert/strict";
import { test } from "node:test";
import type { Focus, HostWitnessSnapshot } from "@pios/contracts";
import { createHostWitness } from "@pios/platform";
import { acquireHostInputLease, adaptCuaDriverToBackend, checkHostWitness, checkMiniSkydiveAction,
  createWin32PreviewBackend, currentHostInputLeaseOwner, isHostExecutionBackend, sampleGuardedHost, withHostInputLease } from "@pios/tools";
import { hostTools } from "../packages/tools/src/host-cua.ts";

const signal = new AbortController().signal;
function sample(overrides: Partial<HostWitnessSnapshot> = {}): HostWitnessSnapshot {
  return { platform: "darwin", supported: true, locked: false, secureInput: false, sensitive: false, frontmostPid: 42,
    frontmostWindowId: 8, frontmostApp: "TextEdit", frontmostTitle: "fixture", focusGeneration: "fg1", humanInputActive: false,
    humanIdleMs: 4000, blockedReasons: [], sampledAtMs: Date.now(), ...overrides };
}

test("原生见证 camelCase wire 样本严格验证、可缓存、未知与 Windows 预览缺省拒绝", async () => {
  const witness = createHostWitness({ platform: "darwin", probe: () => sample() });
  assert.equal(witness.inspect?.(), null);
  const result = await sampleGuardedHost(witness, "darwin", signal, "fg1");
  assert.equal(result.frontmostWindowId, 8);
  assert.deepEqual(witness.inspect?.(), result);
  assert(Object.isFrozen(witness.inspect?.()));
  const malformed = createHostWitness({ platform: "darwin", probe: () => ({ ...sample(), humanIdleMs: "4000" }) });
  await assert.rejects(sampleGuardedHost(malformed, "darwin", signal), /witness_unavailable/);
  await assert.rejects(sampleGuardedHost(createHostWitness({ platform: "win32" }), "win32", signal), /unsupported_platform/);
  const windows = createWin32PreviewBackend();
  assert(isHostExecutionBackend(windows));
  assert.equal(windows.available?.(), false);
  await assert.rejects(windows.screen("fg1", signal), { code: "unsupported_platform" });
});

test("拒绝锁屏、安全输入、敏感窗口、不完整/过期权限、人工输入与所有焦点键变更", () => {
  const expected = sample();
  const rejected: [Partial<HostWitnessSnapshot>, RegExp][] = [
    [{ locked: true }, /screen_locked/], [{ secureInput: true }, /secure_input/],
    [{ secureInput: "accessibility" }, /witness_unavailable/], [{ supported: false }, /unsupported_platform/],
    [{ frontmostPid: null }, /witness_unavailable/], [{ humanIdleMs: null }, /witness_unavailable/],
    [{ sampledAtMs: Date.now() - 5000 }, /witness_unavailable/], [{ blockedReasons: ["permission_missing"] }, /permission_missing/],
    [{ humanInputActive: true }, /human_takeover/], [{ humanIdleMs: 349 }, /human_takeover/],
    [{ frontmostTitle: "Bitwarden" }, /sensitive_window/], [{ frontmostApp: "consent.exe" }, /sensitive_window/],
    [{ frontmostTitle: "验证码" }, /sensitive_window/], [{ frontmostTitle: "document changed" }, /focus_changed/],
    [{ focusGeneration: "fg2" }, /focus_changed/], [{ frontmostPid: 43 }, /focus_changed/], [{ frontmostWindowId: 9 }, /focus_changed/],
  ];
  for (const [overrides, reason] of rejected) assert.throws(() => checkHostWitness(sample(overrides), expected), reason);
});

test("进程级租约：拒绝同 owner 重入、过期票据与抢占，普通异常后释放", async () => {
  const older = acquireHostInputLease("first");
  assert.equal(currentHostInputLeaseOwner(), "first");
  assert.throws(() => acquireHostInputLease("first"), /lease_busy/);
  older.release();
  const stop = Promise.withResolvers<void>();
  const run = withHostInputLease("next", async () => { await stop.promise; throw Error("fixture_exception"); });
  older.release();
  assert.equal(currentHostInputLeaseOwner(), "next");
  const waiting = assert.rejects(run, /fixture_exception/);
  stop.resolve(); await waiting;
  assert.equal(currentHostInputLeaseOwner(), null);
});

test("兼容旧驱动、拒绝版本不匹配及伪后端，统一 hostTools 接受新后端编号", async () => {
  let sent = 0;
  const focus: Focus = { locked: false, secureInput: false, sensitive: false, application: "Editor", title: "fixture",
    generation: "g1", displays: [{ id: "primary", width: 100, height: 200, scale: 1 }] };
  const legacy = { version: "0.76.3" as const, inspect: () => focus,
    screen: async () => ({ generation: "g1", index: 0, display: "primary", elements: [] }),
    input: async () => { sent++; return { confirmed: true as const }; } };
  const backend = adaptCuaDriverToBackend(legacy);
  const portable = { ...backend, kind: "custom" as const, id: "fixture-backend", version: "v-next" };
  assert(isHostExecutionBackend(portable));
  assert.equal(hostTools(portable, () => {}).length, 2);
  const lease = acquireHostInputLease("external");
  try { await assert.rejects(backend.input({ kind: "type", text: "fixture" }, "g1", signal), /lease_busy/); }
  finally { lease.release(); }
  await backend.input({ kind: "type", text: "fixture" }, "g1", signal);
  assert.equal(sent, 1);
  assert(!isHostExecutionBackend({ ...portable, inspect: null }));
});

test("默认拒绝自主、原始命令、文件路径、非 HTTP(S) 地址和危险应用名", () => {
  for (const tool of ["computer_delegate", "computer_action", "other"]) assert.throws(() => checkMiniSkydiveAction(tool, {}), /disallowed_tool/);
  for (const path of ["frame.jpg", "../outside", "/tmp/frame.jpg", "linked/frame.jpg", "x\0y"]) {
    assert.throws(() => checkMiniSkydiveAction("screenshot", { save_path: path }), /unsafe_path/);
  }
  for (const url of ["file:///private", "javascript:alert(1)", "data:image/png;", "ssh://host/", "ftp://host/",
    "applescript://host/", "https://user:pass@example.test/", "https://@example.test/"]) {
    assert.throws(() => checkMiniSkydiveAction("open_url", { url }), /disallowed_protocol/);
  }
  assert.throws(() => checkMiniSkydiveAction("open_app", { app: "Keychain Access" }), /sensitive_window/);
  assert.throws(() => checkMiniSkydiveAction("open_app", { app: "Editor; next" }), /disallowed_tool/);
  assert.throws(() => checkMiniSkydiveAction("batch_actions", { actions: ["open_url file:/"] }), /disallowed_tool/);
  assert.throws(() => checkMiniSkydiveAction("batch_actions", { actions: Array(9).fill({ verb: "click", x: 0, y: 1 }) }), /disallowed_tool/);
});
