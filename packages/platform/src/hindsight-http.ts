import type { IncomingMessage } from "node:http";
import { PRODUCT_MANIFEST as product, validPort, type HindsightMirror } from "../../contracts/src/index.ts";
import { valid } from "./hindsight-store.ts";
import type { Download } from "./managed-install.ts";

export type OpenHttp = (url: URL, proxy: URL | null, headers: Record<string, string>, body: Buffer | null,
  signal: AbortSignal, method: string) => Promise<IncomingMessage>;
export const indices = ["https://pypi.org/simple", "https://pypi.tuna.tsinghua.edu.cn/simple",
  "https://mirrors.aliyun.com/pypi/simple"] as const;
export function sources(mode: HindsightMirror) {
  return mode === "official" ? indices.slice(0, 1) : mode === "china" ? indices.slice(1) : [...indices];
}
const hosts = new Set(["github.com", "objects.githubusercontent.com", "release-assets.githubusercontent.com",
  "pypi.org", "files.pythonhosted.org", "pypi.tuna.tsinghua.edu.cn", "mirrors.aliyun.com"]);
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
export function hindsightHttp(open: OpenHttp, proxyUrl: string | null, fixture?: string) {
  const proxy = proxyUrl ? new URL(proxyUrl) : null;
  async function fetchAsset(url: string, parent: AbortSignal, consume: (res: IncomingMessage, signal: AbortSignal) => Promise<void>) {
    let target = new URL(url);
    const signal = AbortSignal.any([parent, AbortSignal.timeout(600_000)]);
    try {
      for (let hop = 0;; hop++) {
        safe(target, fixture);
        const res = await open(target, proxy, {}, null, signal, "GET");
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
        "integrity_mismatch", "integrity_error", "forbidden_port"].includes(error.message)) throw error;
      throw Error(proxy ? "proxy_unavailable" : "transport_failed");
    }
  }
  const download = (signal: AbortSignal): Download => (url, consume) =>
    fetchAsset(url, signal, (res, active) => consume(res, res.headers["content-length"] === undefined ?
      null : Number(res.headers["content-length"]), active));
  async function wheel(index: string, filename: string, signal: AbortSignal) {
    let html = "";
    const url = index + "/uv/";
    await fetchAsset(url, signal, async res => { html = await read(res, 16 * 1024 * 1024); });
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
    async function send(path: string, method: string, data: unknown, parent: AbortSignal, negative = false) {
      const signal = AbortSignal.any([parent, lifetime, AbortSignal.timeout(8000)]);
      const url = new URL(root + path);
      valid(url.origin === new URL(root).origin && (path === "/health" || path.startsWith("/v1/default/banks")), "denied");
      const headers: Record<string,string> = { Accept: "application/json" };
      if (key && !negative) headers.Authorization = "Bearer " + key;
      const res = await open(url, local ? null : proxy, headers, data === undefined ? null : Buffer.from(JSON.stringify(data)),
        signal, method);
      try {
        const status = res.statusCode ?? 0;
        if (negative) { valid(status === 401 || status === 403, "identity_mismatch"); return; }
        if (status === 404 && method === "DELETE") return;
        valid(status !== 407, "proxy_unavailable");
        valid(status !== 401 && status !== 403, "unauthorized");
        valid(method === "GET" ? status === 200 : status >= 200 && status < 300, "provider_rejected");
        const body = await read(res);
        return body ? JSON.parse(body) as unknown : null;
      } finally { res.destroy(); }
    }
    const health = async (signal: AbortSignal) => {
      const result = await send("/health", "GET", undefined, signal);
      valid(result && typeof result === "object" && (!("status" in result) ||
        ["ok","healthy","ready","up"].includes(String(result.status).toLowerCase())), "identity_mismatch");
    };
    async function handshake(signal: AbortSignal) {
      if (key) await send("/v1/default/banks", "GET", undefined, signal, true);
      await health(signal);
      const banks = await send("/v1/default/banks", "GET", undefined, signal);
      valid(Array.isArray(banks) || (banks && typeof banks === "object" && "banks" in banks && Array.isArray(banks.banks)),
        "identity_mismatch");
    }
    return { send, handshake, health };
  }
  return { service, download, wheel };
}
export type HindsightHttp = ReturnType<typeof hindsightHttp>;
