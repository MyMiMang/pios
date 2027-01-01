import { execFileSync } from "node:child_process";
import { lstatSync, type Stats } from "node:fs";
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
// Use only PowerShell language constructs and .NET BCL calls: cmdlet autoload can time out under restricted PSModulePath.
const aclQuery = String.raw`
$ErrorActionPreference = "Stop"
$inputPath = $env:PIOS_ACL_PATH_B64
$path = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($inputPath))
$mode = $env:PIOS_ACL_MODE
if ($mode -in @("chain", "harden")) {
  $current = [IO.Path]::GetPathRoot($path)
  foreach ($part in $path.Substring($current.Length).Split('\')) {
    if (!$part) { continue }
    $current = [IO.Path]::Combine($current, $part)
    $attrs = [IO.File]::GetAttributes($current)
    if (($attrs -band [IO.FileAttributes]::ReparsePoint) -or !($attrs -band [IO.FileAttributes]::Directory)) { exit 4 }
  }
  if ($mode -eq "chain") { [Console]::Out.Write("valid"); exit 0 }
}
$private = $mode -in @("1", "harden")
$id = [Security.Principal.WindowsIdentity]::GetCurrent()
$sid = $id.User.Value
$isAdmin = [Security.Principal.WindowsPrincipal]::new($id).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
$attrs = [IO.File]::GetAttributes($path)
if ($attrs -band [IO.FileAttributes]::ReparsePoint) { exit 4 }
if ($attrs -band [IO.FileAttributes]::Directory) {
  $acl = [IO.Directory]::GetAccessControl($path)
} else {
  $acl = [IO.File]::GetAccessControl($path)
}
$owner = $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value
if ($private) {
  if ($owner -ne $sid -and $owner -ne "S-1-5-32-544") { exit 2 }
  if ($owner -eq "S-1-5-32-544" -and !$isAdmin) {
    $isDir = ($attrs -band [IO.FileAttributes]::Directory) -ne 0
    if ($isDir -and !$acl.AreAccessRulesProtected) { exit 2 }
    $userFull = $false
    foreach ($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])) {
      if ($rule.AccessControlType -ne [Security.AccessControl.AccessControlType]::Allow) { continue }
      if ($rule.IdentityReference.Value -notin @($sid,"S-1-5-18","S-1-5-32-544")) { exit 3 }
      if ($rule.IdentityReference.Value -eq $sid -and (!$isDir -or !$rule.IsInherited) -and !($rule.PropagationFlags -band 2) -and
          $rule.FileSystemRights -eq [Security.AccessControl.FileSystemRights]::FullControl) { $userFull = $true }
    }
    if (!$userFull) { exit 2 }
  }
} elseif ($owner -notin @($sid,"S-1-5-18","S-1-5-32-544")) { exit 2 }
if ($mode -eq "harden") {
  if (!($attrs -band [IO.FileAttributes]::Directory) -or ($attrs -band [IO.FileAttributes]::ReparsePoint)) { exit 4 }
  $trusted = @($sid)
  foreach ($builtin in @("S-1-5-18", "S-1-5-32-544")) {
    if ($builtin -notin $trusted) { $trusted += $builtin }
  }
  $security = [Security.AccessControl.DirectorySecurity]::new()
  if ($owner -ne $sid) { $security.SetOwner([Security.Principal.SecurityIdentifier]::new($sid)) }
  $security.SetAccessRuleProtection($true, $false)
  $inherit = [Security.AccessControl.InheritanceFlags]([Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [Security.AccessControl.InheritanceFlags]::ObjectInherit)
  $full = [Security.AccessControl.FileSystemRights]::FullControl
  $none = [Security.AccessControl.PropagationFlags]::None
  $allow = [Security.AccessControl.AccessControlType]::Allow
  foreach ($principal in $trusted) {
    $identity = [Security.Principal.SecurityIdentifier]::new($principal)
    $security.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($identity, $full, $inherit, $none, $allow))
  }
  [IO.Directory]::SetAccessControl($path, $security)
  $acl = [IO.Directory]::GetAccessControl($path)
  if (!$acl.AreAccessRulesProtected -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $sid) { exit 3 }
  $granted = @()
  foreach ($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])) {
    if ($rule.IsInherited -or $rule.AccessControlType -ne $allow -or $rule.IdentityReference.Value -notin $trusted -or
        $rule.FileSystemRights -ne $full -or $rule.InheritanceFlags -ne $inherit -or $rule.PropagationFlags -ne $none) { exit 3 }
    $granted += $rule.IdentityReference.Value
  }
  foreach ($principal in $trusted) { if ($principal -notin $granted) { exit 3 } }
}
$mask = 0xD0156
if ($private) { $mask = $mask -bor 1 }
foreach ($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])) {
  if ($rule.AccessControlType -ne [Security.AccessControl.AccessControlType]::Allow -or ($rule.PropagationFlags -band 2)) { continue }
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
  windowsOwners.check(path, st, privateMode);
}

type OwnerStamp = Pick<Stats, "dev" | "ino" | "ctimeMs" | "mtimeMs" | "size">;
// Only positive owner checks are reusable. Chain and reparse-point checks never enter this cache.
export function createWindowsOwnerCache(verify: typeof verifyWindowsPath, now = () => performance.now()) {
  const entries = new Map<string, OwnerStamp & { expiresAt: number }>();
  function check(path: string, st: OwnerStamp, privateMode: boolean) {
    const key = `${path}\0${privateMode ? "1" : "0"}`;
    const hit = entries.get(key), at = now();
    if (hit && hit.dev === st.dev && hit.ino === st.ino && hit.ctimeMs === st.ctimeMs &&
        hit.mtimeMs === st.mtimeMs && hit.size === st.size && at < hit.expiresAt) return;
    entries.delete(key);
    verify(path, privateMode ? "1" : "0");
    if (entries.size >= 256) entries.delete(entries.keys().next().value!);
    const { dev, ino, ctimeMs, mtimeMs, size } = st;
    entries.set(key, { dev, ino, ctimeMs, mtimeMs, size, expiresAt: at + 10_000 });
  }
  function reset(path?: string) {
    if (path === undefined) return entries.clear();
    for (const mode of ["0", "1"]) entries.delete(`${path}\0${mode}`);
  }
  return { check, reset };
}

const windowsOwners = createWindowsOwnerCache(verifyWindowsPath);
export function resetWindowsOwnerCache() { windowsOwners.reset(); }

export function hardenWindowsPrivateDirectory(path: string) {
  if (process.platform !== "win32") throw new Error("Windows only");
  try { runAcl(path, "harden"); }
  finally { windowsOwners.reset(path); }
}

export function verifyWindowsPath(path: string, mode: "chain" | "1" | "0") {
  runAcl(path, mode);
}

function runAcl(path: string, mode: "chain" | "1" | "0" | "harden") {
  const root = process.env.SystemRoot;
  if (!root || !/^[a-z]:\\[^.]+$/i.test(root)) throw new Error("Missing system root");
  const executable = win32.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const helper = process.platform === "win32" ? process.env.PIOS_WIN_ACL_HELPER : undefined;
  const env = windowsSystemEnv(root, { PIOS_ACL_PATH_B64: Buffer.from(path, "utf8").toString("base64"), PIOS_ACL_MODE: mode });
  try {
    if (helper) {
      if (!win32.isAbsolute(helper) || !/^[a-z]:[\\/].+\.exe$/i.test(helper)) throw Error();
      const st = lstatSync(helper);
      if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1) throw Error();
    }
    const result = execFileSync(helper || executable, helper ? ["--win-acl"] : ["-NoLogo", "-NoProfile", "-NonInteractive",
      "-InputFormat", "None", "-EncodedCommand", Buffer.from(aclQuery, "utf16le").toString("base64")], {
      encoding: "utf8", windowsHide: true, timeout: helper ? 5_000 : 10_000, maxBuffer: 1024, env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    if (result === "valid") return;
  } catch { /* Never forward child stderr, encoded arguments or paths. */ }
  throw new Error("Unverified owner or ACL");
}
