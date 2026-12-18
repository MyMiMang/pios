import { validPort, type DesktopView } from "@pios/contracts";

// Tickets never enter app state, errors or storage. Only one-way fingerprints survive a remount.
const redeemed = new Map<string, number>();
const maxLifetime = 120_000;
export async function claimViewOrigin(reply: DesktopView, parentOrigin: string): Promise<string | null> {
  if (!reply || typeof reply.takenOver !== "boolean") return null;
  const { url, expiresAt } = reply;
  if (typeof url !== "string" || !Number.isSafeInteger(expiresAt)
    || expiresAt <= Date.now() || expiresAt > Date.now() + maxLifetime) return null;
  // Check the raw authority and route first: URL parsing can silently normalise aliases and dot segments.
  const parts = /^http:\/\/127\.0\.0\.1:([1-9]\d{3,4})\/view\/([a-zA-Z0-9_-]{32,128})$/.exec(url);
  if (!parts || !validPort(Number(parts[1])) || Number(parts[1]) < 1024) return null;
  const origin = "http://127.0.0.1:" + parts[1];
  if (origin === parentOrigin || parentOrigin === "null") return null;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(parts[2]));
  const fingerprint = Array.from(new Uint8Array(digest)).join(".");
  const now = Date.now();
  for (const [id, until] of redeemed) if (until <= now) redeemed.delete(id);
  if (redeemed.has(fingerprint) || now >= expiresAt) return null;
  redeemed.set(fingerprint, now + maxLifetime);
  return origin;
}

export function screenSignal(event: MessageEvent<unknown>, frame: HTMLIFrameElement, origin: string) {
  if (!event.isTrusted || !frame.isConnected || !frame.contentWindow || event.source !== frame.contentWindow
    || event.origin !== origin || event.ports.length) return null;
  const msg = event.data;
  if (!msg || typeof msg !== "object" || Object.getPrototypeOf(msg) !== Object.prototype
    || Object.keys(msg).length !== 1 || !Object.hasOwn(msg, "kind") || !("kind" in msg)) return null;
  return msg.kind === "pios.desktop.ready" || msg.kind === "pios.desktop.disconnected" ? msg.kind : null;
}
