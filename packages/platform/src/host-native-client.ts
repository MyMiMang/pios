import { createHash, createHmac, randomBytes } from "node:crypto";
import { request, type IncomingMessage } from "node:http";
import {
  isHex32, PRODUCT_MANIFEST as product, validPort,
  type HostBounds, type HostCoordSpace, type HostNativeAction, type HostNativeActionResult,
  type HostNativeAuthorization, type HostNativeAxElement, type HostNativeCaptureOptions,
  type HostNativeCaptureResult, type HostNativeDisplay, type HostNativeEmergencyStopState,
  type HostNativeLease, type HostNativeOverlayPhase, type HostNativeOverlayRequest,
  type HostNativeStopReason, type PrivateBootstrap,
} from "../../contracts/src/index.ts";
import { assertBootstrap, equalProof } from "./proof.ts";

export const HOST_NATIVE_PATH = "/v1/host-native";
export const HOST_NATIVE_MAX_REQUEST_BYTES = 262_144;
export const HOST_NATIVE_MAX_RESPONSE_BYTES = 2_097_152;
export const HOST_NATIVE_TIMEOUT_MS = 5_000;
const MAX_TTL_MS = 60_000;
const MAX_SCROLL_DELTA = 1_920;

const MODIFIER_BITS = new Map<string, number>([["cmd", 1], ["ctrl", 2], ["opt", 4], ["shift", 8]]);
const OVERLAY_PHASES = new Set<HostNativeOverlayPhase>(["hidden", "listening", "looking", "acting", "awaiting_approval", "stopped"]);
const STOP_REASONS = new Set<HostNativeStopReason>(["escape", "overlay_stop", "requested", "human_takeover", "input_monitor_lost"]);
const COORDINATE_KINDS = new Set<HostNativeAction["kind"]>(["click", "double_click", "right_click", "drag", "scroll"]);

export class HostNativeError extends Error {
  readonly code: string;
  constructor(code: string) { super(code); this.name = "HostNativeError"; this.code = code; }
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
const validToken = (v: unknown): v is string =>
  typeof v === "string" && v.length > 0 && Buffer.byteLength(v, "utf8") <= 255 && !/[|\r\n\0]/.test(v);
const validUint32 = (v: unknown): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 0xffffffff;
const validPositiveInt = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 1;
const validCoord = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= 1_000_000 &&
  Math.round(v * 1_000_000) / 1_000_000 === v;
const cleanZero = (v: number): number => (Object.is(v, -0) ? 0 : v);
const clamp = (v: number, min: number, max: number): number => (v < min ? min : v > max ? max : v);

function fail(code: string): never { throw new HostNativeError(code); }

function nextDown(value: number): number {
  if (!Number.isFinite(value)) return value;
  if (value === 0) return -Number.MIN_VALUE;
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, value, false);
  const bits = view.getBigUint64(0, false);
  view.setBigUint64(0, value > 0 ? bits - 1n : bits + 1n, false);
  return view.getFloat64(0, false);
}

export type HostNativeFrameSize = readonly [number, number] | Readonly<{ width: number; height: number }>;
export type HostNativePoint = readonly [number, number] | Readonly<{ x: number; y: number }>;

/** Exact match with `apps/desktop/src-tauri/src/host_native_policy.rs::map_point`. */
export function mapHostNativePoint(
  bounds: HostBounds,
  frame: HostNativeFrameSize,
  point: HostNativePoint,
  to: HostCoordSpace,
): readonly [number, number] | null {
  const frameSize: readonly [number, number] = "width" in frame ? [frame.width, frame.height] : frame;
  const coords: readonly [number, number] = "x" in point ? [point.x, point.y] : point;
  const axes: readonly (readonly [number, number])[] = [[bounds.x, bounds.width], [bounds.y, bounds.height]];
  const out: [number, number] = [0, 0];
  for (let i = 0; i < 2; i++) {
    const [origin, extent] = axes[i]!;
    const pixels = frameSize[i]!;
    const coord = coords[i]!;
    if (!Number.isFinite(origin) || !Number.isFinite(extent) || extent < 1 ||
      !Number.isInteger(pixels) || pixels < 1 || !Number.isFinite(coord)) return null;
    out[i] = to === "logical"
      ? Math.min(origin + clamp(coord, 0, pixels - 1) * extent / pixels, nextDown(origin + extent))
      : clamp((coord - origin) * pixels / extent, 0, pixels - 1);
  }
  return Object.freeze(out);
}

