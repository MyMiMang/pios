/**
 * "Take me to the fixed-proxy settings" shortcut shared by every card that can fail on a download.
 * A tiny module-level request is used so it also works when the target card is not mounted yet
 * (the settings page first switches to its models tab, and the proxy card then picks the request up).
 */
const EVENT_NAME = "pios:focus-proxy-settings";
let pendingAt = 0;
const FRESH_MS = 3000;

export function requestProxySetup(): void {
  pendingAt = Date.now();
  if (typeof window !== "undefined") window.dispatchEvent(new Event(EVENT_NAME));
}

/** Returns true exactly once per request (and only while it is fresh), for whoever handles it first. */
export function consumeProxySetupRequest(): boolean {
  const fresh = pendingAt > 0 && Date.now() - pendingAt < FRESH_MS;
  pendingAt = 0;
  return fresh;
}

export function subscribeProxySetup(handler: () => void): () => void {
  window.addEventListener(EVENT_NAME, handler);
  return () => window.removeEventListener(EVENT_NAME, handler);
}
