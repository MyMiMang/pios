import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { readdirSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { proof, equalProof } from "../packages/platform/src/proof.ts";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { openCompany } from "@pios/company";
import { PRODUCT_MANIFEST as product, type ParentFrame } from "@pios/contracts";
import { commandClient, verifySidecar } from "@pios/platform";
import { ok } from "./runtime-support.ts";
import { scenario, setup } from "./scenario.ts";
import { fixture, repo } from "./support.ts";

const staged = join(process.cwd(), "runtime");
const binary = join(staged, process.platform === "win32" ? "node.exe" : "node");

async function start(f: ReturnType<typeof fixture>, useStaged = false) {
  const module = pathToFileURL(join(useStaged ? staged : repo, "apps/desktop/sidecar.ts")).href;
  const code = "import {runSidecar} from " + JSON.stringify(module) +
    "; await runSidecar({testBase:process.cwd(),env:process.env});";
  const child = spawn(useStaged ? binary : process.execPath, ["--input-type=module", "-e", code], {
    cwd: f.testBase, env: { ...process.env, ...f.env }, stdio: "pipe", windowsHide: true,
  });
  const lines = createInterface({ input: child.stdout });
  const exit = once(child, "exit");
  const line = once(lines, "line");
  child.stdin.on("error", () => {});
  child.stderr.resume();
  const stop = async (crash = false) => {
    if (crash) child.kill("SIGKILL");
    else child.stdin.end();
    const result = await exit;
    lines.close();
    return result;
  };
  try {
    const nonce = randomBytes(32).toString("hex");
    child.stdin.write(product.productId + ":" + product.protocolVersion + ":" + nonce + "\n");
    const raw: unknown = await Promise.race([line.then(data => data[0]), exit.then(() => undefined)]);
    if (typeof raw !== "string" || raw.length > 4096) throw new Error("Sidecar did not send a private frame");
    const { bootstrap: boot, parentProof }: ParentFrame = JSON.parse(raw);
    assert(equalProof(parentProof, proof(boot, "parent", "pipe", nonce)));
    assert(!equalProof(parentProof, proof(boot, "parent", "pipe", "00".repeat(32))));
    await verifySidecar(boot);
    return { boot, stop };
  } catch (error) {
    await stop(true);
    throw error;
  }
}

test("真实子进程独占写锁；强制结束仅限测试子进程；内核释放后同库立即恢复", async t => {
  const f = fixture(t);
  const child = await start(f);
  try {
    assert.throws(() => openCompany(f), /Writer unavailable/);
    assert.throws(() => openCompany(f), /Writer unavailable/);
  } finally {
    const [code, signal] = await child.stop(true);
    assert(signal === "SIGKILL" || code !== 0);
  }
  const reopened = openCompany(f);
  try {
    assert.equal(reopened.instanceId, child.boot.identity.instanceId);
    assert.notEqual(reopened.bootId, child.boot.identity.bootId);
    assert.equal(reopened.db.prepare("PRAGMA integrity_check").get()?.integrity_check, "ok");
  } finally { reopened.close(); }
});

test("父管道 EOF 正常退出，旧启动凭据不可复用", async t => {
  const f = fixture(t);
  const one = await start(f);
  const [exit] = await one.stop();
  assert.equal(exit, 0);
  const two = await start(f);
  try {
    assert.equal(two.boot.identity.instanceId, one.boot.identity.instanceId);
    assert.notEqual(two.boot.identity.bootId, one.boot.identity.bootId);
    await assert.rejects(verifySidecar({ ...one.boot, port: two.boot.port }), /unauthorized/);
  } finally { await two.stop(); }
});

test("桌面暂存 Node + 无开发依赖的侧车副本：建库、父子管道、认证、退出和释放", async t => {
  const f = fixture(t);
  const child = await start(f, true);
  try {
    assert.throws(() => openCompany(f), /Writer unavailable/);
    const provider = await scenario(t);
    const call = commandClient(child.boot);
    ok(await call({ kind: "channel.put", expectedRevision: 0, channel: provider.definition }));
    ok(await call({ kind: "account.put", expectedRevision: 1,
      account: { channel: "loop", id: "owned", auth: "api_key", proxyId: null }, secret: "test-only" }));
    ok(await call({ kind: "company.initialize", setup }));
    const receipt = ok(await call({ kind: "message.submit", message: { clientId: "staged", content: "问候" } }));
    let cursor = 0;
    for (let i = 0; i < 5; i++) {
      const page = ok(await call({ kind: "stream.after", cursor, waitMs: 1000 }));
      cursor = page.nextCursor;
      if (page.frames.some(e => e.kind === "settled")) break;
    }
    const result = ok(await call({ kind: "message.result", messageId: receipt.id }));
    assert.equal(result.outputs[0]?.text, "主台答复");
    assert.equal(provider.received.length, 1);
  } finally { assert.equal((await child.stop())[0], 0); }
  const reopened = openCompany(f);
  try { assert.equal(reopened.getConsoleSnapshot().replies.at(-1)?.text, "主台答复"); }
  finally { reopened.close(); }
});

test("真实侧车入口拒绝错误、超长或不完整父帧，既不建库也不泄漏引导材料", t => {
  const f = fixture(t);
  for (const input of ["other:1:bad\n", "x".repeat(4097), product.productId + ":"]) {
    const result = spawnSync(binary, [join(staged, "apps/desktop/sidecar.ts")], {
      cwd: f.testBase, timeout: 4000, windowsHide: true, encoding: "utf8", input,
      env: { ...process.env, HOME: f.testBase, XDG_DATA_HOME: f.testBase, LOCALAPPDATA: f.testBase },
    });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.deepEqual(readdirSync(f.testBase), []);
  }
});
