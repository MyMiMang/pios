import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { basename, dirname, isAbsolute, join, relative } from "node:path";
import { assertCleanSyntax, below, entry, verifyChain } from "../packages/platform/src/hard-guard/index.ts";
import { CURRENT_SCHEMA_VERSION } from "../packages/company/src/migrations.ts";
import { PRODUCT_MANIFEST as product } from "../packages/contracts/src/index.ts";
import { fileURLToPath } from "node:url";
import { createIcons } from "./desktop-icons.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const desktopRuntime = join(root, "apps/desktop/src-tauri/runtime");
const files = [
  ...["sidecar", "host", "release-manager", "release-probe", "head-decisions", "docker-helper", "tailscale-helper", "remote-network", "remote-gateway", "remote-commands", "peer-tools", "owner-socket", "hindsight", "commands", "coordination-commands", "coordination-tools", "learning", "evolution-reflect", "orchestrator", "run-control", "dispatch", "supervisor", "stream", "tool-trace",
    "subscription", "gateway", "qa-target", "front-lane-gate", "local-write-reconcile", "tool-dispatch", "tool-definitions", "context-handoff", "brief", "brief-compiler", "brief-policies", "prompt-layout", "standing-guard", "chat-approvals", "approval-trust", "chat-tools", "chat-tools-format", "context-memory", "mcp-bridge-tools", "executive-tools", "host-app-tools", "diff",
    "routines", "proactive-nlp", "proactive-engine", "proactive-tools", "voice", "voice-win32-tts", "voice-asr-clean", "local-asr", "local-tts", "local-kws", "voice-config", "voice-cloud-providers", "voice-mode", "voice-mode-ndjson", "voice-mode-routing", "voice-mode-runner", "voice-mode-orchestrator", "host-action-executor", "host-overlay-coordinator", "ext-channels", "ext-channel-voice-policy", "ext-channel-weixin", "ext-channel-feishu-proto", "ext-channel-feishu-ws", "ext-channel-telegram", "ext-channel-loops", "ext-channel-inbound", "ext-channel-delivery", "public-projection", "worker-worktree", "mission-workspaces", "role-avatars", "repo-queue", "mission-patrol", "health-policy", "mission-delivery-facts", "mission-completion-receipt", "desktop-prefs", "assistant-mail", "assistant-vault", "vault-tools", "app-restart", "async-work",
    "async-followup", "brain-supplement", "auto-memory", "auto-distill", "memory-tools", "self-heal", "head-tools", "runtime-ops-tools", "stage-cards", "stage-sandbox", "org-manage-tools", "self-manage-tools", "archived-department-purge", "host-witness-bridge", "host-native-backend", "host-app-aliases", "host-risk-policy", "host-screen-history"]
    .map(x => "apps/desktop/" + x + ".ts"),
  ...["index", "catalog", "protocol", "guard", "memory-model", "model-text-stream", "failover", "policy", "read-only-bash", "settings", "session", "tool-conclusions", "tool-images", "context-budget", "spin-guard", "transport", "api-request", "dialog-cache",
    "api-response", "discovery", "fast-overrides", "direct", "cli-session-pool", "cli-child", "cli-egress", "cli-lifecycle", "cli-models", "cli-probe",
    "cli-process", "cli-quota", "quota-cache", "api-quota", "terminal-auth", "bridge-lease", "mcp", "acp", "antigravity", "codex", "claude-code", "opencode", "muse"]
    .map(x => "packages/runtime/src/" + x + ".ts"),
  ...["index", "core", "workspace", "sandbox", "sandbox-runner", "skills", "mcp-client", "browser",
    "cdp-browser", "cdp-client", "cdp-dom", "desktop", "desktop-driver", "host-cua", "cua-observation", "cua-host",
    "host-backend", "host-guardrail", "miniskydive-adapter", "toolkit"]
    .map(x => "packages/tools/src/" + x + ".ts"),
  ...["index", "sanitize", "invariants", "semantic", "hindsight-adapter", "replay"].map(x => "packages/learning/src/" + x + ".ts"),
  ...["index", "skills", "skills-zip", "skills-bundle", "session-store", "workspace-config", "pi-tools", "pi-terminal", "pi-patch", "pi-tools-guard", "mcp-hub",
    "prompts", "stream-bridge", "compaction-bridge", "dialog-prefix", "session-runner"]
    .map(x => "packages/pi-adapter/src/" + x + ".ts"),
  ...["release-continuity.ts", "head-decisions.ts", "schema-v16.ts", "progress-ledger.ts", "schema-v15.ts", "schema-v9.ts", "chat-routes.ts", "chat-directory.ts", "route-standing.ts", "diagnoses.ts", "owner-supervision.ts",
    "schema-v14.ts", "proactive.ts", "schema-v13.ts", "department-purge.ts", "schema-v12.ts", "superseded.ts", "schema-v11.ts", "department-memory.ts", "schema-v8.ts", "incidents.ts", "supervision.ts", "schema-v7.ts", "permissions.ts", "schema-v6.ts", "schema-v5.ts",
    "memory.ts", "memory-merge.ts", "memory-query.ts", "evidence.ts", "evolution-records.ts", "evolution.ts", "version-heads.ts",
    "learning-ledger.ts", "learning-sources.ts", "trials.ts", "index.ts", "migrations.ts", "schema-v4.ts", "tools.ts", "revisions.ts", "schema-v2.ts", "ledger.ts", "validate.ts", "records.ts", "access.ts",
    "inbox.ts", "completion-receipt.ts", "organization.ts", "tasks.ts", "qa-gate.ts", "effect-tier.ts", "reviews.ts", "runs.ts", "control.ts", "approvals.ts",
    "artifacts.ts", "origin-read.ts", "views.ts", "services.ts", "outputs.ts", "head-control.ts"].map(x => "packages/company/src/" + x),
  ...["index.ts", "ipc.ts", "continuity.ts", "head-decisions.ts", "remote.ts", "product.ts", "product.json", "organization.ts", "work.ts", "learning.ts", "commands.ts", "views.ts",
    "runtime.ts", "context-budget.ts", "desktop.ts", "permissions.ts", "incidents.ts", "pi-features.ts", "phase3.ts", "voice-control-mode.ts", "voice-hotkey.ts", "proactive.ts", "vault.ts", "coordination.ts",
    "attachments.ts", "tools.ts", "tools-admin.ts", "host-execution.ts", "stage-cards.ts", "system-lifecycle.ts", "hard-guard/ports.json"].map(x => "packages/contracts/src/" + x),
  ...["desktop-viewer.html", "desktop-viewer.js", "desktop-rfb.js"].map(x => "packages/platform/assets/" + x),
  ...["index.ts", "client.ts", "proof.ts", "ipc.ts", "root.ts", "ownership.ts", "writer.ts", "writer-lease.ts", "bundle-digest.ts", "housekeeping.ts", "artifact-storage.ts",
    "local-voice-assets.ts", "local-tts-releases.json", "local-asr-install.ts", "local-asr-releases.json", "managed-releases.json", "managed-archive.ts", "managed-install.ts", "business.ts", "runtime-files.ts", "tool-files.ts",
    "attachment-transform.ts", "import-upload.ts", "video-frames.ts",
    "cua-releases.json", "cua-install.ts", "managed-zip.ts", "cua-focus.ts", "cua-channel.ts", "cua-session.ts",
    "host-witness.ts", "host-native-client.ts", "miniskydive-releases.json", "miniskydive-install.ts", "miniskydive-dmg.ts", "miniskydive-mcp.ts",
    "containers.ts", "git-collab.ts", "desktop-releases.json", "desktop-cli.ts", "desktop-image.ts", "desktop-owner.ts",
    "desktop-boot.ts", "desktop-kasm.ts", "desktop-viewer.ts", "desktop-guest.ts", "desktop-exchange.ts", "desktop-lifecycle.ts",
    "process-group.ts", "hindsight-releases.json", "hindsight-store.ts", "hindsight-daemon.ts",
    "hindsight-http.ts", "hindsight-install.ts", "hindsight-process.ts",
    "preview.ts", "chromium.ts", "secret-box.ts", "hard-guard/index.ts", "hard-guard/signatures.json"].map(x => "packages/platform/src/" + x),
];

