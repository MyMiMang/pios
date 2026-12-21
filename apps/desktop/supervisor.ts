import { CompanyError, type CompanyStore } from "../../packages/company/src/index.ts";
import type { MissionId, MissionTree, Run, RunId, RunPhase } from "../../packages/contracts/src/index.ts";
import { RuntimeError } from "../../packages/runtime/src/index.ts";
import { ToolError } from "../../packages/tools/src/index.ts";
import { incidentInbox, ready } from "./dispatch.ts";
import { BlockerReportedError, ReviewPolicyViolation, type ActiveAttempt } from "./gateway.ts";

export const WATCHDOG = Object.freeze({ pollMs: 5_000, stallMs: 150_000, approvalMs: 120_000 });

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
  if (error instanceof CompanyError) return "domain." + error.code;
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

export function createSupervisor(store: CompanyStore, pause: (id: MissionId, epoch: number) => void,
  schedule: (id: MissionId, afterQuestion?: boolean) => void) {
  const pulses = new Map<RunId, { phase: RunPhase; at: number }>();

  function heartbeat(r: Run, phase: RunPhase) {
    const at = Date.now(), last = pulses.get(r.id);
    if (last?.phase === phase && at - last.at < 1_000) return;
    const beat = store.recordHeartbeat(r.id, phase);
    if (beat) pulses.set(r.id, { phase: beat.phase, at });
  }

  function requests(tree: MissionTree) {
    return ready(tree, new Set(store.pendingIncidentIds(tree.root.id)));
  }

  function notify(r: Run) {
    if (!r.missionId || r.target.kind === "chat") return;
    const pending = new Set(store.pendingIncidentIds(r.missionId));
    if (!pending.size) return;
    const ids = incidentInbox(store.getMissionTree(r.missionId), r).filter(i => pending.has(i.id)).map(i => i.id);
    if (ids.length) store.notifyIncidents(r, ids);
  }

  function fail(r: Run, options: { pending?: number; cancelled?: boolean; stalled?: boolean; error?: unknown }) {
    const current = store.getRun(r.id);
    if (current.state !== "running" && current.state !== "waiting_approval") return;
    const key = options.stalled ? "stalled" : options.cancelled ? "cancelled" :
      options.error instanceof BlockerReportedError ? "blocker_" + options.error.blockerKind : failureKey(options.error);
    const violation = key === "tool_denied" || options.error instanceof ReviewPolicyViolation;
    const seal = r.missionId !== null && r.missionEpoch !== null;
    if (options.pending && seal) {
      store.openIncident(r.id, { kind: "unknown_effects", severity: "critical", failureKey: key,
        escalatedTo: "owner", detail: { count: options.pending } });
      pause(r.missionId!, r.missionEpoch!);
      return;
    }
    if (violation && seal) {
      store.failRun(r.id, key, { kind: "policy_violation", severity: "critical" });
      pause(r.missionId!, r.missionEpoch!);
      return;
    }
    if (options.error instanceof BlockerReportedError && seal) {
      store.failRun(r.id, key, { kind: "conflict", severity: "warning", detail: {
        blockerKind: options.error.blockerKind, reason: options.error.reason, ...(options.error.requestedPath ? { requestedPath: options.error.requestedPath } : {}),
      } });
      schedule(r.missionId!);
      return;
    }
    if (key === "read_only_spin" && seal) {
      const reason = safeFailureReason(options.error);
      store.failRun(r.id, key, { kind: "stalled", severity: "warning", ...(reason ? { detail: { reason } } : {}) });
      schedule(r.missionId!);
      return;
    }
    const reason = safeFailureReason(options.error);
    const detail = reason ? { detail: { reason } } : {};
    store.failRun(r.id, key, options.stalled ? { kind: "stalled", severity: "error", ...detail } :
      /(?:^|[._])timeout$/.test(key) ? { kind: "timeout", severity: "error", ...detail } :
      r.missionId ? { kind: "run_failed", severity: "error", ...detail } : undefined);
    if (r.missionId) schedule(r.missionId, r.target.kind === "chat");
  }

  function settle(r: Run) {
    pulses.delete(r.id);
    store.clearHeartbeat(r.id);
  }

  function sweep(at: number, active: ReadonlyMap<string, ActiveAttempt>, enqueue: (id: RunId) => void) {
    for (const beat of store.listActiveHeartbeats()) {
      if (beat.phase === "draining") continue;
      const r = store.getRun(beat.runId);
      if (r.state === "waiting_approval") {
        if (at - beat.updatedAt >= WATCHDOG.approvalMs)
          store.openIncident(r.id, { kind: "approval_timeout", severity: "warning", failureKey: "approval_timeout" });
      } else if (r.state === "running" && at - beat.lastHeartbeatAt >= stallLimitMs(r, beat.phase)) {
        const live = active.get(r.execSessionId);
        fail(r, { stalled: true, pending: live?.pending.size ?? 0 });
        live?.controller.abort();
      }
    }
    const work = store.schedulingWork();
    for (const id of work.queued) enqueue(id);
    for (const id of work.missions) schedule(id);
  }

  return { heartbeat, requests, notify, fail, settle, sweep };
}
