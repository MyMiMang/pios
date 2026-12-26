export type HostPlatform = "darwin" | "win32" | "linux" | "unknown";
export const HOST_GUARDRAIL_REASONS = Object.freeze([
  "screen_locked", "secure_input", "sensitive_window", "focus_changed", "human_takeover", "lease_busy",
  "unsupported_platform", "witness_unavailable", "permission_missing", "disallowed_tool", "unsafe_path", "disallowed_protocol",
] as const);
export type HostGuardrailReason = (typeof HOST_GUARDRAIL_REASONS)[number];

/** Wire format shared with the native probe. Timestamps are epoch milliseconds. */
export type HostWitnessSnapshot = Readonly<{
  platform: HostPlatform; supported: boolean; locked: boolean; secureInput: boolean | "accessibility";
  sensitive: boolean; frontmostPid: number | null; frontmostWindowId: number | null;
  frontmostApp: string; frontmostTitle: string; focusGeneration: string; humanInputActive: boolean;
  humanIdleMs: number | null; blockedReasons: readonly HostGuardrailReason[]; sampledAtMs: number;
}>;
export interface HostWitness {
  sample(signal: AbortSignal): Promise<HostWitnessSnapshot>;
  inspect?(): HostWitnessSnapshot | null;
}
export type HostInputLeaseGrant = Readonly<{
  ownerId: string; token: symbol; acquiredAtMs: number; release(): void;
}>;
export interface HostInputLease {
  acquire(ownerId: string): HostInputLeaseGrant;
  currentOwner(): string | null;
}

export type InputAction = Readonly<
  | { kind: "click"; display: string; x: number; y: number }
  | { kind: "type" | "clipboard"; text: string }
  | { kind: "hotkey"; keys: readonly string[] }
  | { kind: "scroll"; display: string; x: number; y: number; direction: "up" | "down" | "left" | "right"; amount: number }
>;
export type Focus = Readonly<{
  locked: boolean; sensitive: boolean; secureInput: boolean; application: string; title: string;
  /** Opaque foreground + display/layout generation. */
  generation: string; displays: readonly Readonly<{ id: string; width: number; height: number; scale: number }>[];
}>;
export type Screen = Readonly<{
  generation: string; index: number; display: string; elements: readonly Readonly<{ label: string; role: string; enabled?: boolean; focused?: boolean;
    frame?: Readonly<{ x: number; y: number; width: number; height: number }> }>[];
}>;
export interface HostExecutionBackend {
  readonly id: string;
  readonly kind: "cua" | "miniskydive" | "win32" | "custom";
  readonly version: string;
  readonly supportedPlatforms: readonly HostPlatform[];
  available?(): boolean;
  reserve?(): () => void;
  validate?(action: InputAction): void;
  refresh?(signal: AbortSignal, recheck: boolean): Promise<void>;
  inspect(): Focus;
  screen(expectedGeneration: string, signal: AbortSignal, lease?: HostInputLeaseGrant): Promise<Screen>;
  input(action: InputAction, expectedGeneration: string, signal: AbortSignal, lease?: HostInputLeaseGrant): Promise<{ confirmed: true }>;
}
export const MINISKYDIVE_OPERATIONS = Object.freeze(["screenshot", "batch_actions", "open_app", "open_url"] as const);
export type MiniSkydiveOperation = (typeof MINISKYDIVE_OPERATIONS)[number];
export type HostAuditRecord = Readonly<{
  operation: MiniSkydiveOperation | "disallowed";
  startedAtMs: number; finishedAtMs: number; actionCount: number; textCharacters: number;
  outcome: "confirmed" | "denied" | "unknown"; reason: HostGuardrailReason | null;
}>;
