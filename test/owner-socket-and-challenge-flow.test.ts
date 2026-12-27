import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync } from "node:fs";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { promisify } from "node:util";
import { isHex32, type ConsoleSnapshot, type Department, type Run, type Task } from "@pios/contracts";
import { acquireWriter, commandClient } from "@pios/platform";
import { startHost } from "../apps/desktop/host.ts";
import { guardWorkspacePath, isProtectedLocalReference } from "../packages/pi-adapter/src/pi-tools-guard.ts";
import { first, profile } from "./company-support.ts";
import { api, array, callTool, chatReply, model, obj, ok, selection, server, type Json } from "./runtime-support.ts";
import { currentProviderTurn, parseProviderPrompt, setup } from "./scenario.ts";
import { dataKey, fixture, repo } from "./support.ts";
import { poll } from "./tools-support.ts";

const exec = promisify(execFile);
const brainPick = selection({ model: "design" });
const headPick = selection({ model: "lead" });
const specialistPick = selection({ model: "write" });
const modelChannel = (url: string) => api(url, "openai", setup.allowedModels.map(p => model(p.model)));

async function hostFixture(t: TestContext, handle: Parameters<typeof server>[1]) {
  const base = mkdtempSync(join(realpathSync(tmpdir()), "ctl-"));
  const root = join(base, "store");
  const fixture = { testBase: base, env: { [dataKey]: root } };
  let host: Awaited<ReturnType<typeof startHost>> | undefined;
  t.after(async () => { try { await host?.close(); } finally { rmSync(base, { recursive: true, force: true }); } });
  const provider = await server(t, handle);
  host = await startHost(fixture);
  const call = commandClient(host.bootstrap);
  ok(await call({ kind: "channel.put", channel: modelChannel(provider.url), expectedRevision: 0 }));
  ok(await call({ kind: "account.put", expectedRevision: 1, account: { channel: "loop", id: "test", auth: "api_key", proxyId: null },
    secret: "offline-only" }));
  const company = ok(await call({ kind: "company.initialize", setup }));
  const routes = ok(await call({ kind: "chat.routes.get" }));
  const configured = ok(await call({ kind: "chat.routes.set", expectedRev: routes.rev, routes: { front: selection(), brain: brainPick } }));
  return { host, call, company, routes: configured, root, base, fixture,
    snapshot: async () => ok(await call({ kind: "console.snapshot" })) };
}

function socketRequest(path: string, payload: unknown): Promise<Json> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    const client = createConnection({ path }, () => client.write(JSON.stringify(payload) + "\n"));
    client.setTimeout(2500, () => client.destroy(new Error("未收到控台响应")));
    client.on("error", reject).on("data", (chunk: Buffer) => chunks.push(chunk));
    client.on("close", hadError => {
      if (hadError) return;
      try { resolve(obj(JSON.parse(Buffer.concat(chunks).toString("utf8")))); }
      catch (error) { reject(error); }
    });
  });
}

function controlFiles(root: string) {
  const dir = join(root, "ctl");
  return { dir, path: join(dir, "ctl.sock"), meta: join(dir, "ctl.json") };
}

function ownerCredentials(root: string) {
  const { dir, path, meta } = controlFiles(root);
  assert(Buffer.byteLength(path) < 100, "Unix socket fixture path is too long");
  const socket = lstatSync(path), metadata = lstatSync(meta);
  assert(socket.isSocket());
  assert(metadata.isFile());
  for (const st of [socket, metadata]) {
    assert.equal(st.mode & 0o7777, 0o600);
    assert.equal(st.uid, process.getuid?.());
    assert.equal(st.nlink, 1);
  }
  assert.equal(lstatSync(dir).mode & 0o7777, 0o700);
  assert(!readdirSync(dir).some(name => name !== "ctl.sock" && name !== "ctl.json"), "staging entries must not remain");
  const { version, socket: published, token, instanceId, bootId, pid } = obj(JSON.parse(readFileSync(meta, "utf8")));
  assert.deepEqual([version, published, pid], [1, path, process.pid]);
  assert(isHex32(token) && isHex32(instanceId) && isHex32(bootId), "invalid control metadata");
  return { dir, path, meta, token, instanceId, bootId };
}

function snapshotFrom(result: Json) {
  assert.equal(result.ok, true);
  return result.value as ConsoleSnapshot;
}

