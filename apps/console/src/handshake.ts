import { isIdentity, type Identity } from "@pios/contracts";

type Invoke = (command: "verify_sidecar") => Promise<unknown>;
declare global {
  interface Window {
    __TAURI__?: { core?: { invoke?: Invoke } };
  }
}

/** The WebView gets a vetted identity, never a token, port or caller-selected endpoint. */
export async function connect(invoke: Invoke | undefined): Promise<Identity> {
  if (!invoke) throw new Error("desktop_required");
  const reply = await invoke("verify_sidecar");
  if (!isIdentity(reply)) throw new Error("identity_mismatch");
  const { productId, instanceId, bootId, buildId, protocolVersion } = reply;
  return Object.freeze({ productId, instanceId, bootId, buildId, protocolVersion });
}
