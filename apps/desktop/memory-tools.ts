import { CompanyError, type CompanyStore } from "../../packages/company/src/index.ts";
import type { ApprovalCard, CompanyKind, DepartmentId, DepartmentMemoryView, MemoryId, MemoryView, RunId } from "../../packages/contracts/src/index.ts";
import { learningPolicy } from "../../packages/learning/src/index.ts";
import { RuntimeError, type Obj, type RunContext, type ToolDefinition, type ToolReply } from "../../packages/runtime/src/index.ts";
import { asText, formatCaughtToolError, schema } from "./chat-tools-format.ts";
import type { createLearning } from "./learning.ts";
import type { HostTool } from "./tool-definitions.ts";
import { redactTraceText } from "./tool-trace.ts";

const remember = "pi.memory_remember", recall = "pi.memory_recall", reflect = "pi.memory_reflect";
export const MEMORY_FORGET = "pi.memory_forget";
export const memoryToolNames = new Set([remember, recall, reflect, MEMORY_FORGET]);
const departmentIdField = { type: "string", maxLength: 64 };
export const memoryToolDefinitions: readonly ToolDefinition[] = [
  { name: remember, description: "仅记录长期有效的偏好、规矩或稳定事实。前台与大脑写公司记忆，其他岗位只写本组。不要记任务暂停、进行中等临时状态，也不要保存凭据或私有原文。",
    inputSchema: schema({ title: { type: "string", maxLength: 120 }, content: { type: "string", maxLength: 2048 },
      kind: { type: "string", enum: ["rule", "preference", "verified"] } }, ["title", "content"]) },
  { name: recall, description: "检索当前可见的生效记忆。省略 query 或传空串列出条目（默认 12 条），返回精确 ID 供核对和清理。",
    inputSchema: schema({ query: { type: "string", maxLength: 256 }, limit: { type: "integer", minimum: 1, maximum: 20 } }, []) },
  { name: MEMORY_FORGET, description: "用 pi.memory_recall 查准单条记忆的 ID 后清理。默认仅停用，可恢复；仅在用户明确要求时传 permanent=true 永久撤销。必须说明原因。",
    inputSchema: schema({ id: { type: "string", maxLength: 64 }, scope: { type: "string", enum: ["company", "department"] },
      departmentId: departmentIdField, permanent: { type: "boolean" }, reason: { type: "string", maxLength: 240 } }, ["id", "reason"]) },
  { name: reflect, description: "只读综合公司、公开和有权查看的小组记忆，整理与问题有关的经验；不可用时回退本地记忆。",
    inputSchema: schema({ query: { type: "string", maxLength: 256 }, departmentId: departmentIdField }, ["query"]) },
];

type Search = Pick<ReturnType<typeof createLearning>, "search" | "searchDepartment" | "recallObservations" | "reflectMemory">;
function combine(shared: readonly MemoryView[], scoped: readonly DepartmentMemoryView[], limit: number) {
  const sharedCount = Math.min(shared.length, Math.max(Math.floor(limit / 2), limit - scoped.length));
  return [...shared.slice(0, sharedCount), ...scoped.slice(0, limit - sharedCount)];
}
export function createRunMemorySearch(store: CompanyStore, learning: Search) {
  return { recallObservations: learning.recallObservations,
    async search(request: Parameters<Search["search"]>[0] & { runId: RunId },
      signal?: AbortSignal, options?: Parameters<Search["search"]>[2]) {
      const [shared, scoped] = await Promise.all([learning.search(request, signal, options), learning.searchDepartment(request, signal, options)]);
      signal?.throwIfAborted();
      store.departmentMemoryScope(request.runId);
      return combine(shared, scoped, request.limit ?? 40);
    },
  };
}

function memoryItem({ id, title, content, scope, enabled, updatedAt }: MemoryView | DepartmentMemoryView) {
  return { id, title, content, scope: scope.layer, enabled, updatedAt,
    ...("departmentId" in scope ? { departmentId: scope.departmentId } : {}), ...(scope.layer === "company" ? { kind: scope.kind } : {}) };
}

