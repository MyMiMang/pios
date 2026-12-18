import { createHash, randomBytes } from "node:crypto";
import type { ClientRequest, IncomingMessage } from "node:http";
import { request } from "node:https";
import type { Duplex } from "node:stream";
import { PRODUCT_MANIFEST as product, validPort } from "../../contracts/src/index.ts";
import release from "./desktop-releases.json" with { type: "json" };

const maxSize = 1024 * 1024;
const fail = () => Error("desktop_upstream_unavailable");
type Role = "kasm_viewer" | "kasm_user";
type Upgrade = { stream: Duplex; head: Buffer };
type Peer = { vncPort: number; cert: string; fingerprint: string; vncPw: string; platform: string };

export function singleHeader(message: IncomingMessage, name: string) {
  const values = message.headersDistinct[name];
  return values?.length === 1 ? values[0] : undefined;
}
export function websocketAccept(key: string) {
  return createHash("sha1").update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
}
export function websocketHeaders(message: IncomingMessage) {
  return message.httpVersion === "1.1" && singleHeader(message, "upgrade")?.toLowerCase() === "websocket" &&
    singleHeader(message, "connection")?.split(",").some(value => value.trim().toLowerCase() === "upgrade") &&
    singleHeader(message, "sec-websocket-protocol") === "binary" &&
    !message.headersDistinct["transfer-encoding"] && !message.headersDistinct["content-length"];
}

// Only the two fixed exchanges below can use this launch's TLS identity and credentials.
export class DesktopKasm {
  readonly #port: number;
  readonly #digest: string | undefined;
  #password: string;
  #cert: string;
  #fingerprint: string;
  #module: Promise<Buffer> | undefined;
  readonly #pending = new Set<() => void>();
  readonly #streams = new Set<Duplex>();
  readonly #drains = new Set<Promise<void>>();

  constructor(peer: Peer, offlineDigest?: string) {
    if (offlineDigest !== undefined && process.env[product.envPrefix + "OFFLINE"] !== "1") throw fail();
    if (!validPort(peer.vncPort) || peer.vncPort < 1024 || !peer.vncPw || !peer.cert || !peer.fingerprint) throw fail();
    this.#port = peer.vncPort;
    this.#password = peer.vncPw;
    this.#cert = peer.cert;
    this.#fingerprint = peer.fingerprint;
    const digests: Readonly<Record<string, string>> = release.viewer.sha256;
    this.#digest = Object.hasOwn(release.digests, peer.platform) ? offlineDigest ?? digests[peer.platform] : undefined;
  }

  #track(source: ClientRequest | Duplex) {
    const closed = new Promise<void>(resolve => source.once("close", () => resolve()));
    this.#drains.add(closed);
    void closed.then(() => this.#drains.delete(closed));
  }

  #exchange<T>(role: Role, path: string, headers: Record<string, string>,
    receive: (req: ClientRequest, done: (value: T) => void, cancel: () => void) => void, signal?: AbortSignal) {
    if (!this.#password || signal?.aborted) return Promise.reject<T>(fail());
    return new Promise<T>((resolve, reject) => {
      // A fresh, direct HTTPS agent also prevents resumption with a previous boot's leaf.
      const req = request({
        agent: false, method: "GET", hostname: product.host, port: this.#port, path, maxHeaderSize: 16384,
        ca: this.#cert, rejectUnauthorized: true,
        checkServerIdentity: (_, leaf) => leaf.fingerprint256 === this.#fingerprint ? undefined : fail(),
        headers: { ...headers, Authorization: "Basic " + Buffer.from(role + ":" + this.#password).toString("base64") },
      });
      this.#track(req);
      req.maxHeadersCount = 0;
      req.once("socket", socket => {
        this.#track(socket);
        this.#streams.add(socket);
        socket.once("close", () => this.#streams.delete(socket));
        socket.on("error", () => socket.destroy());
        if (!this.#pending.has(cancel)) socket.destroy();
      });
      const finish = () => {
        clearTimeout(deadline);
        signal?.removeEventListener("abort", cancel);
        return this.#pending.delete(cancel);
      };
      const cancel = () => {
        if (!finish()) return;
        req.destroy();
        reject(fail());
      };
      const deadline = setTimeout(cancel, 10_000);
      this.#pending.add(cancel);
      signal?.addEventListener("abort", cancel, { once: true });
      req.on("error", cancel).once("close", cancel);
      receive(req, value => { if (finish()) resolve(value); }, cancel);
      req.end();
    });
  }

  script() {
    const digest = this.#digest;
    if (!digest || !/^[0-9a-f]{64}$/.test(digest)) return Promise.reject<Buffer>(fail());
    if (this.#module) return this.#module;
    const pending = this.#exchange<Buffer>("kasm_viewer", release.viewer.path, {}, (req, done, cancel) => {
      req.once("upgrade", (_, stream) => { stream.destroy(); cancel(); });
      req.once("response", res => {
        res.on("error", cancel).once("aborted", cancel);
        if (res.statusCode !== 200 || res.headers["content-encoding"] || Number(res.headers["content-length"]) > maxSize) {
          cancel();
          return;
        }
        let size = 0;
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > maxSize) cancel();
          else chunks.push(chunk);
        });
        res.once("end", () => {
          if (!res.complete || !size || size > maxSize) return cancel();
          const body = Buffer.concat(chunks, size);
          if (createHash("sha256").update(body).digest("hex") !== digest) return cancel();
          done(body);
        });
      });
    });
    this.#module = pending;
    void pending.catch(() => { if (this.#module === pending) this.#module = undefined; });
    return pending;
  }

  open(takenOver: boolean, signal: AbortSignal) {
    const nonce = randomBytes(16).toString("base64");
    const headers = {
      Connection: "Upgrade", Upgrade: "websocket", Origin: "https://" + product.host + ":" + this.#port,
      "Sec-WebSocket-Key": nonce, "Sec-WebSocket-Version": "13", "Sec-WebSocket-Protocol": "binary",
    };
    return this.#exchange<Upgrade>(takenOver ? "kasm_user" : "kasm_viewer", "/websockify", headers,
      (req, done, cancel) => {
        req.once("response", res => { res.destroy(); cancel(); });
        req.once("upgrade", (res, stream, head) => {
          if (signal.aborted || !this.#pending.has(cancel) || res.statusCode !== 101 || !websocketHeaders(res) ||
              res.headersDistinct["sec-websocket-extensions"] || singleHeader(res, "sec-websocket-accept") !== websocketAccept(nonce)) {
            stream.destroy();
            cancel();
            return;
          }
          stream.pause();
          done({ stream, head });
        });
      }, signal);
  }

  revoke() {
    for (const cancel of this.#pending) cancel();
    for (const stream of this.#streams) stream.destroy();
  }
  async close() {
    this.#password = this.#cert = this.#fingerprint = "";
    this.#module = undefined;
    this.revoke();
    while (this.#drains.size) await Promise.all(this.#drains);
  }
}
