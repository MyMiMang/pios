import { startReleaseProbeSidecar } from "./release-probe.ts";
import { startHost } from "./host.ts";
import { isHex32, isValidUpdateTxId, PRODUCT_MANIFEST as product, type ParentFrame } from "../../packages/contracts/src/index.ts";
import { type Fixture } from "../../packages/platform/src/index.ts";
import { proof } from "../../packages/platform/src/proof.ts";

function bootFailure(error: unknown) {
  if (!(error instanceof Error)) return;
  if (/Writer unavailable|Lock instance mismatch/.test(error.message)) return "busy";
  if (/Unverified owner or ACL|Unsafe owner or permissions|Refusing to adopt existing data|Protected path|Link denied|Noncanonical path|Unsafe path component|Invalid path|Product path denied/.test(error.message)) return "denied";
}

/** The parent keeps stdin open for the whole session. Nothing is printed on an interactive launch. */
export async function runSidecar(fixture?: Fixture) {
  if (process.stdin.isTTY || process.stdout.isTTY) throw new Error("Private pipe required");
  const prefix = product.productId + ":" + product.protocolVersion + ":";
  const deadline = setTimeout(() => process.stdin.destroy(), 5_000);
  let session: Pick<Awaited<ReturnType<typeof startHost>>, "bootstrap" | "close"> | undefined;
  let received = "";
  let stopping = false, sent = false;
  const broken = () => process.stdin.destroy();
  const stop = () => { stopping = true; process.stdin.destroy(); };
  process.stdout.once("error", broken);
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
  try {
    for await (const bytes of process.stdin) {
      if (session) throw new Error("Unexpected parent frame");
      received += String(bytes);
      if (received.length > prefix.length + 65) throw new Error("Oversized parent frame");
      if (!received.includes("\n")) continue;
      const nonce = received.slice(prefix.length, -1);
      if (!received.startsWith(prefix) || !received.endsWith("\n") || !isHex32(nonce)) throw new Error("Wrong parent frame");
      clearTimeout(deadline);
      const txId = process.env.PIOS_RELEASE_TRIAL_TX;
      if (txId !== undefined && !isValidUpdateTxId(txId)) throw Error("Invalid trial transaction");
      session = txId ? await startReleaseProbeSidecar(txId, fixture, stop) :
        await startHost(fixture, undefined, undefined, undefined, undefined, undefined, undefined, { nativeWitness: true, requestExit: stop });
      const frame: ParentFrame = {
        bootstrap: session.bootstrap, parentProof: proof(session.bootstrap, "parent", "pipe", nonce),
      };
      process.stdout.write(JSON.stringify(frame) + "\n");
      sent = true;
    }
    if (!session) throw new Error("Missing parent frame");
  } catch (error) {
    const bootError = !sent && bootFailure(error);
    if (bootError) {
      process.stdout.write(JSON.stringify({ bootError }) + "\n");
      process.exitCode = 1;
      return;
    }
    if (!(stopping && session && (error as NodeJS.ErrnoException | null)?.code === "ERR_STREAM_PREMATURE_CLOSE")) {
      throw error;
    }
  } finally {
    process.stdout.off("error", broken);
    process.off("SIGTERM", stop);
    process.off("SIGINT", stop);
    clearTimeout(deadline);
    await session?.close();
  }
}

if (import.meta.main) {
  runSidecar().catch(() => { process.exitCode = 1; });
}
