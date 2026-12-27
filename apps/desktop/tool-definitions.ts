import { CompanyError } from "../../packages/company/src/index.ts";
import { isHostDriverCommandName, isLearningCommandName, isSettingsCommandName, isStageCardCommandName,
  isToolsAdminCommandName, type ApprovalAction, type ApprovalKind, type RoleCommand } from "../../packages/contracts/src/index.ts";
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
const resultId = { ...string, description: "必须是已验收的正式成品 artifactId（UUID），取自 task.view / mission.view 的 resultArtifactId，或本轮 artifact.submit 返回的正式成品 id。严禁传入交付总结正文；汇报文字请直接写在回复正文。" };
const acceptance = list(schema({ id: string, requirement: string, check: string }));
const catalog = new Map<string, ToolDefinition>();
function add(name: RoleCommand["kind"] | "task.retry" | "task.reassign" | "task.cancel_subtask" | "incident.escalate" | "incident.resolve" | "artifact.read" | "task.report_blocker" | "task.handoff" | "task.approve_scope" | "task.git_diff" | "task.git_merge" | "task.git_rollback",
  description: string, properties: Fields = {}, required = Object.keys(properties)) {
  catalog.set(name, { name, description, inputSchema: schema(properties, required) });
}
add("department.view", "列出部门、负责人和在岗员工的简要资料。");
add("mission.view", "查看本项目目标和部门任务进度。");
add("task.view", "查看本部本次交办的员工工作和待审结果。");
add("skill.read", "按名称只读加载已安装技能的完整说明正文；传入 path 时读取该技能目录下的相对附属文件。",
  { name: string, path: string }, ["name"]);
add("mission.open", "立项前先核实真实环境、配置、资源和核心痛点，不照搬会堵死正常使用的过时约束。复杂分析命中常设组时用 department.reuse 保留原组 ID，并传该组绑定的 workspaceDir，不新建临时组。保留老板确认的硬约束和验收项；acceptance 必须含最终使用场景下真实主路径跑通的可核验标准，不以假桩、模拟或仅拒错代替。组长上报 blocker_ambiguous_spec 时先按事实复核，确有硬伤则调整方案或请老板拍板，不照错前提开工。部门任务 criteriaIds 并集须覆盖全部 acceptance。无绑定目录的独立项目可留空 workspaceDir。调用后本轮结束。",
  { mission: schema({ title: string, goal: string, hardConstraints: list(string), acceptance, assignments: list(assignment), workspaceDir: string },
    ["title", "goal", "hardConstraints", "acceptance", "assignments"]) });
add("department.assign", "给当前项目任命或增派部门。", { assignment });
add("department.archive", "已结清的部门方可封存。", { departmentId: string, expectedRev: integer });
add("role.configure", "发布直属下级岗位的下一版。", { roleId: string, expectedRev: integer, profile });
add("staffing.assign", "拆分前做前提体检，核实目标、硬约束和规则是否矛盾，以及真实主路径能否用。有根本硬伤先用 task.report_blocker（ambiguous_spec）提供事实与建议，不派活。优先复用本组常设专员，禁止为单任务或任务编号建临时岗；需要并行就同岗多任务并发，划定各任务独占文件白名单。代码任务按需查 docs/CODE_MAP.md 并写明落点文件与写入边界。派单须说明真实主路径如何验，不能只用假桩。子任务 criteriaIds 并集须覆盖部门任务的全部 criteriaIds（含分派与复核），否则无法 task.report。设好依赖后结束本轮，等待回报。",
  { assignments: list({ anyOf: [schema({ task, hire: profile }), schema({ task, roleId: string })] }) });
add("role.retire", "结束空闲员工的聘任。", { roleId: string, expectedRev: integer });
add("task.depend", "在开始前指定同组任务的先后顺序。", { prerequisite: string, dependent: string });
add("task.review", "逐项通过或退回直属任务，必须提供 taskId、expectedRev、decision、note。正式成品应先独立复核。", {
  taskId: string, expectedRev: integer, decision: choice("pass", "return"), note: string, autoMerge: { type: "boolean" },
}, ["taskId", "expectedRev", "decision", "note"]);
add("task.retry", "重新安排当前监管范围内可重试的任务；调用后由宿主在本轮结束后调度。",
  { taskId: string, note: string }, ["taskId"]);
add("task.handoff", "在上下文临界时保存进展和当前任务分支；结束本次尝试，交由新尝试继续。不是正式交稿。",
  { summary: string, done: list(string), tested: list(string), remaining: list(string), nextStep: string });
