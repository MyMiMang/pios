import assert from "node:assert/strict";
import { request } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { runAcp } from "../packages/runtime/src/acp.ts";
import { runChild, type Launch } from "../packages/runtime/src/cli-child.ts";
import { cliSessionKey } from "../packages/runtime/src/cli-session-pool.ts";
import { withBridge } from "../packages/runtime/src/mcp.ts";
import { AGY_TOOL_RESULT_MAX_BYTES, AGY_TURN_TOTAL_CHARS, toolSchemaChars, wireName,
  type AdapterIO, type ExecutionAdapter, type ModelContext } from "../packages/runtime/src/protocol.ts";
import { createRunSession, issue } from "../packages/runtime/src/session.ts";

const pick = { provider: "agy", model: "smoke", thinking: null, fast: false } as const;
const tool = { name: "pi.read", description: "Read fixture", inputSchema: { type: "object" } };

export async function transportFixture(t: TestContext) {
  const cwd = await mkdtemp(join(tmpdir(), "pios-runtime-resilience-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const controller = new AbortController();
  t.after(() => controller.abort());
  const account = {
    proxy: null, channel: { id: "agy", kind: "antigravity", models: [] },
    entry: { scope: "smoke", profile: { id: "smoke" } }, generation: 1, sent: pick,
    signal: controller.signal, assertCurrent() {}, release() {}, capabilities: { supportsAbort: true, supportsTools: true },
  } as unknown as AdapterIO["account"];
  const ctx: ModelContext = {
    abortSignal: controller.signal, workspaceRoot: cwd, companyId: "fixture-company" as NonNullable<ModelContext["companyId"]>,
    roleId: "fixture-role" as NonNullable<ModelContext["roleId"]>, oneShot: false, threadKey: "fixture-thread",
    toolWhitelist: [], modelRoute: { sent: pick, transport: "antigravity" },
  };
  const io: AdapterIO = {
    account, files: {} as AdapterIO["files"], attempt: { cwd, dispose() {} } as AdapterIO["attempt"],
    assertLive() { controller.signal.throwIfAborted(); }, timeoutMs: 12_000, toolWaitMs: () => 0,
    tools: [], images: [], system: "sys", prompt: "prompt", terminal: () => false,
    dispatched() {}, observed() {}, disconnect() {}, delta() {}, async tool() { throw Error("Unexpected tool call"); },
  };
  const launch = (source: string): Launch => ({
    program: { file: process.execPath, args: ["--eval", source] },
    env: { HOME: cwd, TMPDIR: cwd, ...(process.platform === "win32" && process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}) },
    vendor: cwd,
  });
  return { ctx, io, launch, controller };
}

const leaf = `process.on('SIGTERM', () => {}); setTimeout(() => process.exit(0), 5_000);
console.log(JSON.stringify({ ready: true }));`;
const descendant = `const {spawn} = require('node:child_process');
spawn(process.execPath, ['--eval', ${JSON.stringify(leaf)}], {stdio:['ignore','inherit','inherit']}).unref();`;

function registerChildCases() {
  for (const abort of [false, true]) {
    test(`runtime transport: ${abort ? "abort" : "exit"} drains an inherited CLI pipe within 3s`, {
      skip: process.platform === "win32" ? "requires an owned POSIX process group" : false, timeout: 4_000,
    }, async t => {
      const { ctx, io, launch, controller } = await transportFixture(t);
      const start = performance.now();
      await assert.rejects(runChild(ctx, io, launch(descendant), [], async client => {
        assert.deepEqual(await client.next(), { ready: true });
        const timer = abort ? setTimeout(() => controller.abort(), 75) : undefined;
        try { await client.next(); } finally { clearTimeout(timer); }
      }), abort ? { name: "AbortError" } : { reason: "cli_closed" });
      assert(performance.now() - start < 3_000);
    });
  }
}

function registerMcpCase() {
  test("runtime transport: MCP shuts down with a stuck call and never dispatches the next job", { timeout: 4_000 }, async t => {
    const { io } = await transportFixture(t);
    const entered = Promise.withResolvers<void>();
    const blocked = Promise.withResolvers<void>();
    const keepAlive = setTimeout(() => {}, 3_500);
    t.after(() => { clearTimeout(keepAlive); blocked.resolve(); });
    let calls = 0;
    const start = performance.now();
    await withBridge({ ...io, tools: [{ ...tool, name: wireName(tool.name) }], async tool() {
      calls++;
      entered.resolve();
      await blocked.promise;
      return { value: "late" };
    } }, async (access, activate) => {
      assert(access);
      activate();
      const send = (id: number) => {
        const sent = Promise.withResolvers<void>();
        const req = request(access.url, { method: "POST", headers: { Authorization: access.authorization } }, res => res.resume());
        req.on("error", () => sent.resolve());
        req.end(JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name: wireName(tool.name) } }), sent.resolve);
        return sent.promise;
      };
      await send(1);
      await entered.promise;
      await send(2);
      await new Promise<void>(resolve => setTimeout(resolve, 35));
    });
    assert(performance.now() - start < 3_000);
    blocked.resolve();
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(calls, 1);
  });
}

