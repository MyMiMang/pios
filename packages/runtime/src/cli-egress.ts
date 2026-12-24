import { createServer, type IncomingMessage } from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import type { Duplex } from "node:stream";
import { PRODUCT_MANIFEST as product, validPort } from "../../contracts/src/index.ts";
import type { Launch } from "./cli-child.ts";
import { drainTransport, type McpAccess } from "./mcp.ts";
import type { AdapterIO, RunContext } from "./protocol.ts";
import { checkOffline, tunnel } from "./transport.ts";
import { ensure, RuntimeError } from "./guard.ts";

/**
 * A localhost CONNECT relay, never an open proxy. Only this child knows the temporary credential.
 * The host dials the assigned proxy (not the destination). No client headers cross that boundary.
 */
type EgressIO = Pick<AdapterIO, "timeoutMs" | "assertLive"> & { account: Pick<AdapterIO["account"], "proxy"> };
export async function withCliEgress<T>(ctx: Pick<RunContext, "abortSignal">, io: EgressIO,
  launch: Launch, access: McpAccess | null, run: (isolated: Launch) => Promise<T>) {
  const proxy = io.account.proxy;
  if (!proxy) return run(launch);
  const wrap = launch.program.localPortsOnly;
  ensure(wrap, "proxy_isolation_unavailable", "denied");
  const upstream = new URL(proxy);
  checkOffline(upstream);
  const password = randomBytes(32).toString("hex");
  const expected = Buffer.from("Basic " + Buffer.from("run:" + password).toString("base64"));
  for (let n = 0; n < 16; n++) {
    const lifetime = new AbortController();
    const open = new Set<Duplex>();
    const jobs = new Set<Promise<void>>();
    let failure = false;
    async function connect(req: IncomingMessage, local: Duplex, head: Buffer) {
      if (lifetime.signal.aborted || ctx.abortSignal.aborted) { local.destroy(); return; }
      const auth = Buffer.from(req.headers["proxy-authorization"] ?? "");
      if (req.socket.remoteAddress !== product.host || req.headersDistinct["proxy-authorization"]?.length !== 1 ||
        auth.length !== expected.length || !timingSafeEqual(auth, expected) || !req.url ||
        !/^[a-z0-9.-]{1,253}:443$/i.test(req.url)) {
        local.destroy();
        return;
      }
      try {
        io.assertLive();
        const signal = AbortSignal.any([ctx.abortSignal, lifetime.signal, AbortSignal.timeout(Math.min(15_000, io.timeoutMs))]);
        signal.throwIfAborted();
        const remote = await tunnel(upstream, new URL("https://" + req.url), signal);
        if (local.destroyed || signal.aborted) { remote.destroy(); return; }
        open.add(remote);
        remote.once("close", () => { open.delete(remote); local.destroy(); });
        local.once("close", () => remote.destroy());
        remote.on("error", () => local.destroy());
        local.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (head.length) remote.write(head);
        local.pipe(remote).pipe(local);
      } catch {
        failure = true;
        local.destroy();
      }
    }
    const server = createServer({ maxHeaderSize: 8192, headersTimeout: 5000, requestTimeout: 5000 },
      (_req, res) => { res.writeHead(403, { Connection: "close" }); res.end(); });
    server.maxConnections = 32;
    server.on("connection", socket => {
      if (lifetime.signal.aborted) { socket.destroy(); return; }
      open.add(socket);
      socket.on("error", () => socket.destroy());
      socket.once("close", () => open.delete(socket));
    });
    server.on("connect", (req, socket, head) => {
      const job = connect(req, socket, head);
      jobs.add(job);
      void job.finally(() => jobs.delete(job));
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen({ host: product.host, port: 0, exclusive: true }, resolve);
    });
    try {
      const addr = server.address();
      ensure(addr && typeof addr !== "string");
      if (!validPort(addr.port)) continue;
      const ports = [addr.port];
      if (access) ports.push(Number(new URL(access.url).port));
      const boundary = wrap(ports);
      const local = "http://run:" + password + "@" + product.host + ":" + addr.port;
      const env = { ...launch.env, NO_PROXY: product.host, no_proxy: product.host, NODE_USE_ENV_PROXY: "1" };
      for (const k of ["ALL_PROXY", "HTTP_PROXY", "HTTPS_PROXY", "all_proxy", "http_proxy", "https_proxy"])
        Object.assign(env, { [k]: local });
      const args = [...boundary.args, launch.program.file, ...launch.program.args];
      try {
        const result = await run({ ...launch, program: { file: boundary.file, args }, env });
        ensure(!failure, "proxy_unavailable", "unavailable");
        return result;
      } catch (error) {
        if (failure) throw new RuntimeError("proxy_unavailable", "unavailable");
        throw error;
      }
    } finally {
      lifetime.abort();
      const closed = new Promise<void>(resolve => server.close(() => resolve()));
      for (const stream of open) stream.destroy();
      await drainTransport(Promise.allSettled([closed, ...jobs]));
    }
  }
  throw new RuntimeError("proxy_unavailable", "unavailable");
}
