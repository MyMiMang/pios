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
const task = schema({ title: string, instructions: string, criteriaIds: list(string), qaVerification: { type: "boolean" } }, ["title", "instructions", "criteriaIds"]);
const assignment = schema({
  department: { anyOf: [schema({ reuse: string }),
    schema({ name: string, charter: string, kind: choice("project", "standing"), head: profile })] }, task,
});
const artifact = schema({ title: string, content: string, mediaType: string, kind: choice("draft", "deliverable") });
const resultId = { ...string, description: "必填已验收成品的 artifactId（UUID）：取自 task.view / mission.view 的 resultArtifactId 或本轮 artifact.submit，严禁传入交付总结正文。" };
const acceptance = list(schema({ id: string, requirement: string, check: string }));
const catalog = new Map<string, ToolDefinition>();
function add(name: RoleCommand["kind"] | "task.retry" | "task.reassign" | "task.cancel_subtask" | "incident.escalate" | "incident.resolve" | "artifact.read" | "task.report_blocker" | "task.request_decision" | "task.handoff" | "task.approve_scope" | "task.git_diff" | "task.git_merge" | "task.git_rollback",
  description: string, properties: Fields = {}, required = Object.keys(properties)) {
  catalog.set(name, { name, description, inputSchema: schema(properties, required) });
}
add("qa.record", "专职验收依次登记 pending、testing、passed 或 rejected；重开旧轮用 supersedeStale。同因两次退回须上报。", {
  state: choice("pending", "testing", "passed", "rejected"), buildHash: string, supersedeStale: { type: "boolean" }, failureCauseKey: string,
  evidence: schema({ device: string, themes: list(string), steps: list(string), expectedActual: string, evidenceRefs: list(string),
    counterexampleChecked: { type: "boolean" }, retestVerified: { type: "boolean" } }, []),
}, ["state"]);
add("department.view", "列出部门、负责人和在岗员工的简要资料。");
add("mission.view", "查看本项目目标和部门任务进度。");
add("task.view", "查看本部本次交办的员工工作和待审结果。");
add("mission.origin_read", "按字符分页只读读取当前项目的老板原话（source）或项目补充（supplement）；按 UTF-16 安全边界切片并记录已读游标。",
  {
    target: choice("source", "supplement"),
    supplementCursor: integer,
    offsetChars: nonNegativeInteger,
    maxChars: { type: "integer", minimum: 256, maximum: 24_000 },
  }, []);
add("skill.read", "按名称只读加载已安装技能的完整说明正文；传入 path 时读取该技能目录下的相对附属文件。",
  { name: string, path: string }, ["name"]);
add("mission.open", "核实前提、保留已确认的硬约束；常设组用 department.reuse 与绑定的 workspaceDir，不另建临时组。按真实主路径写 acceptance；收到组长 blocker_ambiguous_spec 先复核再定界。部门 criteriaIds 并集须覆盖全部验收项；独立项目可省略未绑定的目录。调用后结束本轮。",
  { mission: schema({ title: string, goal: string, hardConstraints: list(string), acceptance, assignments: list(assignment), workspaceDir: string },
    ["title", "goal", "hardConstraints", "acceptance", "assignments"]) });
add("department.assign", "给当前项目任命或增派部门。", { assignment });
add("department.archive", "已结清的部门方可封存。", { departmentId: string, expectedRev: integer });
add("role.configure", "发布直属下级岗位的下一版。", { roleId: string, expectedRev: integer, profile });
add("staffing.assign", "先体检前提；本组需拍板用 task.request_decision；跨组、扩编、资源冲突或上级硬约束矛盾用 task.report_blocker（ambiguous_spec）叫停。复用常设专员，禁止为单任务建岗；同岗多任务并发须划独占文件白名单。按需查 docs/CODE_MAP.md，注明落点文件与写入边界及真实主路径如何验。子任务 criteriaIds 并集覆盖部门全部验收项（含分派与复核），设好依赖后等待回报。",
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
add("task.request_decision", "项目组长直接请老板拍板，不惊动大脑。仅用于本组方案不可行或有严重副作用、明显更优但改变目标范围、缺关键决定。说明事实、利弊与建议，调用后结束本轮，回复不授予权限。", {
  kind: choice("plan_challenge", "direction_choice", "clarification"),
  summary: { ...string, minLength: 1, maxLength: 1600, description: "事实、利弊与建议，可换行" },
  question: { ...string, minLength: 1, maxLength: 400 }, nextStep: { ...string, minLength: 1, maxLength: 500 },
  proposedPlan: { ...string, maxLength: 1200 },
  options: { ...list(schema({ id: string, label: string, description: string, recommended: { type: "boolean" } },
    ["id", "label"])), minItems: 0, maxItems: 4 },
}, ["kind", "summary", "question", "nextStep"]);
add("task.report_blocker", "向直属上级报告范围、依赖或规格阻塞；专员发现前提硬伤或组长遇跨组、扩编、资源冲突、上级硬约束矛盾，用 ambiguous_spec 叫停并提供事实和改法。", {
  blockerKind: choice("scope_request", "dependency", "ambiguous_spec"), reason: { ...string, minLength: 1, maxLength: 1500 }, requestedPath: string,
}, ["blockerKind", "reason"]);
add("task.approve_scope", "核验员工扩权申请；路径不冲突才解除阻塞并重试，有冲突则列出任务，不覆盖同事。", {
  incidentId: string, taskId: string, grantedPath: string, note: string,
});
add("task.git_diff", "自动提交本部子任务未暂存修改，再读独立 worktree 的文件列表和差异。", {
  taskId: string, maxBytes: { type: "integer", minimum: 256, maximum: 1_048_576 },
}, ["taskId"]);
add("task.git_merge", "将本部通过 task.review 的分支以 --no-ff 合入主仓；冲突即停并保留现场，成功记录回退点并清理 worktree。", {
  taskId: string,
});
add("task.git_rollback", "按本地回退点原子撤回本部指定子任务最近一次主仓合并。", {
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
add("task.report", "验收、合入后上报：传 artifactId（UUID），见 resultArtifactId 或 artifact.submit，严禁传入交付总结正文。仅单组可在回复写总结后加 completeMission: true；多组交总控终审。",
  { result: resultId, completeMission: { type: "boolean" } }, ["result"]);
add("mission.complete", "部门任务及验收项全通过后结项；无部门须老板验收。仅传 artifactId（UUID）：resultArtifactId 或 artifact.submit，严禁传入交付总结正文。", { result: resultId });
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
