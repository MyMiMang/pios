import { resolveMissionQaTarget } from "./qa-target.ts";
import { collectMissionDeliveryFacts } from "./mission-delivery-facts.ts";
import type { ApprovalTrustStore } from "./approval-trust.ts";
import { toolDispatcher } from "./tool-dispatch.ts";
import { CompanyError, type CompanyStore, type Disposition } from "../../packages/company/src/index.ts";
import {
  isParallelReadOnlyCall, type ApprovalCard, type ApprovalId, type ArtifactId, type ContextBudgetSnapshot, type ContextDiagnosticSummary, type IncidentEscalationTarget,
  type IncidentId, type MissionId, type ModelPick, type RoleCommand, type RoleId, type Run, type RunPhase, type TaskId,
} from "../../packages/contracts/src/index.ts";
import { assertTool, isExecutiveManagementTool, RuntimeError, validateArguments, type RunContext, type Runtime,
  type ToolDefinition, type ToolReply } from "../../packages/runtime/src/index.ts";
import { isObj } from "../../packages/runtime/src/guard.ts";
import type { PiSkillsAdapter } from "../../packages/pi-adapter/src/index.ts";
import { partitionNonGitScopes } from "../../packages/platform/src/git-collab.ts";
import { assertCleanSyntax, assertNamesAllowed } from "../../packages/platform/src/hard-guard/index.ts";
import { branch, teams } from "./brief.ts";
import { requestHeadDecision } from "./head-decisions.ts";
import { executeHostHandoff, executeTaskHandoff, type HostHandoffState } from "./context-handoff.ts";
import type { ChatToolsService } from "./chat-tools.ts";
import type { GuardedHostOverlay } from "./host-action-executor.ts";
import { HEAD_TOOL_NAMES } from "./head-tools.ts";
import { MEMORY_FORGET, memoryToolNames } from "./memory-tools.ts";
import { RUNTIME_OPS_NAMES } from "./runtime-ops-tools.ts";
import { STAGE_PRESENT_TOOL_NAME } from "./stage-cards.ts";
import { canYieldForRunningChildren, evaluateInlineScopeRequest } from "./self-heal.ts";
import type { MissionWorkspacesService } from "./mission-workspaces.ts";
import { findStandingByWorkspaceDir, type StandingTeamSummary } from "./standing-guard.ts";
import { assertFields, type HostTool } from "./tool-definitions.ts";
import type { WorkerWorktreesService } from "./worker-worktree.ts";

type Waiters = Map<ApprovalId, (reply: ApprovalCard) => void>;

const scopeControl = /\p{Cc}/u;
function normalizeScopePath(value: unknown): string | null {
  if (typeof value !== "string" || scopeControl.test(value)) return null;
  const path = value.trim().replaceAll("\\", "/").replace(/^(?:\.\/)+/, "").replace(/\/+$/, "");
  if (!path || path.length > 260 || path.startsWith("/") || /^[a-zA-Z]:/.test(path)) return null;
  const normalized = path.split("/").filter(part => part && part !== ".").join("/");
  if (!normalized) return null;
  try { assertCleanSyntax(normalized); } catch { return null; }
  return normalized;
}
function grantedScopePath(value: unknown): string {
  const path = normalizeScopePath(value);
  if (!path || path.split("/").some(part => /^\.(?:git|agents)$/i.test(part)))
    throw new CompanyError("bad_request", "Invalid granted path");
  try { assertNamesAllowed(path); }
  catch { throw new CompanyError("bad_request", "Invalid granted path"); }
  return path;
}

