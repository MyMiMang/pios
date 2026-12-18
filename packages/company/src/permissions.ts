import type {
  ApprovalCard, FullAccessAsk, FullAccessCover, FullAccessGuard, FullAccessState, ToolPolicy,
} from "../../contracts/src/index.ts";
import { invalidatePolicyCards } from "./approvals.ts";
import {
  change, CompanyError, denyUnless, emit, find, input, json, now, num, one, optional, requireThat, type Ledger,
} from "./ledger.ts";
import { company } from "./records.ts";
import { toolsPolicy } from "./tools.ts";

export const FULL_ACCESS_COVERS: readonly FullAccessCover[] = Object.freeze([
  "builtinBrowser", "assistantDesktop", "hostControl",
  "toolApprovals", "computerApprovals", "orgApprovals",
]);
export const FULL_ACCESS_STILL_ASKS: readonly FullAccessAsk[] = Object.freeze(["outbound", "question"]);
export const FULL_ACCESS_GUARDS: readonly FullAccessGuard[] = Object.freeze([
  "secure_input", "credentials", "app_isolation", "captcha_login",
]);

type SwitchSnapshot = Readonly<{ builtinBrowser: boolean; assistantDesktop: boolean; hostControl: boolean }>;

function parseSnapshot(raw: string | null): SwitchSnapshot {
  requireThat(typeof raw === "string" && raw.length > 0, "Corrupted full access snapshot", "integrity_error");
  let parsed: unknown;
  try { parsed = JSON.parse(raw); }
  catch { throw new CompanyError("integrity_error", "Corrupted full access snapshot"); }
  requireThat(!!parsed && typeof parsed === "object" && !Array.isArray(parsed) &&
    Object.getPrototypeOf(parsed) === Object.prototype, "Corrupted full access snapshot", "integrity_error");
  const rec = parsed as Record<string, unknown>;
  const keys = Object.keys(rec).sort();
  requireThat(keys.length === 3 && keys[0] === "assistantDesktop" && keys[1] === "builtinBrowser" && keys[2] === "hostControl" &&
    typeof rec.builtinBrowser === "boolean" && typeof rec.assistantDesktop === "boolean" && typeof rec.hostControl === "boolean",
  "Corrupted full access snapshot", "integrity_error");
  return {
    builtinBrowser: rec.builtinBrowser, assistantDesktop: rec.assistantDesktop, hostControl: rec.hostControl,
  };
}

function readRow(l: Ledger) {
  const row = one(l, "SELECT * FROM full_access_state WHERE singleton=1");
  const enabledFlag = num(row, "enabled");
  requireThat(enabledFlag === 0 || enabledFlag === 1, "Invalid full access state", "integrity_error");
  const rev = num(row, "rev");
  requireThat(rev >= 1, "Invalid full access rev", "integrity_error");
  const changedAt = row.changed_at === null ? null : num(row, "changed_at");
  const snapshotJson = optional(row, "snapshot_json");
  return { enabled: enabledFlag === 1, rev, changedAt, snapshotJson };
}

/** Readable before company initialization so the owner console can render the default-off state. */
export function fullAccessState(l: Ledger): FullAccessState {
  const row = readRow(l);
  return Object.freeze({
    enabled: row.enabled,
    rev: row.rev,
    changedAt: row.changedAt,
    covers: FULL_ACCESS_COVERS,
    stillAsks: FULL_ACCESS_STILL_ASKS,
    guards: FULL_ACCESS_GUARDS,
    unavailable: Object.freeze([]),
  });
}

export function setFullAccess(l: Ledger, expectedRev: number, enabled: boolean): {
  state: FullAccessState; policy: ToolPolicy; invalidated: ApprovalCard[];
} {
  input(typeof enabled === "boolean" && Number.isSafeInteger(expectedRev) && expectedRev >= 1, "Invalid full access input");
  denyUnless(find(l, "SELECT id FROM company"), "Company not initialized");
  const before = readRow(l);
  requireThat(before.rev === expectedRev, "Full access changed");
  const at = now(l);
  const orgId = company(l).id;
  let invalidated: ApprovalCard[] = [];
  let policyChanged = false;

  if (!before.enabled && enabled) {
    const beforePolicy = toolsPolicy(l);
    const snapshot: SwitchSnapshot = {
      builtinBrowser: beforePolicy.builtinBrowser,
      assistantDesktop: beforePolicy.assistantDesktop,
      hostControl: beforePolicy.hostControl,
    };
    change(l, `UPDATE tool_policies SET builtin_browser=1,assistant_desktop=1,host_control=1,rev=rev+1
      WHERE singleton=1 AND rev=?`, beforePolicy.rev);
    invalidated = invalidatePolicyCards(l, "tools");
    change(l, "UPDATE full_access_state SET enabled=1,rev=rev+1,changed_at=?,snapshot_json=? WHERE singleton=1 AND rev=?",
      at, json(snapshot), expectedRev);
    policyChanged = true;
  } else if (before.enabled && enabled) {
    // Idempotent re-enable must preserve the original pre-enable snapshot and verify its integrity.
    parseSnapshot(before.snapshotJson);
    const beforePolicy = toolsPolicy(l);
    if (!beforePolicy.builtinBrowser || !beforePolicy.assistantDesktop || !beforePolicy.hostControl) {
      change(l, `UPDATE tool_policies SET builtin_browser=1,assistant_desktop=1,host_control=1,rev=rev+1
        WHERE singleton=1 AND rev=?`, beforePolicy.rev);
      invalidated = invalidatePolicyCards(l, "tools");
      policyChanged = true;
    }
    change(l, "UPDATE full_access_state SET enabled=1,rev=rev+1,changed_at=? WHERE singleton=1 AND rev=?",
      at, expectedRev);
  } else if (before.enabled && !enabled) {
    const snapshot = parseSnapshot(before.snapshotJson);
    const beforePolicy = toolsPolicy(l);
    change(l, `UPDATE tool_policies SET builtin_browser=?,assistant_desktop=?,host_control=?,rev=rev+1
      WHERE singleton=1 AND rev=?`,
    Number(snapshot.builtinBrowser), Number(snapshot.assistantDesktop), Number(snapshot.hostControl), beforePolicy.rev);
    invalidated = invalidatePolicyCards(l, "full_access");
    change(l, "UPDATE full_access_state SET enabled=0,rev=rev+1,changed_at=?,snapshot_json=NULL WHERE singleton=1 AND rev=?",
      at, expectedRev);
    policyChanged = true;
  } else {
    change(l, "UPDATE full_access_state SET enabled=0,rev=rev+1,changed_at=? WHERE singleton=1 AND rev=?",
      at, expectedRev);
  }

  const state = fullAccessState(l);
  const policy = toolsPolicy(l);
  emit(l, "company", orgId, state.rev, "permissions.full.changed",
    state.enabled ? "已开启完全权限" : "已关闭完全权限", null,
    { enabled: state.enabled, rev: state.rev, policyRev: policy.rev });
  if (policyChanged) {
    emit(l, "company", orgId, policy.rev, "tools.policy.changed", "工具设置已更新", null, { policyRev: policy.rev });
  }
  return { state, policy, invalidated };
}
