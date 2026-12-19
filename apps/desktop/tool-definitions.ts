import { isHostDriverCommandName, isLearningCommandName, isSettingsCommandName, isToolsAdminCommandName,
  type ApprovalAction, type ApprovalKind, type RoleCommand } from "../../packages/contracts/src/index.ts";
import { isRegistryTool, type ExecutionTool } from "../../packages/tools/src/index.ts";
import type { RunContext, ToolDefinition } from "../../packages/runtime/src/index.ts";

type Fields = Record<string, unknown>;
const string = { type: "string" }, integer = { type: "integer", minimum: 1 };
const nonNegativeInteger = { type: "integer", minimum: 0 };
const choice = (...values: string[]) => ({ ...string, enum: values });
const list = (items: Fields) => ({ type: "array", items });
const schema = (properties: Fields, required = Object.keys(properties)) =>
  ({ type: "object", properties, required, additionalProperties: false });
const profile = schema({
  title: string, responsibilities: list(string), persona: string,
  modelRoute: schema({ provider: string, model: string, thinking: { type: ["string", "null"] }, fast: { type: "boolean" } }),
  skillRefs: list(string), toolCaps: list(string), workspaceTemplate: string, hireReason: string,
});
const task = schema({ title: string, instructions: string, criteriaIds: list(string) });
const assignment = schema({
  department: { anyOf: [schema({ reuse: string }),
    schema({ name: string, charter: string, kind: choice("project", "standing"), head: profile })] }, task,
});
const artifact = schema({ title: string, content: string, mediaType: string, kind: choice("draft", "deliverable") });
const acceptance = list(schema({ id: string, requirement: string, check: string }));
const catalog = new Map<string, ToolDefinition>();
function add(name: RoleCommand["kind"] | "task.retry" | "task.reassign" | "task.cancel_subtask" | "incident.escalate" | "incident.resolve" | "artifact.read" | "task.report_blocker",
  description: string, properties: Fields = {}, required = Object.keys(properties)) {
  catalog.set(name, { name, description, inputSchema: schema(properties, required) });
}
add("department.view", "列出部门、负责人和在岗员工的简要资料。");
add("mission.view", "查看本项目目标和部门任务进度。");
add("task.view", "查看本部本次交办的员工工作和待审结果。");
add("skill.read", "按名称只读加载已安装技能的完整说明正文；传入 path 时读取该技能目录下的相对附属文件。",
  { name: string, path: string }, ["name"]);
add("mission.open", "按老板目标开项目并一次分派给部门。原样保留硬约束和验收项；调用后本轮结束。",
  { mission: schema({ title: string, goal: string, hardConstraints: list(string), acceptance, assignments: list(assignment) }) });
add("department.assign", "给当前项目任命或增派部门。", { assignment });
add("department.archive", "已结清的部门方可封存。", { departmentId: string, expectedRev: integer });
add("role.configure", "发布直属下级岗位的下一版。", { roleId: string, expectedRev: integer, profile });
add("staffing.assign", "一次为本任务自主聘任或复用多名员工，派发可核验的工作。设好依赖后结束本轮，等待回报。",
  { assignments: list({ anyOf: [schema({ task, hire: profile }), schema({ task, roleId: string })] }) });
add("role.retire", "结束空闲员工的聘任。", { roleId: string, expectedRev: integer });
add("task.depend", "在开始前指定同组任务的先后顺序。", { prerequisite: string, dependent: string });
add("task.review", "逐项通过或退回直属任务。正式成品应先独立复核。", {
  taskId: string, expectedRev: integer, decision: choice("pass", "return"), note: string,
});
add("task.retry", "重新安排当前监管范围内可重试的任务；调用后由宿主在本轮结束后调度。",
  { taskId: string, note: string }, ["taskId"]);
