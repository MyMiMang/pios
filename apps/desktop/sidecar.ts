import { openCompany } from "../../packages/company/src/index.ts";
import { isHex32, PRODUCT_MANIFEST as product, type ParentFrame } from "../../packages/contracts/src/index.ts";
import { startIpc, type Fixture } from "../../packages/platform/src/index.ts";
import { proof } from "../../packages/platform/src/proof.ts";

/** The parent keeps stdin open for the whole session. Nothing is printed on an interactive launch. */
export async function runSidecar(fixture?: Fixture) {
  if (process.stdin.isTTY || process.stdout.isTTY) throw new Error("Private pipe required");
  const prefix = product.productId + ":" + product.protocolVersion + ":";
  const deadline = setTimeout(() => process.stdin.destroy(), 5_000);
  let session: Awaited<ReturnType<typeof startIpc>> | undefined;
  let store: ReturnType<typeof openCompany> | undefined;
  let received = "";
  const broken = () => process.stdin.destroy();
  process.stdout.once("error", broken);
  try {
    for await (const bytes of process.stdin) {
      if (session) throw new Error("Unexpected parent frame");
      received += String(bytes);
      if (received.length > prefix.length + 65) throw new Error("Oversized parent frame");
      if (!received.includes("\n")) continue;
      const nonce = received.slice(prefix.length, -1);
      if (!received.startsWith(prefix) || !received.endsWith("\n") || !isHex32(nonce)) throw new Error("Wrong parent frame");
      clearTimeout(deadline);
      store = openCompany(fixture);
      session = await startIpc(store.instanceId, store.bootId);
      const frame: ParentFrame = {
        bootstrap: session.bootstrap, parentProof: proof(session.bootstrap, "parent", "pipe", nonce),
      };
      process.stdout.write(JSON.stringify(frame) + "\n");
    }
    if (!session) throw new Error("Missing parent frame");
  } finally {
    clearTimeout(deadline);
    try { await session?.close(); } finally { store?.close(); }
  }
}

if (import.meta.main) {
  runSidecar().catch(() => { process.exitCode = 1; });
}
