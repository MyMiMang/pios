import { randomUUID } from "node:crypto";
import { CompanyError, type CompanyStore } from "../../packages/company/src/index.ts";
import type {
  HostNativeOverlayRequest, Run, VoiceModeBinding, VoiceModeCommand, VoiceModeFrame, VoiceModeReason,
  VoiceModeReplies, VoiceModeScope,
} from "../../packages/contracts/src/index.ts";
import type { PriorDialogTurn } from "../../packages/runtime/src/index.ts";
import { hasCloudSttCredential } from "./voice-config.ts";
import type { VoiceService } from "./voice.ts";
import type { DeterministicVoiceIntent } from "./voice-mode-runner.ts";
import { cleanAsrText } from "./voice-asr-clean.ts";

const uuid = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);
const stopWord = (text: string) => /^(?:停|停止|停下|取消|别动|住手|取消操作|stop|cancel)[。.!！?？,，、;；\s]*$/u.test(text.normalize("NFKC").trim().replace(/[A-Z]/g, ch => ch.toLowerCase()));
const bad = () => new CompanyError("bad_request", "无效的语音操控参数");
const busy = () => new CompanyError("busy", "当前还有语音或主台操作在进行");
const stale = () => new CompanyError("conflict", "本次语音操控已结束");
const leaseMs = 3000;
type Snapshot = Omit<VoiceModeFrame, "seq" | "kind" | "text" | "missionId">;
export type VoiceModeProgress = Partial<Pick<Snapshot, "phase" | "step" | "round" | "action" | "reason" | "effect" | "approvalId" | "callId">>;
type Host = {
  emit(snapshot: Snapshot): VoiceModeFrame;
  busy(): boolean;
  enqueue(id: Run["id"]): void;
  cancel(binding: VoiceModeBinding): boolean;
  abort(binding: VoiceModeBinding): void;
  checkRoute(text: string): DeterministicVoiceIntent | null;
  overlay?: (request: HostNativeOverlayRequest) => Promise<void> | void;
  triggerEmergencyStop?: () => Promise<void> | void;
};
type Mode = {
  memory: { turns: PriorDialogTurn[]; summary: string }; forget?: ReturnType<typeof setTimeout>;
  notice?: AbortController;
  scope: VoiceModeScope; segmentId: Snapshot["segmentId"]; stt: string; expires: number; deadline: number;
  stop: AbortController; timer?: ReturnType<typeof setTimeout>; frame?: VoiceModeFrame;
  transcribing: Set<string>; accepted: Map<string, { text: string; binding: VoiceModeBinding }>;
  bound?: VoiceModeBinding & { intent: DeterministicVoiceIntent | null };
};
export function createVoiceMode(store: CompanyStore, voice: VoiceService, host: Host) {
  let active: Mode | undefined, generation = 0, closed = false;
  const ended = new Map<string, VoiceModeFrame>();
  function syncOverlay(phase: "listening" | "stopped" | "hidden", text?: string) {
    if (!host.overlay) return;
    const clean = text ? [...text.replace(/[\r\n\p{Cc}]+/gu, " ").trim()].slice(0, 40).join("") : undefined;
    try { void Promise.resolve(host.overlay(clean ? { phase, text: clean } : { phase })).catch(() => {}); } catch { /* non-blocking */ }
  }
  function triggerStop() {
    if (!host.triggerEmergencyStop) return;
    try { void Promise.resolve(host.triggerEmergencyStop()).catch(() => {}); } catch { /* non-blocking */ }
  }
  function publish(mode: Mode, patch: Partial<Snapshot> = {}) {
    const prior = mode.frame;
    return mode.frame = host.emit({
      utteranceId: prior?.utteranceId ?? null, phase: prior?.phase ?? "arming", step: prior?.step ?? "capture",
      round: prior?.round ?? 0, action: prior?.action ?? 0, reason: prior?.reason ?? null, effect: prior?.effect ?? "none",
      callId: prior?.callId ?? null, approvalId: prior?.approvalId ?? null, ...patch,
      ...mode.scope, segmentId: mode.segmentId, runId: mode.bound?.runId ?? null,
      messageId: mode.bound?.messageId ?? null, attempt: mode.bound?.attempt ?? 0,
    });
  }
  function forgetVision(mode: Mode) {
    clearTimeout(mode.forget);
    mode.memory.turns = [];
    mode.memory.summary = "";
  }
  function terminal(mode: Mode, reason: VoiceModeReason) {
    if (active !== mode) return;
    forgetVision(mode); mode.notice?.abort();
    active = undefined;
    if (!mode.frame) return;
    ended.set(mode.scope.modeId, publish(mode, { phase: "ended", step: "cleanup", reason }));
    if (ended.size > 16) ended.delete(ended.keys().next().value!);
    syncOverlay("hidden");
  }
  function finish(mode: Mode, reason: VoiceModeReason) {
    if (active !== mode) return;
    clearTimeout(mode.timer); forgetVision(mode);
    mode.stop.abort(stale());
    if (!mode.bound || host.cancel(mode.bound)) terminal(mode, reason);
    else {
      publish(mode, { phase: "stopping", step: "cleanup", reason,
        ...(mode.frame?.phase === "acting" ? { effect: "unknown" as const } : {}) });
      syncOverlay("stopped", "已停手");
      host.abort(mode.bound);
    }
  }
  function check(mode: Mode) {
    if (active !== mode || closed || mode.stop.signal.aborted) throw stale();
    if (store.getCompany().segmentId !== mode.segmentId) { finish(mode, "focus_lost"); throw stale(); }
    if (Date.now() >= Math.min(mode.deadline, mode.expires)) { finish(mode, "deadline"); throw stale(); }
    return mode;
  }
  function arm(mode: Mode) {
    clearTimeout(mode.timer);
    mode.timer = setTimeout(() => { try { check(mode); arm(mode); } catch { /* expired */ } },
      Math.max(1, Math.min(mode.expires, mode.deadline) - Date.now()));
    mode.timer.unref();
  }
  function matches(scope: VoiceModeScope) { return active?.scope.modeId === scope.modeId && active.scope.generation === scope.generation ? active : undefined; }
  function binding(run: Run) {
    const b = active?.bound;
    return b && run.target.kind === "chat" && run.target.messageId === b.messageId && run.id === b.runId && run.attempt === b.attempt ? active : undefined;
  }
  async function command(c: VoiceModeCommand, signal: AbortSignal): Promise<VoiceModeReplies[keyof VoiceModeReplies]> {
    signal.throwIfAborted();
    if (c.kind === "voice.mode.start") {
      if (!uuid(c.segmentId) || !["openai_compat", "local_streaming", "local_onnx"].includes(c.stt) || !["preview_2s", "manual", "direct"].includes(c.send)) throw bad();
      if (closed || store.getCompany().segmentId !== c.segmentId) throw stale();
      if (active || host.busy()) throw busy();
      const mode: Mode = active = { scope: { modeId: randomUUID(), generation: ++generation }, segmentId: c.segmentId,
        stt: c.stt, expires: Date.now() + leaseMs, deadline: Date.now() + 600_000,
        memory: { turns: [], summary: "" }, stop: new AbortController(), transcribing: new Set(), accepted: new Map() };
      arm(mode);
      try {
        const deadline = AbortSignal.any([signal, mode.stop.signal, AbortSignal.timeout(450)]);
        const config = await voice.getConfig(deadline);
        deadline.throwIfAborted(); check(mode);
        if (!config.enabled || config.sttMode !== c.stt) throw stale();
        if (c.stt === "openai_compat" && !hasCloudSttCredential(config)) {
          const userDetail = "云端语音识别尚未填写 API 密钥，请先在「设置 › 常规 › 语音」保存识别密钥。";
          throw new CompanyError("conflict", userDetail, { userDetail });
        }
        if (c.stt === "local_onnx" && (config.localAsrStatus?.state !== "ready" ||
          !config.localAsrStatus.models.some(m => m.id === config.localAsrModel && m.installed))) {
          throw new CompanyError("not_installed", "本地高精度语音模型尚未下载，请先在语音设置中一键下载。");
        }
        if (host.busy()) throw busy();
        publish(mode);
        syncOverlay("listening", "语音操控已开启");
        return { ...mode.scope, bootId: store.bootId, leaseMs };
      } catch (error) { finish(mode, "stt_failed"); throw error; }
    }
    if (!uuid(c.modeId) || !Number.isSafeInteger(c.generation) || c.generation <= 0) throw bad();
    const candidate = matches(c), final = ended.get(c.modeId);
    if (c.kind === "voice.mode.status") {
      if (candidate && !candidate.stop.signal.aborted) { try { check(candidate); } catch { /* report resulting snapshot */ } }
      return candidate?.frame ?? (final?.generation === c.generation ? final : null);
    }
    if (c.kind === "voice.mode.stop") {
      if (!["button", "escape", "spoken", "blur", "unmount", "stream_lost", "capture_error"].includes(c.why)) throw bad();
      if (!candidate && final?.generation !== c.generation) throw stale();
      if (c.why === "escape" || c.why === "spoken" || (c.why === "button" && candidate?.bound)) triggerStop();
      if (candidate && !candidate.stop.signal.aborted) finish(candidate,
        c.why === "blur" || c.why === "unmount" ? "focus_lost" : c.why === "stream_lost" ? "stream_lost" : "user_stopped");
      else syncOverlay("hidden");
      return { ok: true, state: matches(c) ? "stopping" : "ended" };
    }
    if (!candidate?.frame) throw stale();
    const mode = check(candidate);
    if (c.kind === "voice.mode.keepalive") { mode.expires = Date.now() + leaseMs; arm(mode); return { ok: true }; }
    if (c.kind === "voice.mode.capture") {
      if (!["listening", "recognizing", "preview", "speaking"].includes(c.phase) ||
          !(uuid(c.utteranceId) || (c.utteranceId === null && c.phase === "listening"))) throw bad();
      if (mode.bound) throw busy();
      if (c.phase === "speaking" && (mode.frame?.utteranceId !== c.utteranceId || mode.frame?.reason !== "completed")) throw stale();
      publish(mode, { phase: c.phase, step: "capture", utteranceId: c.utteranceId,
        reason: c.phase === "speaking" ? "completed" : null, effect: "none", action: 0, round: 0, callId: null, approvalId: null });
      const label = c.phase === "recognizing" ? "正在识别语音" : c.phase === "speaking" ? "正在播报回复" : "正在聆听";
      syncOverlay("listening", label);
      return { ok: true };
    }
    if (!("utteranceId" in c) || !uuid(c.utteranceId)) throw bad();
    if (c.kind === "voice.mode.transcribe") {
      if ((mode.stt !== "openai_compat" && mode.stt !== "local_onnx") || (c.purpose !== "command" && c.purpose !== "stop_only") ||
          typeof c.audioBase64 !== "string" || typeof c.mediaType !== "string" || c.mediaType.length > 80 ||
          Buffer.byteLength(c.audioBase64, "base64") > (c.purpose === "command" ? 4 : 1) * 1024 * 1024) throw bad();
      if (mode.transcribing.has(c.purpose) || (c.purpose === "command" && (mode.bound || mode.frame?.utteranceId !== c.utteranceId))) throw busy();
      mode.transcribing.add(c.purpose);
      try {
        const deadline = AbortSignal.any([signal, mode.stop.signal, AbortSignal.timeout(15_000)]);
        const result = await voice.transcribe(c.audioBase64, c.mediaType, deadline, mode.stt);
        deadline.throwIfAborted(); check(mode);
        if (c.purpose === "command" && mode.frame?.utteranceId !== c.utteranceId) throw stale();
        const text = cleanAsrText(result.text);
        return { text: c.purpose === "stop_only" && !stopWord(text) ? "" : text };
      } finally { mode.transcribing.delete(c.purpose); }
    }
    if (c.kind !== "voice.mode.submit" || typeof c.text !== "string" || /[\uD800-\uDFFF]/u.test(c.text) ||
        c.text.length > 2000 || Buffer.byteLength(c.text) > 8192) throw bad();
    const text = cleanAsrText(c.text);
    if (!text || stopWord(text)) throw bad();
    const previous = mode.accepted.get(c.utteranceId);
    if (previous) { if (previous.text !== text) throw stale(); return previous.binding; }
    if (mode.bound || host.busy() || mode.accepted.size >= 128) throw busy();
    if (mode.frame?.utteranceId !== c.utteranceId) throw stale();
    const intent = host.checkRoute(text);
    const run = store.acceptVoiceMessage(mode.segmentId, c.utteranceId, text);
    if (run.target.kind !== "chat") throw stale();
    const bound = { runId: run.id, messageId: run.target.messageId, attempt: run.attempt };
    mode.bound = { ...bound, intent };
    mode.accepted.set(c.utteranceId, { text, binding: bound });
    publish(mode, { phase: "thinking", step: "route", utteranceId: c.utteranceId, reason: null, effect: "none",
      action: 0, round: 0, callId: null, approvalId: null });
    host.enqueue(run.id);
    return bound;
  }
  return Object.freeze({ command,
    queued(run: Run) { const mode = binding(run); return !!mode && !mode.stop.signal.aborted; },
    bind(run: Run) {
      const mode = binding(run);
      if (!mode?.bound) throw stale();
      check(mode);
      clearTimeout(mode.forget);
      const remind = () => {
        if (mode.notice || mode.stop.signal.aborted || binding(run) !== mode) return;
        mode.notice = new AbortController();
        const signal = AbortSignal.any([mode.stop.signal, mode.notice.signal, AbortSignal.timeout(12_000)]);
        // Cloud TTS only returns bytes to the UI. Play this fixed, non-sensitive cue locally.
        void Promise.resolve().then(() => voice.speak("这一步需要你确认一下，点上方悬浮条就能打开确认卡。", signal, true)).catch(() => {});
      };
      return { memory: mode.memory, remind, signal: mode.stop.signal, intent: mode.bound.intent, report: (patch: VoiceModeProgress) => {
        if (active === mode && !mode.stop.signal.aborted) {
          check(mode);
          if (patch.phase && patch.phase !== "awaiting_approval") { mode.notice?.abort(); delete mode.notice; }
          publish(mode, patch);
        }
      } };
    },
    project(run: Run, patch: VoiceModeProgress) {
      const mode = binding(run);
      if (mode && !mode.stop.signal.aborted) publish(mode, patch);
    },
    settled(run: Run, reason: VoiceModeReason = "completed") {
      const mode = binding(run);
      if (!mode) return;
      if (mode.stop.signal.aborted) terminal(mode, mode.frame?.reason ?? reason);
      else {
        publish(mode, { phase: "listening", step: "capture", reason });
        syncOverlay("listening", reason === "human_takeover" ? "真人接管，请继续说话" : "正在聆听");
        mode.notice?.abort(); delete mode.notice;
        mode.forget = setTimeout(() => forgetVision(mode), 300_000);
        mode.forget.unref();
        delete mode.bound;
      }
    },
    close() { closed = true; if (active && !active.stop.signal.aborted) finish(active, "stream_lost"); else syncOverlay("hidden"); },
  });
}
