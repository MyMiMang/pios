import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { existsSync, lstatSync, readFileSync, renameSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse, type Server } from "node:http";
import { hostname } from "node:os";
import { join } from "node:path";
import { TLSSocket } from "node:tls";
import { CompanyError, type CompanyStore } from "../../packages/company/src/index.ts";
import { ATTACHMENT_IMPORT_RPC_MAX_BYTES, ATTACHMENT_UPLOAD_CHUNK_RPC_MAX_BYTES, PRODUCT_MANIFEST, validPort, type RemoteGatewayConfig, type RemoteGatewayStatus, type RemoteDeviceView,
  type PeerNodeView, type PeerExchangeRecord, type RemoteAndPeerCommand, type IpcResult } from "../../packages/contracts/src/index.ts";
import { createSecretBox, verifyChain, type Writer } from "../../packages/platform/src/index.ts";
import { syncPointer } from "../../packages/platform/src/managed-install.ts";
import type { Runtime } from "../../packages/runtime/src/index.ts";
import type { ChatApprovals } from "./chat-approvals.ts";
import type { CompanyOrchestrator } from "./orchestrator.ts";
import { addressHints, bindAddress, consoleRoot, createPeerVerifier, decodeInvite, encodeInvite, postPeer,
  signPeer, staticAsset, validatePeerEndpoint } from "./remote-network.ts";
import { createTailscaleHelper, type TailscaleHelper } from "./tailscale-helper.ts";
import { redactTraceText } from "./tool-trace.ts";

type Device = RemoteDeviceView & { salt: string; hash: string };
type State = { config: RemoteGatewayConfig; peers: PeerNodeView[]; devices: Device[]; history: PeerExchangeRecord[] };
type Lane = "mobile" | "peer";
type Ticket = { code: string; expiresAt: number; failures: number };
type Data = Record<string, unknown>;
const desktopOnly = new Set(`remote.tailscale.status remote.tailscale.install remote.tailscale.cancel remote.tailscale.login
permissions.full.set remote.configure remote.pair.create remote.pair.cancel remote.device.revoke
remote.device.revoke_all peer.pair.create peer.pair.cancel peer.connect peer.update peer.remove channel.put channel.update
channel.remove ext.channel.put ext.channel.remove ext.channels.put ext.channels.remove ext.channels.weixin.qr_start
ext.channels.weixin.qr_poll mcp.put mcp.remove mcp.stdio.put mcp.stdio.remove mcp.stdio.test desktop.reset desktop.remove
host.driver.install host.driver.uninstall cli.auth.start cli.account.import cli.account.remove cli.login.start account.put account.remove`.split(/\s+/));
const lifetime = 2592000000, maxBody = 512 * 1024, platform = process.platform;
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const clean = (s: string) => redactTraceText(s).replace(/\b[a-zA-Z0-9_-]{43,}\b/g, "***")
  .replace(/(?:token|secret|password|api[_-]?key)\s*[:=]\s*\S+/gi, "***").replace(/[\p{Cf}\x00-\x08\x0b-\x1f\x7f]/gu, "");
