import { execFileSync } from "node:child_process";
import type { Stats } from "node:fs";
import { win32 } from "node:path";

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
$isAdmin = (New-Object Security.Principal.WindowsPrincipal($id)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
$acl = Get-Acl -LiteralPath $path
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
  const { SystemDrive, TEMP, TMP } = process.env;
  const result = execFileSync(executable, ["-NoLogo", "-NoProfile", "-NonInteractive", "-InputFormat", "None",
    "-EncodedCommand", Buffer.from(aclQuery, "utf16le").toString("base64")], {
    encoding: "utf8", windowsHide: true, timeout: 10_000, maxBuffer: 1024,
    env: { SystemRoot: root, WINDIR: root, SystemDrive, TEMP, TMP,
      PIOS_ACL_PATH_B64: Buffer.from(path, "utf8").toString("base64"), PIOS_ACL_MODE: mode },
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (result !== "valid") throw new Error("Unverified owner or ACL");
}
