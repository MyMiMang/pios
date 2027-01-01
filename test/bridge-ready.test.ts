import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { runAcp } from "../packages/runtime/src/acp.ts";
import { BridgeLease, canonicalToolsHash, detectUnknownToolSignal, possibleToolBanner } from "../packages/runtime/src/bridge-lease.ts";
import { cliSessionKey } from "../packages/runtime/src/cli-session-pool.ts";
import type { AdapterIO } from "../packages/runtime/src/protocol.ts";
import { transportFixture } from "./runtime-resilience-transport-cases.ts";

const tool = { name: "pi__read", description: "read", inputSchema: { type: "object", properties: {} } };
test("lease validates catalog, wakes on late initialized, and closes permanently", async () => {
  const lease = new BridgeLease([tool]);
  lease.listed([tool]); lease.notifyInitialized(); lease.negotiate();
  assert.equal(lease.isListed(), false);
  const pending = lease.waitForListed(500, new AbortController().signal);
  lease.listed([tool]);
  assert.equal(lease.isListed(), false);
  lease.notifyInitialized();
  assert.ok(await pending);
  lease.activate();
  assert.equal(lease.snapshot().state, "ACTIVE");
  lease.listed([]);
  assert.equal(lease.snapshot().reason, "catalog_changed");
  lease.drain(); lease.negotiate();
  assert.equal(lease.snapshot().state, "DRAINED");
  assert.equal(canonicalToolsHash([tool]), canonicalToolsHash([{ ...tool, inputSchema: { properties: {}, type: "object" } }]));
  for (const s of ["", " ", "\n", "tool"]) assert.equal(possibleToolBanner(s), false);
  const allowed = new Set(["pi.read", "department.view"]);
  for (const name of ["mcp_pios_pi__read", "mcp__pios__pi.read", "mcp_pios_department.view", "pios:pi.read", "pios/pi.read"]) {
    assert.ok(detectUnknownToolSignal(`unknown MCP tool ${name}`, allowed));
    assert.ok(!detectUnknownToolSignal(`calling ${name}`, allowed));
  }
  assert.ok(!detectUnknownToolSignal("unknown tool mcp_pios_pi__read_other", allowed));
});

const peer = `
const fs=require('node:fs'), mode=process.argv[1];
const rl=require('node:readline').createInterface({input:process.stdin});
let server, round;
let sessionId='s', listedAt;
const send=x=>console.log(JSON.stringify({jsonrpc:'2.0',...x}));
const update=u=>send({method:'session/update',params:{sessionId,update:u}});
const chunk=text=>update({sessionUpdate:'agent_message_chunk',content:{type:'text',text}});
async function rpc(method) {
  const response=await fetch(server.url,{method:'POST',headers:{Authorization:server.headers[0].value},
    body:JSON.stringify({jsonrpc:'2.0',method,id:method.startsWith('notifications')?undefined:1,
      params:{protocolVersion:'2025-06-18',name:'pi__read',arguments:{}}})});
  return response.status;
}
rl.on('line',async line=>{
  const {id,method,params}=JSON.parse(line);
  const ok=result=>send({id,result});
  if(method==='initialize') return ok({protocolVersion:1,agentCapabilities:{loadSession:true,mcpCapabilities:{http:true}}});
  if(method==='session/new'||method==='session/load') {
    server=params.mcpServers[0];
    fs.appendFileSync('trace',JSON.stringify([method,server.url])+'\\n');
    round=fs.readFileSync('trace','utf8').trim().split('\\n').length;
    if(mode.startsWith('restart-')) {
      if(method==='session/load' && params.sessionId!=='old') throw Error('wrong cached session');
      sessionId=method==='session/load'?'old':'fresh';
      if(round===2) {
        const [,oldUrl]=JSON.parse(fs.readFileSync('trace','utf8').split('\\n')[0]);
        if(await fetch(oldUrl).then(()=>true,()=>false)) throw Error('old bridge still listening');
      }
    }
    const session={sessionId,models:{currentModelId:'smoke',availableModels:[{modelId:'smoke'}]}};
    if(mode==='slow') {
      await rpc('initialize'); await rpc('notifications/initialized');
      ok(session);
      await new Promise(resolve=>setTimeout(resolve,1800));
      listedAt=Date.now();
      if(await rpc('tools/list')!==200) throw Error('list');
      return;
    }
    if(method!=='session/load'||mode==='restart-unknown') {
      await rpc('initialize');
      if(mode==='partial') fs.writeFileSync('denied',String(await rpc('tools/call')));
      else { await rpc('tools/list'); await rpc('notifications/initialized'); }
    }
    return ok(session);
  }
  if(method!=='session/prompt') throw Error(method);
  if(mode==='slow' && (!listedAt||Date.now()-listedAt>1500)) throw Error('prompt did not follow list promptly');
  if(mode.startsWith('restart-')) fs.appendFileSync('prompts',params.sessionId+'\\n');
  const call=async()=>{ if(await rpc('tools/call')!==200) throw Error('tool'); };
  if(mode.startsWith('stream')) {
    chunk(JSON.parse(mode.slice(6)));
    for(let i=0;i<100&&!fs.existsSync('ack');i++) await new Promise(r=>setTimeout(r,10));
    if(!fs.existsSync('ack')) throw Error('blocked');
    chunk('修复了 mcp_pios_pi__read 出现 unknown tool 的问题');
  } else if(round===1&&mode.startsWith('newline')) {
    chunk('\\n');
    chunk(mode==='newline-error'?'unknown tool mcp_pios_pi__read':'正常回复');
  } else if(mode==='double'||(round===1&&mode!=='resume'&&mode!=='slow')) {
    if(mode==='delta') chunk('开始');
    if(mode==='effect') await call();
    if(mode==='banner') ['Error: ','unknown tool ','mcp_pios_pi__read'].forEach(chunk);
    else if(mode==='final') return ok({stopReason:'failed',error:'unknown tool mcp_pios_pi__read'});
    else {
      update({sessionUpdate:'tool_call',toolCallId:'a',title:'mcp_pios_pi.read'});
      update({sessionUpdate:'tool_call_update',toolCallId:'a',status:'failed',rawOutput:'unknown tool'});
    }
  } else { await call(); chunk('成功'); }
  ok({stopReason:'end_turn'});
});`;