const posixOnly = { skip: process.platform === "win32" };
test("本机控台经真实宿主记账，CLI 子命令贯通，关闭清理且启动轮换 token", posixOnly, async t => {
  const seen: string[] = [];
  const h = await hostFixture(t, (body, res) => {
    const { payload } = parseProviderPrompt(currentProviderTurn(body).text);
    assert(typeof payload.request === "string");
    seen.push(payload.request);
    return chatReply(res, "来自真实调度的答复");
  });
  const control = ownerCredentials(h.root);
  for (const path of [control.meta, control.path]) {
    assert.equal(isProtectedLocalReference(path, h.root), true);
    assert.throws(() => guardWorkspacePath(h.base, path, false, false, { fullAccess: true, writerRoot: h.root }), /protected_path/);
  }
  const identity = h.host.bootstrap.identity;
  assert.deepEqual([control.instanceId, control.bootId], [identity.instanceId, identity.bootId]);
  assert.throws(() => { const duplicate = acquireWriter(h.fixture); duplicate.close(); }, /Writer unavailable/);
  const send = (command: Json) => socketRequest(control.path, { token: control.token, command });
  const snapshot = { kind: "company.snapshot" };
  assert.equal(snapshotFrom(await send(snapshot)).company.id, h.company.id);
  const routes = await send({ kind: "chat.routes.get" });
  assert.deepEqual(routes, { ok: true, value: h.routes });
  assert.deepEqual(await socketRequest(control.path, { command: snapshot }), { ok: false, code: "unauthorized" });
  const wrong = (control.token.startsWith("0") ? "1" : "0") + control.token.slice(1);
  assert.deepEqual(await socketRequest(control.path, { token: wrong, command: snapshot }), { ok: false, code: "unauthorized" });
  assert.deepEqual(await send({ kind: "internal.host_witness.bind" }), { ok: false, code: "denied" });
  assert.deepEqual(await socketRequest(control.path, { token: control.token, command: [snapshot] }), { ok: false, code: "unauthorized" });
  const submitted = await send({ kind: "message.submit", input: { clientId: "owner-socket-test", content: "核对控台直发" } });
  assert.equal(submitted.ok, true);
  const cli = async (...args: string[]) => {
    const { stdout, stderr } = await exec(process.execPath, [join(repo, "scripts", "pios-ctl.mjs"), "--data-dir", h.root, ...args], {
      timeout: 4000, windowsHide: true,
    });
    assert.equal(stderr, "");
    assert(!stdout.includes(control.token), "CLI output must not disclose the owner token");
    const reply = obj(JSON.parse(stdout));
    assert.equal(reply.ok, true);
    return reply;
  };
  assert.equal(snapshotFrom(await cli("snapshot")).company.id, h.company.id);
  assert.deepEqual(await cli("routes"), routes);
  assert.deepEqual((await cli("missions")).value, { active: [], recent: [] });
  const viaCli = await cli("send", "核对 CLI 直发", "--lane", "brain");
  const directId = obj(submitted.value).id, cliId = obj(viaCli.value).id;
  const actual = await poll(async () => {
    const v = await h.snapshot();
    return [directId, cliId].every(id => v.replies.some(r => r.messageId === id)) ? v : undefined;
  });
  assert.deepEqual(seen, ["核对控台直发", "核对 CLI 直发"]);
  assert(actual.messages.some(m => m.id === directId && m.content === "核对控台直发"));
  assert(actual.messages.some(m => m.id === cliId && m.content === "核对 CLI 直发" && m.chatLane === "brain"));
  const history = array((await cli("history", "--lane", "brain")).value).map(obj);
  assert(history.some(row => obj(row.message).id === cliId));

  await h.host.close();
  assert(!existsSync(control.path) && !existsSync(control.meta));
  assert.deepEqual(readdirSync(control.dir), []);
  const reopened = await startHost(h.fixture);
  try {
    const next = ownerCredentials(h.root);
    assert(next.token !== control.token, "token must rotate on restart");
    assert.equal(next.instanceId, control.instanceId);
    assert.notEqual(next.bootId, control.bootId);
    assert.deepEqual(await send(snapshot), { ok: false, code: "unauthorized" });
    assert.equal(snapshotFrom(await socketRequest(next.path, { token: next.token, command: snapshot })).company.id, h.company.id);
  } finally { await reopened.close(); }
  assert(!existsSync(control.path) && !existsSync(control.meta));
});

for (const removed of [true, false]) {
  test(`运行目录${removed ? "已删除" : "已替换"}时宿主仍关闭控台连接`, { ...posixOnly, timeout: 5000 }, async t => {
    const f = fixture(t);
    const host = await startHost(f);
    t.after(host.close);
    const { dir, path, meta } = ownerCredentials(f.root);
    const client = createConnection({ path });
    t.after(() => { client.destroy(); });
    await once(client, "connect", { signal: AbortSignal.timeout(2500) });

    if (removed) {
      rmSync(f.testBase, { recursive: true });
      assert(!existsSync(dir));
    } else {
      const previous = join(f.root, "ctl-before-close");
      renameSync(dir, previous);
      mkdirSync(dir, { mode: 0o700 });
      // Keep the original file inodes to exercise the directory identity check, not just file checks.
      renameSync(join(previous, "ctl.sock"), path);
      renameSync(join(previous, "ctl.json"), meta);
    }

    await Promise.all([once(client, "close", { signal: AbortSignal.timeout(2500) }), host.close()]);
    if (removed) assert(!existsSync(dir));
    else { assert(lstatSync(path).isSocket()); assert(lstatSync(meta).isFile()); }
  });
}

