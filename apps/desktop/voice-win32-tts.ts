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

const SAPI_SCRIPT = `
$ErrorActionPreference = 'Stop'
$bytes = [Convert]::FromBase64String([Console]::In.ReadToEnd())
$payload = [Text.Encoding]::UTF8.GetString($bytes) | ConvertFrom-Json
Add-Type -AssemblyName System.Speech
$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
try {
  $voices = @($synth.GetInstalledVoices() | Where-Object { $_.Enabled } | ForEach-Object { $_.VoiceInfo })
  $requested = ([string]$payload.voice).Trim()
  $choice = $null
  if ($requested) {
    $choice = $voices | Where-Object { $_.Name -eq $requested } | Select-Object -First 1
    if (!$choice) {
      $choice = $voices | Where-Object { $_.Name.IndexOf($requested, [StringComparison]::OrdinalIgnoreCase) -ge 0 } | Select-Object -First 1
    }
  }
  foreach ($key in 'Huihui','Xiaoxiao','Kangkang','zh-CN','Chinese') {
    if ($choice) { break }
    $choice = $voices | Where-Object { $_.Culture.Name -eq $key -or $_.Name -match $key } | Select-Object -First 1
  }
  if ($choice) { $synth.SelectVoice($choice.Name) }
  $synth.Speak($payload.text)
} finally {
  $synth.Dispose()
}`;

export function spawnWinSapi(text: string, voice: string): SayProcess {
  let root: string;
  try { root = windowsSystemRoot(); } catch { throw new RuntimeError("voice_failed", "unavailable"); }
  const executable = win32.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const payload = Buffer.from(JSON.stringify({ text, voice }), "utf8").toString("base64");
  const proc = spawn(executable, ["-NoLogo", "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", SAPI_SCRIPT], {
    shell: false, windowsHide: true, stdio: ["pipe", "ignore", "ignore"], env: { SystemRoot: root, WINDIR: root },
  });
  // A stop or an early PowerShell failure can close the pipe before the write completes.
  proc.stdin.once("error", () => { if (proc.exitCode === null && !proc.killed) proc.kill(); });
  proc.stdin.end(payload);
  return sayProcess(proc);
}
