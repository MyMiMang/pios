import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { TestContext } from "node:test";
import { PRODUCT_MANIFEST as p } from "../packages/contracts/src/index.ts";

export const repo = resolve(import.meta.dirname, "..");
export const dataKey = p.envPrefix + "DATA_DIR";

export function fixture(t: TestContext) {
  const testBase = realpathSync.native(mkdtempSync(join(realpathSync.native(tmpdir()), "case-")));
  t.after(() => rmSync(testBase, { recursive: true, force: true }));
  const root = join(testBase, "store");
  return { testBase, env: { [dataKey]: root }, root };
}
