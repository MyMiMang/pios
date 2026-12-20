import type { RunId } from "../../contracts/src/index.ts";
import { approval, digest, driverCall, fields, guard, integer, numberSchema, spec, string, textSchema,
  type Fields, type Specification } from "./core.ts";

export type InputAction = Readonly<
  | { kind: "click"; display: string; x: number; y: number }
  | { kind: "type" | "clipboard"; text: string }
  | { kind: "hotkey"; keys: readonly string[] }
  | { kind: "scroll"; display: string; x: number; y: number; direction: "up" | "down" | "left" | "right"; amount: number }
>;
export type Focus = Readonly<{
  locked: boolean; sensitive: boolean; secureInput: boolean; application: string; title: string;
  /** Opaque foreground + display/layout generation, checked again at the native dispatch boundary. */
  generation: string; displays: readonly Readonly<{ id: string; width: number; height: number; scale: number }>[];
}>;
export type Screen = Readonly<{
  generation: string; index: number; display: string; elements: readonly Readonly<{ label: string; role: string }>[];
}>;
export interface CuaDriver {
  readonly version: "0.76.3";
  available?(): boolean;
  /** Pin the component over a whole action, including the approval wait. */
  reserve?(): () => void;
  validate?(action: InputAction): void;
  refresh?(signal: AbortSignal, recheck: boolean): Promise<void>;
  /** Read-only, synchronous foreground snapshot from the explicitly owned adapter, never a process scan. */
  inspect(): Focus;
  screen(expectedGeneration: string, signal: AbortSignal): Promise<Screen>;
  /** Must refuse a focus change, screen lock or secure input atomically with submission. No automatic retries. */
  input(action: InputAction, expectedGeneration: string, signal: AbortSignal): Promise<{ confirmed: true }>;
}

export const protectedText = /keychain|keyring|1password|lastpass|bitwarden|keepass|password|passcode|passkey|credential|securityagent|authorizationhost|security dialog|secure ?text|system settings|system preferences|permission dialog|user account control|consent\.exe|loginwindow|screensaver|锁屏|钥匙串|密钥链|凭据|密码|口令|验证码|安全验证|身份验证|系统授权|系统设置|隐私与安全|用户账户控制/i;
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
  }
  if (action?.kind === "click" || action?.kind === "scroll") {
    const d = v.displays.find(row => row.id === action.display);
    guard(d && action.x < d.width && action.y < d.height, "display_changed");
  }
}
const baseInputFields = {
  x: numberSchema, y: numberSchema, display: textSchema, text: textSchema, keys: { type: "array", items: textSchema },
};
const scrollFields = {
  direction: { type: "string", enum: ["up", "down", "left", "right"] }, amount: numberSchema,
};
const workerInputSchema = { ...baseInputFields, kind: { type: "string", enum: ["click", "type", "hotkey", "clipboard"] } };
export const inputSchema = {
  ...baseInputFields, ...scrollFields, kind: { type: "string", enum: ["click", "type", "hotkey", "clipboard", "scroll"] },
};
export const desktopInputSchema = {
  ...baseInputFields, ...scrollFields, kind: { type: "string", enum: ["click", "type", "hotkey", "scroll"] },
};
export function parseInput(args: Fields, options: { allowScroll?: boolean; allowClipboard?: boolean } = {}): InputAction {
  const { allowScroll = false, allowClipboard = true } = options;
  const kind = args.kind;
  if (kind === "click") {
    fields(args, ["kind", "x", "y", "display"]);
    return { kind, display: string(args.display, 80), x: integer(args.x, 0, 131071), y: integer(args.y, 0, 131071) };
  }
  if (kind === "scroll") {
    guard(allowScroll, "invalid_input", "bad_request");
    fields(args, ["kind", "x", "y", "display", "direction"], ["amount"]);
    const direction = args.direction;
    guard(direction === "up" || direction === "down" || direction === "left" || direction === "right",
      "invalid_direction", "bad_request");
    const amount = args.amount === undefined ? 3 : integer(args.amount, 1, 50);
    return { kind, display: string(args.display, 80), x: integer(args.x, 0, 131071), y: integer(args.y, 0, 131071),
      direction, amount };
  }
  if (kind === "hotkey") {
    fields(args, ["kind", "keys"]);
    guard(Array.isArray(args.keys) && args.keys.length >= 1 && args.keys.length <= 4, "invalid_keys", "bad_request");
    const keys = args.keys.map((k: unknown) => string(k, 16).toLowerCase());
    guard(keys.slice(0, -1).every(k => /^(ctrl|cmd|alt|shift)$/.test(k)) &&
      /^[a-z0-9]$|^(tab|enter|escape|space|left|right|up|down|backspace|delete)$/.test(keys.at(-1)!) &&
      new Set(keys).size === keys.length, "invalid_keys", "bad_request");
    return { kind, keys };
  }
  if (kind === "clipboard") {
    guard(allowClipboard, "clipboard_unsupported", "bad_request");
    fields(args, ["kind", "text"]);
    return { kind, text: string(args.text, 8192) };
  }
  guard(kind === "type", "invalid_input", "bad_request");
  fields(args, ["kind", "text"]);
  return { kind, text: string(args.text, 8192) };
}
export function parseDesktopInput(args: Fields): InputAction {
  return parseInput(args, { allowScroll: true, allowClipboard: false });
}
export function inputSummary(action: InputAction) {
  switch (action.kind) {
    case "click": return "点击 " + action.display + " (" + action.x + ", " + action.y + ")";
    case "scroll": return "滚动 " + action.display + " (" + action.x + ", " + action.y + ") " + action.direction + " × " + action.amount;
    case "hotkey": return "按键 " + action.keys.join("+");
    default: return (action.kind === "type" ? "输入 " : "写入剪贴板 ") + [...action.text].length + " 个字符";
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
  return { display: screen.display, displays: focus.displays.map(d => ({
    id: d.id, width: d.width, height: d.height, scale: d.scale,
  })), index: screen.index, elements };
}

// Deliberately module-global, not per-company or per-thread inside one Node host.
let holder: symbol | undefined;
export function hostTools(driver: CuaDriver | undefined, capture: (runId: RunId, index: number) => void): Specification[] {
  const requireDriver = () => {
    guard(driver?.version === "0.76.3" && (driver.available?.() ?? true), "host_unavailable", "unavailable");
    return driver;
  };
  return [
    spec("host.screen", "只读当前经授权的本机画面与显示器信息。锁屏、敏感窗口时不可用。", {}, [], a => {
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
          const frame = await driverCall(a.context.abortSignal, signal => d.screen(focus.generation, signal));
          a.check();
          guard(a.policy().hostControl && frame.generation === focus.generation, "screen_changed");
          const view = summarizeScreen(d.inspect(), frame);
          capture(a.target.runId, frame.index);
          return view;
        },
      };
    }),
    spec("host.input", "经本人逐次确认后，仅在当前本机目标窗口执行一个动作。坐标为指定屏幕内逻辑坐标。",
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
          guard(!holder, "keyboard_busy", "busy");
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
            const outcome = await driverCall(a.context.abortSignal, async signal => {
              // A driver that ignores cancellation must not free the global slot until it really returns.
              const mine = holder = Symbol();
              try { return await d.input(action, first.generation, signal); }
              finally { if (holder === mine) holder = undefined; }
            });
            a.check();
            guard(outcome?.confirmed === true, "input_unconfirmed", "unavailable");
            return { confirmed: true };
          },
        };
      }),
  ];
}
