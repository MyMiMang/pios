import assert from "node:assert/strict";
import { test } from "node:test";
import { randomBytes } from "node:crypto";
import { createServer, request, type Server } from "node:http";
import { Server as NetServer, type AddressInfo } from "node:net";
import {
  PRODUCT_MANIFEST as p, validPort, isHex32, type Identity, type PrivateBootstrap,
} from "../packages/contracts/src/index.ts";
import { startIpc, verifySidecar } from "../packages/platform/src/index.ts";
import { proof, verifyReply } from "../packages/platform/src/proof.ts";
import { legacy } from "./fixtures/legacy.ts";

const random = () => randomBytes(32).toString("hex");
const sample: PrivateBootstrap = {
  identity: { productId: p.productId, instanceId: "11".repeat(32), bootId: "22".repeat(32),
    buildId: p.buildId, protocolVersion: p.protocolVersion },
  port: 49152, sessionToken: "33".repeat(32), challengeSecret: "44".repeat(32),
};

function probe(port: number, path: string, headers: Record<string, string> = {}, method = "GET") {
  assert(validPort(port));
  return new Promise<{ status: number | undefined; content: string; type?: string | undefined }>((resolve, reject) => {
    const req = request({ host: p.host, port, path, headers, method, signal: AbortSignal.timeout(3000), agent: false }, response => {
      const parts: Buffer[] = [];
      response.on("data", (chunk: Buffer) => parts.push(chunk));
      response.once("error", reject);
      response.once("end", () => resolve({ status: response.statusCode, content: Buffer.concat(parts).toString("utf8"),
        type: response.headers["content-type"] }));
    });
    req.once("error", reject);
    req.end();
  });
}
function authenticated(boot: PrivateBootstrap, challenge: string) {
  return { Origin: p.desktopOrigin, Authorization: "Pios-HMAC " + proof(boot, "request", p.desktopOrigin, challenge),
    "X-Pios-Challenge": challenge };
}
async function close(server: Server) {
  await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
}

test("跨语言 HMAC 测试向量；错误产品、实例、启动、构建、协议及挑战无一放行", () => {
  const nonce = "55".repeat(32);
  assert.equal(proof(sample, "request", p.desktopOrigin, nonce),
    "2375aeb0b7fd7f7f3a5f62431480d67ff266b6242843b10a87204c4c43be1af6");
  assert.equal(proof(sample, "parent", "pipe", nonce),
    "f82361b774480de88df915dd02e54ae64fb4d7423c1821af5d230b778f11500e");
  const mac = proof(sample, "response", p.desktopOrigin, nonce);
  assert.equal(mac, "acfa82613cd9e613abe75601101c23c79af0daa2ec096156b4bc0ea1577ed571");
  const reply = { ...sample.identity, challenge: nonce, proof: mac };
  assert.deepEqual(verifyReply(sample, p.desktopOrigin, nonce, reply), sample.identity);
  for (const delta of [
    { productId: legacy.payload.productId }, { instanceId: random() }, { bootId: random() },
    { buildId: "wrong" }, { protocolVersion: 0 }, { challenge: random() }, { proof: random() },
  ]) assert.throws(() => verifyReply(sample, p.desktopOrigin, nonce, { ...reply, ...delta }), /identity_mismatch/);
});

test("启动密钥独立高熵，真实回环双向认证，不回传秘密；令牌或应答密钥不对均失败", async () => {
  const first = await startIpc(random());
  const second = await startIpc(first.bootstrap.identity.instanceId);
  try {
    const a = first.bootstrap, b = second.bootstrap;
    const keys = [a.sessionToken, b.sessionToken, a.challengeSecret, b.challengeSecret, a.identity.bootId, b.identity.bootId];
    assert(keys.every(isHex32));
    assert.equal(new Set(keys).size, keys.length);
    assert(validPort(a.port) && validPort(b.port));
    assert.notEqual(a.port, b.port);
    assert.deepEqual(await verifySidecar(a), a.identity);
    assert.deepEqual(await verifySidecar(b, p.windowsOrigin), b.identity);
    await assert.rejects(verifySidecar({ ...a, sessionToken: b.sessionToken }), /unauthorized/);
    await assert.rejects(verifySidecar({ ...a, challengeSecret: b.challengeSecret }), /identity_mismatch/);
    await assert.rejects(verifySidecar({ ...a, port: b.port }), /unauthorized/);
    const ok = await probe(a.port, p.handshakePath, authenticated(a, random()), "POST");
    assert.equal(ok.status, 200);
    assert(!ok.content.includes(a.sessionToken) && !ok.content.includes(a.challengeSecret));
  } finally { await Promise.all([first.close(), second.close()]); }
});