function forgetArgs(args: Obj) {
  const id = asText(args.id, "id", 64) as MemoryId, reason = asText(args.reason, "reason", 240);
  const { scope, permanent } = args;
  if ((scope !== undefined && scope !== "company" && scope !== "department") ||
      (permanent !== undefined && typeof permanent !== "boolean") || /[\p{Cc}\p{Cf}]/u.test(reason))
    throw new RuntimeError("invalid_forget_arguments", "bad_request");
  const departmentId = args.departmentId === undefined ? undefined : asText(args.departmentId, "departmentId", 64) as DepartmentId;
  return { id, reason, scope, permanent: permanent === true, departmentId };
}

export function memoryForgetApproval(args: Obj) {
  const { id, reason, scope, departmentId, permanent } = forgetArgs(args);
  return { kind: "tool", action: { summary: permanent ? "永久撤销记忆" : "清理过时记忆（可恢复）", parameters: {
    id, reason: redactTraceText(reason), mode: permanent ? "revoked" : "disabled",
    ...(scope ? { scope } : {}), ...(departmentId ? { departmentId } : {}),
  } } } as const;
}

function prepareForget(store: CompanyStore, runId: RunId, args: Obj, invalidate: (card: ApprovalCard) => void) {
  const { id, reason, scope, permanent, departmentId } = forgetArgs(args), own = store.departmentMemoryScope(runId);
  const executive = store.getRoleVersion(store.getRun(runId).roleVersionId).kind === "executive";
  const denied = () => new CompanyError("denied", "只能清理自己有权管理的有效记忆，请先核对条目 ID 与所属范围。");
  if (!executive && (!own || scope === "company" || (departmentId !== undefined && departmentId !== own))) throw denied();
  if (scope === "company" && departmentId !== undefined) throw new RuntimeError("conflicting_memory_scope", "bad_request");
  const ledger = store.learning(learningPolicy);
  const book = executive && scope !== "department" && !departmentId ? ledger.rules() : null;
  const company = book?.rules.find(row => row.id === id);
  const groups = executive ? (departmentId ? [departmentId] : store.listActiveDepartmentIds()) : own ? [own] : [];
  const group = company || scope === "company" ? undefined : groups.find(group =>
    store.getDepartment(group).lifecycle === "active" && store.getDepartmentMemory(group, id, learningPolicy));
  const row = group ? store.getDepartmentMemory(group, id, learningPolicy) : null;
  if (!company && !row) throw denied();
  return {
    validate() {
      if (store.departmentMemoryScope(runId) !== own || (group && store.getDepartment(group).lifecycle !== "active")) throw denied();
      const live = group ? store.getDepartmentMemory(group, id, learningPolicy) : null;
      if (row && (!live || live.updatedAt !== row.updatedAt)) throw new CompanyError("conflict", "记忆已变更，请重新核对后确认。");
    },
    apply() {
      if (group && row) {
        if (permanent) store.revokeDepartmentMemory(group, id);
        else if (row.enabled) store.toggleDepartmentMemory(group, id, false, learningPolicy);
      } else if (company && book && (permanent || company.enabled)) {
        const expected = { id, expectedRev: company.rev, expectedRulesEpoch: book.rulesEpoch };
        for (const card of ledger.changeRule(permanent ? { ...expected, kind: "rule.revoke" } :
          { ...expected, kind: "rule.toggle", enabled: false }).invalidated) invalidate(card);
      }
      return { forgotten: true, id, scope: group ? "department" : "company", mode: permanent ? "revoked" : "disabled",
        reversible: !permanent, reason };
    },
  };
}

export function createProjectMemoryTools(store: CompanyStore, learning: Search, invalidate: (card: ApprovalCard) => void): HostTool[] {
  return memoryToolDefinitions.map(def => def.name === MEMORY_FORGET ? { ...def,
    prepare(ctx, args) {
      const change = prepareForget(store, ctx.runId, args, invalidate);
      return { authorization: memoryForgetApproval(args), validate: change.validate, dispatch: change.apply };
    },
  } : { ...def,
    authorization: def.name !== remember ? "read" : () => ({ kind: "tool", action: { summary: "保存本组长期记忆", parameters: {} } }),
    async execute(ctx, args) { return (await invokeMemoryTool(store, learning, ctx, def.name, args, invalidate)).value; },
  });
}

