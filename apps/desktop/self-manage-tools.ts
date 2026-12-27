import { CompanyError, type CompanyStore } from "../../packages/company/src/index.ts";
import {
  isCliKind, type BusinessCommand, type HindsightPatch, type IpcResult, type ModelPick, type ModelRef,
  type PiMcpServerView, type RoleId, type RoutineSchedule, type Run, type SegmentId, type ToolSwitches,
} from "../../packages/contracts/src/index.ts";
import type { PiMcpHub } from "../../packages/pi-adapter/src/mcp-hub.ts";
import { RuntimeError, type Obj, type Runtime, type RunContext, type ToolDefinition, type ToolReply } from "../../packages/runtime/src/index.ts";
import type { ChatApprovals } from "./chat-approvals.ts";
import { requireTools } from "./gateway.ts";
import { ORG_MANAGE_DEFINITION, type createOrgManagement } from "./org-manage-tools.ts";
import { planReminder, REMINDER_MANAGE_DEFINITION } from "./proactive-tools.ts";
import type { RoutinesService } from "./routines.ts";
import { redactTraceText } from "./tool-trace.ts";

const routineFields = {
  list: "", put: "id name prompt scheduleKind everyMinutes hour minute weekday enabled targetRoleId notifyChannelId",
  toggle: "id enabled", remove: "id", run_now: "id",
} as const;
const appFields = {
  workspace_get: "", workspace_set: "path", company_models_get: "", company_models_set: "models addModel removeModel",
  chat_routes_get: "", chat_routes_set: "front brain voiceFast voiceSlow executive", channel_discover: "channelId", channel_test: "channelId modelId",
  tools_policy_get: "", tools_policy_set: "builtinBrowser assistantDesktop hostControl askBeforeOutbound askBeforeEditFile",
  desktop_status: "", desktop_start: "", desktop_stop: "", desktop_autostart_set: "enabled",
  skills_list: "", skills_save: "name content", skills_remove: "name", prompts_list: "",
  prompts_put: "name content description", prompts_remove: "name",
  mcp_stdio_list: "", mcp_stdio_put: "id name command args cwd env enabled", mcp_stdio_remove: "id", mcp_stdio_test: "id",
  mcp_http_list: "", mcp_http_remove: "id", hindsight_status: "", hindsight_start: "", hindsight_stop: "",
  hindsight_consolidate: "", hindsight_rebuild: "", hindsight_configure: "enabled mode mirror embeddingModel reranker llmModel",
  segment_list: "", segment_create: "title", segment_rename: "segmentId title", segment_remove: "segmentId",
  evolution_list: "", evolution_reflect: "",
} as const;
type AppAction = keyof typeof appFields;
const appReads: ReadonlySet<AppAction> = new Set([
  "workspace_get", "company_models_get", "chat_routes_get", "channel_discover", "channel_test", "tools_policy_get", "desktop_status",
  "skills_list", "prompts_list", "mcp_stdio_list", "mcp_stdio_test", "mcp_http_list", "hindsight_status", "segment_list", "evolution_list",
]);
const string = { type: "string" }, flag = { type: "boolean" }, integer = { type: "integer" };
const nullable = { type: ["string", "null"] };
const modelProperties = { provider: string, model: string };
const modelRef = { type: "object", properties: modelProperties, required: ["provider", "model"], additionalProperties: false };
const route = { type: ["object", "null"], additionalProperties: false,
  properties: { ...modelProperties, thinking: nullable, fast: flag } };
function definition(name: string, description: string, fields: Readonly<Record<string, string>>, properties: Obj): ToolDefinition {
  return { name, description, inputSchema: { type: "object", additionalProperties: false, required: ["action"],
    properties: { action: { type: "string", enum: Object.keys(fields) }, ...properties } } };
}
const ROUTINE = definition("pi.routine.manage", "管理定时任务：list 查看、put 保存、toggle 启停、remove 删除、run_now 立即运行。",
  routineFields, { id: string, name: string, prompt: string, scheduleKind: { type: "string", enum: ["interval", "daily", "weekly"] },
    everyMinutes: integer, hour: integer, minute: integer, weekday: integer, enabled: flag, targetRoleId: nullable, notifyChannelId: nullable });
