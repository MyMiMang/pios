import { DesktopError, type DesktopGuestClient, type DesktopGuestRecord, type DesktopGuestTool,
  type DesktopLifecycle } from "../../platform/src/index.ts";
import { digest, guard, integer, object, string, ToolError } from "./core.ts";
import type { DesktopEngine, DesktopHandle, DesktopIdentity } from "./desktop.ts";
import { checkFocus, protectedText, type CuaDriver, type Focus, type InputAction, type Screen } from "./host-cua.ts";

const blocked: Focus = Object.freeze({
  locked: true, sensitive: true, secureInput: true,
  generation: "", displays: Object.freeze([]), application: "", title: "",
});
const freshWindowMs = 5000;

type Lease = { launch: string; identity: DesktopIdentity; closed: boolean; booting: boolean };
type Observation = {
  launch: string; focus: Focus; display: string;
  elements: Screen["elements"]; captureId: string | undefined; captureUsed: boolean; sampled: number;
};

function checkProtectedFlags(row: DesktopGuestRecord) {
  guard(!row.locked && !row.is_locked && !row.screen_locked && !row.sensitive && !row.secure_input &&
    !row.secureInput && !row.is_password && !row.isPassword && !row.secure_text_entry, "protected_screen");
}

function parseDesktopState(raw: DesktopGuestRecord, launch: string): Observation {
  checkProtectedFlags(raw);
  const displayId = raw.display === undefined || raw.display === null ? "primary" : string(raw.display, 80);
  guard(/^[\w-]{1,80}$/.test(displayId), "unknown_display");
  const width = integer(raw.screen_width, 1, 131072);
  const height = integer(raw.screen_height, 1, 131072);
  const scaleRaw = raw.scale_factor ?? raw.frame_scale ?? 1;
  guard(typeof scaleRaw === "number" && Number.isFinite(scaleRaw) && scaleRaw > 0 && scaleRaw <= 10, "unknown_display");
  const captureId = raw.capture_id === undefined || raw.capture_id === null ? undefined : string(raw.capture_id, 256);
  guard(Array.isArray(raw.windows) && raw.windows.length <= 4096, "window_unavailable", "unavailable");

  const elements: { role: string; label: string }[] = [];
  const layout: unknown[] = [];
  let top: { appName: string; title: string; active: boolean; z: number } | undefined;

  for (const row of raw.windows) {
    guard(object(row), "window_unavailable", "unavailable");
    checkProtectedFlags(row);
    if (row.is_on_screen === false || row.visible === false || row.minimized === true) continue;
    const appName = row.app_name === undefined || row.app_name === null ? "" : string(row.app_name, 512, true);
    const title = row.title === undefined || row.title === null ? "" : string(row.title, 4096, true);
    guard(!protectedText.test((appName + " " + title).normalize("NFKC")), "protected_screen");
    const z = typeof row.z_index === "number" && Number.isFinite(row.z_index) ? row.z_index : -1;
    const active = row.active === true;
    layout.push([row.pid ?? null, row.window_id ?? null, appName, title, z, row.bounds ?? null]);
    if (elements.length < 256) {
      const label = (appName && title ? appName + ": " + title : appName || title).slice(0, 512);
      elements.push({ role: "window", label });
    }
    if (!top || (active && !top.active) || (active === top.active && z >= top.z)) {
      top = { appName, title, active, z };
    }
  }

  const application = top?.appName.trim() || "Desktop";
  const title = top?.title ?? "";
  const displays = Object.freeze([Object.freeze({ id: displayId, width, height, scale: scaleRaw })]);
  // Omit one-shot capture_id from generation so approval rechecks pass while layout is unchanged.
  const generation = digest(JSON.stringify([launch, displayId, width, height, scaleRaw, layout]));
  const focus: Focus = Object.freeze({
    locked: false, sensitive: false, secureInput: false, application, title, generation, displays,
  });
  checkFocus(focus);
  return { launch, focus, display: displayId, elements, captureId, captureUsed: false, sampled: performance.now() };
}

function mapGuestError(error: unknown, reason: string): never {
  if (error instanceof ToolError) throw error;
  if (error instanceof DesktopError) {
    if (error.code === "cancelled") throw new ToolError("paused", "driver_aborted");
    throw new ToolError(error.code, reason);
  }
  throw new ToolError("unavailable", reason);
}