async function setup(t: TestContext, mode: string) {
  const { ctx, io, launch } = await transportFixture(t);
  const cache = new Map<string, string>();
  const path = (name: string) => join(ctx.workspaceRoot, name);
  const output: string[] = [], calls: string[] = [];
  const input: AdapterIO = { ...io, tools: [tool], cliSession: cache,
    delta(text) { output.push(text); writeFileSync(path("ack"), "1"); },
    async tool(_, name) { calls.push(name); return { value: "ok" }; } };
  assert.notEqual(cliSessionKey(ctx, input), cliSessionKey(ctx, { ...input, tools: [{ ...tool, inputSchema: {} }] }));
  if (mode.startsWith('restart-')) {
    const key = cliSessionKey(ctx, input);
    assert.ok(key);
    cache.set(key, "old");
  }
  const cli = launch(peer);
  const run = () => runAcp(ctx, input, { ...cli, program: { file: process.execPath, args: ["--eval", peer, mode] } }, [], true);
  const trace = () => readFileSync(path("trace"), "utf8").trim().split("\n").map(line => JSON.parse(line) as [string, string]);
  return { run, trace, cache, output, calls, path };
}

test("cold session/new wakes on tools/list 1800ms after acknowledgement", async t => {
  const f = await setup(t, "slow");
  await f.run();
  assert.deepEqual(f.trace().map(row => row[0]), ["session/new"]);
  assert.deepEqual(f.calls, [tool.name]);
  assert.deepEqual(f.output, ["成功"]);
});

for (const mode of ["restart-unmounted", "restart-unknown"]) test(`${mode} drains stale bridge before retry`, async t => {
  const f = await setup(t, mode);
  await f.run();
  const rows = f.trace();
  assert.deepEqual(rows.map(row => row[0]), ["session/load", "session/new"]);
  assert.notEqual(rows[0]![1], rows[1]![1]);
  assert.deepEqual([...f.cache.values()], ["fresh"]);
  assert.equal(readFileSync(f.path("prompts"), "utf8"), mode === "restart-unknown" ? "old\nfresh\n" : "fresh\n");
  assert.deepEqual(f.calls, [tool.name]);
  assert.deepEqual(f.output, ["成功"]);
});

test("load without new port handshake drains before clean new", async t => {
  const f = await setup(t, "resume");
  await f.run(); await f.run();
  const rows = f.trace();
  assert.deepEqual(rows.map(r => r[0]), ["session/new", "session/load", "session/new"]);
  assert.notEqual(rows[0]![1], rows[1]![1]);
  await assert.rejects(fetch(rows[1]![1]));
  assert.deepEqual(f.output, ["成功", "成功"]);
  assert.deepEqual(f.calls, [tool.name, tool.name]);
});
for (const mode of ["newline-error", "banner", "failed", "final", "partial", "delta", "effect", "double"]) test(`bridge ${mode}`, async t => {
  const f = await setup(t, mode);
  if (["partial", "delta", "effect", "double"].includes(mode)) {
    await assert.rejects(f.run(), { reason: "acp_bridge_unmounted" });
    if (mode === "partial") assert.equal(readFileSync(f.path("denied"), "utf8"), "400");
    assert.equal(f.cache.size, 0);
    assert.deepEqual(f.calls, mode === "effect" ? [tool.name] : []);
    assert.deepEqual(f.output, mode === "delta" ? ["开始"] : []);
    assert.equal(f.trace().length, mode === "double" ? 2 : 1);
  } else {
    await f.run();
    assert.deepEqual(f.output, ["成功"]);
    assert.deepEqual(f.calls, [tool.name]);
    assert.deepEqual(f.trace().map(r => r[0]), ["session/new", "session/new"]);
  }
});
for (const first of ["tool", "修复了 mcp_pios_pi__read 出现 unknown tool"]) test(`immediate ${JSON.stringify(first)}`, async t => {
  const f = await setup(t, "stream" + JSON.stringify(first));
  await f.run();
  assert.deepEqual(f.output, [first, "修复了 mcp_pios_pi__read 出现 unknown tool 的问题"]);
  assert.equal(f.trace().length, 1);
});

test("leading newline joins normal reply", async t => {
  const f = await setup(t, "newline-normal");
  await f.run();
  assert.deepEqual(f.output, ["\n正常回复"]);
  assert.equal(f.trace().length, 1);
});
