import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { legacy } from "./fixtures/legacy.ts";
import { fixture, repo } from "./support.ts";

test("临时镜像中运行真实扫描器：白名单只认精确路径，新增命中必须逐行报错", t => {
  const { root } = fixture(t);
  const place = (file: string, contents?: string) => {
    const path = join(root, file);
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    if (contents === undefined) copyFileSync(join(repo, file), path);
    else writeFileSync(path, contents);
  };
  for (const path of [
    "packages/platform/src/hard-guard/signatures.json", "packages/contracts/src/hard-guard/ports.json",
    "scripts/files.mjs", "scripts/check-isolation.mjs", "test/fixtures/legacy.ts",
  ]) place(path);
  const scan = () => spawnSync(process.execPath, ["scripts/check-isolation.mjs"], {
    cwd: root, windowsHide: true, encoding: "utf8", timeout: 4000,
  });
  assert.equal(scan().status, 0);
  const lines = [
    ...Object.keys(legacy.env), legacy.payload.name, ...legacy.ports.map(n => "http://127.0.0.1:" + n),
    ["pub", "key"].join("") + ': "' + "sample" + '"',
  ];
  place("test/fixtures/legacy-copy.ts", lines.join("\n"));
  place("unlisted/hard-guard/example.toml", legacy.payload.name);
  const failure = scan();
  assert.equal(failure.status, 1);
  for (let i = 1; i <= lines.length; i++) assert(failure.stderr.includes("legacy-copy.ts:" + i));
  assert(failure.stderr.includes("example.toml:1"));
  assert(!failure.stderr.includes(legacy.payload.name));
});
