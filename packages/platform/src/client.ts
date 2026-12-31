import { randomBytes } from "node:crypto";
import { request, type Agent } from "node:http";
import { PRODUCT_MANIFEST as product, type PrivateBootstrap } from "../../contracts/src/index.ts";
import { assertBootstrap, proof, verifyReply } from "./proof.ts";

export async function verifySidecar(boot: PrivateBootstrap, origin = product.desktopOrigin, agent?: Agent) {
  assertBootstrap(boot);
  const challenge = randomBytes(32).toString("hex");
  const mac = proof(boot, "request", origin, challenge);
  const reply = await new Promise<unknown>((resolve, reject) => {
    const req = request({
      host: product.host, port: boot.port, method: "POST", path: product.handshakePath,
      agent: agent ?? false, signal: AbortSignal.timeout(3000), maxHeaderSize: 4096,
      headers: { Origin: origin, Authorization: "Pios-HMAC " + mac, "X-Pios-Challenge": challenge, "Content-Length": 0 },
    }, res => {
      if (res.statusCode !== 200 || res.headers["content-type"] !== "application/json") {
        res.destroy();
        reject(new Error(res.statusCode === 401 ? "unauthorized" : "identity_mismatch"));
        return;
      }
      let length = 0;
      const body: Buffer[] = [];
      res.on("data", (chunk: Buffer) => {
        length += chunk.length;
        if (length > 4096) res.destroy(new Error("identity_mismatch"));
        else body.push(chunk);
      });
      res.once("error", reject);
      res.once("end", () => {
        try {
          const parsed: unknown = JSON.parse(Buffer.concat(body).toString("utf8"));
          resolve(parsed);
        } catch { reject(new Error("identity_mismatch")); }
      });
    });
    req.once("error", reject);
    req.end();
  });
  return verifyReply(boot, origin, challenge, reply);
}
