import type { Focus, HostAuditRecord, HostExecutionBackend, HostInputLeaseGrant, HostPlatform, HostWitness, InputAction } from "../../contracts/src/host-execution.ts";
import { miniSkydiveRelease } from "../../platform/src/miniskydive-install.ts";
import { MiniSkydiveStopError, type MiniSkydiveCommand, type MiniSkydiveFrame, type MiniSkydiveMcpClient } from "../../platform/src/miniskydive-mcp.ts";
import { guard, ToolError } from "./core.ts";
import { assertHostInputLease, quarantineHostInputLease, runUnderHostInputLease, withHostInputLease } from "./host-backend.ts";
import { checkHostWitness, checkMiniSkydiveAction, HostGuardrailError, hostAuditOperation, hostAuditRecord,
  sampleGuardedHost, type GuardedFocus } from "./host-guardrail.ts";

type Displays = Focus["displays"];
type Outcome = MiniSkydiveFrame | { confirmed: true };
export interface MiniSkydiveAdapter {
  /** Trusted caller supplies a previously approved foreground, not user/model-provided IDs. */
  perform(tool: unknown, args: unknown, expected: GuardedFocus, signal: AbortSignal): Promise<Outcome>;
  // Internal, non-model seam. The outer guarded executor retains ownership of the supplied lease.
  performUnderLease(tool: unknown, args: unknown, expected: GuardedFocus, signal: AbortSignal, lease: HostInputLeaseGrant): Promise<Outcome>;
  backend: HostExecutionBackend;
}

/** External pre/post sampling is not atomic OS enforcement. Do not wire into production until
 * a trusted native witness and an executable artifact have independently passed verification. */
