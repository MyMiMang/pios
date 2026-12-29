import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { privateDirectory } from "../../packages/platform/src/root.ts";

export type ExtVoiceReplyMode = "on_request" | "always" | "off";

export type OwnerApprovalCommand = Readonly<{
  decision: "approve" | "reject";
  shortId: string;
  note?: string;
}>;

const NEGATION_RE =
  /(?:(?:不要|别|不用|不必|无需|勿|不要再|别再)\s*(?:回|回复|发|发我|给我发|给我回|用|转|播报)?\s*(?:语音|声音|音频|朗读|读出来|念出来))|(?:(?:只|仅)\s*(?:回|回复|发|用|给我)?\s*(?:文字|文本))|\b(?:no\s+voice|don'?t\s+(?:send|reply\s+with)\s+voice|text\s+only|without\s+voice)\b/iu;

const EXPLICIT_VOICE_RE =
  /(?:(?:回|回复)\s*(?:我\s*)?(?:一?(?:个|条|段)\s*)?语音)|(?:用\s*语音\s*(?:回|回复|说|回答|告诉我|播报))|(?:语音\s*(?:回|回复|回答|告诉我|播报))|(?:给我\s*(?:发|回)\s*(?:一?(?:个|条|段)\s*)?语音)|(?:发\s*(?:一?(?:个|条|段)\s*)?语音\s*(?:给我|回复|回来))|(?:(?:念|读)\s*(?:给我听?|出来|一下|一遍))|\b(?:reply\s+(?:with|in|by)\s+(?:a\s+)?voice|send\s+(?:me\s+)?(?:a\s+)?voice(?:\s+(?:note|message|reply))?|voice\s+reply|read\s+(?:it\s+)?aloud)\b/iu;

const BARE_SEND_VOICE_RE = /(?:^|[，。！？,.!?\s])(?:请|帮我|麻烦)?\s*发\s*(?:一?(?:个|条|段)\s*)?语音(?=$|[，。！？,.!?\s吧呀啊哦嘛])/u;
const SELF_VOICE_INPUT_RE = /(?:我|刚|刚才|刚刚|只能|只好|方便|现在)\s*(?:发|发了|发的|只能发)\s*(?:一?(?:个|条|段)\s*)?语音/u;

/**
 * Default policy ("on_request"): reply in text only unless the owner explicitly
 * asks PiOS to reply with voice and does not negate voice output.
 */
export function wantsVoiceReply(userText: string, mode: ExtVoiceReplyMode = "on_request"): boolean {
  if (mode === "off") return false;
  const text = userText.normalize("NFKC").trim();
  if (!text) return mode === "always";
  if (NEGATION_RE.test(text)) return false;
  if (mode === "always") return true;
  if (EXPLICIT_VOICE_RE.test(text)) return true;
  if (BARE_SEND_VOICE_RE.test(text) && !SELF_VOICE_INPUT_RE.test(text)) return true;
  return false;
}

const APPROVAL_CMD_RE =
  /^\s*(确认|同意|批准|允许|approve|yes|拒绝|不同意|驳回|deny|reject)\s+#?([a-zA-Z0-9_-]{6,32})(?:\s+([\s\S]{1,300}))?\s*$/iu;

const APPROVE_VERBS = new Set(["确认", "同意", "批准", "允许", "approve", "yes"]);

/** Parse explicit owner approval replies such as "确认 a1b2c3" or "拒绝 a1b2c3 原因". */
export function parseOwnerApprovalReply(text: string): OwnerApprovalCommand | null {
  const match = APPROVAL_CMD_RE.exec(text.normalize("NFKC"));
  if (!match) return null;
  const verb = match[1]!.toLowerCase();
  const shortId = match[2]!.trim();
  const note = match[3]?.trim();
  const decision = APPROVE_VERBS.has(verb) ? "approve" : "reject";
  return Object.freeze(note ? { decision, shortId, note } : { decision, shortId });
}

export function approvalShortCode(id: string): string {
  const stripped = id.replace(/^(?:chat_apr_|apr_)/, "");
  return (stripped.slice(0, 6) || id.slice(0, 6)).toLowerCase();
}

export function matchesApprovalCode(id: string, shortId: string): boolean {
  const target = shortId.trim().toLowerCase();
  if (!target) return false;
  const full = id.toLowerCase();
  if (full === target) return true;
  const stripped = full.replace(/^(?:chat_apr_|apr_)/, "");
  return stripped.startsWith(target) || full.startsWith(target);
}

/** Clean markdown/control tokens before sending reply text to TTS synthesis. */
export function sanitizeTextForSpeech(raw: string, maxChars = 1200): string {
  const cleaned = raw
    .replace(/```[\s\S]*?```/g, "（代码片段略）")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/[*_~>-]{1,3}/g, " ")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.slice(0, maxChars);
}

