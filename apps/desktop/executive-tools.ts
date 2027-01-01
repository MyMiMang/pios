import { CompanyError, type CompanyStore } from "../../packages/company/src/index.ts";
import type {
  MissionTree, ApprovalId, ApprovalResponse, DrainHandle, IncidentId, MissionId, RunId, TaskId,
} from "../../packages/contracts/src/index.ts";
import { RuntimeError, type Obj, type ToolDefinition, type ToolReply } from "../../packages/runtime/src/index.ts";
import { FRONT_LANE_BLOCKED_MISSION_CONTROL_ACTIONS } from "./front-lane-gate.ts";
import { blockedTaskIds, ready } from "./dispatch.ts";
import type { MissionWorkspacesService } from "./mission-workspaces.ts";
import type { RepoQueueService } from "./repo-queue.ts";
import type { WorkerWorktreesService } from "./worker-worktree.ts";

export interface ExecutiveControlCallbacks {
  pauseMission(missionId: MissionId, expectedEpoch: number): unknown;
  resumeMission(missionId: MissionId, expectedEpoch: number): unknown;
  cancelMission(missionId: MissionId, expectedEpoch: number): unknown;
  restoreMission?(missionId: MissionId, expectedEpoch: number, note?: string): unknown;
  respondApproval(response: ApprovalResponse): unknown;
  scheduleMission(missionId: MissionId): void;
  applyHeadPaused?(missionId: MissionId, draining: readonly DrainHandle[]): void;
  assertHeadResume?(missionId: MissionId, expectedEpoch: number): boolean;
  onHeadResumed?(missionId: MissionId, wasQueued: boolean): void;
}

const schema = (properties: Obj, required: readonly string[] = []): Obj => ({
  type: "object", properties, required: [...required], additionalProperties: false,
});

const controlActions = ["resume", "pause", "restore", "cancel", "cancel_task", "retry_task", "resolve_incident", "confirm_effects", "respond_approval"];
const controlFields = {
  taskId: { type: "string", description: "任务 ID（cancel_task / retry_task 必填）" },
  confirmWholeMission: { type: "boolean", description: "仅整盘取消项目使用，必须显式传 true" },
  targetApprovalId: { type: "string", description: "审批卡 ID（来自 pi.mission.inspect 返回的 pendingApprovals[].id；respond_approval 必填）" },
  decision: { type: "string", enum: ["approve", "reject", "answer"] },
  note: { type: "string" },
};
export const FRONT_MISSION_CONTROL: ToolDefinition = {
  name: "pi.mission.control",
  description: "项目操作：pause 暂停、restore 恢复误取消项目、cancel_task 取消单个任务、cancel 取消整个项目（需 confirmWholeMission: true，禁止传 taskId）、retry_task 重试失败任务、respond_approval 应答审批卡。",
  inputSchema: schema({
    action: { type: "string", enum: controlActions.filter(action => !FRONT_LANE_BLOCKED_MISSION_CONTROL_ACTIONS.has(action)) },
    projectId: { type: "string", description: "项目 ID（pause/restore/cancel/respond_approval 必填）" },
    ...controlFields,
  }, ["action"]),
};

export const EXECUTIVE_TOOL_DEFINITIONS: readonly ToolDefinition[] = Object.freeze([
  {
    name: "pi.missions.list",
    description: "只读查看 PiOS 内全部项目的实时状态、任务进度计数、未解决异常工单数、待审批数与工作目录（自动脱敏凭据）。",
    inputSchema: schema({
      limit: { type: "integer", minimum: 1, maximum: 40 },
    }),
  },
  {
    name: "pi.mission.inspect",
    description: "只读透视指定项目的完整任务树、负责人与模型、异常工单详情（含 failureKey/detail）、实时心跳、待处理审批卡及分支状态。",
    inputSchema: schema({
      id: { type: "string", description: "项目 ID（来自 pi.missions.list 返回的 id）" },
    }, ["id"]),
  },
  {
    name: "pi.mission.control",
    description: "受控调度项目或任务：支持 resume(恢复暂停项目)、pause(暂停)、restore(恢复误取消项目)、cancel_task(仅取消指定任务/过期任务，需 taskId)、cancel(整盘取消项目，需 confirmWholeMission: true，禁止传 taskId)、retry_task(重试失败任务)、resolve_incident(关闭异常工单)、confirm_effects(核实未知副作用)、respond_approval(应答审批卡)。",
    inputSchema: schema({
      action: {
        type: "string",
        enum: controlActions,
      },
      projectId: { type: "string", description: "项目 ID（来自 pi.missions.list 返回的 id；resume/pause/restore/cancel/confirm_effects/respond_approval 必填）" },
      ...controlFields,
      incidentId: { type: "string", description: "异常工单 ID（resolve_incident 必填）" },
      targetRunId: { type: "string", description: "运行记录 ID（来自 pi.mission.inspect 返回的 runsWithUnknownEffects[].id；confirm_effects 必填）" },

    }, ["action"]),
  },
]);

