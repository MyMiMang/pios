import type { Run } from "../../packages/contracts/src/index.ts";
import type { Obj, ToolReply } from "../../packages/runtime/src/index.ts";
import { checkFocus, parseInput, summarizeScreen, type CuaDriver } from "../../packages/tools/src/host-cua.ts";
import { ToolError } from "../../packages/tools/src/core.ts";
import { adaptCuaDriverToBackend } from "../../packages/tools/src/host-backend.ts";
import { HostGuardrailError } from "../../packages/tools/src/host-guardrail.ts";
import { summarizeArgs } from "./chat-tools-format.ts";
import type { ChatApprovals } from "./chat-approvals.ts";
import { guardedHostApp, hostErrorGuide, type HostAppGuard } from "./host-app-tools.ts";
import { HostActionUnconfirmed, type HostApproval } from "./host-witness-bridge.ts";

export type GuardedHostCall = Readonly<{ name: "pi.host.screen" | "pi.host.input" | "pi.host.app"; args: Obj }>;
export type GuardedHostContext = Readonly<{
  run: Run; signal: AbortSignal; enabled(): boolean; assertLive(): void;
  approvals?: ChatApprovals; driver?: CuaDriver | undefined; hostGuard?: HostAppGuard | undefined;
  legacyHostFixture?: boolean; source?: "fast" | "agent";
  expectedGeneration?: string; authorize?: () => Promise<HostApproval | false>; begin?: () => void;
}>;

export async function executeGuardedHost({ name, args }: GuardedHostCall, ctx: GuardedHostContext): Promise<ToolReply> {
  const { run, signal, enabled, approvals, driver, hostGuard, source, expectedGeneration, authorize, begin } = ctx;
  const bounded = source === "fast", legacyHostFixture = ctx.legacyHostFixture && !source;
  const live = () => {
    signal.throwIfAborted(); ctx.assertLive();
    if (!enabled()) throw new HostGuardrailError("permission_missing");
  };
  if (source === "agent" && (!begin || (name !== "pi.host.screen" && args.action !== "list" && !authorize))) throw new HostGuardrailError("permission_missing");
  if (bounded && (args.action === "list" || args.action === "clipboard_read" || args.kind === "clipboard" ||
      (name === "pi.host.input" && !expectedGeneration))) throw new HostGuardrailError("disallowed_tool");

  const approve = async () => {
    if (authorize) return authorize();
    const approvalSignal = bounded ? AbortSignal.any([signal, AbortSignal.timeout(30_000)]) : signal;
    const details = summarizeArgs(name, args);
    if (!approvals) throw new HostGuardrailError("permission_missing");
    const receipt = await approvals.gate({ run, tool: name, ...details,
      signal: approvalSignal, forceConfirm: true });
    if (bounded && approvalSignal.aborted && !signal.aborted) return false as const;
    return receipt.approved && receipt.card && !receipt.auto ? { manual: true, expiresAt: receipt.card.expiresAt } : false as const;
  };
  if (!enabled()) return { value: { ok: false, denied: true, reason: "host_disabled" } };
  let release: (() => void) | undefined;
  try {
    live();
    if (name === "pi.host.app") {
      const refresh = bounded ? driver?.refresh?.bind(driver) : undefined;
      if (bounded) {
        if (!expectedGeneration || !refresh || !hostGuard) throw new HostGuardrailError("witness_unavailable");
        release = driver?.reserve?.();
        await refresh(signal, false);
      }
      const check = () => {
        if (bounded && driver?.inspect().generation !== expectedGeneration) throw new HostGuardrailError("focus_changed");
      };
      check();
      return await guardedHostApp(args, run, signal, enabled, live, hostGuard, approve, begin, check,
        refresh ? (active, lease) => refresh(active, true, lease) : undefined);
    }
    const execute = await hostGuard?.guard.prepare(run, signal, live, name === "pi.host.input" ? hostGuard.onFrame : undefined);
    if (!execute && !legacyHostFixture) throw new HostGuardrailError("witness_unavailable");
    if (!driver || driver.available?.() === false) throw new ToolError("unavailable", "host_unavailable");
    const backend = adaptCuaDriverToBackend(driver), action = name === "pi.host.input"
      ? parseInput(args, { allowScroll: source !== "agent", allowClipboard: source !== "fast" }) : undefined;
    release = driver.reserve?.();
    await driver.refresh?.(signal, false);
    const focus = driver.inspect();
    const validate = () => {
      if (!enabled()) throw new HostGuardrailError("permission_missing");
      const current = driver.inspect();
      checkFocus(current, action);
      if (current.generation !== focus.generation) throw new HostGuardrailError("focus_changed");
      if (action) driver.validate?.(action);
      if (expectedGeneration !== undefined && focus.generation !== expectedGeneration) throw new HostGuardrailError("focus_changed");
    };
    validate();
    const approval = action ? await approve() : undefined;
    if (approval === false) return { value: { ok: false, denied: true, reason: "owner_denied" } };
    const dispatch = async (signal: AbortSignal, lease?: Parameters<typeof backend.screen>[2]) => {
      begin?.();
      if (action) {
        const result = await backend.input(action, focus.generation, signal, lease);
        if (result?.confirmed !== true) throw new ToolError("unavailable", "input_unconfirmed");
        return { value: result };
      }
      const screen = await backend.screen(focus.generation, signal, lease);
      live();
      const view = summarizeScreen(driver.inspect(), screen);
      if (source === "agent") return { value: view };
      return { value: { application: focus.application, title: focus.title, display: screen.display, elements: screen.elements, ...(bounded ? { generation: focus.generation } : {}) } };
    };
    if (execute) return await execute(approval, validate, dispatch, (signal, lease) => driver.refresh?.(signal, true, lease) ?? Promise.resolve());
    await driver.refresh?.(signal, true);
    validate();
    return await dispatch(signal);
  } catch (error) {
    if (bounded && error instanceof HostActionUnconfirmed) return { value: { ok: false, outcome: "unknown", reason: error.reason } };
    signal.throwIfAborted();
    if (source === "agent") throw error;
    const reason = error instanceof ToolError ? error.message : "witness_unavailable";
    return { value: { ok: false, reason, ...hostErrorGuide(reason), ...(error instanceof HostActionUnconfirmed
      ? { outcome: "unknown", hint: "派司已停止，但无法确认电脑是否已收到动作。请先核对，不要重试。" } : { denied: true }) } };
  } finally { release?.(); }
}