export class ReviewPolicyViolation extends CompanyError {
  constructor() { super("conflict", "Independent verification required"); }
}
export class StandingWorkspaceConflict extends CompanyError {
  readonly recoveryKind = "standing_workspace_conflict";
  constructor(team: StandingTeamSummary) {
    super("conflict", `目录「${team.workspaceDir}」已绑定常设组「${team.name}」（ID：${team.id}），不可新建小组。` +
      `请在 assignment 的 department.reuse 填入该 ID，或由前台调用 pi.standing.route 交回原组。`);
  }
}
export class BlockerReportedError extends Error {
  readonly blockerKind: "scope_request" | "dependency" | "ambiguous_spec";
  readonly reason: string;
  readonly requestedPath: string | undefined;
  constructor(blockerKind: "scope_request" | "dependency" | "ambiguous_spec", reason: string, requestedPath?: string) {
    super("blocker_" + blockerKind);
    this.name = "BlockerReportedError";
    this.blockerKind = blockerKind; this.reason = reason; this.requestedPath = requestedPath;
  }
}
export type ActiveAttempt = {
  effects?: Map<string, import("./local-write-reconcile.ts").PendingEffect>;
  diagnostics?: () => ContextDiagnosticSummary | undefined;
  run: Run; controller: AbortController; pending: Set<string>; ended: Promise<void>;
};
export function checkAttempt(s: CompanyStore, r: Run) {
  const current = s.getRun(r.id);
  if (current.state !== "running" || current.execSessionId !== r.execSessionId ||
    current.missionEpoch !== r.missionEpoch || current.targetRev !== r.targetRev || current.roleVersionId !== r.roleVersionId)
    throw new CompanyError("conflict", "Execution no longer running");
  if (r.missionId) {
    const root = s.getMission(r.missionId);
    if (root.controlState !== "active" || root.epoch !== r.missionEpoch) throw new CompanyError("paused", "Project sealed");
  }
}
export function requireTools(runtime: Runtime, selection: ModelPick) {
  const caps = runtime.roleCapabilities(selection);
  if (!caps.supportsTools || !caps.supportsAbort) throw new RuntimeError("role_requires_tools", "denied");
}

