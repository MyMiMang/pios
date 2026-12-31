import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { rmSync, writeFileSync } from "node:fs";
import { dirname, join, win32 } from "node:path";
import { promisify } from "node:util";
import { CompanyError } from "../../packages/company/src/index.ts";
import type { ErrorCode, InstallProgress, LocalAsrModelId, LocalAsrStatusView, VoiceTranscribeResult } from "../../packages/contracts/src/index.ts";
import { assertWriter, createLocalAsrInstaller, type LocalAsrFixture, type Writer } from "../../packages/platform/src/index.ts";
import { windowsSystemRoot } from "../../packages/platform/src/local-asr-install.ts";
import { privateDirectory } from "../../packages/platform/src/root.ts";
import type { Runtime } from "../../packages/runtime/src/index.ts";
import { cleanAsrText } from "./voice-asr-clean.ts";

type Options = {
  fixture?: LocalAsrFixture;
  execBinary?: (path: string, args: string[], options: { env: Record<string, string>; shell: false; windowsHide: true; timeout: number;
    maxBuffer: number; signal: AbortSignal }) => Promise<{ stdout: string; stderr: string }>;
};
const codes: ErrorCode[] = ["proxy_unavailable", "denied", "integrity_mismatch", "unsafe_archive", "integrity_error",
  "request_timeout", "transport_failed", "unsupported_platform", "bad_request", "cancelled"];