add("task.report_blocker", "遇到文件边界、依赖阻塞或规格歧义时上报直属组长。", {
  blockerKind: choice("scope_request", "dependency", "ambiguous_spec"), reason: string, requestedPath: string,
}, ["blockerKind", "reason"]);
add("task.reassign", "将本部门任务改派给同部门员工；仅部门负责人可用。",
  { taskId: string, roleId: string, note: string }, ["taskId", "roleId"]);
add("task.cancel_subtask", "取消当前监管范围内尚可取消的下属任务。", { taskId: string, reason: string });
add("incident.escalate", "按组织层级升级事故；部门负责人只能升级给总经理，总经理只能升级给老板。",
  { incidentId: string, target: choice("executive", "owner"), summary: string });
add("incident.resolve", "解决当前监管范围内的事故。", { incidentId: string, note: string }, ["incidentId"]);
add("artifact.read", "按字节分页读取当前责任范围内的成品；文本按 UTF-8 安全边界返回，二进制只返回元数据。",
  { id: string, offsetBytes: nonNegativeInteger, maxBytes: { type: "integer", minimum: 256, maximum: 65_536 } }, ["id"]);
add("artifact.review", "独立复核下属提交的成品，记录真实依据。", { id: string, note: string });
add("artifact.submit", "交付本次实际内容；正式交付后当前尝试结束。", { artifact });
add("artifact.revise", "仅在当前任务上生成正式交付的新版本。", { parentId: string, artifact });
add("task.report", "选用本部门已通过的员工成品向总经理交活，结束本轮。", { result: string });
add("mission.complete", "全部部门通过时向老板交付一份已验收的正式成品，结束本轮。", { result: string });
add("approval.request", "向老板提问，回复不授权工具。实际工具授权由宿主按动作创建。", {
  approval: schema({ kind: choice("question"), action: schema({ summary: string, parameters: schema({}) }) }),
});

export type HostTool = ExecutionTool | ToolDefinition & Readonly<{
  /** No registered side effect may start without a host-classified, single-use approval. */
  authorization: "read" | ((args: Readonly<Fields>) => {
    kind: Exclude<ApprovalKind, "question" | "org">; action: ApprovalAction;
  });
  execute(ctx: RunContext, args: Readonly<Fields>): Promise<unknown>;
}>;

export function installedTools(extra: readonly HostTool[]) {
  const tools = new Map<string, HostTool>();
  const count: HostTool = {
    name: "text.count", description: "确定性统计文字字符数和行数。", inputSchema: schema({ text: string }),
    authorization: "read",
    async execute(_ctx, args) {
      if (typeof args.text !== "string") throw new Error("Expected text");
      return { characters: Array.from(args.text).length, lines: args.text.split(/\r?\n/).length };
    },
  };
  for (const tool of [count, ...extra]) {
    if (isLearningCommandName(tool.name) || isSettingsCommandName(tool.name) ||
      (isToolsAdminCommandName(tool.name) && !isRegistryTool(tool))) throw new Error("Owner command is not an execution tool");
    if (catalog.has(tool.name) || tools.has(tool.name)) throw new Error("Duplicate tool");
    tools.set(tool.name, tool);
  }
  return tools;
}

export function definitions(names: readonly string[], host: ReadonlyMap<string, HostTool>): ToolDefinition[] {
  return names.map(name => {
    const tool = catalog.get(name) ?? host.get(name);
    if (isHostDriverCommandName(name)) throw new Error("Owner command is not an execution tool");
    if (!tool) throw new Error("Unregistered tool");
    return { name, description: tool.description, inputSchema: tool.inputSchema };
  });
}

export function assertFields(tool: ToolDefinition, values: Fields) {
  const props = tool.inputSchema.properties;
  const required = tool.inputSchema.required;
  if (!props || typeof props !== "object" || Object.keys(values).some(k => !Object.hasOwn(props, k)) ||
    !Array.isArray(required) || required.some(k => typeof k !== "string" || !Object.hasOwn(values, k)))
    throw new Error("Malformed tool input");
}
