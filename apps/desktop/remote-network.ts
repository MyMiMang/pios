import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { lookup } from "node:dns";
import { closeSync, constants, fstatSync, openSync, readFileSync } from "node:fs";
import { request as httpRequest, type IncomingHttpHeaders } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { networkInterfaces } from "node:os";
import { dirname, extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CompanyError } from "../../packages/company/src/index.ts";
import { validPort } from "../../packages/contracts/src/index.ts";
import type { RemoteAddressHint, RemoteBindMode } from "../../packages/contracts/src/remote.ts";
import { below, entry, verifyChain } from "../../packages/platform/src/index.ts";

const loopback = "127.0.0.1";
const labels = { loopback: "仅本机", lan: "局域网", tailscale: "Tailscale" };

function localKind(host: string): RemoteBindMode | null {
  if (host === loopback) return "loopback";
  if (isIP(host) !== 4) return null;
  const [a, b = -1] = host.split(".").map(Number);
  if (a === 100 && b >= 64 && b < 128) return "tailscale";
  if (a === 10 || (a === 172 && b >= 16 && b < 32) || (a === 192 && b === 168)) return "lan";
  return null;
}

function addresses() {
  const hosts = new Map<string, RemoteBindMode>();
  for (const list of Object.values(networkInterfaces())) {
    for (const iface of list ?? []) {
      if (iface.internal || iface.family !== "IPv4") continue;
      const kind = localKind(iface.address);
      if (kind && kind !== "loopback") hosts.set(iface.address, kind);
    }
  }
  return [...hosts].sort(([, a], [, b]) => Number(b === "lan") - Number(a === "lan"));
}

export function isTailscaleIpv4(ip: unknown): ip is string {
  return typeof ip === "string" && localKind(ip) === "tailscale";
}
export function findTailscaleIpv4() {
  return addresses().find(([, kind]) => kind === "tailscale")?.[0] ?? null;
}

export function bindAddress(mode: RemoteBindMode): { host: string; error: string | null } {
  if (mode === "lan") return { host: "0.0.0.0", error: null };
  if (mode === "tailscale") {
    const host = findTailscaleIpv4();
    if (!host) return { host: loopback, error: "未检测到 Tailscale IPv4 地址，已回退为仅本机访问。" };
    return { host, error: null };
  }
  return { host: loopback, error: null };
}

export function addressHints(mode: RemoteBindMode, port: number): RemoteAddressHint[] {
  if (!validPort(port)) return [];
  const rows: [string, RemoteBindMode][] = mode === "lan" ? addresses() : [];
  if (mode === "tailscale") {
    const { host } = bindAddress(mode);
    if (host !== loopback) rows.push([host, "tailscale"]);
  }
  if (!rows.length || mode === "lan") rows.push([loopback, "loopback"]);
  return rows.map(([host, kind]) => ({ host, kind, label: labels[kind], url: `http://${host}:${port}` }));
}

function allowedAddress(host: string, secure: boolean): boolean {
  if (localKind(host)) return true;
  if (!secure) return false;
  if (isIP(host) === 4) {
    const [a = -1, b] = host.split(".").map(Number);
    return a > 0 && a !== 127 && a < 224 && !(a === 169 && b === 254);
  }
  if (isIP(host) !== 6 || host.includes("%")) return false;
  // Canonical form also catches IPv4-mapped literals written with a dotted tail.
  const ip = new URL(`https://[${host}]`).hostname.slice(1, -1);
  return !/^(?:::|fe[89a-f]|ff|64:ff9b:|2002:)/u.test(ip);
}

function badEndpoint() { return new CompanyError("bad_request", "无效的远端地址"); }
const unsafeText = /[\p{Cc}\p{Cf}\p{Cs}]/u;

