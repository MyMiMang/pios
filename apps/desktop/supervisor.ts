import { reconcileLocalWriteViaGit, reconciledKey } from "./local-write-reconcile.ts";
import { formatTierCUnknownEffectHint, CompanyError, type CompanyStore } from "../../packages/company/src/index.ts";
import type { MissionId, MissionTree, Run, RunId, RunPhase } from "../../packages/contracts/src/index.ts";
import { RuntimeError } from "../../packages/runtime/src/index.ts";
import { ToolError } from "../../packages/tools/src/index.ts";
import { type buildContextDiagnosticsDetail, interruptedContextOptions } from "./context-handoff.ts";
import { incidentInbox, ready } from "./dispatch.ts";
import { BlockerReportedError, type ActiveAttempt } from "./gateway.ts";
import { redactTraceText } from "./tool-trace.ts";

export const WATCHDOG = Object.freeze({ pollMs: 5_000, sleepJumpMs: 30_000, stallMs: 150_000,
  approvalMs: 120_000, drainMaxMs: 20_000, toolPulseMs: 30_000, taskMaxRunMs: 90 * 60_000 });

function stallLimitMs(r: Run, phase: RunPhase): number {
  if (phase === "thinking" || phase === "booting" || phase === "streaming") {
    const level = r.modelSnapshot.thinking;
    if (level === "xhigh" || level === "max") return 450_000;
    if (level === "high") return 270_000;
  }
  return WATCHDOG.stallMs;
}

function failureKey(error: unknown): string {
  if (error instanceof RuntimeError) return error.reason;
  if (error instanceof ToolError) return "tools." + error.code;
  if (error instanceof CompanyError) return error.code === "circuit_open" ? error.code : "domain." + error.code;
  return "unexpected_host_failure";
}

