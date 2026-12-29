import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, fstatSync, openSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { CompanyError } from "../../packages/company/src/index.ts";
import type { ErrorCode, InstallProgress, LocalTtsModelId, LocalTtsSpeakerId, LocalTtsStatusView } from "../../packages/contracts/src/index.ts";
import { assertWriter, createLocalTtsInstaller, localSpeakerIds, verifyChain, type LocalVoiceFixture, type Writer } from "../../packages/platform/src/index.ts";
import type { Download } from "../../packages/platform/src/managed-install.ts";
import { privateDirectory } from "../../packages/platform/src/root.ts";
import type { Runtime } from "../../packages/runtime/src/index.ts";
import { binaryEnv, type LocalAsrService } from "./local-asr.ts";

export type SharedAsr = LocalAsrService["installer"];
export type Transfer = { proxyId?: string | null; mirror?: string | null };
type Models<T> = {
  describe(): { id: T; installed: boolean; sizeMb: number }[];
  locateModel(model: T, verify: boolean): string | null;
  installModel(model: T, download: Download, signal: AbortSignal, progress: (p: InstallProgress) => void): Promise<void>;
  uninstall(model?: T): void;
};
const codes: ErrorCode[] = ["proxy_unavailable", "denied", "integrity_mismatch", "unsafe_archive", "integrity_error",
  "request_timeout", "transport_failed", "unsupported_platform", "bad_request", "cancelled", "busy"];

// Each model family owns its jobs, but the runtime upgrade is serialized by the ASR installer.
export function manageModels<T extends string>(runtime: Runtime, shared: SharedAsr, models: Models<T>, capability: "ttsBinPath" | "cApiLibPath") {
  const listeners = new Set<() => void>(), shutdown = new AbortController(), jobs = new Set<Promise<Buffer>>();
  let controller: AbortController | undefined, pending: Promise<void> | undefined;
  let progress: InstallProgress | null = null, error: ErrorCode | null = null, installing: T | null = null, selected: T | null = null;
  function emit() {
    for (const listener of listeners) { try { listener(); } catch { /* isolated listener */ } }
  }
  function idle() {
    if (shutdown.signal.aborted) throw new CompanyError("cancelled", "语音引擎已关闭");
    if (controller || jobs.size) throw new CompanyError("busy", "语音引擎正在使用中");
  }
  function install(model: T, options: Transfer = {}) {
    idle();
    if (!shared.supported) throw new CompanyError("unsupported_platform", "当前平台不支持本地语音引擎");
    const info = models.describe().find(m => m.id === model);
    if (!info) throw new CompanyError("bad_request", "未知语音模型");
    const factory = runtime.localAsrDownload(options.proxyId, options.mirror);
    controller = new AbortController();
    const { signal } = controller;
    installing = model; error = null;
    progress = { phase: "downloading", downloadedBytes: 0, totalBytes: null };
    pending = Promise.resolve().then(async () => {
      signal.throwIfAborted();
      const download = factory(signal), needModel = !models.locateModel(model, true);
      let offset = 0, last = 0;
      function update(p: InstallProgress, extra = 0) {
        progress = { ...p, downloadedBytes: offset + p.downloadedBytes,
          totalBytes: p.totalBytes === null ? null : offset + p.totalBytes + extra };
        if (p.phase !== "downloading" || Date.now() - last >= 150) { last = Date.now(); emit(); }
      }
      await shared.ensureRuntime(capability, download, signal, p => update(p, needModel ? info.sizeMb * 1024 * 1024 : 0));
      offset = progress?.downloadedBytes ?? 0;
      if (needModel) await models.installModel(model, download, signal, update);
      signal.throwIfAborted(); selected = model;
    }).catch((cause: unknown) => {
      const code = cause instanceof Error ? "code" in cause ? cause.code : cause.message : null;
      error = signal.aborted ? "cancelled" : codes.find(c => c === code) ?? "unavailable";
    }).finally(() => { controller = undefined; installing = null; progress = null; emit(); });
    emit();
  }
  return {
    install,
    get selected() { return selected; },
    get installing() { return installing; },
    status(installed: boolean) {
      const runtimeInstalled = !!shared.locateRuntime(false)?.[capability];
      const state = installing ? "installing" : error && error !== "cancelled" ? "failed" : installed && runtimeInstalled ? "ready" : "not_installed";
      return { supported: shared.supported, state, runtimeInstalled, progress, error } as const;
    },
    cancel() { controller?.abort(); },
    uninstall(id?: T) { idle(); models.uninstall(id); error = null; emit(); },
    onChange(fn: () => void) { listeners.add(fn); return () => listeners.delete(fn); },
    async close() { shutdown.abort(); controller?.abort(); listeners.clear(); await Promise.allSettled([pending, ...jobs]); },
    async run(task: (signal: AbortSignal) => Promise<Buffer>, parent?: AbortSignal) {
      if (jobs.size) await Promise.allSettled([...jobs]);
      idle();
      const signal = parent ? AbortSignal.any([shutdown.signal, parent]) : shutdown.signal;
      if (signal.aborted) throw new CompanyError("cancelled", "已取消语音合成");
      const job = task(signal); jobs.add(job);
      try { return await job; } finally { jobs.delete(job); }
    },
  };
}

