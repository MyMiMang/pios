import type { FullAccessCover, FullAccessState, ToolCapabilities } from "@pios/contracts";
import { ConsoleApiError } from "./ipc-errors.ts";
import type { PermissionsTransport } from "./types.ts";

const COVERS: readonly FullAccessCover[] = [
  "builtinBrowser", "assistantDesktop", "hostControl", "toolApprovals", "computerApprovals", "orgApprovals",
];

/** Demo twin: same revision rules as the host; "unavailable" follows the demo's real engine readiness. */
export function createDemoPermissions(
  readCaps: () => ToolCapabilities | null,
): PermissionsTransport {
  let state: FullAccessState = {
    enabled: false, rev: 1, changedAt: null, covers: COVERS, stillAsks: ["outbound", "question"],
    guards: ["secure_input", "credentials", "app_isolation", "captcha_login"], unavailable: [],
  };

  function notReady(): readonly FullAccessCover[] {
    const caps = readCaps();
    const out: FullAccessCover[] = [];
    if (caps && !caps.builtinBrowser.available) out.push("builtinBrowser");
    if (caps && !caps.assistantDesktop.available) out.push("assistantDesktop");
    if (caps && !caps.hostControl.available) out.push("hostControl");
    return out;
  }
  const view = (): FullAccessState => ({ ...state, unavailable: state.enabled ? notReady() : [] });

  return {
    async get() { return view(); },
    async set(enabled, expectedRev) {
      if (expectedRev !== state.rev) throw new ConsoleApiError("conflict", "permissions");
      state = { ...state, enabled, rev: state.rev + 1, changedAt: Date.now() };
      return view();
    },
  };
}
