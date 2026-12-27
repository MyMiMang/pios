import { createHash, createHmac, randomBytes } from "node:crypto";
import { request, type IncomingMessage } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { isHex32, PRODUCT_MANIFEST as product, validPort, type PrivateBootstrap, type Run } from "../../packages/contracts/src/index.ts";
import type { HostGuardrailReason, HostInputLeaseGrant, HostWitness } from "../../packages/contracts/src/host-execution.ts";
import { hostPlatform, parseHostWitness } from "../../packages/platform/src/host-witness.ts";
import { assertBootstrap, equalProof } from "../../packages/platform/src/proof.ts";
import { withHostInputLease, quarantineHostInputLease } from "../../packages/tools/src/host-backend.ts";
import { UnconfirmedHostTeardown } from "../../packages/tools/src/host-cua.ts";
import { HostGuardrailError, sampleGuardedHost } from "../../packages/tools/src/host-guardrail.ts";

const path = "/v1/host-witness";
const budgetMs = 500, maxBytes = 32_768, yieldMs = 350, pollMs = 150;

export function hostWitnessProof(boot: PrivateBootstrap, side: "request" | "response", port: number,
  nonce: string, stamp: string, body: Buffer) {
  const i = boot.identity;
  const fields = [`witness-${side}`, i.productId, i.instanceId, i.bootId, i.buildId, i.protocolVersion,
    port, path, nonce, stamp, ...(side === "response" ? [200] : []), createHash("sha256").update(body).digest("hex")];
  return createHmac("sha256", Buffer.from(side === "request" ? boot.sessionToken : boot.challengeSecret, "hex"))
    .update(fields.join("\n")).digest("hex");
}

function single(reply: IncomingMessage, name: string) {
  const values = reply.headersDistinct[name];
  return values?.length === 1 ? values[0] : undefined;
}

export function createHostWitnessBridge(humanYieldThresholdMs = yieldMs) {
  if (!Number.isInteger(humanYieldThresholdMs) || humanYieldThresholdMs < yieldMs || humanYieldThresholdMs > 30_000)
    throw new Error("bad_request");
  let binding: Readonly<{ boot: PrivateBootstrap; port: number }> | undefined;
  const lifetime = new AbortController();
  const unavailable = () => new HostGuardrailError("witness_unavailable");
  function bind(boot: PrivateBootstrap, port: number): "bound" | "conflict" | "bad_request" | "unavailable" {
    if (!validPort(port) || port === boot.port) return "bad_request";
    if (binding) return "conflict";
    if (lifetime.signal.aborted) return "unavailable";
    assertBootstrap(boot);
    binding = { boot, port };
    return "bound";
  }
  function close() {
    binding = undefined;
    lifetime.abort(unavailable());
  }
  async function probe(run: AbortSignal) {
    run.throwIfAborted();
    if (!binding) throw unavailable();
    const { boot, port } = binding;
    const start = performance.now();
    const signal = AbortSignal.any([run, lifetime.signal, AbortSignal.timeout(budgetMs)]);
    const verifyLive = () => {
      signal.throwIfAborted();
      if (performance.now() - start >= budgetMs) throw unavailable();
    };
    const nonce = randomBytes(32).toString("hex"), now = Date.now(), stamp = String(now);
    if (!Number.isSafeInteger(now) || now < 0) throw unavailable();
    const body = Buffer.from(JSON.stringify({ humanYieldThresholdMs }));
    const headers = { Host: `${product.host}:${port}`, "Content-Type": "application/json", "Content-Length": body.length,
      Authorization: "Pios-HMAC " + hostWitnessProof(boot, "request", port, nonce, stamp, body),
      "X-Pios-Challenge": nonce, "X-Pios-Time": stamp, Connection: "close" };
    try {
      return await new Promise<ReturnType<typeof parseHostWitness>>((resolve, reject) => {
        const req = request({ host: product.host, port, method: "POST", path, agent: false, maxHeaderSize: 4096, signal, headers }, async reply => {
          try {
            const proof = single(reply, "x-pios-proof"), length = single(reply, "content-length");
            const size = Number(length);
            if (reply.statusCode !== 200 || single(reply, "content-type") !== "application/json" || !isHex32(proof) ||
              length !== String(size) || !Number.isInteger(size) || size < 1 || size > maxBytes ||
              reply.headers["transfer-encoding"] || reply.headers["content-encoding"]) throw unavailable();
            const chunks: Buffer[] = [];
            let total = 0;
            for await (const chunk of reply) {
              verifyLive();
              if (!Buffer.isBuffer(chunk) || (total += chunk.length) > size) throw unavailable();
              chunks.push(chunk);
            }
            const data = Buffer.concat(chunks, total);
            if (!reply.complete || total !== size || !equalProof(proof, hostWitnessProof(boot, "response", port, nonce, stamp, data)))
              throw unavailable();
            const snapshot = parseHostWitness(JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(data)), hostPlatform());
            verifyLive();
            resolve(snapshot);
          } catch (error) { reply.destroy(); reject(error); }
        });
        req.once("error", reject);
        req.end(body);
      });
    } catch {
      run.throwIfAborted();
      throw unavailable();
    }
  }
  return Object.freeze({ bind, probe, close, signal: lifetime.signal });
}

