import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { existsSync, linkSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isParallelReadOnlyTool, isParallelReadOnlyCall, PRODUCT_MANIFEST } from '@pios/contracts';
import { createPiDirectPerform, createPiWorkspaceTools } from '@pios/pi-adapter';
import { directApi } from '../packages/runtime/src/direct.ts';
import { createToolLane, withBridge } from '../packages/runtime/src/mcp.ts';
import { readTurn } from '../packages/runtime/src/api-response.ts';
import { shouldSendPromptCacheKey } from '../packages/runtime/src/api-request.ts';
import { channelDefinition } from '../packages/runtime/src/catalog.ts';
import { summarizeArgs } from '../apps/desktop/chat-tools-format.ts';
import { summarizeToolArgs, summarizeToolOutput } from '../apps/desktop/tool-trace.ts';
import { definitions } from '../apps/desktop/tool-definitions.ts';
import { staticSystem } from '../apps/desktop/prompt-layout.ts';
import { fixture } from './support.ts';
import { lab } from './tools-support.ts';
import { api, array, chatReply, configure, environment, event, obj, selection, server, turn } from './runtime-support.ts';

for (const transport of ['direct', 'sdk', 'bridge']) for (const mixed of [false, true]) {
  test(`${transport}: ${mixed ? 'exclusive barrier' : 'overlapping reads, ordered replies and wall time'}`, async t => {
    const names = ['department.view', ...(mixed ? ['pi.write'] : []), 'skill.read'];
    const wire = names.map(n => n.replaceAll('.', '__'));
    let requests = 0, peak = 0, running = 0, start = 0, end = 0, wait = 0;
    const replies: string[] = [], finished: string[] = [];
    const mock = await server(t, (body, res) => {
      if (requests++) {
        for (const m of array(body.messages).map(obj).filter(m => m.role === 'tool')) replies.push(String(m.tool_call_id));
        return chatReply(res, 'done');
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      event(res, { model: 'echo', choices: [{ delta: { tool_calls: wire.map((name, index) => ({ index, id: `c${index}`,
        function: { name, arguments: '{}' } })) }, finish_reason: 'tool_calls' }] });
      res.end('data: [DONE]\n\n');
    });
    const h = environment(t, { runtime: { async directPerform(ctx, signal, io) {
      if (transport === 'bridge') {
        await withBridge(io, async (access, activate) => {
          assert(access); activate();
          const post = async (name: string, index: number) => {
            const response = await fetch(access.url, { method: 'POST', headers: { Authorization: access.authorization },
              body: JSON.stringify({ jsonrpc: '2.0', id: index, method: 'tools/call', params: { name, arguments: {} } }) });
            const result = obj(obj(await response.json()).result);
            assert(!result.isError);
            return JSON.parse(String(obj(array(result.content)[0]).text)) as string;
          };
          if (mixed) await Promise.all([post('pi__write', 0), post('pi__write', 1)]);
          else assert.deepEqual(await Promise.all(wire.map(post)), names);
        });
        io.dispatched(false); io.delta('done'); io.observed('chat', null);
      } else await (transport === 'direct' ? directApi : createPiDirectPerform())(ctx, signal, io);
      wait = io.toolWaitMs();
    } } });
    await configure(h.runtime, api(mock.url));
    const { session, input } = turn(h, selection(), names);
    await session.execute({ ...input, async invoke(_ctx, name) {
      start ||= performance.now(); peak = Math.max(peak, ++running);
      await delay(name === 'department.view' ? 125 : 85);
      running--; end = performance.now(); finished.push(name);
      return { value: name };
    } });
    if (transport !== 'bridge') assert.deepEqual(replies, names.map((_, i) => `c${i}`));
    if (mixed) {
      assert.equal(peak, 1);
      if (transport !== 'bridge') assert.deepEqual(finished, names);
    } else {
      assert(peak >= 2); assert(wait >= 110 && wait <= end - start + 35, `wait=${wait} wall=${end-start}`);
    }
  });
}

test('FIFO prevents later reads overtaking a writer and isolates one-use selections', async () => {
  for (const name of ['pi.bash','pi.patch','pi.host.screen','host.input','browser.open','sandbox.exec','pi.mail.read','mcp.x'])
    assert(!isParallelReadOnlyTool(name));
  assert(isParallelReadOnlyTool('pi__read'));
  assert(!isParallelReadOnlyCall('workspace__read', { selection: 'ticket' }));
  const enqueue = createToolLane(), order: number[] = [];
  await Promise.all(['pi.read','pi.ls','workspace.read','pi.find','pi.write'].map((name,i) =>
    enqueue(name, i === 2 ? { selection: 'ticket' } : {}, async () => { await delay(i === 0 ? 40 : 1); order.push(i); })));
  assert.deepEqual(order, [1,0,2,3,4]);
});

test('gateway and dispatcher overlap, audit counts repeated starts and drains interrupted reads', async t => {
  const h = await lab(t), a = h.open('并读', ['workspace.list','workspace.read','workspace.write']);
  const id = a.run.id, rev = h.s.toolsPolicy().rev;
  const rows = () => h.db.prepare('SELECT outcome FROM tool_audit_log WHERE run_id=? ORDER BY seq').all(id).map(row => row.outcome);
  const calls = [a.call('workspace.list'), a.call('workspace.list')];
  assert.deepEqual(rows(), ['started','started']);
  assert.throws(() => a.gateway.conclude(), /Unconfirmed/);
  assert.throws(() => h.s.askTool(id,'workspace.write',rev,{ kind:'tool', action:{ summary:'写入', parameters:{} } }), /unresolved/);
  await Promise.all([...calls, assert.rejects(a.call('workspace.write',{ path:'x',content:'x' }), /in progress/),
    assert.rejects(a.call('workspace.read',{selection:'ticket'}), /in progress/)]);
  for (const name of ['workspace.list','workspace.list','workspace.read']) h.s.beginTool(id,name,rev,null);
  h.s.endTool(id,'workspace.read',null,'failed');
  assert.equal(h.s.scenes().scenes.find(s => s.runId === id)?.step,'workspace.list');
  assert.throws(() => h.s.endTool(id,'workspace.read',null,'failed'), /Not the live action/);
  a.stop(); h.s.markRunDrained(id);
  assert.deepEqual(rows().slice(-3), ['failed','failed','failed']);
});

const patch = createPiWorkspaceTools().find(tool => tool.name === 'pi.patch')!;
function apply(root: string, operations: unknown[], fullAccess = false) {
  return patch.execute(root, { operations }, new AbortController().signal, root,
    { fullAccess, writerRoot: join(root,'core') }).then(obj);
}
const edit = (oldText: string, newText = 'REPLACEMENT') => ({ oldText, newText });
const create = (path: string, content = 'PRIVATE_BODY') => ({ action:'create',path,content });
test('patch handles CRLF, fuzzy blocks, guarded subfolders and compact private receipts', async t => {
  const root = realpathSync(fixture(t).testBase);
  for (const name of ['a','b','c']) writeFileSync(join(root,name),'one  \r\ntwo\r\nthree\r\n');
  const operations = [create('./new/d'), { action:'edit',path:'./a',edits:[edit('one\ntwo','x\ny'),edit('three')] },
    {action:'rename',path:'b',toPath:'moved/b'}, {action:'delete',path:'c'}];
  const result = await apply(root, operations, true);
  assert.equal(result.applied,4,JSON.stringify(result));
  assert.equal(readFileSync(join(root,'a'),'utf8'),'x\r\ny\r\nREPLACEMENT\r\n');
  assert.equal(readFileSync(join(root,'new/d'),'utf8'),'PRIVATE_BODY');
  assert(existsSync(join(root,'moved/b')) && !existsSync(join(root,'b')) && !existsSync(join(root,'c')));
  const args = { operations };
  const preview = summarizeToolOutput(result,'pi.patch',args).preview;
  assert.equal(preview,'已批量应用补丁（4 个文件）');
  assert.doesNotMatch(JSON.stringify([summarizeArgs('pi.patch',args),summarizeToolArgs(args,'pi.patch'),result]),/PRIVATE_BODY|REPLACEMENT|three/);
  if (process.platform === 'darwin') {
    const alias = `/tmp/patch-${crypto.randomUUID()}`;
    const { unlinkSync } = await import('node:fs');
    assert.equal((await apply(root,[create(alias)],true)).ok,true);
    t.after(() => unlinkSync(alias));
  }
});
test('patch validates the whole batch before touching any bytes', async t => {
  const root = realpathSync(fixture(t).testBase);
  writeFileSync(join(root,'a'),'one two one');
  const change = (...edits: ReturnType<typeof edit>[]) => ({action:'edit',path:'a',edits});
  for (const [op,code] of [[change(edit('absent')),'match_not_found'],[change(edit('one')),'ambiguous_match'],
    [change(edit('one two'),edit('two')),'overlapping_edits'],[create('./new/a'),'duplicate_patch_path'],
    [{action:'rename',path:'a',toPath:'new/a'},'duplicate_patch_path'],[create('a'),'file_exists'],
    [create('big','a'.repeat(1048577)),'file_too_large']] as const) {
    const result = await apply(root,[create('new/a'),op]);
    assert.equal(result.code,code); assert.equal(result.index,1); assert(!existsSync(join(root,'new')));
    assert.equal(readFileSync(join(root,'a'),'utf8'),'one two one');
  }
  assert.equal((await apply(root,Array.from({length:5},(_,i)=>create(String(i),'x'.repeat(1048576))))).code,'patch_too_large');
  assert(!existsSync(join(root,'0')));
  symlinkSync(join(root,'a'),join(root,'sym')); symlinkSync(root,join(root,'dir'));
  writeFileSync(join(root,'original'),'content'); linkSync(join(root,'original'),join(root,'hard'));
  for (const full of [true,false]) {
    for (const path of ['../escape','safe/../escape','a\u200b','.git/config','.env','.ssh/key',PRODUCT_MANIFEST.dbFileName,'dir/new','core/data'])
      assert.equal((await apply(root,[create(path)],full)).ok,false,path);
    for (const path of ['sym','hard']) assert.equal((await apply(root,[{action:'delete',path}],full)).ok,false);
  }
});

test('authority-specific prompt sections and concise catalog retain contractual keywords', async t => {
  const h = await lab(t), a = h.open('目录',['workspace.list']);
  const render = (names: string[]) => staticSystem(h.s,h.runtime,names,['workspace.list'],false,false,null,undefined,{
    role:a.role,target:'task',lane:'front',tools:true,fullAccess:false,temporary:false,followup:false,completionReceipt:false,
    brainSupplement:false,frontCanSupplement:false,hubDir:null,mailboxes:[] });
  const bare = render(['workspace.list']);
  assert.doesNotMatch(bare,/需要直观展示多方案|长期记忆只保存|staffTools|allowedModels/);
  assert.match(render(['pi.memory_recall']),/长期记忆只保存/);
  assert.match(render(['pi.stage.present']),/需要直观展示多方案/);
  for (const name of ['mission.open','department.assign','staffing.assign','role.configure','pi.org.manage'])
    assert.match(render([name]),/allowedModels.*staffTools/);
  for (const spec of createPiWorkspaceTools()) assert.doesNotMatch(spec.description,/完全权限|本机软件/);
  const [staff,...reports] = definitions(['staffing.assign','task.report','mission.complete'],new Map());
  for (const word of ['常设专员','禁止为单任务','同岗多任务并发','独占文件白名单','docs/CODE_MAP.md','落点文件与写入边界'])
    assert(staff?.description.includes(word));
  for (const tool of reports) {
    assert(!tool.description.includes(String(obj(obj(tool.inputSchema.properties).result).description)));
    assert.match(tool.description,/artifactId（UUID）.*严禁传入交付总结正文/);
  }
});

test('auto routing, explicit overrides, catalog and Responses usage aliases', () => {
  const send = shouldSendPromptCacheKey;
  const kind = 'openai-compatible', url = 'https://relay.example/v1';
  for (const model of ['GPT-4o','vendor/gpt-5','gpt-6','o1','o3-mini','o4.test','codex-x']) assert(send(kind,url,model));
  for (const model of ['claude','qwen','gemini','deepseek','kimi','glm','o31']) assert(!send(kind,url,model));
  for (const host of ['api.deepseek.com','openrouter.ai','api.siliconflow.cn','dashscope.aliyuncs.com','dashscope-intl.aliyuncs.com',
    'api.moonshot.cn','api.moonshot.ai','open.bigmodel.cn','api.z.ai','x.volces.com','api.x.ai','generativelanguage.googleapis.com',
    'api.anthropic.com','127.0.0.1','localhost','[::1]','0.0.0.0','10.0.0.1','192.168.1.1','172.16.2.1','172.31.255.1','dev.local'])
    assert(!send(kind,`https://${host}`,'gpt-5'),host);
  assert(!send(kind,'http://relay.example','gpt-5')); assert(send(kind,'https://api.openai.com','custom'));
  for (const k of ['openai',kind,'openai-responses','anthropic','gemini'] as const) {
    const supported = k.startsWith('openai');
    assert.equal(send(k,url,'gpt-5','enabled'),supported); assert(!send(k,url,'gpt-5','disabled'));
    for (const mode of ['auto','enabled','disabled'] as const) {
      const parse = () => channelDefinition({...api(k === 'gemini' ? `${url}/{model}` : url,k),promptCacheKeyMode:mode});
      if (supported) assert.equal(parse().promptCacheKeyMode,mode);
      else assert.throws(parse,/invalid_prompt_cache_key_mode/);
    }
  }
  for (const field of ['input_tokens_details','prompt_tokens_details']) {
    const reader = readTurn({account:{channel:{kind:'openai-responses'}},assertLive(){},delta(){}},0);
    reader.push('json',{status:'completed',usage:{[field]:{cached_tokens:123}},output:[{type:'message',content:[{type:'output_text',text:'ok'}]}]});
    assert.equal(reader.finish().usage.cachedInputTokens,123);
  }
});
