import { CompanyError, type CompanyStore } from "../../packages/company/src/index.ts";
import type {
  AsyncTaskView, BusinessCommand, BusinessReplies, CoordinationCommand, DepartmentProgress, MessageInput, MissionId,
  MissionTree, SegmentId, WorkProgress, WorkSummary,
} from "../../packages/contracts/src/index.ts";
import type { Runtime } from "../../packages/runtime/src/index.ts";
import type { createAsyncWork } from "./async-work.ts";
import type { CompanyOrchestrator } from "./orchestrator.ts";
import { requireTools } from "./gateway.ts";
import type { MissionWorkspacesService } from "./mission-workspaces.ts";
import type { createStream } from "./stream.ts";

export type AsyncWorkService = ReturnType<typeof createAsyncWork>;

export const COORDINATION_FIELDS: Readonly<Record<CoordinationCommand["kind"], string>> = {
  "chat.routes.get": "",
  "chat.routes.set": "expectedRev routes",
  "chat.targets": "",
  "chat.send": "target message",
  "chat.history": "target segmentId? limit? before?",
  "tool.traces": "roleId? messageId? missionId? limit?",
  "work.route": "route message",
  "work.progress": "segmentId",
  "async_task.create": "segmentId input",
  "async_task.list": "segmentId",
  "async_task.cancel": "id",
  "diagnosis.list": "limit?",
  "diagnosis.review": "id status",
  "task.owner.retry": "taskId selection? note?",
  "incident.owner.resolve": "incidentId note?",
};

export function isCoordinationCommand(cmd: BusinessCommand): cmd is CoordinationCommand {
  return Object.prototype.hasOwnProperty.call(COORDINATION_FIELDS, cmd.kind);
}

function phaseLabel(phase: string): string {
  switch (phase) {
    case "booting": return "启动中";
    case "thinking": return "思考规划中";
    case "streaming": return "生成回复中";
    case "tool": return "执行工具中";
    case "waiting_approval": return "等待确认";
    case "draining": return "正在停止";
    case "queued": return "排队中";
    case "running": return "执行中";
    case "review": return "内部复核中";
    case "returned": return "返工修改中";
    case "passed": return "已通过";
    case "failed": return "执行失败";
    case "cancelled": return "已取消";
    default: return phase;
  }
}

function missionProgress(tree: MissionTree, segmentId: SegmentId, nowMs: number): DepartmentProgress[] {
  const { id: missionId, sourceMessageId: messageId, controlState: missionState } = tree.root;
  const hbByTask = new Map(tree.heartbeats.filter(h => h.taskId).map(h => [h.taskId!, h]));
  const latestRunByTask = new Map<string, typeof tree.runs[number]>();
  for (const r of tree.runs) {
    if (r.target.kind === "task") latestRunByTask.set(r.target.taskId, r);
  }
  const artifactById = new Map(tree.artifacts.map(a => [a.id, a]));
  const results: DepartmentProgress[] = [];
  for (const t of tree.tasks) {
    const latestRun = latestRunByTask.get(t.id);
    if (!latestRun) continue;
    const hb = hbByTask.get(t.id);
    const startedAt = latestRun.createdAt;
    const state = missionState === "cancelled" ? "cancelled" : t.state;
    const terminal = state === "passed" || state === "failed" || state === "cancelled";
    const active = missionState === "active" && !terminal;
    const elapsedMs = Math.max(0, (active ? nowMs : hb?.updatedAt ?? startedAt) - startedAt);
    let summary: WorkSummary | null = null;
    if (terminal) {
      const artifact = t.resultArtifactId ? artifactById.get(t.resultArtifactId) : undefined;
      const checks = tree.root.acceptance
        .filter(c => t.criteriaIds.includes(c.id))
        .map(c => ({ id: c.id, requirement: c.requirement, passed: t.state === "passed" }));
      summary = {
        title: artifact?.title ?? t.spec.title,
        preview: state === "cancelled" ? "任务已取消。" : t.reviewNote?.trim() ||
          (state === "passed" ? "已完成并通过内部复核。" : "任务执行未通过或异常中止。"),
        status: state === "passed" ? "completed" : state === "failed" ? "failed" : "cancelled",
        ...(checks.length ? { checks } : {}),
      };
    }
    results.push({
      runId: latestRun.id, missionId, taskId: t.id, segmentId, messageId, title: t.spec.title,
      phase: missionState === "paused" ? "已暂停" : missionState === "pausing" ? "正在暂停" : phaseLabel(terminal ? state : hb?.phase ?? state),
      missionState, active, startedAt, elapsedMs, summary,
    });
  }
  return results;
}

export function buildDepartmentProgress(store: CompanyStore, segmentId: SegmentId): DepartmentProgress[] {
  const segmentMsgIds = new Set(store.listSegmentMessages(segmentId, 200).map(m => m.id));
  const nowMs = Date.now();
  return store.getConsoleSnapshot().missions.filter(m => segmentMsgIds.has(m.sourceMessageId))
    .flatMap(m => missionProgress(store.getMissionTree(m.id), segmentId, nowMs));
}

