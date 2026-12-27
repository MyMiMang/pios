import type { CuaRecord, CuaSession, Foreground } from "../../platform/src/index.ts";
import { digest, guard, integer, object, string } from "./core.ts";
import { checkFocus, protectedText, type Focus, type InputAction, type Screen } from "./host-cua.ts";

function safeState(row: CuaRecord) {
  guard(!row.locked && !row.is_locked && !row.screen_locked && !row.sensitive && !row.secure_input &&
    !row.secureInput && !row.is_password && !row.isPassword && !row.secure_text_entry && row.permissions_granted !== false,
  "protected_screen");
}

export function sameWindow(session: CuaSession, actual: Foreground) {
  guard(!actual.locked && actual.secureInput !== true, "protected_screen");
  guard(session.first.pid === actual.pid && session.first.windowId === actual.windowId &&
    session.first.secureInput === actual.secureInput, "focus_changed", "conflict");
}

function bounds(raw: unknown) {
  guard(object(raw), "window_bounds_unavailable", "unavailable");
  const { x, y, width, height } = raw;
  guard(typeof x === "number" && Number.isFinite(x) && typeof y === "number" && Number.isFinite(y) &&
    typeof width === "number" && width > 0 && Number.isFinite(width) &&
    typeof height === "number" && height > 0 && Number.isFinite(height), "window_bounds_unavailable");
  return { x, y, width, height };
}
function usable(rows: unknown, key: string): readonly CuaRecord[] {
  guard(Array.isArray(rows) && rows.length <= 4096 && rows.every(object), key, "unavailable");
  return rows;
}
function unique(rows: readonly CuaRecord[]) {
  guard(rows.length === 1 && rows[0], "focus_changed", "conflict");
  safeState(rows[0]);
  return rows[0];
}
function visibleElements(state: CuaRecord, needsSecureEvidence: boolean) {
  guard(!state.degraded && !state.truncated && (!needsSecureEvidence || state.elements_complete !== false), "incomplete_accessibility", "unavailable");
  const rows = usable(state.elements, "incomplete_accessibility");
  const total = state.total_element_count;
  guard(needsSecureEvidence
    ? rows.length > 0 && (total == null || total === rows.length)
    : (total == null || (typeof total === "number" && Number.isSafeInteger(total) && total >= rows.length)),
  "incomplete_accessibility", "unavailable");
  if (needsSecureEvidence) {
    const editable = rows.filter(e => typeof e.role === "string" && /text|input|edit|entry|combo.?box/i.test(e.role));
    const complete = state.elements_complete === true && editable.length > 0 && editable.every(e => e.is_password === false);
    guard(state.secure_input === false || complete || rows.some(e => e.focused === true && e.is_password === false),
      "secure_input_unknown", "unavailable");
  }
  const elements: Screen["elements"][number][] = [];
  const geometry = [];
  for (const item of rows) {
    safeState(item);
    const role = string(item.role, 64), label = string(item.label ?? "", 65_536, true);
    guard(!protectedText.test((role + " " + label).normalize("NFKC")), "protected_screen");
    // Never return values, URLs, screenshots, token handles, or a provider's raw result object.
    if (item.hidden === true || item.visible === false) continue;
    geometry.push([role, label, item.enabled, item.focused, item.frame]);
    if (elements.length < 256) {
      let frame: ReturnType<typeof bounds> | undefined;
      if (item.frame != null) { try { frame = bounds(item.frame); } catch { /* missing target evidence */ } }
      elements.push({ role, label: label.slice(0, 512), ...(frame ? { frame } : {}),
        ...(typeof item.enabled === "boolean" ? { enabled: item.enabled } : {}),
        ...(typeof item.focused === "boolean" ? { focused: item.focused } : {}) });
    }
  }
  return { elements, layout: digest(JSON.stringify(geometry)) };
}

async function permissions(session: CuaSession, signal: AbortSignal) {
  if (!session.needsPermissions) return;
  const row = await session.call("check_permissions", { prompt: false, probe_direct_capture: false }, signal);
  safeState(row);
  guard(object(row.source) && row.source.attribution === "driver-daemon", "permissions_missing");
  guard(row.accessibility === true || row.screen_recording === true, "permissions_missing");
  guard(row.accessibility === true, "accessibility_permission_missing");
  guard(row.screen_recording === true && row.screen_recording_capturable !== false, "screen_recording_permission_missing");
}

function extractScreenshot(state: CuaRecord): Screen["image"] | undefined {
  const raw = state.screenshot ?? state.image;
  if (!object(raw)) return undefined;
  const mime = raw.mimeType ?? raw.mime_type;
  const data = raw.base64 ?? raw.data;
  const width = raw.width;
  const height = raw.height;
  if ((mime !== "image/jpeg" && mime !== "image/png") || typeof data !== "string" || !data.length ||
    typeof width !== "number" || !Number.isSafeInteger(width) || width < 1 ||
    typeof height !== "number" || !Number.isSafeInteger(height) || height < 1) {
    return undefined;
  }
  return Object.freeze({ mimeType: mime, base64: data, width, height });
}

/** Bind to the OS foreground, not the first enumerated window. Neither a null z-index
 * nor a model-supplied display/element constitutes proof of foreground ownership. */