function registerAcpCases() {
  for (const reason of ["context_too_long", "cli_closed", "acp_incomplete", "fallback"] as const) {
    test(`runtime transport: ACP ${reason === "fallback" ? "preserves early resume fallback" : `clears new session on ${reason}`}`, async t => {
      const { ctx, io, launch } = await transportFixture(t);
      const store = new Map<string, string>();
      let deleted = 0, nudged = false;
      const input: AdapterIO = { ...io, cliSession: {
        get: k => store.get(k), set: (k, v) => { store.set(k, v); }, delete: k => { deleted++; store.delete(k); },
      }, beforeFinish() {
        if (reason === "fallback" || nudged) return null;
        nudged = true;
        assert.ok(key);
        assert.equal(store.get(key), "new");
        return "nudge";
      } };
      const key = cliSessionKey(ctx, input);
      assert.ok(key);
      const response = reason === "context_too_long" ? { error: { code: -32000, message: "Context window exceeded" } }
        : { result: { stopReason: "cancelled" } };
      const fail = reason === "cli_closed" ? "process.exit(0)" : `write(${JSON.stringify(response)})`;
      const fixture = launch(`const r=require('node:readline').createInterface({input:process.stdin});
let p=0,resumed=false; r.on('line',line=>{
  const x=JSON.parse(line), write=v=>console.log(JSON.stringify({jsonrpc:'2.0',id:x.id,...v}));
  const sessionId=x.params.sessionId??'new',models={currentModelId:'smoke',availableModels:[{modelId:'smoke'}]};
  if(x.method==='initialize') write({result:{protocolVersion:1,agentCapabilities:{loadSession:true}}});
  else if(x.method==='session/new'||x.method==='session/load'){
    resumed=x.method==='session/load'; write({result:{sessionId,models}});
  } else if (x.method==='session/prompt') {
    if(resumed) write({result:{stopReason:'cancelled'}});
    else if(++p===1) write({result:{stopReason:'end_turn'}});
    else ${fail};
  }
});`);
      if (reason === "fallback") {
        store.set(key, "previous");
        await runAcp(ctx, input, fixture, [], true);
        assert.equal(store.get(key), "new");
      } else {
        await assert.rejects(runAcp(ctx, input, fixture, [], true), { reason });
        assert(nudged);
        assert.equal(store.has(key), false);
      }
      assert.equal(deleted, 1);
    });
  }
}