function formatDigestNumber(value: number | undefined): string {
  if (value === undefined) return "";
  const units = Math.round(value * 1_000_000);
  const magnitude = Math.abs(units);
  const sign = units < 0 ? "-" : "";
  const whole = Math.floor(magnitude / 1_000_000);
  const remainder = magnitude % 1_000_000;
  if (remainder === 0) return `${sign}${whole}`;
  return `${sign}${whole}.${String(remainder).padStart(6, "0").replace(/0+$/, "")}`;
}

function normalizeKeys(rawKeys: readonly string[]): readonly string[] {
  if (!Array.isArray(rawKeys) || rawKeys.length < 1 || rawKeys.length > 5) fail("invalid_hotkey");
  const keys = rawKeys.map(raw => {
    if (typeof raw !== "string") fail("invalid_hotkey");
    const lower = raw.toLowerCase();
    return lower === "alt" ? "opt" : lower;
  });
  const base = keys.at(-1)!;
  if (!base || base.length > 16 || !/^[a-z0-9]+$/.test(base) || MODIFIER_BITS.has(base)) fail("invalid_hotkey");
  let used = 0;
  for (const mod of keys.slice(0, -1)) {
    const bit = MODIFIER_BITS.get(mod);
    if (!bit || (used & bit) !== 0) fail("invalid_hotkey");
    used |= bit;
  }
  return Object.freeze(keys);
}