export function validatePeerEndpoint(raw: string): string {
  if (typeof raw !== "string" || raw.length > 2048 || unsafeText.test(raw) || /[\s\\@?#%]/u.test(raw)) throw badEndpoint();
  const parts = /^https?:\/\/(\[[a-f\d:.]+\]|[^/:[\]]+)(?::(\d{1,5}))?\/?$/iu.exec(raw);
  if (!parts) throw badEndpoint();
  let url: URL;
  try { url = new URL(raw); } catch { throw badEndpoint(); }
  const secure = url.protocol === "https:";
  const host = url.hostname.replace(/^\[|\]$/gu, "");
  if (!validPort(Number(parts[2] ?? (secure ? 443 : 80)))) throw badEndpoint();
  if (isIP(host)) {
    if (isIP(host) === 4 && host !== parts[1]) throw badEndpoint();
    if (!allowedAddress(host, secure)) throw badEndpoint();
  } else if (!secure || host.length > 253 || !host.split(".").every(label => /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/u.test(label))) {
    throw badEndpoint();
  }
  return url.origin;
}

type Invite = { endpoint: string; code: string; nodeId: string; nodeName: string };
const prefix = "pios-peer://v1/";
function badInvite() { return new CompanyError("bad_request", "无效的配对邀请"); }
function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function checkedInvite(value: unknown): Invite {
  if (!record(value) || Object.keys(value).length !== 4) throw badInvite();
  const { endpoint, code, nodeId, nodeName } = value;
  if (typeof endpoint !== "string" || typeof code !== "string" || !/^[A-Z0-9]{4}-[A-Z0-9]{4}$/u.test(code)
    || typeof nodeId !== "string" || !/^[a-f0-9]{16}$/u.test(nodeId)
    || typeof nodeName !== "string" || !nodeName.trim() || nodeName.length > 48 || unsafeText.test(nodeName)) throw badInvite();
  return { endpoint: validatePeerEndpoint(endpoint), code, nodeId, nodeName };
}

export function encodeInvite(input: Invite): string {
  return prefix + Buffer.from(JSON.stringify(checkedInvite(input))).toString("base64url");
}

export function decodeInvite(raw: string): Invite {
  if (typeof raw !== "string" || raw.length > 4096 || !raw.startsWith(prefix)) throw badInvite();
  const encoded = raw.slice(prefix.length);
  if (!/^[A-Za-z0-9_-]+$/u.test(encoded)) throw badInvite();
  const bytes = Buffer.from(encoded, "base64url");
  if (bytes.toString("base64url") !== encoded) throw badInvite();
  try {
    return checkedInvite(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
  } catch { throw badInvite(); }
}

function signature(secret: string, path: string, ts: string, nonce: string, raw: Buffer) {
  const digest = createHash("sha256").update(raw).digest("hex");
  return createHmac("sha256", secret).update(`POST\n${path}\n${ts}\n${nonce}\n${digest}`).digest();
}

export function signPeer(secret: string, peerId: string, path: string, raw: Buffer): Record<string, string> {
  const ts = String(Date.now());
  const nonce = randomBytes(16).toString("hex");
  return {
    "X-Pios-Peer-Id": peerId,
    "X-Pios-Peer-Ts": ts,
    "X-Pios-Peer-Nonce": nonce,
    "X-Pios-Peer-Sig": signature(secret, path, ts, nonce, raw).toString("hex"),
  };
}

export function createPeerVerifier() {
  const seen = new Map<string, number>();
  return (secret: string, headers: IncomingHttpHeaders, path: string, raw: Buffer): 200 | 401 | 409 => {
    const field = (name: string) => {
      const key = `X-Pios-Peer-${name}`;
      const value = headers[key.toLowerCase()] ?? headers[key];
      return typeof value === "string" ? value : "";
    };
    const ts = field("Ts"), nonce = field("Nonce"), sig = field("Sig");
    const now = Date.now();
    if (!secret || !field("Id") || !/^\d{13}$/u.test(ts) || Math.abs(now - Number(ts)) > 60_000
      || !/^[a-f0-9]{32}$/u.test(nonce) || !/^[a-f0-9]{64}$/u.test(sig)
      || !timingSafeEqual(signature(secret, path, ts, nonce, raw), Buffer.from(sig, "hex"))) return 401;
    // Future-dated requests remain replayable until their own timestamp + skew.
    for (const [key, expiry] of seen) if (expiry < now) seen.delete(key);
    if (seen.has(nonce) || seen.size >= 4096) return 409;
    seen.set(nonce, Number(ts) + 60_000);
    return 200;
  };
}

export function consoleRoot(explicit?: string): string | null {
  const dir = dirname(fileURLToPath(import.meta.url));
  for (const candidate of [explicit, resolve(dir, "../../console-dist"), resolve(dir, "../console/dist")]) {
    if (!candidate) continue;
    const root = resolve(candidate);
    const index = resolve(root, "index.html");
    try {
      verifyChain(index);
      if (entry(index)?.isFile()) return root;
    } catch { /* Try the next packaged layout. */ }
  }
  return null;
}

const contentTypes = new Map([
  [".html", "text/html; charset=utf-8"], [".js", "text/javascript; charset=utf-8"],
  [".css", "text/css; charset=utf-8"], [".svg", "image/svg+xml"], [".png", "image/png"],
  [".ico", "image/x-icon"], [".json", "application/json; charset=utf-8"],
  [".webmanifest", "application/manifest+json"], [".woff2", "font/woff2"],
]);

export function staticAsset(root: string, path: string): { body: Buffer; type: string } | null {
  try {
    if (resolve(root) !== root || !path.startsWith("/") || /%2f/iu.test(path)) return null;
    const decoded = decodeURIComponent(path);
    if (unsafeText.test(decoded) || /[\\%?#:]/u.test(decoded) || decoded.includes("//")
      || /^\/api(?:\/|$)/iu.test(decoded)) return null;
    const segments = decoded.slice(1).split("/");
    if (segments.some(s => s.startsWith(".") || /[. ]$/u.test(s))) return null;
    const ext = extname(decoded).toLowerCase();
    const type = contentTypes.get(ext || ".html");
    if (!type) return null;
    const file = resolve(root, ext ? decoded.slice(1) : "index.html");
    if (!below(root, file)) return null;
    verifyChain(file);
    const st = entry(file);
    if (!st?.isFile()) return null;
    const fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const opened = fstatSync(fd);
      if (!opened.isFile() || opened.nlink !== 1 || opened.dev !== st.dev || opened.ino !== st.ino) return null;
      return { body: readFileSync(fd), type };
    } finally { closeSync(fd); }
  } catch { return null; }
}

type PeerResponse = { status: number; data: Record<string, unknown> };

export async function postPeer(endpoint: string, path: string, raw: Buffer, headers: Record<string, string>, signal: AbortSignal): Promise<PeerResponse> {
  const url = new URL(validatePeerEndpoint(endpoint));
  if (!/^\/(?!\/)[a-zA-Z0-9_./-]*$/u.test(path) || path.split("/").some(s => s === "." || s === "..")) throw badEndpoint();
  const unavailable = () => new CompanyError("unavailable", "无法连接互联电脑", {
    userDetail: `无法连接到对方电脑地址（${url.host}），请确认对方已开启远程接入、防火墙与 macOS「本地网络」权限已放行，且两台电脑网络互通。`,
  });
  const secure = url.protocol === "https:";
  const request = secure ? httpsRequest : httpRequest;
  try {
    return await new Promise<PeerResponse>((resolveResponse, reject) => {
      const fail = () => reject(unavailable());
      const req = request(url, {
        method: "POST", path, signal, agent: false,
        headers: { "Content-Type": "application/json", ...headers, "Content-Length": raw.length },
        // Validate the exact address used by the socket; keep the hostname for TLS.
        lookup(host, options, callback) {
          lookup(host, { ...options, all: true }, (error, results) => {
            const first = results?.[0];
            if (error || !first || results.some(row => !allowedAddress(row.address, secure))) return callback(unavailable(), "", 0);
            if (options.all) callback(null, results);
            else callback(null, first.address, first.family);
          });
        },
      }, response => {
        const status = response.statusCode ?? 0;
        const chunks: Buffer[] = [];
        let size = 0;
        const stop = () => { fail(); response.destroy(); };
        response.on("error", fail);
        response.on("aborted", fail);
        if (!status || (status >= 300 && status < 400) || Number(response.headers["content-length"]) > 524288) return stop();
        response.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > 524288) return stop();
          chunks.push(chunk);
        });
        response.on("end", () => {
          try {
            const data: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
            if (!response.complete || !record(data)) return fail();
            resolveResponse({ status, data });
          } catch { fail(); }
        });
      });
      req.on("error", fail);
      req.on("upgrade", (_response, socket) => { socket.destroy(); fail(); });
      req.end(raw);
    });
  } catch { throw unavailable(); }
}