export async function observe(
  session: CuaSession,
  signal: AbortSignal,
  options: Readonly<{ includeScreenshot?: boolean }> = {},
) {
  sameWindow(session, await session.witness(signal));
  const { pid, windowId: window_id } = session.first;
  await permissions(session, signal);
  const applications = await session.call("list_apps", {}, signal);
  safeState(applications);
  const front = unique(usable(applications.apps, "application_unavailable").filter(row => row.active === true));
  guard(front.pid === pid && front.running === true, "focus_changed", "conflict");
  const application = string(front.name, 512);
  const listing = await session.call("list_windows", { pid, on_screen_only: true }, signal);
  safeState(listing);
  const windows = usable(listing.windows, "window_unavailable").filter(w => w.pid === pid &&
    w.is_on_screen === true && w.on_current_space !== false && w.minimized !== true);
  const window = unique(windows.filter(w => w.window_id === window_id));
  guard(window.app_name === application && !windows.some(w => w !== window &&
    typeof w.z_index === "number" && typeof window.z_index === "number" && w.z_index > window.z_index),
  "focus_changed", "conflict");
  const title = string(window.title, 4096, true), box = bounds(window.bounds);
  guard(!protectedText.test((application + " " + title).normalize("NFKC")), "protected_screen");
  const size = await session.call("get_screen_size", {}, signal);
  safeState(size);
  const width = integer(size.width, 1, 131072), height = integer(size.height, 1, 131072);
  const scale = size.scale_factor;
  guard(typeof scale === "number" && scale > 0 && scale <= 10 && box.x < width && box.y < height &&
    box.x + box.width > 0 && box.y + box.height > 0, "unknown_display");
  const displays = Object.freeze([Object.freeze({ id: "primary", width, height, scale })]);
  const includeScreenshot = options.includeScreenshot === true;
  const state = await session.call("get_window_state", { pid, window_id, include_screenshot: includeScreenshot,
    include_accessibility_tree: true, tree_format: "elements", max_elements: 4096, timeout_ms: 4000 }, signal);
  safeState(state);
  guard(state.pid === pid && state.window_id === window_id && (state.app_name == null || state.app_name === application) &&
    (state.window_title == null || state.window_title === title) && (state.window_bounds == null ||
      JSON.stringify(bounds(state.window_bounds)) === JSON.stringify(box)), "focus_changed", "conflict");
  const { elements, layout } = visibleElements(state, session.first.secureInput === "accessibility");
  const image = includeScreenshot ? extractScreenshot(state) : undefined;
  const target = { kind: "window", pid, window_id };
  const generation = digest(JSON.stringify([session.id, target, application, title, box, displays, layout]));
  const focus: Focus = Object.freeze({ locked: false, secureInput: false, sensitive: false,
    application, title, generation, displays });
  checkFocus(focus);
  sameWindow(session, await session.witness(signal));
  return { focus, target, box, elements, ...(image ? { image } : {}) };
}
export type Observation = Awaited<ReturnType<typeof observe>>;

export function validateAction(view: Observation, action: InputAction) {
  checkFocus(view.focus, action);
  if (action.kind === "drag") guard(false, "unsupported_action", "bad_request");
  if (action.kind === "click" || action.kind === "double_click" || action.kind === "right_click" || action.kind === "scroll") {
    guard(action.coordSpace !== "image", "unsupported_coord_space", "bad_request");
    const { x, y, width, height } = view.box;
    guard(Number.isSafeInteger(action.x) && Number.isSafeInteger(action.y) &&
      action.x >= Math.max(0, x) && action.y >= Math.max(0, y) &&
      action.x < x + width && action.y < y + height, "outside_window");
  }
}

/** Each branch issues exactly one native effect. Partial/unverifiable is not a receipt. */
export async function sendInput(session: CuaSession, view: Observation, action: InputAction, signal: AbortSignal) {
  validateAction(view, action);
  const { target, box } = view;
  const send = session.call;
  let reply: CuaRecord;
  switch (action.kind) {
    case "clipboard": {
      const copied = await send("clipboard_write", { text: action.text }, signal);
      guard(copied.supported === true && copied.written_type === "text" && Array.isArray(copied.types) &&
        !copied.error, "input_unconfirmed", "unavailable");
      return;
    }
    case "scroll":
      reply = await send("scroll", { target, direction: action.direction, amount: action.amount ?? 3, delivery_mode: "foreground" }, signal);
      break;
    case "click":
      reply = await send("click", { target, x: action.x - box.x, y: action.y - box.y,
        button: "left", count: 1, delivery_mode: "foreground" }, signal);
      break;
    case "double_click":
      reply = await send("click", { target, x: action.x - box.x, y: action.y - box.y,
        button: "left", count: 2, delivery_mode: "foreground" }, signal);
      break;
    case "right_click":
      reply = await send("click", { target, x: action.x - box.x, y: action.y - box.y,
        button: "right", count: 1, delivery_mode: "foreground" }, signal);
      break;
    case "drag":
      guard(false, "unsupported_action", "bad_request");
      return;
    case "hotkey": {
      const normalized = action.keys.map(k => k === "opt" ? "alt" : k === "return" ? "enter" : k === "esc" ? "escape" : k);
      reply = normalized.length === 1
        ? await send("press_key", { target, key: normalized[0] }, signal)
        : await send("hotkey", { target, keys: normalized }, signal);
      break;
    }
    case "type":
      reply = await send("type_text", { target, text: action.text }, signal);
      break;
    default: {
      const exhaustive: never = action;
      throw new Error("unsupported_action:" + String(exhaustive));
    }
  }
  guard(reply.effect === "confirmed" && (reply.committed == null || reply.committed === "committed") &&
    !reply.error, "input_unconfirmed", "unavailable");
}
