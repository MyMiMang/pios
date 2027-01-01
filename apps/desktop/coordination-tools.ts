import { randomUUID } from "node:crypto";
import { CompanyError, type CompanyStore } from "../../packages/company/src/index.ts";
import type { ChatLane, DepartmentId, InboxMessage, MessageInput, Mission, MissionId, RoleId, RoleVersion, Run, RunId, TeamDispatchInput } from "../../packages/contracts/src/index.ts";
import { safeErrorText, schema } from "./chat-tools-format.ts";
import { validateArguments, type Obj, type RunContext, type ToolDefinition, type ToolReply } from "../../packages/runtime/src/index.ts";
import type { createAsyncWork } from "./async-work.ts";
import type { MissionWorkspacesService } from "./mission-workspaces.ts";
import { findStandingMentionedInText } from "./standing-guard.ts";

const str = (maxLength: number) => ({ type: "string", minLength: 1, maxLength });
const enumeration = (...values: string[]) => ({ type: "string", enum: values });
const reasons = ["new_domain", "cross_department", "staffing", "complex_analysis"] as const;
const signals = ["failure", "blocker", "friction"] as const;
const categories = ["operation", "experience", "design"] as const;
const criterion = { id: str(80), requirement: str(1000), check: str(1000) };
const array = (items: Obj, minItems = 0) => ({ type: "array", minItems, maxItems: 30, items });
const planFields = { title: str(120), goal: str(3000), hardConstraints: array(str(1000)), acceptance: array(schema(criterion), 1) };
const subtask = { key: str(80), roleId: str(100), title: str(120), instructions: str(5000),
  criteriaIds: array(str(80), 1), dependsOn: array(str(80)), qaVerification: { type: "boolean", const: true }, toolCaps: array(str(100)) };
const teamDispatch = "pi.team.dispatch", teamStatus = "pi.team.status";
const escalation = "pi.brain.escalate", brainSupplement = "pi.brain.supplement";
const supplementModes = ["append", "redirect"] as const;
export type BrainSupplementMode = typeof supplementModes[number];
export type BrainSupplementResult =
  | { ok: false; reason: "no_active_brain_task"; message: string }
  | { ok: true; mode: "append"; runId: RunId; delivered: "follow_up" | "queued" }
  | { ok: true; mode: "redirect"; runId: RunId; delivered: "steered" | "restarted" };
const definition = (name: string, description: string, props: Obj, required?: string[]): ToolDefinition =>
  ({ name, description, inputSchema: schema(props, required) });