/** Validates and normalizes an action to match Rust `host_native_policy::Action::normalize`. */
export function normalizeHostNativeAction(input: HostNativeAction): HostNativeAction {
  if (!input || typeof input !== "object") fail("invalid_action");
  const raw = input as Record<string, unknown>;
  const kind = raw.kind as HostNativeAction["kind"];
  if (kind === "open_url") {
    const url = raw.url;
    if (Object.keys(raw).some(key => key !== "kind" && key !== "url") || typeof url !== "string" ||
      Buffer.byteLength(url) > 2048 || !/^https?:\/\/[^/?#]+/i.test(url) || /[\s\p{Cc}\\]/u.test(url) ||
      /^https?:\/\/[^/?#]*@/i.test(url)) fail("invalid_action");
    let parsed: URL;
    try { parsed = new URL(url); } catch { fail("invalid_action"); }
    if (!parsed.hostname || parsed.username || parsed.password || Buffer.byteLength(parsed.href) > 2048) fail("invalid_action");
    return Object.freeze({ kind, url: parsed.href });
  }
  if (raw.url !== undefined) fail("invalid_action");

  if (COORDINATE_KINDS.has(kind)) {
    const coordSpace: HostCoordSpace = raw.coordSpace === undefined ? "logical"
      : raw.coordSpace === "logical" || raw.coordSpace === "image" ? raw.coordSpace : fail("invalid_action");
    if (!validCoord(raw.x) || !validCoord(raw.y)) fail("invalid_action");
    if (raw.keys !== undefined || raw.text !== undefined || raw.appNameOrBundleId !== undefined) fail("invalid_action");
    const displayId = raw.displayId === undefined ? undefined
      : validUint32(raw.displayId) ? raw.displayId : fail("invalid_action");
    if (coordSpace === "image" && displayId === undefined) fail("invalid_action");
    const expectedWindowId = raw.expectedWindowId === undefined ? undefined
      : validPositiveInt(raw.expectedWindowId) ? raw.expectedWindowId : fail("invalid_action");
    const expectedAppBundleId = raw.expectedAppBundleId === undefined ? undefined
      : validToken(raw.expectedAppBundleId) ? raw.expectedAppBundleId : fail("invalid_action");
    const common = {
      ...(coordSpace === "image" ? { coordSpace } : {}),
      ...(displayId !== undefined ? { displayId } : {}),
      x: cleanZero(raw.x),
      y: cleanZero(raw.y),
      ...(expectedAppBundleId !== undefined ? { expectedAppBundleId } : {}),
      ...(expectedWindowId !== undefined ? { expectedWindowId } : {}),
    };
    if (kind === "drag") {
      if (!validCoord(raw.toX) || !validCoord(raw.toY) || raw.deltaX !== undefined || raw.deltaY !== undefined) fail("invalid_action");
      return Object.freeze({ kind: "drag", ...common, toX: cleanZero(raw.toX), toY: cleanZero(raw.toY) });
    }
    if (raw.toX !== undefined || raw.toY !== undefined) fail("invalid_action");
    if (kind === "scroll") {
      const dx = raw.deltaX === undefined ? undefined
        : typeof raw.deltaX === "number" && Number.isInteger(raw.deltaX) && Math.abs(raw.deltaX) <= MAX_SCROLL_DELTA
          ? raw.deltaX : fail("invalid_action");
      const dy = raw.deltaY === undefined ? undefined
        : typeof raw.deltaY === "number" && Number.isInteger(raw.deltaY) && Math.abs(raw.deltaY) <= MAX_SCROLL_DELTA
          ? raw.deltaY : fail("invalid_action");
      if ((dx ?? 0) === 0 && (dy ?? 0) === 0) fail("invalid_action");
      return Object.freeze({ kind: "scroll", ...common, ...(dx !== undefined ? { deltaX: dx } : {}), ...(dy !== undefined ? { deltaY: dy } : {}) });
    }
    if (raw.deltaX !== undefined || raw.deltaY !== undefined) fail("invalid_action");
    if (kind === "click") return Object.freeze({ kind: "click", ...common });
    if (kind === "double_click") return Object.freeze({ kind: "double_click", ...common });
    return Object.freeze({ kind: "right_click", ...common });
  }

  for (const key of ["coordSpace", "displayId", "x", "y", "toX", "toY", "deltaX", "deltaY", "expectedWindowId", "expectedAppBundleId"] as const) {
    if (raw[key] !== undefined) fail("invalid_action");
  }
  if (kind === "type") {
    if (raw.keys !== undefined || raw.appNameOrBundleId !== undefined || typeof raw.text !== "string" || !raw.text.length ||
      /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/.test(raw.text)) fail("invalid_action");
    return Object.freeze({ kind: "type", text: raw.text.replace(/\r\n/g, "\n").replace(/\r/g, "\n") });
  }
  if (kind === "hotkey") {
    if (raw.text !== undefined || raw.appNameOrBundleId !== undefined || !Array.isArray(raw.keys)) fail("invalid_action");
    return Object.freeze({ kind: "hotkey", keys: normalizeKeys(raw.keys as readonly string[]) });
  }
  if (kind === "open_app" || kind === "activate_app") {
    if (raw.text !== undefined || raw.keys !== undefined || !validToken(raw.appNameOrBundleId) ||
      /[/\\:]/.test(raw.appNameOrBundleId)) fail("invalid_action");
    return Object.freeze({ kind, appNameOrBundleId: raw.appNameOrBundleId });
  }
  fail("invalid_action");
}

/** Cross-platform action digest matching `apps/desktop/src-tauri/src/host_native_policy.rs::action_digest`. */
export function computeHostNativeActionDigest(action: HostNativeAction, expectedGeneration: string): string {
  if (!validToken(expectedGeneration)) fail("invalid_action");
  const norm = normalizeHostNativeAction(action);
  const coordSpace = "coordSpace" in norm && norm.coordSpace ? norm.coordSpace : "logical";
  const displayId = "displayId" in norm && norm.displayId !== undefined ? norm.displayId : 0;
  const x = "x" in norm ? formatDigestNumber(norm.x) : "";
  const y = "y" in norm ? formatDigestNumber(norm.y) : "";
  const toX = norm.kind === "drag" ? formatDigestNumber(norm.toX) : "";
  const toY = norm.kind === "drag" ? formatDigestNumber(norm.toY) : "";
  const dx = norm.kind === "scroll" && norm.deltaX !== undefined ? String(norm.deltaX) : "";
  const dy = norm.kind === "scroll" && norm.deltaY !== undefined ? String(norm.deltaY) : "";
  const keys = norm.kind === "hotkey" ? norm.keys.join(",") : "";
  const app = norm.kind === "open_app" || norm.kind === "activate_app" ? norm.appNameOrBundleId : "";
  const textBytes = Buffer.from(norm.kind === "type" ? norm.text : "", "utf8");
  const textSha = createHash("sha256").update(textBytes).digest("hex");
  const wire = `v1|gen=${expectedGeneration}|kind=${norm.kind}|coordSpace=${coordSpace}|displayId=${displayId}` +
    `|x=${x}|y=${y}|toX=${toX}|toY=${toY}|dx=${dx}|dy=${dy}|keys=${keys}|app=${app}` +
    `|textLen=${textBytes.length}|textSha256=${textSha}`;
  return createHash("sha256").update(norm.kind === "open_url" ? `${wire}|url=${norm.url}` : wire, "utf8").digest("hex");
}

export function hostNativeProof(
  boot: PrivateBootstrap,
  side: "request" | "response",
  port: number,
  nonce: string,
  stamp: string,
  body: Buffer,
): string {
  const i = boot.identity;
  const fields = [
    `witness-${side}`, i.productId, i.instanceId, i.bootId, i.buildId, i.protocolVersion,
    port, HOST_NATIVE_PATH, nonce, stamp,
    ...(side === "response" ? [200] : []),
    createHash("sha256").update(body).digest("hex"),
  ];
  const key = side === "request" ? boot.sessionToken : boot.challengeSecret;
  return createHmac("sha256", Buffer.from(key, "hex")).update(fields.join("\n")).digest("hex");
}

function singleHeader(reply: IncomingMessage, name: string): string | undefined {
  const values = reply.headersDistinct[name];
  return values?.length === 1 ? values[0] : undefined;
}

function parseBounds(value: unknown, code: string): HostBounds {
  if (!isPlainObject(value)) fail(code);
  const { x, y, width, height } = value;
  if (typeof x !== "number" || !Number.isFinite(x) || typeof y !== "number" || !Number.isFinite(y) ||
    typeof width !== "number" || !Number.isFinite(width) || width < 1 ||
    typeof height !== "number" || !Number.isFinite(height) || height < 1) fail(code);
  return Object.freeze({ x, y, width, height });
}

function parseDisplay(value: unknown, code = "display_unavailable"): HostNativeDisplay {
  if (!isPlainObject(value)) fail(code);
  const { displayId, index, isPrimary, logicalBounds, pixelWidth, pixelHeight, scale } = value;
  if (!validUint32(displayId) || !validUint32(index) || typeof isPrimary !== "boolean" ||
    !validPositiveInt(pixelWidth) || !validPositiveInt(pixelHeight) ||
    typeof scale !== "number" || !Number.isFinite(scale) || scale <= 0 || scale > 10) fail(code);
  return Object.freeze({ displayId, index, isPrimary, logicalBounds: parseBounds(logicalBounds, code),
    pixelWidth, pixelHeight, scale });
}

function parseAxElement(value: unknown): HostNativeAxElement {
  if (!isPlainObject(value)) fail("capture_failed");
  const { role, title, x, y, width, height } = value;
  if (typeof role !== "string" || !role.length || role.length > 128 || typeof title !== "string" || title.length > 512 ||
    typeof x !== "number" || !Number.isFinite(x) || typeof y !== "number" || !Number.isFinite(y) ||
    typeof width !== "number" || !Number.isFinite(width) || width <= 0 ||
    typeof height !== "number" || !Number.isFinite(height) || height <= 0) fail("capture_failed");
  return Object.freeze({ role, title, x, y, width, height, ...(value.focused === true ? { focused: true } : {}) });
}

function parseCapture(row: Record<string, unknown>): HostNativeCaptureResult {
  const {
    displayId, scale, width, height, mimeType, imageBase64, ax, axTruncated, logicalBounds,
    focusGeneration, captureGeneration, frontmostApp, frontmostTitle, frontmostPid, frontmostWindowId,
  } = row;
  if (!validUint32(displayId) || typeof scale !== "number" || !Number.isFinite(scale) || scale <= 0 || scale > 10 ||
    !validPositiveInt(width) || !validPositiveInt(height) || (mimeType !== "image/jpeg" && mimeType !== "image/png") ||
    typeof imageBase64 !== "string" || !imageBase64.length || !Array.isArray(ax) || ax.length > 256 ||
    typeof axTruncated !== "boolean" || !validToken(focusGeneration) || !validToken(captureGeneration) ||
    typeof frontmostApp !== "string" || frontmostApp.length > 1024 ||
    typeof frontmostTitle !== "string" || frontmostTitle.length > 4096 ||
    !(frontmostPid === null || validPositiveInt(frontmostPid)) ||
    !(frontmostWindowId === null || validPositiveInt(frontmostWindowId))) fail("capture_failed");
  const { displays } = row;
  if (displays !== undefined && (!Array.isArray(displays) || displays.length < 1 || displays.length > 16)) fail("capture_failed");
  return Object.freeze({
    displayId, scale, width, height, mimeType, imageBase64,
    ...(displays === undefined ? {} : { displays: Object.freeze(displays.map(d => parseDisplay(d, "capture_failed"))) }),
    ax: Object.freeze(ax.map(parseAxElement)), axTruncated,
    logicalBounds: parseBounds(logicalBounds, "capture_failed"),
    focusGeneration, captureGeneration, frontmostApp, frontmostTitle, frontmostPid, frontmostWindowId,
  });
}

function parseAuthorization(auth: HostNativeAuthorization): HostNativeAuthorization {
  if (!auth || typeof auth !== "object") fail("invalid_approval");
  if (auth.mode === "direct_safe") return Object.freeze({ mode: "direct_safe" });
  if (auth.mode === "approved" && validToken(auth.approvalId) && isHex32(auth.actionDigest)) {
    return Object.freeze({ mode: "approved", approvalId: auth.approvalId, actionDigest: auth.actionDigest });
  }
  fail("invalid_approval");
}

function parseBridgeReply(value: unknown): Record<string, unknown> {
  if (!isPlainObject(value) || typeof value.ok !== "boolean") fail("native_unavailable");
  if (!value.ok) {
    fail(typeof value.code === "string" && /^[a-z][a-z0-9_]{0,63}$/.test(value.code) ? value.code : "native_unavailable");
  }
  return value;
}

export type HostNativeClientOptions = Readonly<{ timeoutMs?: number }>;

export function createHostNativeClient(options: HostNativeClientOptions = {}) {
  const timeoutMs = options.timeoutMs ?? HOST_NATIVE_TIMEOUT_MS;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 30_000) fail("bad_request");
  let binding: Readonly<{ boot: PrivateBootstrap; port: number }> | undefined;
  const lifetime = new AbortController();
  const unavailable = () => new HostNativeError("witness_unavailable");

  function bind(boot: PrivateBootstrap, port: number): "bound" | "conflict" | "bad_request" | "unavailable" {
    if (!validPort(port) || port === boot.port) return "bad_request";
    if (binding) return "conflict";
    if (lifetime.signal.aborted) return "unavailable";
    assertBootstrap(boot);
    binding = { boot, port };
    return "bound";
  }

  function close() { binding = undefined; lifetime.abort(unavailable()); }

  async function call(payload: Record<string, unknown>, run: AbortSignal): Promise<Record<string, unknown>> {
    run.throwIfAborted();
    if (!binding) throw unavailable();
    const { boot, port } = binding;
    const body = Buffer.from(JSON.stringify(payload), "utf8");
    if (body.length < 2 || body.length > HOST_NATIVE_MAX_REQUEST_BYTES) fail("bad_request");
    const start = performance.now();
    const timer = AbortSignal.timeout(timeoutMs);
    const signal = AbortSignal.any([run, lifetime.signal, timer]);
    const verifyLive = () => {
      if (run.aborted) run.throwIfAborted();
      if (timer.aborted || performance.now() - start >= timeoutMs) fail("deadline_exceeded");
      if (lifetime.signal.aborted) throw unavailable();
    };
    const nonce = randomBytes(32).toString("hex"), now = Date.now(), stamp = String(now);
    if (!Number.isSafeInteger(now) || now < 0) throw unavailable();
    const headers = {
      Host: `${product.host}:${port}`, "Content-Type": "application/json", "Content-Length": body.length,
      Authorization: "Pios-HMAC " + hostNativeProof(boot, "request", port, nonce, stamp, body),
      "X-Pios-Challenge": nonce, "X-Pios-Time": stamp, Connection: "close",
    };
    let parsed: unknown;
    try {
      parsed = await new Promise<unknown>((resolve, reject) => {
        const req = request({
          host: product.host, port, method: "POST", path: HOST_NATIVE_PATH,
          agent: false, maxHeaderSize: 4096, signal, headers,
        }, async reply => {
          try {
            const proof = singleHeader(reply, "x-pios-proof"), length = singleHeader(reply, "content-length");
            const size = Number(length);
            if (reply.statusCode !== 200 || singleHeader(reply, "content-type") !== "application/json" ||
              !isHex32(proof) || length !== String(size) || !Number.isInteger(size) ||
              size < 1 || size > HOST_NATIVE_MAX_RESPONSE_BYTES ||
              reply.headers["transfer-encoding"] || reply.headers["content-encoding"]) throw unavailable();
            const chunks: Buffer[] = [];
            let total = 0;
            for await (const chunk of reply) {
              verifyLive();
              if (!Buffer.isBuffer(chunk) || (total += chunk.length) > size) throw unavailable();
              chunks.push(chunk);
            }
            const data = Buffer.concat(chunks, total);
            if (!reply.complete || total !== size ||
              !equalProof(proof, hostNativeProof(boot, "response", port, nonce, stamp, data))) throw unavailable();
            verifyLive();
            resolve(JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(data)));
          } catch (error) { reply.destroy(); reject(error); }
        });
        req.once("error", reject);
        req.end(body);
      });
    } catch (error) {
      if (run.aborted) run.throwIfAborted();
      if (error instanceof HostNativeError) throw error;
      if (timer.aborted) fail("deadline_exceeded");
      throw unavailable();
    }
    return parseBridgeReply(parsed);
  }

  async function displays(signal: AbortSignal): Promise<readonly HostNativeDisplay[]> {
    const reply = await call({ op: "displays" }, signal);
    if (!Array.isArray(reply.displays) || reply.displays.length < 1 || reply.displays.length > 128) fail("display_unavailable");
    return Object.freeze(reply.displays.map(d => parseDisplay(d)));
  }

  async function capture(options: HostNativeCaptureOptions | undefined, signal: AbortSignal): Promise<HostNativeCaptureResult> {
    const payload: Record<string, unknown> = { op: "capture" };
    if (options?.displayId !== undefined) {
      if (!validUint32(options.displayId)) fail("bad_request");
      payload.displayId = options.displayId;
    }
    if (options?.maxEdge !== undefined) {
      if (!Number.isInteger(options.maxEdge) || options.maxEdge < 320 || options.maxEdge > 1920) fail("bad_request");
      payload.maxEdge = options.maxEdge;
    }
    if (options?.quality !== undefined) {
      if (typeof options.quality !== "number" || !Number.isFinite(options.quality) ||
        options.quality < 0.1 || options.quality > 0.95) fail("bad_request");
      payload.quality = options.quality;
    }
    return parseCapture(await call(payload, signal));
  }

  async function leaseAcquire(ownerId: string, ttlMs: number, signal: AbortSignal): Promise<HostNativeLease> {
    if (!validToken(ownerId) || !Number.isInteger(ttlMs) || ttlMs < 1 || ttlMs > MAX_TTL_MS) fail("bad_request");
    const reply = await call({ op: "lease_acquire", ownerId, ttlMs }, signal);
    if (!validToken(reply.leaseId) || reply.ownerId !== ownerId || reply.ttlMs !== ttlMs) fail("native_unavailable");
    return Object.freeze({ leaseId: reply.leaseId, ownerId: reply.ownerId, ttlMs: reply.ttlMs });
  }

  async function leaseRelease(leaseId: string, signal: AbortSignal): Promise<void> {
    if (!validToken(leaseId)) fail("bad_request");
    await call({ op: "lease_release", leaseId }, signal);
  }

  async function action(
    params: Readonly<{ leaseId: string; expectedGeneration: string; authorization: HostNativeAuthorization; action: HostNativeAction }>,
    signal: AbortSignal,
  ): Promise<HostNativeActionResult> {
    if (!validToken(params.leaseId) || !validToken(params.expectedGeneration)) fail("invalid_action");
    const authorization = parseAuthorization(params.authorization);
    const normalized = normalizeHostNativeAction(params.action);
    const reply = await call({
      op: "action", leaseId: params.leaseId, expectedGeneration: params.expectedGeneration, authorization, action: normalized,
    }, signal);
    if (reply.confirmed !== true) fail("dispatch_unconfirmed");
    const insertMethod = reply.insertMethod === "ax_selected_text" || reply.insertMethod === "cgevent_unicode" ||
      reply.insertMethod === "win32_unicode" || reply.insertMethod === "uia_value"
      ? reply.insertMethod : undefined;
    const appBundleId = typeof reply.appBundleId === "string" && reply.appBundleId.length > 0 ? reply.appBundleId : undefined;
    return Object.freeze({ confirmed: true as const, ...(insertMethod ? { insertMethod } : {}), ...(appBundleId ? { appBundleId } : {}) });
  }

  async function overlay(req: HostNativeOverlayRequest, signal: AbortSignal): Promise<void> {
    if (!OVERLAY_PHASES.has(req.phase)) fail("bad_request");
    if ((req.phase === "looking" || req.phase === "acting") && !validToken(req.leaseId)) fail("lease_expired");
    if (req.leaseId !== undefined && !validToken(req.leaseId)) fail("bad_request");
    if (req.text !== undefined && (typeof req.text !== "string" || req.text.length > 256)) fail("bad_request");
    await call({
      op: "overlay", phase: req.phase,
      ...(req.text !== undefined ? { text: req.text } : {}),
      ...(req.leaseId !== undefined ? { leaseId: req.leaseId } : {}),
    }, signal);
  }

  async function emergencyStopState(
    signal: AbortSignal,
    opts?: Readonly<{ stop?: boolean }>,
  ): Promise<HostNativeEmergencyStopState> {
    if (opts?.stop === false) fail("requires_local_resume");
    const reply = await call(opts?.stop === true ? { op: "emergency_stop_state", stop: true } : { op: "emergency_stop_state" }, signal);
    const { emergencyStop, humanTakeover, reason, humanIdleMs } = reply;
    if (typeof emergencyStop !== "boolean" || typeof humanTakeover !== "boolean" ||
      !(reason === null || (typeof reason === "string" && STOP_REASONS.has(reason as HostNativeStopReason))) ||
      !(humanIdleMs === null || (typeof humanIdleMs === "number" && Number.isFinite(humanIdleMs) && humanIdleMs >= 0))) {
      fail("native_unavailable");
    }
    return Object.freeze({ emergencyStop, humanTakeover, reason: reason as HostNativeStopReason | null, humanIdleMs });
  }

  return Object.freeze({
    bind, close, bound: () => Boolean(binding) && !lifetime.signal.aborted, signal: lifetime.signal,
    displays, capture, leaseAcquire, leaseRelease, action, overlay, emergencyStopState,
  });
}

export type HostNativeClient = ReturnType<typeof createHostNativeClient>;