const APP = definition("pi.app.manage", "管理 PiOS 工作目录、模型池、直聊路由、工具策略、助理电脑、技能、模板、MCP、Hindsight 和话题。复盘仅生成草案。可接入、启停和测试 stdio MCP；带私存凭据的扩展不能更换启动命令或参数，不接受密钥、env 值或权限提升。",
  appFields, { path: nullable, models: { type: "array", items: modelRef }, addModel: modelRef, removeModel: modelRef,
    front: route, brain: route, voiceFast: route, voiceSlow: route, executive: route, channelId: string, modelId: string,
    builtinBrowser: flag, assistantDesktop: flag, hostControl: flag, askBeforeOutbound: flag, askBeforeEditFile: flag,
    enabled: flag, name: string, content: string, description: string, id: string, command: string,
    args: { type: "array", items: string }, cwd: string, env: { type: "object", properties: {}, additionalProperties: false },
    mode: { type: "string", enum: ["local", "remote"] }, mirror: { type: "string", enum: ["auto", "official", "china"] },
    embeddingModel: { type: "string", enum: ["intfloat/multilingual-e5-small", "BAAI/bge-m3"] },
    reranker: { type: "string", enum: ["ms-marco-MultiBERT-L-12", "ms-marco-MiniLM-L-12-v2", "off"] },
    llmModel: { ...modelRef, type: ["object", "null"] }, segmentId: string, title: string });
const definitions = Object.freeze([ORG_MANAGE_DEFINITION, ROUTINE, REMINDER_MANAGE_DEFINITION, APP]);

function fail(message: string, code: "bad_request" | "denied" | "not_found" | "conflict" = "bad_request"): never {
  throw new CompanyError(code, message);
}
function record(raw: unknown): Obj {
  if (!raw || typeof raw !== "object" || Object.getPrototypeOf(raw) !== Object.prototype) fail("管理参数必须是对象");
  return raw as Obj;
}
function actionOf<K extends string>(args: Obj, fields: Readonly<Record<K, string>>): K {
  record(args);
  const { action } = args;
  if (typeof action !== "string" || !Object.hasOwn(fields, action)) fail("不支持该管理操作", "denied");
  const allowed = fields[action as K].split(" ");
  if (Object.keys(args).some(key => key !== "action" && !allowed.includes(key))) fail("管理参数含未允许的字段", "denied");
  return action as K;
}
const credential = /(?:\b(?:api[_ -]?key|access[_ -]?token|refresh[_ -]?token|password|secret)\s*[:=]\s*["']?\S{6,}|[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:[^/\s@]+@)/i;
function text(raw: unknown, max = 256, singleLine = false): string {
  if (typeof raw !== "string" || !raw.trim() || raw.length > max || raw.includes("\0")) fail("管理操作缺少有效文本");
  if (singleLine && /[\p{Cc}\p{Zl}\p{Zp}]/u.test(raw)) fail("启动命令和参数不得包含换行或控制字符");
  if (credential.test(raw) || redactTraceText(raw) !== raw) fail("不得传入明文凭据或受保护字段", "denied");
  return raw;
}
const maybeText = (raw: unknown, max?: number) => raw === undefined ? undefined : text(raw, max);
function bool(raw: unknown) {
  if (typeof raw !== "boolean") fail("需要明确的是非开关");
  return raw;
}
function whole(raw: unknown) {
  if (typeof raw !== "number" || !Number.isSafeInteger(raw)) fail("需要整数参数");
  return raw;
}
function choice<const T extends readonly string[]>(raw: unknown, allowed: T): T[number] {
  if (typeof raw !== "string" || !allowed.includes(raw)) fail("选项不受支持");
  return raw;
}
function parseRef(raw: unknown, base?: ModelRef, routeFields = false): ModelRef {
  const value = record(raw);
  if (Object.keys(value).some(key => key !== "provider" && key !== "model" && !(routeFields && (key === "fast" || key === "thinking"))))
    fail("模型参数含未允许的字段", "denied");
  return { provider: text(value.provider === undefined ? base?.provider : value.provider, 120),
    model: text(value.model === undefined ? base?.model : value.model, 240) };
}
const sameModel = (a: ModelRef, b: ModelRef) => a.provider === b.provider && a.model === b.model;
const mcpView = ({ id, transport, enabled, exposure, envKeys, headerKeys }: PiMcpServerView) => ({
  id, transport, enabled, exposure, ...(envKeys ? { envKeys } : {}), ...(headerKeys ? { headerKeys } : {}),
});
function safeResult(value: unknown): unknown {
  if (typeof value === "string") return redactTraceText(value);
  if (Array.isArray(value)) return value.map(safeResult);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => !/^(?:env|headers|remoteUrl|endpoint|modelsUrl|resolvedEndpoint)$|secret|password|token|credential|(?:api|remote|private)[_-]?key/i.test(key) || key === "hasRemoteKey")
    .map(([key, item]) => [key, safeResult(item)]));
}