const definitions = [
  definition("pi.async_task.start", "简单问题直接回复；独立的只读文件、网页或工作区搜索用后台任务。", {
    taskKind: enumeration("file", "web", "workspace_search"), importId: str(32), url: str(2048),
    query: str(160), path: str(512), title: str(80),
  }, ["taskKind"]),
  definition("pi.async_task.list", "列出本对话话题的后台读取任务。", {}),
  definition("pi.async_task.cancel", "停止本对话话题的后台读取任务。", { id: str(80) }, ["id"]),
  definition("pi.brain.escalate", "前台仅将新独立领域、跨组、扩编或重大统筹（complex_analysis）交给大脑；在 context 附相关组 ID、绑定目录与明确约束。组内复杂事项仍用 pi.standing.route。每次运行仅一次，不等待结论。", {
    goal: str(3000), reason: enumeration(...reasons), context: str(5000),
  }, ["goal", "reason"]),
  definition(brainSupplement, "把明确针对本话题大脑任务的补充静默转交；默认追加、不打断，仅明确改方向时用 redirect。", {
    supplement: str(5000), mode: { ...enumeration(...supplementModes), default: "append" },
  }, ["supplement"]),
  definition("pi.standing.route", "前台依在岗清单和 department.view 按职责直派原常设组，含复杂规划、疑难排查和外部方案对比。老板原话和本条附件自动随单传递，准确交代明确约束；目标和验收仅写初步业务意图及可观察结果，不定死路线。", {
    departmentId: str(100), title: str(120), goal: str(3000),
    hardConstraints: { type: "array", maxItems: 30, items: str(1000) },
    acceptance: { type: "array", minItems: 1, maxItems: 30, items: schema(criterion, ["id", "requirement", "check"]) },
    taskTitle: str(120), taskInstructions: str(5000), workspaceDir: str(1024),
  }, ["departmentId", "title", "goal", "hardConstraints", "acceptance", "taskTitle", "taskInstructions"]),
  definition(teamDispatch, "只给本组在岗专员创建实际项目与子任务。criteriaIds 要覆盖全部验收项，dependsOn 使用同批子任务的 key。先核实工作目录与角色；返回成功后才算派出。", {
    ...planFields, subtasks: array(schema(subtask, ["key", "roleId", "title", "instructions", "criteriaIds"]), 1),
  }),
  definition(teamStatus, "查看本组项目、子任务、正在执行的岗位和待确认审批。", {}),
  definition("pi.diagnosis.record", "记录真实失败、阻塞或摩擦；大脑应区分运营、经验和设计，设计问题须提交待审核建议。", {
    signal: enumeration(...signals), category: enumeration(...categories), summary: str(1000),
    targetRunId: str(100), proposalTitle: str(120), proposalSuggestion: str(1000),
  }, ["signal", "category", "summary"]),
];
const bad = (): never => { throw new CompanyError("bad_request", "Invalid coordination arguments"); };
const denied = (): never => { throw new CompanyError("denied", "Coordination tool unavailable for this chat"); };
function keys(value: unknown, allowed: readonly string[]): Obj {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some(k => !allowed.includes(k))) return bad();
  return value as Obj;
}
function text(value: unknown, max: number, multiline = false): string {
  if (typeof value !== "string" || !value.trim() || value.length > max ||
      /[\p{Cc}\p{Cf}]/u.test(multiline ? value.replaceAll(/[\n\r\t]/g, "") : value)) return bad();
  return value;
}
const optional = (v: unknown, max: number, multiline = false) => v === undefined ? undefined : text(v, max, multiline);
function choice<T extends string>(value: unknown, choices: readonly T[]): T {
  return choices.find(item => item === value) ?? bad();
}
function items<T>(value: unknown, map: (v: unknown) => T): T[] {
  if (!Array.isArray(value) || value.length > 30) return bad();
  return value.map(map);
}

export function teamProjectStatus(store: CompanyStore, dept: DepartmentId, includeCompleted = false) {
  return store.teamMissionIds(dept, includeCompleted).slice(0, includeCompleted ? 40 : 20).map(id => {
    const { root, tasks, runs, approvals, heartbeats, dependencies } = store.getMissionTree(id);
    const team = tasks.filter(t => t.departmentId === dept);
    const ids = new Set(team.map(t => t.id));
    const live = runs.flatMap(r => r.target.kind === "task" && ids.has(r.target.taskId) &&
      ["queued", "running", "waiting_approval", "draining"].includes(r.state) ? [{ runId: r.id, taskId: r.target.taskId,
        roleId: r.roleId, state: r.state, phase: heartbeats.find(b => b.runId === r.id)?.phase ?? null }] : []);
    return { id, title: root.title, state: root.controlState, resultArtifactId: root.resultArtifactId,
      tasks: team.map(t => ({ id: t.id, parentTaskId: t.parentTaskId, roleId: t.effectiveOwnerRoleId,
        title: t.spec.title, state: t.state, resultArtifactId: t.resultArtifactId })),
      dependencies: dependencies.filter(d => ids.has(d.prerequisite) && ids.has(d.dependent)), runs: live,
      approvals: approvals.filter(a => a.state === "pending" && a.taskId && ids.has(a.taskId))
        .map(a => ({ id: a.id, taskId: a.taskId, kind: a.kind, expiresAt: a.expiresAt, state: a.state })) };
  });
}

