import { execFile } from "node:child_process";
import { win32 } from "node:path";
import { promisify } from "node:util";
import { windowsSystemRoot } from "./hindsight-store.ts";

const query = promisify(execFile);
export type Foreground = Readonly<{
  pid: number; windowId: number; locked: boolean; secureInput: boolean | "accessibility";
}>;

export function foreground(value: unknown): Foreground {
  if (!value || typeof value !== "object" || !("pid" in value) || !("windowId" in value) ||
    !("locked" in value) || !("secureInput" in value)) throw Error("focus_unavailable");
  const { pid, windowId, locked, secureInput } = value;
  if (typeof pid !== "number" || !Number.isSafeInteger(pid) || pid <= 1 ||
    typeof windowId !== "number" || !Number.isSafeInteger(windowId) || windowId < 1 ||
    typeof locked !== "boolean" || !(typeof secureInput === "boolean" || secureInput === "accessibility"))
    throw Error("focus_unavailable");
  return Object.freeze({ pid, windowId, locked, secureInput });
}

// Fixed read-only OS witnesses. No prompts, System Events, title/text lookup or interpolated commands.
// The driver's active application alone does not prove which of its windows is frontmost.
const mac = [
  'ObjC.import("AppKit"); ObjC.import("CoreGraphics"); ObjC.import("Carbon");',
  'ObjC.bindFunction("IsSecureEventInputEnabled", ["bool", []]);',
  "function unpack(x) { return ObjC.deepUnwrap(typeof ObjC.castRefToObject === 'function' ? ObjC.castRefToObject(x) : x); }",
  "const session = unpack($.CGSessionCopyCurrentDictionary());",
  "const locked = !session || !session.kCGSSessionOnConsoleKey || !!session.CGSSessionScreenIsLocked;",
  "const secure = $.IsSecureEventInputEnabled();",
  "if ([true,false,0,1].indexOf(secure) < 0) throw Error('unknown');",
  "const secureInput = !!secure;",
  "const pid = Number($.NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier);",
  "const windows = unpack($.CGWindowListCopyWindowInfo(17, 0));",
  "const front = windows.filter(function(w) { return w.kCGWindowLayer === 0 && w.kCGWindowAlpha > 0; })[0];",
  'if (!front || front.kCGWindowOwnerPID !== pid) throw Error("unconfirmed");',
  "JSON.stringify({pid:pid, windowId:front.kCGWindowNumber, locked:locked, secureInput:secureInput});",
].join("\n");

const windows = [
  '$ErrorActionPreference = "Stop"',
  "Add-Type -AssemblyName UIAutomationClient",
  "$api = Add-Type -Name Native -Namespace Witness -PassThru -MemberDefinition @'",
  '[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();',
  '[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);',
  '[DllImport("user32.dll")] public static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);',
  '[DllImport("user32.dll")] public static extern bool CloseDesktop(IntPtr h);',
  '[DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern bool GetUserObjectInformation(',
  "IntPtr h, int index, System.Text.StringBuilder name, int length, out uint size);",
  "'@",
  "$desk = $api::OpenInputDesktop(0, $false, 1)",
  "if ($desk -eq [IntPtr]::Zero) { exit 2 }",
  "try {",
  "  $name = New-Object Text.StringBuilder 128; [uint32]$size = 0",
  '  if (!$api::GetUserObjectInformation($desk, 2, $name, 256, [ref]$size) -or $name.ToString() -ne "Default") { exit 3 }',
  "  $window = $api::GetForegroundWindow(); [uint32]$owner = 0",
  "  if (!$api::GetWindowThreadProcessId($window, [ref]$owner)) { exit 4 }",
  "  $f = [System.Windows.Automation.AutomationElement]::FocusedElement",
  "  if (!$f -or $f.Current.ProcessId -ne $owner -or !$f.Current.HasKeyboardFocus) { exit 5 }",
  "  $protected = $f.GetCurrentPropertyValue([System.Windows.Automation.AutomationElement]::IsPasswordProperty, $true)",
  "  if ($protected -isnot [bool] -or $api::GetForegroundWindow() -ne $window) { exit 6 }",
  "  @{pid=$owner; windowId=$window.ToInt64(); locked=$false; secureInput=$protected} | ConvertTo-Json -Compress",
  "} finally { [void]$api::CloseDesktop($desk) }",
].join("\n");

/** Returned information is never used alone to authorize input. An unsupported session fails closed. */
export async function localForeground(env: NodeJS.ProcessEnv, cwd: string, signal: AbortSignal) {
  async function read(file: string, args: string[]) {
    const { stdout } = await query(file, args, { env, cwd, signal, timeout: 3200, maxBuffer: 4096,
      windowsHide: true, encoding: "utf8", killSignal: "SIGKILL" });
    return stdout.trim();
  }
  if (process.platform === "darwin") {
    return foreground(JSON.parse(await read("/usr/bin/osascript", ["-l", "JavaScript", "-e", mac])));
  }
  if (process.platform === "win32") {
    const root = windowsSystemRoot(env.SystemRoot);
    return foreground(JSON.parse(await read(win32.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
      ["-NoProfile", "-NonInteractive", "-NoLogo", "-EncodedCommand", Buffer.from(windows, "utf16le").toString("base64")])));
  }
  if (process.platform !== "linux" || !env.DISPLAY) throw Error("focus_unavailable");
  // Never infer an unlocked X session from an active app or assume XWayland represents the whole desktop.
  const state = await read("/usr/bin/loginctl", ["show-session", "self", "-p", "Active", "-p", "LockedHint", "-p", "Type"]);
  if (!/^Active=yes$/m.test(state) || !/^LockedHint=no$/m.test(state) || !/^Type=x11$/m.test(state))
    throw Error("focus_unavailable");
  const id = /# (0x[a-f\d]+)$/i.exec(await read("/usr/bin/xprop", ["-root", "_NET_ACTIVE_WINDOW"]))?.[1];
  if (!id) throw Error("focus_unavailable");
  const pid = Number(/= (\d+)$/.exec(await read("/usr/bin/xprop", ["-id", id, "_NET_WM_PID"]))?.[1]);
  // X11 has no secure-input bit. Require affirmative evidence from the accessibility tree too.
  return foreground({ pid, windowId: Number(id), locked: false, secureInput: "accessibility" });
}