function routineAction(action: keyof typeof routineFields, a: Obj, routines: RoutinesService): unknown {
  if (action === "list") return routines.list();
  if (action === "toggle") return routines.toggle(text(a.id), bool(a.enabled));
  if (action === "remove") return routines.remove(text(a.id));
  if (action === "run_now") return routines.runNow(text(a.id));
  const id = maybeText(a.id), previous = id === undefined ? undefined : routines.list().find(row => row.id === id);
  const prior = previous?.schedule;
  const type = a.scheduleKind === undefined ? prior?.kind : choice(a.scheduleKind, ["interval", "daily", "weekly"]);
  const time = (p?: { hour: number; minute: number }) => ({ hour: whole(a.hour ?? p?.hour), minute: whole(a.minute ?? p?.minute) });
  let schedule: RoutineSchedule;
  switch (type) {
    case "interval":
      if (a.hour !== undefined || a.minute !== undefined || a.weekday !== undefined) fail("间隔任务不能指定钟点");
      schedule = { kind: type, everyMinutes: whole(a.everyMinutes ?? (prior?.kind === type ? prior.everyMinutes : undefined)) };
      break;
    case "daily":
      if (a.weekday !== undefined || a.everyMinutes !== undefined) fail("每日任务只接受钟点");
      schedule = { kind: type, ...time(prior?.kind === type ? prior : undefined) };
      break;
    case "weekly":
      if (a.everyMinutes !== undefined) fail("每周任务不能指定间隔");
      schedule = { kind: type, ...time(prior?.kind === type ? prior : undefined),
        weekday: whole(a.weekday ?? (prior?.kind === type ? prior.weekday : undefined)) };
      break;
    default: return fail("需要指定 interval、daily 或 weekly 计划");
  }
  return routines.put({ ...(id !== undefined ? { id } : {}), name: text(a.name ?? previous?.name, 120),
    prompt: text(a.prompt ?? previous?.prompt, 8000), schedule,
    ...(a.enabled === undefined ? {} : { enabled: bool(a.enabled) }),
    targetRoleId: a.targetRoleId === null ? null : (maybeText(a.targetRoleId) as RoleId | undefined) ?? previous?.targetRoleId ?? null,
    notifyChannelId: a.notifyChannelId === null ? null : maybeText(a.notifyChannelId) ?? previous?.notifyChannelId ?? null });
}

