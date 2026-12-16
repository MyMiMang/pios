import { createHash } from "node:crypto";
import { CompanyError, type CompanyStore, type Disposition } from "../../packages/company/src/index.ts";
import type {
  ApprovalCard, ApprovalId, ModelPick, RoleCommand, Run, TaskId,
} from "../../packages/contracts/src/index.ts";
import { assertTool, RuntimeError, validateArguments, type RunContext, type Runtime,
  type ToolDefinition, type ToolReply } from "../../packages/runtime/src/index.ts";
import { branch, teams } from "./brief.ts";
import { assertFields, type HostTool } from "./tool-definitions.ts";

type Waiters = Map<ApprovalId, (reply: ApprovalCard) => void>;
export type ActiveAttempt = {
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
  advertised: readonly ToolDefinition[], installed: ReadonlyMap<string, HostTool>) {
  const { run } = active;
  const actor = run.id;
  let disposition: Disposition | undefined;
  let changed = false;
  const allowed = new Map(advertised.map(t => [t.name, t]));
  const check = (ctx: RunContext) => {
    ctx.abortSignal.throwIfAborted();
    if (ctx.runId !== actor || ctx.execSessionId !== run.execSessionId || ctx.instanceId !== store.instanceId ||
      ctx.companyId !== store.getCompany().id || ctx.roleId !== run.roleId || ctx.targetRev !== run.targetRev ||
      ctx.missionEpoch !== run.missionEpoch || ctx.roleVersionId !== run.roleVersionId || ctx.attempt !== run.attempt ||
      disposition) throw new CompanyError("denied", "Wrong session");
    checkAttempt(store, run);
  };
  function wait(ctx: RunContext, card: ApprovalCard) {
    return new Promise<ApprovalCard>((resolve, reject) => {
      const clean = () => {
        clearTimeout(timer);
        ctx.abortSignal.removeEventListener("abort", stop);
        waiters.delete(card.id);
      };
      const stop = () => { clean(); reject(new CompanyError("conflict", "Decision invalidated")); };
      const timer = setTimeout(stop, Math.max(1, card.expiresAt - Date.now() + 1));
      ctx.abortSignal.addEventListener("abort", stop, { once: true });
      waiters.set(card.id, reply => { clean(); resolve(reply); });
      if (ctx.abortSignal.aborted) stop();
    });
  }
  async function hostTool(ctx: RunContext, tool: HostTool, args: Record<string, unknown>): Promise<ToolReply> {
    if (ctx.depth !== 2 || !ctx.role.toolCaps.includes(tool.name))
      throw new CompanyError("denied", "Not a granted specialist capability");
    const action = Object.freeze(structuredClone(args));
    let token: string | null = null;
    if (tool.authorization !== "read") {
      const details = tool.authorization(action);
      const hash = createHash("sha256").update(JSON.stringify([tool.name, action])).digest("hex");
      const request = { ...details.action, parameters: { ...details.action.parameters, operation: tool.name, inputs: hash } };
      const card = store.createApproval({ runId: actor, kind: details.kind, action: request, expiresAt: Date.now() + 300_000 });
      const decision = await wait(ctx, card);
      if (decision.state !== "approved") return { value: { denied: true } };
      check(ctx);
      store.consumeApproval(decision.id, actor, details.kind, request);
      token = tool.name + ":" + decision.id;
      active.pending.add(token);
    }
    // No asynchronous gap between validating the live identity, consuming the ticket, and dispatch.
    check(ctx);
    assertTool(ctx, tool.name);
    const value = await tool.execute(ctx, action);
    if (token) active.pending.delete(token); // successful terminal acknowledgement only
    check(ctx);
    return { value };
  }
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
  async function invoke(ctx: RunContext, name: string, args: Record<string, unknown>): Promise<ToolReply> {
    check(ctx);
    if (active.pending.size) throw new CompanyError("conflict", "Unconfirmed prior action");
    assertTool(ctx, name);
    validateArguments(args);
    const spec = allowed.get(name);
    if (!spec) throw new CompanyError("denied", "Tool not advertised");
    assertFields(spec, args);
    const tool = installed.get(name);
    if (tool) return hostTool(ctx, tool, args);
    // Only schema-approved argument names flow into the domain validators. No actor argument is accepted.
    const cmd = { ...args, kind: name } as RoleCommand;
    switch (cmd.kind) {
      case "department.view": return { value: teams(store) };
      case "mission.view": return { value: branch(store, run.missionId!, null) };
      case "task.view": {
        if (run.target.kind !== "task") throw new CompanyError("denied", "Wrong target");
        return { value: branch(store, run.missionId!, run.target.taskId) };
      }
      case "mission.open":
        for (const d of cmd.mission.assignments ?? []) validateDepartment(d);
        return end({ type: "open", project: cmd.mission });
      case "department.assign":
        validateDepartment(cmd.assignment);
        changed = true;
        return { value: store.assignDepartment(actor, cmd.assignment) };
      case "department.archive":
        return { value: store.archiveDepartment(actor, cmd.departmentId, cmd.expectedRev) };
      case "role.configure":
        requireTools(runtime, cmd.profile.modelRoute);
        return { value: store.publishRoleVersion(actor, cmd.roleId, cmd.expectedRev, cmd.profile) };
      case "role.retire": return { value: store.retireRole(actor, cmd.roleId, cmd.expectedRev) };
      case "staffing.assign":
        for (const a of cmd.assignments) requireTools(runtime, a.hire ? a.hire.modelRoute : store.getRole(a.roleId).profile.modelRoute);
        changed = true;
        return { value: store.staffAndAssign(actor, cmd.assignments) };
      case "task.depend": return { value: store.addDependency(actor, cmd.prerequisite, cmd.dependent) };
      case "task.review": {
        // Do not let a supervisor substitute a status change for evidence on a worker's actual content.
        if (cmd.decision === "pass" && ctx.depth === 1) {
          const task = store.getTask(cmd.taskId);
          if (!ctx.missionId || run.target.kind !== "task" || task.parentTaskId !== run.target.taskId ||
              task.missionId !== ctx.missionId) throw new CompanyError("denied", "Wrong branch");
          const submitted = store.listArtifacts(ctx.missionId).find(a => a.id === task.resultArtifactId);
          if (!submitted || submitted.kind !== "deliverable" ||
              !["peer_reviewed", "owner_accepted"].includes(submitted.verificationLevel))
            throw new CompanyError("conflict", "Independent verification required");
        }
        const reviewed = store.reviewTask(actor, cmd.taskId, cmd.expectedRev, cmd.decision, cmd.note);
        changed = true;
        return { value: reviewed };
      }
      case "approval.request": {
        const a = cmd.approval;
        if (a.kind !== "question" || Object.keys(a).some(k => !["kind", "action"].includes(k)))
          throw new CompanyError("denied", "Tool authorization belongs to the host");
        const card = store.createApproval({ runId: actor, kind: "question", action: a.action, expiresAt: Date.now() + 300_000 });
        const response = await wait(ctx, card);
        check(ctx);
        return { value: { answered: response.state === "approved", answer: response.decisionNote } };
      }
      case "artifact.submit":
      case "artifact.revise": {
        const info = cmd.kind === "artifact.submit" ? store.submitArtifact(actor, cmd.artifact)
          : store.reviseDeliverable(actor, cmd.parentId, cmd.artifact);
        const verified = store.verifyArtifact(info.id, { level: "checked" });
        return info.kind === "draft" ? { value: verified } : end({ type: "finish", result: info.id });
      }
      case "artifact.review":
        return { value: store.verifyArtifact(cmd.id, { level: "peer_reviewed", reviewerRunId: actor, note: cmd.note }) };
      case "task.report": return end({ type: "finish", result: cmd.result });
      case "mission.complete": return end({ type: "complete", result: cmd.result });
      default: throw new CompanyError("denied", "Unknown command");
    }
  }

  function conclude(): Disposition {
    if (active.pending.size) throw new CompanyError("conflict", "Unconfirmed action");
    if (disposition) return disposition;
    if (run.target.kind === "chat") return { type: "finish" };
    const parent: TaskId | null = run.target.kind === "task" ? run.target.taskId : null;
    const children = store.getMissionTree(run.missionId!).tasks.filter(t => t.parentTaskId === parent);
    if (changed && children.some(c => c.state !== "passed" && c.state !== "review")) return { type: "yield" };
    throw new RuntimeError("missing_delivery", "conflict");
  }
  return { invoke, conclude };
}
