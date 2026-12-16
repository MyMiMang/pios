import { execFileSync } from "node:child_process";
import type { Stats } from "node:fs";
import { win32 } from "node:path";

// Windows Stats.uid is not an owner check. Use a fixed OS ACL query, no profile,
// console, user command or interpolated pathname. Unavailable inspection fails closed.
const aclQuery = String.raw`
$ErrorActionPreference = "Stop"
$inputPath = [Console]::In.ReadLine()
$path = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($inputPath))
$private = [Console]::In.ReadLine() -eq "1"
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$acl = Get-Acl -LiteralPath $path
if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $sid) { exit 2 }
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
  const root = process.env.SystemRoot;
  if (!root || !/^[a-z]:\\[^.]+$/i.test(root)) throw new Error("Missing system root");
  const executable = win32.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const result = execFileSync(executable, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", aclQuery], {
    encoding: "utf8", input: Buffer.from(path, "utf8").toString("base64") + "\n" + (privateMode ? "1\n" : "0\n"),
    env: { SystemRoot: root, WINDIR: root }, windowsHide: true, timeout: 3000, maxBuffer: 1024,
    stdio: ["pipe", "pipe", "pipe"],
  });
  if (result !== "valid") throw new Error("Unverified owner or ACL");
}
