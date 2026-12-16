import { chmodSync, copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { basename, dirname, join } from "node:path";
import { below, entry, verifyChain } from "../packages/platform/src/hard-guard/index.ts";
import { PRODUCT_MANIFEST as product } from "../packages/contracts/src/index.ts";
import { fileURLToPath } from "node:url";
import { createIcons } from "./desktop-icons.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const desktopRuntime = join(root, "apps/desktop/src-tauri/runtime");
const files = [
  ...["sidecar", "host", "commands", "learning", "orchestrator", "dispatch", "stream", "subscription", "gateway", "tool-dispatch", "tool-definitions", "brief"]
    .map(x => "apps/desktop/" + x + ".ts"),
  ...["index", "catalog", "protocol", "guard", "policy", "settings", "session", "transport", "api-request",
    "api-response", "direct", "cli-child", "cli-egress", "mcp", "acp", "antigravity", "codex", "claude-code", "opencode"]
    .map(x => "packages/runtime/src/" + x + ".ts"),
  ...["index", "core", "workspace", "sandbox", "sandbox-runner", "skills", "mcp-client", "browser", "desktop", "host-cua", "toolkit"]
    .map(x => "packages/tools/src/" + x + ".ts"),
  ...["index", "sanitize", "invariants", "semantic", "replay"].map(x => "packages/learning/src/" + x + ".ts"),
  ...["schema-v5.ts", "memory.ts", "memory-query.ts", "evidence.ts", "evolution-records.ts", "evolution.ts", "version-heads.ts",
    "learning-ledger.ts", "learning-sources.ts", "trials.ts", "index.ts", "migrations.ts", "schema-v4.ts", "tools.ts", "revisions.ts", "schema-v2.ts", "ledger.ts", "validate.ts", "records.ts", "access.ts",
    "inbox.ts", "organization.ts", "tasks.ts", "reviews.ts", "runs.ts", "control.ts", "approvals.ts",
    "artifacts.ts", "views.ts", "services.ts", "outputs.ts"].map(x => "packages/company/src/" + x),
  ...["index.ts", "ipc.ts", "product.ts", "product.json", "organization.ts", "work.ts", "learning.ts", "commands.ts", "views.ts",
    "runtime.ts", "tools.ts", "hard-guard/ports.json"].map(x => "packages/contracts/src/" + x),
  ...["index.ts", "client.ts", "proof.ts", "ipc.ts", "root.ts", "ownership.ts", "writer.ts", "housekeeping.ts", "artifact-storage.ts",
    "business.ts", "runtime-files.ts", "tool-files.ts", "hard-guard/index.ts", "hard-guard/signatures.json"].map(x => "packages/platform/src/" + x),
];

/** No environment-selectable destinations. A test may stage under its own repository-local scratch. */
export function stageRuntime(testRoot) {
  const base = testRoot ? join(testRoot, "runtime") : desktopRuntime;
  if (testRoot && !below(join(root, ".local", "tmp"), testRoot)) throw Error("Invalid fixture destination");
  if (!/^24\.(1[2-9]|[2-9]\d)\./.test(process.versions.node)) throw Error("Node 24.12+ required");
  function destination(name) {
    const path = join(base, name);
    verifyChain(path);
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    verifyChain(path);
    if (entry(path) && !entry(path).isFile()) throw Error("Invalid resource");
    return path;
  }
  for (const name of files) {
    const source = join(root, name);
    verifyChain(source);
    copyFileSync(source, destination(name));
  }
  const bin = destination(process.platform === "win32" ? "node.exe" : "node");
  copyFileSync(process.execPath, bin);
  chmodSync(bin, 0o755);
  // Some local macOS distributions ship only a launcher, not a portable Node executable.
  if (process.platform === "darwin") {
    const dylib = "libnode." + process.versions.modules + ".dylib";
    const loaded = process.report.getReport().sharedObjects.find(path => basename(path) === dylib);
    if (loaded) {
      const dest = destination(dylib);
      copyFileSync(loaded, dest);
      chmodSync(dest, 0o700);
    }
  }
  const version = execFileSync(bin, ["--version"], { encoding: "utf8", windowsHide: true, timeout: 5000 }).trim();
  if (version !== process.version) throw Error("Wrong staged Node version");
  writeFileSync(destination("package.json"), JSON.stringify({ private: true, type: "module", version: product.buildId }));
  const copy = JSON.parse(readFileSync(join(base, "packages/contracts/src/product.json"), "utf8"));
  if (copy.productId !== product.productId) throw Error("Invalid staged product");
  createIcons(join(dirname(base), "icons"));
  console.log("Local runtime staged:", product.buildId, process.version);
}
if (import.meta.main) stageRuntime();
