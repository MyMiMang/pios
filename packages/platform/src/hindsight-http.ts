import type { IncomingMessage } from "node:http";
import { PRODUCT_MANIFEST as product, validPort, type HindsightMirror } from "../../contracts/src/index.ts";
import { valid } from "./hindsight-store.ts";
import type { Download } from "./managed-install.ts";

export type OpenHttp = (url: URL, proxy: URL | null, headers: Record<string, string>, body: Buffer | null,
  signal: AbortSignal, method: string) => Promise<IncomingMessage>;
export const indices = ["https://pypi.org/simple", "https://mirror.sjtu.edu.cn/pypi/web/simple",
  "https://mirrors.lzu.edu.cn/pypi/web/simple"] as const;
export function sources(mode: HindsightMirror) {
  // Aliyun is a fallback for the pinned uv wheel only, not for dependency resolution.
  if (mode === "official") return [indices[0]];
  return [...(mode === "china" ? indices.slice(1) : indices), "https://mirrors.aliyun.com/pypi/simple"];
}
const hosts = new Set(["github.com", "objects.githubusercontent.com", "release-assets.githubusercontent.com",
  "pypi.org", "files.pythonhosted.org", "mirror.sjtu.edu.cn", "ftp.sjtu.edu.cn", "s3.jcloud.sjtu.edu.cn", "mirrors.lzu.edu.cn", "mirrors.aliyun.com"]);
