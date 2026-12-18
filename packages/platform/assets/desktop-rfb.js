// Served as /session/<id>/guest/core/rfb.js. The sidecar pins kasm.js by digest.
// One frame, one primary display, one socket. Nothing here grants server-side control.
function sessionSocket() {
  const here = new URL(import.meta.url);
  const route = /^\/session\/([A-Za-z0-9_-]{32,128})\/guest\/core\/rfb\.js$/.exec(here.pathname);
  if (!route || here.href !== location.origin + here.pathname || window.origin !== location.origin
    || location.protocol !== "http:" || location.hostname !== "127.0.0.1" || Number(location.port) < 1024
    || parent === window || parent !== top) throw new Error("画面地址无效");
  return "ws://" + location.host + "/session/" + route[1] + "/websockify";
}

const address = sessionSocket();
const { R, M, X, i: setLogging } = await import("./kasm.js");
const buttons = [X.LEFT_BUTTON, X.MIDDLE_BUTTON, X.RIGHT_BUTTON, X.BACK_BUTTON, X.FORWARD_BUTTON];
if (typeof setLogging !== "function" || typeof R.messages?.clientEncodings !== "function"
  || R.length !== 5 || buttons.join(",") !== "1,2,3,8,9" || typeof M !== "function"
  || !["_connect", "_disconnect", "_handleControlMessage", "_proxyRFBMessage", "_handleMouseButton",
    "_handleMouseMove", "_handleMessage", "_handleDataRect", "_resize", "_sendEncodings", "subscribeUnixRelay", "disconnect"].every(
    name => typeof R.prototype[name] === "function",
  )) throw new Error("画面组件不兼容");
setLogging("none");

function keyboardInput() {
  const input = document.createElement("textarea");
  input.id = "noVNC_keyboardinput";
  input.hidden = true;
  input.tabIndex = -1;
  input.autocomplete = "off";
  input.spellcheck = false;
  input.autocapitalize = "off";
  input.setAttribute("autocorrect", "off");
  input.setAttribute("aria-label", "助理电脑键盘输入");
  return input;
}

// Scoped lifecycle for the pinned build. Its standalone page hooks create a peer even
// with UDP off, send audio messages on focus and access window storage on teardown.
// Keep R's socket, protocol state machine, decoder, events and input encoders intact.
class PrimaryScreen extends R {
  #life = new AbortController();
  #input;
  #pressed = null;
  #compacted = 0;

