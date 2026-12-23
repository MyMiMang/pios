import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, cpSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { fixture, repo } from "./support.ts";

test("真实静态门禁：工具层禁止逆向依赖、绕过平台、隐式装载与未声明 SDK", t => {
  const { root } = fixture(t);
  for (const dir of ["scripts", "packages/tools/src", "docs"]) mkdirSync(join(root, dir), { recursive: true });
  cpSync(join(repo, "packages/contracts/src"), join(root, "packages/contracts/src"), { recursive: true });
  // The real checker uses the TypeScript parser. Supply only the installed parser and manifest
  // inside this isolated subprocess fixture; do not rely on global resolution or fetch anything.
  const parser = fileURLToPath(import.meta.resolve("typescript")), target = join(root, "node_modules/typescript");
  mkdirSync(join(target, "lib"), { recursive: true });
  copyFileSync(parser, join(target, "lib/typescript.js"));
  copyFileSync(join(dirname(parser), "../package.json"), join(target, "package.json"));
  for (const script of ["scripts/check-static.mjs", "scripts/files.mjs", "scripts/css-motion-guard.mjs", "scripts/check-secrets.mjs"])
    copyFileSync(join(repo, script), join(root, script));
  for (const doc of ["AGENTS.md", "README.md", "LICENSE", "NOTICE", "docs/ARCHITECTURE.md", "docs/DESIGN_LANGUAGE.md",
    "docs/MODULES.md", "docs/HANDOFF.md", "docs/THIRD_PARTY_AND_PROVENANCE.md"]) writeFileSync(join(root, doc), "fixture\n");
  const file = "packages/tools/src/probe.ts";
  const valid = 'import "../../contracts/src/index.ts";\nimport "../../platform/src/index.ts";\n';
  const cases = [
    ['import "../../company/src/index.ts"', "dependency outside layer"],
    ['export * from "../../runtime/src/index.ts"', "dependency outside layer"],
    ['import "../%2e%2e/company/src/index.ts"', "ambiguous module path"],
    ['import "external-sdk"', "undeclared runtime dependency"],
    ['import "node:sqlite"', "platform adapter required"],
    ['const f = () => import("../../company/src/index.ts")', "tools require explicit static ES imports"],
    ['export const probe = "CGSessionCopyCurrentDictionary";', "macOS-specific host API forbidden in tools"],
  ];
  for (const [bad, reason] of cases) {
    writeFileSync(join(root, file), valid + bad + "\n");
    const check = spawnSync(process.execPath, ["scripts/check-static.mjs"], {
      cwd: root, windowsHide: true, timeout: 4000, encoding: "utf8",
    });
    assert.equal(check.status, 1, check.stderr);
    assert(check.stderr.includes(file + ": " + reason), check.stderr);
  }
});
