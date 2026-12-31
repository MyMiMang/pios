import type { HostNativeOverlayRequest as Request, RunId } from "../../packages/contracts/src/index.ts";
import type { ToolReply } from "../../packages/runtime/src/index.ts";
import type { GuardedHostOverlay } from "./host-action-executor.ts";
import type { NativeMacHostBackend } from "./host-native-backend.ts";

export type HostOverlayCoordinatorOptions = Readonly<{ idleHideMs?: number; stoppedHoldMs?: number; now?: () => number }>;
export interface HostOverlayCoordinator {
  readonly voiceOverlay: GuardedHostOverlay;
  runHostCall<T extends ToolReply>(runId: RunId, signal: AbortSignal, fn: (onOverlay: GuardedHostOverlay | undefined) => Promise<T>): Promise<T>;
  finishRun(runId: RunId): Promise<void>;
  close(): Promise<void>;
}
type Outcome = "ok" | "failed" | "aborted" | "stopped";
function failure(reason: unknown): Outcome {
  return reason === "emergency_stopped" || reason === "human_takeover" ? "stopped" : "failed";
}
function classify({ value }: ToolReply): Outcome {
  if (value && typeof value === "object" && (("ok" in value && value.ok === false) || ("denied" in value && value.denied === true))) {
    return failure("reason" in value ? value.reason : undefined);
  }
  return "ok";
}

export function createHostOverlayCoordinator(backend?: NativeMacHostBackend, {
  idleHideMs = 8_000, stoppedHoldMs = 1_800, now = Date.now,
}: HostOverlayCoordinatorOptions = {}): HostOverlayCoordinator {
  if (!backend) return {
    voiceOverlay() {}, runHostCall: (_, __, fn) => fn(undefined), async finishRun() {}, async close() {},
  };
  const native = backend;
  const activeOps = new Set<symbol>();
  let closed = false, revision = 0, stoppedUntilMs = 0;
  let voiceState: Request | null = null, claimedRunId: RunId | null = null;
  let idleTimer: NodeJS.Timeout | undefined, stoppedTimer: NodeJS.Timeout | undefined;
  let tail = Promise.resolve();
  function available() {
    try { return native.available?.(); } catch { return false; }
  }
  function send(req: Request) {
    const clean = req.text === undefined ? req : { ...req, text: [...req.text.replace(/\p{Cc}/gu, " ")].slice(0, 40).join("") };
    tail = tail.then(async () => {
      if (available()) await native.setOverlay(clean, AbortSignal.timeout(1_500));
    }).catch(() => {});
    return tail;
  }
  async function stopped() {
    if (!available() || typeof native.emergencyStopState !== "function") return false;
    try {
      const state = await native.emergencyStopState(AbortSignal.timeout(500));
      return state.emergencyStop || state.humanTakeover;
    } catch { return false; }
  }
  // A concurrent lease loser may still be unwinding when the owner finishes.
  let pending: (() => Promise<void> | void) | undefined;
  function whenFree(action: () => Promise<void> | void) {
    if (activeOps.size) pending = action;
    else return action();
  }
  function reset() {
    revision++;
    pending = undefined;
    clearTimeout(idleTimer);
    clearTimeout(stoppedTimer);
    stoppedUntilMs = 0;
    claimedRunId = null;
  }
  const hide = () => send({ phase: "hidden" });
  function holdStop() {
    stoppedUntilMs = now() + stoppedHoldMs;
    clearTimeout(stoppedTimer);
    stoppedTimer = setTimeout(() => whenFree(() => {
      if (!closed && !voiceState && !claimedRunId) return hide();
    }), stoppedHoldMs).unref();
    return send({ phase: "stopped", text: "已停手" });
  }
  function settle(runId: RunId, outcome: Outcome, pushed: boolean) {
    if (outcome !== "ok" || voiceState) {
      if (claimedRunId === runId) {
        claimedRunId = null;
        clearTimeout(idleTimer);
      }
      if (voiceState) return pushed || outcome !== "ok" ? send(voiceState) : undefined;
      if (outcome === "stopped") return holdStop();
      if (now() >= stoppedUntilMs) return hide();
    } else if (pushed) {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => whenFree(() => {
        if (closed || voiceState || claimedRunId !== runId) return;
        claimedRunId = null;
        if (now() >= stoppedUntilMs) return hide();
      }), idleHideMs).unref();
    }
  }
  return {
    voiceOverlay(req) {
      if (closed) return;
      reset();
      voiceState = req.phase === "hidden" || req.phase === "stopped" ? null : req;
      if (req.phase === "hidden") return whenFree(hide);
      return send(req);
    },
    async runHostCall(runId, signal, fn) {
      if (closed) return fn(undefined);
      const op = { id: Symbol(), runId, pushed: false, revision };
      activeOps.add(op.id);
      let outcome: Outcome = "failed";
      try {
        const reply = await fn(req => {
          if (closed || !activeOps.has(op.id) || !available()) return;
          reset();
          op.revision = revision;
          op.pushed = true;
          claimedRunId = op.runId;
          return send(req);
        });
        outcome = classify(reply);
        return reply;
      } catch (error) {
        outcome = signal.aborted ? "aborted" : failure(error instanceof Error ? error.message : undefined);
        throw error;
      } finally {
        activeOps.delete(op.id);
        if (!closed && op.revision === revision && claimedRunId === runId) {
          if (outcome !== "stopped" && outcome !== "aborted" && await stopped()) outcome = "stopped";
          if (!closed && op.revision === revision && (op.pushed || outcome !== "ok")) {
            pending = undefined;
            await whenFree(() => settle(runId, outcome, op.pushed));
          }
        }
        if (!activeOps.size && pending && !closed) {
          const drain = pending;
          pending = undefined;
          await drain();
        }
      }
    },
    async finishRun(runId) {
      if (closed || claimedRunId !== runId) return;
      const token = ++revision;
      claimedRunId = null;
      clearTimeout(idleTimer);
      await whenFree(async () => {
        if (voiceState) return send(voiceState);
        if (now() < stoppedUntilMs) return;
        const stop = await stopped();
        if (!closed && token === revision) await whenFree(stop ? holdStop : hide);
      });
    },
    async close() {
      if (closed) return tail;
      closed = true;
      reset();
      activeOps.clear();
      voiceState = null;
      await hide();
    },
  };
}