export async function invokeMemoryTool(store: CompanyStore, learning: Search, ctx: RunContext, name: string, args: Obj,
  invalidate: (card: ApprovalCard) => void = () => {}, approve?: () => Promise<boolean>): Promise<ToolReply> {
  try {
    const signal = ctx.abortSignal;
    signal.throwIfAborted();
    const group = store.departmentMemoryScope(ctx.runId);
    if (name === recall) {
      const query = args.query === undefined ? "" : args.query;
      if (typeof query !== "string" || query.length > 256 || query.includes("\0")) throw new RuntimeError("invalid_query", "bad_request");
      const limit = typeof args.limit === "number" && Number.isSafeInteger(args.limit) ? Math.min(Math.max(args.limit, 1), 20) : 12;
      const results = await createRunMemorySearch(store, learning).search({ kind: "memory.search", query, runId: ctx.runId, limit },
        signal, { localOnly: true });
      return { value: { results: results.map(memoryItem) } };
    }
    if (name === MEMORY_FORGET) {
      const change = prepareForget(store, ctx.runId, args, invalidate);
      if (!approve || !await approve()) return { value: { denied: true, reason: "owner_denied" } };
      signal.throwIfAborted();
      change.validate();
      return { value: change.apply() };
    }
    if (name === reflect) {
      const query = asText(args.query, "query", 256);
      const requested = args.departmentId === undefined ? undefined : asText(args.departmentId, "departmentId", 64) as DepartmentId;
      const request = { kind: "memory.search", query, runId: ctx.runId, limit: 6 } as const;
      const result = await learning.reflectMemory(request, requested, signal, { localOnly: true });
      signal.throwIfAborted();
      if (result) return { value: { source: "hindsight", answer: result.text, evidenceCount: result.basedOnCount } };
      const ledger = store.learning(learningPolicy);
      const shared = (["company", "published"] as const).flatMap(layer => ledger.search({ ...request, layer }));
      const department = requested ?? group;
      const scoped = department && store.getDepartment(department).lifecycle === "active"
        ? store.searchDepartmentMemories(department, query, 6, learningPolicy) : [];
      const memories = combine(shared, scoped, 6).map(memoryItem);
      const answer = memories.length ? memories.map(m => `${m.title}：${m.content.slice(0, 260)}`).join("\n") : "本地没有找到相关的有效记忆。";
      return { value: { source: "local_fallback", answer, evidenceCount: memories.length, memories } };
    }
    if (name !== remember) throw new RuntimeError("tool_denied", "denied");
    const { title: rawTitle, content: rawContent } = args;
    const title = asText(rawTitle, "title", 120), content = asText(rawContent, "content", 2048);
    const kind = args.kind ?? "preference";
    if (kind !== "rule" && kind !== "preference" && kind !== "verified") throw new RuntimeError("invalid_kind", "bad_request");
    if (typeof rawTitle !== "string" || typeof rawContent !== "string" || !learningPolicy.safeMemory(rawTitle, rawContent)) {
      return { value: { denied: true, reason: "contains_sensitive_or_unpublishable_content" } };
    }
    if (group) {
      if (approve && !await approve()) return { value: { denied: true, reason: "owner_denied" } };
      signal.throwIfAborted();
      if (store.departmentMemoryScope(ctx.runId) !== group) throw new RuntimeError("tool_denied", "denied");
      const entry = store.rememberDepartmentMemory(group, { title, content, sourceKind: "agent", sourceId: ctx.runId }, learningPolicy);
      return { value: { saved: true, memoryId: entry.id, scope: "department" } };
    }
    const { entry, rulesEpoch } = saveCompanyMemory(store, { title, content, kind }, invalidate);
    return { value: { saved: true, ruleId: entry.id, rulesEpoch } };
  } catch (error) {
    if (ctx.abortSignal.aborted) throw error;
    if (error instanceof CompanyError) return { value: { ok: false, denied: error.code === "denied", code: error.code, reason: error.message } };
    return { value: formatCaughtToolError(error) };
  }
}

export function saveCompanyMemory(store: CompanyStore, input: { title: string; content: string; kind: CompanyKind },
  invalidate: (card: ApprovalCard) => void) {
  const result = store.rememberCompanyMemory(input, learningPolicy);
  for (const card of result.invalidated) invalidate(card);
  return result;
}
