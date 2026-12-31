import { randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type {
  HostNativeAction, HostNativeActionResult, HostNativeAxElement, HostNativeCaptureResult,
  HostNativeEmergencyStopState, HostNativeLease, HostNativeOverlayRequest, InputAction, Run,
} from "../../packages/contracts/src/index.ts";
import { computeHostNativeActionDigest, mapHostNativePoint } from "../../packages/platform/src/index.ts";
import type { Obj, ToolReply } from "../../packages/runtime/src/index.ts";
import {
  checkFocus, inputSummary, parseInput, summarizeScreen, UnconfirmedHostTeardown, type CuaDriver,
} from "../../packages/tools/src/host-cua.ts";
import { ToolError } from "../../packages/tools/src/core.ts";
import { adaptCuaDriverToBackend, quarantineHostInputLease, withHostInputLease } from "../../packages/tools/src/host-backend.ts";
import { HostGuardrailError } from "../../packages/tools/src/host-guardrail.ts";
import { summarizeArgs } from "./chat-tools-format.ts";
import type { ChatApprovals } from "./chat-approvals.ts";
import { guardedHostApp, hostErrorGuide, type HostAppGuard } from "./host-app-tools.ts";
import { validateSafeUrl, type NativeMacHostBackend } from "./host-native-backend.ts";
import type { HostScreenHistory } from "./host-screen-history.ts";
import {
  classifyHostRisk, isHardBlockedSensitiveText, type HostRiskAction, type HostRiskDecision,
} from "./host-risk-policy.ts";
import { HostActionUnconfirmed, type HostApproval } from "./host-witness-bridge.ts";

const NATIVE_LEASE_TTL_MS = 15_000;
const APP_NAME_RE = /^[\p{L}\p{N}][\p{L}\p{M}\p{N} ._+&()’-]{0,119}$/u;

export type GuardedHostOverlay = (request: HostNativeOverlayRequest) => Promise<void> | void;
export type GuardedHostCall = Readonly<{ name: "pi.host.screen" | "pi.host.input" | "pi.host.app"; args: Obj }>;
export type GuardedHostContext = Readonly<{
  run: Run;
  signal: AbortSignal;
  enabled(): boolean;
  assertLive(): void;
  approvals?: ChatApprovals;
  driver?: CuaDriver | undefined;
  nativeBackend?: NativeMacHostBackend | undefined;
  hostGuard?: HostAppGuard | undefined;
  legacyHostFixture?: boolean;
  source?: "fast" | "agent";
  expectedGeneration?: string;
  userIntent?: string;
  onOverlay?: GuardedHostOverlay;
  screenHistory?: HostScreenHistory;
  authorize?: (options?: Readonly<{ forceConfirm?: boolean }>) => Promise<HostApproval | false>;
  begin?: () => void;
}>;

function throwHardBlock(decision: HostRiskDecision): never {
  switch (decision.reason) {
    case "screen_locked": throw new HostGuardrailError("screen_locked");
    case "secure_input": throw new HostGuardrailError("secure_input");
    case "human_takeover": throw new HostGuardrailError("human_takeover");
    case "sensitive_window":
    case "sensitive_app": throw new HostGuardrailError("sensitive_window");
    case "clipboard_disallowed": throw new HostGuardrailError("disallowed_tool");
    case "emergency_stopped": throw new ToolError("denied", "emergency_stopped");
    case "blocked_hotkey": throw new ToolError("denied", "blocked_hotkey");
    default: throw new HostGuardrailError("disallowed_tool");
  }
}

function pointInElement(el: HostNativeAxElement, x: number, y: number): boolean {
  return x >= el.x && y >= el.y && x < el.x + el.width && y < el.y + el.height;
}

function overlappingAxElements(action: HostRiskAction, capture: HostNativeCaptureResult): HostNativeAxElement[] {
  if (action.kind === "hotkey" || action.kind === "type") return capture.ax.filter(el => el.focused);
  if (action.kind !== "click" && action.kind !== "double_click" && action.kind !== "right_click" &&
    action.kind !== "drag" && action.kind !== "scroll") {
    return [];
  }
  const toLogical = (x: number, y: number): readonly [number, number] | null => {
    if ("coordSpace" in action && action.coordSpace === "image") {
      return mapHostNativePoint(capture.logicalBounds, [capture.width, capture.height], [x, y], "logical");
    }
    return [x, y];
  };
  const points: (readonly [number, number])[] = [];
  const start = toLogical(action.x, action.y);
  if (start) points.push(start);
  if (action.kind === "drag") {
    const end = toLogical(action.toX, action.toY);
    if (end) points.push(end);
  }
  if (!points.length) return [];
  return capture.ax.filter(el => points.some(([px, py]) => pointInElement(el, px, py)));
}

function classifyWithCapture(
  action: HostRiskAction,
  capture: HostNativeCaptureResult,
  stopState: HostNativeEmergencyStopState,
  userIntent?: string,
): HostRiskDecision {
  const baseCtx = {
    frontmostApp: capture.frontmostApp,
    frontmostTitle: capture.frontmostTitle,
    ...(userIntent !== undefined ? { userIntent } : {}),
    emergencyStop: stopState.emergencyStop,
    humanTakeover: stopState.humanTakeover,
  };
  const hits = overlappingAxElements(action, capture);
  if (!hits.length) return classifyHostRisk({ action, context: baseCtx });
  let chosen: HostRiskDecision | undefined;
  for (const hit of hits) {
    const verdict = classifyHostRisk({
      action,
      context: { ...baseCtx, targetRole: hit.role, targetLabel: hit.title },
    });
    if (verdict.tier === "hard_block") return verdict;
    if (verdict.tier === "force_confirm") chosen = verdict;
    else if (!chosen) chosen = verdict;
  }
  return chosen ?? classifyHostRisk({ action, context: baseCtx });
}

function assertNotDrifted(
  baseline: HostNativeCaptureResult,
  recheck: HostNativeCaptureResult,
  nativeAction: HostNativeAction,
): void {
  const imageShifted = "coordSpace" in nativeAction && nativeAction.coordSpace === "image" &&
    (recheck.displayId !== baseline.displayId || recheck.width !== baseline.width || recheck.height !== baseline.height);
  const drifted = imageShifted ||
    recheck.frontmostApp !== baseline.frontmostApp ||
    recheck.frontmostTitle !== baseline.frontmostTitle ||
    recheck.focusGeneration !== baseline.focusGeneration ||
    recheck.frontmostWindowId !== baseline.frontmostWindowId || recheck.frontmostPid !== baseline.frontmostPid;
  if (drifted) throw new HostGuardrailError("focus_changed");
}

function assertEmergencyClear(stopState: HostNativeEmergencyStopState): void {
  if (stopState.emergencyStop) throw new ToolError("denied", "emergency_stopped");
  if (stopState.humanTakeover) throw new HostGuardrailError("human_takeover");
}

const APPROVAL_IDLE_MS = 380;

async function waitForApprovalIdle(backend: NativeMacHostBackend, signal: AbortSignal): Promise<HostNativeEmergencyStopState> {
  const deadline = AbortSignal.timeout(500);
  const active = AbortSignal.any([signal, deadline]);
  try {
    while (true) {
      const state = await backend.emergencyStopState(active);
      active.throwIfAborted();
      assertEmergencyClear(state);
      if (state.humanIdleMs === null) throw new HostGuardrailError("witness_unavailable");
      if (state.humanIdleMs >= APPROVAL_IDLE_MS) return state;
      await delay(APPROVAL_IDLE_MS - state.humanIdleMs, undefined, { signal: active });
    }
  } catch (error) {
    signal.throwIfAborted();
    if (deadline.aborted) throw new HostGuardrailError("human_takeover");
    throw error;
  }
}

function isPiosForeground(capture: HostNativeCaptureResult): boolean {
  const app = capture.frontmostApp.normalize("NFKC").trim().toLowerCase().replace(/\.app$/u, "");
  return (process.ppid > 1 && capture.frontmostPid === process.ppid) || app === "pios" || app === "pios-desktop";
}

async function captureAfterApproval(backend: NativeMacHostBackend, lease: HostNativeLease,
  baseline: HostNativeCaptureResult, signal: AbortSignal, live: () => void): Promise<HostNativeCaptureResult> {
  const opts = { displayId: baseline.displayId };
  const recheck = await backend.capture(opts, signal);
  if (!isPiosForeground(recheck) || isPiosForeground(baseline) || baseline.frontmostPid === null ||
    isHardBlockedSensitiveText(baseline.frontmostApp, baseline.frontmostTitle)) return recheck;

  // Only our own confirmation window can yield focus back; never switch away from another app.
  live();
  await backend.executeAction({
    leaseId: lease.leaseId, expectedGeneration: recheck.focusGeneration, authorization: { mode: "direct_safe" },
    action: { kind: "activate_app", appNameOrBundleId: baseline.frontmostApp },
  }, signal);
  const deadline = AbortSignal.timeout(700);
  const active = AbortSignal.any([signal, deadline]);
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      await delay(50, undefined, { signal: active });
      live();
      const current = await backend.capture(opts, active);
      active.throwIfAborted();
      if (current.frontmostPid === baseline.frontmostPid || !isPiosForeground(current)) return current;
    }
  } catch (error) {
    signal.throwIfAborted();
    if (!deadline.aborted) throw error;
  }
  throw new HostGuardrailError("focus_changed");
}