function projectPlan(args: Obj) {
  const acceptance = items(args.acceptance, v => {
    const a = keys(v, Object.keys(criterion));
    return { id: text(a.id, 80), requirement: text(a.requirement, 1000, true), check: text(a.check, 1000, true) };
  });
  if (!acceptance.length || new Set(acceptance.map(a => a.id)).size !== acceptance.length) return bad();
  return { title: text(args.title, 120), goal: text(args.goal, 3000, true),
    hardConstraints: items(args.hardConstraints, v => text(v, 1000, true)), acceptance };
}

export function routeWithWorkspace(store: CompanyStore, workspaces: MissionWorkspacesService | undefined,
  route: Parameters<CompanyStore["routeStanding"]>[0], message: Parameters<CompanyStore["routeStanding"]>[1],
  workspaceDir?: string, sourceRunId?: RunId, onOpened?: (id: MissionId) => Mission) {
  const bound = workspaceDir ?? workspaces?.dirForDepartment(route.departmentId, true) ?? null;
  if (bound !== null && !workspaces) throw new CompanyError("unavailable", "项目目录服务不可用");
  const full = store.fullAccessState().enabled;
  const requested = bound === null ? null : workspaces!.validateRequested(bound, full);
  let opened = false;
  const routed = store.routeStanding(route, message, workspaces ? root => {
    workspaces.bindForMission(root.id, root.title, requested, full);
    opened = true;
  } : undefined, sourceRunId);
  return opened && onOpened && routed.mission ? { ...routed, mission: onOpened(routed.mission.id) } : routed;
}