export const EXECUTIVE_TOOL_NAMES = new Set(EXECUTIVE_TOOL_DEFINITIONS.map(d => d.name));

function reqStr(args: Obj, field: string): string {
  const val = args[field];
  if (typeof val !== "string" || !val.trim()) throw new RuntimeError("invalid_" + field, "bad_request");
  return val.trim();
}

function optStr(args: Obj, field: string, maxLen = 500): string | undefined {
  const val = args[field];
  if (val === undefined || val === null || val === "") return undefined;
  if (typeof val !== "string" || val.length > maxLen) throw new RuntimeError("invalid_" + field, "bad_request");
  return val.trim() || undefined;
}

function missionTaskStatus(store: CompanyStore, tree: MissionTree, worktrees?: WorkerWorktreesService) {
  const unmerged = worktrees?.unmergedTaskIds(tree.root.id) ?? [];
  const superseded = new Set(store.findSupersededTaskIds(tree.root.id, unmerged));
  const active = tree.runs.filter(r => ["queued", "running", "waiting_approval", "draining"].includes(r.state));
  const runnable = new Set(ready(tree, new Set(store.pendingIncidentIds(tree.root.id)), {
    unmergedTaskIds: new Set(unmerged), blockedTaskIds: blockedTaskIds(store, tree), supersededTaskIds: superseded,
  }).flatMap(r => r.kind === "task" ? [r.taskId] : []));
  const occupied = new Map<TaskId, (typeof active)[number]>();
  for (const r of active) if (r.target.kind === "task" && r.missionEpoch === tree.root.epoch) occupied.set(r.target.taskId, r);
  return { superseded, runnable, occupied, inFlightRunCount: active.length };
}