export function createMiniSkydiveAdapter(options: Readonly<{
  platform: HostPlatform; witness: HostWitness; client: MiniSkydiveMcpClient; displays: () => Displays;
  allowedApps?: readonly string[]; audit(record: HostAuditRecord): void; yieldThresholdMs?: number;
}>): MiniSkydiveAdapter {
  const { platform, witness, client, audit, displays, yieldThresholdMs = 350 } = options;
  const allowedApps = new Set((options.allowedApps ?? []).map(app => checkMiniSkydiveAction("open_app", { app }).args.app));
  guard(Number.isSafeInteger(yieldThresholdMs) && yieldThresholdMs >= 350 && yieldThresholdMs <= 30_000,
    "invalid_yield_threshold", "bad_request");
  let cached: GuardedFocus | undefined, index = 0, displayBinding = "";
  const evidence = (signal: AbortSignal, expected?: GuardedFocus) => sampleGuardedHost(witness, platform, signal, expected, yieldThresholdMs);
  const current = () => {
    const available = structuredClone(displays());
    // The pinned upstream targets the primary fullscreen frame, not an arbitrary display id.
    const first = available[0];
    guard(available.length === 1 && first && first.id && Number.isSafeInteger(first.width) && first.width > 0 &&
      Number.isSafeInteger(first.height) && first.height > 0 && first.scale === 1, "witness_unavailable", "unavailable");
    return { layout: available, display: first, binding: JSON.stringify(available) };
  };
  function currentExpected(generation: string) {
    if (!cached) throw new HostGuardrailError("witness_unavailable");
    if (cached.focusGeneration !== generation || current().binding !== displayBinding) throw new HostGuardrailError("focus_changed");
    return cached;
  }

  async function run(tool: unknown, args: unknown, approved: () => GuardedFocus, signal: AbortSignal,
    lease?: HostInputLeaseGrant): Promise<Outcome> {
    const started = Date.now(), operation = hostAuditOperation(tool);
    let outcome: HostAuditRecord["outcome"] = "denied", reason: HostAuditRecord["reason"] = null;
    let actions: MiniSkydiveCommand[] = [];
    try {
      const parsed = checkMiniSkydiveAction(tool, args);
      if (parsed.tool === "open_app" && !allowedApps.has(parsed.args.app)) throw new HostGuardrailError("disallowed_tool");
      const expected = Object.freeze({ ...approved() });
      if (parsed.tool === "batch_actions") actions = parsed.args.actions as MiniSkydiveCommand[];
      async function act(grant: HostInputLeaseGrant) {
        assertHostInputLease(grant);
        const initial = await evidence(signal, expected), screen = current();
        const check = async (cancel: AbortSignal = signal) => {
          assertHostInputLease(grant);
          await evidence(cancel, initial);
          assertHostInputLease(grant);
          if (current().binding !== screen.binding) throw new HostGuardrailError("focus_changed");
          cancel.throwIfAborted();
        };
        async function monitored<T>(dispatch: (cancel: AbortSignal) => Promise<T>) {
          await check();
          const stop = new AbortController();
          const cancel = AbortSignal.any([signal, stop.signal]);
          let detected: unknown;
          // Poll only while an RPC is in flight. Cancel transport and keep the lease until process teardown.
          const poll = async (): Promise<void> => {
            try {
              await check(cancel);
              if (!cancel.aborted) timer = setTimeout(() => { sampling = poll(); }, 75);
            } catch (error) { if (!cancel.aborted) { detected = error; stop.abort(); } }
          };
          let sampling: Promise<void> | undefined;
          let timer = setTimeout(() => { sampling = poll(); }, 75);
          try {
            return await dispatch(cancel);
          } finally {
            clearTimeout(timer);
            stop.abort();
            await sampling;
            if (detected) throw detected;
          }
        }
        try {
          const result = await client.use(signal, async invoke => {
            let result: Outcome = { confirmed: true };
            if (parsed.tool === "batch_actions") {
              for (const action of actions) {
                if (action.verb === "click" || action.verb === "scroll") {
                  const frame = await monitored(cancel => invoke("screenshot", {}, cancel));
                  await check();
                  guard("width" in frame && frame.width === screen.display.width && frame.height === screen.display.height &&
                    action.x < frame.width && action.y < frame.height, "coordinate_unavailable", "denied");
                }
                result = await monitored(cancel => {
                  outcome = "unknown";
                  return invoke("batch_actions", { actions: [action] }, cancel);
                });
                await check();
              }
            } else {
              result = await monitored(cancel => {
                outcome = "unknown";
                return invoke(parsed.tool, parsed.args, cancel);
              });
              await check();
            }
            return result;
          });
          await check();
          return result;
        } catch (error) {
          if (error instanceof MiniSkydiveStopError) quarantineHostInputLease(grant);
          throw error;
        }
      }
      const dispatch = (grant: HostInputLeaseGrant) => runUnderHostInputLease(grant, () => act(grant));
      const result = await (lease ? dispatch(lease) : withHostInputLease("miniskydive", dispatch));
      outcome = "confirmed";
      return result;
    } catch (error) {
      if (error instanceof HostGuardrailError) { reason = error.reason; throw error; }
      if (error instanceof ToolError && error.message === "lease_busy") {
        reason = "lease_busy";
        throw new HostGuardrailError(reason);
      }
      // Never let upstream MCP stderr, error bodies or echoed typed text reach the caller.
      throw new ToolError("unavailable", "miniskydive_unconfirmed");
    } finally { audit(hostAuditRecord(operation, started, actions, outcome, reason)); }
  }

  function command(action: InputAction): MiniSkydiveCommand {
    switch (action.kind) {
      case "click": case "scroll": {
        const { display } = current();
        if (action.display !== display.id || action.x >= display.width || action.y >= display.height)
          throw new HostGuardrailError("disallowed_tool");
        const { kind: verb, x, y } = action;
        if (verb === "click") return { verb, x, y };
        const { direction, amount } = action;
        return { verb, x, y, dx: direction === "left" ? -amount : direction === "right" ? amount : 0,
          dy: direction === "up" ? -amount : direction === "down" ? amount : 0 };
      }
      case "type": return { verb: "type", text: action.text };
      case "hotkey": return { verb: "hotkey", keys: action.keys.map(key => key === "escape" ? "esc" : key) };
      default: throw new HostGuardrailError("disallowed_tool");
    }
  }
  const backend = Object.freeze<HostExecutionBackend>({
    id: "miniskydive", kind: "miniskydive", version: miniSkydiveRelease().commit, supportedPlatforms: Object.freeze([platform]),
    async refresh(signal, recheck) {
      const expected = recheck ? cached : undefined;
      if (recheck && !expected) throw new HostGuardrailError("witness_unavailable");
      const layout = current().binding;
      if (recheck && layout !== displayBinding) throw new HostGuardrailError("focus_changed");
      cached = await evidence(signal, expected);
      displayBinding = layout;
    },
    inspect() {
      const snapshot = witness.inspect?.();
      if (!snapshot || !cached) throw new HostGuardrailError("witness_unavailable");
      const checked = checkHostWitness(snapshot, currentExpected(cached.focusGeneration), yieldThresholdMs);
      return { locked: false, secureInput: false, sensitive: false, application: checked.frontmostApp,
        title: checked.frontmostTitle, generation: checked.focusGeneration, displays: current().layout };
    },
    validate(action) { checkMiniSkydiveAction("batch_actions", { actions: [command(action)] }); },
    async screen(generation, signal, lease) {
      const { display } = current();
      await run("screenshot", {}, () => currentExpected(generation), signal, lease);
      // The existing Screen contract carries accessibility metadata, not image bytes. Use perform for JPEG.
      return { generation, index: ++index, display: display.id, elements: [] };
    },
    async input(action, generation, signal, lease) {
      await run("batch_actions", { actions: [command(action)] }, () => currentExpected(generation), signal, lease);
      return { confirmed: true };
    },
  });
  return Object.freeze<MiniSkydiveAdapter>({ backend, perform: (tool, args, expected, signal) => run(tool, args, () => expected, signal),
    performUnderLease: (tool, args, expected, signal, lease) => run(tool, args, () => expected, signal, lease) });
}
