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

import { acquireWriter, runtimeFiles } from "@pios/platform";
import { createRuntime } from "@pios/runtime";
import { createPiWorkspaceConfig } from "../packages/pi-adapter/src/index.ts";
import { createGateway } from "../apps/desktop/gateway.ts";
import { createMissionWorkspaces } from "../apps/desktop/mission-workspaces.ts";
import { resolveQaRunPolicy } from "../apps/desktop/qa-target.ts";
import { definitions } from "../apps/desktop/tool-definitions.ts";
import { file, first } from "./company-support.ts";
import { fixture } from "./support.ts";
import { api, configure, model } from "./runtime-support.ts";

for (const mode of ["clean", "missing", "changed"]) test(`QA gateway Git completion: ${mode}`, async t => {
  const cleanup: (() => void)[] = [];
  t.after(() => { for (const abort of cleanup) abort(); });
  const { store } = harness(t), p = project(store, `QA-${mode}`);
  const writer = acquireWriter(fixture(t));
  t.after(() => writer.close());
  const runtime = createRuntime(store.instanceId, runtimeFiles(writer));
  for (const id of ["mock-api", "mock-cli"]) await configure(runtime, { ...api("http://127.0.0.1:1", "openai", [model("plain"), model("code", { supportsFast: true, exactThinkingLevels: ["high"] })]), id });
  const ws = createMissionWorkspaces(writer.root, createPiWorkspaceConfig(writer));
  const repo = mkdtempSync(resolve(".local/qa-git-"));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const git = (...args: string[]) => {
    const r = spawnSync("git", ["-c", "user.name=QA", "-c", "user.email=qa@example.invalid", "-c", "commit.gpgSign=false", ...args],
      { cwd: repo, encoding: "utf8", env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null" } });
    assert.equal(r.status, 0, r.stderr);
  };
  git("init"); git("commit", "--allow-empty", "-m", "base");
  ws.bindForMission(p.root.id, p.root.title, repo, true);
  const child = first(store.staffAndAssign(p.head.id, [{ task: { ...instruction("验收"), qaVerification: true }, hire: profile("验收") }]));
  const qa = start(store, p.root, child);
  function gateway(run: typeof qa) {
    const role = store.getRoleVersion(run.roleVersionId), policy = resolveQaRunPolicy(store, run, role, ws);
    const tools = allowedTools(role, run.target, [], policy), controller = new AbortController();
    const session = runtime.createRunSession({ run, role, companyId: store.getCompany().id, tools, oneShot: false, ephemeral: false,
      qaVerification: policy.qaVerification, abortSignal: controller.signal, assertLive() { assert.equal(store.getRun(run.id).state, "running"); } });
    cleanup.push(() => session.abort());
    const gw = createGateway(store, runtime, { run, controller, pending: new Set(), ended: Promise.resolve() }, new Map(), definitions(tools, new Map()), new Map(),
      undefined, undefined, undefined, undefined, undefined, ws, undefined, undefined, undefined, undefined, policy.readonlySandboxVerified(tools), [qa.roleId]);
    return { gw, call: async (name: string, args: Record<string, unknown>) => (await gw.invoke(session.context, name, args)).value };
  }
  const specialist = gateway(qa), head = gateway(p.head);
  const record = (state: string) => specialist.call("qa.record", { state, evidence: state !== "passed" ? {} : {
    device: "Mac", themes: ["light", "dark"], steps: ["切换"], expectedActual: "一致", evidenceRefs: ["qa/check.png"], counterexampleChecked: true, retestVerified: true } });
  const dirty = join(repo, "new.txt");
  if (mode !== "missing") {
    await record("pending"); await record("testing");
    writeFileSync(dirty, "change");
    await assert.rejects(record("passed"), /dirty worktree/);
    rmSync(dirty); await record("passed");
  }
  const result = store.submitArtifact(qa.id, file("验收记录")).id;
  store.verifyArtifact(result, { level: "checked" }); store.finishRun(qa.id, result);
  store.reviewTask(p.head.id, child.id, child.rev, "pass", "已核对");
  const report = () => head.call("task.report", { result, completeMission: true });
  writeFileSync(dirty, "change"); await assert.rejects(report(), /clean worktree/); rmSync(dirty);
  if (mode === "clean") {
    await report(); const disposition = head.gw.conclude();
    assert(disposition.type === "complete_direct" && disposition.qaRequirement);
    assert.equal(disposition.result, result);
    return;
  }
  if (mode === "changed") git("commit", "--allow-empty", "-m", "next");
  const blocked = { ok: false, reason: "mission_not_ready", error: "Current build has not passed QA" };
  assert.deepEqual(await report(), blocked);
  store.finishRun(p.head.id, result);
  const gm = start(store, p.root);
  store.reviewTask(gm.id, p.parent.id, p.parent.rev, "pass", "已核对");
  assert.deepEqual(await gateway(gm).call("mission.complete", { result }), blocked);
});
