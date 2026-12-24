import { CompanyError, type CompanyStore } from "../../packages/company/src/index.ts";
import type { DrainHandle, IncidentId, MissionId, Run, TaskId } from "../../packages/contracts/src/index.ts";
import { RuntimeError, type Obj, type RunContext, type ToolDefinition, type ToolReply } from "../../packages/runtime/src/index.ts";
import { HEAD_SELF_SERVICE_TOOLS } from "../../packages/runtime/src/policy.ts";
import { safeErrorText, schema } from "./chat-tools-format.ts";
import type { WorkerWorktreesService } from "./worker-worktree.ts";

export interface HeadControlCallbacks {
  scheduleMission(missionId: MissionId): void;
  applyHeadPaused?(missionId: MissionId, draining: readonly DrainHandle[]): void;
  assertHeadResume?(missionId: MissionId, expectedEpoch: number): boolean;
  onHeadResumed?(missionId: MissionId, wasQueued: boolean): void;
}

const [inspect, resolveIncident, retryTask, reopenReview, control, retryClosure] = HEAD_SELF_SERVICE_TOOLS;
const idLimit = 160, textLimit = 500;
const string = (maxLength: number): Obj => ({ type: "string", minLength: 1, maxLength });
const projectIdField = { ...string(idLimit), description: "项目 ID；任务内可省略，直聊必填" };
const noteField = string(textLimit);
const actions = ["pause", "resume", "reschedule_department"] as const;

export const HEAD_TOOL_DEFINITIONS: readonly ToolDefinition[] = Object.freeze([
  { name: inspect, description: "只读查看本部门任务树、工单、心跳、分支与项目终审状态。",
    inputSchema: schema({ projectId: projectIdField }, []) },
  { name: resolveIncident, description: "实名关闭本部门可处理的软故障工单；不受理须老板核实的工单。",
    inputSchema: schema({ projectId: projectIdField, incidentId: string(idLimit), note: noteField }, ["incidentId"]) },
  { name: retryTask, description: "重排本部门失败或被退回的子任务。",
    inputSchema: schema({ projectId: projectIdField, taskId: string(idLimit), note: noteField }, ["taskId"]) },
  { name: reopenReview, description: "撤回本部门待审交付、保留历史成品并重新排队返工。",
    inputSchema: schema({ projectId: projectIdField, reason: noteField }, ["reason"]) },
  { name: control, description: "暂停或恢复单部门项目，或仅重排本部门任务。",
    inputSchema: schema({ projectId: projectIdField, action: { type: "string", enum: [...actions] }, note: noteField }, ["action"]) },
  { name: retryClosure, description: "在验收证据齐全、分支已合入且未熔断时续跑项目终审；不能代替终审结项。",
    inputSchema: schema({ projectId: projectIdField, note: noteField }, []) },
]);
export const HEAD_TOOL_NAMES: ReadonlySet<string> = new Set(HEAD_SELF_SERVICE_TOOLS);

function readText(args: Obj, field: string, maxLength: number, required: true): string;
function readText(args: Obj, field: string, maxLength: number): string | undefined;
function readText(args: Obj, field: string, maxLength: number, required = false): string | undefined {
  if (!required && !Object.hasOwn(args, field)) return undefined;
  const value = args[field];
  if (typeof value !== "string" || value.length > maxLength || !value.trim() || value.includes("\0")) {
    throw new RuntimeError(`invalid_${field}`, "bad_request");
  }
  return value.trim();
}

function checkFields(args: Obj, definition: ToolDefinition) {
  const props = definition.inputSchema.properties;
  if (typeof args !== "object" || args === null || Array.isArray(args) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(args)) ||
      Object.keys(args).some(field => !props || !Object.hasOwn(props, field))) {
    throw new RuntimeError("unexpected_tool_arguments", "bad_request");
  }
}

