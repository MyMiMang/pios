import {
  normalizeMemoryText, type InboxMessage, type MemoryPartition, type RoleVersion, type Run, type SegmentId,
} from "../../packages/contracts/src/index.ts";
import type { createLearning } from "./learning.ts";
import { redactTraceText, type ToolTraceEmitter } from "./tool-trace.ts";

export type RecalledMemoryNote = Readonly<{ title: string; content: string; scope: MemoryPartition["layer"] }>;
type TurnTool = Readonly<{ tool: string; argsSummary: string; ok: boolean }>;

export function chatHistoryKey(role: Pick<RoleVersion, "kind" | "roleId">,
  message: Pick<InboxMessage, "segmentId" | "chatLane">): SegmentId {
  return (role.kind !== "executive" ? `direct-${role.roleId}`
    : message.chatLane === "brain" ? `brain-${message.segmentId}` : message.segmentId) as SegmentId;
}

function safeLine(raw: string): string {
  return redactTraceText(raw).replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim();
}

export async function autoRecallMemory(learning: Pick<ReturnType<typeof createLearning>, "search">, run: Run,
  message: InboxMessage | null, signal: AbortSignal): Promise<readonly RecalledMemoryNote[]> {
  if (!message || message.ephemeral || signal.aborted) return [];
  const query = message.content.replace(/\0/g, " ").trim().slice(0, 240);
  if (query.length < 2 || !normalizeMemoryText(query)) return [];
  const recallSignal = AbortSignal.any([signal, AbortSignal.timeout(1200)]);
  let abort = () => {};
  try {
    // Also bound adapters that don't cooperate with cancellation. Never hold the turn open for their result.
    const ended = new Promise<never>((_, reject) => {
      abort = () => reject(recallSignal.reason);
      recallSignal.addEventListener("abort", abort, { once: true });
    });
    const hits = await Promise.race([
      ended, learning.search({ kind: "memory.search", query, runId: run.id, limit: 6 }, recallSignal, { localOnly: true }),
    ]);
    if (recallSignal.aborted) return [];
    const notes: RecalledMemoryNote[] = [];
    let remaining = 1800;
    for (const hit of hits.slice(0, 6)) {
      const scope = hit.scope.layer;
      const title = safeLine(hit.title).slice(0, Math.min(120, remaining - scope.length - 1));
      const content = safeLine(hit.content).slice(0, Math.min(260, remaining - title.length - scope.length));
      if (!content) continue;
      notes.push(Object.freeze({ title, content, scope }));
      remaining -= title.length + content.length + scope.length;
      if (remaining < 12) break;
    }
    return Object.freeze(notes);
  } catch {
    return [];
  } finally {
    recallSignal.removeEventListener("abort", abort);
  }
}

export function formatTurnHandoff(assistantText: string, toolEvents: readonly TurnTool[]): string {
  const prefix = "[本轮操作记录: ";
  let summary = prefix;
  for (const { tool, argsSummary, ok } of toolEvents.slice(0, 6)) {
    const name = /^[\w.-]{1,64}$/.test(tool) ? tool : "工具";
    const args = safeLine(argsSummary).slice(0, 90);
    const item = `${name}${args ? `(${args})` : ""} ${ok ? "✓" : "✗"}`;
    const separator = summary === prefix ? "" : "; ";
    if (summary.length + separator.length + item.length + 1 > 360) break;
    summary += separator + item;
  }
  return summary === prefix ? assistantText : `${assistantText}\n\n${summary}]`;
}

/** Capture only the same sanitized arguments and final status already allowed in the trace stream. */
export function createTurnHandoff(events: ToolTraceEmitter): ToolTraceEmitter & { text(assistantText: string): string } {
  const tools: TurnTool[] = [];
  return {
    toolTrace(run, payload) {
      if (payload.kind === "tool.end" && tools.length < 6) {
        tools.push({ tool: payload.tool, argsSummary: payload.argsSummary, ok: payload.status === "ok" });
      }
      events.toolTrace(run, payload);
    },
    text: assistantText => formatTurnHandoff(assistantText, tools),
  };
}
