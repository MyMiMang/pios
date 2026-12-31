import type {
  Focus, FocusDisplay, HostExecutionBackend, HostInputLeaseGrant, HostNativeAction,
  HostNativeActionResult, HostNativeAuthorization, HostNativeCaptureOptions,
  HostNativeCaptureResult, HostNativeDisplay, HostNativeEmergencyStopState,
  HostNativeLease, HostNativeOverlayRequest, HostPlatform, InputAction, Screen,
} from "../../packages/contracts/src/host-execution.ts";
import {
  HostNativeError, normalizeHostNativeAction, type HostNativeClient,
} from "../../packages/platform/src/host-native-client.ts";
import { hostPlatform } from "../../packages/platform/src/host-witness.ts";
import { ToolError } from "../../packages/tools/src/core.ts";
import {
  quarantineHostInputLease, runUnderHostInputLease, withHostInputLease,
} from "../../packages/tools/src/host-backend.ts";
import { UnconfirmedHostTeardown } from "../../packages/tools/src/host-cua.ts";
import { HostGuardrailError } from "../../packages/tools/src/host-guardrail.ts";
import {
  isHardBlockedSensitiveText, isSensitiveUrl, MAC_APP_ALIASES, resolveMacAppAlias,
} from "./host-risk-policy.ts";

import { resolveHostAppAlias } from "./host-app-aliases.ts";
export { MAC_APP_ALIASES, resolveMacAppAlias };

const DEFAULT_YIELD_THRESHOLD_MS = 350;
const DEFAULT_LEASE_TTL_MS = 15_000;
const DEFAULT_MAX_EDGE = 1_280;
const DEFAULT_QUALITY = 0.75;
const DEFAULT_SCROLL_PIXELS_PER_STEP = 120;
const MAX_SCROLL_DELTA = 1_920;

export type NativeMacHostBackendOptions = Readonly<{
  client: HostNativeClient;
  platform?: HostPlatform;
  yieldThresholdMs?: number;
  defaultLeaseTtlMs?: number;
  defaultMaxEdge?: number;
  defaultQuality?: number;
  scrollPixelsPerStep?: number;
}>;

export interface NativeMacHostBackend extends HostExecutionBackend {
  readonly kind: "native_macos" | "native_windows";
  displays(signal: AbortSignal): Promise<readonly HostNativeDisplay[]>;
  acquireLease(ownerId: string, ttlMs: number, signal: AbortSignal): Promise<HostNativeLease>;
  releaseLease(leaseId: string, signal: AbortSignal): Promise<void>;
  capture(options: HostNativeCaptureOptions | undefined, signal: AbortSignal): Promise<HostNativeCaptureResult>;
  executeAction(
    params: Readonly<{
      leaseId: string;
      expectedGeneration: string;
      authorization: HostNativeAuthorization;
      action: HostNativeAction;
    }>,
    signal: AbortSignal,
  ): Promise<HostNativeActionResult>;
  setOverlay(request: HostNativeOverlayRequest, signal: AbortSignal): Promise<void>;
  emergencyStopState(signal: AbortSignal, options?: Readonly<{ stop?: true }>): Promise<HostNativeEmergencyStopState>;
  openApp(
    appNameOrBundleId: string,
    options: Readonly<{
      activateOnly?: boolean;
      expectedGeneration: string;
      authorization?: HostNativeAuthorization;
      lease?: HostInputLeaseGrant;
      leaseId?: string;
      ownerId?: string;
      ttlMs?: number;
    }>,
    signal: AbortSignal,
  ): Promise<HostNativeActionResult>;
  openUrl(url: string, opts: Omit<Parameters<NativeMacHostBackend["openApp"]>[1], "activateOnly">,
    signal: AbortSignal): Promise<HostNativeActionResult>;
  resolveApp(nameOrBundleId: string): string;
  toNativeAction(action: InputAction): HostNativeAction;
  resolveWireGeneration(action: HostNativeAction, expectedGeneration: string): string;
  lastCapture(): HostNativeCaptureResult | null;
}