export type SelfManageService = ReturnType<typeof createSelfManagement>;
export function createSelfManagement({ store, runtime, approvals, org, routines, mcp, execute }: {
  store: CompanyStore; runtime: Runtime; approvals: ChatApprovals; org: ReturnType<typeof createOrgManagement>;
  routines: () => RoutinesService; mcp: PiMcpHub;
  execute: (command: BusinessCommand, signal: AbortSignal) => Promise<IpcResult<unknown>>;
}) {
  function enabledModel(model: ModelRef) {
    if (!store.getCompany().allowedModels.some(row => sameModel(row, model))) fail("模型未加入公司可用模型池", "denied");
    runtime.checkModel(model);
  }
  function modelsSet(a: Obj, run: Run) {
    const company = store.getCompany();
    let models = [...company.allowedModels];
    if (a.models !== undefined) {
      if (a.addModel !== undefined || a.removeModel !== undefined || !Array.isArray(a.models) || a.models.length > 256)
        fail("请在完整模型列表和单项增删中选择一种写法");
      models = a.models.map(row => parseRef(row));
    } else {
      if (a.addModel === undefined && a.removeModel === undefined) fail("没有指定模型池变更");
      const remove = a.removeModel === undefined ? null : parseRef(a.removeModel);
      const add = a.addModel === undefined ? null : parseRef(a.addModel);
      if (remove) models = models.filter(row => !sameModel(row, remove));
      if (add && !models.some(row => sameModel(row, add))) models.push(add);
    }
    for (const model of models) runtime.checkModel(model);
    return store.setAllowedModels(models, company.rulesEpoch, run.id);
  }
  function routesGet() {
    const gm = store.getRole(store.getCompany().executiveRoleId);
    return { ...store.chatRoutes(), executive: gm.profile.modelRoute, executiveRev: gm.rev };
  }
  function routesSet(a: Obj) {
    if (a.front === undefined && a.brain === undefined && a.voiceFast === undefined && a.voiceSlow === undefined && a.executive === undefined) fail("没有指定聊天路由变更");
    const gm = store.getRole(store.getCompany().executiveRoleId), routes = store.chatRoutes();
    function pick(raw: unknown, base: ModelPick, needsTools = true): ModelPick {
      const patch = record(raw);
      if (!Object.keys(patch).length) fail("模型路由补丁不能为空");
      const next = { ...parseRef(patch, base, true), fast: patch.fast === undefined ? base.fast : bool(patch.fast),
        thinking: patch.thinking === undefined ? base.thinking : patch.thinking === null ? null : text(patch.thinking, 80) };
      enabledModel(next);
      if (needsTools) requireTools(runtime, next);
      return next;
    }
    const front = a.front === undefined ? routes.front : a.front === null ? null : pick(a.front, routes.effective.front);
    const brain = a.brain === undefined ? routes.brain : a.brain === null ? null : pick(a.brain, routes.effective.brain);
    const voicePatch = (raw: unknown, base: ModelPick) => raw === null ? null : pick(raw, base, false);
    const executive = a.executive === undefined ? null : pick(a.executive, gm.profile.modelRoute);
    if (a.front !== undefined || a.brain !== undefined || a.voiceFast !== undefined || a.voiceSlow !== undefined) {
      store.setChatRoutes(routes.rev, { front, brain,
        ...(a.voiceFast === undefined ? {} : { voiceFast: voicePatch(a.voiceFast, routes.effective.voiceFast ?? routes.effective.front) }),
        ...(a.voiceSlow === undefined ? {} : { voiceSlow: voicePatch(a.voiceSlow, routes.effective.voiceSlow ?? routes.effective.front) }) });
    }
    if (executive) store.configureExecutive(executive, gm.rev);
    return routesGet();
  }
  async function discover(a: Obj, testing: boolean, signal: AbortSignal) {
    const channelId = text(a.channelId), channel = runtime.view().channels.find(row => row.id === channelId);
    if (!channel) fail("渠道尚未登记", "not_found");
    if (isCliKind(channel.kind) || !channel.endpoint) fail("仅支持已登记的 API 渠道", "denied");
    const input = { channelId, channelKind: channel.kind, endpoint: channel.endpoint };
    const modelId = maybeText(a.modelId, 240);
    const result = await runtime.discovery(testing ? { ...input, kind: "channel.test", ...(modelId ? { modelId } : {}) }
      : { ...input, kind: "channel.models.discover" }, signal);
    return "models" in result ? { models: result.models } : { ok: result.ok, latencyMs: result.latencyMs, modelCount: result.modelCount };
  }
  function putStdio(a: Obj) {
    const id = text(a.id, 32), current = mcp.list().find(row => row.id === id);
    if (current && current.transport !== "stdio") fail("该名称已用于 HTTP 扩展", "conflict");
    if (a.cwd !== undefined) fail("不得指定 MCP 启动目录", "denied");
    if (a.env !== undefined && Object.keys(record(a.env)).length) fail("不得提交 MCP 环境变量值", "denied");
    const command = a.command === undefined ? current?.command : text(a.command, 512, true);
    if (!command) fail("需要指定 MCP 启动命令");
    if (a.args !== undefined && (!Array.isArray(a.args) || a.args.length > 64)) fail("MCP 启动参数不合法");
    const args = Array.isArray(a.args) ? a.args.map(arg => arg === "" ? "" : text(arg, 2048, true)) : current?.args ?? [];
    // mcp.put preserves omitted env values, so a credentialed entry must keep its original launcher.
    if (current?.envKeys?.length && (command !== current.command || JSON.stringify(args) !== JSON.stringify(current.args ?? [])))
      fail("带私存凭据的 MCP 不可更换启动命令或参数，只能启停或修改说明", "denied");
    const description = maybeText(a.name, 240) ?? current?.description;
    return mcpView(mcp.put({ id, transport: "stdio", command, args, exposure: current?.exposure ?? "deferred",
      enabled: a.enabled === undefined ? current?.enabled ?? true : bool(a.enabled), ...(description ? { description } : {}) }));
  }
  function hindsightPatch(a: Obj): HindsightPatch {
    const llm = a.llmModel === undefined || a.llmModel === null ? a.llmModel : parseRef(a.llmModel);
    if (llm) {
      enabledModel(llm);
      if (isCliKind(runtime.view().channels.find(c => c.id === llm.provider)?.kind)) fail("记忆引擎需要 API 模型", "denied");
    }
    const patch: HindsightPatch = {
      ...(a.enabled === undefined ? {} : { enabled: bool(a.enabled) }),
      ...(a.mode === undefined ? {} : { mode: choice(a.mode, ["local", "remote"]) }),
      ...(a.mirror === undefined ? {} : { mirror: choice(a.mirror, ["auto", "official", "china"]) }),
      ...(a.embeddingModel === undefined ? {} : { embeddingModel: choice(a.embeddingModel, ["intfloat/multilingual-e5-small", "BAAI/bge-m3"]) }),
      ...(a.reranker === undefined ? {} : { reranker: choice(a.reranker, ["ms-marco-MultiBERT-L-12", "ms-marco-MiniLM-L-12-v2", "off"]) }),
      ...(llm === undefined ? {} : { llmModel: llm }),
    };
    if (!Object.keys(patch).length) fail("没有指定记忆引擎变更");
    return patch;
  }
  async function appAction(action: AppAction, a: Obj, run: Run, signal: AbortSignal): Promise<unknown> {
    const name = () => text(a.name, 120), id = () => text(a.id), segmentId = () => text(a.segmentId) as SegmentId;
    async function call(command: BusinessCommand) {
      const result = await execute(command, signal);
      if (!result.ok) throw new CompanyError(result.code, "PiOS 管理操作未完成", result.reason ? { reason: result.reason } : undefined);
      return result.value;
    }
    const mcpServer = (transport: "stdio" | "http") => {
      const found = mcp.list().find(row => row.id === id() && row.transport === transport);
      if (!found) fail("该类型的 MCP 扩展未登记", "not_found");
      return found;
    };
    switch (action) {
      case "workspace_get": return call({ kind: "workspace.dir.get" });
      case "workspace_set": return call({ kind: "workspace.dir.set", path: a.path === null ? null : text(a.path, 1024) });
      case "company_models_get": { const { allowedModels, rulesEpoch } = store.getCompany(); return { allowedModels, rulesEpoch }; }
      case "company_models_set": return modelsSet(a, run);
      case "chat_routes_get": return routesGet();
      case "chat_routes_set": return routesSet(a);
      case "channel_discover": case "channel_test": return discover(a, action === "channel_test", signal);
      case "tools_policy_get": return store.toolsPolicy();
      case "tools_policy_set": {
        const keys = ["builtinBrowser", "assistantDesktop", "hostControl", "askBeforeOutbound", "askBeforeEditFile"] as const;
        const patch: Partial<ToolSwitches> = Object.fromEntries(keys.filter(key => a[key] !== undefined).map(key => [key, bool(a[key])]));
        if (!Object.keys(patch).length) fail("没有指定工具开关变更");
        return call({ kind: "tools.policy.set", expectedRev: store.toolsPolicy().rev, patch });
      }
      case "desktop_status": case "desktop_start": case "desktop_stop":
        return call({ kind: action === "desktop_status" ? "desktop.status" : action === "desktop_start" ? "desktop.start" : "desktop.stop" });
      case "desktop_autostart_set": return call({ kind: "desktop.autostart.set", enabled: bool(a.enabled) });
      case "skills_list": return call({ kind: "skills.catalog" });
      case "skills_save": return call({ kind: "skills.import", id: name(), content: text(a.content, 128_000) });
      case "skills_remove": return call({ kind: "skills.remove", name: name() });
      case "prompts_list": return call({ kind: "prompts.list" });
      case "prompts_put": {
        const description = maybeText(a.description, 240);
        return call({ kind: "prompts.put", name: name(), content: text(a.content, 128_000), ...(description ? { description } : {}) });
      }
      case "prompts_remove": return call({ kind: "prompts.remove", name: name() });
      case "mcp_stdio_list": case "mcp_http_list":
        return mcp.list().filter(row => row.transport === (action === "mcp_stdio_list" ? "stdio" : "http")).map(mcpView);
      case "mcp_stdio_put": return putStdio(a);
      case "mcp_stdio_remove": case "mcp_http_remove":
        return mcp.remove(mcpServer(action === "mcp_stdio_remove" ? "stdio" : "http").id);
      case "mcp_stdio_test": {
        const server = mcpServer("stdio");
        if (!server.enabled || !server.command) fail("该 MCP 扩展未启用", "denied");
        const started = performance.now();
        const tools = await mcp.listTools(server.id, signal);
        return { ok: true, latencyMs: Math.max(1, Math.round(performance.now() - started)), toolCount: tools.length };
      }
      case "hindsight_status": return call({ kind: "memory.hindsight.status" });
      case "hindsight_start": return call({ kind: "memory.hindsight.start" });
      case "hindsight_stop": return call({ kind: "memory.hindsight.stop" });
      case "hindsight_consolidate": return call({ kind: "memory.hindsight.consolidate" });
      case "hindsight_rebuild": return call({ kind: "memory.hindsight.rebuild" });
      case "hindsight_configure": return call({ kind: "memory.hindsight.configure", patch: hindsightPatch(a) });
      case "segment_list": return call({ kind: "segment.list" });
      case "segment_create": return call({ kind: "segment.create", ...(a.title === undefined ? {} : { title: text(a.title, 120) }) });
      case "segment_rename": return call({ kind: "segment.rename", segmentId: segmentId(), title: text(a.title, 120) });
      case "segment_remove": return call({ kind: "segment.remove", segmentId: segmentId() });
      case "evolution_list": return call({ kind: "evolution.list" });
      case "evolution_reflect": return call({ kind: "evolution.reflect" });
    }
  }
  async function invoke(ctx: RunContext, run: Run, tool: string, args: Obj, assertLive: () => void): Promise<ToolReply> {
    function check() {
      ctx.abortSignal.throwIfAborted();
      assertLive();
      if (ctx.oneShot || ctx.ephemeral || ctx.role.kind !== "executive" || ctx.target.kind !== "chat" || run.target.kind !== "chat" ||
          ctx.runId !== run.id || ctx.execSessionId !== run.execSessionId || ctx.roleId !== run.roleId || ctx.target.messageId !== run.target.messageId ||
          store.getCompany().executiveRoleId !== run.roleId || store.getMessage(run.target.messageId).ephemeral)
        fail("仅派司的非临时直聊可管理 PiOS", "denied");
    }
    check();
    try {
      const signal = ctx.abortSignal, a = structuredClone(args);
      if (Object.hasOwn(a, "env") && Object.keys(record(a.env)).length) fail("不得提交 MCP 环境变量值", "denied");
      const plan = tool === ORG_MANAGE_DEFINITION.name ? org(a) : (() => {
        if (tool === REMINDER_MANAGE_DEFINITION.name && run.target.kind === "chat")
          return planReminder(a, store.getMessage(run.target.messageId), execute, signal);
        if (tool === ROUTINE.name) {
          const action = actionOf(a, routineFields);
          return { write: action !== "list", summary: "管理定时任务", parameters: { action }, execute: () => routineAction(action, a, routines()) };
        }
        if (tool !== APP.name) fail("未开放该管理工具", "denied");
        const action = actionOf(a, appFields);
        return { write: !appReads.has(action), summary: action === "evolution_reflect" ? "生成复盘草案" : "管理 PiOS 设置",
          parameters: { action }, execute: () => appAction(action, a, run, signal) };
      })();
      if (plan.write) {
        const parameters: Record<string, string> = { ...plan.parameters };
        for (const key of ["id", "name", "segmentId", "enabled", "scheduleKind", "everyMinutes", "hour", "minute", "weekday"]) {
          const raw = a[key];
          if ((typeof raw === "string" && /^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,79}$/u.test(raw) && !credential.test(raw) && redactTraceText(raw) === raw) ||
              typeof raw === "number" || typeof raw === "boolean") parameters[key] = String(raw);
        }
        const decision = await approvals.gate({ run, tool, summary: plan.summary, parameters, signal,
          ...("forceConfirm" in plan && plan.forceConfirm === true ? { forceConfirm: true } : {}) });
        if (!decision.approved) return { value: { ok: false, denied: true, reason: "owner_denied" } };
        check();
        if (decision.auto && !store.fullAccessState().enabled) fail("权限已变更，请重新确认", "conflict");
      }
      return { value: safeResult(await plan.execute()) };
    } catch (error) {
      if (ctx.abortSignal.aborted) throw error;
      assertLive();
      if (error instanceof CompanyError || error instanceof RuntimeError)
        return { value: { ok: false, denied: error.code === "denied", code: error.code, reason: redactTraceText(error.message) } };
      return { value: { ok: false, code: "unavailable", reason: "PiOS 管理操作未完成" } };
    }
  }
  return Object.freeze({ definitions, invoke });
}