export function invokeHeadTool(store: CompanyStore, ctx: RunContext, run: Run, name: string, args: Obj,
  controls?: HeadControlCallbacks, worktrees?: WorkerWorktreesService): ToolReply {
  try {
    if (ctx.role.kind !== "head" || (ctx.target.kind !== "chat" && ctx.target.kind !== "task")) {
      throw new CompanyError("denied", "Department head task or chat required");
    }
    const definition = HEAD_TOOL_DEFINITIONS.find(tool => tool.name === name);
    if (!definition) throw new RuntimeError("unknown_head_tool", "bad_request");
    checkFields(args, definition);
    const projectId = readText(args, "projectId", idLimit) as MissionId | undefined;
    if (ctx.target.kind === "chat" && !projectId) throw new RuntimeError("invalid_projectId", "bad_request");
    const note = readText(args, "note", textLimit);
    switch (name) {
      case inspect: {
        const overview = store.getHeadMissionOverview(run.id, projectId);
        const taskIds = new Set([overview.headTask.id, ...overview.subtasks.map(t => t.id)]);
        const gitWorktrees = (worktrees?.forMission(overview.mission.id) ?? []).filter(w => taskIds.has(w.taskId))
          .map(({ taskId, branch, baseCommit, merged, rollbackRef }) => {
            let dirtyFiles: readonly string[] | null = null;
            try { dirtyFiles = merged ? [] : worktrees?.inspectWorktreeWip(taskId)?.dirtyFiles ?? null; }
            catch { /* An unavailable inspection is not proof of a clean worktree. */ }
            return { taskId, branch, baseCommit, merged, rollbackRef, ...(dirtyFiles?.length ? { dirtyFiles } : {}) };
          });
        return { value: { ok: true, ...overview, gitWorktrees } };
      }
      case resolveIncident: {
        const incidentId = readText(args, "incidentId", idLimit, true) as IncidentId;
        const incident = store.headResolveIncident(run.id, incidentId, note, projectId);
        if (controls && incident.missionId && store.getMissionTree(incident.missionId).root.controlState === "active") {
          controls.scheduleMission(incident.missionId);
        }
        return { value: { ok: true, incident } };
      }
      case retryTask: {
        const taskId = readText(args, "taskId", idLimit, true) as TaskId;
        const task = store.headRetryTask(run.id, taskId, note, projectId);
        controls?.scheduleMission(task.missionId);
        return { value: { ok: true, task } };
      }
      case reopenReview: {
        const task = store.headReopenReviewTask(run.id, readText(args, "reason", textLimit, true), projectId);
        controls?.scheduleMission(task.missionId);
        return { value: { ok: true, task } };
      }
      case control: {
        const action = readText(args, "action", idLimit, true);
        if (action === "pause") {
          const { mission, draining } = store.headPauseMission(run.id, projectId);
          controls?.applyHeadPaused?.(mission.id, draining);
          return { value: { ok: true, action, mission } };
        }
        if (action === "resume") {
          const overview = controls?.assertHeadResume && store.getHeadMissionOverview(run.id, projectId);
          const wasQueued = !!(overview?.isSingleDepartment && overview.mission.controlState === "paused" &&
            controls?.assertHeadResume?.(overview.mission.id, overview.mission.epoch));
          const mission = store.headResumeMission(run.id, projectId);
          if (controls?.onHeadResumed) controls.onHeadResumed(mission.id, wasQueued);
          else controls?.scheduleMission(mission.id);
          return { value: { ok: true, action, mission: store.getMission(mission.id) } };
        }
        if (action === "reschedule_department") {
          const result = store.headRescheduleDepartment(run.id, note, projectId);
          controls?.scheduleMission(result.missionId);
          return { value: { ok: true, action, ...result } };
        }
        throw new CompanyError("denied", "Unsupported department control action");
      }
      case retryClosure: {
        // Authorize before any Git lookup on a caller-supplied project; the mutation rechecks scope and safety.
        const targetMissionId = ctx.target.kind === "task" ? projectId ?? run.missionId : projectId;
        if (targetMissionId && worktrees) store.getHeadMissionOverview(run.id, projectId);
        const unmergedWorktreeTaskIds = targetMissionId && worktrees ? worktrees.unmergedTaskIds(targetMissionId) : [];
        const result = store.headRequestClosureRetry(run.id, note, projectId, { unmergedWorktreeTaskIds });
        controls?.scheduleMission(result.missionId);
        return { value: { ok: true, ...result } };
      }
      default:
        throw new RuntimeError("unknown_head_tool", "bad_request");
    }
  } catch (error) {
    if (error instanceof CompanyError || error instanceof RuntimeError) {
      return { value: { ok: false, denied: error.code === "denied", code: error.code, error: safeErrorText(error) } };
    }
    return { value: { ok: false, error: safeErrorText(error) } };
  }
}