/** Single-lease desktop engine bound to the managed container lifecycle and takeover gate. */
export function createManagedDesktopEngine(lifecycle: DesktopLifecycle): DesktopEngine {
  let lease: Lease | undefined;

  return {
    managed: true,
    available: () => lifecycle.guest.isAvailable() || Boolean(lifecycle.guest.canAutoStart?.()),
    busy: () => !!(lease && !lease.closed && (lease.booting || lease.launch === lifecycle.guest.current()?.launch)),
    create(identity: DesktopIdentity, signal: AbortSignal): DesktopHandle {
      signal.throwIfAborted();
      const live = lifecycle.guest.current();
      const alreadyLive = Boolean(live && !live.client.closed);
      if (alreadyLive) {
        guard(!lifecycle.guest.isTakenOver(), "desktop_taken_over", "conflict");
      } else {
        guard(lifecycle.guest.canAutoStart?.(), "desktop_unavailable", "unavailable");
      }
      if (lease && !lease.closed) {
        if (lease.booting || (live && lease.launch === live.launch)) throw new ToolError("conflict", "desktop_busy");
        lease.closed = true;
        lease = undefined;
      }
      const mine: Lease = { launch: live?.launch ?? "", identity, closed: false, booting: !alreadyLive };
      lease = mine;

      let cached: Observation | undefined;
      let shotIndex = 0;

      function currentLive(): Readonly<{ launch: string; client: DesktopGuestClient }> {
        guard(!mine.closed && lease === mine, "desktop_changed", "conflict");
        const now = lifecycle.guest.current();
        guard(now && now.launch === mine.launch && !now.client.closed, "desktop_unavailable", "unavailable");
        guard(!lifecycle.guest.isTakenOver(), "desktop_taken_over", "conflict");
        return now;
      }

      function inspect(): Focus {
        if (mine.closed || lease !== mine || !cached || cached.launch !== mine.launch) return blocked;
        const now = lifecycle.guest.current();
        if (!now || now.launch !== mine.launch || now.client.closed || lifecycle.guest.isTakenOver()) return blocked;
        if (performance.now() - cached.sampled > freshWindowMs) return blocked;
        return cached.focus;
      }

      async function invoke(client: DesktopGuestClient, tool: DesktopGuestTool, args: DesktopGuestRecord,
        signal: AbortSignal, reason: string) {
        try { return await client.call(tool, args, signal); }
        catch (error) { cached = undefined; mapGuestError(error, reason); }
      }

      async function observe(signal: AbortSignal, expected?: string): Promise<Observation> {
        signal.throwIfAborted();
        const now = currentLive();
        const raw = await invoke(now.client, "get_desktop_state", {}, signal, "desktop_unavailable");
        signal.throwIfAborted();
        currentLive();
        let next: Observation;
        try { next = parseDesktopState(raw, mine.launch); }
        catch (error) { cached = undefined; throw error; }
        if (expected !== undefined && next.focus.generation !== expected) {
          cached = undefined;
          throw new ToolError("conflict", "desktop_changed");
        }
        cached = next;
        return next;
      }

      function validate(action: InputAction) {
        guard(action.kind !== "clipboard", "clipboard_unsupported", "bad_request");
        guard(action.kind !== "drag", "unsupported_action", "bad_request");
        if (action.kind === "click" || action.kind === "double_click" || action.kind === "right_click" || action.kind === "scroll") {
          guard(action.coordSpace !== "image", "unsupported_coord_space", "bad_request");
        }
        guard(!lifecycle.guest.isTakenOver(), "desktop_taken_over", "conflict");
        guard(cached && inspect() === cached.focus, "desktop_changed", "conflict");
        checkFocus(cached.focus, action);
      }

      const driver: CuaDriver = Object.freeze({
        version: "0.76.3" as const,
        available: () => !mine.closed && lease === mine && lifecycle.guest.current()?.launch === mine.launch &&
          !lifecycle.guest.isTakenOver(),
        reserve() {
          currentLive();
          return () => {};
        },
        inspect,
        validate,
        async refresh(signal: AbortSignal, recheck: boolean) {
          const expected = recheck ? cached?.focus.generation : undefined;
          if (recheck) guard(expected && cached?.launch === mine.launch, "desktop_changed", "conflict");
          await observe(signal, expected);
        },
        async screen(expectedGeneration: string, signal: AbortSignal): Promise<Screen> {
          const view = await observe(signal, expectedGeneration);
          return { generation: view.focus.generation, display: view.display, index: ++shotIndex, elements: view.elements };
        },
        async input(action: InputAction, expectedGeneration: string, signal: AbortSignal): Promise<{ confirmed: true }> {
          validate(action);
          guard(cached?.focus.generation === expectedGeneration, "desktop_changed", "conflict");
          const endInput = lifecycle.guest.beginInput(mine.launch);
          if (!endInput) {
            cached = undefined;
            const takenOver = lifecycle.guest.isTakenOver();
            throw new ToolError(takenOver ? "conflict" : "unavailable", takenOver ? "desktop_taken_over" : "desktop_unavailable");
          }
          try {
            signal.throwIfAborted();
            const now = currentLive();
            let view = cached;
            const isClickKind = action.kind === "click" || action.kind === "double_click" || action.kind === "right_click";
            if (!view || view.launch !== mine.launch || view.focus.generation !== expectedGeneration ||
              (isClickKind && view.captureUsed)) {
              view = await observe(signal, expectedGeneration);
            }
            checkFocus(view.focus, action);
            let tool: DesktopGuestTool;
            let params: DesktopGuestRecord;
            switch (action.kind) {
              case "click":
              case "double_click":
              case "right_click": {
                const captureId = view.captureId;
                view.captureUsed = true;
                tool = "click";
                params = {
                  scope: "desktop",
                  x: action.x,
                  y: action.y,
                  button: action.kind === "right_click" ? "right" : "left",
                  count: action.kind === "double_click" ? 2 : 1,
                  ...(captureId ? { capture_id: captureId } : {}),
                };
                break;
              }
              case "type":
                tool = "type_text";
                params = { scope: "desktop", text: action.text };
                break;
              case "hotkey": {
                const rawKey = action.keys.at(-1);
                guard(rawKey, "invalid_keys", "bad_request");
                const key = rawKey === "return" ? "enter" : rawKey === "esc" ? "escape" : rawKey;
                const modifiers = action.keys.slice(0, -1).map(m => m === "cmd" ? "super" : m === "opt" ? "alt" : m);
                tool = "press_key";
                params = { scope: "desktop", key, ...(modifiers.length ? { modifiers } : {}) };
                break;
              }
              case "scroll":
                tool = "scroll";
                params = {
                  scope: "desktop", direction: action.direction, amount: action.amount, x: action.x, y: action.y,
                };
                break;
              case "drag":
                guard(false, "unsupported_action", "bad_request");
                return { confirmed: true as const };
              case "clipboard":
                guard(false, "clipboard_unsupported", "bad_request");
                return { confirmed: true as const };
              default: {
                const unused: never = action;
                void unused;
                throw new ToolError("bad_request", "unsupported_action");
              }
            }
            const reply = await invoke(now.client, tool, params, signal, "desktop_unconfirmed");
            guard(!reply.error, "desktop_unconfirmed", "unavailable");
            // Linux X11 desktop scope returns JSON-RPC 200 and !isError (effect: "unverifiable"); do not forge extra fields.
            cached = undefined;
            return { confirmed: true as const };
          } finally {
            endInput();
          }
        },
      });

      return Object.freeze({
        identity,
        driver,
        async ready(readySignal: AbortSignal) {
          try {
            readySignal.throwIfAborted();
            guard(!mine.closed && lease === mine, "desktop_changed", "conflict");
            if (mine.booting) {
              const ensure = lifecycle.guest.ensureRunning;
              guard(ensure, "desktop_unavailable", "unavailable");
              let started: Readonly<{ launch: string; client: DesktopGuestClient }>;
              try { started = await ensure(readySignal); }
              catch (error) { mapGuestError(error, "desktop_unavailable"); }
              guard(!mine.closed && lease === mine, "desktop_changed", "conflict");
              mine.launch = started.launch;
              mine.booting = false;
            }
            const now = currentLive();
            try { await now.client.ready(readySignal); }
            catch (error) { mapGuestError(error, "desktop_unavailable"); }
            await observe(readySignal);
            currentLive();
          } catch (error) {
            mine.booting = false;
            mine.closed = true;
            cached = undefined;
            if (lease === mine) lease = undefined;
            throw error;
          }
        },
        async close() {
          // Only release the specialist lease; never stop or modify the shared container.
          mine.booting = false;
          mine.closed = true;
          cached = undefined;
          if (lease === mine) lease = undefined;
        },
      });
    },
  };
}