type Synthesis = { model: LocalTtsModelId; speaker: LocalTtsSpeakerId; speed: number };
type Options = {
  fixture?: LocalVoiceFixture<LocalTtsModelId>;
  execBinary?: (bin: string, args: string[], options: { env: Record<string, string>; signal: AbortSignal; timeout: number;
    maxBuffer: number; shell: false; windowsHide: true }) => Promise<unknown>;
};
function synthesisArgs(root: string, { model, speaker, speed }: Synthesis) {
  const file = (name: string) => join(root, name), scale = (1 / speed).toFixed(3);
  const rules = (suffix: string) => "--tts-rule-fsts=" + ["number", "phone", "date"].map(n => file(n + suffix + ".fst")).join(",");
  return model === "melo-zh-en" ? [
    `--vits-model=${file("model.onnx")}`, `--vits-lexicon=${file("lexicon.txt")}`, `--vits-tokens=${file("tokens.txt")}`,
    rules(""), `--vits-length-scale=${scale}`,
  ] : [
    `--kokoro-model=${file("model.int8.onnx")}`, `--kokoro-voices=${file("voices.bin")}`, `--kokoro-tokens=${file("tokens.txt")}`,
    `--kokoro-lexicon=${file("lexicon-us-en.txt")},${file("lexicon-zh.txt")}`, rules("-zh"),
    `--sid=${localSpeakerIds[speaker]}`, `--kokoro-length-scale=${scale}`,
  ];
}
function readWav(path: string) {
  verifyChain(path);
  const fd = openSync(path, "r");
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.nlink !== 1 || st.size < 44 || st.size > 12 * 1024 * 1024) throw Error("invalid_audio");
    const wav = readFileSync(fd);
    if (wav.length !== st.size || wav.toString("latin1", 0, 4) !== "RIFF" || wav.toString("latin1", 8, 12) !== "WAVE") throw Error("invalid_audio");
    return wav;
  } finally { closeSync(fd); }
}
export type LocalTtsService = ReturnType<typeof createLocalTtsService>;
export function createLocalTtsService(writer: Writer, runtime: Runtime, shared: SharedAsr, opts: Options = {}) {
  const installer = createLocalTtsInstaller(writer, opts.fixture);
  const service = manageModels(runtime, shared, installer, "ttsBinPath");
  function status(): LocalTtsStatusView {
    const models = installer.describe(), active = models.find(m => m.installed && m.id === service.selected) ?? models.find(m => m.installed);
    const view = service.status(!!active);
    return { ...view, models, activeModel: view.runtimeInstalled ? active?.id ?? null : null, installingModel: service.installing };
  }
  return {
    status, onChange: service.onChange, close: service.close,
    install(model: LocalTtsModelId, options?: Transfer) { service.install(model, options); return status(); },
    cancel() { service.cancel(); return status(); },
    uninstall(model?: LocalTtsModelId) { service.uninstall(model); return status(); },
    synthesizeWav(text: string, settings: Synthesis, parent?: AbortSignal) {
      return service.run(async signal => {
        assertWriter(writer);
        if (!text.trim() || text.length > 2000 || text.includes("\0") || !Number.isFinite(settings.speed) ||
            settings.speed < 0.5 || settings.speed > 2 || !Object.hasOwn(localSpeakerIds, settings.speaker))
          throw new CompanyError("bad_request", "语音合成参数无效");
        const rt = shared.locateRuntime(true), root = installer.locateModel(settings.model, true);
        if (!root || !rt?.ttsBinPath) throw new CompanyError("not_installed", "本地离线神经语音模型尚未下载，请先在语音设置中一键下载。");
        const tmp = join(writer.root, "tmp"); privateDirectory(tmp);
        const wav = join(tmp, `tts-${randomUUID()}.wav`), args = synthesisArgs(root, settings);
        args.push("--num-threads=4", `--output-filename=${wav}`, text.startsWith("-") ? " " + text : text);
        closeSync(openSync(wav, "wx", 0o600));
        try {
          const execute = opts.execBinary ?? promisify(execFile);
          await execute(rt.ttsBinPath, args, { env: binaryEnv(rt), shell: false, windowsHide: true, timeout: 25_000, maxBuffer: 1_048_576, signal });
          signal.throwIfAborted();
          return readWav(wav);
        } catch (err) {
          throw new CompanyError(signal.aborted ? "cancelled" : err instanceof Error && "killed" in err && err.killed ? "request_timeout" : "unavailable", "本地语音合成未完成");
        } finally { rmSync(wav, { force: true }); }
      }, parent);
    },
  };
}