export function createCoordinationTools(store: CompanyStore, work: ReturnType<typeof createAsyncWork>,
  workspaces: MissionWorkspacesService,
  controls: { submitMessage(input: MessageInput): InboxMessage; submitBrainEscalation?(input: MessageInput): InboxMessage;
    scheduleMission(id: MissionId): void;
    onMissionOpened?(id: MissionId): Mission;
    supplementBrain?(segmentId: InboxMessage["segmentId"], supplement: string, mode: BrainSupplementMode): Promise<BrainSupplementResult>;
    resolveWorkspaceRoot?(): string; requireStaffModel?(route: RoleVersion["modelRoute"]): void }) {
  const escalated = new Set<RunId>();
  const names = new Set(definitions.map(tool => tool.name));
  function invoke(ctx: RunContext, run: Run, name: string, args: Obj): ToolReply | Promise<ToolReply> {
    validateArguments(args, 0, name !== teamDispatch);
    if (ctx.target.kind !== "chat" || run.target.kind !== "chat" || run.target.messageId !== ctx.target.messageId) return denied();
    ctx.abortSignal.throwIfAborted();
    const message = store.getMessage(run.target.messageId);
    if (message.ephemeral || !visible(name, message.chatLane, ctx.role.kind)) return denied();
    if (name === teamDispatch || name === teamStatus) {
      const team = store.getRole(ctx.roleId);
      if (team.kind !== "head" || team.status !== "active") return denied();
      const dept = store.getDepartmentViews(team.departmentId)[0];
      if (!dept || dept.head.id !== team.id || dept.lifecycle !== "active") return denied();
      if (name === teamStatus) {
        keys(args, []);
        return { value: { ok: true, departmentId: dept.id, projects: teamProjectStatus(store, dept.id, true) } };
      }
      try {
        keys(args, [...Object.keys(planFields), "subtasks"]);
        const full = store.fullAccessState().enabled;
        const bound = workspaces.dirForDepartment(dept.id, true);
        if (!bound) throw new CompanyError("conflict", "本组尚未绑定工作目录");
        const workspaceDir = workspaces.validateRequested(bound, full);
        const subtasks: TeamDispatchInput["subtasks"] = items(args.subtasks, item => {
          const s = keys(item, Object.keys(subtask)), roleId = text(s.roleId, 100) as RoleId;
          if (s.qaVerification !== undefined && s.qaVerification !== true) throw new CompanyError("bad_request", "qaVerification must be true");
          const worker = dept.specialists.find(p => p.id === roleId && p.status === "active");
          if (!worker) throw new CompanyError("denied", "只能派给本组在岗专员");
          controls.requireStaffModel?.(worker.profile.modelRoute);
          return { key: text(s.key, 80), roleId, title: text(s.title, 120), instructions: text(s.instructions, 5000, true),
            criteriaIds: items(s.criteriaIds, v => text(v, 80)),
            ...(s.dependsOn !== undefined ? { dependsOn: items(s.dependsOn, v => text(v, 80)) } : {}),
            ...(s.qaVerification === true ? { qaVerification: true as const } : {}), ...(s.toolCaps !== undefined ? { toolCaps: items(s.toolCaps, v => text(v, 100)) } : {}) };
        });
        const { root, parent, subtasks: assigned, created } = store.dispatchTeam(run.id, { ...projectPlan(args), subtasks }, root => {
          workspaces.bindForMission(root.id, root.title, workspaceDir, full);
        });
        if (created && controls.onMissionOpened) controls.onMissionOpened(root.id);
        else controls.scheduleMission(root.id);
        return { value: { ok: true, created, projectId: root.id, taskId: parent.id,
          workspaceDir: workspaces.dirForMission(root.id), subtasks: assigned.map(t => ({ taskId: t.id, roleId: t.ownerRoleId })) } };
      } catch (error) { return { value: { ok: false, error: safeErrorText(error) } }; }
    }
    const { segmentId } = message;
    switch (name) {
      case "pi.async_task.start": {
        const title = optional(args.title, 80);
        const titled = title === undefined ? {} : { title };
        const started = ({ id, kind, phase }: ReturnType<typeof work.create>) => ({ value: { ok: true, id, kind, phase,
          title: title ?? { file: "读取导入文件", web: "查看网页", workspace_search: "搜索工作区" }[kind] } });
        if (args.taskKind === "web") {
          keys(args, ["taskKind", "url", "title"]);
          return started(work.create(segmentId, { kind: "web", url: text(args.url, 2048), ...titled }, message.id));
        }
        if (args.taskKind === "workspace_search") {
          keys(args, ["taskKind", "query", "path", "title"]);
          const path = optional(args.path, 512);
          return started(work.create(segmentId, { kind: "workspace_search", query: text(args.query, 160),
            ...(path === undefined ? {} : { path }), ...titled }, message.id, controls.resolveWorkspaceRoot?.() ?? ctx.workspaceRoot));
        }
        if (args.taskKind !== "file") return bad();
        keys(args, ["taskKind", "importId", "query", "title"]);
        const id = text(args.importId, 32);
        const query = optional(args.query, 160);
        const other = !message.ephemeral ? store.listSegmentMessages(segmentId, 100).filter(m =>
          !m.ephemeral && (m.chatLane ?? "front") === (message.chatLane ?? "front") && m.importedFiles?.length &&
          store.getRoleVersion(m.executiveRoleVersionId).roleId === ctx.role.roleId) : [];
        const file = [message, ...other].flatMap(m => m.importedFiles ?? []).find(ref => ref.id === id);
        if (!file) return denied();
        return started(work.create(segmentId, { kind: "file", file, ...(query === undefined ? {} : { query }), ...titled }, message.id));
      }
      case "pi.async_task.list":
        keys(args, []);
        return { value: work.list(segmentId) };
      case "pi.async_task.cancel":
        keys(args, ["id"]);
        return { value: work.cancel(text(args.id, 80), segmentId) };
      case brainSupplement: {
        keys(args, ["supplement", "mode"]);
        if (!controls.supplementBrain) return denied();
        const mode = args.mode === undefined ? "append" : choice(args.mode, supplementModes);
        return controls.supplementBrain(segmentId, text(args.supplement, 5000, true), mode).then(value => ({ value }));
      }
      case escalation: {
        keys(args, ["goal", "reason", "context"]);
        const reason = choice(args.reason, reasons);
        const goal = text(args.goal, 3000, true);
        const context = optional(args.context, 5000, true);
        if (reason === "new_domain") {
          const match = findStandingMentionedInText(store, workspaces, `${goal}\n${context ?? ""}`);
          if (match) return { value: { ok: false,
            error: `目录「${match.workspaceDir}」已绑定常设组「${match.name}」（ID：${match.id}），不能按新领域升级。组内事项（含复杂规划）请调用 pi.standing.route，传入该 departmentId 交回原组。`,
            standingDepartment: match } };
        }
        if (escalated.has(run.id)) return denied();
        const escalationPayload: MessageInput = {
          clientId: `brain-escalate-${randomUUID()}`, segmentId, chatLane: "brain", replyToId: message.id,
          content: `前台规划上下文（仅作辅助，不替代老板原话）（${reason}）\n目标：${goal}${context ? `\n背景：${context}` : ""}`,
          attachments: message.attachments, ...(message.importedFiles ? { importedFiles: message.importedFiles } : {}),
        };
        const brain = controls.submitBrainEscalation
          ? controls.submitBrainEscalation(escalationPayload)
          : store.acceptBrainEscalation(escalationPayload).message;
        escalated.add(run.id);
        return { value: { ok: true, escalated: true, brainMessageId: brain.id, effectiveModel: brain.executiveModelSnapshot } };
      }
      case "pi.standing.route": {
        keys(args, ["departmentId", "title", "goal", "hardConstraints", "acceptance", "taskTitle", "taskInstructions", "workspaceDir"]);
        const departmentId = text(args.departmentId, 100) as DepartmentId;
        if (!store.getDepartmentViews().some(d => d.id === departmentId && d.kind === "standing" && d.lifecycle === "active")) return denied();
        const plan = projectPlan(args);
        const task = { title: text(args.taskTitle, 120), instructions: text(args.taskInstructions, 5000, true),
          criteriaIds: plan.acceptance.map(a => a.id) };
        try {
          const routed = routeWithWorkspace(store, workspaces, { kind: "standing", departmentId,
            mission: { ...plan, assignments: [{ department: { reuse: departmentId }, task }] } },
          { clientId: message.clientId, content: message.content, segmentId, attachments: message.attachments,
            ...(message.importedFiles ? { importedFiles: message.importedFiles } : {}) }, optional(args.workspaceDir, 1024), run.id, controls.onMissionOpened);
          if (!routed.mission) throw new CompanyError("integrity_error", "Standing route did not create a mission");
          const projectId = routed.mission.id;
          if (!controls.onMissionOpened) controls.scheduleMission(projectId);
          return { value: { ok: true, route: "standing", projectId, departmentId, title: routed.mission.title,
            messageId: routed.message.id, workspaceDir: workspaces.dirForMission(projectId) } };
        } catch (error) { return { value: { ok: false, error: safeErrorText(error) } }; }
      }
      case "pi.diagnosis.record": {
        keys(args, ["signal", "category", "summary", "targetRunId", "proposalTitle", "proposalSuggestion"]);
        const targetRunId = (optional(args.targetRunId, 100) ?? run.id) as RunId;
        const proposalTitle = optional(args.proposalTitle, 120);
        const proposalSuggestion = optional(args.proposalSuggestion, 1000, true);
        return { value: store.submitDiagnosis({ targetRunId, signal: choice(args.signal, signals),
          category: choice(args.category, categories), summary: text(args.summary, 1000, true),
          ...(proposalTitle === undefined ? {} : { proposalTitle }), ...(proposalSuggestion === undefined ? {} : { proposalSuggestion }) }) };
      }
      default: return bad();
    }
  }
  function visible(name: string, lane?: ChatLane, role: RoleVersion["kind"] = "executive") {
    const effLane = lane ?? "front";
    if (name === teamDispatch || name === teamStatus) return role === "head";
    if (role !== "executive") return false;
    if (name === brainSupplement) return effLane === "front" && Boolean(controls.supplementBrain);
    if (name === escalation || name === "pi.standing.route") return effLane === "front";
    if (name === "pi.diagnosis.record") return effLane === "brain";
    return true;
  }
  return { definitions, names, visible, invoke, finishRun: (id: RunId) => { escalated.delete(id); } };
}
