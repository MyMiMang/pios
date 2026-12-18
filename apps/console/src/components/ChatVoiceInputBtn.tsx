import { useEffect, useRef, useState } from "react";
import { MicIcon, StopIcon } from "./Icons.tsx";

interface ChatVoiceInputBtnProps {
  readonly busy: boolean;
  readonly onTranscribe: (audioBase64: string, mediaType: string) => Promise<string | null>;
  readonly onResult: (text: string) => void;
  readonly onNotify: (msg: string) => void;
}

const PREFERRED_MIMES = ["audio/webm", "audio/mp4", "audio/ogg"] as const;
const MAX_RECORD_MS = 60_000;

function bufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  const chunk = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += chunk) {
    parts.push(String.fromCharCode(...bytes.subarray(i, i + chunk)));
  }
  return btoa(parts.join(""));
}

function normalizeAudioMime(raw: string): string {
  const base = raw.split(";")[0]?.trim().toLowerCase() ?? "";
  if (base === "audio/webm" || base === "audio/mp4" || base === "audio/ogg" || base === "audio/wav" || base === "audio/mpeg") {
    return base;
  }
  return "audio/webm";
}

export function ChatVoiceInputBtn({
  busy,
  onTranscribe,
  onResult,
  onNotify,
}: ChatVoiceInputBtnProps) {
  const [recording, setRecording] = useState(false);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number | null>(null);

  const releaseMedia = () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) track.stop();
      streamRef.current = null;
    }
    recorderRef.current = null;
  };

  useEffect(() => () => {
    if (recorderRef.current && recorderRef.current.state !== "inactive") {
      try { recorderRef.current.stop(); } catch { /* ignore */ }
    }
    releaseMedia();
  }, []);

  const stopRecording = () => {
    const rec = recorderRef.current;
    if (rec && rec.state !== "inactive") {
      try { rec.stop(); } catch { releaseMedia(); setRecording(false); }
    } else {
      releaseMedia();
      setRecording(false);
    }
  };

  const startRecording = async () => {
    if (busy || recording) return;
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      onNotify("当前运行环境不支持麦克风录音，请改用文字输入。");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      chunksRef.current = [];
      const mimeType = PREFERRED_MIMES.find(m => MediaRecorder.isTypeSupported(m));
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      recorderRef.current = recorder;

      recorder.ondataavailable = ev => {
        if (ev.data.size > 0) chunksRef.current.push(ev.data);
      };
      recorder.onstop = () => {
        const parts = chunksRef.current;
        chunksRef.current = [];
        const resolvedMime = normalizeAudioMime(recorder.mimeType || mimeType || "audio/webm");
        releaseMedia();
        setRecording(false);
        if (parts.length === 0) return;
        const blob = new Blob(parts, { type: resolvedMime });
        void blob.arrayBuffer()
          .then(buf => onTranscribe(bufferToBase64(buf), resolvedMime))
          .then(text => { if (text) onResult(text); });
      };
      recorder.onerror = () => {
        releaseMedia();
        setRecording(false);
        onNotify("录音过程出现异常，请稍后再试。");
      };

      recorder.start();
      setRecording(true);
      timerRef.current = window.setTimeout(() => stopRecording(), MAX_RECORD_MS);
    } catch {
      releaseMedia();
      setRecording(false);
      onNotify("未能获得麦克风权限，请在系统设置中允许 PiOS 访问麦克风后重试。");
    }
  };

  return (
    <button
      type="button"
      id="btn-chat-voice-input"
      className={`icon-action${recording ? " is-recording" : ""}`}
      disabled={busy && !recording}
      aria-pressed={recording}
      aria-label={recording ? "停止录音并转写" : "语音输入"}
      onClick={() => (recording ? stopRecording() : void startRecording())}
    >
      {recording ? <><StopIcon /> 结束说话</> : busy ? <><MicIcon /> 识别中…</> : <><MicIcon /> 语音</>}
    </button>
  );
}
