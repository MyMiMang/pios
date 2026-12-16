import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, dirname, basename } from "node:path";
import { PRODUCT_MANIFEST as product } from "@pios/contracts";
import { nativeSandbox } from "../packages/tools/src/sandbox-runner.ts";
import type { SandboxLaunch, SandboxRunner } from "../packages/tools/src/index.ts";
import { connected, lab, poll } from "./tools-support.ts";
import { callTool, obj, server, until } from "./runtime-support.ts";
import { artifact } from "./scenario.ts";

const name = "sandbox.exec";
const native = { skip: nativeSandbox() === undefined && "requires the native macOS boundary" };
const networkProbe = (url: string) => `
const net = require("node:net");
const socket = net.createConnection({ host: "127.0.0.1", port: ` + Number(new URL(url).port) + ` });
socket.on("connect", () => {
  console.log("connected");
  socket.end("GET / HTTP/1.1\\r\\nHost: loopback\\r\\nConnection: close\\r\\n\\r\\n");
});
socket.on("error", () => console.log("blocked"));
socket.resume();
`;

test("真系统沙箱：隔离读取、净环境、禁止宿主写入和直连回环；只有固定的语法检查无需审批", native, async t => {
  let attempts = 0;
  const probe = await server(t, (_body, res) => { attempts++; res.end(); });
  const h = await lab(t);
  const a = h.open("隔离", [name]);
  const file = join(a.ctx.workspaceRoot, "doc.txt");
  writeFileSync(file, "允许读取");
  writeFileSync(join(dirname(a.ctx.workspaceRoot), "other.txt"), "禁止跨目录");
  const isolated = join(dirname(a.ctx.workspaceRoot), "tmp", "private-to-cli");
  writeFileSync(isolated, "不属于子命令");
  const check = await a.call(name, { command: "node-check", code: 'throw Error("never execute");' });
  assert.equal(check.exitCode, 0, JSON.stringify(check));
  assert.equal(h.s.getConsoleSnapshot().waiting.length, 0);
  for (const timeoutMs of [0, 300001, -1, 0.25]) {
    const result = await a.call(name, { command: "node", code: "1", timeoutMs });
    assert.equal(result.code, "bad_request");
  }
  assert.equal((await a.call(name, { command: "shell", code: "denied" })).code, "bad_request");
  assert.equal((await a.call(name, { command: "node", code: "1", network: true })).code, "denied");
  const operation = a.call(name, { command: "node", code: `
    const fs = require('node:fs');
    console.log(JSON.stringify({ env: Object.keys(process.env).sort(), name: process.env[` +
      JSON.stringify(product.envPrefix + "SANDBOX_NAME") + `], value: fs.readFileSync('doc.txt', 'utf8') }));
    for (const op of [
      () => fs.writeFileSync('doc.txt', 'forbidden'),
      () => fs.readFileSync('../other.txt'),
      () => fs.readFileSync(process.env.TMPDIR + '/../private-to-cli'),
      () => fs.writeFileSync('../other.txt', 'forbidden')
    ]) { try { op(); console.log("unexpected"); } catch { console.log("denied"); } }
    ` + networkProbe(probe.url) });
  assert.equal(a.decide().kind, "tool");
  const output = await operation;
  assert.equal(output.exitCode, 0, JSON.stringify(output));
  const [line, ...rest] = String(output.stdout).trim().split("\n");
  const seen = obj(JSON.parse(line!));
  assert.equal(seen.value, "允许读取");
  assert.deepEqual(seen.env, ["LANG", product.envPrefix + "SANDBOX_NAME", "TEMP", "TMP", "TMPDIR"].sort());
  assert(String(seen.name).startsWith(product.sandboxPrefix));
  assert.deepEqual(rest, ["denied", "denied", "denied", "denied", "blocked"]);
  assert.deepEqual(readdirSync(dirname(isolated)), ["private-to-cli"]);
  assert.equal(attempts, 0);
  assert.equal(readFileSync(file, "utf8"), "允许读取");
  assert.equal(readFileSync(join(dirname(a.ctx.workspaceRoot), "other.txt"), "utf8"), "禁止跨目录");
});

