import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { allowedTools } from "../packages/runtime/src/policy.ts";
import { supportsNativeReadOnlySandbox, wrapReadOnlyShell } from "../packages/pi-adapter/src/pi-tools-guard.ts";
import { harness, instruction, profile, project, start } from "./company-support.ts";

test("QA shell denies project writes and allows isolated output or fails closed", t => {
  const local = resolve(".local");
  mkdirSync(local, { recursive: true });
  const base = mkdtempSync(join(local, "qa-seatbelt-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const repo = join(base, "repo"), tmp = join(base, "tmp");
  mkdirSync(repo); mkdirSync(tmp); writeFileSync(join(repo, "source"), "original");
  const launch = () => wrapReadOnlyShell("/bin/sh", ["-c", 'echo ok > "$1/output" && ! echo changed > source', "qa", tmp], [repo], tmp);
  if (!supportsNativeReadOnlySandbox()) { assert.throws(launch); return; }
  assert.throws(() => wrapReadOnlyShell("/bin/sh", [], [repo], repo));
  const { file, args } = launch();
  const result = spawnSync(file, [...args], { cwd: repo });
  assert.equal(result.status, 0);
  assert.equal(readFileSync(join(repo, "source"), "utf8"), "original");
  assert.equal(readFileSync(join(tmp, "output"), "utf8"), "ok\n");
});

test("QA specialist session binds identity, read-only policy, target and supersession", t => {
  const store = harness(t).store, p = project(store, "QA 专项");
  const task = { ...instruction("独立验收"), qaVerification: true as const };
  assert.throws(() => store.staffAndAssign(p.head.id, [{ task, hire: { ...profile("编辑"), toolCaps: ["pi.edit"] } }]));
  const [child] = store.staffAndAssign(p.head.id, [{ task, hire: profile("验收") }]);
  assert(child);
  const run = start(store, p.root, child);
  const toolCaps = ["pi.bash", "pi.terminal", "pi.read", "sandbox.exec", "pi.write", "unexpected", "qa.record"];
  const role = { ...store.getRoleVersion(run.roleVersionId), toolCaps };
  const names = allowedTools(role, run.target, toolCaps, { qaVerification: true });
  assert.deepEqual(names.filter(n => toolCaps.includes(n)).sort(), ["pi.read", "qa.record"]);
  assert(!allowedTools(role, run.target, toolCaps).includes("qa.record"));
  assert(allowedTools(role, run.target, toolCaps, { qaVerification: true, qaShellSandboxAvailable: true }).includes("pi.bash"));
  const input = { state: "pending" as const, buildHash: "a".repeat(64), codeHead: "b".repeat(40), buildSource: "bundle" as const,
    bundleDigest: "a".repeat(64), evidence: {}, readonlySandboxVerified: true };
  assert.throws(() => store.recordQaVerificationForRun(p.head.id, input));
  assert.throws(() => store.recordQaVerificationForRun(run.id, { ...input, expectedQaRoleIds: [] }));
  assert.throws(() => store.recordQaVerificationForRun(run.id, { ...input, readonlySandboxVerified: false }));
  store.recordQaVerificationForRun(run.id, input);
  const next = { ...input, codeHead: "c".repeat(40) };
  assert.throws(() => store.recordQaVerificationForRun(run.id, { ...next, state: "testing" }));
  assert.equal(store.recordQaVerificationForRun(run.id, { ...next, supersedeStale: true }).receipt.round, 2);
  store.recordQaVerificationForRun(run.id, { ...next, state: "testing" });
  store.recordQaVerificationForRun(run.id, { ...next, state: "passed", evidence: { device: "Mac", themes: ["light", "dark"],
    steps: ["切换"], expectedActual: "一致", evidenceRefs: ["qa/check.png"], counterexampleChecked: true, retestVerified: true } });
  const expected = { expectedBuildHash: next.buildHash, expectedCodeHead: next.codeHead, expectedBundleDigest: next.bundleDigest,
    expectedBuildSource: next.buildSource, expectedQaRoleIds: [run.roleId] };
  assert(store.verifyQaGate(p.root.id, expected).ok);
  assert(!store.verifyQaGate(p.root.id, { ...expected, expectedCodeHead: input.codeHead }).ok);
});
