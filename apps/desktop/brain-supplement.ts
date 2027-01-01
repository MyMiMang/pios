import { randomUUID } from "node:crypto";
import type { CompanyStore } from "../../packages/company/src/index.ts";
import type { InboxMessage, MessageInput, Run, RunId, SegmentId } from "../../packages/contracts/src/index.ts";
import type { ActiveSessionControl } from "../../packages/pi-adapter/src/index.ts";
import type { BrainSupplementMode, BrainSupplementResult } from "./coordination-tools.ts";
import { redactTraceText } from "./tool-trace.ts";

const prefix = "brain-supplement-";
export const isBrainSupplement = (message: InboxMessage) =>
  message.chatLane === "brain" && message.clientId.startsWith(prefix);
export const isAttachmentPlaceholder = (text: string) =>
  ["请查看我发送的图片", "请查看我附带的文件", "请查看我发送的图片和附带的文件", "请查看我附带的文件或图片"].includes(text.trim());

export type ActiveBrainTask = Readonly<{ runId: RunId; state: Run["state"]; goalExcerpt: string; startedAt: number | null }>;

export function createBrainSupplements(store: CompanyStore, host: {
  runs(): Iterable<RunId>;
  control(id: RunId): ActiveSessionControl | undefined;
  abort(id: RunId): void;
  submit(input: MessageInput, redirectQueued?: RunId): InboxMessage;
  closing(): boolean;
}) {
  const pending = new Map<RunId, string[]>(), starts = new Map<RunId, number>();
  function current(segmentId: SegmentId) {
    if (host.closing()) return;
    for (const id of host.runs()) {
      const run = store.getRun(id);
      if (run.target.kind !== "chat" || !["running", "waiting_approval", "queued"].includes(run.state)) continue;
      const message = store.getMessage(run.target.messageId);
      if (message.chatLane === "brain" && message.segmentId === segmentId && !message.ephemeral &&
          store.getRoleVersion(run.roleVersionId).kind === "executive") return { run, message };
    }
  }
  function enqueue(original: InboxMessage, supplements: readonly string[], redirectQueued?: RunId) {
    let replyToId = original.id;
    for (const content of supplements) {
      replyToId = host.submit({ clientId: prefix + randomUUID(), content, segmentId: original.segmentId, chatLane: "brain",
        replyToId }, redirectQueued).id;
      redirectQueued = undefined;
    }
  }
  async function supplementBrain(segmentId: SegmentId, supplement: string, mode: BrainSupplementMode): Promise<BrainSupplementResult> {
    const active = current(segmentId);
    if (!active) return { ok: false, reason: "no_active_brain_task", message: "当前话题没有进行中的总控大脑任务" };
    const { run, message } = active, control = host.control(run.id);
    if (mode === "append") {
      if (control?.followUp) {
        await control.followUp(supplement);
        return { ok: true, mode, runId: run.id, delivered: "follow_up" };
      }
      const list = pending.get(run.id) ?? [];
      list.push(supplement);
      pending.set(run.id, list);
      return { ok: true, mode, runId: run.id, delivered: "queued" };
    }
    if (control?.steer) {
      await control.steer(supplement);
      return { ok: true, mode, runId: run.id, delivered: "steered" };
    }
    enqueue(message, [supplement, ...(pending.get(run.id) ?? [])], run.state === "queued" ? run.id : undefined);
    pending.delete(run.id);
    if (run.state !== "queued") host.abort(run.id);
    return { ok: true, mode, runId: run.id, delivered: "restarted" };
  }
  function flush(run: Run, message: InboxMessage) {
    starts.delete(run.id);
    const list = pending.get(run.id);
    pending.delete(run.id);
    if (list && !host.closing()) enqueue(message, list);
  }
  function summary(segmentId: SegmentId): ActiveBrainTask | null {
    const active = current(segmentId);
    if (!active) return null;
    const { run, message } = active;
    const goal = message.clientId.startsWith("brain-escalate-") ? message.content.split(/\n目标：/, 2)[1]?.split(/\n背景：/, 1)[0] : null;
    const ownerText = !goal && message.clientId.startsWith("brain-escalate-") && message.replyToId
      ? (() => { try { return store.resolveOwnerSourceMessage(message.id).content; } catch { return null; } })()
      : null;
    return { runId: run.id, state: run.state, goalExcerpt: redactTraceText(goal ?? ownerText ?? message.content).slice(0, 240),
      startedAt: starts.get(run.id) ?? null };
  }
  return { supplementBrain, summary, flush, started: (id: RunId) => starts.set(id, Date.now()),
    clear: () => { pending.clear(); starts.clear(); } };
}
