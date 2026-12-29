import { execFileSync } from "node:child_process";
import type { Stats } from "node:fs";
import { win32 } from "node:path";

// Supply the Windows profile and CLR environment without inheriting executable or module search paths.
export function windowsSystemEnv(root: string, extra?: Record<string, string>): NodeJS.ProcessEnv {
  if (!/^[a-z]:\\[^.;:\/\x00-\x1f]+$/i.test(root)) throw new Error("Invalid system root");
  const system = win32.join(root, "System32");
  const powershell = win32.join(system, "WindowsPowerShell", "v1.0");
  const env: NodeJS.ProcessEnv = {
    SystemRoot: root, WINDIR: root, SystemDrive: root.slice(0, 2), OS: "Windows_NT",
    COMSPEC: win32.join(system, "cmd.exe"), PATHEXT: ".COM;.EXE;.BAT;.CMD",
    PATH: [system, root, win32.join(system, "Wbem"), powershell].join(";"),
    PSModulePath: win32.join(powershell, "Modules"),
  };
  for (const key of ["USERPROFILE", "HOMEDRIVE", "HOMEPATH", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP",
    "ProgramData", "ProgramFiles", "ProgramFiles(x86)", "CommonProgramFiles", "ALLUSERSPROFILE", "USERNAME",
    "USERDOMAIN", "COMPUTERNAME", "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE"]) {
    const value = process.env[key];
    if (value) env[key] = value;
  }
  return { ...env, ...extra };
}

// Windows Stats.uid is not an owner check. Use a fixed OS ACL query, no profile,
// console, user command or interpolated pathname. Unavailable inspection fails closed.
const aclQuery = String.raw`
$ErrorActionPreference = "Stop"
$inputPath = $env:PIOS_ACL_PATH_B64
$path = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($inputPath))
$mode = $env:PIOS_ACL_MODE
if ($mode -eq "chain") {
  $current = [IO.Path]::GetPathRoot($path)
  foreach ($part in $path.Substring($current.Length).Split('\')) {
    if (!$part) { continue }
    $current = [IO.Path]::Combine($current, $part)
    $attrs = [IO.File]::GetAttributes($current)
    if (($attrs -band [IO.FileAttributes]::ReparsePoint) -or !($attrs -band [IO.FileAttributes]::Directory)) { exit 4 }
  }
  [Console]::Out.Write("valid")
  exit 0
}
$private = $mode -eq "1"
$id = [Security.Principal.WindowsIdentity]::GetCurrent()
$sid = $id.User.Value
$isAdmin = [Security.Principal.WindowsPrincipal]::new($id).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
$attrs = [IO.File]::GetAttributes($path)
if ($attrs -band [IO.FileAttributes]::Directory) {
  $acl = [IO.Directory]::GetAccessControl($path)
} else {
  $acl = [IO.File]::GetAccessControl($path)
}
$owner = $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value
if ($private) {
  if ($owner -ne $sid -and !($isAdmin -and $owner -eq "S-1-5-32-544")) { exit 2 }
} elseif ($owner -notin @($sid,"S-1-5-18","S-1-5-32-544")) { exit 2 }
$mask = 0xD0156
if ($private) { $mask = $mask -bor 1 }
foreach ($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])) {
  if ($rule.AccessControlType -ne "Allow" -or ($rule.PropagationFlags -band 2)) { continue }
  if ($rule.IdentityReference.Value -in @($sid,"S-1-5-18","S-1-5-32-544")) { continue }
  if (([int]$rule.FileSystemRights -band $mask) -ne 0) { exit 3 }
}
[Console]::Out.Write("valid")
`;

export function checkOwner(path: string, st: Stats, privateMode: boolean) {
  if (process.platform !== "win32") {
    if (!process.getuid || st.uid !== process.getuid() || (st.mode & (privateMode ? 0o077 : 0o022)))
      throw new Error("Unsafe owner or permissions");
    return;
  }
  verifyWindowsPath(path, privateMode ? "1" : "0");
}

export function verifyWindowsPath(path: string, mode: "chain" | "1" | "0") {
  const root = process.env.SystemRoot;
  if (!root || !/^[a-z]:\\[^.]+$/i.test(root)) throw new Error("Missing system root");
  const executable = win32.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const result = execFileSync(executable, ["-NoLogo", "-NoProfile", "-NonInteractive", "-InputFormat", "None",
    "-EncodedCommand", Buffer.from(aclQuery, "utf16le").toString("base64")], {
    encoding: "utf8", windowsHide: true, timeout: 10_000, maxBuffer: 1024,
    env: windowsSystemEnv(root, {
      PIOS_ACL_PATH_B64: Buffer.from(path, "utf8").toString("base64"), PIOS_ACL_MODE: mode,
    }),
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (result !== "valid") throw new Error("Unverified owner or ACL");
}