function registerContextCases() {
  for (const mode of ["normal", "255", "256", "jump", "cumulative"] as const) {
    test(`runtime transport: Antigravity tool budget ${mode} preserves exact limits and single warnings`, async t => {
      const { ctx, io } = await transportFixture(t);
      const sys = "sys", prompt = "prompt", wire = wireName(tool.name);
      let used = sys.length + 1 + prompt.length + toolSchemaChars([tool]);
      const warnings: number[] = [];
      const adapter: ExecutionAdapter = {
        id: "fixture", capabilities: () => io.account.capabilities,
        async *execute(_ctx, _signal, output) {
          output.dispatched(false);
          let count = 0, full = 0;
          const fullCapacity = Math.floor((AGY_TURN_TOTAL_CHARS - used) /
            (AGY_TOOL_RESULT_MAX_BYTES + wire.length + JSON.stringify({ page: "00" }).length));
          for (let i = 0; i < (mode === "normal" ? 25 : mode === "jump" ? 2 : mode === "cumulative" ? 40 : 1); i++) {
            const remaining = mode === "255" || mode === "256" ? Number(mode) : mode === "jump" && i === 0 ? 60_000 : null;
            const args = mode === "cumulative" ? { page: String(i).padStart(2, "0") } : remaining === null ? { i }
              : { p: "x".repeat(AGY_TURN_TOTAL_CHARS - used - wire.length - JSON.stringify({ p: "" }).length - remaining) };
            used += wire.length + JSON.stringify(args).length;
            const reply = await output.tool("page-" + i, wire, args).catch(error => {
              if (mode === "cumulative" && error?.reason === "context_too_long") return null;
              throw error;
            });
            if (!reply) break;
            const { value } = reply;
            const bytes = Buffer.byteLength(JSON.stringify(value));
            count++;
            if (bytes === AGY_TOOL_RESULT_MAX_BYTES) full++;
            assert(bytes <= Math.min(AGY_TOOL_RESULT_MAX_BYTES, AGY_TURN_TOTAL_CHARS - used));
            if (mode === "normal" && i === 0) assert(bytes >= AGY_TOOL_RESULT_MAX_BYTES - 3);
            used += bytes;
            const warning = (value as { _piosContextWarning?: unknown })?._piosContextWarning;
            if (warning !== undefined) {
              assert.equal(typeof warning, "string");
              warnings.push(Number((warning as string).match(/(\d+)%/)?.[1]));
            }
          }
          if (mode === "cumulative") {
            assert.equal(full, fullCapacity);
            assert(count > fullCapacity && count < 40);
          }
          output.observed("smoke", null);
          yield { kind: "finished", outcome: "success" };
        },
      };
      type Binding = Parameters<typeof issue>[1];
      const binding = {
        run: { state: "running", roleVersionId: "rv", roleId: ctx.roleId, modelSnapshot: pick, id: "run", attempt: 1,
          target: { kind: "chat", messageId: "message" }, targetRev: 1, execSessionId: "session", missionId: null, missionEpoch: null },
        role: { id: "rv", roleId: ctx.roleId, kind: "executive", modelRoute: pick }, companyId: ctx.companyId,
        abortSignal: ctx.abortSignal, tools: [tool.name], oneShot: false, ephemeral: false, assertLive() {},
      } as unknown as Binding;
      const issued = issue("fixture", binding, { account: io.account, files: io.files, attempt: io.attempt,
        adapter, timeoutMs: 1_000, assertLive() {}, stop: new AbortController() });
      await createRunSession(issued).execute({ system: sys, prompt, tools: [tool], onDelta() {},
        async invoke(_ctx, _name, args) {
          const value = mode === "cumulative" ? String(args.page) + "z".repeat(AGY_TOOL_RESULT_MAX_BYTES - 4)
            : { text: "x" + "界😀".repeat(5_000), index: args.i };
          return { value };
        },
      });
      assert.deepEqual(warnings, mode === "255" ? [] : mode === "256" || mode === "jump" ? [90] : [75, 90]);
    });
  }
}

export function registerRuntimeResilienceCases() {
  registerChildCases();
  registerMcpCase();
  registerAcpCases();
  registerContextCases();
}

export const mountSource = `async function mountBridge(server) {
  if (!server) return;
  for (const [id, method] of ['initialize', 'notifications/initialized', 'tools/list'].entries()) {
    const response = await fetch(server.url, { method: 'POST', headers: { Authorization: server.headers[0].value },
      body: JSON.stringify({ jsonrpc: '2.0', method, id: id === 1 ? undefined : id, params: { protocolVersion: '2025-06-18' } }) });
    if (id === 1 ? response.status !== 202 : !response.ok || !(await response.json()).result) throw Error('MCP ' + method);
  }
}`;