/** Only the fixed bundle or a runtime child of a repository-local fixture can be cleared. */
function stagingDirectory(testRoot) {
  if (testRoot === undefined) return desktopRuntime;
  if (typeof testRoot !== "string" || !isAbsolute(testRoot) || !below(join(root, ".local", "tmp"), testRoot))
    throw Error("Invalid fixture destination");
  assertCleanSyntax(testRoot);
  return join(testRoot, "runtime");
}

function clearStaging(base) {
  verifyChain(base);
  const original = entry(base);
  if (!original) return;
  if (!original.isDirectory() || original.dev !== entry(dirname(base))?.dev) throw Error("Invalid runtime directory");

  // Preflight the entire tree before removing anything. entry uses lstat and rejects links.
  function inspect(dir) {
    const names = readdirSync(dir);
    for (const name of names) {
      const path = join(dir, name);
      const item = entry(path);
      if (!item || item.dev !== original.dev) throw Error("Invalid runtime entry");
      if (item.isFile()) continue;
      if (!item.isDirectory() || (dir === base && name === "README.md")) throw Error("Invalid runtime resource");
      inspect(path);
    }
    return names;
  }
  for (const name of inspect(base)) {
    if (name === "README.md") continue;
    verifyChain(base);
    const current = entry(base);
    if (current?.dev !== original.dev || current.ino !== original.ino) throw Error("Runtime directory changed");
    rmSync(join(base, name), { recursive: true, force: true });
  }
}