export class HostActionUnconfirmed extends HostGuardrailError {
  constructor(reason: HostGuardrailReason = "witness_unavailable") { super(reason); }
}
export type HostActionSink = (run: Run, callId: string, phase: "started" | "ended") => void;
export type HostApproval = Readonly<{ manual: boolean; id?: string; expiresAt?: number }>;

/** One prepared attempt and one dispatch. Keep the global lease until the driver has finished unwinding. */
export function createHostActionGuard(witness: HostWitness, lifetime?: AbortSignal) {
  const unknownRuns = new Set<Run["id"]>();
  async function prepare(run: Run, parent: AbortSignal, live: () => void, frames?: HostActionSink) {
    const signal = lifetime ? AbortSignal.any([parent, lifetime]) : parent;
    function check() {
      live();
      signal.throwIfAborted();
      if (unknownRuns.has(run.id)) throw new HostGuardrailError("witness_unavailable");
    }
    check();
    const platform = hostPlatform(), focus = await sampleGuardedHost(witness, platform, signal);
    check();
    let used = false;
    return async function execute<T>(approval: HostApproval | undefined, validate: () => void,
      dispatch: (active: AbortSignal, lease: HostInputLeaseGrant) => Promise<T>, refresh?: (signal: AbortSignal, lease: HostInputLeaseGrant) => Promise<void>) {
      if (used) throw new HostGuardrailError("witness_unavailable");
      used = true;
      function ready() {
        check();
        if (approval?.expiresAt !== undefined && Date.now() >= approval.expiresAt) throw new HostGuardrailError("witness_unavailable");
      }
      ready();
      if (approval?.manual) {
        const deadline = performance.now() + yieldMs;
        do { await delay(Math.max(1, Math.ceil(deadline - performance.now())), undefined, { signal }); ready(); }
        while (performance.now() < deadline);
      }
      ready();
      return withHostInputLease(run.id, async lease => {
        try { await refresh?.(signal, lease); }
        catch (error) {
          if (error instanceof UnconfirmedHostTeardown) quarantineHostInputLease(lease);
          throw error;
        }
        ready();
        await sampleGuardedHost(witness, platform, signal, focus);
        ready();
        validate();
        const monitorStop = new AbortController(), actionStop = new AbortController();
        const monitoring = AbortSignal.any([signal, monitorStop.signal]);
        const active = AbortSignal.any([signal, actionStop.signal, AbortSignal.timeout(28_000)]);
        const monitor = (async () => {
          try {
            for (;;) {
              await delay(pollMs, undefined, { signal: monitoring });
              check();
              await sampleGuardedHost(witness, platform, monitoring, focus);
            }
          } catch (error) { if (!monitoring.aborted) actionStop.abort(error); }
        })();
        const callId = randomBytes(16).toString("hex");
        try {
          frames?.(run, callId, "started");
          const result = await dispatch(active, lease);
          active.throwIfAborted();
          return result;
        } catch (error) {
          unknownRuns.add(run.id);
          if (error instanceof UnconfirmedHostTeardown) quarantineHostInputLease(lease);
          parent.throwIfAborted();
          const failure = active.aborted ? active.reason : error;
          throw new HostActionUnconfirmed(failure instanceof HostGuardrailError ? failure.reason : undefined);
        } finally {
          monitorStop.abort();
          frames?.(run, callId, "ended");
          await monitor;
        }
      });
    };
  }
  return Object.freeze({ prepare, finishRun: (runId: Run["id"]) => { unknownRuns.delete(runId); } });
}
export type HostActionGuard = ReturnType<typeof createHostActionGuard>;
