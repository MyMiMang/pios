import type {
  ChatApprovalCard, CliChannelKind, MessageId, MissionId, Run, RunFrame, RunId, SegmentId, StreamFrame, StreamPage,
  WorkProgress,
} from "../../packages/contracts/src/index.ts";
import { RuntimeError } from "../../packages/runtime/src/index.ts";

export function createStream(bootId: string) {
  const listeners = new Set<() => void>();
  function onFrame(ready: () => void) {
    listeners.add(ready);
    return () => { listeners.delete(ready); };
  }
  const frames: StreamFrame[] = [];
  let seq = 0, size = 0;
  function publish(run: Run, kind: RunFrame["kind"], text = "", roleTitle?: string, segmentId?: SegmentId | null) {
    append({
      seq: ++seq, runId: run.id, attempt: run.attempt, missionId: run.missionId, kind, text,
      messageId: run.target.kind === "chat" ? run.target.messageId : null,
      roleId: run.roleId,
      ...(roleTitle ? { roleTitle } : {}),
      ...(segmentId !== undefined ? { segmentId } : {}),
    });
  }
  // Also works before a company has been initialized. No account or authentication details in the stream.
  function cliChanged(channelKind: CliChannelKind) {
    append({ seq: ++seq, kind: "cli.changed", channelKind, runId: null, attempt: 0, missionId: null, messageId: null, text: "" });
  }
  function runtimeChanged(channel: string) {
    append({ seq: ++seq, kind: "runtime.changed", channel, runId: null, attempt: 0, missionId: null, messageId: null, text: "" });
  }
  function hindsightChanged() {
    append({ seq: ++seq, kind: "hindsight.changed", runId: null, attempt: 0, missionId: null, messageId: null, text: "" });
  }
  function desktopChanged() {
    append({ seq: ++seq, kind: "desktop.changed", runId: null, attempt: 0, missionId: null, messageId: null, text: "" });
  }
  function driverChanged() {
    append({ seq: ++seq, kind: "driver.changed", runId: null, attempt: 0, missionId: null, messageId: null, text: "" });
  }
  function permissionsChanged() {
    append({ seq: ++seq, kind: "permissions.changed", runId: null, attempt: 0, missionId: null, messageId: null, text: "" });
  }
  function chatApproval(card: ChatApprovalCard, attempt: number, messageId: MessageId | null) {
    append({
      seq: ++seq, kind: "chat.approval", approvalId: card.id, tool: card.tool, summary: card.summary,
      runId: card.runId, attempt, missionId: null, messageId, text: card.state,
    });
  }
  function workProgress(work: WorkProgress, segmentId: SegmentId,
    meta?: Readonly<{ runId?: RunId | null; missionId?: MissionId | null; messageId?: MessageId | null; attempt?: number }>) {
    append({
      seq: ++seq, kind: "work.progress", work, segmentId,
      runId: meta?.runId ?? null, missionId: meta?.missionId ?? null,
      messageId: meta?.messageId ?? null, attempt: meta?.attempt ?? 0, text: "",
    });
  }
  function append(frame: StreamFrame) {
    frames.push(Object.freeze(frame));
    size += frame.text.length;
    while (size > 524_288 || frames.length > 2048) size -= frames.shift()!.text.length;
    for (const ready of listeners) queueMicrotask(ready);
  }
  function after(cursor: number, limit = 100, previousBoot = bootId): StreamPage {
    if (!Number.isSafeInteger(cursor) || cursor < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 500)
      throw new RuntimeError("invalid_cursor");
    const gap = previousBoot !== bootId || cursor > seq || cursor < (frames[0]?.seq ?? 1) - 1;
    const page = frames.filter(f => f.seq > (gap ? 0 : cursor)).slice(0, limit);
    return { bootId, frames: page, nextCursor: page.at(-1)?.seq ?? seq, watermark: seq, gap };
  }
  return Object.freeze({
    publish, after, onFrame, cliChanged, driverChanged, runtimeChanged, hindsightChanged,
    desktopChanged, permissionsChanged, chatApproval, workProgress,
  });
}
