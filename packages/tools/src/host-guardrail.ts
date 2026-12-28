import { MINISKYDIVE_OPERATIONS, type HostAuditRecord, type HostGuardrailReason, type HostPlatform,
  type HostWitness, type HostWitnessSnapshot, type MiniSkydiveOperation } from "../../contracts/src/host-execution.ts";
import { parseHostWitness } from "../../platform/src/host-witness.ts";
import { miniSkydiveRequest } from "../../platform/src/miniskydive-mcp.ts";
import { ToolError } from "./core.ts";

export const protectedText = /keychain|keyring|1password|lastpass|bitwarden|keepass|password|passcode|passkey|credential|securityagent|authorizationhost|security dialog|secure ?text|system[ ._-]?settings|system preferences|com\.apple\.systempreferences|com\.apple\.systemsettings|com\.apple\.security\.|permission dialog|user account control|\buac\b|consent\.exe|loginwindow|screensaver|screen saver|lock screen|锁屏|钥匙串|鑰匙圈|密钥链|凭据|憑證|密码|密碼|口令|验证码|驗證碼|安全验证|身份验证|系统授权|系統授權|系统设置|系統設定|隐私与安全|用户账户控制|使用者帳戶控制/i;
export type GuardedFocus = Pick<HostWitnessSnapshot, "platform" | "focusGeneration" | "frontmostPid" |
  "frontmostWindowId" | "frontmostApp" | "frontmostTitle">;
export class HostGuardrailError extends ToolError {
  readonly reason: HostGuardrailReason;
  constructor(reason: HostGuardrailReason) {
    super(reason === "focus_changed" ? "conflict" : reason === "lease_busy" ? "busy" :
      reason === "unsupported_platform" ? "unsupported_platform" : reason === "witness_unavailable" ? "unavailable" : "denied", reason);
    this.reason = reason;
  }
}
export function sameHostFocus(a: GuardedFocus, b: GuardedFocus) {
  return a.platform === b.platform && a.focusGeneration === b.focusGeneration && a.frontmostPid === b.frontmostPid &&
    a.frontmostWindowId === b.frontmostWindowId && a.frontmostApp === b.frontmostApp && a.frontmostTitle === b.frontmostTitle;
}

export function checkHostWitness(snapshot: HostWitnessSnapshot, expected?: GuardedFocus | string, yieldThresholdMs = 350) {
  const refuse = (reason: HostGuardrailReason): never => { throw new HostGuardrailError(reason); };
  for (const reason of ["unsupported_platform", "witness_unavailable", "permission_missing"] as const) {
    if (snapshot.blockedReasons.includes(reason)) refuse(reason);
  }
  if (!snapshot.supported || snapshot.platform === "unknown") refuse("unsupported_platform");
  const elapsed = Date.now() - snapshot.sampledAtMs;
  if (elapsed < -50 || elapsed > 1500) refuse("witness_unavailable");
  // A dialog sample deliberately omits focus and keeps conservative security defaults.
  if (snapshot.blockedReasons.includes("system_dialog_active")) refuse("system_dialog_active");
  if (snapshot.locked) refuse("screen_locked");
  if (snapshot.secureInput === true) refuse("secure_input");
  if (snapshot.sensitive || protectedText.test(`${snapshot.frontmostApp} ${snapshot.frontmostTitle}`.normalize("NFKC"))) refuse("sensitive_window");
  if (snapshot.blockedReasons[0]) refuse(snapshot.blockedReasons[0]);
  if (snapshot.secureInput !== false || snapshot.frontmostPid === null || snapshot.frontmostWindowId === null ||
    !snapshot.focusGeneration.trim() || !snapshot.frontmostApp.trim() || snapshot.humanIdleMs === null) refuse("witness_unavailable");
  if (snapshot.humanInputActive || snapshot.humanIdleMs! < yieldThresholdMs) refuse("human_takeover");
  if (typeof expected === "string" ? snapshot.focusGeneration !== expected : expected && !sameHostFocus(snapshot, expected)) refuse("focus_changed");
  return snapshot;
}

export async function sampleGuardedHost(witness: HostWitness, platform: HostPlatform, signal: AbortSignal,
  expected?: GuardedFocus | string, threshold?: number) {
  signal.throwIfAborted();
  let snapshot: HostWitnessSnapshot;
  try { snapshot = parseHostWitness(await witness.sample(signal), platform); }
  catch { signal.throwIfAborted(); throw new HostGuardrailError("witness_unavailable"); }
  signal.throwIfAborted();
  return checkHostWitness(snapshot, expected, threshold);
}

export function checkMiniSkydiveAction(tool: unknown, args: unknown) {
  try {
    const parsed = miniSkydiveRequest(tool, args);
    if (parsed.tool === "open_app" && protectedText.test(String(parsed.args.app).normalize("NFKC"))) {
      throw new HostGuardrailError("sensitive_window");
    }
    return parsed;
  } catch (error) {
    if (error instanceof HostGuardrailError) throw error;
    const code = error instanceof Error ? error.message : "";
    throw new HostGuardrailError(code === "disallowed_protocol" || code === "unsafe_path" ? code : "disallowed_tool");
  }
}

export function hostAuditOperation(tool: unknown): MiniSkydiveOperation | "disallowed" {
  if (tool === "execute_actions") return "batch_actions";
  return MINISKYDIVE_OPERATIONS.find(known => known === tool) ?? "disallowed";
}
export function hostAuditRecord(operation: HostAuditRecord["operation"], startedAtMs: number, actions: readonly unknown[],
  outcome: HostAuditRecord["outcome"], reason: HostGuardrailReason | null): HostAuditRecord {
  const textCharacters = actions.reduce<number>((n, action) => n +
    (action && typeof action === "object" && "text" in action && typeof action.text === "string" ? action.text.length : 0), 0);
  return Object.freeze({ operation, startedAtMs, finishedAtMs: Date.now(), actionCount: actions.length, textCharacters, outcome, reason });
}
