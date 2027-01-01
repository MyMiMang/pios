import type {
  ChatApprovalCard, CliChannelKind, HostActionFrame, MessageId, MissionId, Run, RunFrame, RunId, SegmentId, StreamFrame, StreamPage,
  ChatLane, RoleId, StageCard, ToolTraceFrame, ToolTraceQuery, ToolTraceRecord, VoiceModeFrame, WorkProgress,
} from "../../packages/contracts/src/index.ts";
import { RuntimeError } from "../../packages/runtime/src/index.ts";
import { createPublicStreamSanitizer } from "./public-projection.ts";

const TRACE_LIMIT = 1_200;
const ROLE_TRACE_RESERVE = 80;

export function createStream(bootId: string) {
  const listeners = new Set<() => void>();
  function onFrame(ready: () => void) {
    listeners.add(ready);
    return () => { listeners.delete(ready); };
  }
  const frames: StreamFrame[] = [];
  const traces = new Map<string, ToolTraceRecord>();
  const streamSanitizer = createPublicStreamSanitizer();
  let seq = 0, size = 0;
  function publish(run: Run, kind: RunFrame["kind"], text = "", roleTitle?: string, segmentId?: SegmentId | null, chatLane?: ChatLane) {
    const meta = {
      runId: run.id, attempt: run.attempt, missionId: run.missionId,
      messageId: run.target.kind === "chat" ? run.target.messageId : null,
      roleId: run.roleId,
      ...(roleTitle ? { roleTitle } : {}),
      ...(segmentId !== undefined ? { segmentId } : {}),
      ...(chatLane !== undefined ? { chatLane } : {}),
    };
    let effectiveText = text;
    if (run.target.kind === "chat") {
      const streamKey = `${run.id}:${run.attempt}`;
      if (kind === "started") {
        streamSanitizer.reset(streamKey);
      } else if (kind === "delta") {
        effectiveText = streamSanitizer.push(streamKey, text);
        if (!effectiveText && text) return;
      } else if (kind === "settled") {
        const tail = streamSanitizer.finish(streamKey);
        if (tail) append({ seq: ++seq, ...meta, kind: "delta", text: tail });
      }
    }
    append({ seq: ++seq, ...meta, kind, text: effectiveText });
  }
  function voiceMode(snapshot: Omit<VoiceModeFrame, "seq" | "kind" | "text" | "missionId">): VoiceModeFrame {
    const frame: VoiceModeFrame = Object.freeze({ ...snapshot, seq: ++seq, kind: "voice.mode", text: "", missionId: null });
    append(frame);
    return frame;
  }
  function hostAction(run: Run, callId: string, phase: HostActionFrame["phase"]) {
    append({ seq: ++seq, kind: "host.action", runId: run.id, attempt: run.attempt, missionId: run.missionId,
      messageId: run.target.kind === "chat" ? run.target.messageId : null, callId, phase, text: "" });
  }
  // Also works before a company has been initialized. No account or authentication details in the stream.
  function cliChanged(channelKind: CliChannelKind) {
    append({ seq: ++seq, kind: "cli.changed", channelKind, runId: null, attempt: 0, missionId: null, messageId: null, text: "" });
  }
  function runtimeChanged(channel: string) {
    append({ seq: ++seq, kind: "runtime.changed", channel, runId: null, attempt: 0, missionId: null, messageId: null, text: "" });
  }
  function voiceChanged(kind: "voice.asr.changed" | "voice.tts.changed" | "voice.kws.changed") {
    append({ seq: ++seq, kind, runId: null, attempt: 0, missionId: null, messageId: null, text: "" });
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
  type FrameMeta = Readonly<{ runId?: RunId | null; missionId?: MissionId | null; messageId?: MessageId | null; attempt?: number }>;
  function stageCard(card: StageCard, meta?: FrameMeta) {
    append({ seq: ++seq, kind: "stage.card", card, text: "", runId: meta?.runId ?? null, attempt: meta?.attempt ?? 0,
      missionId: meta?.missionId ?? card.missionId, messageId: meta?.messageId ?? card.messageId, segmentId: card.segmentId });
  }
  function workProgress(work: WorkProgress, segmentId: SegmentId, meta?: FrameMeta) {
    append({
      seq: ++seq, kind: "work.progress", work, segmentId,
      runId: meta?.runId ?? null, missionId: meta?.missionId ?? null,
      messageId: meta?.messageId ?? null, attempt: meta?.attempt ?? 0, text: "",
    });
  }
  function trimToolTraces() {
    while (traces.size > TRACE_LIMIT) {
      const roles = new Map<RoleId, { count: number; oldest: string }>();
      for (const [callId, trace] of traces) {
        const role = roles.get(trace.roleId);
        if (role) role.count++;
        else roles.set(trace.roleId, { count: 1, oldest: callId });
      }
      let max = ROLE_TRACE_RESERVE, oldest = traces.keys().next().value!;
      // Role order breaks ties in favor of evicting the globally older of the tied records.
      for (const role of roles.values()) {
        if (role.count > max) {
          max = role.count;
          oldest = role.oldest;
        }
      }
      traces.delete(oldest);
    }
  }
  function toolTrace(
    run: Run,
    payload: Readonly<{
      kind: ToolTraceFrame["kind"];
      callId: string;
      tool: string;
      argsSummary: string;
      status: ToolTraceFrame["status"];
      outputPreview?: string;
      durationMs?: number;
      roleTitle?: string;
      segmentId?: SegmentId | null;
      chatLane?: ChatLane;
    }>,
  ) {
    const frame: ToolTraceFrame = {
      seq: ++seq,
      kind: payload.kind,
      runId: run.id,
      attempt: run.attempt,
      missionId: run.missionId,
      messageId: run.target.kind === "chat" ? run.target.messageId : null,
      roleId: run.roleId,
      ...(payload.roleTitle ? { roleTitle: payload.roleTitle } : {}),
      ...(payload.segmentId !== undefined ? { segmentId: payload.segmentId } : {}),
      ...(payload.chatLane !== undefined ? { chatLane: payload.chatLane } : {}),
      callId: payload.callId,
      tool: payload.tool,
      argsSummary: payload.argsSummary,
      status: payload.status,
      ...(payload.outputPreview !== undefined ? { outputPreview: payload.outputPreview } : {}),
      ...(payload.durationMs !== undefined ? { durationMs: payload.durationMs } : {}),
      text: "",
    };
    const startedAt = traces.get(frame.callId)?.startedAt ?? Date.now() - (frame.durationMs ?? 0);
    traces.set(frame.callId, Object.freeze({ ...frame, startedAt }));
    trimToolTraces();
    append(frame);
  }
  function recentToolTraces(filter: ToolTraceQuery = {}): readonly ToolTraceRecord[] {
    const limit = filter.limit ?? 80;
    if (!Number.isSafeInteger(limit) || limit < 1) throw new RuntimeError("invalid_trace_limit", "bad_request");
    return [...traces.values()].filter(frame =>
      (filter.roleId == null || frame.roleId === filter.roleId) &&
      (filter.messageId == null || frame.messageId === filter.messageId) &&
      (filter.missionId == null || frame.missionId === filter.missionId),
    ).slice(-Math.min(limit, 200));
  }
  function weight(frame: StreamFrame) {
    if (frame.kind === "system.lifecycle" || frame.kind === "stage.card" || frame.kind === "voice.mode") return Buffer.byteLength(JSON.stringify(frame));
    return frame.text.length + (frame.kind === "tool.start" || frame.kind === "tool.end"
      ? frame.argsSummary.length + (frame.outputPreview?.length ?? 0) : 0);
  }
  function append(frame: StreamFrame) {
    frames.push(Object.freeze(frame));
    size += weight(frame);
    while (size > 524_288 || frames.length > 2048) size -= weight(frames.shift()!);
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
    lifecycle(lifecycle: import("../../packages/contracts/src/index.ts").SystemLifecycleState) {
      append({ seq: ++seq, kind: "system.lifecycle", lifecycle, runId: null, attempt: 0, missionId: null, messageId: null, text: "" });
    },
    headDecisionChanged({ id, missionId, state }: import("../../packages/contracts/src/index.ts").HeadDecisionRecord) {
      append({ seq: ++seq, kind: "head.decision.changed", id, missionId, state, runId: null, attempt: 0, messageId: null, text: "" });
    },
    publish, hostAction, voiceMode, after, onFrame, cliChanged, driverChanged, runtimeChanged, hindsightChanged,
    voiceAsrChanged: () => voiceChanged("voice.asr.changed"),
    voiceTtsChanged: () => voiceChanged("voice.tts.changed"),
    voiceKwsChanged: () => voiceChanged("voice.kws.changed"),
    desktopChanged, permissionsChanged, chatApproval, stageCard, workProgress, toolTrace, recentToolTraces,
  });
}
