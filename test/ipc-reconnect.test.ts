import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { channel } from "node:diagnostics_channel";
import { readFileSync } from "node:fs";
import { IncomingMessage, request, type IncomingHttpHeaders } from "node:http";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { BUSINESS_PATH, PRODUCT_MANIFEST as p, type PrivateBootstrap } from "../packages/contracts/src/index.ts";
import { commandClient, startIpc, verifySidecar } from "../packages/platform/src/index.ts";
import { commandProof } from "../packages/platform/src/business.ts";

const nonce = () => randomBytes(32).toString("hex");
const view = { kind: "runtime.view" } as const;
function post(boot: PrivateBootstrap, slow = false) {
  const body = Buffer.from(JSON.stringify(slow ? { kind: "import.put", data: "x".repeat(2 ** 21) } : view));
  const id = nonce(), time = String(Date.now());
  const sign = (data: Buffer) => commandProof(boot, "command", p.desktopOrigin, id, time, data);
  return new Promise<{ status?: number | undefined; headers: IncomingHttpHeaders; data: Buffer; proof: string }>((resolve, reject) => {
    const req = request({ host: p.host, port: boot.port, path: BUSINESS_PATH, method: "POST", agent: false,
      signal: AbortSignal.timeout(8000), headers: { Origin: p.desktopOrigin, "Content-Type": "application/json",
        "Content-Length": body.length, Authorization: "Pios-HMAC " + sign(body), "X-Pios-Challenge": id,
        "X-Pios-Time": time, "X-Pios-Import-Proof": sign(Buffer.from("import.put:" + body.length)) } }, res => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.once("error", reject);
      res.once("end", () => {
        const data = Buffer.concat(chunks);
        resolve({ status: res.statusCode, headers: res.headers, data,
          proof: commandProof(boot, "result", p.desktopOrigin, id, time, data, 200) });
      });
    });
    req.once("error", reject);
    if (!slow) req.end(body);
    else {
      req.write(body.subarray(0, 1024));
      setTimeout(() => req.end(body.subarray(1024)), 3600);
    }
  });
}

test("authenticated commands reuse TCP and concurrent sensitive calls share one handshake", async t => {
  const ipc = await startIpc(nonce(), nonce(), async () => ({ ok: true, value: true }));
  t.after(ipc.close);
  const events = channel("http.server.request.start"), sockets = new Set<unknown>();
  let checks = 0;
  const observe = (msg: unknown) => {
    if (msg && typeof msg === "object" && "request" in msg && msg.request instanceof IncomingMessage) {
      assert.equal(msg.request.headers.connection, "keep-alive");
      sockets.add(msg.request.socket);
      if (msg.request.url === p.handshakePath) checks++;
    }
  };
  events.subscribe(observe);
  t.after(() => { events.unsubscribe(observe); });
  const call = commandClient(ipc.bootstrap);
  for (let i = 0; i < 4; i++) assert.ok((await call(view)).ok);
  assert.equal(checks, 1);
  assert.equal(sockets.size, 1);
  const results = await Promise.all(Array.from({ length: 8 }, () => call({ kind: "voice.stop" })));
  assert.ok(results.every(r => r.ok));
  assert.equal(checks, 2);
});

test("signed slow import and silent event poll survive 3.6 seconds", async t => {
  const ipc = await startIpc(nonce(), nonce(), async command => {
    if (command && typeof command === "object" && "kind" in command && command.kind === "events.after") await delay(3600);
    return { ok: true, value: true };
  });
  t.after(ipc.close);
  const [upload, poll] = await Promise.all([post(ipc.bootstrap, true),
    commandClient(ipc.bootstrap)({ kind: "events.after", cursor: 0, waitMs: 3600 })]);
  assert.ok(poll.ok);
  assert.equal(upload.status, 200);
  assert.equal(upload.headers["x-pios-proof"], upload.proof);
  assert.deepEqual(JSON.parse(upload.data.toString()), { ok: true, value: true });
});

test("soft saturation reserves handshake and releases capacity", async t => {
  const started = Promise.withResolvers<void>(), gate = Promise.withResolvers<void>();
  const ipc = await startIpc(nonce(), nonce(), async () => {
    started.resolve();
    await gate.promise;
    return { ok: true, value: true };
  }, { maxInFlight: 1, maxConnections: 8 });
  t.after(() => { gate.resolve(); return ipc.close(); });
  const boot = ipc.bootstrap, call = commandClient(boot), pending = call(view);
  await started.promise;
  await verifySidecar(boot);
  const busy = { ok: false, code: "ipc_busy", retryAfterMs: 500 };
  const response = await post(boot);
  assert.equal(response.status, 503);
  assert.equal(response.headers["retry-after"], "1");
  assert.equal(response.headers.connection, "close");
  assert.deepEqual(JSON.parse(response.data.toString()), busy);
  assert.deepEqual(await call(view), busy);
  gate.resolve();
  assert.ok((await pending).ok);
  assert.ok((await call(view)).ok);
});

test("hard limit drops excess sockets and preserves established connection", async t => {
  const ipc = await startIpc(nonce(), nonce(), undefined, { maxConnections: 1 });
  t.after(ipc.close);
  const boot = ipc.bootstrap;
  const { Agent } = await import("node:http");
  const agent = new Agent({ keepAlive: true });
  try {
    await verifySidecar(boot, p.desktopOrigin, agent);
    await assert.rejects(verifySidecar(boot), { code: "ECONNRESET" });
    await verifySidecar(boot, p.desktopOrigin, agent);
  } finally { agent.destroy(); }
});

test("queue hot path never invokes Git synchronously", () => {
  assert.doesNotMatch(readFileSync(new URL("../apps/desktop/repo-queue.ts", import.meta.url), "utf8"),
    /execFileSync|spawnSync|isGitRepo|child_process/);
});
