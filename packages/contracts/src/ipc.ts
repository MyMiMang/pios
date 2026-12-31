import { PRODUCT_MANIFEST as manifest } from "./product.ts";

export type Identity = Readonly<{
  productId: string; instanceId: string; bootId: string; buildId: string; protocolVersion: number;
}>;
export type Challenge = Readonly<{ challenge: string }>;
export type HandshakeReply = Identity & Challenge & Readonly<{ proof: string }>;
export type PrivateBootstrap = Readonly<{
  identity: Identity; port: number; sessionToken: string; challengeSecret: string;
}>;
export type ParentFrame = Readonly<{ bootstrap: PrivateBootstrap; parentProof: string }>;
export const isHex32 = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
export function isIdentity(value: unknown): value is Identity {
  if (!value || typeof value !== "object") return false;
  const row = value as Record<string, unknown>;
  return row.productId === manifest.productId && row.buildId === manifest.buildId &&
    row.protocolVersion === manifest.protocolVersion && isHex32(row.instanceId) && isHex32(row.bootId);
}

export type ErrorCode = "ipc_busy" | "ipc_restarting" | "ipc_timeout"
  | "unauthorized" | "origin_denied" | "bad_request" | "not_found" | "replay"
  | "denied" | "cursor_expired" | "stale_version" | "unavailable" | "identity_mismatch" | "forbidden_port"
  | "conflict" | "paused" | "circuit_open" | "busy" | "integrity_error"
  | "proxy_unavailable" | "provider_rejected" | "transport_failed" | "request_timeout" | "model_unavailable" | "route_unavailable"
  | "integrity_mismatch" | "unsafe_archive" | "not_installed" | "unsupported_platform" | "login_required"
  | "quota_exhausted" | "rate_limited"
  | "confirmation_required" | "login_failed" | "probe_failed" | "cancelled";
export type IpcErrorReason = "task_already_passed" | "task_already_cancelled" | "task_superseded"
  | "task_already_running" | "task_already_queued" | "task_in_review"
  | "mission_completed" | "mission_cancelled" | "mission_paused" | "incident_already_resolved"
  | "approval_already_settled" | "approval_expired" | "approval_task_passed" | "approval_task_cancelled"
  | "approval_mission_ended" | "approval_run_ended" | "approval_action_ended" | "approval_binding_changed" | "approval_policy_changed"
  | "owner_reconciliation_required" | "role_inactive" | "department_inactive";
export type IpcResult<T> = Readonly<{ ok: true; value: T } | { ok: false; code: ErrorCode; retryAfterMs?: number; reason?: IpcErrorReason; detail?: string }>;