test("真实写入只挂本尝试工作目录：审批前不执行，原始文件按字节保留，批准时必须仍是同一批文件", native, async t => {
  const h = await lab(t);
  const a = h.open("写入", [name]);
  const file = join(a.ctx.workspaceRoot, "note");
  writeFileSync(file, "原版");
  const input = { command: "node", writable: true, code: "require('node:fs').writeFileSync('note','修改')" };
  const denied = a.call(name, input);
  writeFileSync(file, "手改版");
  const prior = a.decide();
  assert.equal((await denied).denied, true);
  assert.equal(h.s.getMissionTree(a.root.id).approvals.find(p => p.id === prior.id)?.consumedAt, null);
  const job = a.call(name, input);
  assert.equal(readFileSync(file, "utf8"), "手改版");
  a.decide();
  const result = await job;
  assert.equal(result.exitCode, 0, JSON.stringify(result));
  assert.equal(readFileSync(file, "utf8"), "修改");
  const copies = join(dirname(a.ctx.workspaceRoot), "originals");
  const backup = join(copies, readdirSync(copies)[0]!);
  assert.equal(readFileSync(join(backup, "0"), "utf8"), "手改版");
  assert.match(readFileSync(join(backup, "index.json"), "utf8"), /note/);
});

test("绑定代理：受限程序只可连固定回环端口；没有强隔离能力时不会降级调用普通启动器", native, async t => {
  const hits = [0, 0];
  const target = await server(t, (_b, res) => { hits[1] = hits[1]! + 1; res.end("wrong"); });
  const proxy = await server(t, (_b, res) => { hits[0] = hits[0]! + 1; res.end("proxy"); });
  const h = await lab(t, {}, proxy.url);
  const a = h.open("出口", [name]);
  for (const [url, expected] of [[proxy.url, "connected"], [target.url, "blocked"]] as const) {
    const result = a.call(name, { command: "node", code: networkProbe(url), network: true });
    a.decide();
    const out = await result;
    assert.equal(String(out.stdout).trim(), expected, JSON.stringify(out));
  }
  assert.deepEqual(hits, [1, 0]);
  const sealed = h.open("未允许外发", [name], ["先不要外发"]);
  await assert.rejects(sealed.call(name, { command: "node", code: networkProbe(proxy.url), network: true }), /forbids/);
  assert.deepEqual(hits, [1, 0]);
  assert.equal(h.s.getConsoleSnapshot().waiting.length, 0);
  const blocked = await lab(t, { sandbox: { offline() { throw Error("must not downgrade"); } } }, proxy.url);
  const employee = blocked.open("不降级", [name]);
  const value = await employee.call(name, { command: "node", code: "1", network: true });
  assert.equal(value.reason, "proxy_isolation_unavailable");
  assert.equal(blocked.s.getConsoleSnapshot().waiting.length, 0);
});

const nested = `
const fs = require("node:fs");
process.on("SIGTERM", () => {});
let n = 0;
setInterval(() => fs.writeFileSync(process.env.TMPDIR + "/pulse", String(++n)), 15);
`;
// Trusted fixture executable ignores supplied code as code. The entire process group is real.
function groupFixture(launches: SandboxLaunch[]): SandboxRunner {
  const main = `
    const fs = require("node:fs");
    const { spawn } = require("node:child_process");
    const mode = fs.readFileSync(0, "utf8");
    if (mode === "A") {
      const child = spawn(process.execPath, ["-e", ` + JSON.stringify(nested) + `], {
        env: { TMPDIR: process.env.TMPDIR }, stdio: "ignore"
      });
      child.unref();
      fs.writeFileSync(process.env.TMPDIR + "/pair", process.pid + "," + child.pid);
      setInterval(() => {}, 100);
    } else if (mode === "large") {
      process.stdout.write("a".repeat(700000));
      process.stderr.write("b".repeat(500000));
      setInterval(() => {}, 100);
    } else {
      fs.writeFileSync(process.env.TMPDIR + "/b", "working");
      const timer = setInterval(() => {
        if (fs.existsSync(process.env.TMPDIR + "/finish")) { clearInterval(timer); console.log("B complete"); }
      }, 15);
    }
  `;
  return { offline(launch) { launches.push(launch); return { file: process.execPath, args: ["-e", main] }; } };
}
async function started(launched: SandboxLaunch[]) {
  await until(() => !!launched[0] && existsSync(join(launched[0].tmp, "pulse")));
  const { tmp, name } = launched[0]!;
  assert.equal(basename(tmp), name);
  assert(name.startsWith(product.sandboxPrefix));
  const pair = readFileSync(join(tmp, "pair"), "utf8").split(",").map(Number);
  assert.equal(pair.length, 2);
  return { tmp, pair };
}
async function stopped({ tmp, pair }: Awaited<ReturnType<typeof started>>) {
  assert(!existsSync(tmp));
  for (const pid of pair) {
    assert(pid > 1 && pid !== process.pid);
    await until(() => {
      try { process.kill(pid, 0); return false; }
      catch (e) { return (e as NodeJS.ErrnoException).code === "ESRCH"; }
    });
  }
}

