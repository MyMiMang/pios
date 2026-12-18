import { createHash, generateKeyPairSync, randomBytes, sign, X509Certificate } from "node:crypto";
import { createServer } from "node:https";
import type { Socket } from "node:net";
import type { Duplex } from "node:stream";
import { PRODUCT_MANIFEST as product, validPort } from "../packages/contracts/src/index.ts";
import release from "../packages/platform/src/desktop-releases.json" with { type: "json" };

// A new self-signed test leaf per listener. No openssl executable, files or shared keys.
function identity() {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  function der(tag: number, ...items: Buffer[]) {
    const data = Buffer.concat(items), n = data.length;
    const length = n < 128 ? [n] : n < 256 ? [0x81, n] : [0x82, n >> 8, n & 255];
    return Buffer.concat([Buffer.from([tag, ...length]), data]);
  }
  const sequence = (...items: Buffer[]) => der(0x30, ...items);
  const algorithm = sequence(der(6, Buffer.from("2a8648ce3d040302", "hex"))); // ecdsa-with-SHA256
  const name = sequence(der(0x31, sequence(der(6, Buffer.from("550403", "hex")), der(12, Buffer.from("test.invalid")))));
  const validity = sequence(der(23, Buffer.from("200101000000Z")), der(24, Buffer.from("21000101000000Z")));
  const body = sequence(der(2, Buffer.from([1])), algorithm, name, validity, name,
    publicKey.export({ format: "der", type: "spki" }));
  const signed = sequence(body, algorithm, der(3, Buffer.from([0]), sign("sha256", body, privateKey)));
  const leaf = new X509Certificate(signed);
  return { cert: leaf.toString(), fingerprint: leaf.fingerprint256, key: privateKey.export({ format: "pem", type: "pkcs8" }) };
}

type Role = "kasm_user" | "kasm_viewer";
type Responses = {
  script: "ok" | "redirect" | "oversize" | "hold" | "deny";
  socket: "ok" | "accept" | "protocol" | "upgrade" | "deny" | "hold";
};

// Only the tiny, masked, single-byte binary input used in the proxy tests is recognised.
function watchInput(socket: Duplex, role: Role, input: number[], head: Buffer) {
  let pending = head;
  function consume(chunk: Buffer) {
    pending = Buffer.concat([pending, chunk]);
    while (pending.length >= 7) {
      const [opcode, size, mask, , , , byte] = pending;
      if (opcode !== 0x82 || size !== 0x81 || byte === undefined || mask === undefined) return socket.destroy();
      const value = byte ^ mask;
      pending = pending.subarray(7);
      if (role === "kasm_user") input.push(value);
      socket.write(Buffer.from([0x82, 1, role === "kasm_user" ? value : 0]));
    }
  }
  socket.on("data", consume);
  consume(Buffer.alloc(0));
}

export async function startKasmFixture(options: { vncPw?: string } = {}) {
  if (process.env[product.envPrefix + "OFFLINE"] !== "1") throw Error("Offline fixture only");
  let password = options.vncPw ?? randomBytes(32).toString("hex");
  const { cert, fingerprint, key } = identity();
  const script = Buffer.from("export default class OfflineRFB {}\n");
  const sha256 = createHash("sha256").update(script).digest("hex");
  const sockets = new Set<Socket>(), live = new Set<Duplex>();
  const roles: Role[] = [], scripts: Role[] = [], input: number[] = [];
  const responses: Responses = { script: "ok", socket: "ok" };
  function authenticate(header: string | undefined) {
    for (const role of ["kasm_viewer", "kasm_user"] as const) {
      if (header === "Basic " + Buffer.from(role + ":" + password).toString("base64")) return role;
    }
    return undefined;
  }
  const server = createServer({ cert, key }, (req, res) => {
    const role = authenticate(req.headers.authorization);
    if (req.method !== "GET" || req.url !== release.viewer.path || !role || req.headers.host !== authority) {
      res.writeHead(403).end();
      return;
    }
    scripts.push(role);
    if (responses.script === "hold") return;
    if (responses.script === "deny") return void res.writeHead(401).end("upstream denied");
    if (responses.script === "redirect") return void res.writeHead(302, { Location: release.viewer.path }).end();
    res.writeHead(200, { "Content-Type": "application/javascript", "Set-Cookie": "fixture=private" });
    if (responses.script === "oversize") res.write(Buffer.alloc(1024 * 1024));
    res.end(script);
  });
  server.on("connection", socket => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  server.on("upgrade", (req, socket, head) => {
    socket.on("error", () => socket.destroy());
    const role = authenticate(req.headers.authorization), nonce = req.headers["sec-websocket-key"];
    if (req.method !== "GET" || req.url !== "/websockify" || !role || req.headers.host !== authority ||
        req.headers.origin !== "https://" + authority || req.headers["sec-websocket-protocol"] !== "binary" ||
        req.headers["sec-websocket-version"] !== "13" || !nonce || req.headers.cookie || req.headers["x-extra"]) {
      socket.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n");
      return;
    }
    roles.push(role);
    live.add(socket);
    socket.once("close", () => live.delete(socket));
    socket.once("end", () => socket.destroy());
    if (responses.socket === "hold") return;
    if (responses.socket === "deny") {
      socket.end("HTTP/1.1 401 Unauthorized\r\nContent-Length: 6\r\n\r\ndenied");
      return;
    }
    const accept = createHash("sha1").update(nonce + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
    const response = ["HTTP/1.1 101 Switching Protocols", "Connection: Upgrade", "Set-Cookie: fixture=private",
      "Upgrade: " + (responses.socket === "upgrade" ? "invalid" : "websocket"),
      "Sec-WebSocket-Protocol: " + (responses.socket === "protocol" ? "text" : "binary"),
      "Sec-WebSocket-Accept: " + (responses.socket === "accept" ? "invalid" : accept), "", ""].join("\r\n");
    socket.write(Buffer.concat([Buffer.from(response), Buffer.from([0x82, 1, 42])]));
    watchInput(socket, role, input, head);
  });
  let authority = "", vncPort = 0;
  do {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject).listen(0, product.host, () => { server.off("error", reject); resolve(); });
    });
    const addr = server.address();
    if (addr && typeof addr !== "string" && addr.port >= 1024 && validPort(addr.port)) vncPort = addr.port;
    else await new Promise<void>(resolve => server.close(() => resolve()));
  } while (!vncPort);
  authority = product.host + ":" + vncPort;
  return {
    vncPort, cert, fingerprint, sha256, parentOrigin: "http://" + product.host + ":" + (vncPort === 19001 ? 19002 : 19001),
    get vncPw() { return password; }, setPassword(pw: string) { password = pw; },
    roles, scripts, input, responses, script, get live() { return live.size; }, get connections() { return sockets.size; },
    disconnect() { for (const socket of live) socket.destroy(); },
    async close() {
      password = "";
      for (const socket of sockets) socket.destroy();
      await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
}
