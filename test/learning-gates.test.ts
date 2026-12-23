import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, cpSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fixture, repo } from "./support.ts";

test("静态层次反证：账本与策略不能互引；策略不能连库、装载执行器、工具、外部 SDK 或桌面", t => {
  const { root } = fixture(t);
  for (const dir of ["scripts", "docs", "packages/company/src", "packages/learning/src", "packages/tools"])
    mkdirSync(join(root, dir), { recursive: true });
  cpSync(join(repo, "packages/contracts/src"), join(root, "packages/contracts/src"), { recursive: true });
  for (const name of ["scripts/check-static.mjs", "scripts/files.mjs", "scripts/css-motion-guard.mjs", "scripts/check-secrets.mjs",
    "packages/company/package.json", "packages/tools/package.json", "packages/learning/package.json"])
    copyFileSync(join(repo, name), join(root, name));
  for (const name of ["AGENTS.md", "README.md", "LICENSE", "NOTICE", "docs/ARCHITECTURE.md", "docs/DESIGN_LANGUAGE.md",
    "docs/MODULES.md", "docs/HANDOFF.md", "docs/THIRD_PARTY_AND_PROVENANCE.md"]) writeFileSync(join(root, name), "fixture\n");
  const valid = 'import "../../contracts/src/index.ts";\nimport "../../platform/src/index.ts";\n';
  function rejected(reason: string) {
    const check = spawnSync(process.execPath, ["scripts/check-static.mjs"], {
      cwd: root, windowsHide: true, timeout: 4000, encoding: "utf8",
    });
    assert.equal(check.status, 1, check.stderr);
    assert(check.stderr.includes(reason), check.stderr);
  }
  const cases: [string, string, string][] = [
    ["learning", 'import "../../company/src/index.ts"', "dependency outside layer"],
    ["learning", 'export * from "../../runtime/src/index.ts"', "dependency outside layer"],
    ["learning", 'import type { Kit } from "../../tools/src/index.ts"', "dependency outside layer"],
    ["learning", 'import "../../../apps/desktop/host.ts"', "dependency outside layer"],
    ["learning", 'import "some-semantic-sdk"', "undeclared runtime dependency"],
    ["learning", 'import "node:sqlite"', "platform adapter required"],
    ["learning", 'import "node:fs/promises"', "platform adapter required"],
    ["learning", 'type Loaded = typeof import("../../tools/src/index.ts")', "learning require explicit static"],
    ["learning", 'const load = () => import("../../company/src/index.ts")', "learning require explicit static"],
    ["learning", 'const load = process.getBuiltinModule', "implicit loader forbidden"],
    ["company", 'import "../../learning/src/index.ts"', "dependency outside layer"],
    ["company", 'const load = () => import("../../learning/src/index.ts")', "disallowed import"],
    ["company", 'type Loaded = typeof import("@pios/learning")', "disallowed import"],
  ];
  for (const [layer, statement, reason] of cases) {
    const file = "packages/" + layer + "/src/probe.ts";
    writeFileSync(join(root, file), valid + statement + "\n");
    rejected(file + ": " + reason);
    writeFileSync(join(root, file), valid);
  }
  writeFileSync(join(root, "packages/learning/package.json"), '{"optionalDependencies":{"@pios/runtime":"*"}}\n');
  rejected("learning dependency: @pios/runtime");
});
