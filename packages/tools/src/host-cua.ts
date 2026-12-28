import type { RunId } from "../../contracts/src/index.ts";
import type {
  Focus, HostCoordSpace, HostExecutionBackend, HostInputLeaseGrant, InputAction, Screen,
} from "../../contracts/src/host-execution.ts";
import { hostPlatform } from "../../platform/src/host-witness.ts";
import { adaptCuaDriverToBackend, currentHostInputLeaseOwner, isHostExecutionBackend, withHostInputLease } from "./host-backend.ts";
import { protectedText } from "./host-guardrail.ts";
import {
  approval, digest, driverCall, fields, guard, integer, numberSchema, spec, string, textSchema,
  ToolError, type Fields, type Specification,
} from "./core.ts";

export type { Focus, InputAction, Screen } from "../../contracts/src/host-execution.ts";
/** The managed process could not attest shutdown. Never relinquish its active lease. */
export class UnconfirmedHostTeardown extends ToolError {
  constructor() { super("unavailable", "witness_unavailable"); }
}
export interface CuaDriver {
  readonly version: "0.76.3";
  available?(): boolean;
  /** Pin the component over a whole action, including the approval wait. */
  reserve?(): () => void;
  validate?(action: InputAction): void;
  refresh?(signal: AbortSignal, recheck: boolean, lease?: HostInputLeaseGrant): Promise<void>;
  /** Read-only, synchronous foreground snapshot from the explicitly owned adapter, never a process scan. */
  inspect(): Focus;
  screen(expectedGeneration: string, signal: AbortSignal): Promise<Screen>;
  /** Must refuse a focus change, screen lock or secure input atomically with submission. No automatic retries. */
  input(action: InputAction, expectedGeneration: string, signal: AbortSignal): Promise<{ confirmed: true }>;
}

export { protectedText } from "./host-guardrail.ts";

const MAX_TYPE_CHARS = 65_536;
const coordSchema = { type: "number" };
const coordSpaceSchema = { type: "string", enum: ["logical", "image"] };

function parseCoordSpace(value: unknown): HostCoordSpace | undefined {
  if (value === undefined) return undefined;
  guard(value === "logical" || value === "image", "invalid_coord_space", "bad_request");
  return value;
}

function parseCoord(value: unknown, space: HostCoordSpace | undefined): number {
  guard(typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= 1_000_000 &&
    Math.round(value * 1_000_000) / 1_000_000 === value, "invalid_coordinate", "bad_request");
  if (space === "image") guard(value >= 0 && value <= 131_071, "invalid_coordinate", "bad_request");
  return Object.is(value, -0) ? 0 : value;
}

function parseTypeText(input: unknown): string {
  guard(typeof input === "string" && input.length > 0 && input.length <= MAX_TYPE_CHARS &&
    !/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/.test(input) &&
    Buffer.from(input).toString() === input, "invalid_text", "bad_request");
  return input;
}

const HOTKEY_MODIFIER_SLOT = new Map<string, string>([
  ["cmd", "cmd"], ["ctrl", "ctrl"], ["opt", "opt"], ["alt", "opt"], ["shift", "shift"],
]);
const HOTKEY_BASE = /^(?:[a-z0-9]|tab|enter|return|esc|escape|space|left|right|up|down|backspace|delete|forwarddelete|home|end|pageup|pagedown|f(?:[1-9]|1[0-2]))$/;

export function checkFocus(v: Focus, action?: InputAction) {
  guard(v.locked === false && v.sensitive === false && v.secureInput === false &&
    typeof v.application === "string" && v.application.trim() && typeof v.title === "string" &&
    !protectedText.test((v.application + " " + v.title).normalize("NFKC")), "protected_screen");
  string(v.generation, 160);
  guard(Array.isArray(v.displays) && v.displays.length > 0 && v.displays.length <= 64 &&
    new Set(v.displays.map(d => d.id)).size === v.displays.length, "unknown_display");
  for (const d of v.displays) {
    guard(/^[\w-]{1,80}$/.test(d.id) && Number.isFinite(d.scale) && d.scale > 0 && d.scale <= 10, "unknown_display");
    integer(d.width, 1, 131072); integer(d.height, 1, 131072);
    if (d.x !== undefined) guard(typeof d.x === "number" && Number.isFinite(d.x) && Math.abs(d.x) <= 1_000_000, "unknown_display");
    if (d.y !== undefined) guard(typeof d.y === "number" && Number.isFinite(d.y) && Math.abs(d.y) <= 1_000_000, "unknown_display");
  }
  if (action && (action.kind === "click" || action.kind === "double_click" || action.kind === "right_click" ||
    action.kind === "drag" || action.kind === "scroll")) {
    const d = v.displays.find(row => row.id === action.display);
    guard(d, "display_changed");
    const inBounds = (x: number, y: number) => {
      if (action.coordSpace === "image") {
        const maxW = Math.ceil(d.width * Math.max(1, d.scale));
        const maxH = Math.ceil(d.height * Math.max(1, d.scale));
        return x >= 0 && y >= 0 && x < maxW && y < maxH;
      }
      const ox = d.x ?? 0, oy = d.y ?? 0;
      return x >= ox && y >= oy && x < ox + d.width && y < oy + d.height;
    };
    guard(inBounds(action.x, action.y), "display_changed");
    if (action.kind === "drag") guard(inBounds(action.toX, action.toY), "display_changed");
  }
}