  constructor(surface, input, url, mapper) {
    super(surface, input, url, { shared: true }, true);
    this.#input = input;
    try {
      // R opens this synchronously, before options are applied. Close before yielding.
      this._controlChannel?.close();
      this.viewOnly = true;
      this.focusOnClick = false;
      this.mouseButtonMapper = mapper;
      this.enableWebRTC = false;
      this.clipboardUp = this.clipboardDown = this.clipboardSeamless = this.clipboardBinary = false;
      this.resizeSession = false;
      this.enableQOI = false;
      window.addEventListener("pagehide", () => this.disconnect(), { once: true, signal: this.#life.signal });
    } catch {
      this._disconnect();
      throw new Error("无法初始化画面");
    }
  }

  // The stock constructor schedules this hook. Never dial on a disposed frame.
  _connect() {
    if (this.#life.signal.aborted) return;
    const { signal } = this.#life;
    try {
      if (!this._target.isConnected || !this.#input.isConnected) throw new Error();
      this._target.append(this._screen);
      this._cursor.attach(this._canvas);
      this._refreshCursor();
      this._canvas.style.touchAction = "none";
      for (const type of ["pointerdown", "pointerup", "pointermove", "pointercancel", "lostpointercapture"]) {
        this._canvas.addEventListener(type, event => this.#pointer(event), { signal });
      }
      this._canvas.addEventListener("contextmenu", event => event.preventDefault(), { signal });
      this._canvas.addEventListener("wheel", this._eventHandlers.handleWheel, { signal, passive: false });
      window.addEventListener("resize", this._eventHandlers.windowResize, { signal });
      this._sock.open(address, ["binary"]);
    } catch {
      this._fail("画面连接失败");
    }
  }

  // Use native pointer capture instead of the standalone page's document-wide capture overlay.
  #pointer(event) {
    if (!event.isTrusted || !event.isPrimary || this.viewOnly || this._rfbConnectionState !== "connected") return;
    const canvas = this._canvas;
    const bounds = canvas.getBoundingClientRect();
    const x = Math.max(0, Math.min(event.clientX - bounds.left, bounds.width - 1));
    const y = Math.max(0, Math.min(event.clientY - bounds.top, bounds.height - 1));
    if (event.type === "pointermove") {
      this._handleMouseMove(x, y, event.buttons !== 0);
    } else if (event.type === "pointerdown") {
      if (this.#pressed || event.button < 0 || event.button >= buttons.length) return;
      event.preventDefault();
      canvas.setPointerCapture(event.pointerId);
      if (this.focusOnClick) canvas.focus({ preventScroll: true });
      const mask = 1 << (this.mouseButtonMapper.get(event.button) - 1);
      this.#pressed = { id: event.pointerId, mask };
      this._handleMouseButton(x, y, true, mask);
    } else if (this.#pressed?.id === event.pointerId) {
      const { mask } = this.#pressed;
      this.#pressed = null;
      this._handleMouseButton(x, y, false, mask);
    }
  }

  _disconnect() {
    if (this.#life.signal.aborted) return;
    this.#life.abort();
    this.#pressed = null;
    this.#input.value = "";
    this.#input.remove();
    this._screen.remove();
    clearTimeout(this._mouseMoveTimer);
    clearTimeout(this._resizeTimeout);
    clearTimeout(this._forceFullFrameUpdateTimeout);
    clearInterval(this._watchForPinchAndZoom);
    for (const resource of [() => this._sock.close(), () => this.keyboard.ungrab(),
      () => this._cursor.detach(), () => this._display.dispose()]) {
      try { resource(); } catch { /* Continue disposing even if a node is already detached. */ }
    }
  }

  disconnect() {
    if (this.#life.signal.aborted) return;
    if (!this._rfbConnectionState) this._disconnect();
    else super.disconnect();
  }

  // The default offer unconditionally advertises extended clipboard and power.
  // Use the pinned module's packet writer with only screen, cursor, keyboard and
  // flow-control encodings. DesktopSize is a notification, not a resize request.
  _sendEncodings() {
    const pictures = this._fbDepth === 24 ? [1, 7, -260, 0, -26, -254] : [1, 0];
    R.messages.clientEncodings(this._sock, [...pictures, -223, -224, -239, -258, -312, -313]);
  }

  _requestRemoteResize() {}

  _resize(width, height) {
    // ServerInit and plain DesktopSize carry real dimensions too. Do not assume
    // frame CSS pixels are guest pixels while waiting for ExtendedDesktopSize.
    this._display.applyServerResolution(width, height, 0);
    super._resize(width, height);
  }

  _handleDataRect() {
    // In the pinned build RAW's asynchronous blit reads from byte 0 even when the
    // RFB headers shared a WS message. Let the socket discard its consumed prefix.
    // Bound the work for messages containing many small rectangles.
    if (this._FBU.encoding === 0 && this._sock.rQi > 0 && this._sock.rQlen > 0) {
      this.#compacted += this._sock.rQlen;
      if (this.#compacted > 64 * 1024 * 1024) return this._fail("画面数据过大");
      this._sock._expandCompactRQ(0);
    }
    return super._handleDataRect();
  }

  _handleMessage() {
    this.#compacted = 0;
    try { super._handleMessage(); } catch { this._fail("无法读取画面"); }
  }

  // No secondary screens, cursor broadcasts, printer subscription or UDP upgrades.
  _handleControlMessage() {}
  _proxyRFBMessage() {}
  subscribeUnixRelay() {}
  _handleSubscribeUnixRelay() { return this._fail("不支持额外通道"); }
  _handleUnixRelay() { return this._fail("不支持额外通道"); }
  _handleUdpUpgrade() { return this._fail("不支持额外通道"); }

  // Ignore even unsolicited, fragmented ServerCutText without decoding its contents.
  _handleServerCutText() {
    const stream = this._sock;
    if (stream.rQwait("header", 7, 1)) return false;
    stream.rQskipBytes(3);
    const length = Math.abs(stream.rQshift32());
    if (length > 4 * 1024 * 1024) return this._fail("消息过长");
    if (stream.rQwait("payload", length, 8)) return false;
    stream.rQskipBytes(length);
    return true;
  }
}

let used = false;
const states = new Set(["connect", "disconnect", "securityfailure", "credentialsrequired", "serververification"]);

// Only the API used by desktop-viewer.js. No credential, clipboard, relay or power API.
export default class RFB {
  #client;
  #configured = false;

  constructor(surface, url) {
    if (used || url !== address || !(surface instanceof HTMLElement) || !surface.isConnected
      || surface !== document.getElementById("desktop") || !surface.inert) throw new Error("画面已失效");
    used = true;
    const mapper = new M();
    buttons.forEach((value, index) => mapper.set(index, value));
    if (!buttons.every((value, index) => mapper.get(index) === value)) throw new Error("无法配置鼠标");
    const input = keyboardInput();
    surface.append(input);
    try { this.#client = new PrimaryScreen(surface, input, url, mapper); }
    catch {
      input.value = "";
      input.remove();
      throw new Error("无法初始化画面");
    }
  }

  get viewOnly() { return this.#client.viewOnly; }
  set viewOnly(value) {
    // Only the initial, explicit false from the viewer may unlock input before dial.
    this.#client.viewOnly = this.#configured || Boolean(this.#client._rfbConnectionState) || value !== false;
    this.#configured = true;
  }
  set focusOnClick(value) { this.#client.focusOnClick = !this.viewOnly && value === true; }
  set scaleViewport(value) { this.#client.scaleViewport = value === true; }
  set resizeSession(value) { if (value !== false) throw new Error("不能调整远端分辨率"); }
  addEventListener(type, callback) {
    if (states.has(type)) this.#client.addEventListener(type, callback);
  }
  removeEventListener(type, callback) { this.#client.removeEventListener(type, callback); }
  disconnect() { this.#client.disconnect(); }
}