test("旧壳探针和未知路径绝不命中；拒绝错误 Origin、Host、方法、空授权和重放", async () => {
  const server = await startIpc(random());
  try {
    const { port } = server.bootstrap;
    for (const path of [legacy.probe, "/api/foo", "/", p.handshakePath, p.handshakePath + "?secret=no"]) {
      const reply = await probe(port, path);
      assert.equal(reply.status, 404);
      assert.equal(reply.type, "application/json");
      assert(!reply.content.includes("<html"));
    }
    const headers = authenticated(server.bootstrap, random());
    const status = async (fields: Record<string, string>) => (await probe(port, p.handshakePath, fields, "POST")).status;
    assert.equal(await status({}), 403);
    assert.equal(await status({ ...headers, Origin: "https://unknown.invalid" }), 403);
    assert.equal(await status({ ...headers, Origin: p.windowsOrigin }), 401);
    assert.equal(await status({ ...headers, Host: "unknown.invalid" }), 403);
    assert.equal(await status({ ...headers, Authorization: "" }), 401);
    assert.equal(await status({ ...headers, "X-Pios-Challenge": "short" }), 400);
    assert.equal(await status({ ...headers, "X-Pios-Challenge": random() }), 401);
    assert.equal(await status(headers), 200);
    assert.equal(await status(headers), 409);
  } finally { await server.close(); }
});

test("双 App 同时监听：旧服务真实回 200，冒充同协议或篡改应答仍被拒绝", async () => {
  const genuine = await startIpc(random());
  let mode: "old" | "forged" | "tampered" = "old";
  let calls = 0, leaked = false;
  const fake = createServer((req, res) => {
    let reply: unknown = legacy.payload;
    if (req.url === p.handshakePath) {
      calls++;
      const headers = JSON.stringify(req.headers);
      const boot = { ...genuine.bootstrap, port: req.socket.localPort ?? 0 };
      leaked ||= headers.includes(boot.challengeSecret) || headers.includes(boot.sessionToken);
      const challenge = String(req.headers["x-pios-challenge"]);
      if (mode !== "old") {
        const identity: Identity = mode === "forged"
          ? { ...boot.identity, productId: legacy.payload.productId } : boot.identity;
        reply = { ...identity, challenge, proof: mode === "tampered" ? random() : proof(boot, "response", p.desktopOrigin, challenge) };
      }
    }
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(reply));
  });
  try {
    let port: number;
    do {
      await new Promise<void>((resolve, reject) => {
        fake.once("error", reject);
        fake.listen(0, p.host, () => { fake.off("error", reject); resolve(); });
      });
      port = (fake.address() as AddressInfo).port;
      if (!validPort(port)) await close(fake);
    } while (!validPort(port));
    assert.equal((await probe(port, legacy.probe)).status, 200);
    assert.equal((await probe(genuine.bootstrap.port, legacy.probe)).status, 404);
    for (mode of ["old", "forged", "tampered"] as const) {
      await assert.rejects(verifySidecar({ ...genuine.bootstrap, port }), /identity_mismatch/);
    }
    assert.equal(calls, 3);
    assert(!leaked);
    assert.deepEqual(await verifySidecar(genuine.bootstrap), genuine.bootstrap.identity);
  } finally { await close(fake); await genuine.close(); }
});

test("端口黑名单先于连接；模拟内核首次分配禁用端口后关闭并重绑（不访问真实旧端口）", async t => {
  for (const port of legacy.ports) await assert.rejects(verifySidecar({ ...sample, port }), /forbidden_port/);
  await assert.rejects(verifySidecar({ ...sample, identity: { ...sample.identity, productId: "wrong" } }), /identity_mismatch/);
  let first: NetServer | undefined;
  const address = NetServer.prototype.address;
  const method = t.mock.method(NetServer.prototype, "address", function (this: NetServer) {
    const actual = address.call(this);
    if (!first && actual && typeof actual === "object") {
      first = this;
      return { ...actual, port: legacy.ports[0] };
    }
    return actual;
  });
  const server = await startIpc(random());
  method.mock.restore();
  try {
    assert(first && !first.listening);
    assert(validPort(server.bootstrap.port));
    await verifySidecar(server.bootstrap);
  } finally { await server.close(); }
});