const baseInputFields = {
  x: coordSchema, y: coordSchema, toX: coordSchema, toY: coordSchema,
  display: textSchema, coordSpace: coordSpaceSchema,
  text: textSchema, keys: { type: "array", items: textSchema },
};
const scrollFields = {
  direction: { type: "string", enum: ["up", "down", "left", "right"] }, amount: numberSchema,
};
const workerInputSchema = {
  ...baseInputFields, ...scrollFields,
  kind: { type: "string", enum: ["click", "double_click", "right_click", "drag", "scroll", "type", "hotkey", "clipboard"] },
};
export const inputSchema = {
  ...baseInputFields, ...scrollFields,
  kind: { type: "string", enum: ["click", "double_click", "right_click", "drag", "scroll", "type", "hotkey", "clipboard"] },
};
export const desktopInputSchema = {
  ...baseInputFields, ...scrollFields,
  kind: { type: "string", enum: ["click", "double_click", "right_click", "drag", "scroll", "type", "hotkey"] },
};

export function parseInput(args: Fields, options: { allowScroll?: boolean; allowClipboard?: boolean } = {}): InputAction {
  const { allowScroll = true, allowClipboard = true } = options;
  const kind = args.kind;
  if (kind === "click" || kind === "double_click" || kind === "right_click") {
    fields(args, ["kind", "x", "y"], ["display", "coordSpace"]);
    const coordSpace = parseCoordSpace(args.coordSpace);
    return {
      kind,
      display: args.display === undefined ? "primary" : string(args.display, 80),
      x: parseCoord(args.x, coordSpace),
      y: parseCoord(args.y, coordSpace),
      ...(coordSpace ? { coordSpace } : {}),
    };
  }
  if (kind === "drag") {
    fields(args, ["kind", "x", "y", "toX", "toY"], ["display", "coordSpace"]);
    const coordSpace = parseCoordSpace(args.coordSpace);
    return {
      kind,
      display: args.display === undefined ? "primary" : string(args.display, 80),
      x: parseCoord(args.x, coordSpace),
      y: parseCoord(args.y, coordSpace),
      toX: parseCoord(args.toX, coordSpace),
      toY: parseCoord(args.toY, coordSpace),
      ...(coordSpace ? { coordSpace } : {}),
    };
  }
  if (kind === "scroll") {
    guard(allowScroll, "invalid_input", "bad_request");
    fields(args, ["kind", "x", "y", "direction"], ["display", "amount", "coordSpace"]);
    const coordSpace = parseCoordSpace(args.coordSpace);
    const direction = args.direction;
    guard(direction === "up" || direction === "down" || direction === "left" || direction === "right",
      "invalid_direction", "bad_request");
    const amount = args.amount === undefined ? 3 : integer(args.amount, 1, 50);
    return {
      kind,
      display: args.display === undefined ? "primary" : string(args.display, 80),
      x: parseCoord(args.x, coordSpace),
      y: parseCoord(args.y, coordSpace),
      direction,
      amount,
      ...(coordSpace ? { coordSpace } : {}),
    };
  }
  if (kind === "hotkey") {
    fields(args, ["kind", "keys"]);
    guard(Array.isArray(args.keys) && args.keys.length >= 1 && args.keys.length <= 5, "invalid_keys", "bad_request");
    const keys = args.keys.map((k: unknown) => string(k, 16).toLowerCase());
    const mods = keys.slice(0, -1);
    const base = keys.at(-1)!;
    const modSlots = mods.map(m => HOTKEY_MODIFIER_SLOT.get(m));
    guard(modSlots.every((slot): slot is string => Boolean(slot)) &&
      new Set(modSlots).size === modSlots.length &&
      HOTKEY_BASE.test(base) && !HOTKEY_MODIFIER_SLOT.has(base), "invalid_keys", "bad_request");
    return { kind, keys };
  }
  if (kind === "clipboard") {
    guard(allowClipboard, "clipboard_unsupported", "bad_request");
    fields(args, ["kind", "text"]);
    return { kind, text: string(args.text, 8192) };
  }
  guard(kind === "type", "invalid_input", "bad_request");
  fields(args, ["kind", "text"]);
  return { kind, text: parseTypeText(args.text) };
}

export function parseDesktopInput(args: Fields): InputAction {
  return parseInput(args, { allowScroll: true, allowClipboard: false });
}