function toFocusDisplay(d: HostNativeDisplay): FocusDisplay {
  return Object.freeze({
    id: String(d.displayId),
    width: Math.max(1, Math.round(d.logicalBounds.width)),
    height: Math.max(1, Math.round(d.logicalBounds.height)),
    scale: d.scale,
    x: d.logicalBounds.x,
    y: d.logicalBounds.y,
    isPrimary: d.isPrimary,
  });
}

export function validateSafeUrl(input: Readonly<{ kind: "open_url"; url: string }>) {
  let action: HostNativeAction;
  try { action = normalizeHostNativeAction(input); } catch { throw new ToolError("bad_request", "invalid_url"); }
  if (action.kind !== "open_url") throw new ToolError("bad_request", "invalid_url");
  if (isSensitiveUrl(input.url)) throw new HostGuardrailError("sensitive_window");
  return action;
}

function mapNativeError(error: unknown, lease?: HostInputLeaseGrant): never {
  if (error instanceof HostGuardrailError || error instanceof ToolError) throw error;
  if (error instanceof HostNativeError) {
    switch (error.code) {
      case "screen_locked": throw new HostGuardrailError("screen_locked");
      case "secure_input_active": throw new HostGuardrailError("secure_input");
      case "system_dialog_active": throw new HostGuardrailError("system_dialog_active");
      case "blocked_target_window": throw new HostGuardrailError("sensitive_window");
      case "focus_changed": throw new HostGuardrailError("focus_changed");
      case "human_takeover": throw new HostGuardrailError("human_takeover");
      case "lease_busy":
      case "lease_expired": throw new HostGuardrailError("lease_busy");
      case "witness_unavailable": throw new HostGuardrailError("witness_unavailable");
      case "unsupported_platform": throw new HostGuardrailError("unsupported_platform");
      case "dispatch_unconfirmed": {
        if (lease) quarantineHostInputLease(lease);
        throw new UnconfirmedHostTeardown();
      }
      case "bad_request":
      case "invalid_action":
      case "invalid_hotkey":
      case "invalid_approval":
        throw new ToolError("bad_request", error.code);
      case "display_unavailable":
      case "capture_failed":
      case "capture_unavailable":
      case "native_unavailable":
      case "deadline_exceeded":
      case "input_dispatch_failed":
      case "multiline_insert_failed":
        throw new ToolError("unavailable", error.code);
      default:
        throw new ToolError("denied", error.code);
    }
  }
  throw new HostGuardrailError("witness_unavailable");
}

function validateSafeAppTarget(raw: string, platform: HostPlatform): string {
  const trimmed = raw.normalize("NFKC").trim();
  if (!trimmed || trimmed.length > 255 || /[|/\\:\r\n\0]/.test(trimmed)) {
    throw new ToolError("bad_request", "invalid_action");
  }
  const resolved = resolveHostAppAlias(trimmed, platform);
  if (!resolved || resolved.length > 255 || /[|/\\:\r\n\0]/.test(resolved)) {
    throw new ToolError("bad_request", "invalid_action");
  }
  if (isHardBlockedSensitiveText(trimmed, resolved)) {
    throw new HostGuardrailError("sensitive_window");
  }
  return resolved;
}

function validateCaptureMetadata(result: HostNativeCaptureResult, expectedGeneration?: string): void {
  if (!result.focusGeneration.trim() || !result.captureGeneration.trim() ||
    result.frontmostPid === null || result.frontmostWindowId === null ||
    !result.frontmostApp.trim()) {
    throw new HostGuardrailError("witness_unavailable");
  }
  if (isHardBlockedSensitiveText(result.frontmostApp, result.frontmostTitle)) {
    throw new HostGuardrailError("sensitive_window");
  }
  if (expectedGeneration !== undefined && result.focusGeneration !== expectedGeneration) {
    throw new HostGuardrailError("focus_changed");
  }
}

