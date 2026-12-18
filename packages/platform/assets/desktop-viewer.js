// One document owns one view. Only the main console can obtain a new ticket.
const surface = document.getElementById("desktop");
const status = document.getElementById("status");
const owner = window.parent;
const events = new AbortController();
const capture = { capture: true, signal: events.signal };
let targetOrigin = null;
let client = null;
let phase = "starting";
let interactive = false;
let timeout;

Object.assign(document.body.style, { margin: "0", overflow: "hidden", background: "#101419" });
Object.assign(surface.style, { position: "fixed", inset: "0", overflow: "hidden", pointerEvents: "none" });
Object.assign(status.style, {
  position: "fixed", inset: "0", margin: "0", color: "#f4f6fa", textAlign: "center",
  alignContent: "center", font: "0.875rem/1.5 system-ui, sans-serif",
});

function isLoopback(origin) {
  const match = /^http:\/\/127\.0\.0\.1:([1-9]\d{3,4})$/.exec(origin);
  return match !== null && Number(match[1]) >= 1024 && Number(match[1]) <= 65535;
}

function currentFrame() {
  return owner !== window && owner === window.parent && owner === window.top && surface.isConnected;
}

function trustedParent(origin) {
  // Exact desktop origins from the product manifest; offline tests use a separate loopback port.
  if (typeof origin !== "string" || origin === location.origin) return false;
  if (origin !== "tauri://localhost" && origin !== "http://tauri.localhost" && !isLoopback(origin)) return false;
  // Where ancestorOrigins is absent, frame-ancestors and postMessage still require the exact parent.
  // WKWebView reports "null" for custom-scheme parents (tauri://localhost); postMessage still targets origin.
  const ancestors = location.ancestorOrigins;
  return !ancestors?.length || ancestors[0] === origin || (origin === "tauri://localhost" && ancestors[0] === "null");
}

function readConfig() {
  const node = document.getElementById("pios-desktop-config");
  if (!node) return null;
  node.remove();
  if (!currentFrame() || !isLoopback(location.origin) || window.origin !== location.origin
    || location.href !== location.origin + location.pathname
    || !/^\/view\/[A-Za-z0-9_-]{32,128}$/.test(location.pathname)) return null;
  const config = JSON.parse(node.textContent);
  if (!config || Array.isArray(config) || !trustedParent(config.parentOrigin)) return null;
  targetOrigin = config.parentOrigin;
  const { assetsBase, websocketPath, takenOver } = config;
  if (Object.keys(config).length !== 4 || typeof takenOver !== "boolean" || typeof assetsBase !== "string") return null;

  // Match the unparsed paths: URL resolution must never silently fix a dot segment or encoded separator.
  const match = /^\/session\/([A-Za-z0-9_-]{32,128})\/guest$/.exec(assetsBase);
  if (!match || websocketPath !== "/session/" + match[1] + "/websockify") return null;
  return { assetsBase, websocketPath, takenOver };
}

function closeView() {
  if (phase === "closed") return;
  phase = "closed";
  interactive = false;
  clearTimeout(timeout);
  events.abort();
  surface.inert = true;
  surface.style.pointerEvents = "none";
  const previous = client;
  client = null;
  if (previous) {
    try {
      previous.removeEventListener("connect", connected);
      for (const type of failures) previous.removeEventListener(type, closeView);
    } catch { /* An incomplete module must not prevent disposal. */ }
    try { previous.disconnect(); } catch { /* Never expose an upstream diagnostic. */ }
  }
  for (const input of surface.querySelectorAll("textarea")) input.value = "";
  surface.replaceChildren();
  status.textContent = "画面已断开，请在主台重新连接。";
  status.hidden = false;
  if (targetOrigin && currentFrame()) {
    try { owner.postMessage({ kind: "pios.desktop.disconnected" }, targetOrigin); } catch { /* Parent gone. */ }
  }
}

const failures = ["disconnect", "securityfailure", "credentialsrequired", "serververification"];
// Match the console's maximum handshake wait. The host owns ticket expiry and revocation.
const expired = () => performance.now() >= 10000;

function connected() {
  if (phase !== "starting") return;
  if (!currentFrame() || !client || expired()) return closeView();
  try {
    phase = "connected";
    clearTimeout(timeout);
    status.hidden = true;
    if (interactive) {
      const focusTarget = surface.querySelector("canvas") ?? surface;
      focusTarget.setAttribute("aria-label", "助理电脑画面，按 Tab 离开");
      focusTarget.tabIndex = 0;
      surface.inert = false;
      surface.style.pointerEvents = "auto";
    }
    owner.postMessage({ kind: "pios.desktop.ready" }, targetOrigin);
  } catch {
    closeView();
  }
}

function keyBoundary(event) {
  // Leave Tab and Shift+Tab to browser focus navigation, not the remote keyboard.
  if (event.key === "Tab" || !interactive || phase !== "connected" || !surface.contains(document.activeElement)) {
    event.stopImmediatePropagation();
  }
}

async function openView() {
  const config = readConfig();
  if (!config || expired()) return closeView();
  window.addEventListener("pagehide", closeView, { once: true, signal: events.signal });
  timeout = setTimeout(closeView, 10000 - performance.now());
  for (const key of ["keydown", "keyup"]) window.addEventListener(key, keyBoundary, capture);
  for (const type of ["copy", "cut", "paste", "dragstart", "dragover", "drop"]) {
    window.addEventListener(type, event => {
      event.preventDefault();
      event.stopImmediatePropagation();
    }, capture);
  }
  surface.addEventListener("focusin", () => { surface.style.outline = "3px solid #78baff"; }, capture);
  surface.style.outlineOffset = "-3px";
  surface.addEventListener("focusout", () => { surface.style.outline = ""; }, capture);

  // This is the host's fixed adapter, not a guest-selected path or an upstream build filename.
  const { default: RFB } = await import(config.assetsBase + "/core/rfb.js");
  if (phase !== "starting" || !currentFrame() || expired()) return closeView();
  const url = "ws://" + location.host + config.websocketPath;
  client = new RFB(surface, url);
  for (const type of failures) client.addEventListener(type, closeView);
  client.addEventListener("connect", connected);
  interactive = config.takenOver;
  // Input is also gated by the upstream account. Scaling must not resize the shared guest.
  client.viewOnly = !interactive;
  client.focusOnClick = interactive;
  client.resizeSession = false;
  client.scaleViewport = true;
}

void openView().catch(closeView);