export function inputSummary(action: InputAction): string {
  switch (action.kind) {
    case "click": return "点击 " + action.display + " (" + action.x + ", " + action.y + ")";
    case "double_click": return "双击 " + action.display + " (" + action.x + ", " + action.y + ")";
    case "right_click": return "右击 " + action.display + " (" + action.x + ", " + action.y + ")";
    case "drag": return "拖拽 " + action.display + " (" + action.x + ", " + action.y + ") → (" + action.toX + ", " + action.toY + ")";
    case "scroll": return "滚动 " + action.display + " (" + action.x + ", " + action.y + ") " + action.direction + " × " + action.amount;
    case "hotkey": return "按键 " + action.keys.join("+");
    case "type": return "输入 " + [...action.text].length + " 个字符";
    case "clipboard": return "写入剪贴板 " + [...action.text].length + " 个字符";
  }
}

export function summarizeScreen(focus: Focus, screen: Screen) {
  checkFocus(focus);
  guard(screen.generation === focus.generation && focus.displays.some(d => d.id === screen.display) &&
    Number.isSafeInteger(screen.index) && screen.index >= 1 && Array.isArray(screen.elements), "screen_changed", "conflict");
  const elements = screen.elements.slice(0, 256).map(e => {
    const role = string(e.role, 64), label = string(e.label, 512, true);
    guard(!protectedText.test((role + " " + label).normalize("NFKC")), "protected_screen");
    return { role, label };
  });
  return {
    display: screen.display,
    displays: focus.displays.map(d => ({
      id: d.id, width: d.width, height: d.height, scale: d.scale,
      ...(d.x !== undefined ? { x: d.x } : {}),
      ...(d.y !== undefined ? { y: d.y } : {}),
      ...(d.isPrimary !== undefined ? { isPrimary: d.isPrimary } : {}),
    })),
    index: screen.index,
    elements,
    ...(screen.image ? { image: screen.image } : {}),
    ...(screen.logicalBounds ? { logicalBounds: screen.logicalBounds } : {}),
    ...(screen.captureGeneration ? { captureGeneration: screen.captureGeneration } : {}),
    ...(screen.axTruncated !== undefined ? { axTruncated: screen.axTruncated } : {}),
    ...(screen.scale !== undefined ? { scale: screen.scale } : {}),
  };
}

export function hostTools(driver: CuaDriver | HostExecutionBackend | undefined,
  capture: (runId: RunId, index: number) => void): Specification[] {
  const requireDriver = () => {
    guard(driver, "host_unavailable", "unavailable");
    const backend = isHostExecutionBackend(driver) ? driver : "kind" in driver ? undefined : adaptCuaDriverToBackend(driver);
    guard(backend, "host_unavailable", "unavailable");
    guard(backend.supportedPlatforms.includes(hostPlatform()), "unsupported_platform", "unsupported_platform");
    guard(backend.available?.() ?? true, "host_unavailable", "unavailable");
    return backend;
  };
  return [
    spec("host.screen", "只读当前经授权的本机画面与显示器信息；模型支持看图时可附截图。锁屏、敏感窗口时不可用。", {}, [], a => {
      guard(a.policy().hostControl, "host_disabled");
      const d = requireDriver();
      const focus = d.inspect();
      checkFocus(focus);
      return {
        authorization: "read",
        async dispatch() {
          a.check();
          guard(a.policy().hostControl, "host_disabled");
          checkFocus(d.inspect());
          const frame = await driverCall(a.context.abortSignal, signal =>
            withHostInputLease(a.target.runId, lease => d.screen(focus.generation, signal, lease)));
          a.check();
          guard(a.policy().hostControl && frame.generation === focus.generation, "screen_changed");
          const view = summarizeScreen(d.inspect(), frame);
          capture(a.target.runId, frame.index);
          return view;
        },
      };
    }),
    spec("host.input", "经本人逐次确认后，仅在当前本机目标窗口执行一个动作。支持逻辑坐标或图像坐标。",
      workerInputSchema, ["kind"], (a, args) => {
        guard(a.policy().hostControl, "host_disabled");
        const d = requireDriver(), action = parseInput(args);
        const first = structuredClone(d.inspect());
        checkFocus(first, action);
        d.validate?.(action);
        const binding = digest(JSON.stringify(first));
        function validate() {
          a.check();
          guard(a.policy().hostControl, "host_disabled");
          guard(currentHostInputLeaseOwner() === null, "keyboard_busy", "busy");
          const current = d.inspect();
          checkFocus(current, action);
          guard(binding === digest(JSON.stringify(current)), "focus_changed", "conflict");
          d.validate?.(action);
        }
        validate();
        return {
          authorization: approval("computer", "本机 " + first.application.slice(0, 80) + "：" + inputSummary(action),
            { foreground: binding }),
          validate,
          async dispatch() {
            validate();
            const outcome = await driverCall(a.context.abortSignal, signal =>
              withHostInputLease(a.target.runId, lease => d.input(action, first.generation, signal, lease)));
            a.check();
            guard(outcome?.confirmed === true, "input_unconfirmed", "unavailable");
            return { confirmed: true };
          },
        };
      }),
  ];
}