export function invokeExecutiveTool(
  store: CompanyStore,
  name: string,
  args: Obj,
  controls?: ExecutiveControlCallbacks,
  missionWorkspaces?: MissionWorkspacesService,
  worktrees?: WorkerWorktreesService,
  repoQueue?: Pick<RepoQueueService, "snapshot">,
  front = false,
): ToolReply {
  if (front && name === "pi.mission.control" && typeof args.action === "string" &&
    FRONT_LANE_BLOCKED_MISSION_CONTROL_ACTIONS.has(args.action.trim()))
    throw new CompanyError("denied", "前台不能恢复项目、关闭异常工单或核实未知副作用");
  try {
    if (name === "pi.missions.list") {
      const limit = typeof args.limit === "number" && Number.isSafeInteger(args.limit)
        ? Math.min(Math.max(args.limit, 1), 40) : 20;
      const snap = store.getConsoleSnapshot(), queue = repoQueue?.snapshot();
      const missions = snap.missions.slice(-limit).reverse().map(m => {
        const tree = store.getMissionTree(m.id);
        const counts = { queued: 0, running: 0, review: 0, returned: 0, passed: 0, failed: 0, cancelled: 0 };
        const { superseded, runnable, occupied, inFlightRunCount } = missionTaskStatus(store, tree, worktrees);
        for (const t of tree.tasks) {
          if (superseded.has(t.id)) continue;
          const run = occupied.get(t.id);
          if (t.state === "queued" || t.state === "returned") {
            if (!runnable.has(t.id) && run?.state !== "queued") continue;
          } else if (t.state === "running" && !run) continue;
          counts[t.state]++;
        }
        const activeIncidents = tree.incidents.filter(i => i.state !== "resolved");
        const pendingApprovals = tree.approvals.filter(a => a.state === "pending");
        return {
          id: m.id,
          title: m.title,
          controlState: m.controlState,
          epoch: m.epoch,
          sourceMessageId: m.sourceMessageId,
          workspaceDir: missionWorkspaces?.dirForMission(m.id) ?? null,
          ...(queue?.[m.id] ? { queueEntry: queue[m.id] } : {}),
          taskCounts: counts, runnableTaskCount: runnable.size, inFlightRunCount, supersededTaskCount: superseded.size,
          activeIncidentCount: activeIncidents.length,
          ownerAttentionCount: activeIncidents.filter(i => i.escalatedTo === "owner").length,
          pendingApprovalCount: pendingApprovals.length,
          latestIncident: activeIncidents.at(-1)
            ? {
              id: activeIncidents.at(-1)!.id,
              kind: activeIncidents.at(-1)!.kind,
              failureKey: activeIncidents.at(-1)!.failureKey,
              escalatedTo: activeIncidents.at(-1)!.escalatedTo,
              detail: activeIncidents.at(-1)!.detail,
            } : null,
        };
      });
      return { value: { ok: true, count: missions.length, missions } };
    }

    if (name === "pi.mission.inspect") {
      const missionId = reqStr(args, "id") as MissionId;
      const tree = store.getMissionTree(missionId), queueEntry = repoQueue?.snapshot()[missionId];
      const depts = store.getDepartmentViews();
      const roleMap = new Map<string, { title: string; model: string }>();
      for (const d of depts) {
        for (const r of [d.head, ...d.specialists]) {
          roleMap.set(r.id, { title: r.profile.title, model: `${r.profile.modelRoute.provider}/${r.profile.modelRoute.model}` });
        }
      }
      const { superseded, runnable, inFlightRunCount } = missionTaskStatus(store, tree, worktrees);
      const nowMs = Date.now();
      return {
        value: {
          ok: true,
          mission: {
            id: tree.root.id,
            title: tree.root.title,
            goal: tree.root.goal,
            controlState: tree.root.controlState, inFlightRunCount,
            epoch: tree.root.epoch,
            rev: tree.root.rev,
            workspaceDir: missionWorkspaces?.dirForMission(tree.root.id) ?? null,
            ...(queueEntry ? { queueEntry } : {}),
          },
          tasks: tree.tasks.map(t => {
            const owner = roleMap.get(t.effectiveOwnerRoleId);
            const wt = worktrees?.forTask(t.id) ?? null;
            return {
              id: t.id,
              parentTaskId: t.parentTaskId,
              depth: t.depth,
              title: t.spec.title,
              state: t.state, superseded: superseded.has(t.id), runnable: runnable.has(t.id),
              rev: t.rev,
              ownerRoleId: t.effectiveOwnerRoleId,
              ownerTitle: owner?.title ?? t.effectiveOwnerRoleId,
              ownerModel: owner?.model ?? null,
              reviewNote: t.reviewNote,
              resultArtifactId: t.resultArtifactId,
              worktreeBranch: wt?.branch ?? null,
            };
          }),
          incidents: tree.incidents.slice(-20).map(i => ({
            id: i.id,
            taskId: i.taskId,
            runId: i.runId,
            kind: i.kind,
            severity: i.severity,
            state: i.state,
            failureKey: i.failureKey,
            escalatedTo: i.escalatedTo,
            detail: i.detail,
            resolutionNote: i.resolutionNote,
            createdAt: i.createdAt,
          })),
          heartbeats: tree.heartbeats.map(h => ({
            runId: h.runId,
            taskId: h.taskId,
            roleId: h.roleId,
            phase: h.phase,
            detail: h.detail,
            idleMs: Math.max(0, nowMs - h.lastHeartbeatAt),
          })),
          pendingApprovals: tree.approvals.filter(a => a.state === "pending").map(a => ({
            id: a.id,
            runId: a.runId,
            kind: a.kind,
            action: a.action,
            expiresAt: a.expiresAt,
          })),
          runsWithUnknownEffects: tree.runs
            .filter(r => r.pendingUnknownEffects.length > 0)
            .map(r => ({ id: r.id, state: r.state, failureKey: r.failureKey, pendingUnknownEffects: r.pendingUnknownEffects })),
        },
      };
    }

    if (name === "pi.mission.control") {
      if (!controls) return { value: { ok: false, error: "controls_unavailable" } };
      const action = reqStr(args, "action");
      const note = optStr(args, "note");
      switch (action) {
        case "resume": {
          const missionId = reqStr(args, "projectId") as MissionId;
          const root = store.getMission(missionId);
          if (root.controlState === "cancelled") throw new CompanyError("conflict", "项目已取消，请使用 action=restore 恢复");
          const resumed = controls.resumeMission(missionId, root.epoch);
          return { value: { ok: true, action, mission: resumed } };
        }
        case "pause": {
          const missionId = reqStr(args, "projectId") as MissionId;
          const root = store.getMission(missionId);
          const paused = controls.pauseMission(missionId, root.epoch);
          return { value: { ok: true, action, result: paused } };
        }
        case "restore": {
          const missionId = reqStr(args, "projectId") as MissionId;
          if (!controls.restoreMission) throw new CompanyError("unavailable", "恢复项目不可用");
          const root = store.getMission(missionId);
          return { value: { ok: true, action, mission: controls.restoreMission(missionId, root.epoch, note) } };
        }
        case "cancel_task": {
          const taskId = reqStr(args, "taskId") as TaskId;
          const task = store.ownerCancelTask(taskId, note);
          controls.scheduleMission(task.missionId);
          return { value: { ok: true, action, task } };
        }
        case "cancel": {
          if (args.taskId !== undefined)
            throw new CompanyError("bad_request", "禁止对子任务使用整盘 cancel，请改用 action='cancel_task' 并传 taskId");
          const id = reqStr(args, "projectId");
          if (store.hasTask(id as TaskId))
            throw new CompanyError("bad_request", "projectId 是任务 ID，请改用 action='cancel_task' 并传 taskId");
          if (args.confirmWholeMission !== true)
            throw new CompanyError("confirmation_required", "整盘取消需显式传 confirmWholeMission: true");
          const missionId = id as MissionId;
          const root = store.getMission(missionId);
          const cancelled = controls.cancelMission(missionId, root.epoch);
          return { value: { ok: true, action, mission: cancelled } };
        }
        case "retry_task": {
          const taskId = reqStr(args, "taskId") as TaskId;
          const task = store.ownerRetryTask(taskId, note);
          controls.scheduleMission(task.missionId);
          return { value: { ok: true, action, task } };
        }
        case "resolve_incident": {
          const incidentId = reqStr(args, "incidentId") as IncidentId;
          const resolved = store.ownerResolveIncident(incidentId, note);
          return { value: { ok: true, action, incident: resolved } };
        }
        case "confirm_effects": {
          const missionId = reqStr(args, "projectId") as MissionId;
          const runId = reqStr(args, "targetRunId") as RunId;
          const root = store.getMission(missionId);
          const confirmed = store.confirmEffects(missionId, root.epoch, runId, note ?? "派司已核实并确认该未知副作用状态");
          return { value: { ok: true, action, run: confirmed } };
        }
        case "respond_approval": {
          const missionId = reqStr(args, "projectId") as MissionId;
          const approvalId = reqStr(args, "targetApprovalId") as ApprovalId;
          const decision = reqStr(args, "decision");
          if (decision !== "approve" && decision !== "reject" && decision !== "answer") {
            throw new RuntimeError("invalid_decision", "bad_request");
          }
          const tree = store.getMissionTree(missionId);
          const pending = tree.approvals.find(a => a.id === approvalId && a.state === "pending");
          if (!pending) return { value: { ok: false, code: "not_found", error: "pending_approval_not_found" } };
          if (pending.kind === "outbound" && decision === "approve") {
            return { value: { ok: false, code: "denied", error: "outbound_approval_requires_owner" } };
          }
          const base = {
            id: pending.id,
            expectedEpoch: tree.root.epoch,
            targetRev: pending.targetRev,
            actionDigest: pending.actionDigest,
          };
          const response: ApprovalResponse = decision === "answer"
            ? { ...base, decision: "answer", answer: note ?? "" }
            : { ...base, decision, ...(note ? { note } : {}) };
          const card = controls.respondApproval(response);
          return { value: { ok: true, action, approval: card } };
        }
        default:
          return { value: { ok: false, error: "unknown_action" } };
      }
    }

    return { value: { ok: false, error: "unknown_executive_tool" } };
  } catch (error) {
    if (error instanceof CompanyError || error instanceof RuntimeError) {
      return { value: { ok: false, code: error.code, error: error.message } };
    }
    return { value: { ok: false, error: error instanceof Error ? error.message.slice(0, 200) : "executive_tool_failed" } };
  }
}