test("真进程组：超时后即使父进程先退出，仍升级停止忽略 TERM 的后代；已消费的票据保留待核实", {
  skip: process.platform === "win32",
}, async t => {
  const launched: SandboxLaunch[] = [];
  const h = await lab(t, { sandbox: groupFixture(launched) });
  const a = h.open("超时", [name]);
  const time = performance.now();
  const result = a.call(name, { command: "node", code: "A", timeoutMs: 750 });
  assert.equal(launched.length, 0);
  const card = a.decide();
  const failed = assert.rejects(result, /sandbox_timeout/);
  const group = await started(launched);
  await failed;
  assert(performance.now() - time >= 1200);
  await stopped(group);
  assert(a.active.pending.has(name + ":" + card.id));
  assert.equal(h.db.prepare("SELECT outcome FROM tool_audit_log ORDER BY seq DESC LIMIT 1").get()?.outcome, "unknown");
  await assert.rejects(a.call(name, { command: "node", code: "A" }), /Unconfirmed/);
});

test("stdout 与 stderr 合计超过 1 MiB 强制停机，不向模型送超限内容", { skip: process.platform === "win32" }, async t => {
  const h = await lab(t, { sandbox: groupFixture([]) });
  const a = h.open("输出限制", [name]);
  const output = a.call(name, { command: "node", code: "large" });
  a.decide();
  await assert.rejects(output, /sandbox_output_limit/);
});

test("双向签名主台 + 模型真派单 + 两个进程组：停 A 等后代排空、记未知结果，B 独立完成交付", {
  skip: process.platform === "win32",
}, async t => {
  const launched: SandboxLaunch[] = [];
  const h = await connected(t, { capability: name, worker(goal, model, res, replies) {
    if (!replies.length) callTool(res, name, { command: "node", code: goal, timeoutMs: 8200 });
    else {
      assert.equal(obj(replies[0]).stdout, "B complete\n");
      callTool(res, "artifact.submit", { artifact: artifact(goal + "-" + model) }, "delivered");
    }
    return true;
  } }, { sandbox: groupFixture(launched) });
  await h.post("A");
  const a = await h.card("A");
  await h.approve(a);
  const group = await started(launched);
  await h.post("B");
  const b = await h.card("B");
  await h.approve(b);
  await until(() => !!launched[1] && existsSync(join(launched[1].tmp, "b")));
  assert.notEqual(launched[0]!.work, launched[1]!.work);
  const pause = await h.call({ kind: "mission.pause", missionId: a.missionId, expectedEpoch: a.missionEpoch });
  assert(pause.ok && pause.value.mission.controlState === "pausing");
  const tree = await poll(async () => {
    const reply = await h.call({ kind: "mission.tree", missionId: a.missionId });
    assert(reply.ok);
    return reply.value.root.controlState === "paused" ? reply.value : undefined;
  });
  await stopped(group);
  assert.deepEqual(tree.unresolvedEffects, [{ runId: a.runId, effects: [name + ":" + a.id] }]);
  assert.equal((await h.view()).missions.find(x => x.id === b.missionId)?.controlState, "active");
  writeFileSync(join(launched[1]!.tmp, "finish"), "done");
  assert.equal((await h.done("B")).id, b.missionId);
  assert.equal(launched.length, 2);
  assert(!existsSync(launched[1]!.tmp));
});