export function createGateway(store: CompanyStore, runtime: Runtime, active: ActiveAttempt, waiters: Waiters,
  advertised: readonly ToolDefinition[], installed: ReadonlyMap<string, HostTool>, piSkills?: PiSkillsAdapter,
  chatTools?: ChatToolsService, fixedProxy?: () => string | null, heartbeat?: (phase: RunPhase) => void,
  worktrees?: WorkerWorktreesService, missionWorkspaces?: MissionWorkspacesService,
  scheduleMission?: (id: MissionId) => void, budget?: () => ContextBudgetSnapshot | undefined,
  toolConclusions?: () => readonly string[], trustStore?: ApprovalTrustStore, readonlySandboxVerified = false, expectedQaRoleIds?: readonly string[]) {
  const { run } = active;
  const actor = run.id;
  let disposition: Disposition | undefined;
  let requestedMissionWorkspace: string | null = null;
  let changed = false, escalated = false, deliveryReminderSent = false;
  const readArtifacts = new Map<ArtifactId, string>();
  const inspectedBranches = new Set<TaskId>();
  const allowed = new Map(advertised.map(t => [t.name, t]));
  const check = (ctx: RunContext) => {
    ctx.abortSignal.throwIfAborted();
    if (ctx.runId !== actor || ctx.execSessionId !== run.execSessionId || ctx.instanceId !== store.instanceId ||
      ctx.companyId !== store.getCompany().id || ctx.roleId !== run.roleId || ctx.targetRev !== run.targetRev ||
      ctx.missionId !== run.missionId ||
      ctx.missionEpoch !== run.missionEpoch || ctx.roleVersionId !== run.roleVersionId || ctx.attempt !== run.attempt ||
      disposition) throw new CompanyError("denied", "Wrong session");
    checkAttempt(store, run);
  };
  function wait(ctx: RunContext, card: ApprovalCard) {
    heartbeat?.("waiting_approval");
    return new Promise<ApprovalCard>((resolve, reject) => {
      const clean = () => {
        clearTimeout(timer);
        ctx.abortSignal.removeEventListener("abort", stop);
        waiters.delete(card.id);
      };
      const stop = () => { clean(); reject(new CompanyError("conflict", "Decision invalidated")); };
      const timer = setTimeout(stop, Math.max(1, card.expiresAt - Date.now() + 1));
      ctx.abortSignal.addEventListener("abort", stop, { once: true });
      waiters.set(card.id, reply => { clean(); heartbeat?.("tool"); resolve(reply); });
      if (ctx.abortSignal.aborted) stop();
    });
  }
  const hostTool = toolDispatcher(store, active, check, wait, chatTools, trustStore,
    () => worktrees?.forRun(run.id) ?? missionWorkspaces?.dirForMission(run.missionId) ?? null);
  function end(result: Disposition): ToolReply {
    disposition = result;
    return { terminal: true, value: { accepted: true } };
  }
  function validateDepartment(d: Extract<RoleCommand, { kind: "department.assign" }>["assignment"]) {
    if ("reuse" in d.department) {
      const dept = store.getDepartmentViews().find(x => x.id === (d.department as { reuse: string }).reuse);
      if (!dept) throw new CompanyError("not_found", "Unknown department");
      requireTools(runtime, dept.head.profile.modelRoute);
    } else requireTools(runtime, d.department.head.modelRoute);
  }
  function pendingGit(parent?: TaskId) {
    if (!worktrees || !run.missionId) return [];
    const passed = new Set(store.getMissionTree(run.missionId).tasks.filter(t => t.depth === 2 &&
      t.state === "passed" && (parent === undefined || t.parentTaskId === parent)).map(t => t.id));
    return worktrees.forMission(run.missionId).flatMap(entry => {
      if (entry.merged || !passed.has(entry.taskId)) return [];
      const info = { taskId: entry.taskId, branch: entry.branch };
      try { return worktrees.inspectTaskReadOnly(entry.taskId, 1024).branchHead === entry.baseCommit ? [] : [info]; }
      catch { return [{ ...info, reason: "branch_inspection_failed" }]; }
    });
  }
  // Owner takeover/stop use a separate control lane. Only approved-as-local reads may overlap here.
  let activeReads = 0, activeWrite = false;
  async function invoke(ctx: RunContext, name: string, args: Record<string, unknown>): Promise<ToolReply> {
    const parallelRead = isParallelReadOnlyCall(name, args);
    if (activeWrite || (!parallelRead && activeReads > 0)) throw new CompanyError("busy", "Action in progress");
    if (parallelRead) activeReads++;
    else activeWrite = true;
    try {
      check(ctx);
      heartbeat?.("tool");
      return await perform(ctx, name, args);
    } finally {
      if (parallelRead) activeReads--;
      else activeWrite = false;
      if (!activeWrite && activeReads === 0 && !ctx.abortSignal.aborted && store.getRun(actor).state === "running") heartbeat?.("thinking");
    }
  }
  async function perform(ctx: RunContext, name: string, args: Record<string, unknown>): Promise<ToolReply> {
    check(ctx);
    if (active.pending.size) throw new CompanyError("conflict", "Unconfirmed prior action");
    assertTool(ctx, name);
    const isHeadTaskTool = ctx.target.kind === "task" && ctx.role.kind === "head" && HEAD_TOOL_NAMES.has(name);
    const stage = name === STAGE_PRESENT_TOOL_NAME;
    const isChatDirect = Boolean(chatTools?.hasChatTool(name)) &&
      (ctx.target.kind === "chat" || (ctx.target.kind === "mission" && (stage || name === MEMORY_FORGET || RUNTIME_OPS_NAMES.has(name))) || isHeadTaskTool);
    // This is the employee being managed, not an actor supplied by the model. Nested identities stay guarded.
    const bindings = name === "pi.org.manage" && typeof args.roleId === "string"
      ? Object.fromEntries(Object.entries(args).filter(([key]) => key !== "roleId")) : args;
    try { validateArguments(bindings, 0, name !== "pi.team.dispatch" && (installed.has(name) || isChatDirect)); }
    catch (error) {
      if (stage && error instanceof RuntimeError)
        return { value: { ok: false, code: "bad_request", reason: "卡片参数含有未允许的字段或数据。" } };
      throw error;
    }
    const spec = allowed.get(name);
    if (!spec) throw new CompanyError("denied", "Tool not advertised");
    // These tools validate their own exact schema without echoing untrusted argument keys.
    if (!stage && !RUNTIME_OPS_NAMES.has(name) && !HEAD_TOOL_NAMES.has(name) && !isExecutiveManagementTool(name)) assertFields(spec, args);
    if (isChatDirect && chatTools) {
      const reply = await chatTools.invokeChatTool(ctx, run, name, args, fixedProxy?.() ?? null,
        card => waiters.get(card.id)?.(card), () => check(ctx));
      if (isHeadTaskTool && name !== "pi.team.inspect" && isObj(reply.value) && reply.value.ok === true) changed = true;
      return reply;
    }
    if (run.target.kind === "mission" && memoryToolNames.has(name)) {
      const tool = installed.get(name);
      if (ctx.role.kind !== "executive" || !tool || !("execute" in tool)) throw new CompanyError("denied", "Memory tool unavailable");
      return { value: await tool.execute(ctx, args) };
    }
    if (name === "task.request_decision") return end(requestHeadDecision(store, run, args, toolConclusions?.()));
    if (name === "task.handoff") return end(executeTaskHandoff(store, run, args, worktrees, budget?.(), toolConclusions?.()));
    if (name === "task.report_blocker") {
      if (run.target.kind !== "task") throw new CompanyError("denied", "Blockers require a task run");
      const blockerKind = args.blockerKind;
      const reason = args.reason;
      const requestedPath = args.requestedPath;
      if (blockerKind !== "scope_request" && blockerKind !== "dependency" && blockerKind !== "ambiguous_spec")
        throw new CompanyError("bad_request", "Invalid blocker kind");
      if (typeof reason !== "string" || !reason.trim() || reason.length > 1500 || /[\u0000-\u001f\u007f]/.test(reason))
        throw new CompanyError("bad_request", "Invalid blocker reason");
      if (requestedPath !== undefined && (typeof requestedPath !== "string" || requestedPath.length > 260 || /[\u0000-\u001f\u007f]/.test(requestedPath)))
        throw new CompanyError("bad_request", "Invalid blocker path");
      if (ctx.depth === 2 && blockerKind === "scope_request" && typeof requestedPath === "string" && requestedPath.trim() && run.missionId) {
        const verdict = evaluateInlineScopeRequest({ tree: store.getMissionTree(run.missionId),
          task: store.getTask(run.target.taskId), requestedPath, reason: reason.trim(),
          autoApprovedScopes: store.listAutoApprovedScopes(run.missionId) });
        if (verdict.approved) {
          store.recordAutoScopeApproval(actor, requestedPath, verdict.grantedPath, reason.trim());
          return { value: { ok: true, approved: true, autoApproved: true, grantedPath: verdict.grantedPath,
            message: `已自动核验与并行任务无写入冲突，原地放行路径「${verdict.grantedPath}」，请继续执行并交付。` } };
        }
      }
      throw new BlockerReportedError(blockerKind, reason.trim(), requestedPath);
    }
    if (name === "task.approve_scope") {
      const role = store.getRoleVersion(run.roleVersionId);
      if (run.target.kind !== "task" || role.kind !== "head")
        throw new CompanyError("denied", "Only department heads may approve scope");
      const parentId = run.target.taskId;
      const tree = store.getMissionTree(run.missionId!);
      const incident = tree.incidents.find(i => i.id === args.incidentId);
      const task = tree.tasks.find(t => t.id === args.taskId);
      const parent = tree.tasks.find(t => t.id === parentId);
      if (!task || !parent || task.parentTaskId !== parentId || task.departmentId !== parent.departmentId)
        throw new CompanyError("denied", "Foreign task");
      if (!incident || incident.state === "resolved" || incident.kind !== "conflict" ||
        incident.detail.blockerKind !== "scope_request" || incident.taskId !== task.id || task.state !== "failed")
        throw new CompanyError("conflict", "Invalid scope request");
      const grantedPath = grantedScopePath(args.grantedPath);
      const note = args.note;
      if (typeof note !== "string" || !note.trim() || note.length > 500 || scopeControl.test(note))
        throw new CompanyError("bad_request", "Invalid approval note");

      const scopes = tree.tasks.flatMap(t => {
        if (t.parentTaskId !== parentId || t.id === task.id || t.state === "passed" || t.state === "cancelled") return [];
        const paths = new Set<string>();
        for (const i of tree.incidents) {
          if (i.taskId !== t.id || i.detail.blockerKind !== "scope_request") continue;
          const path = normalizeScopePath(i.detail.requestedPath);
          if (path) paths.add(path);
        }
        for (const match of (t.reviewNote ?? "").matchAll(/补充范围「([^」]+)」/g)) {
          const path = normalizeScopePath(match[1]);
          if (path) paths.add(path);
        }
        return paths.size ? [{ taskId: t.id, paths: [...paths] }] : [];
      });
      scopes.push({ taskId: task.id, paths: [grantedPath] });
      const partition = partitionNonGitScopes(scopes);
      if (!partition.ok)
        return { value: { approved: false, reason: "scope_conflict", grantedPath, conflicts: partition.conflicts } };

      store.resolveIncident(actor, incident.id, `已核验无冲突并自动秒批扩权范围「${grantedPath}」：${note}`);
      const retried = store.retryTask(actor, task.id, `组长已自动核验无冲突并放行补充范围「${grantedPath}」：${note}`);
      changed = true;
      return { value: { approved: true, grantedPath, task: retried } };
    }
    if (name === "task.git_diff" || name === "task.git_merge" || name === "task.git_rollback") {
      if (!worktrees) throw new CompanyError("unavailable", "Git worktrees unavailable");
      const role = store.getRoleVersion(run.roleVersionId);
      if (run.target.kind !== "task" || role.kind !== "head" || !run.missionId)
        throw new CompanyError("denied", "Only department heads may inspect or merge task branches");
      const parentId = run.target.taskId;
      const targetTask = store.getTask(args.taskId as TaskId);
      const parent = store.getTask(parentId);
      if (targetTask.missionId !== run.missionId || targetTask.parentTaskId !== parentId ||
          targetTask.departmentId !== parent.departmentId)
        throw new CompanyError("denied", "Foreign task");
      if (name === "task.git_diff") {
        const result = worktrees.inspectTask(targetTask.id, typeof args.maxBytes === "number" ? args.maxBytes : undefined);
        inspectedBranches.add(targetTask.id);
        return { value: result };
      }
      if (name === "task.git_merge") {
        if (targetTask.state !== "passed")
          throw new CompanyError("conflict", "Task must pass task.review before merging into main workspace");
        const outcome = await worktrees.mergeTask(targetTask.id);
        if (outcome.merged) {
          changed = true;
          scheduleMission?.(run.missionId);
        }
        return { value: outcome };
      }
      const rolled = worktrees.rollbackTask(targetTask.id);
      changed = true;
      return { value: rolled };
    }
    const tool = installed.get(name);
    if (tool) return hostTool(ctx, tool, args);
    // Only schema-approved argument names flow into the domain validators. No actor argument is accepted.
    if (name === "task.retry") {
      changed = true;
      return { value: store.retryTask(actor, args.taskId as TaskId, args.note as string | undefined) };
    }
    if (name === "task.reassign") {
      changed = true;
      return { value: store.reassignTask(actor, args.taskId as TaskId, args.roleId as RoleId, args.note as string | undefined) };
    }
    if (name === "task.cancel_subtask") {
      changed = true;
      const cancelled = store.cancelSubtask(actor, args.taskId as TaskId, args.reason as string);
      worktrees?.cleanupTask(args.taskId as TaskId);
      return { value: cancelled };
    }
    if (name === "incident.escalate") {
      const value = store.escalateIncident(actor, args.incidentId as IncidentId, args.target as IncidentEscalationTarget, args.summary as string);
      escalated = true;
      return { value };
    }
    if (name === "incident.resolve") {
      changed = true;
      return { value: store.resolveIncident(actor, args.incidentId as IncidentId, args.note as string | undefined) };
    }
    if (name === "artifact.read") {
      const result = store.readArtifactSegment(actor, args.id as ArtifactId,
        typeof args.offsetBytes === "number" ? args.offsetBytes : undefined,
        typeof args.maxBytes === "number" ? args.maxBytes : undefined);
      readArtifacts.set(result.id, result.contentHash);
      return { value: result };
    }
    const cmd = { ...args, kind: name } as RoleCommand;
    switch (cmd.kind) {
      case "department.view": return { value: teams(store, undefined, missionWorkspaces) };
      case "mission.view": return { value: branch(store, run.missionId!, null) };
      case "task.view": {
        if (run.target.kind !== "task") throw new CompanyError("denied", "Wrong target");
        return { value: branch(store, run.missionId!, run.target.taskId) };
      }
      case "mission.origin_read": {
        return { value: store.readMissionOriginSegment(actor, {
          ...(cmd.target !== undefined ? { target: cmd.target } : {}),
          ...(cmd.supplementCursor !== undefined ? { supplementCursor: cmd.supplementCursor } : {}),
          ...(cmd.offsetChars !== undefined ? { offsetChars: cmd.offsetChars } : {}),
          ...(cmd.maxChars !== undefined ? { maxChars: cmd.maxChars } : {}),
        }) };
      }
      case "skill.read": {
        if (!piSkills) throw new CompanyError("not_found", "Skills unavailable");
        return { value: piSkills.readSkill(cmd.name, cmd.path) };
      }
      case "mission.open": {
        const rawMission = cmd.mission as typeof cmd.mission & { workspaceDir?: unknown };
        const { workspaceDir, ...cleanMission } = rawMission;
        let validatedDir: string | null = null;
        if (workspaceDir !== undefined) {
          if (typeof workspaceDir !== "string" || !workspaceDir.trim()) {
            throw new CompanyError("bad_request", "Invalid mission workspaceDir");
          }
          validatedDir = missionWorkspaces
            ? missionWorkspaces.validateRequested(workspaceDir, store.fullAccessState().enabled)
            : workspaceDir.trim();
        }
        if (validatedDir === null && missionWorkspaces) {
          const first = cleanMission.assignments?.[0]?.department;
          if (first && "reuse" in first) {
            const deptDir = missionWorkspaces.dirForDepartment?.(first.reuse) ?? null;
            if (deptDir) {
              try { validatedDir = missionWorkspaces.validateRequested(deptDir, store.fullAccessState().enabled); }
              catch { validatedDir = null; }
            }
          }
        }
        const assignments = cleanMission.assignments ?? [];
        if (assignments.some(d => isObj(d?.department) && !("reuse" in d.department))) {
          const match = findStandingByWorkspaceDir(store, missionWorkspaces, validatedDir);
          if (match) throw new StandingWorkspaceConflict(match);
        }
        for (const d of assignments) validateDepartment(d);
        requestedMissionWorkspace = validatedDir;
        return end({ type: "open", project: cleanMission });
      }
      case "department.assign": {
        if (isObj(cmd.assignment?.department) && !("reuse" in cmd.assignment.department)) {
          const match = findStandingByWorkspaceDir(store, missionWorkspaces, missionWorkspaces?.dirForMission(run.missionId));
          if (match) throw new StandingWorkspaceConflict(match);
        }
        validateDepartment(cmd.assignment);
        changed = true;
        return { value: store.assignDepartment(actor, cmd.assignment) };
      }
      case "department.archive":
        return { value: store.archiveDepartment(actor, cmd.departmentId, cmd.expectedRev) };
      case "role.configure": {
        const current = store.getRole(cmd.roleId).profile.modelRoute;
        const next = cmd.profile.modelRoute;
        if (current.provider !== next.provider || current.model !== next.model || current.thinking !== next.thinking || current.fast !== next.fast)
          throw new CompanyError("denied", "Only the owner may change an existing role's model");
        requireTools(runtime, next);
        return { value: store.publishRoleVersion(actor, cmd.roleId, cmd.expectedRev, cmd.profile) };
      }
      case "role.retire": return { value: store.retireRole(actor, cmd.roleId, cmd.expectedRev) };
      case "staffing.assign":
        for (const a of cmd.assignments) requireTools(runtime, a.hire ? a.hire.modelRoute : store.getRole(a.roleId).profile.modelRoute);
        changed = true;
        return { value: store.staffAndAssign(actor, cmd.assignments) };
      case "task.depend": return { value: store.addDependency(actor, cmd.prerequisite, cmd.dependent) };
      case "task.review": {
        if (args.autoMerge !== undefined && typeof args.autoMerge !== "boolean")
          throw new CompanyError("bad_request", "Invalid autoMerge flag");
        // Do not let a supervisor substitute a status change for evidence on a worker's actual content.
        if (cmd.decision === "pass" && ctx.depth === 1) {
          const task = store.getTask(cmd.taskId);
          if (!ctx.missionId || run.target.kind !== "task" || task.parentTaskId !== run.target.taskId ||
              task.missionId !== ctx.missionId) throw new CompanyError("denied", "Wrong branch");
          const submitted = store.listArtifacts(ctx.missionId).find(a => a.id === task.resultArtifactId);
          if (!submitted || submitted.kind !== "deliverable" ||
              !["peer_reviewed", "owner_accepted"].includes(submitted.verificationLevel))
            throw new ReviewPolicyViolation();
        }
        const reviewed = store.reviewTask(actor, cmd.taskId, cmd.expectedRev, cmd.decision, cmd.note,
          worktrees && run.missionId ? worktrees.forMission(run.missionId).filter(entry => !entry.merged).map(entry => entry.taskId) : undefined);
        changed = true;
        if (cmd.decision === "pass" && ctx.depth === 1 && worktrees && run.missionId &&
            (args.autoMerge === true || (args.autoMerge !== false && inspectedBranches.has(cmd.taskId)))) {
          const entry = worktrees.forTask(cmd.taskId);
          if (entry && !entry.merged) {
            const outcome = await worktrees.mergeTask(cmd.taskId);
            if (outcome.merged) {
              scheduleMission?.(run.missionId);
              return { value: { ...reviewed, autoMerge: outcome } };
            }
            return { value: { ...reviewed, autoMerge: outcome, mergeBlocked: true, conflicts: outcome.conflicts,
              error: "任务已通过复核，但自动合并受阻，暂未放行下游任务，请核查后执行 task.git_merge" } };
          }
        }
        return { value: reviewed };
      }
      case "approval.request": {
        const a = cmd.approval;
        if (a.kind !== "question" || Object.keys(a).some(k => !["kind", "action"].includes(k)))
          throw new CompanyError("denied", "Tool authorization belongs to the host");
        const card = store.createApproval({ runId: actor, kind: "question", action: a.action, expiresAt: Date.now() + 300_000 });
        const response = await wait(ctx, card);
        check(ctx);
        return { value: response.state === "approved" ? { answered: true, answer: response.decisionNote } : { answered: false } };
      }
      case "artifact.submit":
      case "artifact.revise": {
        if (cmd.artifact.kind === "deliverable" && run.target.kind === "task" && worktrees?.forTask(run.target.taskId)) {
          try { worktrees.syncTaskBranch(run.target.taskId, `pios(deliverable): ${cmd.artifact.title}`); }
          catch { return { value: { ok: false, error: "无法保存专员分支；请核对 Git 工作区后重试交稿。" } }; }
        }
        const info = cmd.kind === "artifact.submit" ? store.submitArtifact(actor, cmd.artifact)
          : store.reviseDeliverable(actor, cmd.parentId, cmd.artifact);
        const verified = store.verifyArtifact(info.id, { level: "checked" });
        if (info.kind === "deliverable" && ctx.role.kind === "specialist") return end({ type: "finish", result: info.id });
        return { value: verified };
      }
      case "artifact.review": {
        const info = store.getArtifact(cmd.id);
        if (/^(?:text\/|application\/json)/i.test(info.mediaType) && info.sizeBytes > 8_192 &&
            readArtifacts.get(info.id) !== info.contentHash) {
          throw new CompanyError("conflict",
            "Read full artifact via artifact.read before reviewing deliverables larger than 8 KiB");
        }
        return { value: store.verifyArtifact(cmd.id, { level: "peer_reviewed", reviewerRunId: actor, note: cmd.note }) };
      }
      case "qa.record": {
        if (!run.missionId || !ctx.qaVerification || !readonlySandboxVerified) throw new CompanyError("denied", "QA run required");
        const qa = resolveMissionQaTarget(store, run.missionId, missionWorkspaces, undefined, expectedQaRoleIds);
        if (!qa.enforced || (qa.dirtyFilesCount && cmd.state === "passed") || (cmd.buildHash !== undefined && cmd.buildHash !== qa.identity.buildHash))
          throw new CompanyError("conflict", "QA build mismatch or dirty worktree");
        return { value: store.recordQaVerificationForRun(actor, { ...qa.identity, state: cmd.state, evidence: cmd.evidence ?? {}, readonlySandboxVerified,
          ...(expectedQaRoleIds ? { expectedQaRoleIds } : {}), ...(cmd.supersedeStale === true ? { supersedeStale: true } : {}),
          ...(cmd.failureCauseKey !== undefined ? { failureCauseKey: cmd.failureCauseKey } : {}) }) };
      }
      case "task.report":
      case "mission.complete": {
        if (cmd.kind === "task.report" && args.completeMission !== undefined && typeof args.completeMission !== "boolean")
          throw new CompanyError("bad_request", "completeMission must be boolean");
        const direct = cmd.kind === "task.report" && args.completeMission === true;
        const unmerged = pendingGit(run.target.kind === "task" ? run.target.taskId : undefined);
        if (unmerged.length) return { value: { ok: false, reason: "unmerged_worktrees", unmerged,
          error: "仍有专员分支未合入或无法核验。请由组长先 task.git_diff、task.git_merge，再上报或交付。" } };
        const qa = (direct || cmd.kind === "mission.complete") && run.missionId
          ? resolveMissionQaTarget(store, run.missionId, missionWorkspaces, cmd.result, expectedQaRoleIds) : undefined;
        if (qa?.enforced && qa.dirtyFilesCount) throw new CompanyError("conflict", "QA requires clean worktree");
        const qaRequirement = qa?.enforced ? qa.requirement : undefined;
        const ready = direct ? store.preflightHeadDirectCompletion(actor, cmd.result, qaRequirement) : cmd.kind === "task.report"
          ? store.preflightTaskReport(actor, cmd.result) : store.preflightMissionCompletion(actor, cmd.result, qaRequirement);
        if (!ready.ok) {
          const error = ready.reason === "invalid_result_artifact_id"
            ? "result 必须传入已验收正式成品的 artifactId（UUID），不能传总结正文；汇报文字请直接写在回复正文。请从以下可用成品 ID 中选择，或先调用 artifact.submit 提交正式成品后再传入返回的 id。"
            : ready.error;
          return { value: { ...ready, error } };
        }
        if ((direct || cmd.kind === "mission.complete") && run.missionId && !deliveryReminderSent) {
          const { requiredMissingItems } = collectMissionDeliveryFacts(store, run.missionId, ready.result, missionWorkspaces);
          if (requiredMissingItems.length) {
            deliveryReminderSent = true;
            return { value: { ok: false, reason: "delivery_checklist_incomplete", missingItems: requiredMissingItems,
              error: "还有立项时要求的交付没齐。能补就先补；确实补不了，再次提交会结项，但会在回执中如实说明。" } };
          }
        }
        return end({ type: direct ? "complete_direct" : cmd.kind === "task.report" ? "finish" : "complete", result: ready.result, ...(qaRequirement ? { qaRequirement } : {}) });
      }
      default: throw new CompanyError("denied", "Unknown command");
    }
  }

  function canYield(hasSupplement: boolean): boolean {
    if (run.target.kind === "chat" || !run.missionId) return false;
    if (hasSupplement || escalated) return true;
    const parent = run.target.kind === "task" ? run.target.taskId : null;
    const tree = store.getMissionTree(run.missionId);
    return (changed && tree.tasks.some(t => t.parentTaskId === parent && !["passed", "cancelled"].includes(t.state))) ||
      canYieldForRunningChildren(tree, run);
  }

  async function voiceHost(name: "pi.host.screen" | "pi.host.input" | "pi.host.app", args: Record<string, unknown>,
    signal: AbortSignal, generation?: string, options?: Readonly<{ userIntent?: string; onOverlay?: GuardedHostOverlay }>): Promise<ToolReply> {
    signal.throwIfAborted(); active.controller.signal.throwIfAborted();
    checkAttempt(store, run);
    if (activeWrite || activeReads > 0 || active.pending.size) throw new CompanyError("busy", "Action in progress");
    if (disposition || !chatTools || run.target.kind !== "chat" ||
        !store.getMessage(run.target.messageId).clientId.startsWith("voice-mode:") ||
        (name !== "pi.host.screen" && !generation)) throw new CompanyError("denied", "Wrong voice step");
    activeWrite = true;
    try { return await chatTools.guardedHost(run, signal, name, args, generation, options); }
    finally { activeWrite = false; }
  }

  function adoptHostHandoff(state: HostHandoffState): boolean {
    if (disposition || activeWrite || activeReads > 0 || active.pending.size) return false;
    checkAttempt(store, run);
    disposition = executeHostHandoff(store, run, state, worktrees);
    return true;
  }

  function conclude(hasSupplement = false): Disposition {
    if (activeWrite || activeReads > 0 || active.pending.size) throw new CompanyError("conflict", "Unconfirmed action");
    if (disposition) return disposition;
    if (run.target.kind === "chat") {
      if (store.revisionSource(run.target.messageId)) throw new RuntimeError("revision_not_assigned", "conflict");
      return { type: "finish" };
    }
    if (canYield(hasSupplement)) return { type: "yield" };
    throw new RuntimeError("missing_delivery", "conflict");
  }
  return { invoke, voiceHost, adoptHostHandoff, conclude, isHandoffSettled: () => disposition?.type === "handoff" || disposition?.type === "await_decision",
    wouldMissDelivery: (hasSupplement = false) => !disposition && run.target.kind !== "chat" && !canYield(hasSupplement),
    pendingUnmerged: () => pendingGit(run.target.kind === "task" ? run.target.taskId : undefined),
    requestedWorkspaceDir: () => requestedMissionWorkspace };
}
