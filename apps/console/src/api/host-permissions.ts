import type { FullAccessState } from "@pios/contracts";
import type { CallBusinessFn } from "./host-tools-admin.ts";
import { ConsoleApiError } from "./ipc-errors.ts";
import { ASK_TEXT, COVER_TEXT, GUARD_TEXT } from "./permissions-format.ts";
import type { PermissionsTransport } from "./types.ts";

// A broken bridge can leave invoke pending even past the shell's normal deadline.
// Timing out only stops waiting; it cannot cancel a write or prove that it failed.
async function confirmed(reply: Promise<FullAccessState>): Promise<FullAccessState> {
  let timer: ReturnType<typeof globalThis.setTimeout> | undefined;
  try {
    const value = await Promise.race([
      reply,
      new Promise<never>((_, reject) => {
        timer = globalThis.setTimeout(() => reject(new ConsoleApiError("request_timeout", "permissions")), 15_000);
      }),
    ]);
    if (!value || typeof value.enabled !== "boolean" || !Number.isSafeInteger(value.rev) || value.rev < 0
      || !matches(value.covers, COVER_TEXT) || !matches(value.stillAsks, ASK_TEXT)
      || !matches(value.guards, GUARD_TEXT) || !matches(value.unavailable, COVER_TEXT, false)) {
      throw new ConsoleApiError("identity_mismatch", "permissions");
    }
    return value;
  } finally {
    globalThis.clearTimeout(timer);
  }
}

function matches(items: readonly string[], labels: object, complete = true): boolean {
  return Array.isArray(items) && items.every(item => typeof item === "string" && Object.hasOwn(labels, item))
    && (!complete || new Set(items).size === Object.keys(labels).length);
}

export function createHostPermissions(callBusiness: CallBusinessFn): PermissionsTransport {
  return {
    get: () => confirmed(callBusiness({ kind: "permissions.full.get" }, "permissions")),
    set: (enabled, expectedRev) =>
      confirmed(callBusiness({ kind: "permissions.full.set", enabled, expectedRev }, "permissions")),
  };
}