const snippet = (s: string) => clean(s).replace(/\s+/g, " ").slice(0, 160);
const object = (v: unknown): v is Data => !!v && typeof v === "object" && Object.getPrototypeOf(v) === Object.prototype;
function check(ok: unknown, detail = "远程连接参数无效"): asserts ok {
  if (!ok) throw new CompanyError("bad_request", detail, { userDetail: detail });
}
function label(v: unknown) {
  check(typeof v === "string" && v.trim() && v.length <= 48 && !/[\p{Cc}\p{Cf}]/u.test(v));
  return clean(v.trim());
}
function config(base: RemoteGatewayConfig, patch: Partial<RemoteGatewayConfig>) {
  check(object(patch) && Object.keys(patch).every(k => Object.hasOwn(base, k)));
  const c = { ...base, ...patch };
  check(typeof c.enabled === "boolean" && typeof c.allowMobileWeb === "boolean" && typeof c.allowPeerInbound === "boolean" &&
    ["loopback", "tailscale", "lan"].includes(c.bindMode) && (c.port === 0 || validPort(c.port)));
  return Object.freeze({ ...c, nodeName: label(c.nodeName) });
}
function promptText(v: unknown) {
  check(typeof v === "string" && v.trim() && v.length <= 4000 && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(v));
  return v;
}
function seconds(v: unknown = 60) {
  check(typeof v === "number" && Number.isFinite(v));
  return Math.min(120, Math.max(10, Math.floor(v)));
}
function codeText(v: unknown) {
  return typeof v === "string" && /^[a-z0-9]{4}-?[a-z0-9]{4}$/i.test(v) ? v.replace("-", "").toUpperCase() : "";
}
function json(res: ServerResponse, status: number, value: unknown) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" }); res.end(JSON.stringify(value));
}
function fail(res: ServerResponse, status: number, code: string, reason?: string) {
  json(res, status, { ok: false, code, reason });
}
function cookie(res: ServerResponse, value: string) {
  res.setHeader("Set-Cookie", `pios_remote_session=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${value ? lifetime / 1000 : 0}` +
    (res.socket instanceof TLSSocket ? "; Secure" : ""));
}
function publicDevice(d: Device): RemoteDeviceView {
  const { id, name, userAgent, createdAt, lastSeenAt, lastIp } = d;
  return { id, name, userAgent, createdAt, lastSeenAt, lastIp };
}
export function createRemoteGateway(deps: {
  writer: Writer; store: CompanyStore; runtime: Runtime; orchestrator: () => CompanyOrchestrator;
  approvals: ChatApprovals; dispatchCommand: (command: unknown, signal: AbortSignal) => Promise<IpcResult<unknown>>;
  consoleDist?: string; tailscale?: TailscaleHelper;
}) {
  const { writer, store, runtime } = deps;
  const tailscale = deps.tailscale ?? createTailscaleHelper({ writer, runtime });
  const file = join(writer.root, "remote-gateway.json"), box = createSecretBox(writer, "remote-peers");
  const nodeId = sha("pios-node:" + store.instanceId).slice(0, 16), root = consoleRoot(deps.consoleDist);
  const defaults: RemoteGatewayConfig = { enabled: false, bindMode: "tailscale", port: 18421,
    nodeName: clean(hostname().split(".")[0] ?? "").replace(/[^\p{L}\p{N}_-]/gu, "").slice(0, 48) || PRODUCT_MANIFEST.productName,
    allowMobileWeb: true, allowPeerInbound: true };
  let state: State = { config: defaults, peers: [], devices: [], history: [] };
  let lastError: string | null = null, server: Server | undefined, stopped = false;
  const tickets: Partial<Record<Lane, Ticket>> = {}, locks = { mobile: 0, peer: 0 };
  const active = new Map<string, { times: number[]; count: number }>();
  const shutdown = new AbortController(), verify = createPeerVerifier();
  let largeReaders = 0;
  const jobs = new Set<Promise<void>>();
  let writes = Promise.resolve(), changes = Promise.resolve();
  function serialize<T>(queue: "config" | "keys", fn: () => Promise<T>) {
    const p = (queue === "config" ? changes : writes).then(fn);
    const done = p.then(() => {}, () => {});
    if (queue === "config") changes = done; else writes = done;
    return p;
  }
  try {
    verifyChain(file);
    if (existsSync(file)) {
      const st = lstatSync(file);
      check(st.isFile() && st.nlink === 1 && st.size < 2 ** 22);
      const data: State = JSON.parse(readFileSync(file, "utf8"));
      check(Array.isArray(data.devices) && Array.isArray(data.peers) && Array.isArray(data.history));
      state = { config: config(defaults, data.config), devices: data.devices.filter(d => d.createdAt + lifetime > Date.now()),
        peers: data.peers.map(p => ({ ...p, endpoint: p.endpoint ? validatePeerEndpoint(p.endpoint) : "", status: "unknown" })),
        history: data.history.slice(0, 50) };
    }
  } catch { lastError = "远程配置读取失败，已关闭监听，请在本机重新配置。"; }
  function save(patch: Partial<State>) {
    const next = { ...state, ...patch }, tmp = file + "." + randomUUID() + ".tmp";
    verifyChain(file);
    try { syncPointer(tmp, next); renameSync(tmp, file); state = next; }
    finally { rmSync(tmp, { force: true }); }
  }
  function ticket(lane: Lane) {
    const t = tickets[lane];
    if (t && t.expiresAt <= Date.now()) delete tickets[lane];
    return tickets[lane];
  }
  function status(): RemoteGatewayStatus {
    const addr = server?.address(), bound = addr && typeof addr === "object" ? addr : null;
    const addresses = bound ? addressHints(state.config.bindMode, bound.port).filter(a =>
      state.config.bindMode === "lan" || a.host === bound.address) : [];
    const mobile = ticket("mobile"), peer = ticket("peer");
    return { config: state.config, nodeId, platform, running: !!bound, boundHost: bound?.address ?? null,
      boundPort: bound?.port ?? null, addresses, consoleAssetsReady: !!root, lastError,
      devices: state.devices.filter(d => d.createdAt + lifetime > Date.now()).map(publicDevice),
      activeMobilePairing: mobile ? { expiresAt: mobile.expiresAt, primaryUrl: addresses[0]?.url ?? null } : null,
      activePeerPairing: peer ? { expiresAt: peer.expiresAt } : null };
  }
  function issue(lane: Lane) {
    const urls = status().addresses;
    check(urls.length && (lane === "peer" ? state.config.allowPeerInbound : state.config.allowMobileWeb), "请先开启对应远程入口");
    if (locks[lane] > Date.now()) throw new CompanyError("rate_limited", "配对冷却中");
    const part = () => Array.from({ length: 4 }, () => "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"[randomInt(32)]).join("");
    const code = `${part()}-${part()}`, expiresAt = Date.now() + 300000;
    tickets[lane] = { code, expiresAt, failures: 0 };
    return { code, expiresAt, urls };
  }
  function consume(lane: Lane, code: unknown, res: ServerResponse): boolean {
    const t = ticket(lane);
    if (locks[lane] > Date.now()) { fail(res, 429, "rate_limited"); return false; }
    if (!t || codeText(t.code) !== codeText(code)) {
      if (t && ++t.failures >= 5) { delete tickets[lane]; locks[lane] = Date.now() + 60000; }
      fail(res, 401, "unauthorized"); return false;
    }
    delete tickets[lane]; return true;
  }
  function revoke(id?: string) {
    save({ devices: state.devices.filter(d => id !== undefined && d.id !== id) }); return status();
  }
  function device(req: IncomingMessage) {
    const match = /(?:^|;\s*)pios_remote_session=([a-f0-9-]{36})\.([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie ?? "");
    const d = match && state.devices.find(x => x.id === match[1]);
    if (!d || !(d.createdAt + lifetime > Date.now()) || !/^[a-f0-9]{64}$/.test(d.hash) ||
        !timingSafeEqual(Buffer.from(sha(match[2] + d.salt)), Buffer.from(d.hash))) return null;
    const lastIp = req.socket.remoteAddress ?? null;
    if (Date.now() - d.lastSeenAt > 30000 || d.lastIp !== lastIp)
      save({ devices: state.devices.map(x => x === d ? { ...x, lastIp, lastSeenAt: Date.now() } : x) });
    return d;
  }
  async function mobile(req: IncomingMessage, res: ServerResponse, path: string, body: Data, signal: AbortSignal) {
    if (path === "/api/remote/pair") {
      if (!consume("mobile", body.code, res)) return;
      const token = randomBytes(32).toString("hex"), salt = randomBytes(16).toString("hex"), now = Date.now();
      const d = { id: randomUUID(), name: label(body.deviceName ?? body.name ?? "移动设备"), salt, hash: sha(token + salt),
        userAgent: snippet(req.headers["user-agent"] ?? ""), createdAt: now, lastSeenAt: now, lastIp: req.socket.remoteAddress ?? null };
      save({ devices: [...state.devices.filter(x => x.createdAt + lifetime > now), d] });
      cookie(res, d.id + "." + token); return json(res, 200, { ok: true, device: publicDevice(d) });
    }
    if (req.headers["x-pios-remote"] !== "1") return fail(res, 403, "denied");
    const d = device(req);
    if (!d) return fail(res, 401, "unauthorized");
    if (path === "/api/remote/logout") { revoke(d.id); cookie(res, ""); return json(res, 200, { ok: true }); }
    if (path !== "/api/remote/command") return fail(res, 404, "not_found");
    const cmd = object(body.command) ? body.command : body;
    check(typeof cmd.kind === "string");
    if (desktopOnly.has(cmd.kind) || cmd.kind.startsWith("vault."))
      return fail(res, 403, "denied", "该安全配置项仅允许在本机桌面端操作");
    json(res, 200, await deps.dispatchCommand(cmd, signal));
  }
  function peerById(id: string) {
    const p = state.peers.find(x => x.id === id);
    if (!p) throw new CompanyError("not_found", "未找到互联电脑");
    return p;
  }
  function replacePeer(id: string, patch: Partial<PeerNodeView>) {
    const updated = { ...peerById(id), ...patch };
    save({ peers: state.peers.map(p => p.id === id ? updated : p) }); return updated;
  }
  function register(peer: PeerNodeView, lane: "inbound" | "outbound", token: string, signal: AbortSignal) {
    return serialize("keys", async () => {
      check(!state.peers.some(p => p.id === peer.id));
      signal.throwIfAborted();
      const key = `${lane}:${peer.id}`;
      await box.set(key, token, signal);
      try { signal.throwIfAborted(); save({ peers: [...state.peers, peer] }); }
      catch (e) { await box.remove(key); throw e; }
      return peer;
    });
  }
  function record(peer: PeerNodeView, direction: PeerExchangeRecord["direction"], prompt: string, reply: string | null,
    status: PeerExchangeRecord["status"], createdAt: number): PeerExchangeRecord {
    const row = { id: randomUUID(), peerId: peer.id, peerName: peer.name, direction, promptSnippet: snippet(prompt),
      replySnippet: reply === null ? null : snippet(reply), status, latencyMs: Date.now() - createdAt, createdAt };
    save({ history: [row, ...state.history].slice(0, 50) }); return row;
  }
  function newPeer(id: string, data: Data, endpoint: string, inbound: boolean): PeerNodeView {
    check(typeof data.nodeId === "string" && /^[a-f0-9]{16}$/.test(data.nodeId) && data.nodeId !== nodeId);
    return { id, name: label(data.nodeName), remoteNodeId: data.nodeId, endpoint, enabled: true,
      platform: data.platform === undefined ? null : label(data.platform), allowInbound: inbound, autoApproveOutgoing: false,
      status: "online", lastSeenAt: Date.now(), lastRttMs: null, lastError: null, createdAt: Date.now() };
  }
  function deadline(ms: number, signal?: AbortSignal) {
    return AbortSignal.any([shutdown.signal, AbortSignal.timeout(ms), ...(signal ? [signal] : [])]);
  }
  async function connectPeer(c: Extract<RemoteAndPeerCommand, { kind: "peer.connect" }>, abort?: AbortSignal) {
    const invite = c.inviteBundle === undefined ? null : decodeInvite(c.inviteBundle);
    const endpoint = validatePeerEndpoint(invite?.endpoint ?? c.endpoint ?? ""), code = invite?.code ?? c.code;
    check(codeText(code) && invite?.nodeId !== nodeId);
    const name = c.name === undefined ? null : label(c.name), signal = deadline(20000, abort);
    const raw = Buffer.from(JSON.stringify({ nodeId, nodeName: state.config.nodeName, platform, code,
      callbackEndpoint: status().addresses[0]?.url }));
    const { status: http, data } = await postPeer(endpoint, "/api/peer/pair", raw, {}, signal);
    check(http === 200 && data.ok === true && (!invite || invite.nodeId === data.nodeId) &&
      typeof data.peerId === "string" && /^[a-f0-9-]{36}$/.test(data.peerId) && typeof data.peerToken === "string" &&
      /^[a-f0-9]{64}$/.test(data.peerToken), "配对失败，请核对邀请、地址和配对码");
    const peer = newPeer(data.peerId, data, endpoint, false);
    return register({ ...peer, name: name ?? peer.name, autoApproveOutgoing: c.autoApproveOutgoing === true }, "outbound", data.peerToken, signal);
  }
  async function send(peer: PeerNodeView, path: string, body: Data, signal: AbortSignal) {
    const secret = await box.get("outbound:" + peer.id, signal);
    if (!secret || !peerById(peer.id).enabled) throw new CompanyError("denied", "请先启用并配对出站连接");
    const raw = Buffer.from(JSON.stringify(body));
    return postPeer(peer.endpoint, path, raw, signPeer(secret, peer.id, path, raw), signal);
  }
  async function pingPeer(id: string, abort?: AbortSignal) {
    const peer = peerById(id), start = Date.now();
    check(peer.enabled, "该互联电脑已停用");
    let connectionError: string | undefined;
    let ok = false, auth = false, remotePlatform = peer.platform;
    try {
      const { status, data } = await send(peer, "/api/peer/ping", {}, deadline(10000, abort));
      auth = status === 401 || status === 403;
      ok = status === 200 && data.ok === true && data.nodeId === peer.remoteNodeId;
      if (ok) remotePlatform = label(data.platform);
    } catch (error) { if (error instanceof CompanyError) connectionError = error.presentation?.userDetail; }
    const rttMs = ok ? Date.now() - start : null;
    const detail = ok ? "互联电脑在线" : auth ? "认证失败或对方已禁止入站" : connectionError ?? "连接失败，请检查地址、网络或出站配对";
    return { ok, rttMs, detail, peer: replacePeer(id, { status: ok ? "online" : auth ? "auth_failed" : "offline",
      platform: remotePlatform, lastError: ok ? null : detail, lastRttMs: rttMs, ...(ok ? { lastSeenAt: Date.now() } : {}) }) };
  }
  async function askPeer(id: string, prompt: string, timeoutSec?: number, abort?: AbortSignal) {
    const peer = peerById(id), start = Date.now(), timeout = seconds(timeoutSec);
    promptText(prompt);
    check(peer.enabled, "该互联电脑已停用");
    const signal = deadline(timeout * 1000 + 1500, abort);
    let outcome: PeerExchangeRecord["status"] = "error";
    try {
      const { status, data } = await send(peer, "/api/peer/ask", { hop: 1, prompt, timeoutSec: timeout }, signal);
      if (status === 200 && data.ok === true && typeof data.reply === "string") {
        const reply = clean(data.reply.slice(0, 16000));
        const row = record(peer, "outbound", prompt, reply, "ok", start);
        return { record: row, reply, peerName: peer.name, latencyMs: row.latencyMs };
      }
      outcome = status === 409 ? "loop_blocked" : status === 504 ? "timeout" :
        [401, 403, 429].includes(status) ? "denied" : "error";
    } catch (error) {
      if (signal.aborted) outcome = "timeout";
      else if (error instanceof CompanyError && error.presentation?.userDetail) {
        record(peer, "outbound", prompt, null, outcome, start); throw error;
      }
    }
    const detail = outcome === "timeout" ? "跨机请求超时，请先核对对方处理状态" : outcome === "denied" ?
      "对方拒绝、限流或需要在对方电脑上审批" : outcome === "loop_blocked" ? "已拦截重复或循环跨机请求" : "跨机请求失败，请检查配对与连接";
    record(peer, "outbound", prompt, null, outcome, start);
    throw new CompanyError(outcome === "timeout" ? "request_timeout" : "provider_rejected", detail, { userDetail: detail });
  }
  function localAnswer(peer: PeerNodeView, prompt: string, signal: AbortSignal) {
    signal.throwIfAborted();
    const host = deps.orchestrator();
    const msg = host.submitMessage({ clientId: "peer-inbound-" + randomUUID(),
      content: `[来自互联电脑「${peer.name}」的跨机协作请求]\n\n${prompt}` });
    return new Promise<{ status: PeerExchangeRecord["status"]; reply: string }>(resolve => {
      const finish = (status: PeerExchangeRecord["status"], reply = "") => {
        clearInterval(timer); unsubscribe(); signal.removeEventListener("abort", expired); resolve({ status, reply });
      };
      const expired = () => finish("timeout");
      const unsubscribe = host.onChatSettled(msg.id, event => {
        if (signal.aborted) return;
        try {
          const text = store.getMessageResult(msg.id).outputs.at(-1)?.text;
          if (event.status === "ok" && text) finish("ok", clean(text.slice(0, 16000)));
          else finish("error");
        } catch { finish("error"); }
      });
      const timer = setInterval(() => {
        try {
          const p = peerById(peer.id);
          if (!p.enabled || !p.allowInbound || deps.approvals.list().some(card => {
            if (card.state !== "pending") return false;
            const target = store.getRun(card.runId).target;
            return target.kind === "chat" && target.messageId === msg.id;
          })) finish("denied", "该操作需要对方电脑本机审批，未自动放行。");
        } catch { finish("error"); }
      }, 150);
      timer.unref(); signal.addEventListener("abort", expired, { once: true });
    });
  }
  async function inbound(req: IncomingMessage, res: ServerResponse, path: string, raw: Buffer, body: Data, signal: AbortSignal) {
    if (path === "/api/peer/pair") {
      if (!consume("peer", body.code, res)) return;
      const endpoint = body.callbackEndpoint === undefined ? "" : validatePeerEndpoint(String(body.callbackEndpoint));
      const peer = newPeer(randomUUID(), body, endpoint, true), peerToken = randomBytes(32).toString("hex");
      await register(peer, "inbound", peerToken, signal);
      return json(res, 200, { ok: true, peerId: peer.id, nodeId, nodeName: state.config.nodeName, platform, peerToken });
    }
    if (path !== "/api/peer/ping" && path !== "/api/peer/ask") return fail(res, 404, "not_found");
    const id = req.headers["x-pios-peer-id"];
    if (typeof id !== "string" || !state.peers.some(p => p.id === id)) return fail(res, 401, "unauthorized");
    const secret = await box.get("inbound:" + id, signal);
    const verified = secret ? verify(secret, req.headers, path, raw) : 401;
    if (verified !== 200) return fail(res, verified, verified === 409 ? "replay" : "unauthorized");
    signal.throwIfAborted();
    const peer = peerById(id), now = Date.now();
    if (!peer.enabled || !peer.allowInbound) return fail(res, 403, "denied");
    if (path === "/api/peer/ping") {
      replacePeer(id, { status: "online", lastSeenAt: now, lastError: null });
      return json(res, 200, { ok: true, nodeId, nodeName: state.config.nodeName, platform,
        modelsReady: runtime.view().channels.some(c => c.models.length > 0), serverTime: now });
    }
    if (body.hop !== 1) {
      record(peer, "inbound", "", null, "loop_blocked", now);
      return fail(res, 409, "loop_detected", "已拦截超过 1 跳的跨机循环转发");
    }
    const prompt = promptText(body.prompt), timeout = seconds(body.timeoutSec);
    const quota = active.get(id) ?? { times: [], count: 0 };
    quota.times = quota.times.filter(t => t > now - 60000);
    if (quota.times.length >= 20 || quota.count >= 2) return fail(res, 429, "rate_limited");
    quota.times.push(now); quota.count++; active.set(id, quota);
    try {
      const result = await localAnswer(peer, prompt, deadline(timeout * 1000, signal)).catch(() => ({ status: "error" as const, reply: "" }));
      record(peer, "inbound", prompt, result.reply || null, result.status, now);
      if (result.status === "ok") return json(res, 200, { ok: true, reply: result.reply });
      if (result.status === "denied") return fail(res, 403, "denied", result.reply);
      if (result.status === "timeout") return fail(res, 504, "timeout");
      fail(res, 503, "unavailable");
    } finally { quota.count--; }
  }
  async function route(req: IncomingMessage, res: ServerResponse, signal: AbortSignal) {
    const path = req.url?.split("?")[0] ?? "";
    res.setHeader("X-Content-Type-Options", "nosniff"); res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "no-referrer"); res.setHeader("Cache-Control", "no-store");
    if (req.headers.origin && req.headers.origin !== `${req.socket instanceof TLSSocket ? "https" : "http"}://${req.headers.host}`)
      return fail(res, 403, "origin_denied");
    const peer = path.startsWith("/api/peer/");
    if (!(peer ? state.config.allowPeerInbound : state.config.allowMobileWeb)) return fail(res, 403, "denied");
    if (req.method === "GET" && !peer) {
      const productName = PRODUCT_MANIFEST.productName;
      if (path === "/api/remote/info") {
        const d = device(req);
        return json(res, 200, { ok: true, productName, nodeName: state.config.nodeName, nodeId, platform,
          authenticated: !!d, deviceName: d?.name ?? null });
      }
      if (path === "/manifest.webmanifest") {
        res.setHeader("Content-Type", "application/manifest+json");
        res.end(JSON.stringify({ name: productName, short_name: productName, display: "standalone", start_url: "/" })); return;
      }
      const resource = root && staticAsset(root, path);
      if (!resource) return fail(res, 404, "not_found");
      if (resource.type.startsWith("text/html")) res.setHeader("Content-Security-Policy", "default-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data: blob:; media-src 'self' data: blob:; object-src 'none'; base-uri 'none'; form-action 'none'");
      res.setHeader("Content-Type", resource.type); res.end(resource.body); return;
    }
    if (req.method !== "POST" || !path.startsWith("/api/")) return fail(res, 404, "not_found");
    const chunks: Buffer[] = [];
    let length = 0;
    // Commands share one URL. Only paired devices may cross the control envelope;
    // validate the actual command again after parsing (including wrapped commands).
    const size = Number(req.headers["content-length"]);
    const large = path === "/api/remote/command" && (size > maxBody || !Number.isFinite(size)) &&
      req.headers["x-pios-remote"] === "1" && !!device(req);
    const limit = large ? ATTACHMENT_IMPORT_RPC_MAX_BYTES : maxBody;
    const refuse = (status = 413, code = "too_large") => {
      res.setHeader("Connection", "close"); fail(res, status, code);
    };
    if (size > limit) return refuse();
    if (large && largeReaders >= 2) return refuse(503, "busy");
    if (large) largeReaders++;
    const deadline = setTimeout(() => {
      if (res.destroyed || res.headersSent) return;
      res.once("finish", () => req.socket.destroySoon());
      refuse(408, "timeout");
    }, large ? 120_000 : 15_000).unref();
    try {
      for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        const bytes = Buffer.from(chunk);
        length += bytes.length;
        if (length > limit) return refuse();
        chunks.push(bytes);
      }
    } finally { clearTimeout(deadline); if (large) largeReaders--; }
    if (res.headersSent) return;
    signal.throwIfAborted();
    const raw = Buffer.concat(chunks), data: unknown = raw.length ? JSON.parse(raw.toString("utf8")) : {};
    check(object(data));
    if (length > maxBody) {
      const cmd = object(data.command) ? data.command : data;
      if (cmd.kind !== "import.put" && !(cmd.kind === "import.upload.chunk" && length <= ATTACHMENT_UPLOAD_CHUNK_RPC_MAX_BYTES))
        return refuse();
    }
    if (peer) return inbound(req, res, path, raw, data, signal);
    return mobile(req, res, path, data, signal);
  }
  async function disconnect() {
    delete tickets.peer; delete tickets.mobile;
    const s = server; server = undefined;
    if (!s) return;
    await new Promise<void>(resolve => { s.close(() => resolve()); s.closeAllConnections(); });
  }
  async function start() {
    const cfg = state.config;
    if (stopped || !cfg.enabled || server) return;
    const { host, error } = bindAddress(cfg.bindMode);
    lastError = error;
    const s = createServer({ requestTimeout: 125000, headersTimeout: 10000 }, (req, res) => {
      const drop = new AbortController();
      res.once("close", () => drop.abort());
      const job = route(req, res, AbortSignal.any([drop.signal, shutdown.signal])).catch(e => {
        if (res.headersSent || res.destroyed) return;
        if (e instanceof CompanyError || e instanceof SyntaxError) fail(res, 400, "bad_request");
        else fail(res, 503, "unavailable");
      });
      jobs.add(job); void job.finally(() => jobs.delete(job));
    });
    s.maxConnections = 128;
    server = s;
    try {
      await new Promise<void>((resolve, reject) => {
        s.once("error", reject);
        s.listen(cfg.port, host, () => { s.off("error", reject); resolve(); });
      });
      s.on("error", () => { lastError = "远程服务监听异常，请检查网络。"; });
      check(validPort(status().boundPort ?? 0));
    } catch { await disconnect(); lastError = "无法监听远程端口，请检查网络地址与端口占用。"; }
  }
  async function refreshTailscale(action: "login" | "status") {
    const view = await tailscale[action]();
    if (view.state === "connected") await serialize("config", async () => {
      if (stopped || !state.config.enabled || state.config.bindMode !== "tailscale") return;
      const current = status().boundHost;
      if (current === null || current === "127.0.0.1") {
        await disconnect(); await start();
      }
    });
    return view;
  }
  return {
    start, status,
    tailscaleStatus: () => refreshTailscale("status"), tailscaleLogin: () => refreshTailscale("login"),
    tailscaleInstall: (proxyId?: string | null) => tailscale.install(proxyId),
    tailscaleCancel: () => tailscale.cancel(),
    configure: (patch: Partial<RemoteGatewayConfig>) => serialize("config", async () => {
      const next = config(state.config, patch);
      await disconnect(); save({ config: next }); lastError = null; await start(); return status();
    }),
    createMobileTicket() { const t = issue("mobile"); return { ...t, primaryUrl: t.urls[0]?.url ?? null }; },
    createPeerTicket() {
      const t = issue("peer"), nodeName = state.config.nodeName;
      return { ...t, nodeName, nodeId, inviteBundle: encodeInvite({ nodeName, nodeId, endpoint: t.urls[0]!.url, code: t.code }) };
    },
    cancelTicket(lane: Lane) { delete tickets[lane]; return status(); }, revoke,
    listPeers: () => ({ peers: state.peers, history: state.history }), connectPeer, pingPeer, askPeer,
    updatePeer({ kind: _kind, peerId, ...patch }: Extract<RemoteAndPeerCommand, { kind: "peer.update" }>) {
      if (patch.name !== undefined) patch.name = label(patch.name);
      return replacePeer(peerId, patch);
    },
    removePeer: (id: string) => serialize("keys", async () => {
      peerById(id); save({ peers: state.peers.filter(p => p.id !== id) }); active.delete(id);
      await box.remove("inbound:" + id); await box.remove("outbound:" + id); return { ok: true as const };
    }),
    async close() {
      stopped = true; shutdown.abort(); await tailscale.close(); await changes; await disconnect();
      await Promise.allSettled([...jobs, writes]);
    },
  };
}
export type RemoteGateway = ReturnType<typeof createRemoteGateway>;
