import type { CompanyStore } from "../../packages/company/src/index.ts";
import type { ApprovalCard, CompanyKind, RunId } from "../../packages/contracts/src/index.ts";
import { learningPolicy } from "../../packages/learning/src/index.ts";
import { RuntimeError, type Obj, type RunContext, type ToolDefinition, type ToolReply } from "../../packages/runtime/src/index.ts";
import { asText, formatCaughtToolError, schema } from "./chat-tools-format.ts";
import type { createLearning } from "./learning.ts";
import type { HostTool } from "./tool-definitions.ts";

const remember = "pi.memory_remember", recall = "pi.memory_recall";
export const memoryToolNames = new Set([remember, recall]);
export const memoryToolDefinitions: readonly ToolDefinition[] = [
  { name: remember, description: "记录已明确的长期约定或可靠结论。前台与大脑写入公司长期记忆，其他岗位只写入自己小组。不要保存凭据、原文或临时要求。",
    inputSchema: schema({ title: { type: "string", maxLength: 120 }, content: { type: "string", maxLength: 2048 },
      kind: { type: "string", enum: ["rule", "preference", "verified"] } }, ["title", "content"]) },
  { name: recall, description: "按关键词检索公司长期记忆、本组跨任务记忆和本项目内可见的私有记忆。",
    inputSchema: schema({ query: { type: "string", maxLength: 256 }, limit: { type: "integer", minimum: 1, maximum: 20 } }, ["query"]) },
];

type Search = Pick<ReturnType<typeof createLearning>, "search">;
export function createRunMemorySearch(store: CompanyStore, learning: Search) {
  return { async search(request: Parameters<Search["search"]>[0] & { runId: RunId },
    signal?: AbortSignal, options?: Parameters<Search["search"]>[2]) {
    const shared = await learning.search(request, signal, options);
    signal?.throwIfAborted();
    const group = store.departmentMemoryScope(request.runId);
    if (!group) return shared;
    const limit = request.limit ?? 40;
    const scoped = store.searchDepartmentMemories(group, request.query, limit, learningPolicy);
    if (!scoped.length) return shared;
    // Reserve space for both sources; one well-stocked partition must not starve the other.
    const sharedCount = Math.min(shared.length, Math.max(Math.floor(limit / 2), limit - scoped.length));
    return [...shared.slice(0, sharedCount), ...scoped.slice(0, limit - sharedCount)];
  } };
}

export function createProjectMemoryTools(store: CompanyStore, learning: Search, invalidate: (card: ApprovalCard) => void): HostTool[] {
  return memoryToolDefinitions.map(def => ({ ...def,
    authorization: def.name === recall ? "read" : () => ({ kind: "tool", action: { summary: "保存本组长期记忆", parameters: {} } }),
    async execute(ctx, args) { return (await invokeMemoryTool(store, learning, ctx, def.name, args, invalidate)).value; },
  }));
}

export async function invokeMemoryTool(store: CompanyStore, learning: Search, ctx: RunContext, name: string, args: Obj,
  invalidate: (card: ApprovalCard) => void = () => {}, approve?: () => Promise<boolean>): Promise<ToolReply> {
  try {
    const signal = ctx.abortSignal;
    signal.throwIfAborted();
    const group = store.departmentMemoryScope(ctx.runId);
    if (name === recall) {
      const query = asText(args.query, "query", 256);
      const limit = typeof args.limit === "number" && Number.isSafeInteger(args.limit) ? Math.min(Math.max(args.limit, 1), 20) : 8;
      const results = await createRunMemorySearch(store, learning).search({ kind: "memory.search", query, runId: ctx.runId, limit },
        signal, { localOnly: true });
      return { value: { results } };
    }
    if (name !== remember) throw new RuntimeError("tool_denied", "denied");
    const title = asText(args.title, "title", 120), content = asText(args.content, "content", 2048);
    const kind = args.kind ?? "preference";
    if (kind !== "rule" && kind !== "preference" && kind !== "verified") throw new RuntimeError("invalid_kind", "bad_request");
    if (!learningPolicy.publishable(title, content, [])) {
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
    return { value: formatCaughtToolError(error) };
  }
}

export function saveCompanyMemory(store: CompanyStore, input: { title: string; content: string; kind: CompanyKind },
  invalidate: (card: ApprovalCard) => void) {
  const result = store.rememberCompanyMemory(input, learningPolicy);
  for (const card of result.invalidated) invalidate(card);
  return result;
}