function safe(url: URL, fixture?: string) {
  valid(!url.username && !url.password && !url.hash && validPort(Number(url.port || 443)) &&
    (fixture ? url.origin === fixture && url.hostname === product.host && url.protocol === "http:" :
      url.protocol === "https:" && !url.port && hosts.has(url.hostname)), "denied");
}
async function read(res: IncomingMessage, limit = 4 * 1024 * 1024) {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of res) {
    valid(Buffer.isBuffer(part) && (size += part.length) <= limit, "provider_rejected");
    parts.push(part);
  }
  valid(res.complete, "transport_failed");
  return Buffer.concat(parts).toString("utf8");
}
// Strict method/route pairs. In particular, DELETE /operations/{id} would cancel a running writer.
function serviceRoute(path: string, method: string) {
  if (method === "GET" && (path === "/health" || path === "/v1/default/banks" || path === "/v1/version")) return "probe";
  const prefix = "/v1/default/banks/" + product.productId + "-";
  if (!path.startsWith(prefix) || /[\s\\?#%]/.test(path)) return;
  const [bank, ...segments] = path.slice(prefix.length).split("/");
  if (!bank || !/^(company|published|private|department)-[a-f0-9]{64}$/.test(bank)) return;
  if (!segments.length && (method === "PUT" || method === "DELETE")) return "bank";
  const tail = segments.join("/");
  if (method === "POST" && (tail === "memories" || tail === "memories/recall")) return "memories";
  if (method === "POST" && (tail === "consolidate" || tail === "reflect")) return tail;
  if ((method === "GET" || method === "DELETE") && /^documents\/[a-f0-9]{64}$/.test(tail)) return "document";
  if (segments[0] !== "operations" || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(segments[1] ?? "")) return;
  if (method === "GET" && segments.length === 2) return "operation";
  if (method === "DELETE" && segments.length === 3 && segments[2] === "delete") return "operation";
}
export class HindsightPrivacyError extends Error {
  readonly retryable: boolean;
  constructor(retryable = false) {
    super("hindsight_privacy_unverified");
    this.retryable = retryable;
  }
}
export function hindsightHttp(open: OpenHttp, proxyUrl: string | null, fixture?: string) {
  const proxy = proxyUrl ? new URL(proxyUrl) : null;
  async function fetchAsset(url: string, parent: AbortSignal, consume: (res: IncomingMessage, signal: AbortSignal) => Promise<void>,
    timeoutMs = 180_000) {
    let target = new URL(url);
    const signal = AbortSignal.any([parent, AbortSignal.timeout(timeoutMs)]);
    try {
      for (let hop = 0;; hop++) {
        safe(target, fixture);
        const res = await open(target, proxy, { "User-Agent": `${product.productId}/${product.buildId}` }, null, signal, "GET");
        try {
          if ([301, 302, 303, 307, 308].includes(res.statusCode ?? 0)) {
            const redirect = res.headers.location;
            valid(hop < 3 && redirect && redirect.length <= 8192 && !/[\s\\#\p{Cc}]/u.test(redirect), "denied");
            target = new URL(redirect, target);
            continue;
          }
          valid(res.statusCode !== 407, "proxy_unavailable");
          valid(res.statusCode === 200 && (res.headers["content-encoding"] ?? "identity") === "identity", "provider_rejected");
          await consume(res, signal);
          signal.throwIfAborted();
          valid(res.complete, "transport_failed");
          return;
        } finally { res.destroy(); }
      }
    } catch (error) {
      parent.throwIfAborted();
      if (signal.aborted) throw Error("request_timeout");
      if (error instanceof Error && ["denied", "network_disabled", "proxy_unavailable", "provider_rejected",
        "unsafe_archive", "integrity_mismatch", "integrity_error", "forbidden_port"].includes(error.message)) throw error;
      throw Error(proxy ? "proxy_unavailable" : "transport_failed");
    }
  }
  const download = (signal: AbortSignal): Download => (url, consume) =>
    fetchAsset(url, signal, (res, active) => consume(res, res.headers["content-length"] === undefined ?
      null : Number(res.headers["content-length"]), active));
  async function wheel(index: string, filename: string, signal: AbortSignal) {
    let html = "";
    const url = index + "/uv/";
    await fetchAsset(url, signal, async res => { html = await read(res, 16 * 1024 * 1024); }, 30_000);
    for (const match of html.matchAll(/<a\b[^>]*\bhref\s*=\s*["']([^"']+)["']/gi)) {
      const link = match[1]!.split("#")[0]!;
      if (!link.endsWith("/" + filename) && link !== filename) continue;
      const resolved = new URL(link, url);
      safe(resolved, fixture);
      valid(!resolved.search && resolved.pathname.endsWith("/" + filename), "denied");
      return resolved.href;
    }
    throw Error("provider_rejected");
  }
  function service(base: string, key: string, local: boolean, lifetime: AbortSignal) {
    const root = base.replace(/\/+$/, "");
    let verified = false;
    async function exchange(path: string, method: string, data: unknown, parent: AbortSignal, negative = false) {
      const url = new URL(root + path);
      const route = serviceRoute(path, method);
      const signal = AbortSignal.any([parent, lifetime, AbortSignal.timeout(route === "reflect" ? 45_000 : 8000)]);
      valid(url.origin === new URL(root).origin && route && (!negative || route === "probe") &&
        ((method !== "GET" && method !== "DELETE") || data === undefined), "denied");
      const headers: Record<string,string> = { Accept: "application/json" };
      if (key && !negative) headers.Authorization = "Bearer " + key;
      const res = await open(url, local ? null : proxy, headers, data === undefined ? null : Buffer.from(JSON.stringify(data)),
        signal, method);
      try {
        const status = res.statusCode ?? 0;
        if (negative) { valid(status === 401 || status === 403, "identity_mismatch"); return; }
        if (path === "/v1/version" && status !== 200) throw new HindsightPrivacyError(status >= 500 || status === 408);
        if (status === 404 && (method === "DELETE" || route === "document" || route === "operation")) return;
        valid(status !== 407, "proxy_unavailable");
        valid(status !== 401 && status !== 403, "unauthorized");
        valid(method === "GET" ? status === 200 : status >= 200 && status < 300, "provider_rejected");
        const body = await read(res);
        try { return body ? JSON.parse(body) as unknown : null; }
        catch {
          if (path === "/v1/version") throw new HindsightPrivacyError();
          throw Error("provider_rejected");
        }
      } finally { res.destroy(); }
    }
    // 1.3.0 exposes a global flag, not a bank override. Never change the server's policy.
    async function privacy(signal: AbortSignal) {
      try {
        const version = await exchange("/v1/version", "GET", undefined, signal);
        if (!version || typeof version !== "object" || !("api_version" in version) || version.api_version !== "1.3.0" ||
          !("features" in version) || !version.features || typeof version.features !== "object" ||
          !("llm_trace" in version.features) || version.features.llm_trace !== false) throw new HindsightPrivacyError();
      } catch (error) {
        verified = false;
        lifetime.throwIfAborted();
        // Scope the translation to the probe: ordinary POST errors do not revoke a verified connection.
        throw error instanceof HindsightPrivacyError ? error : new HindsightPrivacyError(true);
      }
    }
    async function send(path: string, method: string, data: unknown, signal: AbortSignal, beforePost?: () => void) {
      valid(verified && serviceRoute(path, method), "denied");
      // A remote peer can restart behind the same address between two health checks.
      if (!local && method === "POST") await privacy(signal);
      signal.throwIfAborted(); lifetime.throwIfAborted();
      valid(verified, "denied"); // another concurrent probe may have invalidated this session
      if (method === "POST") beforePost?.();
      return exchange(path, method, data, signal);
    }
    const health = async (signal: AbortSignal) => {
      const result = await exchange("/health", "GET", undefined, signal);
      valid(result && typeof result === "object" && (!("status" in result) ||
        ["ok","healthy","ready","up"].includes(String(result.status).toLowerCase())), "identity_mismatch");
    };
    async function handshake(signal: AbortSignal) {
      verified = false;
      if (key) await exchange("/v1/default/banks", "GET", undefined, signal, true);
      await health(signal);
      await privacy(signal);
      const banks = await exchange("/v1/default/banks", "GET", undefined, signal);
      valid(Array.isArray(banks) || (banks && typeof banks === "object" && "banks" in banks && Array.isArray(banks.banks)),
        "identity_mismatch");
      verified = true;
    }
    return { send, handshake, health };
  }
  return { service, download, wheel };
}
export type HindsightHttp = ReturnType<typeof hindsightHttp>;
