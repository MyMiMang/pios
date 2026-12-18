/**
 * "Take me to the full-access switch" request, used by the top-bar badge and the settings strip.
 * It survives a tab switch: the card picks a fresh request up when it mounts.
 */
const EVENT_NAME = "pios:focus-full-access";
const FRESH_MS = 3000;
let pendingAt = 0;

export function requestFullAccessFocus(): void {
  pendingAt = Date.now();
  if (typeof window !== "undefined") window.dispatchEvent(new Event(EVENT_NAME));
}

export function consumeFullAccessFocus(): boolean {
  const fresh = pendingAt > 0 && Date.now() - pendingAt < FRESH_MS;
  pendingAt = 0;
  return fresh;
}

export function subscribeFullAccessFocus(handler: () => void): () => void {
  window.addEventListener(EVENT_NAME, handler);
  return () => window.removeEventListener(EVENT_NAME, handler);
}
