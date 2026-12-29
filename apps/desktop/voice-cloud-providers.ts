import { randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { CompanyError } from "../../packages/company/src/index.ts";
import type { VoiceCloudTtsProvider, VoiceCloudSttProvider, VoiceSpeakResult, VoiceTranscribeResult } from "../../packages/contracts/src/phase3.ts";
import { validPort } from "../../packages/contracts/src/product.ts";
import { endpoint, resourceRequest, RuntimeError } from "../../packages/runtime/src/index.ts";
import type { StoredVoiceConfig } from "./voice-config.ts";

export const MAX_AUDIO_BYTES = 12 * 1024 * 1024;
export const ttsDefaults: Record<VoiceCloudTtsProvider, readonly [string, string]> = {
  openai_compat: ["tts-1", "alloy"], volcengine: ["seed-tts-2.0", "zh_female_vv_uranus_bigtts"],
  minimax: ["speech-2.6-hd", "male-qn-qingse"], dashscope: ["qwen3-tts-flash", "Cherry"],
  fish_audio: ["s1", "default"], elevenlabs: ["eleven_multilingual_v2", "JBFqnCBsd6RMkjVDRZzb"], azure: ["azure-neural", "zh-CN-XiaoxiaoNeural"],
};
export const sttDefaults: Record<VoiceCloudSttProvider, string> = {
  openai_compat: "whisper-1", volcengine: "volc.bigasr.auc_turbo", dashscope: "qwen3-asr-flash",
  deepgram: "nova-3", azure: "azure-short-audio", elevenlabs: "scribe_v1",
};
const MAX_JSON_BYTES = 1_048_576;
const generation = "/api/v1/services/aigc/multimodal-generation/generation";
type Headers = Record<string, string>;
type Json = Record<string, unknown>;
type Audio = { bytes: Buffer; baseMime: string; ext: string };
function rejected(reason = "provider_rejected"): never { throw new RuntimeError(reason, "provider_rejected"); }
function providerError(code: "unauthorized" | "rate_limited" | "provider_rejected", detail: string): never {
  throw new CompanyError(code, detail, { userDetail: detail });
}
function unauthorized(): never {
  providerError("unauthorized", "云端语音认证未通过，请核对对应语音控制台的 API 密钥、APP ID 及服务开通状态。");
}
function volcError(code: number): never {
  if (code === 45000000) providerError("unauthorized",
    "火山语音鉴权或资源权限未通过（错误码 45000000）：请确认使用的是「豆包语音控制台」密钥（非火山方舟 Key）、所选语音模型已在同项目下开通，且新版单密钥时 APP ID 须留空。");
  if (code === 401 || code === 403) providerError("unauthorized",
    `火山语音认证未通过（状态码 ${code}）：请确认使用的是「豆包语音控制台」密钥（非火山方舟 Key）；旧版 Access Token 须配填纯数字 APP ID，新版单密钥请留空 APP ID。`);
  const label = Number.isSafeInteger(code) ? `（错误码 ${code}）` : "";
  providerError("provider_rejected", `火山语音服务拒绝了请求${label}，请核对音色 ID、Resource ID 与服务开通状态。`);
}
function object(value: unknown): Json {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Json : {};
}
function first(value: unknown) { return object(Array.isArray(value) ? value[0] : undefined); }
function parse(raw: string): Json {
  try { return object(JSON.parse(raw)); } catch { rejected(); }
}
function json(body: unknown) { return Buffer.from(JSON.stringify(body)); }
function target(base: URL, suffix: string, ending = suffix) {
  const raw = base.href.replace(/\/+$/, "");
  return endpoint(raw.endsWith(ending) ? raw : raw + suffix);
}
function v1Target(base: URL, suffix: string, prefix = "/v1") {
  const url = new URL(base.href);
  const path = url.pathname.replace(/\/+$/, "");
  url.pathname = path.endsWith(suffix) ? path : path + (path.endsWith("/v1") ? "" : prefix) + suffix;
  return endpoint(url.href);
}
function auth(key: string | null, header = "Authorization", prefix = "Bearer "): Headers {
  return key ? { [header]: prefix + key } : {};
}
function volcHeaders(model: string, id: string | null, key: string | null, stt = false): Headers {
  return { "X-Api-Resource-Id": model, "X-Api-Request-Id": randomUUID(),
    ...(stt ? { "X-Api-Sequence": "-1" } : {}),
    ...(id ? { [stt ? "X-Api-App-Key" : "X-Api-App-Id"]: id, "X-Api-Access-Key": key ?? "" } : auth(key, "X-Api-Key", "")) };
}
async function request<T>(provider: VoiceCloudTtsProvider | VoiceCloudSttProvider, url: URL, proxy: URL | null, headers: Headers, body: Buffer | null, signal: AbortSignal,
  consume: (res: IncomingMessage) => Promise<T>): Promise<T> {
  const res = await resourceRequest(url, proxy, headers, body, signal, body ? "POST" : "GET");
  try {
    const status = res.statusCode ?? 0;
    if (status === 407) throw new RuntimeError("proxy_unavailable", "proxy_unavailable");
    if (status === 401 || status === 403) {
      if (provider === "volcengine") volcError(status);
      unauthorized();
    }
    if (status === 429) providerError("rate_limited", "云端语音请求受限或额度不足（HTTP 429），请检查余额或稍后再试。");
    if (status < 200 || status >= 300) providerError("provider_rejected",
      `云端语音服务拒绝了请求（HTTP ${status}），请检查接口地址、模型/音色名与服务开通状态。`);
    return await consume(res);
  } finally { res.destroy(); }
}
async function* bounded(res: IncomingMessage, max: number) {
  let size = 0;
  for await (const chunk of res) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    if ((size += bytes.length) > max) rejected("response_too_large");
    yield bytes;
  }
}
async function read(res: IncomingMessage, max = MAX_JSON_BYTES) {
  const chunks: Buffer[] = [];
  for await (const chunk of bounded(res, max)) chunks.push(chunk);
  return Buffer.concat(chunks);
}
function speech(bytes: Buffer, mediaType = "audio/mpeg"): VoiceSpeakResult {
  if (!bytes.length) rejected();
  if (bytes.length > MAX_AUDIO_BYTES) rejected("response_too_large");
  return Object.freeze({ mode: "openai_compat", ok: true, mediaType, audioBase64: bytes.toString("base64") });
}
async function rawAudio(res: IncomingMessage) {
  const type = res.headers["content-type"]?.split(";", 1)[0]?.trim().toLowerCase();
  return speech(await read(res, MAX_AUDIO_BYTES), type || "audio/mpeg");
}
function decode(data: string) {
  const bytes = Buffer.from(data, "base64");
  if (!bytes.length || bytes.toString("base64") !== data) rejected();
  return bytes;
}
async function volcStream(res: IncomingMessage) {
  const parts: Buffer[] = [];
  let size = 0, pending = "";
  const decoder = new TextDecoder();
  function line(raw: string) {
    const text = raw.trim().replace(/^data:\s*/, "");
    if (!text || text === "[DONE]") return false;
    const { code: rawCode, data } = parse(text);
    const code = typeof rawCode === "string" && /^\d+$/.test(rawCode) ? Number(rawCode) : rawCode;
    if (typeof code === "number" && code !== 0 && code !== 20000000) volcError(code);
    if (typeof data === "string" && data) {
      const bytes = decode(data);
      if ((size += bytes.length) > MAX_AUDIO_BYTES) rejected("response_too_large");
      parts.push(bytes);
    }
    return code === 20000000;
  }
  for await (const chunk of bounded(res, 20 * MAX_JSON_BYTES)) {
    const lines = decoder.decode(chunk, { stream: true }).split("\n");
    if (lines.length === 1) { pending += lines[0]; continue; }
    lines[0] = pending + lines[0];
    pending = lines.pop()!;
    if (lines.some(line)) return speech(Buffer.concat(parts, size));
  }
  line(pending + decoder.decode());
  return speech(Buffer.concat(parts, size));
}
async function minimax(res: IncomingMessage) {
  const parsed = parse((await read(res, 26 * MAX_JSON_BYTES)).toString());
  const code = object(parsed.base_resp).status_code;
  if (code === 1004) unauthorized();
  if (code !== undefined && code !== 0) rejected();
  const hex = object(parsed.data).audio;
  if (typeof hex !== "string" || hex.length % 2 || hex.length > 2 * MAX_AUDIO_BYTES || !/^[0-9a-fA-F]+$/.test(hex)) rejected();
  return speech(Buffer.from(hex, "hex"));
}
function dashError(parsed: Json) {
  if (typeof parsed.code !== "string" || !parsed.code.trim()) return;
  if (["InvalidApiKey", "Unauthorized"].includes(parsed.code.trim())) unauthorized();
  rejected();
}
function dashInline(bytes: Buffer) {
  const tag = bytes.toString("latin1", 0, 4);
  if (tag === "RIFF") return speech(bytes, "audio/wav");
  if (tag === "OggS" || tag === "fLaC" || tag.startsWith("ID3") || (bytes[0] === 255 && (bytes[1]! & 224) === 224)) return speech(bytes);
  const header = Buffer.alloc(44);
  header.write("RIFF"); header.writeUInt32LE(bytes.length + 36, 4); header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
  header.writeUInt32LE(24000, 24); header.writeUInt32LE(48000, 28);
  header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34);
  header.write("data", 36); header.writeUInt32LE(bytes.length, 40);
  return speech(Buffer.concat([header, bytes]), "audio/wav");
}
function downloadTarget(raw: string, base: URL) {
  const authority = /^https?:\/\/([^/?#]+)/i.exec(raw)?.[1];
  if (!authority || authority.includes("@") || authority.endsWith(":") || /[\s\\#\p{Cc}]/u.test(raw)) rejected();
  let url: URL;
  try { url = new URL(raw); } catch { rejected(); }
  const ali = url.hostname.endsWith(".aliyuncs.com");
  if (url.username || url.password || url.hash) rejected();
  if (ali) {
    if (url.protocol === "http:") {
      if (url.port && url.port !== "80") rejected();
      url.protocol = "https:";
      url.port = "";
    }
    if (url.protocol !== "https:" || (url.port && url.port !== "443")) rejected();
  } else if (url.origin !== base.origin) rejected();
  if (!validPort(Number(url.port || (url.protocol === "https:" ? 443 : 80)))) rejected();
  return url;
}
async function dashAudio(res: IncomingMessage, base: URL, proxy: URL | null, signal: AbortSignal) {
  const parsed = parse((await read(res)).toString());
  dashError(parsed);
  const { data, url } = object(object(parsed.output).audio);
  if (typeof data === "string" && data) return dashInline(decode(data));
  if (typeof url !== "string" || !url) rejected();
  return request("dashscope", downloadTarget(url, base), proxy, { Accept: "audio/*, application/octet-stream" }, null, signal, rawAudio);
}
function xml(text: string) {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&apos;");
}
export async function speakCloudTts(cfg: StoredVoiceConfig, text: string, key: string | null, proxy: URL | null,
  signal: AbortSignal): Promise<VoiceSpeakResult> {
  const base = endpoint(cfg.endpoint), id = cfg.ttsAppId;
  const [fallbackModel, fallbackVoice] = ttsDefaults[cfg.ttsProvider];
  const model = cfg.ttsModel || fallbackModel, voice = cfg.ttsVoice || fallbackVoice;
  const post = (url: URL, headers: Headers, body: Buffer, consume = rawAudio) =>
    request(cfg.ttsProvider, url, proxy, { "Content-Type": "application/json", Accept: "application/json", ...headers }, body, signal, consume);
  switch (cfg.ttsProvider) {
    case "openai_compat":
      return post(target(base, "/audio/speech"), { ...auth(key), Accept: "audio/mpeg, audio/*, application/octet-stream" },
        json({ model, input: text, voice }));
    case "volcengine":
      return post(target(base, "/api/v3/tts/unidirectional", "/tts/unidirectional"), {
        ...volcHeaders(model, id, key), Accept: "application/json, text/event-stream, */*" },
      json({ user: { uid: "pios" }, req_params: { text, speaker: voice,
        audio_params: { format: "mp3", sample_rate: 24000 } } }), volcStream);
    case "minimax": {
      const url = v1Target(base, "/t2a_v2");
      if (id) url.searchParams.set("GroupId", id);
      return post(url, auth(key), json({ model, text, stream: false,
        voice_setting: { voice_id: voice, speed: 1, vol: 1, pitch: 0 },
        audio_setting: { sample_rate: 32000, bitrate: 128000, format: "mp3", channel: 1 } }), minimax);
    }
    case "dashscope":
      return post(target(base, generation, "/generation"), auth(key), json({ model,
        input: { text, voice: voice, language_type: "Auto" } }), res => dashAudio(res, base, proxy, signal));
    case "fish_audio":
      return post(v1Target(base, "/tts"), { ...auth(key), model, Accept: "audio/mpeg, audio/*" },
        json({ text, format: "mp3", ...(voice && voice !== "default" ? { reference_id: voice } : {}) }));
    case "elevenlabs": {
      const url = base.pathname.includes("/text-to-speech/") ? base : v1Target(base, "/text-to-speech/" + encodeURIComponent(voice));
      url.searchParams.set("output_format", "mp3_44100_128");
      return post(url, { ...auth(key, "xi-api-key", ""), Accept: "audio/mpeg" }, json({ text, model_id: model }));
    }
    case "azure": {
      const lang = /^[a-z]{2,3}-[a-z]{2}(?=-|$)/i.exec(voice)?.[0] ?? "zh-CN";
      return post(target(base, "/cognitiveservices/v1"), { ...auth(key, "Ocp-Apim-Subscription-Key", ""),
        "Content-Type": "application/ssml+xml", "X-Microsoft-OutputFormat": "audio-24khz-96kbitrate-mono-mp3", "User-Agent": "PiOS" },
      Buffer.from(`<speak version='1.0' xml:lang='${lang}'><voice name='${xml(voice)}'>${xml(text)}</voice></speak>`));
    }
  }
}

function multipart({ bytes, ext, baseMime }: Audio, model: string, field: string) {
  const boundary = "----PiOSVoice" + randomUUID();
  const head = `--${boundary}\r\nContent-Disposition: form-data; name="${field}"\r\n\r\n${model}\r\n` +
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="audio.${ext}"\r\nContent-Type: ${baseMime}\r\n\r\n`;
  return { type: `multipart/form-data; boundary=${boundary}`,
    body: Buffer.concat([Buffer.from(head), bytes, Buffer.from(`\r\n--${boundary}--\r\n`)]) };
}
function transcript(parsed: Json, provider: StoredVoiceConfig["sttProvider"]) {
  switch (provider) {
    case "openai_compat": case "elevenlabs": return parsed.text;
    case "volcengine": {
      const result = object(parsed.result);
      if (typeof result.text === "string" && result.text.trim()) return result.text;
      if (Array.isArray(result.utterances) && result.utterances.every(u => typeof object(u).text === "string")) {
        return result.utterances.map(u => object(u).text).join("");
      }
      return result.text;
    }
    case "dashscope": {
      dashError(parsed);
      const content = object(first(parsed.choices).message).content;
      if (!Array.isArray(content)) return content;
      const texts = content.map(object).filter(c => c.type === "text" && typeof c.text === "string");
      return texts.length ? texts.map(c => c.text).join("") : undefined;
    }
    case "deepgram": return first(first(object(parsed.results).channels).alternatives).transcript;
    case "azure":
      if (parsed.RecognitionStatus === "Success") return parsed.DisplayText;
      if (parsed.RecognitionStatus === "NoMatch" || parsed.RecognitionStatus === "InitialSilenceTimeout") return "";
      return undefined;
  }
}
export async function transcribeCloudStt(cfg: StoredVoiceConfig, base: URL, audio: Audio, key: string | null,
  proxy: URL | null, signal: AbortSignal): Promise<VoiceTranscribeResult> {
  const { sttProvider: provider, localLocale } = cfg;
  const model = cfg.sttModel || sttDefaults[provider];
  const { bytes, baseMime, ext } = audio;
  if (!bytes.length || bytes.length > MAX_AUDIO_BYTES) rejected("response_too_large");
  const post = (url: URL, headers: Headers, body: Buffer) => request(provider, url, proxy,
    { "Content-Type": "application/json", Accept: "application/json", ...headers }, body, signal, async res => {
      const status = res.headers["x-api-status-code"];
      if (provider === "volcengine" && status === "20000003") return Object.freeze({ text: "", model });
      if (provider === "volcengine" && status !== undefined && status !== "20000000") volcError(Number(status));
      const text = transcript(parse((await read(res)).toString()), provider);
      if (typeof text !== "string") rejected("invalid_transcription");
      return Object.freeze({ text: text.trim(), model });
    });
  switch (provider) {
    case "openai_compat": case "elevenlabs": {
      const eleven = provider === "elevenlabs";
      const { type, body } = multipart(audio, model, eleven ? "model_id" : "model");
      return post(eleven ? v1Target(base, "/speech-to-text") : target(base, "/audio/transcriptions"),
        { ...(eleven ? auth(key, "xi-api-key", "") : auth(key)), "Content-Type": type }, body);
    }
    case "volcengine":
      return post(target(base, "/api/v3/auc/bigmodel/recognize/flash", "/recognize/flash"),
        volcHeaders(model, cfg.sttAppId, key, true),
        json({ user: { uid: "pios" }, audio: { data: bytes.toString("base64"), format: ext,
          ...(ext === "wav" ? { rate: 16000, bits: 16, channel: 1 } : {}) }, request: { model_name: "bigmodel" } }));
    case "dashscope":
      return post(v1Target(base, "/chat/completions", "/compatible-mode/v1"), auth(key), json({ model, stream: false,
        messages: [{ role: "user", content: [{ type: "input_audio", input_audio: { data: `data:${baseMime};base64,${bytes.toString("base64")}` } }] }] }));
    case "deepgram": {
      const url = v1Target(base, "/listen");
      url.search = new URLSearchParams({ model, language: localLocale, smart_format: "true" }).toString();
      return post(url, { ...auth(key, "Authorization", "Token "), "Content-Type": baseMime }, bytes);
    }
    case "azure": {
      const type = ext === "wav" ? "audio/wav; codecs=audio/pcm; samplerate=16000" : baseMime === "audio/ogg" ? "audio/ogg; codecs=opus" : null;
      if (!type) throw new CompanyError("bad_request", "Azure 语音识别仅支持 WAV 或 OGG 音频格式");
      const url = target(base, "/speech/recognition/conversation/cognitiveservices/v1", "/cognitiveservices/v1");
      url.searchParams.set("language", localLocale);
      return post(url, { ...auth(key, "Ocp-Apim-Subscription-Key", ""), "Content-Type": type }, bytes);
    }
  }
}
