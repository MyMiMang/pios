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

export type ErrorCode = "unauthorized" | "origin_denied" | "bad_request" | "not_found" | "replay"
  | "denied" | "cursor_expired" | "stale_version" | "unavailable" | "identity_mismatch" | "forbidden_port"
  | "conflict" | "paused" | "circuit_open" | "busy" | "integrity_error"
  | "proxy_unavailable" | "provider_rejected" | "transport_failed" | "request_timeout" | "model_unavailable"
  | "integrity_mismatch" | "unsafe_archive" | "not_installed" | "unsupported_platform" | "login_required"
  | "quota_exhausted" | "rate_limited"
  | "confirmation_required" | "login_failed" | "probe_failed" | "cancelled";
export type IpcResult<T> = Readonly<{ ok: true; value: T } | { ok: false; code: ErrorCode }>;