add("task.report_blocker", "向直属上级上报阻塞：专员报组长，组长报总控大脑。先核对真实现场；派单前提、硬约束或既有规则有根本硬伤、使真实主路径不可用时，立即用 ambiguous_spec 叫停，reason 写事实依据和改法。不盲做、不用假桩掩盖缺陷。文件边界和依赖阻塞用对应类别。", {
  blockerKind: choice("scope_request", "dependency", "ambiguous_spec"), reason: string, requestedPath: string,
}, ["blockerKind", "reason"]);
add("task.approve_scope", "核验员工通过 task.report_blocker 发起的范围扩展申请与同组并行任务无路径冲突后，自动解单并重试放行该员工任务；有冲突则返回冲突任务列表，不覆盖并行同事。", {
  incidentId: string, taskId: string, grantedPath: string, note: string,
});
add("task.git_diff", "查看本部门指定子任务在其独立 Git worktree 分支上的真实变更文件列表与 Diff（先自动提交未暂存工作区修改）。", {
  taskId: string, maxBytes: { type: "integer", minimum: 256, maximum: 1_048_576 },
}, ["taskId"]);
add("task.git_merge", "将本部门已通过 task.review 验收的子任务独立 Git 分支安全合并回已绑定主仓（--no-ff，遇冲突自动中止并保留现场，成功后生成本地回退点并清理临时 worktree）。", {
  taskId: string,
});
add("task.git_rollback", "使用已记录的本地回退点将本部门指定子任务的最近一次主仓合并原子回退。", {
  taskId: string,
});
add("task.reassign", "将本部门任务改派给同部门员工；仅部门负责人可用。",
  { taskId: string, roleId: string, note: string }, ["taskId", "roleId"]);
add("task.cancel_subtask", "取消当前监管范围内尚可取消的下属任务。", { taskId: string, reason: string });
add("incident.escalate", "按组织层级升级事故；部门负责人只能升级给总经理，总经理只能升级给老板。",
  { incidentId: string, target: choice("executive", "owner"), summary: string });
add("incident.resolve", "解决当前监管范围内的事故。", { incidentId: string, note: string }, ["incidentId"]);
add("artifact.read", "按字节分页读取当前责任范围内的成品；文本按 UTF-8 安全边界返回，二进制只返回元数据。",
  { id: string, offsetBytes: nonNegativeInteger, maxBytes: { type: "integer", minimum: 256, maximum: 65_536 } }, ["id"]);
add("artifact.review", "独立复核下属提交的成品，记录真实依据。", { id: string, note: string });
add("artifact.submit", "提交本次实际内容。专员提交正式成品即进入验收；组长和总控大脑先取得成品 id，再用它上报或结项。", { artifact });
add("artifact.revise", "仅可修订自己当前任务产出的正式成品；组长不可直接修订专员成品，须派专员修改或用 task.report 上报已通过成品。", { parentId: string, artifact });
add("task.report", "验收项全部覆盖、下属通过且分支合入后上报。仅单组项目可加 completeMission: true 直接交付（先在回复正文写验收总结）；多组项目省略该字段，交总控终审。" + resultId.description,
  { result: resultId, completeMission: { type: "boolean" } }, ["result"]);
add("mission.complete", "各部门任务通过且验收项全部覆盖后，使用已通过的部门成品或本轮提交的正式成品结项；无部门时须有老板验收。仅传 result，" + resultId.description, { result: resultId });
add("approval.request", "向老板提问，回复不授权工具。实际工具授权由宿主按动作创建。", {
  approval: schema({ kind: choice("question"), action: schema({ summary: string, parameters: schema({}) }) }),
});

export type HostTool = ExecutionTool | ToolDefinition & Readonly<{
  /** No registered side effect may start without a host-classified, single-use approval. */
  authorization: "read" | ((args: Readonly<Fields>) => "read" | {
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
    if (isLearningCommandName(tool.name) || isSettingsCommandName(tool.name) || isStageCardCommandName(tool.name) ||
      (isToolsAdminCommandName(tool.name) && !isRegistryTool(tool))) throw new Error("Owner command is not an execution tool");
    if (catalog.has(tool.name) || tools.has(tool.name)) throw new Error("Duplicate tool");
    tools.set(tool.name, tool);
  }
  return tools;
}

export function definitions(names: readonly string[], host: ReadonlyMap<string, HostTool>): ToolDefinition[] {
  return names.map(name => {
    const tool = catalog.get(name) ?? host.get(name);
    if (isHostDriverCommandName(name) || isStageCardCommandName(name)) throw new Error("Owner command is not an execution tool");
    if (!tool) throw new Error("Unregistered tool");
    return { name, description: tool.description, inputSchema: tool.inputSchema };
  });
}

export function assertFields(tool: ToolDefinition, values: Fields) {
  const props = tool.inputSchema.properties;
  const required = tool.inputSchema.required;
  if (!props || typeof props !== "object" || !Array.isArray(required))
    throw new CompanyError("bad_request", "Invalid tool schema");
  const unexpected = Object.keys(values).filter(key => !Object.hasOwn(props, key));
  const missing = required.filter(key => typeof key === "string" && !Object.hasOwn(values, key));
  const invalidRequired = required.some(key => typeof key !== "string");
  if (unexpected.length || missing.length || invalidRequired) {
    const parts: string[] = [];
    if (unexpected.length) parts.push("Unexpected fields: " + unexpected.join(", "));
    if (missing.length) parts.push("Missing fields: " + missing.join(", "));
    if (invalidRequired) parts.push("Invalid required fields");
    const prefix = catalog.has(tool.name) ? "" : "Malformed tool arguments; ";
    throw new CompanyError("bad_request", prefix + parts.join("; "));
  }
}