export function binaryEnv(rt: { binPath: string; libDir: string }): Record<string, string> {
  if (process.platform !== "win32" && !rt.binPath.endsWith(".exe")) return { PATH: "/usr/bin:/bin", DYLD_LIBRARY_PATH: rt.libDir };
  const root = windowsSystemRoot();
  return { PATH: [dirname(rt.binPath), rt.libDir, win32.join(root, "System32")].join(";"), SystemRoot: root, WINDIR: root };
}
export function resultText(log: string, path: string) {
  const lines = log.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const windows = /^[a-z]:[\\/]/i.test(path);
  const matches = (line: string) => windows ? win32.normalize(line).toLowerCase() === win32.normalize(path).toLowerCase() : line === path;
  for (const line of lines) {
    const start = line.indexOf("{");
    if (start < 0 || (start > 0 && !matches(line.slice(0, start).trim()))) continue;
    try {
      const row: unknown = JSON.parse(line.slice(start));
      if (row && typeof row === "object" && "text" in row && typeof row.text === "string") return cleanAsrText(row.text);
    } catch { /* diagnostic line */ }
  }
  const i = lines.findIndex(matches), next = lines[i + 1];
  const diagnostic = /^(?:[\[{/\\]|[\w.-]+\s*[:=]|--|sherpa-onnx|real time factor|(?:error|warning|warn|info|debug|fatal|trace|loading|elapsed|duration|rtf)\b)/i;
  if (i >= 0 && next) {
    const text = cleanAsrText(next);
    // The CLI may start a plain transcript with a recognized [event]. Keep other bracketed diagnostics excluded.
    if (!diagnostic.test(next) || (next.startsWith("[") && !diagnostic.test(text))) return text;
  }
  throw new CompanyError("unavailable", "本地识别没有返回有效结果");
}
export type LocalAsrService = ReturnType<typeof createLocalAsrService>;
export function createLocalAsrService(writer: Writer, runtime: Runtime, opts: Options = {}) {
  const installer = createLocalAsrInstaller(writer, opts.fixture);
  const listeners = new Set<() => void>(), shutdown = new AbortController(), jobs = new Set<Promise<VoiceTranscribeResult>>();
  let pending: Promise<void> | undefined, controller: AbortController | undefined;
  let installingModel: LocalAsrModelId | null = null, selected: LocalAsrModelId | null = null;
  let progress: InstallProgress | null = null, error: ErrorCode | null = null;
  function status(): LocalAsrStatusView {
    const models = installer.describe(), runtimeInstalled = !!installer.locateRuntime(false);
    const activeModel = runtimeInstalled ? (models.find(m => m.installed && m.id === selected) ?? models.find(m => m.installed))?.id ?? null : null;
    return { supported: installer.supported, runtimeInstalled, activeModel, installingModel, models, progress, error,
      state: installingModel ? "installing" : error && error !== "cancelled" ? "failed" : activeModel ? "ready" : "not_installed" };
  }
  function emit() {
    for (const fn of listeners) { try { fn(); } catch { /* notification cannot alter install */ } }
  }
  function idle() {
    if (shutdown.signal.aborted) throw new CompanyError("cancelled", "语音引擎已关闭");
    if (controller || jobs.size) throw new CompanyError("busy", "语音引擎正在使用中");
  }
  function install(model: LocalAsrModelId, options: { proxyId?: string | null; mirror?: string | null } = {}) {
    idle();
    if (!installer.supported) throw new CompanyError("unsupported_platform", "当前系统暂不支持本地识别");
    if (!installer.describe().some(m => m.id === model)) throw new CompanyError("bad_request", "未知模型");
    const factory = runtime.localAsrDownload(options.proxyId, options.mirror);
    controller = new AbortController();
    const signal = controller.signal;
    installingModel = model; error = null;
    progress = { phase: "downloading", downloadedBytes: 0, totalBytes: null };
    pending = Promise.resolve().then(async () => {
      const download = factory(signal);
      let offset = 0, last = 0;
      function update(p: InstallProgress, extra = 0) {
        progress = { ...p, downloadedBytes: offset + p.downloadedBytes, totalBytes: p.totalBytes === null ? null : offset + p.totalBytes + extra };
        if (p.phase !== "downloading" || Date.now() - last >= 150) { last = Date.now(); emit(); }
      }
      signal.throwIfAborted();
      const needModel = !installer.locateModel(model, true);
      const needCap = opts.fixture ? "binPath" : "cApiLibPath";
      if (!installer.locateRuntime(true)?.[needCap]) {
        const extra = needModel ? installer.describe().find(m => m.id === model)!.sizeMb * 1024 * 1024 : 0;
        await installer.ensureRuntime(needCap, download, signal, p => update(p, extra));
        offset = progress?.downloadedBytes ?? 0;
      }
      if (needModel) await installer.installModel(model, download, signal, p => update(p));
      signal.throwIfAborted(); selected = model;
    }).catch((cause: unknown) => {
      const code = cause instanceof Error ? "code" in cause ? cause.code : cause.message : null;
      error = signal.aborted ? "cancelled" : codes.find(c => c === code) ?? "unavailable";
    }).finally(() => { installingModel = null; controller = undefined; progress = null; emit(); });
    emit(); return status();
  }
  async function run(bytes: Buffer, mediaType: string, model: LocalAsrModelId, parent?: AbortSignal): Promise<VoiceTranscribeResult> {
    const signal = parent ? AbortSignal.any([parent, shutdown.signal]) : shutdown.signal;
    signal.throwIfAborted(); assertWriter(writer);
    if (!["audio/wav", "audio/x-wav"].includes(mediaType) || bytes.length < 44 || bytes.length > 12 * 1024 * 1024 ||
        bytes.toString("latin1", 0, 4) !== "RIFF" || bytes.toString("latin1", 8, 12) !== "WAVE")
      throw new CompanyError("bad_request", "请提供 WAV 音频");
    if (controller) throw new CompanyError("busy", "正在安装语音引擎");
    const rt = installer.locateRuntime(true), files = installer.locateModel(model, true);
    if (!rt || !files) throw new CompanyError("not_installed", "请先安装或修复本地语音模型");
    const tmp = join(writer.root, "tmp"); privateDirectory(tmp);
    const wav = join(tmp, `asr-${randomUUID()}.wav`), tokens = `--tokens=${files.tokensPath}`;
    const args = model === "sensevoice-small" ? [`--sense-voice-model=${files.modelPath}`, tokens,
      "--sense-voice-use-itn=true", "--sense-voice-language=auto"] : [`--paraformer=${files.modelPath}`, tokens, "--model-type=paraformer"];
    args.push("--num-threads=4", wav);
    try {
      writeFileSync(wav, bytes, { flag: "wx", mode: 0o600 });
      const execute: NonNullable<Options["execBinary"]> = opts.execBinary ?? promisify(execFile);
      const { stdout, stderr } = await execute(rt.binPath, args, { env: binaryEnv(rt),
        shell: false, windowsHide: true, timeout: 14_000, maxBuffer: 1_048_576, signal });
      signal.throwIfAborted();
      return { text: resultText(`${stdout}\n${stderr}`, wav), model };
    } catch (err) {
      if (err instanceof CompanyError) throw err;
      throw new CompanyError(signal.aborted ? "cancelled" : err instanceof Error && "killed" in err && err.killed ? "request_timeout" : "unavailable", "本地语音识别未完成");
    } finally { rmSync(wav, { force: true }); }
  }
  return {
    installer, status, install,
    cancel() { controller?.abort(); return status(); },
    uninstall(model?: LocalAsrModelId) { idle(); installer.uninstall(model); error = null; emit(); return status(); },
    onChange(fn: () => void) { listeners.add(fn); return () => listeners.delete(fn); },
    async close() { shutdown.abort(); controller?.abort(); listeners.clear(); await Promise.allSettled([pending, ...jobs]); },
    async transcribeWav(...args: Parameters<typeof run>) {
      const job = run(...args); jobs.add(job);
      try { return await job; } finally { jobs.delete(job); }
    },
  };
}
