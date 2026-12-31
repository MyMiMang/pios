import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import {
  BUSINESS_PATH, isHex32, isIdentity, PRODUCT_MANIFEST as product, validPort, type ErrorCode, type HandshakeReply,
  type Identity, type PrivateBootstrap,
} from "../../contracts/src/index.ts";
import { busy, commandRouter, type CommandHandler } from "./business.ts";
import { equalProof, permittedOrigin, proof } from "./proof.ts";

function answer(res: ServerResponse, status: number, payload: HandshakeReply | { code: ErrorCode }) {
  res.writeHead(status, {
    "Content-Type": "application/json", "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff", ...(status === 200 ? { Connection: "keep-alive", "Keep-Alive": "timeout=15" } : { Connection: "close" }),
  });
  res.end(JSON.stringify(payload));
}
function single(req: IncomingMessage, name: string) {
  const values = req.headersDistinct[name];
  return values?.length === 1 ? values[0] : undefined;
}
function respond(req: IncomingMessage, res: ServerResponse, boot: PrivateBootstrap, used: Set<string>) {
  if (req.url !== product.handshakePath || req.method !== "POST") return answer(res, 404, { code: "not_found" });
  const origin = single(req, "origin");
  if (req.socket.remoteAddress !== product.host || single(req, "host") !== product.host + ":" + boot.port ||
      !origin || !permittedOrigin(origin)) return answer(res, 403, { code: "origin_denied" });
  const challenge = single(req, "x-pios-challenge");
  if (!isHex32(challenge) || req.headers["transfer-encoding"] || req.headers.expect ||
      (req.headers["content-length"] ?? "0") !== "0") return answer(res, 400, { code: "bad_request" });
  const auth = single(req, "authorization");
  const prefix = "Pios-HMAC ";
  if (!auth?.startsWith(prefix) || !equalProof(auth.slice(prefix.length), proof(boot, "request", origin, challenge)))
    return answer(res, 401, { code: "unauthorized" });
  if (used.has(challenge)) return answer(res, 409, { code: "replay" });
  // Fail closed rather than forgetting a live token's old challenges.
  if (used.size >= 65_536) return answer(res, 503, { code: "unavailable" });
  used.add(challenge);
  answer(res, 200, { ...boot.identity, challenge, proof: proof(boot, "response", origin, challenge) });
}

function close(server: Server) {
  return new Promise<void>((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
    server.closeAllConnections();
  });
}
function listen(server: Server) {
  return new Promise<number>((resolve, reject) => {
    server.once("error", reject);
    server.listen({ host: product.host, port: 0, exclusive: true }, () => {
      server.off("error", reject);
      const address = server.address();
      if (!address || typeof address === "string") reject(new Error("No local address"));
      else resolve(address.port);
    });
  });
}

/** Only the parent pipe may receive the returned bootstrap. No discovery port or descriptor file. */
export async function startIpc(instanceId: string, bootId = randomBytes(32).toString("hex"), handler?: CommandHandler,
  { maxInFlight = 112, maxConnections = 128 }: Readonly<{ maxInFlight?: number; maxConnections?: number }> = {}) {
  if (![maxInFlight, maxConnections].every(n => Number.isSafeInteger(n) && n > 0)) throw new RangeError("Invalid IPC limits");
  let active = 0;
  const commands = handler && commandRouter(handler);
  const identity: Identity = Object.freeze({
    productId: product.productId, instanceId, bootId, buildId: product.buildId, protocolVersion: product.protocolVersion,
  });
  if (!isIdentity(identity)) throw new Error("identity_mismatch");
  for (let attempt = 0; attempt < 16; attempt++) {
    const used = new Set<string>();
    let boot: PrivateBootstrap | undefined;
    const server = createServer({ maxHeaderSize: 4096, requestTimeout: 0, headersTimeout: 16_000, keepAliveTimeout: 15_000 }, (req, res) => {
      if (!boot) return answer(res, 503, { code: "unavailable" });
      if (commands && req.method === "POST" && req.url === BUSINESS_PATH) {
        if (active >= maxInFlight) return busy(res);
        active++;
        const release = () => {
          res.off("finish", release).off("close", release);
          active--;
        };
        res.once("finish", release).once("close", release);
        void commands(req, res, boot).catch(() => res.destroy());
        return;
      }
      req.socket.setTimeout(3000);
      respond(req, res, boot, used);
    });
    // net.Server drops excess TCP sockets before HTTP admission (no 503 possible).
    server.maxConnections = maxConnections;
    server.on("checkContinue", (_req, res) => answer(res, 400, { code: "bad_request" }));
    const port = await listen(server);
    if (!validPort(port)) { await close(server); continue; }
    boot = Object.freeze({
      identity, port, sessionToken: randomBytes(32).toString("hex"), challengeSecret: randomBytes(32).toString("hex"),
    });
    let closing: Promise<void> | undefined;
    return Object.freeze({ bootstrap: boot, close: () => closing ??= close(server) });
  }
  throw new Error("No permitted loopback port");
}
