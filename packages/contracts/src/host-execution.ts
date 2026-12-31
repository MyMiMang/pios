export type HostPlatform = "darwin" | "win32" | "linux" | "unknown";
export const HOST_GUARDRAIL_REASONS = Object.freeze([
  "screen_locked", "secure_input", "system_dialog_active", "sensitive_window", "focus_changed", "human_takeover", "lease_busy",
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

export type HostCoordSpace = "logical" | "image";
export type HostBounds = Readonly<{ x: number; y: number; width: number; height: number }>;

export type InputAction = Readonly<
  | { kind: "click"; display: string; x: number; y: number; coordSpace?: HostCoordSpace }
  | { kind: "double_click"; display: string; x: number; y: number; coordSpace?: HostCoordSpace }
  | { kind: "right_click"; display: string; x: number; y: number; coordSpace?: HostCoordSpace }
  | { kind: "drag"; display: string; x: number; y: number; toX: number; toY: number; coordSpace?: HostCoordSpace }
  | { kind: "type"; text: string }
  | { kind: "clipboard"; text: string }
  | { kind: "hotkey"; keys: readonly string[] }
  | {
    kind: "scroll";
    display: string;
    x: number;
    y: number;
    direction: "up" | "down" | "left" | "right";
    amount: number;
    coordSpace?: HostCoordSpace;
  }
>;

export type FocusDisplay = Readonly<{
  id: string;
  width: number;
  height: number;
  scale: number;
  x?: number;
  y?: number;
  isPrimary?: boolean;
}>;
export type Focus = Readonly<{
  locked: boolean; sensitive: boolean; secureInput: boolean; application: string; title: string;
  /** Opaque foreground + display/layout generation. */
  generation: string; displays: readonly FocusDisplay[];
}>;

export type ScreenImage = Readonly<{
  mimeType: "image/jpeg" | "image/png";
  base64: string;
  width: number;
  height: number;
}>;
export type Screen = Readonly<{
  generation: string;
  index: number;
  display: string;
  elements: readonly Readonly<{
    label: string;
    role: string;
    enabled?: boolean;
    focused?: boolean;
    frame?: HostBounds;
  }>[];
  image?: ScreenImage;
  logicalBounds?: HostBounds;
  captureGeneration?: string;
  axTruncated?: boolean;
  scale?: number;
}>;

export type HostNativeDisplay = Readonly<{
  displayId: number;
  index: number;
  isPrimary: boolean;
  logicalBounds: HostBounds;
  pixelWidth: number;
  pixelHeight: number;
  scale: number;
}>;
export type HostNativeAxElement = Readonly<{
  focused?: boolean;
  role: string;
  title: string;
  x: number;
  y: number;
  width: number;
  height: number;
}>;
export type HostNativeCaptureOptions = Readonly<{
  displayId?: number;
  maxEdge?: number;
  quality?: number;
}>;
export type HostNativeCaptureResult = Readonly<{
  displayId: number;
  displays?: readonly HostNativeDisplay[];
  scale: number;
  width: number;
  height: number;
  mimeType: "image/jpeg" | "image/png";
  imageBase64: string;
  ax: readonly HostNativeAxElement[];
  axTruncated: boolean;
  logicalBounds: HostBounds;
  focusGeneration: string;
  captureGeneration: string;
  frontmostApp: string;
  frontmostTitle: string;
  frontmostPid: number | null;
  frontmostWindowId: number | null;
}>;
export type HostNativeLease = Readonly<{
  leaseId: string;
  ownerId: string;
  ttlMs: number;
}>;
export type HostNativeAuthorization = Readonly<
  | { mode: "direct_safe" }
  | { mode: "approved"; approvalId: string; actionDigest: string }
>;
export type HostNativeActionKind =
  | "click"
  | "double_click"
  | "right_click"
  | "drag"
  | "scroll"
  | "type"
  | "hotkey"
  | "open_app"
  | "activate_app"
  | "open_url";
export type HostNativeAction = Readonly<
  | {
    kind: "click";
    coordSpace?: HostCoordSpace;
    displayId?: number;
    x: number;
    y: number;
    expectedAppBundleId?: string;
    expectedWindowId?: number;
  }
  | {
    kind: "double_click";
    coordSpace?: HostCoordSpace;
    displayId?: number;
    x: number;
    y: number;
    expectedAppBundleId?: string;
    expectedWindowId?: number;
  }
  | {
    kind: "right_click";
    coordSpace?: HostCoordSpace;
    displayId?: number;
    x: number;
    y: number;
    expectedAppBundleId?: string;
    expectedWindowId?: number;
  }
  | {
    kind: "drag";
    coordSpace?: HostCoordSpace;
    displayId?: number;
    x: number;
    y: number;
    toX: number;
    toY: number;
    expectedAppBundleId?: string;
    expectedWindowId?: number;
  }
  | {
    kind: "scroll";
    coordSpace?: HostCoordSpace;
    displayId?: number;
    x: number;
    y: number;
    deltaX?: number;
    deltaY?: number;
    expectedAppBundleId?: string;
    expectedWindowId?: number;
  }
  | { kind: "type"; text: string }
  | { kind: "hotkey"; keys: readonly string[] }
  | { kind: "open_app"; appNameOrBundleId: string }
  | { kind: "activate_app"; appNameOrBundleId: string }
  | { kind: "open_url"; url: string }
>;
export type HostNativeActionResult = Readonly<{
  confirmed: true;
  insertMethod?: "ax_selected_text" | "cgevent_unicode" | "win32_unicode" | "uia_value";
  appBundleId?: string;
}>;
export type HostNativeOverlayPhase = "hidden" | "listening" | "looking" | "acting" | "awaiting_approval" | "stopped";
export type HostNativeOverlayRequest = Readonly<{
  phase: HostNativeOverlayPhase;
  text?: string;
  leaseId?: string;
}>;
export type HostNativeStopReason =
  | "escape"
  | "overlay_stop"
  | "requested"
  | "human_takeover"
  | "input_monitor_lost";
export type HostNativeEmergencyStopState = Readonly<{
  emergencyStop: boolean;
  humanTakeover: boolean;
  reason: HostNativeStopReason | null;
  humanIdleMs: number | null;
}>;

export type HostExecutionBackendKind = "native_macos" | "native_windows" | "miniskydive" | "cua_driver" | "cua" | "win32" | "custom";
export interface HostExecutionBackend {
  readonly id: string;
  readonly kind: HostExecutionBackendKind;
  readonly version: string;
  readonly supportedPlatforms: readonly HostPlatform[];
  available?(): boolean;
  reserve?(): () => void;
  validate?(action: InputAction): void;
  refresh?(signal: AbortSignal, recheck: boolean): Promise<void>;
  inspect(): Focus;
  screen(expectedGeneration: string, signal: AbortSignal, lease?: HostInputLeaseGrant): Promise<Screen>;
  input(
    action: InputAction,
    expectedGeneration: string,
    signal: AbortSignal,
    lease?: HostInputLeaseGrant,
    authorization?: HostNativeAuthorization,
  ): Promise<{ confirmed: true }>;
}
export const MINISKYDIVE_OPERATIONS = Object.freeze(["screenshot", "batch_actions", "open_app", "open_url"] as const);
export type MiniSkydiveOperation = (typeof MINISKYDIVE_OPERATIONS)[number];
export type HostAuditRecord = Readonly<{
  operation: MiniSkydiveOperation | "disallowed";
  startedAtMs: number; finishedAtMs: number; actionCount: number; textCharacters: number;
  outcome: "confirmed" | "denied" | "unknown"; reason: HostGuardrailReason | null;
}>;
