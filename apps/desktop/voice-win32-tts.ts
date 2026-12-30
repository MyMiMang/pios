import { windowsSystemEnv } from "../../packages/platform/src/ownership.ts";
import { windowsSystemRoot } from "../../packages/platform/src/local-asr-install.ts";
import { spawn, type ChildProcess } from "node:child_process";
import { win32 } from "node:path";
import { RuntimeError } from "../../packages/runtime/src/index.ts";

export type SayProcess = Readonly<{
  readonly exitCode: number | null;
  readonly signalCode: NodeJS.Signals | null;
  kill(signal?: NodeJS.Signals | number): boolean;
  onError(listener: (err: Error) => void): void;
  onClose(listener: (code: number | null, signal: NodeJS.Signals | null) => void): void;
}>;

export function sayProcess(proc: ChildProcess): SayProcess {
  return {
    get exitCode() { return proc.exitCode; },
    get signalCode() { return proc.signalCode; },
    kill: sig => proc.kill(sig),
    onError: fn => { proc.once("error", fn); },
    onClose: fn => { proc.once("close", fn); },
  };
}

export function sayTimeoutMs(textLength: number): number {
  return Math.min(180_000, Math.max(30_000, textLength * 400));
}

// Only PowerShell language primitives and .NET BCL: no module discovery or cmdlet pipelines.
export const SAPI_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
[void][Reflection.Assembly]::LoadWithPartialName('System.Speech')
$text = if ($env:PIOS_SAPI_TEXT_B64) { [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:PIOS_SAPI_TEXT_B64)) } else { '' }
$requested = if ($env:PIOS_SAPI_VOICE_B64) { [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:PIOS_SAPI_VOICE_B64)).Trim() } else { '' }
$synth = [System.Speech.Synthesis.SpeechSynthesizer]::new()
try {
  $voices = [Collections.Generic.List[object]]::new()
  foreach ($item in $synth.GetInstalledVoices()) {
    if ($item.Enabled) { $voices.Add($item.VoiceInfo) }
  }
  $choice = $null
  if ($requested) {
    foreach ($v in $voices) {
      if ($v.Name -eq $requested) { $choice = $v; break }
    }
    if (!$choice) {
      foreach ($v in $voices) {
        if ($v.Name.IndexOf($requested, [StringComparison]::OrdinalIgnoreCase) -ge 0) { $choice = $v; break }
      }
    }
  }
  foreach ($key in 'Huihui','Xiaoxiao','Kangkang','zh-CN','Chinese') {
    if ($choice) { break }
    foreach ($v in $voices) {
      if ($v.Culture.Name -eq $key -or $v.Name.IndexOf($key, [StringComparison]::OrdinalIgnoreCase) -ge 0) { $choice = $v; break }
    }
  }
  if ($choice) { $synth.SelectVoice($choice.Name) }
  if ($text) { $synth.Speak($text) }
} finally {
  $synth.Dispose()
}`;

export function spawnWinSapi(text: string, voice: string): SayProcess {
  let root: string;
  try { root = windowsSystemRoot(); } catch { throw new RuntimeError("voice_failed", "unavailable"); }
  const executable = win32.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const env = windowsSystemEnv(root, {
    PIOS_SAPI_TEXT_B64: Buffer.from(text, "utf8").toString("base64"),
    PIOS_SAPI_VOICE_B64: Buffer.from(voice, "utf8").toString("base64"),
  });
  const proc = spawn(executable, ["-NoLogo", "-NoProfile", "-NonInteractive", "-InputFormat", "None",
    "-WindowStyle", "Hidden", "-EncodedCommand", Buffer.from(SAPI_SCRIPT, "utf16le").toString("base64")], {
    shell: false, windowsHide: true, stdio: ["ignore", "ignore", "ignore"], env,
  });
  return sayProcess(proc);
}
