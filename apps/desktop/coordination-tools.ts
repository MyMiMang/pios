import { randomUUID } from "node:crypto";
import { CompanyError, type CompanyStore } from "../../packages/company/src/index.ts";
import type { ChatLane, DepartmentId, InboxMessage, MessageInput, MissionId, Run, RunId } from "../../packages/contracts/src/index.ts";
import { validateArguments, type Obj, type RunContext, type ToolDefinition, type ToolReply } from "../../packages/runtime/src/index.ts";
import type { createAsyncWork } from "./async-work.ts";
import { schema } from "./chat-tools-format.ts";
import type { MissionWorkspacesService } from "./mission-workspaces.ts";

const str = (maxLength: number) => ({ type: "string", minLength: 1, maxLength });
const enumeration = (...values: string[]) => ({ type: "string", enum: values });
const reasons = ["new_domain", "cross_department", "staffing", "complex_analysis"] as const;
const signals = ["failure", "blocker", "friction"] as const;
const categories = ["operation", "experience", "design"] as const;
const criterion = { id: str(80), requirement: str(1000), check: str(1000) };
const definition = (name: string, description: string, props: Obj, required?: string[]): ToolDefinition =>
  ({ name, description, inputSchema: schema(props, required) });
const definitions = [
  definition("pi.async_task.start", "简单问题直接回复；独立的只读文件、网页或工作区搜索用后台任务。", {
    taskKind: enumeration("file", "web", "workspace_search"), importId: str(32), url: str(2048),
    query: str(160), path: str(512), title: str(80),
  }, ["taskKind"]),
  definition("pi.async_task.list", "列出本对话话题的后台读取任务。", {}),
  definition("pi.async_task.cancel", "停止本对话话题的后台读取任务。", { id: str(80) }, ["id"]),
  definition("pi.brain.escalate", "前台把新领域、跨部门、组队或复杂分析交给大脑；每次运行仅一次，不等待结论。", {
    goal: str(3000), reason: enumeration(...reasons), context: str(5000),
  }, ["goal", "reason"]),
  definition("pi.standing.route", "先用 department.view 核实现有常设部门的职责与状态，再委派明确目标和验收标准。大脑独立规划与组队，不向前台回派。", {
    departmentId: str(100), title: str(120), goal: str(3000),
    hardConstraints: { type: "array", maxItems: 30, items: str(1000) },
    acceptance: { type: "array", minItems: 1, maxItems: 30, items: schema(criterion, ["id", "requirement", "check"]) },
    taskTitle: str(120), taskInstructions: str(5000), workspaceDir: str(1024),
  }, ["departmentId", "title", "goal", "hardConstraints", "acceptance", "taskTitle", "taskInstructions"]),
  definition("pi.diagnosis.record", "记录真实失败、阻塞或摩擦；大脑应区分运营、经验和设计，设计问题须提交待审核建议。", {
    signal: enumeration(...signals), category: enumeration(...categories), summary: str(1000),
    targetRunId: str(100), proposalTitle: str(120), proposalSuggestion: str(1000),
  }, ["signal", "category", "summary"]),
];
const escalation = "pi.brain.escalate";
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

export function createCoordinationTools(store: CompanyStore, work: ReturnType<typeof createAsyncWork>,
  workspaces: MissionWorkspacesService,
  controls: { submitMessage(input: MessageInput): InboxMessage; scheduleMission(id: MissionId): void; resolveWorkspaceRoot?(): string }) {
  const escalated = new Set<RunId>();
  const names = new Set(definitions.map(tool => tool.name));
  function invoke(ctx: RunContext, run: Run, name: string, args: Obj): ToolReply {
    validateArguments(args);
    validateArguments(args, 0, true);
    if (ctx.role.kind !== "executive" || ctx.target.kind !== "chat" || run.target.kind !== "chat" ||
        run.target.messageId !== ctx.target.messageId) return denied();
    ctx.abortSignal.throwIfAborted();
    const message = store.getMessage(run.target.messageId);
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
      case escalation: {
        keys(args, ["goal", "reason", "context"]);
        if ((message.chatLane ?? "front") !== "front" || escalated.has(run.id)) return denied();
        const reason = choice(args.reason, reasons);
        const goal = text(args.goal, 3000, true);
        const context = optional(args.context, 5000, true);
        const brain = controls.submitMessage({ clientId: `brain-escalate-${randomUUID()}`, segmentId, chatLane: "brain",
          content: `前台请求大脑独立规划与组队（${reason}）\n目标：${goal}${context ? `\n背景：${context}` : ""}`,
          attachments: message.attachments, ...(message.importedFiles ? { importedFiles: message.importedFiles } : {}) });
        escalated.add(run.id);
        return { value: { ok: true, escalated: true, brainMessageId: brain.id, effectiveModel: brain.executiveModelSnapshot } };
      }
      case "pi.standing.route": {
        keys(args, ["departmentId", "title", "goal", "hardConstraints", "acceptance", "taskTitle", "taskInstructions", "workspaceDir"]);
        const departmentId = text(args.departmentId, 100) as DepartmentId;
        if (!store.getDepartmentViews().some(d => d.id === departmentId && d.kind === "standing" && d.lifecycle === "active")) return denied();
        const title = text(args.title, 120);
        const goal = text(args.goal, 3000, true);
        const hardConstraints = items(args.hardConstraints, v => text(v, 1000, true));
        const acceptance = items(args.acceptance, v => {
          const a = keys(v, Object.keys(criterion));
          return { id: text(a.id, 80), requirement: text(a.requirement, 1000, true), check: text(a.check, 1000, true) };
        });
        if (!acceptance.length || new Set(acceptance.map(a => a.id)).size !== acceptance.length) return bad();
        const task = { title: text(args.taskTitle, 120), instructions: text(args.taskInstructions, 5000, true), criteriaIds: acceptance.map(a => a.id) };
        const dir = optional(args.workspaceDir, 1024);
        const fullAccess = store.fullAccessState().enabled;
        let requested = dir === undefined ? null : workspaces.validateRequested(dir, fullAccess);
        if (requested === null) {
          const deptDir = workspaces.dirForDepartment?.(departmentId) ?? null;
          if (deptDir) {
            try { requested = workspaces.validateRequested(deptDir, fullAccess); }
            catch { requested = null; }
          }
        }
        const routed = store.routeStanding({ kind: "standing", departmentId, mission: { title, goal, hardConstraints,
          acceptance, assignments: [{ department: { reuse: departmentId }, task }] } }, { clientId: `standing-route-${randomUUID()}`, content: goal, segmentId });
        if (!routed.mission) throw new CompanyError("integrity_error", "Standing route did not create a mission");
        const projectId = routed.mission.id;
        const workspace = workspaces.bindForMission(projectId, title, requested, fullAccess);
        controls.scheduleMission(projectId);
        return { value: { ok: true, route: "standing", projectId, departmentId, title, messageId: routed.message.id, workspaceDir: workspace.projectDir } };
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
  return { definitions, names, visible: (name: string, lane?: ChatLane) => name !== escalation || lane !== "brain",
    invoke, finishRun: (id: RunId) => { escalated.delete(id); } };
}