const challenge = { blockerKind: "ambiguous_spec", reason: "前提硬伤：真实材料需要保留字段，原方案要求删除；建议改验收方式。" };
const acceptance = [{ id: "facts", requirement: "最终使用者可读原字段", check: "用真实材料打开正常主路径并核对字段" }];
const task = { title: "核验材料", instructions: "按真实环境核验前提", criteriaIds: ["facts"] };
const ask = "常设组有新方案，怎么做比较好？";

function requireRules(system: string, ...rules: RegExp[]) {
  for (const rule of rules) assert.match(system, rule);
}

for (const source of ["head", "specialist"] as const) {
  test(`${source === "head" ? "前台向大脑升级，组长质疑唤醒大脑" : "专员质疑唤醒直属组长"}：真实宿主与模型工具链`, async t => {
    const title = `核验真实主路径-${source}`;
    let standing: Department;
    let dir: string;
    let frontTransferred = false;
    let checkedBy: Json | undefined;
    const h = await hostFixture(t, (body, res) => {
      const { messages, text, toolMessages } = currentProviderTurn(body);
      const { payload } = parseProviderPrompt(text);
      const system = String(messages.find(m => m.role === "system")?.content);
      const replies = toolMessages.map(m => JSON.parse(String(m.content)) as unknown);
      const tools = array(body.tools ?? []).map(node => obj(obj(node).function).name);
      if (payload.request === ask) {
        assert.equal(source, "head");
        assert.equal(body.model, "chat");
        requireRules(system, /complex_analysis/, /即使已有常设组/, /绑定目录/, /无方案取舍/);
        assert(tools.includes("pi__brain__escalate") && tools.includes("pi__standing__route"));
        const context = `常设组 ID ${standing.id}，绑定目录 ${dir}`;
        if (!replies.length) return callTool(res, "pi.brain.escalate", { reason: "new_domain", goal: ask, context }, "wrong-domain");
        const blocked = obj(first(replies));
        assert.equal(blocked.ok, false);
        assert.equal(obj(blocked.standingDepartment).id, standing.id);
        assert(String(blocked.error).includes(standing.id) && String(blocked.error).includes("pi.standing.route"));
        if (replies.length === 1) return callTool(res, "pi.brain.escalate", { reason: "complex_analysis", goal: ask, context }, "complex");
        const routed = obj(replies[1]);
        assert.equal(routed.ok, true);
        assert.equal(routed.escalated, true);
        assert.deepEqual(routed.effectiveModel, brainPick);
        frontTransferred = true;
        return chatReply(res, "已转交总控核实");
      }
      if (typeof payload.request === "string") {
        assert.equal(body.model, brainPick.model);
        if (source === "head") {
          assert.match(payload.request, /complex_analysis/);
          assert(payload.request.includes(standing.id) && payload.request.includes(dir));
        } else assert.equal(payload.request, title);
        requireRules(system, /先查现实再定界/, /reuse/, /真实主路径能跑通/, /假桩/, /blocker_ambiguous_spec/);
        assert(tools.includes("mission__open"));
        return callTool(res, "mission.open", { mission: {
          title, goal: title, hardConstraints: ["按原配置试验"], acceptance, workspaceDir: dir,
          assignments: [{ department: { reuse: standing.id }, task }],
        } });
      }
      assert.equal(payload.goal, title);
      const incident = Array.isArray(payload.activeIncidents) ? obj(first(payload.activeIncidents)) : undefined;
      if (incident) {
        assert.equal(incident.failureKey, "blocker_ambiguous_spec");
        assert.equal(obj(incident.detail).reason, challenge.reason);
        checkedBy = incident;
        if (source === "head") {
          assert.equal(body.model, brainPick.model);
          assert.equal(payload.assignment, null);
          requireRules(system, /blocker_ambiguous_spec/, /客观复核/, /不强压/, /真实主路径/);
          if (!replies.length) return callTool(res, "incident.escalate", { incidentId: incident.id, target: "owner", summary: "真实材料验证后需老板确认验收变更" });
        } else {
          assert.equal(body.model, headPick.model);
          assert.equal(obj(payload.assignment).title, task.title);
          if (!replies.length) return callTool(res, "incident.resolve", { incidentId: incident.id, note: "已核对真实材料，暂不继续错误方案" });
        }
        return chatReply(res, "已按事实处置质疑");
      }
      if (body.model === headPick.model) {
        assert.equal(payload.projectWorkspaceDir, dir);
        assert(tools.includes("task__report_blocker"));
        requireRules(system, /前提体检/, /ambiguous_spec/, /唤醒总控大脑/, /实测真实环境正常主路径/);
        if (source === "head") return callTool(res, "task.report_blocker", challenge);
        if (!replies.length) return callTool(res, "staffing.assign", { assignments: [{
          hire: { ...profile("材料专员", specialistPick), skillRefs: [], toolCaps: [] }, task: { ...task, title: "独立核对现场" },
        }] });
        return chatReply(res, "已派给专员，等待独立体检");
      }
      assert.equal(source, "specialist");
      assert.equal(body.model, specialistPick.model);
      assert.equal(obj(payload.assignment).title, "独立核对现场");
      requireRules(system, /动手前先独立思考/, /真实现场/, /ambiguous_spec/, /报给组长并叫停/, /不靠假桩/);
      assert(tools.includes("task__report_blocker"));
      return callTool(res, "task.report_blocker", challenge);
    });
    dir = join(h.base, "team");
    mkdirSync(dir);
    ok(await h.call({ kind: "workspace.dir.set", path: dir }));
    standing = ok(await h.call({ kind: "department.create", name: "材料常设组", charter: "核对并整理真实材料",
      head: { ...profile("材料组组长", headPick), skillRefs: [], toolCaps: [] } }));
    ok(await h.call({ kind: "department.workspace.set", departmentId: standing.id, path: dir }));
    const original = ok(await h.call({ kind: "message.submit", message: { clientId: `start-${source}`, content: source === "head" ? ask : title,
      chatLane: source === "head" ? "front" : "brain" } }));
    const root = await poll(async () => (await h.snapshot()).missions.find(m => m.title === title));
    const tree = await poll(async () => {
      const value = ok(await h.call({ kind: "mission.tree", missionId: root.id }));
      if (!checkedBy) return undefined;
      const receiver = findReceiver(value.runs, value.tasks, source);
      return receiver?.state === "succeeded" ? value : undefined;
    });
    if (source === "head") {
      const result = await poll(async () => {
        const value = ok(await h.call({ kind: "message.result", messageId: original.id }));
        return value.outputs.length ? value : undefined;
      });
      assert(frontTransferred);
      assert.equal(first(result.outputs).text, "已转交总控核实");
    }
    assert.deepEqual((await h.snapshot()).departments.map(dept => dept.id), [standing.id]);
    const head = tree.tasks.find(v => v.depth === 1), blocked = tree.tasks.find(v => v.depth === (source === "head" ? 1 : 2));
    assert(head && blocked && checkedBy);
    assert.equal(head.departmentId, standing.id);
    assert.equal(blocked.state, "failed");
    const blockedRuns = tree.runs.filter(r => r.target.kind === "task" && r.target.taskId === blocked.id);
    assert.equal(blockedRuns.length, 1, "a spec challenge must not automatically retry the blocked task");
    assert.deepEqual([first(blockedRuns).state, first(blockedRuns).failureKey], ["failed", "blocker_ambiguous_spec"]);
    const incident = tree.incidents.find(i => i.id === checkedBy?.id);
    assert(incident);
    assert.equal(incident.runId, first(blockedRuns).id);
    assert.equal(incident.taskId, blocked.id);
    const receiver = findReceiver(tree.runs, tree.tasks, source);
    assert(receiver);
    if (source === "head") {
      assert.equal(checkedBy.supervisorRoleId, root.executiveRoleId);
      assert.equal(receiver.roleId, root.executiveRoleId);
      assert.deepEqual(receiver.modelSnapshot, h.routes.effective.brain);
      assert.equal(incident.escalatedTo, "owner");
    } else {
      assert.equal(checkedBy.supervisorRoleId, head.effectiveOwnerRoleId);
      assert.equal(receiver.roleId, head.effectiveOwnerRoleId);
      assert.deepEqual(receiver.modelSnapshot, headPick);
      assert.equal(incident.state, "resolved");
      assert(!tree.runs.some(r => r.target.kind === "mission"));
    }
    const output = tree.outputs.find(o => o.runId === receiver.id);
    assert.deepEqual(output?.receipt.route.sent, receiver.modelSnapshot);
  });
}

function findReceiver(runs: readonly Run[], tasks: readonly Task[], source: "head" | "specialist") {
  if (source === "head") return runs.find(r => r.target.kind === "mission");
  const head = tasks.find(t => t.depth === 1);
  return runs.findLast(r => r.target.kind === "task" && r.target.taskId === head?.id && r.attempt > 1);
}