export function safeFailureReason(error: unknown): string | undefined {
  if (!(error instanceof CompanyError) && !(error instanceof RuntimeError) && !(error instanceof ToolError)) return undefined;
  const reason = error.message
    .replace(/(?:\/(?:Users|home|private\/var)\/[^\s"'`;,)]*|[A-Za-z]:\\[^\s"'`;,)]*)/g, "[path]")
    .replace(/\b(?:sk-[A-Za-z0-9_-]+|Bearer\s+[A-Za-z0-9._-]+|(?:token|secret|password|api[_ -]?key)\s*[:=]\s*[^\s;,]+)/gi, "[redacted]")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return reason ? reason.slice(0, 180) : undefined;
}

function cleanHeartbeatDetail(detail?: string | null): string | undefined {
  const name = detail?.trim();
  // Only tool identifiers, never arguments, paths, or output, belong in a stored heartbeat.
  if (!name || !/^[a-z][a-z0-9_-]*(\.[a-z][a-z0-9_-]*)+$/.test(name) || redactTraceText(name) !== name) return;
  return name.slice(0, 120);
}

export function createSupervisor(store: CompanyStore, pause: (id: MissionId, epoch: number) => void,
  schedule: (id: MissionId, afterQuestion?: boolean) => void,
  options: {
    taskMaxRunMs?: number; drainMaxMs?: number; chatApprovalPending?(runId: RunId): boolean;
    onRunFailed?(run: Run, failureKey: string, detail?: Readonly<Record<string, unknown>>): boolean;
    onDrainForced?(run: Run): void;
    onSweep?(at: number, activeRunIds: readonly RunId[]): void;
  } = {}) {
  const taskMaxRunMs = options.taskMaxRunMs ?? WATCHDOG.taskMaxRunMs;
  const drainMaxMs = options.drainMaxMs ?? WATCHDOG.drainMaxMs;
  const pulses = new Map<RunId, { phase: RunPhase; detail: string | undefined; at: number }>();
  const activeToolNames = new Map<RunId, string>();
  const activeDurations = new Map<RunId, { lastAt: number; activeMs: number; running: boolean }>();
  const sleepCredits = new Map<RunId, { beatAt: number; creditMs: number }>();
  let lastTimerSweepAt: number | null = null;

  function syncActive(runId: RunId, running: boolean, at: number, anchorAt = at): number {
    const prev = activeDurations.get(runId);
    if (!prev) {
      const activeMs = running ? Math.min(Math.max(0, at - anchorAt), WATCHDOG.stallMs) : 0;
      activeDurations.set(runId, { lastAt: at, activeMs, running });
      return activeMs;
    }
    if (prev.running) {
      const end = running ? at : Math.min(at, anchorAt);
      if (end > prev.lastAt) prev.activeMs += Math.min(end - prev.lastAt, WATCHDOG.stallMs);
    }
    prev.lastAt = Math.max(prev.lastAt, at);
    prev.running = running;
    return prev.activeMs;
  }

  function heartbeat(r: Run, phase: RunPhase, detail?: string | null) {
    if (phase !== "waiting_approval" && phase !== "draining" && options.chatApprovalPending?.(r.id)) return;
    const at = Date.now(), last = pulses.get(r.id), cleanDetail = cleanHeartbeatDetail(detail);
    if (last?.phase === phase && last.detail === cleanDetail && at - last.at < 1_000) return;
    const beat = store.recordHeartbeat(r.id, phase, cleanDetail);
    if (beat) {
      if (sleepCredits.get(r.id)?.beatAt !== beat.lastHeartbeatAt) sleepCredits.delete(r.id);
      pulses.set(r.id, { phase: beat.phase, detail: beat.detail ?? undefined, at });
      const running = beat.phase !== "waiting_approval" && beat.phase !== "draining";
      syncActive(r.id, running, beat.lastHeartbeatAt, running ? beat.lastHeartbeatAt : beat.updatedAt);
    }
  }

  function activity(r: Run) {
    const last = pulses.get(r.id), phase = last?.phase;
    if (phase === "tool" || phase === "waiting_approval" || phase === "draining") return;
    // Hidden model activity must not bounce back from a recent visible delta on every frame.
    if (last?.phase === "streaming" && last.detail === undefined && Date.now() - last.at < 1_000) return;
    heartbeat(r, "thinking");
  }

  function toolHeartbeat(r: Run, phase: RunPhase) {
    heartbeat(r, phase, phase === "tool" || phase === "waiting_approval" ? activeToolNames.get(r.id) : undefined);
  }

  async function duringTool<T>(r: Run, signal: AbortSignal, action: () => Promise<T>, toolName?: string): Promise<T> {
    let timer: ReturnType<typeof setInterval> | undefined;
    if (toolName) activeToolNames.set(r.id, toolName);
    try {
      toolHeartbeat(r, "tool");
      timer = setInterval(() => {
        if (!signal.aborted && pulses.get(r.id)?.phase === "tool") toolHeartbeat(r, "tool");
      }, WATCHDOG.toolPulseMs);
      timer.unref();
      return await action();
    } finally {
      clearInterval(timer);
      activeToolNames.delete(r.id);
      if (store.getRun(r.id).state === "running") heartbeat(r, "thinking");
    }
  }

  function requests(tree: MissionTree, readyOptions?: Parameters<typeof ready>[2], backingOff?: (id: RunId) => boolean) {
    const pending = new Set(store.pendingIncidentIds(tree.root.id));
    if (backingOff) for (const incident of tree.incidents) {
      if (incident.runId && backingOff(incident.runId)) pending.delete(incident.id);
    }
    return ready(tree, pending, readyOptions);
  }

  function notify(r: Run) {
    if (!r.missionId || r.target.kind === "chat") return;
    const pending = new Set(store.pendingIncidentIds(r.missionId));
    if (!pending.size) return;
    const ids = incidentInbox(store.getMissionTree(r.missionId), r).filter(i => pending.has(i.id)).map(i => i.id);
    if (ids.length) store.notifyIncidents(r, ids);
  }

  function scheduleAfterFailure(r: Run, key: string, detail?: Readonly<Record<string, unknown>>, afterQuestion?: boolean) {
    if (r.missionId === null) return;
    const healed = key !== "cancelled" && r.target.kind !== "chat" && options.onRunFailed?.(store.getRun(r.id), key, detail) === true;
    if (!healed) schedule(r.missionId, afterQuestion);
  }

  function fail(r: Run, options: { live?: ActiveAttempt | undefined; pending?: number; cancelled?: boolean; stalled?: boolean; budgetExceeded?: boolean; error?: unknown;
    contextDiagnostics?: ReturnType<typeof buildContextDiagnosticsDetail>["detail"]; fallbackCheckpoint?: Readonly<Record<string, string>> }) {
    sleepCredits.delete(r.id);
    const current = store.getRun(r.id);
    if (current.state !== "running" && current.state !== "waiting_approval") return;
    const cause = options.stalled ? "stalled" : options.budgetExceeded ? "run_budget_exceeded" : options.cancelled ? "cancelled" :
      options.error instanceof BlockerReportedError ? "blocker_" + options.error.blockerKind : failureKey(options.error);
    // A missing route can still fail admission. Reuse the customer-facing model availability category.
    const key = r.target.kind === "chat" && cause === "unknown_channel" ? "model_unavailable" : cause;
    const violation = key === "tool_denied" || key === "forged_identity" || key === "protected_path";
    const seal = r.missionId !== null && r.missionEpoch !== null;
    const live = options.live, pending = live?.pending.size ?? options.pending;
    if (pending && live && live.run.id === r.id && !options.cancelled && !violation && current.state === "running" &&
      current.checkpoint?.kind !== "handoff" && current.checkpoint?.kind !== "host_handoff") {
      if (options.stalled || options.budgetExceeded) live.controller.abort();
      const snapshot = reconcileLocalWriteViaGit(live);
      if (snapshot) {
        store.saveCheckpoint(r.id, snapshot);
        live.pending.clear(); live.effects?.clear();
        activeDurations.delete(r.id);
        store.failRun(r.id, reconciledKey, { kind: "run_failed", severity: "warning", detail: { reason: snapshot.nextStep } });
        scheduleAfterFailure(r, reconciledKey);
        return;
      }
    }
    if (!options.cancelled && !(pending && key === "context_too_long") &&
        r.target.kind === "task" && current.state === "running" &&
        current.checkpoint?.kind !== "handoff" && current.checkpoint?.kind !== "host_handoff" && options.fallbackCheckpoint)
      store.saveCheckpoint(r.id, options.fallbackCheckpoint);
    if (pending && seal) {
      store.openIncident(r.id, { kind: "unknown_effects", severity: "critical", failureKey: key,
        escalatedTo: "owner", detail: { count: pending,
          reason: formatTierCUnknownEffectHint([...(live?.pending ?? [])].map(t => live?.effects?.get(t)?.tool ?? "")) } });
      pause(r.missionId!, r.missionEpoch!);
      return;
    }
    if (violation && seal) {
      activeDurations.delete(r.id);
      store.failRun(r.id, key, { kind: "policy_violation", severity: "critical" });
      pause(r.missionId!, r.missionEpoch!);
      return;
    }
    if (options.error instanceof BlockerReportedError && seal) {
      activeDurations.delete(r.id);
      store.failRun(r.id, key, { kind: "conflict", severity: "warning", detail: {
        blockerKind: options.error.blockerKind, reason: options.error.reason, ...(options.error.requestedPath ? { requestedPath: options.error.requestedPath } : {}),
      } });
      schedule(r.missionId!);
      return;
    }
    if (options.budgetExceeded) {
      activeDurations.delete(r.id);
      if (seal) {
        const detail = { reason: `单次任务已连续执行 ${taskMaxRunMs / 60_000} 分钟仍未交付，已停止本次尝试并交由上级核查进展` };
        store.failRun(r.id, key, { kind: "stalled", severity: "warning", detail });
        scheduleAfterFailure(r, key, detail, r.target.kind === "chat");
      } else {
        store.failRun(r.id, key, undefined);
      }
      return;
    }
    if ((key === "read_only_spin" || key === "tool_spin" || key === "tool_error_loop") && seal) {
      const raw = safeFailureReason(options.error);
      const reason = raw && raw !== key ? raw :
        key === "tool_spin" ? "工具调用陷入重复空转，已自动停止并通知上级核查" :
        key === "tool_error_loop" ? "连续多次工具调用均失败，疑似陷入死循环，已自动暂停并通知上级核查" :
        raw;
      activeDurations.delete(r.id);
      const detail = reason ? { reason } : undefined;
      store.failRun(r.id, key, { kind: "stalled", severity: "warning", ...(detail ? { detail } : {}) });
      scheduleAfterFailure(r, key, detail);
      return;
    }
    const overflow = key === "context_too_long";
    const reason = overflow ? "上下文已满，本次尝试已停止。" : safeFailureReason(options.error);
    const detail = overflow && options.contextDiagnostics ? { detail: options.contextDiagnostics } : reason ? { detail: { reason } } : {};
    activeDurations.delete(r.id);
    store.failRun(r.id, key, r.missionId === null ? undefined : options.stalled ? { kind: "stalled", severity: "error", ...detail } :
      /(?:^|[._])timeout$/.test(key) ? { kind: "timeout", severity: "error", ...detail } :
      { kind: "run_failed", severity: "error", ...detail });
    scheduleAfterFailure(r, key, detail.detail, r.target.kind === "chat");
  }

  function settle(r: Run) {
    pulses.delete(r.id);
    activeToolNames.delete(r.id);
    activeDurations.delete(r.id);
    sleepCredits.delete(r.id);
    store.clearHeartbeat(r.id);
  }

  function forceDrain(r: Run, live: ActiveAttempt | undefined, elapsedMs: number) {
    const pending = [...(live?.pending ?? [])];
    live?.controller.abort();
    try { store.markRunDrained(r.id, pending); }
    catch (error) {
      if (!(error instanceof CompanyError)) throw error;
      // A normal acknowledgement can win the race. Otherwise retain the heartbeat for the next sweep.
      if (store.getRun(r.id).state !== "draining") settle(r);
      return;
    }
    settle(r);
    if (r.missionId) store.recordSelfHealEvent(r.missionId, "run", r.id, r.attempt, "run.drain_forced",
      "暂停收尾超时，系统已强制完成收口",
      { by: "system", runId: r.id, epoch: r.missionEpoch, rev: r.targetRev, elapsedMs, pendingCount: pending.length });
    options.onDrainForced?.(r);
  }

  function sweep(at: number, active: ReadonlyMap<string, ActiveAttempt>, enqueue: (id: RunId) => void,
    sweepOptions?: { fromTimer?: boolean }) {
    const fromTimer = sweepOptions?.fromTimer === true;
    const gap = lastTimerSweepAt === null ? 0 : at - lastTimerSweepAt;
    const sleepMs = fromTimer && gap >= WATCHDOG.sleepJumpMs ? gap - WATCHDOG.pollMs : 0;
    if (fromTimer) lastTimerSweepAt = at;
    for (const beat of store.listActiveHeartbeats()) {
      const credit = sleepCredits.get(beat.runId);
      const priorMs = credit?.beatAt === beat.lastHeartbeatAt ? credit.creditMs : 0;
      if (credit && !priorMs) sleepCredits.delete(beat.runId);
      const r = store.getRun(beat.runId);
      if (beat.phase === "draining") {
        const elapsedMs = at - beat.updatedAt;
        if (r.state === "draining" && elapsedMs >= drainMaxMs) forceDrain(r, active.get(r.execSessionId), elapsedMs);
        continue;
      }
      if (r.state === "waiting_approval") {
        syncActive(r.id, false, at, beat.updatedAt);
        if (at - beat.updatedAt >= WATCHDOG.approvalMs)
          store.openIncident(r.id, { kind: "approval_timeout", severity: "warning", failureKey: "approval_timeout" });
      } else if (r.state === "running") {
        if (beat.phase === "waiting_approval") {
          syncActive(r.id, false, at, beat.updatedAt);
          if (!options.chatApprovalPending?.(r.id)) {
            pulses.delete(r.id);
            toolHeartbeat(r, "tool");
          }
          continue;
        }
        const activeMs = syncActive(r.id, true, at, beat.lastHeartbeatAt);
        // A heartbeat between ticks cannot inherit sleep before that heartbeat.
        const extraMs = Math.min(sleepMs, Math.max(0, at - beat.lastHeartbeatAt - WATCHDOG.pollMs));
        const creditMs = priorMs + extraMs;
        if (extraMs) sleepCredits.set(r.id, { beatAt: beat.lastHeartbeatAt, creditMs });
        if (at - beat.lastHeartbeatAt - (fromTimer ? creditMs : 0) >= stallLimitMs(r, beat.phase)) {
          const live = active.get(r.execSessionId);
          fail(r, { stalled: true, live,
            ...interruptedContextOptions(r, "stalled", live?.diagnostics?.()) });
          live?.controller.abort();
        } else if (((r.target.kind === "task" && r.missionId !== null) || r.target.kind === "chat") && activeMs >= taskMaxRunMs) {
          const live = active.get(r.execSessionId);
          fail(r, { budgetExceeded: true, live,
            ...interruptedContextOptions(r, "run_budget_exceeded", live?.diagnostics?.()) });
          live?.controller.abort();
        }
      }
    }
    // Reconcile orphaned project work before picking up the durable queue.
    options.onSweep?.(at, [...active.values()].map(a => a.run.id));
    const work = store.schedulingWork();
    for (const id of work.queued) enqueue(id);
    for (const id of work.missions) schedule(id);
  }

  return { heartbeat, activity, toolHeartbeat, duringTool, requests, notify, fail, settle, sweep };
}
