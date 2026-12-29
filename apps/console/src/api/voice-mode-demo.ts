import type {
  MessageId, RunId, SegmentId, VoiceConfigView, VoiceModeCapturePhase, VoiceModeFrame,
  VoiceModeReplies, VoiceModeScope, VoiceModeSend, VoiceModeStopWhy, VoiceModeStt,
} from "@pios/contracts";
import { ConsoleApiError } from "./ipc-errors.ts";
import { isVoiceModeStopCommand } from "./voice-mode-audio.ts";

interface DemoVoiceModeSession {
  readonly modeId: string;
  readonly generation: number;
  readonly bootId: string;
  readonly segmentId: SegmentId;
  readonly stt: VoiceModeStt;
  readonly send: VoiceModeSend;
  seq: number;
  frame: VoiceModeFrame;
  ended: boolean;
}

export function createDemoVoiceModeHandlers(opts: {
  readonly getVoiceConfig: () => VoiceConfigView;
  readonly nextId: (prefix: string) => string;
}) {
  let active: DemoVoiceModeSession | null = null;
  let generation = 0;

  const requireScope = (scope: VoiceModeScope): DemoVoiceModeSession => {
    if (!active || active.ended || active.modeId !== scope.modeId || active.generation !== scope.generation) {
      throw new ConsoleApiError("conflict");
    }
    return active;
  };

  return {
    reset() { active = null; },

    async voiceModeStart(input: {
      readonly segmentId: SegmentId;
      readonly stt: VoiceModeStt;
      readonly send: VoiceModeSend;
    }): Promise<VoiceModeReplies["voice.mode.start"]> {
      const cfg = opts.getVoiceConfig();
      if (!cfg.enabled || cfg.sttMode === "off" || cfg.sttMode !== input.stt) {
        throw new ConsoleApiError("conflict");
      }
      if (input.stt === "local_onnx") {
        const st = cfg.localAsrStatus;
        const target = cfg.localAsrModel ?? st?.activeModel ?? "sensevoice-small";
        const ok = Boolean(st?.runtimeInstalled && st.models.some(m => m.id === target && m.installed));
        if (!ok) throw new ConsoleApiError("not_installed");
      }
      if (active && !active.ended) throw new ConsoleApiError("busy");
      generation += 1;
      const modeId = opts.nextId("vm");
      const bootId = "demo-boot-1";
      const frame: VoiceModeFrame = {
        kind: "voice.mode", seq: 1, text: "", missionId: null,
        modeId, generation, segmentId: input.segmentId, utteranceId: null,
        runId: null, messageId: null, attempt: 0,
        phase: "arming", step: "capture", round: 0, action: 0,
        callId: null, approvalId: null, reason: null, effect: "none",
      };
      active = { modeId, generation, bootId, segmentId: input.segmentId, stt: input.stt, send: input.send, seq: 1, frame, ended: false };
      return { modeId, generation, bootId, leaseMs: 3000 };
    },

    async voiceModeKeepalive(scope: VoiceModeScope): Promise<VoiceModeReplies["voice.mode.keepalive"]> {
      requireScope(scope);
      return { ok: true };
    },

    async voiceModeCapture(
      input: VoiceModeScope & { readonly phase: VoiceModeCapturePhase; readonly utteranceId: string | null },
    ): Promise<VoiceModeReplies["voice.mode.capture"]> {
      const s = requireScope(input);
      if (input.phase === "speaking" && (s.frame.utteranceId !== input.utteranceId || s.frame.reason !== "completed")) {
        throw new ConsoleApiError("conflict");
      }
      s.seq += 1;
      s.frame = {
        ...s.frame, seq: s.seq, phase: input.phase, step: "capture", utteranceId: input.utteranceId,
        reason: input.phase === "speaking" ? "completed" : null,
      };
      return { ok: true };
    },

    async voiceModeTranscribe(
      input: VoiceModeScope & {
        readonly utteranceId: string;
        readonly purpose: "command" | "stop_only";
        readonly audioBase64: string;
        readonly mediaType: string;
      },
    ): Promise<VoiceModeReplies["voice.mode.transcribe"]> {
      const s = requireScope(input);
      if (s.stt !== "openai_compat" && s.stt !== "local_onnx") throw new ConsoleApiError("bad_request");
      if (input.purpose === "stop_only") return { text: "" };
      return { text: "帮我看一下今天待办并整理摘要" };
    },

    async voiceModeSubmit(
      input: VoiceModeScope & { readonly utteranceId: string; readonly text: string },
    ): Promise<VoiceModeReplies["voice.mode.submit"]> {
      const s = requireScope(input);
      if (!input.text.trim() || isVoiceModeStopCommand(input.text, true)) throw new ConsoleApiError("bad_request");
      if (s.frame.utteranceId !== input.utteranceId) throw new ConsoleApiError("conflict");
      const messageId = opts.nextId("msg-vm") as MessageId;
      const runId = opts.nextId("run-vm") as RunId;
      s.seq += 1;
      s.frame = {
        ...s.frame, seq: s.seq, phase: "listening", step: "capture",
        utteranceId: input.utteranceId, runId: null, messageId, attempt: 1, reason: "completed",
      };
      return { messageId, runId, attempt: 1 };
    },

    async voiceModeStop(
      input: VoiceModeScope & { readonly why: VoiceModeStopWhy },
    ): Promise<VoiceModeReplies["voice.mode.stop"]> {
      if (active && active.modeId === input.modeId && active.generation === input.generation && !active.ended) {
        active.ended = true;
        active.seq += 1;
        active.frame = { ...active.frame, seq: active.seq, phase: "ended", step: "cleanup", reason: "user_stopped" };
      }
      return { ok: true, state: "ended" };
    },

    async voiceModeStatus(scope: VoiceModeScope): Promise<VoiceModeReplies["voice.mode.status"]> {
      if (active && active.modeId === scope.modeId && active.generation === scope.generation) {
        return active.frame;
      }
      return null;
    },
  };
}