const piSdkSeeds = ["@earendil-works/pi-coding-agent", "@earendil-works/pi-ai"];
const skipDirs = new Set(["node_modules", "docs", "examples", "test", "tests", "__tests__", ".bin"]);
const skipFile = /\.(?:map|d\.[cm]?ts)$/;

function resolvePackageDir(name, fromDir) {
  let cur = fromDir;
  for (;;) {
    const pkgJson = join(cur, "node_modules", name, "package.json");
    if (existsSync(pkgJson)) return dirname(pkgJson);
    if (cur === root) return null;
    const parent = dirname(cur);
    if (parent === cur) throw Error("Package lookup escaped project");
    cur = parent;
  }
}

function collectPiRuntimePackages() {
  const seen = new Set();
  const queue = [];
  for (const seed of piSdkSeeds) {
    const dir = resolvePackageDir(seed, root);
    if (!dir) throw Error("Missing Pi SDK runtime package: " + seed);
    if (!seen.has(dir)) { seen.add(dir); queue.push(dir); }
  }
  while (queue.length) {
    const dir = queue.shift();
    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    for (const dep of [...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.optionalDependencies ?? {})]) {
      const target = resolvePackageDir(dep, dir);
      if (target && !seen.has(target)) { seen.add(target); queue.push(target); }
    }
  }
  return [...seen].sort();
}

function copyPackageTree(srcDir, dstDir, depth = 0) {
  mkdirSync(dstDir, { recursive: true, mode: 0o700 });
  for (const item of readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = join(srcDir, item.name);
    const stat = lstatSync(srcPath);
    if (stat.isSymbolicLink()) continue;
    if (stat.isDirectory()) {
      if (item.name === "node_modules") continue;
      if (depth === 0 && skipDirs.has(item.name)) continue;
      if (depth === 1 && basename(srcDir) === "dist" && item.name === "bundle") continue;
      copyPackageTree(srcPath, join(dstDir, item.name), depth + 1);
    } else if (stat.isFile()) {
      if (skipFile.test(item.name)) continue;
      copyFileSync(srcPath, join(dstDir, item.name));
    }
  }
}

function stagePiSdk(base) {
  const packages = collectPiRuntimePackages();
  const rootModules = join(base, "node_modules");
  mkdirSync(rootModules, { recursive: true, mode: 0o700 });
  verifyChain(rootModules);
  for (const srcDir of packages) {
    const rel = relative(root, srcDir);
    if (!rel.startsWith("node_modules/") && !rel.startsWith("node_modules\\")) throw Error("Unexpected dependency path: " + rel);
    copyPackageTree(srcDir, join(base, rel));
  }
}

export function stageRuntime(testRoot) {
  if (!/^24\.(1[2-9]|[2-9]\d)\./.test(process.versions.node)) throw Error("Node 24.12+ required");
  const base = stagingDirectory(testRoot);
  clearStaging(base);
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
  const dist = join(root, "apps/console/dist");
  if (existsSync(join(dist, "index.html")) && lstatSync(dist).isDirectory() && lstatSync(join(dist, "index.html")).isFile()) {
    verifyChain(dist);
    copyPackageTree(dist, join(base, "console-dist"));
  }
  stagePiSdk(base);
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
  const manifestHash = createHash("sha256").update(product.buildId + "\n");
  for (const name of [...files].sort()) {
    manifestHash.update(name).update("\0").update(readFileSync(join(base, name))).update("\0");
  }
  writeFileSync(destination("release-manifest.json"), JSON.stringify({
    version: 1,
    buildId: product.buildId,
    schemaVersion: CURRENT_SCHEMA_VERSION,
    fingerprint: manifestHash.digest("hex"),
  }) + "\n");
  const copy = JSON.parse(readFileSync(join(base, "packages/contracts/src/product.json"), "utf8"));
  if (copy.productId !== product.productId) throw Error("Invalid staged product");
  createIcons(join(dirname(base), "icons"));
  console.log("Local runtime staged:", product.buildId, process.version);
}
if (import.meta.main) stageRuntime();
