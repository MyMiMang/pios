import { isConsoleApiError } from "./ipc-errors.ts";
import { base64ToBytes } from "./tools-admin-format.ts";
import { splitTtsClauses } from "./voice-tts-presets.ts";

export const SAFE_AUDIO_MIME_RE = /^audio\/(?:mpeg|mp3|wav|x-wav|webm|ogg|mp4|m4a|aac|flac)$/i;
export const VALID_BASE64_RE = /^[A-Za-z0-9+/=\s]+$/;

export type PlayableAudioLike = Pick<HTMLAudioElement, "onended" | "onerror" | "play" | "pause">;

export interface SpeakVoicePayload {
  readonly audioBase64?: string | null;
  readonly mediaType?: string | null;
}

export function playAudioElementUntilDone(
  audio: PlayableAudioLike,
  onRegisterCancel: (cancel: (() => void) | null) => void,
  onFinally?: () => void,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      onRegisterCancel(null);
      audio.onended = null;
      audio.onerror = null;
      onFinally?.();
      resolve();
    };
    onRegisterCancel(finish);
    audio.onended = finish;
    audio.onerror = finish;
    try {
      const playRes = audio.play();
      if (playRes && typeof playRes.catch === "function") {
        playRes.catch(err => {
          if (settled) return;
          settled = true;
          onRegisterCancel(null);
          audio.onended = null;
          audio.onerror = null;
          onFinally?.();
          reject(err);
        });
      }
    } catch (err) {
      if (settled) return;
      settled = true;
      onRegisterCancel(null);
      audio.onended = null;
      audio.onerror = null;
      onFinally?.();
      reject(err);
    }
  });
}

export function createAudioPlaybackSrc(
  audioBase64: string,
  mediaType: string,
  trackBlobUrl?: (url: string) => void,
): { readonly src: string; readonly release: () => void } {
  const cleanB64 = audioBase64.replace(/\s+/g, "");
  if (typeof Blob !== "undefined" && typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
    const bytes = base64ToBytes(cleanB64);
    const url = URL.createObjectURL(new Blob([bytes], { type: mediaType }));
    trackBlobUrl?.(url);
    let released = false;
    return {
      src: url,
      release: () => {
        if (released) return;
        released = true;
        try { URL.revokeObjectURL(url); } catch { /* ignore */ }
      },
    };
  }
  return { src: `data:${mediaType};base64,${cleanB64}`, release: () => {} };
}

function isPlayablePayload(res: SpeakVoicePayload): res is { readonly audioBase64: string; readonly mediaType: string } {
  return Boolean(
    res.audioBase64 && res.mediaType
    && SAFE_AUDIO_MIME_RE.test(res.mediaType)
    && VALID_BASE64_RE.test(res.audioBase64),
  );
}

type SettledFetch =
  | { readonly ok: true; readonly value: SpeakVoicePayload }
  | { readonly ok: false; readonly error: unknown };

function safeFetchClause(
  speakVoice: (text: string) => Promise<SpeakVoicePayload>,
  clause: string,
): Promise<SettledFetch> {
  return speakVoice(clause).then(
    value => ({ ok: true, value }),
    error => ({ ok: false, error }),
  );
}

export interface RunSpeakVoiceOpts {
  readonly cleanText: string;
  readonly isSameItemSpeaking: boolean;
  readonly stopAudio: (notifyHost?: boolean) => void;
  readonly getToken: () => number;
  readonly speakVoice: (text: string) => Promise<SpeakVoicePayload>;
  readonly onStartSpeaking: () => void;
  readonly onClearSpeaking: () => void;
  readonly onPlayAudio: (audioBase64: string, mediaType: string) => Promise<void>;
  readonly onDemoFallback?: (() => void) | undefined;
  readonly onError: (err: unknown) => Promise<void>;
  readonly onFinally?: (() => void) | undefined;
  readonly streamClauses?: boolean | undefined;
}

export async function runSpeakVoiceRequest(opts: RunSpeakVoiceOpts): Promise<boolean> {
  if (opts.isSameItemSpeaking) {
    opts.stopAudio(true);
    return true;
  }
  opts.stopAudio(false);
  const token = opts.getToken();
  opts.onStartSpeaking();
  try {
    const clauses = opts.streamClauses ? splitTtsClauses(opts.cleanText) : [opts.cleanText];
    if (clauses.length === 0) {
      opts.onClearSpeaking();
      return true;
    }

    let nextFetch: Promise<SettledFetch> | null = safeFetchClause(opts.speakVoice, clauses[0]!);
    for (let i = 0; i < clauses.length; i += 1) {
      if (opts.getToken() !== token || !nextFetch) return true;
      const fetched = await nextFetch;
      if (opts.getToken() !== token) return true;
      if (!fetched.ok) throw fetched.error;
      const res = fetched.value;

      if (isPlayablePayload(res)) {
        // Prefetch clause i+1 while clause i is playing to minimize inter-clause gap.
        nextFetch = i + 1 < clauses.length ? safeFetchClause(opts.speakVoice, clauses[i + 1]!) : null;
        await opts.onPlayAudio(res.audioBase64, res.mediaType);
        if (opts.getToken() !== token) return true;
      } else {
        nextFetch = null;
        opts.onClearSpeaking();
        opts.onDemoFallback?.();
        return true;
      }
    }
    if (opts.getToken() === token) opts.onClearSpeaking();
    return true;
  } catch (err) {
    if (opts.getToken() !== token) return true;
    opts.stopAudio(false);
    if (isConsoleApiError(err) && err.code === "cancelled") return false;
    await opts.onError(err);
    return false;
  } finally {
    if (opts.getToken() === token) opts.onFinally?.();
  }
}
