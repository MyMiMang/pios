# PiOS 开源前安全体检（O3 / O4）

## 可复验命令

在完整、非浅克隆的仓库根，使用 Node 24 与 Git。下面的审计代码只输出计数、对象短号、仓库相对文件名与规则，不打印匹配正文。先核对扫描范围；所有命令都在本地运行，不拉取、改写或推送历史。

```sh
git rev-parse --is-shallow-repository
git rev-parse HEAD main origin/main
git for-each-ref --format='%(refname)' | cut -d/ -f 1-2 | sort | uniq -c
git rev-list --all --count
git rev-list --objects --all | wc -l
git rev-list --objects --all | git cat-file --batch-check='%(objecttype) %(objectsize) %(rest)' |
  grep '^blob ' | sort -nr -k2,2 | awk '!seen[$3]++ {print $2,$3}' | head -10
git log --all --format= --name-only --no-renames -z | node -e '
const names = new Set(require("node:fs").readFileSync(0,"utf8").split("\0").filter(Boolean));
console.log({names:names.size,sensitive:[...names].filter(n=>/(?:^|\/)\.env(?:\..*)?$|\.(?:pem|key|p12|sqlite)$/i.test(n)).length})'
git log --all -p --no-ext-diff --no-textconv --format='%H%n%B' | node --input-type=module -e '
import {readFileSync} from "node:fs"; import {scanText} from "./scripts/check-secrets.mjs";
const text=readFileSync(0,"utf8"), hits=scanText(text,"<diff>",{allowFixtures:false});
console.log(Buffer.byteLength(text),Object.fromEntries(Object.entries(Object.groupBy(hits,h=>h.rule)).map(([k,v])=>[k,v.length])))'
```

补丁包括上下文和已删除行，不能直接作为泄露次数。以下逐对象复核扫描 blob 与提交元数据，用每个提交的完整目录树核对重命名、删除前的路径与敏感文件名；同一 blob 有多个文件名时逐名检查夹具例外。扫描时如果引用还在变动，需重新取样。

```sh
node --input-type=module <<'AUDIT'
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { scanText } from "./scripts/check-secrets.mjs";
const git = (args, input) => execFileSync("git", args, {
  input, maxBuffer: 128 * 1024 * 1024, stdio: ["pipe", "pipe", "pipe"],
  env: { ...process.env, GIT_NO_LAZY_FETCH: "1", GIT_NO_REPLACE_OBJECTS: "1" },
});
const ids = git(["rev-list", "--objects", "--all"]).toString().trimEnd().split("\n").map(s => s.split(" ")[0]);
const batch = git(["cat-file", "--batch"], ids.join("\n") + "\n");
const counts = {}, storage = {}, blobs = new Map(), commits = [];
let offset = 0, meta = 0, large = 0, binary = 0;
for (const id of ids) {
  const end = batch.indexOf(10, offset);
  const [oid, type, bytes] = batch.toString("utf8", offset, end).split(" ");
  assert(oid === id && Number.isInteger(+bytes));
  const content = batch.subarray(end + 1, end + 1 + Number(bytes));
  offset = end + 2 + Number(bytes);
  counts[type] = (counts[type] ?? 0) + 1;
  storage[type] = (storage[type] ?? 0) + content.length;
  if (type === "commit") commits.push(oid);
  if (type === "commit" || type === "tag") meta += scanText(content.toString(), "<metadata>").length;
  if (type !== "blob") continue;
  if (content.length >= 1024 ** 2) large++;
  if (content.includes(0)) binary++;
  blobs.set(oid, { text: content.toString(), files: new Set(), commits: new Set() });
}
assert.equal(offset, batch.length);
const paths = new Set();
for (const commit of commits) {
  const tree = git(["ls-tree", "-rz", "--full-tree", commit]).toString().split("\0").filter(Boolean);
  for (const row of tree) {
    const tab = row.indexOf("\t"), file = row.slice(tab + 1);
    const [, type, oid] = row.slice(0, tab).split(" ");
    assert.equal(type, "blob");
    paths.add(file);
    blobs.get(oid).files.add(file);
    blobs.get(oid).commits.add(commit);
  }
}
const sensitive = [...paths].filter(f => /(?:^|\/)\.env(?:\..*)?$|\.(?:pem|key|p12|sqlite)$/i.test(f));
const nameHits = [...paths].filter(f => scanText(f).length);
console.log({ counts, storage, meta, binary, large, paths: paths.size, sensitive: sensitive.length, names: nameHits.length });
const raw = {}, residual = {}, samples = new Set(), affected = new Map();
let pairs = 0;
for (const [oid, { text, files, commits: refs }] of blobs) {
  assert(files.size);
  const hits = scanText(text, "<blob>", { allowFixtures: false });
  for (const { rule } of hits) raw[rule] = (raw[rule] ?? 0) + 1;
  for (const file of files) {
    pairs++;
    if (!hits.length) continue;
    const findings = scanText(text, file);
    const lines = text.split(/\r\n?|\n/);
    for (const hit of hits) {
      if (!findings.some(x => x.line === hit.line)) samples.add(file + "\0" + lines[hit.line - 1].trim());
      if (hit.rule === "personal-path") {
        if (!affected.has(file)) affected.set(file, { blobs: new Set(), commits: new Set() });
        affected.get(file).blobs.add(oid);
        for (const commit of refs) affected.get(file).commits.add(commit);
      }
    }
    for (const { rule } of findings) residual[rule] = (residual[rule] ?? 0) + 1;
    if (findings.length) console.log(oid.slice(0, 12), findings[0].file, findings.map(h => h.line + ":" + h.rule).join(","));
  }
}
console.log({ pairs, raw, residual, samples: samples.size });
for (const [file, entry] of affected) console.log(file, entry.blobs.size, entry.commits.size);
assert.equal(+git(["rev-list", "--all", "--count"]).toString(), commits.length);
AUDIT
```