function parseNativeAppArgs(args: Obj): Readonly<{ action: "open" | "activate"; appName: string }> {
  const keys = Object.keys(args);
  if (keys.some(k => k !== "action" && k !== "appName")) throw new ToolError("bad_request", "invalid_app_action");
  const action = args.action;
  if (action !== "open" && action !== "activate") throw new ToolError("bad_request", "invalid_app_action");
  const rawName = typeof args.appName === "string" ? args.appName.normalize("NFKC").trim() : "";
  if (!rawName || !APP_NAME_RE.test(rawName)) throw new ToolError("bad_request", "invalid_app_name");
  return { action, appName: rawName };
}

function clampOverlayText(text: string): string {
  return [...text.replace(/[\r\n\p{Cc}]+/gu, " ").trim()].slice(0, 40).join("");
}

export async function executeGuardedHost({ name, args }: GuardedHostCall, ctx: GuardedHostContext): Promise<ToolReply> {
  const { run, signal, enabled, approvals, driver, nativeBackend, hostGuard, source, expectedGeneration, authorize, begin } = ctx;
  const bounded = source === "fast", legacyHostFixture = ctx.legacyHostFixture && !source;
  const live = () => {
    signal.throwIfAborted();
    ctx.assertLive();
    if (!enabled()) throw new HostGuardrailError("permission_missing");
  };
  if (source === "agent" && (!begin || (name !== "pi.host.screen" && args.action !== "list" && !authorize))) {
    throw new HostGuardrailError("permission_missing");
  }
  if (bounded && (args.action === "list" || args.action === "clipboard_read" || args.kind === "clipboard" ||
    (name !== "pi.host.screen" && !expectedGeneration))) {
    throw new HostGuardrailError("disallowed_tool");
  }
  if (!enabled()) return { value: { ok: false, denied: true, reason: "host_disabled" } };
  const archive = (save: (history: HostScreenHistory) => void) => {
    try { if (ctx.screenHistory && enabled()) save(ctx.screenHistory); } catch { /* history cannot change a confirmed outcome */ }
  };
  const recordInput = (action: InputAction, app?: string, title?: string) => archive(history => history.recordAction({
    app, title, op: action.kind, summary: "text" in action ? `${action.kind}(${[...action.text].length}chars)` : inputSummary(action),
  }));

  const pushOverlay = async (req: HostNativeOverlayRequest) => {
    if (!ctx.onOverlay) return;
    try {
      await ctx.onOverlay(req.text !== undefined ? { ...req, text: clampOverlayText(req.text) } : req);
    } catch { /* overlay failures must never block host execution */ }
  };

  type ApprovalOutcome = HostApproval | false | "expired";
  const requestApproval = async (forceConfirm: boolean): Promise<ApprovalOutcome> => {
    if (authorize) {
      const decision = await authorize({ forceConfirm });
      if (!decision) return false;
      if (forceConfirm && (!decision.manual || !decision.id)) return false;
      return decision;
    }
    if (!approvals) throw new HostGuardrailError("permission_missing");
    const approvalSignal = bounded ? AbortSignal.any([signal, AbortSignal.timeout(90_000)]) : signal;
    const details = summarizeArgs(name, args);
    const receipt = await approvals.gate({ run, tool: name, ...details, signal: approvalSignal, forceConfirm });
    if (bounded && approvalSignal.aborted && !signal.aborted) return "expired";
    if (!receipt.approved) return receipt.card?.state === "expired" ? "expired" : false;
    if (forceConfirm) {
      return receipt.card && !receipt.auto
        ? { manual: true, id: receipt.card.id, expiresAt: receipt.card.expiresAt }
        : false;
    }
    if (receipt.auto) return { manual: false };
    return receipt.card ? { manual: true, id: receipt.card.id, expiresAt: receipt.card.expiresAt } : false;
  };

  const approveForLegacy = async (options?: Readonly<{ forceConfirm?: boolean }>): Promise<HostApproval | false> => {
    const res = await requestApproval(Boolean(options?.forceConfirm));
    return res === "expired" ? false : res;
  };

  const useNative = Boolean(nativeBackend?.available?.());

  const dispatchNativeAction = async (
    backend: NativeMacHostBackend,
    riskAction: HostRiskAction,
    nativeAction: HostNativeAction,
    baseline: HostNativeCaptureResult,
    risk: HostRiskDecision,
    overlayText: string,
    formatResult: (res: HostNativeActionResult) => ToolReply,
  ): Promise<ToolReply> => {
    if (risk.tier === "hard_block") throwHardBlock(risk);
    const forceConfirm = risk.tier === "force_confirm";
    let approval: HostApproval | undefined;
    if (forceConfirm || !bounded) {
      if (forceConfirm) await pushOverlay({ phase: "awaiting_approval", text: "请确认高危操作" });
      const outcome = await requestApproval(forceConfirm);
      if (outcome === "expired") return { value: { ok: false, denied: true, reason: "approval_expired" } };
      if (!outcome) return { value: { ok: false, denied: true, reason: "owner_denied" } };
      if (forceConfirm && (!outcome.manual || !outcome.id)) {
        return { value: { ok: false, denied: true, reason: "owner_denied" } };
      }
      approval = outcome;
    }
    const assertApprovalFresh = () => {
      if (approval?.expiresAt !== undefined && Date.now() >= approval.expiresAt) {
        throw new HostGuardrailError("witness_unavailable");
      }
    };
    assertApprovalFresh();
    const manual = forceConfirm || approval?.manual;

    return withHostInputLease(run.id, async grant => {
      live();
      const stopState = manual ? await waitForApprovalIdle(backend, signal) : await backend.emergencyStopState(signal);
      assertEmergencyClear(stopState);
      live();
      assertApprovalFresh();
      let nativeLease: HostNativeLease | undefined;
      const callId = randomBytes(16).toString("hex");
      let frameStarted = false;
      try {
        nativeLease = await backend.acquireLease(run.id, NATIVE_LEASE_TTL_MS, signal);
        let wireGeneration: string;
        if (manual) {
          const recheck = await captureAfterApproval(backend, nativeLease, baseline, signal, () => {
            live(); assertApprovalFresh();
          });
          assertNotDrifted(baseline, recheck, nativeAction);
          const currentStop = await backend.emergencyStopState(signal);
          const recheckRisk = classifyWithCapture(riskAction, recheck, currentStop, ctx.userIntent);
          if (recheckRisk.tier === "hard_block") throwHardBlock(recheckRisk);
          wireGeneration = "coordSpace" in nativeAction && nativeAction.coordSpace === "image"
            ? recheck.captureGeneration
            : recheck.focusGeneration;
        } else {
          wireGeneration = backend.resolveWireGeneration(nativeAction, expectedGeneration ?? baseline.focusGeneration);
        }
        const authorization = forceConfirm
          ? {
            mode: "approved" as const,
            approvalId: approval!.id!,
            actionDigest: computeHostNativeActionDigest(nativeAction, wireGeneration),
          }
          : { mode: "direct_safe" as const };
        await pushOverlay({ phase: "acting", leaseId: nativeLease.leaseId, text: overlayText });
        live();
        assertApprovalFresh();
        hostGuard?.onFrame?.(run, callId, "started");
        frameStarted = true;
        begin?.();
        const result = await backend.executeAction({
          leaseId: nativeLease.leaseId,
          expectedGeneration: wireGeneration,
          authorization,
          action: nativeAction,
        }, signal);
        return formatResult(result);
      } catch (error) {
        if (error instanceof UnconfirmedHostTeardown) {
          quarantineHostInputLease(grant);
          throw new HostActionUnconfirmed("witness_unavailable");
        }
        throw error;
      } finally {
        if (frameStarted) hostGuard?.onFrame?.(run, callId, "ended");
        if (nativeLease) {
          try { await backend.releaseLease(nativeLease.leaseId, AbortSignal.timeout(1_500)); }
          catch { /* lease expires on TTL */ }
        }
      }
    });
  };

  let release: (() => void) | undefined;
  try {
    live();
    if (useNative && nativeBackend) {
      if (name === "pi.host.screen") {
        return await withHostInputLease(run.id, async () => {
          live();
          const stopState = await nativeBackend.emergencyStopState(signal);
          assertEmergencyClear(stopState);
          let nativeLease: HostNativeLease | undefined;
          let released = false;
          try {
            if (ctx.onOverlay) {
              nativeLease = await nativeBackend.acquireLease(run.id, NATIVE_LEASE_TTL_MS, signal);
              await pushOverlay({ phase: "looking", leaseId: nativeLease.leaseId, text: "正在查看屏幕" });
            }
            const captured = await nativeBackend.capture(undefined, signal);
            live();
            if (nativeLease) {
              try { await nativeBackend.releaseLease(nativeLease.leaseId, AbortSignal.timeout(1_500)); released = true; }
              catch {
                signal.throwIfAborted();
                assertEmergencyClear(await nativeBackend.emergencyStopState(signal));
              }
              live();
            }
            begin?.();
            const image = { mediaType: captured.mimeType, base64: captured.imageBase64, width: captured.width, height: captured.height };
            archive(history => history.recordScreen({ app: captured.frontmostApp, title: captured.frontmostTitle,
              display: String(captured.displayId), image, captureGeneration: captured.captureGeneration }));
            const safeElements = captured.ax
              .filter(el => !isHardBlockedSensitiveText(el.role, el.title) &&
                !/secure\s*text/i.test(el.role.normalize("NFKC")))
              .map(el => ({
                role: el.role,
                label: el.title,
                enabled: true, ...(el.focused ? { focused: true } : {}),
                frame: { x: el.x, y: el.y, width: el.width, height: el.height },
              }));
            return {
              value: {
                application: captured.frontmostApp,
                title: captured.frontmostTitle,
                display: String(captured.displayId),
                isPrimary: captured.displays?.find(d => d.displayId === captured.displayId)?.isPrimary ??
                  (captured.logicalBounds.x === 0 && captured.logicalBounds.y === 0),
                generation: captured.focusGeneration,
                captureGeneration: captured.captureGeneration,
                scale: captured.scale,
                logicalBounds: captured.logicalBounds,
                imageSize: { width: captured.width, height: captured.height },
                image,
                axTruncated: captured.axTruncated,
                elements: safeElements,
              },
            };
          } finally {
            if (nativeLease && !released) {
              try { await nativeBackend.releaseLease(nativeLease.leaseId, AbortSignal.timeout(1_500)); }
              catch { /* lease expires on TTL */ }
            }
          }
        });
      }

      if (name === "pi.host.app" && (args.action === "open" || args.action === "activate" || args.action === "open_url")) {
        if (args.action === "open_url" && (typeof args.url !== "string" || Object.keys(args).some(k => k !== "action" && k !== "url")))
          throw new ToolError("bad_request", "invalid_url");
        const parsed = args.action === "open_url" && typeof args.url === "string"
          ? validateSafeUrl({ kind: "open_url", url: args.url }) : parseNativeAppArgs(args);
        const stopState = await nativeBackend.emergencyStopState(signal);
        assertEmergencyClear(stopState);
        const cached = nativeBackend.lastCapture();
        const baseline = expectedGeneration !== undefined && cached &&
          (cached.focusGeneration === expectedGeneration || cached.captureGeneration === expectedGeneration)
          ? cached
          : await nativeBackend.capture(undefined, signal);
        if (expectedGeneration !== undefined &&
          baseline.focusGeneration !== expectedGeneration && baseline.captureGeneration !== expectedGeneration) {
          throw new HostGuardrailError("focus_changed");
        }
        if ("url" in parsed) {
          const risk = classifyWithCapture(parsed, baseline, stopState, ctx.userIntent);
          const summary = `打开网页 ${new URL(parsed.url).hostname}`;
          return await dispatchNativeAction(nativeBackend, parsed, parsed, baseline, risk, summary, res => {
            if (res.confirmed) archive(history => history.recordAction({ op: parsed.kind, summary }));
            return { value: { ok: true } };
          });
        }
        const kind = parsed.action === "activate" ? "activate_app" as const : "open_app" as const;
        const riskAction: HostRiskAction = { kind, appNameOrBundleId: parsed.appName };
        const risk = classifyWithCapture(riskAction, baseline, stopState, ctx.userIntent);
        const resolved = nativeBackend.resolveApp(parsed.appName);
        const nativeAction: HostNativeAction = { kind, appNameOrBundleId: resolved };
        const overlayText = `${parsed.action === "activate" ? "切换" : "打开"} ${parsed.appName}`;
        return await dispatchNativeAction(nativeBackend, riskAction, nativeAction, baseline, risk, overlayText, res => {
          if (res.confirmed && !isHardBlockedSensitiveText(baseline.frontmostApp, baseline.frontmostTitle))
            archive(history => history.recordAction({ app: parsed.appName, op: kind, summary: overlayText }));
          return { value: { ok: true, appName: parsed.appName, ...(res.appBundleId ? { appBundleId: res.appBundleId } : {}) } };
        });
      }

      if (name === "pi.host.input") {
        const explicitDisplay = args.display !== undefined;
        const parsed = parseInput(args, { allowScroll: true, allowClipboard: source !== "fast" });
        if (parsed.kind === "clipboard") throw new HostGuardrailError("disallowed_tool");
        const stopState = await nativeBackend.emergencyStopState(signal);
        assertEmergencyClear(stopState);
        const cached = nativeBackend.lastCapture();
        const baseline = expectedGeneration !== undefined && cached &&
          (cached.focusGeneration === expectedGeneration || cached.captureGeneration === expectedGeneration)
          ? cached
          : await nativeBackend.capture(undefined, signal);
        if (expectedGeneration !== undefined &&
          baseline.focusGeneration !== expectedGeneration && baseline.captureGeneration !== expectedGeneration) {
          throw new HostGuardrailError("focus_changed");
        }
        const action = !explicitDisplay && "display" in parsed ? { ...parsed, display: String(baseline.displayId) } : parsed;
        if ("display" in action) await nativeBackend.displays(signal);
        const nativeAction = nativeBackend.toNativeAction(action);
        if ("coordSpace" in nativeAction && nativeAction.coordSpace === "image" &&
          nativeAction.displayId !== undefined && nativeAction.displayId !== baseline.displayId) {
          throw new HostGuardrailError("focus_changed");
        }
        const risk = classifyWithCapture(action, baseline, stopState, ctx.userIntent);
        return await dispatchNativeAction(nativeBackend, action, nativeAction, baseline, risk, inputSummary(action), res => {
          if (res.confirmed) recordInput(action, baseline.frontmostApp, baseline.frontmostTitle);
          return { value: res };
        });
      }
    }

    if (name === "pi.host.app") {
      const refresh = bounded ? driver?.refresh?.bind(driver) : undefined;
      if (bounded) {
        if (!expectedGeneration || !refresh || !hostGuard) throw new HostGuardrailError("witness_unavailable");
        release = driver?.reserve?.();
        await refresh(signal, false);
      }
      const check = () => {
        if (bounded && driver?.inspect().generation !== expectedGeneration) throw new HostGuardrailError("focus_changed");
      };
      check();
      const reply = await guardedHostApp(args, run, signal, enabled, live, hostGuard, approveForLegacy, begin, check,
        refresh ? (active, lease) => refresh(active, true, lease) : undefined);
      if ((args.action === "open" || args.action === "activate") && typeof args.appName === "string" &&
          reply.value && typeof reply.value === "object" && "ok" in reply.value && reply.value.ok === true) {
        const app = args.appName, op = args.action === "open" ? "open_app" : "activate_app";
        archive(history => history.recordAction({ app, op, summary: `${op}:${app}` }));
      }
      return reply;
    }

    const execute = await hostGuard?.guard.prepare(run, signal, live, name === "pi.host.input" ? hostGuard.onFrame : undefined);
    if (!execute && !legacyHostFixture) throw new HostGuardrailError("witness_unavailable");
    if (!driver || driver.available?.() === false) throw new ToolError("unavailable", "host_unavailable");
    const backend = adaptCuaDriverToBackend(driver), action = name === "pi.host.input"
      ? parseInput(args, { allowScroll: true, allowClipboard: source !== "fast" }) : undefined;
    release = driver.reserve?.();
    await driver.refresh?.(signal, false);
    const focus = driver.inspect();
    const validate = () => {
      if (!enabled()) throw new HostGuardrailError("permission_missing");
      const current = driver.inspect();
      checkFocus(current, action);
      if (current.generation !== focus.generation) throw new HostGuardrailError("focus_changed");
      if (action) driver.validate?.(action);
      if (expectedGeneration !== undefined && focus.generation !== expectedGeneration) throw new HostGuardrailError("focus_changed");
    };
    validate();
    let approval: HostApproval | undefined;
    if (action) {
      const risk = classifyHostRisk({
        action,
        context: {
          frontmostApp: focus.application,
          frontmostTitle: focus.title,
          locked: focus.locked,
          secureInput: focus.secureInput,
          sensitive: focus.sensitive,
          ...(ctx.userIntent !== undefined ? { userIntent: ctx.userIntent } : {}),
        },
      });
      if (risk.tier === "hard_block") throwHardBlock(risk);
      const forceConfirm = risk.tier === "force_confirm";
      if (forceConfirm || !bounded) {
        const outcome = await requestApproval(forceConfirm);
        if (outcome === "expired") return { value: { ok: false, denied: true, reason: "approval_expired" } };
        if (!outcome) return { value: { ok: false, denied: true, reason: "owner_denied" } };
        approval = outcome;
      }
    }
    const dispatch = async (active: AbortSignal, lease?: Parameters<typeof backend.screen>[2]) => {
      begin?.();
      if (action) {
        const result = await backend.input(action, focus.generation, active, lease);
        if (result?.confirmed !== true) throw new ToolError("unavailable", "input_unconfirmed");
        recordInput(action, focus.application, focus.title);
        return { value: result };
      }
      const screen = await backend.screen(focus.generation, active, lease);
      live();
      const view = summarizeScreen(driver.inspect(), screen);
      const image = screen.image;
      if (image) archive(history => history.recordScreen({ app: focus.application, title: focus.title,
        display: screen.display, image: { mediaType: image.mimeType, base64: image.base64 }, captureGeneration: screen.captureGeneration }));
      if (source === "agent") return { value: view };
      return {
        value: {
          application: focus.application,
          title: focus.title,
          display: screen.display,
          elements: screen.elements,
          ...(screen.image ? { image: screen.image } : {}),
          ...(bounded ? { generation: focus.generation } : {}),
        },
      };
    };
    if (execute) return await execute(approval, validate, dispatch, (active, lease) => driver.refresh?.(active, true, lease) ?? Promise.resolve());
    await driver.refresh?.(signal, true);
    validate();
    return await dispatch(signal);
  } catch (error) {
    if (bounded && error instanceof HostActionUnconfirmed) return { value: { ok: false, outcome: "unknown", reason: error.reason } };
    signal.throwIfAborted();
    if (source === "agent") throw error;
    const reason = error instanceof ToolError ? error.message : "witness_unavailable";
    return {
      value: {
        ok: false,
        reason,
        ...hostErrorGuide(reason),
        ...(error instanceof HostActionUnconfirmed
          ? { outcome: "unknown", hint: "派司已停止，但无法确认电脑是否已收到动作。请先核对，不要重试。" }
          : { denied: true }),
      },
    };
  } finally { release?.(); }
}
