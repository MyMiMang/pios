import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import type { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { openCompanyWithWriter } from "@pios/company";
import { acquireWriter, commandClient, runtimeFiles, toolFiles } from "@pios/platform";
import { allowedTools, createRuntime } from "@pios/runtime";
import type { ApprovalCard, ApprovalId, ToolSwitches } from "@pios/contracts";
import { createToolKit, type ToolEngines } from "../packages/tools/src/index.ts";
import { createGateway, type ActiveAttempt } from "../apps/desktop/gateway.ts";
import { definitions, installedTools } from "../apps/desktop/tool-definitions.ts";
import { startHost } from "../apps/desktop/host.ts";
import { binding, first, instruction, profile } from "./company-support.ts";
import { api, configure, model, obj, ok, selection, server } from "./runtime-support.ts";
import { scenario, setup, type Scenario } from "./scenario.ts";
import { fixture } from "./support.ts";

export async function lab(t: TestContext, engines: ToolEngines = {}, proxy: string | null = null) {
  const ends: (() => Promise<void>)[] = [];
  let shutdown: (() => void) | undefined;
  t.after(async () => { try { for (const end of ends) await end(); } finally { shutdown?.(); } });
  const f = fixture(t);
  const writer = acquireWriter(f);
  const s = openCompanyWithWriter(writer, f);
  shutdown = s.close;
  assert("db" in s);
  const db = s.db as DatabaseSync;
  const runtime = createRuntime(s.instanceId, runtimeFiles(writer));
  const mock = await server(t, () => assert.fail("No model requests from a gateway harness"));
  if (proxy) await runtime.change({ kind: "proxy.put", expectedRevision: 0, proxy: { id: "bound", url: proxy } });
  await configure(runtime, api(mock.url, "openai", [model("chat"), model("lead"), model("write")]), proxy ? "bound" : null);
  s.initializeCompany(setup);
  const files = toolFiles(writer);
  const kit = createToolKit(files, s, engines);
  const policy = (patch: Partial<ToolSwitches>) => s.setToolsPolicy(s.toolsPolicy().rev, patch);
  const waiters = new Map<ApprovalId, (v: ApprovalCard) => void>();
  function open(label: string, capabilities: string[], constraints: string[] = []) {
    const msg = s.submitMessage({ clientId: label, content: label });
    const chat = s.startRun({ kind: "chat", messageId: msg.id });
    const root = s.openMission(chat.id, {
      title: label, goal: label, hardConstraints: constraints, acceptance: [{ id: "facts", check: "验证", requirement: "准确" }],
      assignments: [{ department: { name: label, kind: "standing", charter: label,
        head: profile("主管", selection({ model: "lead" })) }, task: instruction("组织") }],
    });
    const task = first(s.getMissionTree(root.id).tasks);
    const head = s.startRun({ kind: "task", taskId: task.id, expectedRev: 1, expectedEpoch: 1 });
    const child = first(s.staffAndAssign(head.id, [{ task: instruction("核对"), hire: {
      ...profile("员工", selection({ model: "write" })), toolCaps: capabilities,
    } }]));
    const run = s.startRun({ kind: "task", taskId: child.id, expectedRev: 1, expectedEpoch: 1 });
    const role = s.getRoleVersion(run.roleVersionId);
    const manifest = installedTools(kit.catalog());
    const names = allowedTools(role, run.target, [...manifest.keys()]);
    const active: ActiveAttempt = { run, controller: new AbortController(), pending: new Set(), ended: Promise.resolve() };
    const session = runtime.createRunSession({ run, role, companyId: s.getCompany().id, tools: names, oneShot: false,
      ephemeral: false, abortSignal: active.controller.signal, assertLive() { assert.equal(s.getRun(run.id).state, "running"); } });
    const ctx = session.context;
    kit.attach(ctx, session.fixedEgress());
    ends.push(async () => { session.abort(); await kit.finish(run.id); });
    const gateway = createGateway(s, runtime, active, waiters, definitions(names, manifest), manifest);
    async function call(name: string, args: Record<string, unknown> = {}) {
      return obj((await gateway.invoke(ctx, name, args)).value);
    }
    function decide(answer: "approve" | "reject" = "approve", selected?: ApprovalCard) {
      const card = selected ?? first(s.getConsoleSnapshot().waiting.filter(v => v.runId === run.id));
      const result = s.respondApproval({ ...binding(card), decision: answer });
      waiters.get(result.id)?.(result);
      return card;
    }
    function stop() {
      const result = s.pauseMission(root.id, root.epoch);
      active.controller.abort();
      return result;
    }
    const target = { runId: run.id, expectedEpoch: root.epoch, missionId: root.id };
    return { ctx, root, head, child, role, run, chat, names, target, active, call, decide, stop, session, gateway };
  }
  return { s, kit, f, db, open, files, runtime, policy };
}
export async function poll<T>(fn: () => Promise<T | undefined>, timeout = process.platform === "win32" ? 20_000 : 8_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const result = await fn();
    if (result !== undefined) return result;
    await delay(12);
  }
  throw Error("Condition not reached");
}
export async function connected(t: TestContext, options: Scenario, engines: ToolEngines = {},
  provision?: (files: ReturnType<typeof toolFiles>) => void, semantic?: Parameters<typeof startHost>[2],
  driver?: Parameters<typeof startHost>[4]) {
  let close: (() => Promise<void>) | undefined;
  t.after(async () => { await close?.(); });
  const f = fixture(t);
  if (provision) {
    const writer = acquireWriter(f);
    try { provision(toolFiles(writer)); } finally { writer.close(); }
  }
  const provider = await scenario(t, options);
  const host = await startHost(f, engines, semantic, undefined, driver);
  close = host.close;
  const call = commandClient(host.bootstrap);
  ok(await call({ kind: "channel.put", channel: provider.definition, expectedRevision: 0 }));
  ok(await call({ kind: "account.put", expectedRevision: 1, account: {
    channel: "loop", id: "test", auth: "api_key", proxyId: null,
  }, secret: "offline-only" }));
  ok(await call({ kind: "company.initialize", setup }));
  const post = async (content: string) => ok(await call({ kind: "message.submit", message: { clientId: content, content } }));
  const view = async () => ok(await call({ kind: "console.snapshot" }));
  const card = (title: string, timeout?: number) => poll(async () => (await view()).waiting.find(x => x.originPath[0] === title), timeout);
  const approve = async (p: ApprovalCard) => ok(await call({ kind: "decision.respond", response: { ...binding(p), decision: "approve" } }));
  const done = (title: string, timeout?: number) => poll(async () => {
    const snapshot = await view();
    const project = snapshot.missions.find(m => m.title === title);
    for (const item of snapshot.recent) {
      const delivered = ok(await call({ kind: "mission.tree", missionId: item.missionId }));
      if (delivered.root.title === title) {
        assert.equal(delivered.root.controlState, "completed");
        assert.equal(delivered.root.resultArtifactId, item.id);
        return delivered.root;
      }
    }
    if (project?.controlState === "paused") {
      const tree = ok(await call({ kind: "mission.tree", missionId: project.id }));
      assert.fail(JSON.stringify({ phase: tree.root.controlState,
        runs: tree.runs.map(r => [r.state, r.failureKey, r.pendingUnknownEffects]), tasks: tree.tasks.map(t => t.state) }));
    }
    return undefined;
  }, timeout);
  return { post, view, card, approve, done, call, host, provider, f };
}
