import { createHash, createHmac, randomBytes } from "node:crypto";
import { Agent, request, type IncomingMessage, type ServerResponse } from "node:http";
import {
  ATTACHMENT_IMPORT_RPC_MAX_BYTES, ATTACHMENT_UPLOAD_CHUNK_RPC_MAX_BYTES, BUSINESS_PATH, PRODUCT_MANIFEST as product, isHex32, type BusinessCommand, type BusinessReply,
  type ErrorCode, type IpcResult, type PrivateBootstrap,
} from "../../contracts/src/index.ts";
import { verifySidecar } from "./client.ts";
import { assertBootstrap, equalProof, permittedOrigin } from "./proof.ts";

type BindWitness = (boot: PrivateBootstrap, port: number) => "bound" | "conflict" | "bad_request" | "unavailable";
type CommandResult = IpcResult<unknown> | Readonly<{ ok: true }>;
const bindKind = "internal.host_witness.bind";
// A flat wire object with exactly two members; JSON.parse alone would silently collapse duplicate keys.
const bindMember = /"(?:[^"\\]|\\.)*"[ \t\r\n]*:[ \t\r\n]*(?:"(?:[^"\\]|\\.)*"|-?[0-9]+(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?)/.source;
const bindEnvelope = new RegExp(`^[ \t\r\n]*\\{[ \t\r\n]*${bindMember}[ \t\r\n]*,[ \t\r\n]*${bindMember}[ \t\r\n]*\\}[ \t\r\n]*$`);
export type CommandHandler = (value: unknown, signal: AbortSignal, boot: PrivateBootstrap) => Promise<CommandResult>;

/** An internal command never reaches the public dispatcher. Called only by the authenticated router. */
export function routeInternalCommands(handler: CommandHandler, bind?: BindWitness): CommandHandler {
  return async (value, signal, boot) => {
    if (value && typeof value === "object" && "kind" in value && typeof value.kind === "string" && value.kind.startsWith("internal.")) {
      if (!bind || value.kind !== bindKind) return { ok: false, code: "bad_request" };
      if (Object.keys(value).length !== 2 || !("port" in value) || typeof value.port !== "number") return { ok: false, code: "bad_request" };
      signal.throwIfAborted();
      const result = bind(boot, value.port);
      return result === "bound" ? { ok: true } : { ok: false, code: result };
    }
    return handler(value, signal, boot);
  };
}
const maxInput = 2_097_152, maxOutput = 32 * 1024 * 1024;
const skillImportLimit = 16 * 1024 * 1024;
const voiceModeTranscribeLimit = 6 * 1024 * 1024;
const voiceTransfer = (kind: string) => /^voice\.(asr|tts|kws)\.(install|uninstall)$/.test(kind);
const voiceModeTranscribeTimeout = 15_000, voiceModeTimeout = 2_000, voiceModeLimit = 32 * 1024;
const voiceTranscribeLimit = 18 * 1024 * 1024;
const desktopPushLimit = 18 * 1024 * 1024;
const skillImportKinds = new Set(["skills.import.bundle", "skills.import.zip"]);
const importEnvelope = (size: number) => Buffer.from("import.put:" + size);
const windowMs = 30_000;
const timeout = 310_000;

export function commandProof(boot: PrivateBootstrap, side: "command" | "result", origin: string,
  nonce: string, timestamp: string, body: Buffer, status = 0) {
  assertBootstrap(boot);
  if (!permittedOrigin(origin) || !isHex32(nonce) || !/^\d{13}$/.test(timestamp)) throw new Error("bad_request");
  const i = boot.identity;
  const components = [side, i.productId, i.instanceId, i.bootId, i.buildId, i.protocolVersion, boot.port, origin,
    "POST", BUSINESS_PATH, nonce, timestamp, status, createHash("sha256").update(body).digest("hex")];
  const key = side === "command" ? boot.sessionToken : boot.challengeSecret;
  return createHmac("sha256", Buffer.from(key, "hex")).update(components.join("\n")).digest("hex");
}
function single(req: IncomingMessage, name: string) {
  const values = req.headersDistinct[name];
  return values?.length === 1 ? values[0] : undefined;
}

export function busy(res: ServerResponse) {
  res.writeHead(503, { "Content-Type": "application/json", "Cache-Control": "no-store", "Retry-After": "1", Connection: "close" });
  res.end(JSON.stringify({ ok: false, code: "ipc_busy", retryAfterMs: 500 }));
}

export function commandRouter(handler: CommandHandler) {
  const used = new Map<string, number>();
  let lastTime = Date.now();
  return async function respond(req: IncomingMessage, res: ServerResponse, boot: PrivateBootstrap) {
    function reject(status: number, code: ErrorCode) {
      res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store", Connection: "close" });
      res.end(JSON.stringify({ ok: false, code }));
    }
    const origin = single(req, "origin");
    if (!origin || !permittedOrigin(origin) || req.socket.remoteAddress !== product.host ||
      single(req, "host") !== product.host + ":" + boot.port) return reject(403, "origin_denied");
    const nonce = single(req, "x-pios-challenge"), stamp = single(req, "x-pios-time");
    const authorization = single(req, "authorization");
    if (!authorization?.startsWith("Pios-HMAC ") || !isHex32(nonce) || !stamp || !/^\d{13}$/.test(stamp))
      return reject(401, "unauthorized");
    const size = Number(single(req, "content-length"));
    if (single(req, "content-type") !== "application/json" || !Number.isSafeInteger(size) ||
        size <= 0 || size > ATTACHMENT_IMPORT_RPC_MAX_BYTES || req.headers["transfer-encoding"] || req.headers.expect)
      return reject(400, "bad_request");
    if (size > maxInput && (used.has(nonce) || Math.abs(Math.max(Date.now(), lastTime) - Number(stamp)) > windowMs ||
      !equalProof(single(req, "x-pios-import-proof"), commandProof(boot, "command", origin, nonce, stamp, importEnvelope(size)))))
      return reject(400, "bad_request");
    // Reserve authenticated imports at admission: uploads can outlast the stamp window.
    function reserve() {
      lastTime = Math.max(lastTime, Date.now());
      if (Math.abs(lastTime - Number(stamp)) > windowMs) return reject(401, "unauthorized");
      for (const [key, until] of used) {
        if (until >= lastTime) break;
        used.delete(key);
      }
      if (!nonce) return reject(401, "unauthorized");
      if (used.has(nonce)) return reject(409, "replay");
      if (used.size >= 16_384) return busy(res);
      used.set(nonce, lastTime + windowMs * 2);
      return true;
    }
    if (size > maxInput && !reserve()) return;
    const receiveMs = size > maxInput ? 120_000 : 15_000;
    // The HTTP response, not an idle socket timeout, owns receive expiry.
    req.socket.setTimeout(0);
    const deadline = setTimeout(() => {
      if (res.headersSent || res.destroyed) return;
      res.once("finish", () => req.socket.destroySoon());
      reject(408, "ipc_timeout");
    }, receiveMs).unref();
    const chunks: Buffer[] = [];
    let length = 0;
    try {
      for await (const chunk of req) {
        if (res.headersSent) return;
        if (!Buffer.isBuffer(chunk) || (length += chunk.length) > size) return reject(400, "bad_request");
        chunks.push(chunk);
      }
    } catch (error) {
      if (res.headersSent) return;
      throw error;
    } finally { clearTimeout(deadline); }
    if (res.headersSent) return;
    const body = Buffer.concat(chunks);
    if (length !== size || !req.complete ||
        !equalProof(authorization.slice(10), commandProof(boot, "command", origin, nonce, stamp, body)))
      return reject(401, "unauthorized");
    if (size <= maxInput && !reserve()) return;
    const connection = new AbortController();
    const detached = () => connection.abort();
    res.once("close", detached);
    let reply: CommandResult;
    try {
      const json = new TextDecoder("utf8", { fatal: true }).decode(body);
      const command: unknown = JSON.parse(json);
      if (command && typeof command === "object" && "kind" in command && command.kind === bindKind &&
        (size > 1024 || !bindEnvelope.test(json))) throw new Error("bad_request");
      const kind = command && typeof command === "object" && "kind" in command && typeof command.kind === "string" ? command.kind : "";
      if (kind.startsWith("voice.mode.") && kind !== "voice.mode.transcribe" && size > voiceModeLimit) throw new Error("bad_request");
      if (size > maxInput) {
        const allowedLarge = kind === "import.put"
          || (kind === "import.upload.chunk" && size <= ATTACHMENT_UPLOAD_CHUNK_RPC_MAX_BYTES)
          || (skillImportKinds.has(kind) && size <= skillImportLimit)
          || (kind === "voice.mode.transcribe" && size <= voiceModeTranscribeLimit)
          || (kind === "voice.transcribe" && size <= voiceTranscribeLimit)
          || (kind === "desktop.files.push" && size <= desktopPushLimit);
        if (!allowedLarge) throw new Error("bad_request");
      }
      req.socket.setTimeout(size > maxInput || /^(import|memory|skills|voice|desktop|app|evolution|host)\./.test(kind)
        ? timeout : kind === "events.after" || kind === "stream.after" ? 35_000 : 125_000);
      const signal = voiceTransfer(kind) ? AbortSignal.any([connection.signal, AbortSignal.timeout(30_000)])
        : kind.startsWith("voice.mode.") ? AbortSignal.any([connection.signal,
        AbortSignal.timeout(kind === "voice.mode.transcribe" ? voiceModeTranscribeTimeout : voiceModeTimeout)]) : connection.signal;
      reply = await handler(command, signal, boot);
    }
    catch { reply = { ok: false, code: "bad_request" }; }
    finally { res.off("close", detached); }
    if (connection.signal.aborted) return;
    let output = Buffer.from(JSON.stringify(reply));
    if (output.byteLength > maxOutput) output = Buffer.from(JSON.stringify({ ok: false, code: "unavailable" }));
    const mac = commandProof(boot, "result", origin, nonce, stamp, output, 200);
    res.writeHead(200, {
      "Content-Type": "application/json", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
      "Content-Length": output.byteLength, "X-Pios-Proof": mac, Connection: "keep-alive", "Keep-Alive": "timeout=15",
    });
    res.end(output);
  };
}

/** Parent-only client. Neither a raw service credential nor the bootstrap is sent on the wire. */
export function commandClient(boot: PrivateBootstrap, origin = product.desktopOrigin) {
  assertBootstrap(boot);
  const agent = new Agent({ keepAlive: true, maxFreeSockets: 8, timeout: 12_000 });
  let checking: ReturnType<typeof verifySidecar> | undefined;
  let verified = false;
  return async function call<C extends BusinessCommand>(command: C, signal?: AbortSignal): Promise<IpcResult<BusinessReply<C>>> {
    signal?.throwIfAborted();
    const body = Buffer.from(JSON.stringify(command));
    if (!verified || /^voice\.(asr|tts|kws)\./.test(command.kind) || command.kind.startsWith("memory.hindsight.") || command.kind.startsWith("desktop.") ||
      command.kind === "host.driver.install" ||
      ["account.put", "channel.update", "channel.failover.set", "account.cooldown.clear",
      "channel.models.discover", "channel.test", "mcp.put", "mcp.test", "import.put",
      "import.upload.begin", "import.upload.chunk", "import.upload.commit", "import.batch_normalize", "import.video_frames",
      "skills.import.bundle", "skills.import.zip", "skills.remove", "workspace.dir.set",
      "mcp.stdio.put", "mcp.stdio.remove", "routine.put", "routine.remove", "routine.run_now",
      "voice.config.set", "voice.speak", "voice.stop", "voice.transcribe", "ext.channels.put", "ext.channels.remove",
      "ext.channels.test", "ext.channels.send", "ext.channels.weixin.qr_start", "ext.channels.weixin.qr_poll", "evolution.reflect"].includes(command.kind)) {
      checking ??= verifySidecar(boot, origin, agent).finally(() => { checking = undefined; });
      await checking;
      verified = true;
    }
    signal?.throwIfAborted();
    const limit = command.kind === "import.put" ? ATTACHMENT_IMPORT_RPC_MAX_BYTES
      : command.kind === "import.upload.chunk" ? ATTACHMENT_UPLOAD_CHUNK_RPC_MAX_BYTES
      : command.kind === "desktop.files.push" ? desktopPushLimit
        : command.kind === "voice.mode.transcribe" ? voiceModeTranscribeLimit
          : command.kind === "voice.transcribe" ? voiceTranscribeLimit
          : command.kind.startsWith("voice.mode.") ? voiceModeLimit
          : skillImportKinds.has(command.kind) ? skillImportLimit : maxInput;
    if (!body.length || body.length > limit) throw new Error("bad_request");
    const nonce = randomBytes(32).toString("hex"), time = String(Date.now());
    const auth = commandProof(boot, "command", origin, nonce, time, body);
    const deadline = AbortSignal.timeout(voiceTransfer(command.kind) ? 30_000 : command.kind === "voice.mode.transcribe" ? voiceModeTranscribeTimeout
      : command.kind.startsWith("voice.mode.") ? voiceModeTimeout : timeout);
    return new Promise((resolve, reject) => {
      const req = request({
        host: product.host, port: boot.port, method: "POST", path: BUSINESS_PATH,
        agent, signal: signal ? AbortSignal.any([deadline, signal]) : deadline, maxHeaderSize: 4096,
        headers: { Origin: origin, Authorization: "Pios-HMAC " + auth, "X-Pios-Challenge": nonce, "X-Pios-Time": time,
          ...(body.length > maxInput ? { "X-Pios-Import-Proof":
            commandProof(boot, "command", origin, nonce, time, importEnvelope(body.length)) } : {}),
          "Content-Type": "application/json", "Content-Length": body.length },
      }, async response => {
        try {
          const chunks: Buffer[] = [];
          let length = 0;
          for await (const chunk of response) {
            if (!Buffer.isBuffer(chunk) || (length += chunk.length) > maxOutput) throw new Error();
            chunks.push(chunk);
          }
          const data = Buffer.concat(chunks);
          if (!response.complete || single(response, "content-type") !== "application/json") throw new Error();
          if (response.statusCode === 503 && data.length <= 256) {
            const error: unknown = JSON.parse(data.toString("utf8"));
            if (error && typeof error === "object" && "ok" in error && error.ok === false && "code" in error &&
              error.code === "ipc_busy" && "retryAfterMs" in error && typeof error.retryAfterMs === "number" &&
              Number.isSafeInteger(error.retryAfterMs) && error.retryAfterMs > 0)
              return resolve({ ok: false, code: "ipc_busy", retryAfterMs: error.retryAfterMs });
          }
          if (response.statusCode !== 200 ||
            !equalProof(single(response, "x-pios-proof"), commandProof(boot, "result", origin, nonce, time, data, 200)))
            throw new Error();
          const value: unknown = JSON.parse(data.toString("utf8"));
          if (!value || typeof value !== "object" || !("ok" in value) ||
            (value.ok === true ? !("value" in value) : value.ok !== false || !("code" in value))) throw new Error();
          resolve(value as IpcResult<BusinessReply<C>>);
        } catch { response.destroy(); reject(new Error("identity_mismatch")); }
      });
      req.once("error", reject);
      req.end(body);
    });
  };
}