export function publishMissionProgress(store: CompanyStore, missionId: MissionId, emit: ReturnType<typeof createStream>["workProgress"]) {
  const tree = store.getMissionTree(missionId);
  const { segmentId } = store.getMessage(tree.root.sourceMessageId);
  for (const task of missionProgress(tree, segmentId, Date.now())) {
    emit({ kind: "department", task }, segmentId, { runId: task.runId, missionId, messageId: task.messageId });
  }
}

export function createCoordinationHandlers(
  store: CompanyStore,
  runtime: Runtime,
  host: CompanyOrchestrator,
  asyncWork: AsyncWorkService,
  missionWorkspaces?: MissionWorkspacesService,
) {
  function requireAbortAndTools(route: NonNullable<ReturnType<CompanyStore["chatRoutes"]>["front"]>) {
    if (!runtime.roleCapabilities(route).supportsAbort) {
      throw new CompanyError("denied", "Model does not support cancellation");
    }
    requireTools(runtime, route);
  }

  return function handleCoordination(c: CoordinationCommand): BusinessReplies[CoordinationCommand["kind"]] {
    switch (c.kind) {
      case "chat.routes.get":
        return store.chatRoutes();
      case "chat.routes.set": {
        if (c.routes.front) requireAbortAndTools(c.routes.front);
        if (c.routes.brain) requireAbortAndTools(c.routes.brain);
        return store.setChatRoutes(c.expectedRev, c.routes);
      }
      case "chat.targets":
        return store.chatTargets();
      case "chat.send": {
        const target = c.target;
        if (!target || typeof target !== "object") throw new CompanyError("bad_request", "Invalid chat target");
        const base = c.message;
        const msgInput: MessageInput = target.kind === "role"
          ? { ...base, targetRoleId: target.roleId }
          : target.kind === "front" || target.kind === "brain"
            ? { ...base, chatLane: target.kind }
            : (() => { throw new CompanyError("bad_request", "Invalid chat target kind"); })();
        return host.submitMessage(msgInput);
      }
      case "chat.history":
        return store.chatHistory(c.target, c.segmentId, c.limit, c.before);
      case "tool.traces":
        return host.recentToolTraces(c);
      case "work.route": {
        if (!c.route || typeof c.route !== "object") throw new CompanyError("bad_request", "Invalid work route");
        if (c.route.kind === "standing") {
          const routed = store.routeStanding(c.route, c.message);
          if (routed.mission) {
            const deptDir = missionWorkspaces?.dirForDepartment?.(c.route.departmentId) ?? null;
            if (deptDir && missionWorkspaces) {
              const fullAccess = store.fullAccessState().enabled;
              try {
                const validated = missionWorkspaces.validateRequested(deptDir, fullAccess);
                missionWorkspaces.bindForMission(routed.mission.id as MissionId, routed.mission.title, validated, fullAccess);
              } catch { /* keep default workspace resolution if fullAccess changed */ }
            }
            host.scheduleMission(routed.mission.id as MissionId);
          }
          return routed;
        }
        if (c.route.kind === "new_domain" || c.route.kind === "cross_department" || c.route.kind === "staffing") {
          const message = host.submitMessage({ ...c.message, chatLane: "brain" });
          return { route: "brain", message, mission: null };
        }
        throw new CompanyError("bad_request", "Invalid work route kind");
      }
      case "work.progress": {
        const asyncTasks: WorkProgress[] = asyncWork.list(c.segmentId).map((task: AsyncTaskView) => ({ kind: "async", task }));
        const deptTasks: WorkProgress[] = buildDepartmentProgress(store, c.segmentId).map(task => ({ kind: "department", task }));
        return [...asyncTasks, ...deptTasks];
      }
      case "async_task.create":
        return asyncWork.create(c.segmentId, c.input);
      case "async_task.list":
        return asyncWork.list(c.segmentId);
      case "async_task.cancel":
        return asyncWork.cancel(c.id);
      case "diagnosis.list":
        return store.listDiagnoses(c.limit);
      case "diagnosis.review":
        return store.reviewDiagnosis(c.id, c.status);
      case "task.owner.retry": {
        if (c.selection !== undefined) {
          if (!c.selection || typeof c.selection !== "object" || Array.isArray(c.selection)) {
            throw new CompanyError("bad_request", "Invalid model selection");
          }
          requireTools(runtime, c.selection);
        }
        const retried = store.ownerSwitchModelAndRetry(c.taskId, c.selection, c.note);
        host.scheduleMission(retried.task.missionId);
        return retried;
      }
      case "incident.owner.resolve": {
        const { missionId, ...resolved } = store.ownerResolveIncident(c.incidentId, c.note);
        if (missionId) host.scheduleMission(missionId);
        return resolved;
      }
    }
  };
}
