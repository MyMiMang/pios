import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { root } from "./files.mjs";
import { stageRuntime } from "./stage-desktop.mjs";
import { PRODUCT_MANIFEST as product } from "../packages/contracts/src/index.ts";
import { verifyChain } from "../packages/platform/src/hard-guard/index.ts";

if (process.versions.node.split(".")[0] !== "24") throw Error("Node 24 required");
const tmp = join(root, ".local", "tmp");
verifyChain(tmp);
mkdirSync(tmp, { recursive: true, mode: 0o700 });
const cwd = mkdtempSync(join(tmp, "tests-"));
try {
  const env = {
    HOME: cwd, TMP: cwd, TEMP: cwd, TMPDIR: cwd, USERPROFILE: cwd, LOCALAPPDATA: cwd,
    XDG_DATA_HOME: cwd, XDG_STATE_HOME: cwd, XDG_CACHE_HOME: cwd, XDG_CONFIG_HOME: cwd,
    [product.envPrefix + "OFFLINE"]: "1", NODE_DISABLE_COMPILE_CACHE: "1", TZ: "UTC",
  };
  if (process.platform === "win32") env.SystemRoot = process.env.SystemRoot;
  stageRuntime(cwd);
  const tests = readdirSync(join(root, "test")).filter(name => name.endsWith(".test.ts")).sort();
  if (!tests.length) throw Error("Missing tests");
  const args = ["--import", new URL("./test-workspaces.mjs", import.meta.url).href, "--test", "--test-concurrency=1", "--test-timeout=15000", ...tests.map(name => join(root, "test", name))];
  const child = spawnSync(process.execPath, args, { cwd, env, stdio: "inherit", windowsHide: true });
  if (child.error) throw child.error;
  process.exitCode = child.status ?? 1;
} finally { rmSync(cwd, { recursive: true, force: true }); }