export function splitChannelText(raw: string, maxLen = 3500): string[] {
  const text = raw.trim();
  if (!text) return [];
  if (text.length <= maxLen) return [text];
  const chunks: string[] = [];
  let cursor = 0;
  while (cursor < text.length) {
    if (text.length - cursor <= maxLen) {
      chunks.push(text.slice(cursor));
      break;
    }
    let cut = text.lastIndexOf("\n", cursor + maxLen);
    if (cut <= cursor + Math.floor(maxLen * 0.5)) cut = cursor + maxLen;
    chunks.push(text.slice(cursor, cut).trimEnd());
    cursor = cut;
    while (cursor < text.length && text[cursor] === "\n") cursor += 1;
  }
  return chunks.filter(Boolean);
}

const MIME_BY_EXT: Readonly<Record<string, string>> = {
  wav: "audio/wav",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  mp4: "audio/mp4",
  aac: "audio/mp4",
  ogg: "audio/ogg",
  oga: "audio/ogg",
  opus: "audio/ogg",
  webm: "audio/webm",
  flac: "audio/flac",
  silk: "audio/silk",
  slk: "audio/silk",
  amr: "audio/amr",
};

export function guessAudioMediaType(hint?: string | null, bytes?: Buffer): string {
  if (bytes && bytes.length >= 12) {
    const head4 = bytes.toString("latin1", 0, 4);
    const head12 = bytes.toString("latin1", 0, 12);
    if (head4 === "RIFF" && bytes.toString("latin1", 8, 12) === "WAVE") return "audio/wav";
    if (head4 === "OggS") return "audio/ogg";
    if (head4 === "fLaC") return "audio/flac";
    if (head12.includes("#!SILK_V3")) return "audio/silk";
    if (head12.startsWith("#!AMR")) return "audio/amr";
    if (bytes.toString("latin1", 4, 8) === "ftyp") return "audio/mp4";
    if (head4.startsWith("ID3") || (bytes[0] === 0xff && (bytes[1]! & 0xe0) === 0xe0)) return "audio/mpeg";
    if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) return "audio/webm";
  }
  const clean = (hint ?? "").split(";", 1)[0]!.trim().toLowerCase();
  if (clean.startsWith("audio/")) return clean;
  const extMatch = /\.([a-z0-9]{2,5})(?:$|\?)/i.exec(clean);
  if (extMatch) {
    const mapped = MIME_BY_EXT[extMatch[1]!.toLowerCase()];
    if (mapped) return mapped;
  }
  return "audio/ogg";
}

const execFileAsync = promisify(execFile);

/**
 * Best-effort macOS native audio transcoding to 16 kHz mono PCM16 WAV when local_onnx ASR
 * receives MP3/M4A/AAC/CAF audio from an external chat channel. Zero third-party deps.
 */
export async function tryConvertToWavMacos(
  rootDir: string,
  bytes: Buffer,
  mediaType: string,
  signal?: AbortSignal,
): Promise<Buffer | null> {
  if (process.platform !== "darwin") return null;
  const ext = mediaType === "audio/mpeg" ? "mp3" : mediaType === "audio/mp4" ? "m4a" : mediaType === "audio/wav" ? "wav" : null;
  if (!ext) return null;
  const tmpDir = join(rootDir, "tmp");
  privateDirectory(tmpDir);
  const id = randomUUID();
  const srcPath = join(tmpDir, `ext-in-${id}.${ext}`);
  const dstPath = join(tmpDir, `ext-out-${id}.wav`);
  try {
    writeFileSync(srcPath, bytes, { flag: "wx", mode: 0o600 });
    await execFileAsync("/usr/bin/afconvert", ["-f", "WAVE", "-d", "LEI16@16000", "-c", "1", srcPath, dstPath], {
      shell: false,
      windowsHide: true,
      timeout: 12_000,
      maxBuffer: 256 * 1024,
      ...(signal ? { signal } : {}),
    });
    const out = readFileSync(dstPath);
    if (out.length >= 44 && out.toString("latin1", 0, 4) === "RIFF") return out;
    return null;
  } catch {
    return null;
  } finally {
    rmSync(srcPath, { force: true });
    rmSync(dstPath, { force: true });
  }
}