/** Route-C macOS/Windows native visual + input backend backed by the Per-Boot HMAC `/v1/host-native` bridge. */
export function createNativeMacHostBackend(options: NativeMacHostBackendOptions): NativeMacHostBackend {
  const {
    client,
    platform = hostPlatform(),
    yieldThresholdMs = DEFAULT_YIELD_THRESHOLD_MS,
    defaultLeaseTtlMs = DEFAULT_LEASE_TTL_MS,
    defaultMaxEdge = DEFAULT_MAX_EDGE,
    defaultQuality = DEFAULT_QUALITY,
    scrollPixelsPerStep = DEFAULT_SCROLL_PIXELS_PER_STEP,
  } = options;

  const windows = platform === "win32", supported = windows || platform === "darwin";
  const id = windows ? "native-windows" : "native-macos";
  let inspected: Readonly<{ capture: HostNativeCaptureResult; sampledAt: number; layout: string }> | undefined;
  let cachedDisplays: readonly HostNativeDisplay[] = [];
  let cachedCapture: HostNativeCaptureResult | null = null;
  const captureByGeneration = new Map<string, HostNativeCaptureResult>();
  let shotIndex = 0;

  function ensureAvailable() {
    if (!supported) throw new HostGuardrailError("unsupported_platform");
    if (!client.bound() || client.signal.aborted) throw new HostGuardrailError("witness_unavailable");
  }

  function layoutKey(list: readonly HostNativeDisplay[]): string {
    return JSON.stringify(list.map(d => [d.displayId, d.isPrimary, d.logicalBounds, d.pixelWidth, d.pixelHeight, d.scale]));
  }

  function rememberCapture(result: HostNativeCaptureResult) {
    cachedCapture = result;
    if (result.displays?.length) cachedDisplays = result.displays;
    captureByGeneration.set(result.captureGeneration, result);
    if (captureByGeneration.size > 32) {
      const oldest = captureByGeneration.keys().next().value;
      if (oldest) captureByGeneration.delete(oldest);
    }
  }

  function resolveDisplayId(displayKey: string): number {
    if (!cachedDisplays.length) {
      if (cachedCapture && (displayKey === "primary" || String(cachedCapture.displayId) === displayKey)) {
        return cachedCapture.displayId;
      }
      throw new ToolError("unavailable", "display_unavailable");
    }
    if (displayKey === "primary") {
      const primary = cachedDisplays.find(d => d.isPrimary) ?? cachedDisplays[0]!;
      return primary.displayId;
    }
    const found = cachedDisplays.find(d => String(d.displayId) === displayKey);
    if (!found) throw new ToolError("unavailable", "display_unavailable");
    return found.displayId;
  }

  function toNativeAction(action: InputAction): HostNativeAction {
    switch (action.kind) {
      case "clipboard":
        // Strict zero-NSPasteboard boundary: clipboard writes are never permitted on NativeMacHostBackend.
        throw new HostGuardrailError("disallowed_tool");
      case "click":
      case "double_click":
      case "right_click": {
        const displayId = resolveDisplayId(action.display);
        return normalizeHostNativeAction({
          kind: action.kind,
          ...(action.coordSpace ? { coordSpace: action.coordSpace } : {}),
          displayId,
          x: action.x,
          y: action.y,
        });
      }
      case "drag": {
        const displayId = resolveDisplayId(action.display);
        return normalizeHostNativeAction({
          kind: "drag",
          ...(action.coordSpace ? { coordSpace: action.coordSpace } : {}),
          displayId,
          x: action.x,
          y: action.y,
          toX: action.toX,
          toY: action.toY,
        });
      }
      case "scroll": {
        const displayId = resolveDisplayId(action.display);
        const step = Math.min(MAX_SCROLL_DELTA, Math.max(1, Math.round(action.amount * scrollPixelsPerStep)));
        const deltaX = action.direction === "left" ? step : action.direction === "right" ? -step : 0;
        const deltaY = action.direction === "up" ? step : action.direction === "down" ? -step : 0;
        return normalizeHostNativeAction({
          kind: "scroll",
          ...(action.coordSpace ? { coordSpace: action.coordSpace } : {}),
          displayId,
          x: action.x,
          y: action.y,
          deltaX,
          deltaY,
        });
      }
      case "type":
        return normalizeHostNativeAction({ kind: "type", text: action.text });
      case "hotkey":
        return normalizeHostNativeAction({ kind: "hotkey", keys: action.keys });
      default: {
        const unused: never = action;
        void unused;
        throw new HostGuardrailError("disallowed_tool");
      }
    }
  }

  function resolveWireGeneration(action: HostNativeAction, expectedGeneration: string): string {
    if (!("coordSpace" in action) || action.coordSpace !== "image") {
      const direct = captureByGeneration.get(expectedGeneration);
      return direct ? direct.focusGeneration : expectedGeneration;
    }
    const direct = captureByGeneration.get(expectedGeneration);
    if (direct) {
      if (action.displayId !== undefined && direct.displayId !== action.displayId) {
        throw new HostGuardrailError("focus_changed");
      }
      return direct.captureGeneration;
    }
    if (cachedCapture && cachedCapture.focusGeneration === expectedGeneration &&
      (action.displayId === undefined || cachedCapture.displayId === action.displayId)) {
      return cachedCapture.captureGeneration;
    }
    throw new HostGuardrailError("focus_changed");
  }

  async function runUnderLease<T>(
    ownerId: string,
    lease: HostInputLeaseGrant | undefined,
    work: (grant: HostInputLeaseGrant) => Promise<T>,
  ): Promise<T> {
    const wrapped = (grant: HostInputLeaseGrant) => runUnderHostInputLease(grant, () => work(grant));
    return lease ? wrapped(lease) : withHostInputLease(ownerId, wrapped);
  }

  async function readDisplays(signal: AbortSignal): Promise<readonly HostNativeDisplay[]> {
    ensureAvailable();
    try {
      return await client.displays(signal);
    } catch (error) {
      signal.throwIfAborted();
      mapNativeError(error);
    }
  }

  async function displays(signal: AbortSignal): Promise<readonly HostNativeDisplay[]> {
    return cachedDisplays = await readDisplays(signal);
  }

  async function acquireLease(ownerId: string, ttlMs: number, signal: AbortSignal): Promise<HostNativeLease> {
    ensureAvailable();
    try {
      return await client.leaseAcquire(ownerId, ttlMs, signal);
    } catch (error) {
      signal.throwIfAborted();
      mapNativeError(error);
    }
  }

  async function releaseLease(leaseId: string, signal: AbortSignal): Promise<void> {
    ensureAvailable();
    try {
      await client.leaseRelease(leaseId, signal);
    } catch (error) {
      signal.throwIfAborted();
      mapNativeError(error);
    }
  }

  async function sampleCapture(
    opts: HostNativeCaptureOptions | undefined,
    signal: AbortSignal,
    expectedGeneration?: string,
  ): Promise<HostNativeCaptureResult> {
    ensureAvailable();
    try {
      const result = await client.capture(opts, signal);
      validateCaptureMetadata(result, expectedGeneration);
      return result;
    } catch (error) {
      signal.throwIfAborted();
      mapNativeError(error);
    }
  }

  async function capture(opts: HostNativeCaptureOptions | undefined, signal: AbortSignal, expectedGeneration?: string) {
    const result = await sampleCapture(opts, signal, expectedGeneration);
    rememberCapture(result);
    return result;
  }

  async function executeAction(
    params: Readonly<{
      leaseId: string;
      expectedGeneration: string;
      authorization: HostNativeAuthorization;
      action: HostNativeAction;
    }>,
    signal: AbortSignal, grant?: HostInputLeaseGrant,
  ): Promise<HostNativeActionResult> {
    ensureAvailable();
    let action = params.action;
    if (action.kind === "open_url") action = validateSafeUrl(action);
    if (action.kind === "open_app" || action.kind === "activate_app") {
      action = Object.freeze({ kind: action.kind, appNameOrBundleId: validateSafeAppTarget(action.appNameOrBundleId, platform) });
    }
    try {
      return await client.action({ ...params, action }, signal);
    } catch (error) {
      signal.throwIfAborted();
      mapNativeError(error, grant);
    }
  }

  async function setOverlay(req: HostNativeOverlayRequest, signal: AbortSignal): Promise<void> {
    ensureAvailable();
    try {
      await client.overlay(req, signal);
    } catch (error) {
      signal.throwIfAborted();
      mapNativeError(error);
    }
  }

  async function emergencyStopState(
    signal: AbortSignal,
    opts?: Readonly<{ stop?: true }>,
  ): Promise<HostNativeEmergencyStopState> {
    ensureAvailable();
    try {
      return await client.emergencyStopState(signal, opts);
    } catch (error) {
      signal.throwIfAborted();
      mapNativeError(error);
    }
  }

  async function checkIdle(signal: AbortSignal): Promise<void> {
    const state = await emergencyStopState(signal);
    if (state.emergencyStop) throw new ToolError("denied", "emergency_stopped");
    if (state.humanIdleMs === null) throw new HostGuardrailError("witness_unavailable");
    if (state.humanTakeover || state.humanIdleMs < yieldThresholdMs) throw new HostGuardrailError("human_takeover");
  }

  const openApp: NativeMacHostBackend["openApp"] = async (name, opts, signal) => {
    ensureAvailable();
    return openTarget({ kind: opts.activateOnly ? "activate_app" : "open_app",
      appNameOrBundleId: validateSafeAppTarget(name, platform) }, opts, signal);
  };
  const openUrl: NativeMacHostBackend["openUrl"] = async (url, opts, signal) => {
    ensureAvailable();
    return openTarget(validateSafeUrl({ kind: "open_url", url }), opts, signal);
  };
  async function openTarget(action: HostNativeAction, opts: Parameters<typeof openUrl>[1], signal: AbortSignal) {
    const authorization: HostNativeAuthorization = opts.authorization ?? { mode: "direct_safe" };
    if (opts.leaseId) {
      return executeAction({
        leaseId: opts.leaseId,
        expectedGeneration: opts.expectedGeneration,
        authorization,
        action,
      }, signal);
    }
    const ownerId = opts.ownerId ?? id;
    const ttlMs = opts.ttlMs ?? defaultLeaseTtlMs;
    return runUnderLease(ownerId, opts.lease, async grant => {
      let nativeLease: HostNativeLease | undefined;
      try {
        nativeLease = await client.leaseAcquire(ownerId, ttlMs, signal);
        return await executeAction({
          leaseId: nativeLease.leaseId,
          expectedGeneration: opts.expectedGeneration,
          authorization,
          action,
        }, signal, grant);
      } catch (error) {
        signal.throwIfAborted();
        mapNativeError(error, grant);
      } finally {
        if (nativeLease) {
          try { await client.leaseRelease(nativeLease.leaseId, AbortSignal.timeout(1_500)); } catch { /* expire on TTL */ }
        }
      }
    });
  }

  const backend: NativeMacHostBackend = Object.freeze({
    id,
    kind: windows ? "native_windows" as const : "native_macos" as const,
    version: "1.0.0",
    supportedPlatforms: Object.freeze(["darwin", "win32"] as const),
    available: () => supported && client.bound() && !client.signal.aborted,
    async refresh(signal: AbortSignal, recheck: boolean) {
      ensureAvailable();
      const previous = recheck ? inspected : undefined;
      if (recheck && !previous) throw new HostGuardrailError("witness_unavailable");
      // Use native evidence throughout; the legacy AX witness rejects visual-only windows.
      await checkIdle(signal);
      const list = await readDisplays(signal);
      const layout = layoutKey(list);
      if (previous && previous.layout !== layout) throw new HostGuardrailError("focus_changed");
      const sampled = await sampleCapture(undefined, signal, previous?.capture.focusGeneration);
      if (sampled.displays?.length && layoutKey(sampled.displays) !== layout) throw new HostGuardrailError("focus_changed");
      if (previous && (sampled.frontmostPid !== previous.capture.frontmostPid ||
        sampled.frontmostWindowId !== previous.capture.frontmostWindowId || sampled.frontmostApp !== previous.capture.frontmostApp ||
        sampled.frontmostTitle !== previous.capture.frontmostTitle)) throw new HostGuardrailError("focus_changed");
      inspected = { capture: sampled, sampledAt: Date.now(), layout };
      rememberCapture(sampled);
      if (!sampled.displays?.length) cachedDisplays = list;
    },
    inspect(): Focus {
      ensureAvailable();
      const age = inspected ? Date.now() - inspected.sampledAt : Infinity;
      if (!inspected || age < -50 || age > 1500 || !cachedDisplays.length) {
        throw new HostGuardrailError("witness_unavailable");
      }
      const checked = inspected.capture;
      return Object.freeze({
        locked: false,
        secureInput: false,
        sensitive: false,
        application: checked.frontmostApp,
        title: checked.frontmostTitle,
        generation: checked.focusGeneration,
        displays: Object.freeze(cachedDisplays.map(toFocusDisplay)),
      });
    },
    validate(action: InputAction) {
      toNativeAction(action);
    },
    async screen(expectedGeneration: string, signal: AbortSignal, lease?: HostInputLeaseGrant): Promise<Screen> {
      ensureAvailable();
      return runUnderLease(id, lease, async () => {
        await checkIdle(signal);
        const result = await capture({ maxEdge: defaultMaxEdge, quality: defaultQuality }, signal, expectedGeneration);
        const elements = Object.freeze(result.ax.map(el => Object.freeze({
          role: el.role,
          label: el.title,
          frame: Object.freeze({ x: el.x, y: el.y, width: el.width, height: el.height }),
        })));
        return Object.freeze({
          generation: result.focusGeneration,
          index: ++shotIndex,
          display: String(result.displayId),
          elements,
          image: Object.freeze({
            mimeType: result.mimeType,
            base64: result.imageBase64,
            width: result.width,
            height: result.height,
          }),
          logicalBounds: result.logicalBounds,
          captureGeneration: result.captureGeneration,
          axTruncated: result.axTruncated,
          scale: result.scale,
        });
      });
    },
    async input(
      action: InputAction,
      expectedGeneration: string,
      signal: AbortSignal,
      lease?: HostInputLeaseGrant,
      authorization: HostNativeAuthorization = { mode: "direct_safe" },
    ): Promise<{ confirmed: true }> {
      ensureAvailable();
      if (action.kind === "clipboard") throw new HostGuardrailError("disallowed_tool");
      const nativeAction = toNativeAction(action);
      const wireGeneration = resolveWireGeneration(nativeAction, expectedGeneration);
      return runUnderLease(id, lease, async grant => {
        await checkIdle(signal);
        // The native action checks the live Quartz generation (or the bound image frame) and safety again.
        let nativeLease: HostNativeLease | undefined;
        try {
          nativeLease = await client.leaseAcquire(grant.ownerId, defaultLeaseTtlMs, signal);
          const result = await client.action({
            leaseId: nativeLease.leaseId,
            expectedGeneration: wireGeneration,
            authorization,
            action: nativeAction,
          }, signal);
          return { confirmed: result.confirmed };
        } catch (error) {
          signal.throwIfAborted();
          mapNativeError(error, grant);
        } finally {
          if (nativeLease) {
            try { await client.leaseRelease(nativeLease.leaseId, AbortSignal.timeout(1_500)); } catch { /* expire on TTL */ }
          }
        }
      });
    },
    displays,
    acquireLease,
    releaseLease,
    capture,
    executeAction,
    setOverlay,
    emergencyStopState,
    openApp, openUrl,
    resolveApp: (name: string) => resolveHostAppAlias(name, platform),
    toNativeAction,
    resolveWireGeneration,
    lastCapture: () => cachedCapture,
  });

  return backend;
}

export type NativeHostBackend = NativeMacHostBackend;
export const createNativeHostBackend = createNativeMacHostBackend;
