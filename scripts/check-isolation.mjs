import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { files, json } from "./files.mjs";
const signatures = "packages/platform/src/hard-guard/signatures.json";
const denyPorts = "packages/contracts/src/hard-guard/ports.json";
const allowed = new Set([
  signatures, denyPorts, "packages/platform/src/hard-guard/index.ts",
  "docs/THIRD_PARTY_AND_PROVENANCE.md", "test/fixtures/legacy.ts",
]);
const strings = json(signatures);
const ports = json(denyPorts);
const digest = list => createHash("sha256").update(JSON.stringify(list)).digest("hex");
assert.equal(digest(strings), "44677943693911de06184d0689363887d7a632f8905a74d9d4b0a0853d83e101");
assert.equal(digest(ports), "7c9e33f858f06196abf05512c72b318564b9b95941c49480bdf961253daf0297");
const port = new RegExp("(^|[^a-z0-9])(" + ports.join("|") + ")(?![a-z0-9])", "i");
const updateKey = /["']?(pubkey|publickey|updaterendpoint|updateurl)["']?\s*[:=]\s*["'][^"']+/i;
function violates(value) {
  const normalized = value.normalize("NFKC").toLowerCase();
  return strings.some(forbidden => normalized.includes(forbidden.toLowerCase())) ||
    port.test(normalized) || updateKey.test(normalized);
}
for (const pattern of [...strings, ...ports]) assert(violates(String(pattern)), "Deny rule failed");
let inspected = 0;
const violations = [];
for (const { name, text } of files()) {
  if (allowed.has(name)) continue;
  inspected++;
  if (violates(name)) violations.push(name);
  for (const [n, line] of text.split("\n").entries()) {
    if (violates(line)) violations.push(name + ":" + (n + 1));
  }
}
assert(!violations.length, "Forbidden legacy identity or updater: " + violations.join(", "));
console.log("✓ isolation:", inspected, "files;", strings.length, "signatures;", ports.length, "excluded ports");
