import { PRODUCT_MANIFEST as product, type RunId } from "../../contracts/src/index.ts";
import { approval, digest, driverCall, guard, spec, type Attempt, type Specification } from "./core.ts";
import { checkFocus, inputSchema, inputSummary, parseInput, summarizeScreen, type CuaDriver } from "./host-cua.ts";

export type DesktopIdentity = Readonly<{ name: string; vmName: string; wslName: string }>;
export type DesktopHandle = Readonly<{
  identity: DesktopIdentity; driver: CuaDriver;
  ready(signal: AbortSignal): Promise<void>; close(): Promise<void>;
}>;
export interface DesktopEngine {
  /** Return an owned handle at launch, not an arbitrary resource lookup by a supplied name. */
  create(identity: DesktopIdentity, signal: AbortSignal): DesktopHandle;
}

export function desktops(engine: DesktopEngine | undefined, capture: (runId: RunId, index: number) => void) {
  const owned = new Map<RunId, { handle: DesktopHandle; session: string; ready: boolean; closing?: Promise<void> }>();
  function requireEngine(a: Attempt) {
    a.check();
    guard(a.policy().assistantDesktop, "desktop_disabled");
    guard(engine, "desktop_unavailable", "unavailable");
    return engine;
  }
  function lookup(a: Attempt) {
    requireEngine(a);
    const record = owned.get(a.target.runId);
    guard(record && record.session === a.context.execSessionId && record.ready && !record.closing, "no_desktop", "conflict");
    return record.handle;
  }
  function close(runId: RunId) {
    const record = owned.get(runId);
    if (!record) return;
    record.ready = false;
    return record.closing ??= driverCall(undefined, () => record.handle.close(), 5000).then(() => { owned.delete(runId); });
  }
  const tools: Specification[] = [
    spec("desktop.start", "申请启动本次独立助理桌面。无引擎时不能使用本机代替。", {}, [], a => {
      const current = requireEngine(a);
      const { instanceId, execSessionId } = a.context;
      const identity = Object.freeze({
        name: product.desktopPrefix + digest(JSON.stringify([instanceId, execSessionId])).slice(0, 32),
        vmName: product.vmName, wslName: product.wslName,
      });
      const runId = a.target.runId;
      const validate = () => { requireEngine(a); guard(!owned.has(runId), "desktop_exists", "conflict"); };
      validate();
      return {
        authorization: approval("tool", "启动本次独立助理桌面", { resource: identity.name }),
        validate,
        async dispatch() {
          validate();
          const handle = current.create(identity, a.context.abortSignal);
          guard(handle.identity.name === identity.name && handle.identity.vmName === identity.vmName &&
            handle.identity.wslName === identity.wslName, "foreign_desktop");
          const record = { handle, session: execSessionId, ready: false };
          owned.set(runId, record);
          try {
            await driverCall(a.context.abortSignal, signal => handle.ready(signal));
            requireEngine(a);
            guard(handle.driver.version === "0.76.3" && owned.get(runId) === record, "wrong_desktop");
            record.ready = true;
            return { ready: true, name: identity.name };
          } catch (error) { await close(runId); throw error; }
        },
      };
    }),
    spec("desktop.screen", "读取本次助理桌面画面，不访问本机桌面。", {}, [], a => {
      const { driver } = lookup(a);
      return { authorization: "read", async dispatch() {
        const focus = driver.inspect();
        checkFocus(focus);
        const frame = await driverCall(a.context.abortSignal, signal => driver.screen(focus.generation, signal));
        guard(lookup(a).driver === driver && frame.generation === focus.generation, "desktop_changed");
        const view = summarizeScreen(driver.inspect(), frame);
        capture(a.target.runId, view.index);
        return view;
      } };
    }),
    spec("desktop.input", "确认后向本次助理桌面执行单个动作，不回落本机。", inputSchema, ["kind"], (a, args) => {
      const { driver, identity } = lookup(a);
      const input = parseInput(args), focus = structuredClone(driver.inspect());
      checkFocus(focus, input);
      const stamp = digest(JSON.stringify(focus));
      const validate = () => {
        const now = lookup(a).driver.inspect();
        checkFocus(now, input);
        guard(driver === lookup(a).driver && digest(JSON.stringify(now)) === stamp, "desktop_changed", "conflict");
      };
      return {
        authorization: approval("computer", "助理桌面：" + inputSummary(input), { name: identity.name, focus: stamp }),
        validate,
        async dispatch() {
          validate();
          const result = await driverCall(a.context.abortSignal, signal => driver.input(input, focus.generation, signal));
          guard(lookup(a).driver === driver && result?.confirmed === true, "desktop_unconfirmed", "unavailable");
          return { confirmed: true };
        },
      };
    }),
    spec("desktop.stop", "关闭本次尝试登记的助理桌面。", {}, [], a => {
      const handle = lookup(a);
      const validate = () => guard(lookup(a) === handle, "desktop_changed", "conflict");
      return { authorization: approval("tool", "关闭本次独立助理桌面", { name: handle.identity.name }), validate,
        async dispatch() { validate(); await close(a.target.runId); return { closed: true }; } };
    }),
  ];
  return { tools, close, has: (id: RunId) => owned.has(id) };
}
