import { createHmac, timingSafeEqual } from "node:crypto";
import {
  isHex32, isIdentity, PRODUCT_MANIFEST as manifest, validPort,
  type Identity, type PrivateBootstrap,
} from "../../contracts/src/index.ts";

export function permittedOrigin(origin: string) {
  return origin === manifest.desktopOrigin || origin === manifest.windowsOrigin;
}
export function assertBootstrap(value: PrivateBootstrap) {
  if (!validPort(value.port)) throw new Error("forbidden_port");
  if (!isIdentity(value.identity) || !isHex32(value.sessionToken) || !isHex32(value.challengeSecret) ||
      value.sessionToken === value.challengeSecret) throw new Error("identity_mismatch");
}

/** HMAC over UTF-8, decimal numbers, LF separators, no trailing LF. No secret crosses HTTP. */
export function proof(boot: PrivateBootstrap, side: "request" | "response" | "parent", origin: string, challenge: string) {
  assertBootstrap(boot);
  if ((side === "parent" ? origin !== "pipe" : !permittedOrigin(origin)) || !isHex32(challenge)) throw new Error("bad_request");
  const id = boot.identity;
  const fields = [side, id.productId, id.instanceId, id.bootId, id.buildId, id.protocolVersion, boot.port, origin, challenge];
  const key = side === "request" ? boot.sessionToken : boot.challengeSecret;
  return createHmac("sha256", Buffer.from(key, "hex")).update(fields.join("\n")).digest("hex");
}
export function equalProof(actual: unknown, expected: string) {
  if (!isHex32(actual)) return false;
  return timingSafeEqual(Buffer.from(actual, "hex"), Buffer.from(expected, "hex"));
}

export function verifyReply(boot: PrivateBootstrap, origin: string, challenge: string, value: unknown): Identity {
  assertBootstrap(boot);
  if (!isIdentity(value) || value.instanceId !== boot.identity.instanceId || value.bootId !== boot.identity.bootId ||
      !("challenge" in value) || value.challenge !== challenge || !("proof" in value) ||
      !equalProof(value.proof, proof(boot, "response", origin, challenge))) throw new Error("identity_mismatch");
  const { productId, instanceId, bootId, buildId, protocolVersion } = value;
  return Object.freeze({ productId, instanceId, bootId, buildId, protocolVersion });
}
