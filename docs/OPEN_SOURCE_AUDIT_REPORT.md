# PiOS 开源前安全体检报告（O3 / O4）

- **审计日期**：2026-12-23
- **审计环境**：Node `v24.20.0`、本地完整非浅克隆仓库（`git rev-parse --is-shallow-repository` = `false`）
- **审计方式**：纯本地只读扫描（不拉取、不改写、不推送历史），覆盖当前工作树、本地 `main`、远端 `origin/main` 与全部本地/远端引用（`--all`）
- **脱敏声明**：本文不抄录任何真实密钥、令牌、个人绝对路径、本地账户名或外部邮箱原文，统一以 `<REDACTED_*>` 标注

---

## 一、审计结论摘要

| 检查项 | `--all` 全历史实测结果 | 当前工作区实测结果 | 风险分级 | 状态与处置 |
| --- | --- | --- | --- | --- |
| 真实生产密钥 / 私钥 / 云凭据 / 令牌 | **0 处**（2,649 blobs、152 commits 元数据、681 路径全零） | **0 处** | 无泄露 | 通过，无需吊销/轮换任何凭据 |
| 敏感文件名（`.env*` / `.pem` / `.key` / `.p12` / `.pfx` / `.sqlite*` 等） | **0 个**（681 个历史路径全检） | **0 个** | 无泄露 | 通过 |
| 二进制文件与大文件（`>= 1 MiB`） | **0 个二进制 / 0 个 `>= 1 MiB`**（最大单文件 115.5 KiB） | **0 个** | 无异常 | 通过，无需 LFS 或大文件裁剪 |
| 硬编码个人目录路径（非测试文件） | `docs/SUPERVISOR_HANDOFF.md` 6 个历史 blob（每版 11 处，共 66 条 blob 级命中，跨 75 个 `--all` 提交 / 70 个 `origin/main` 提交） | `docs/SUPERVISOR_HANDOFF.md` 命中 11 处（其余 652 文件 **0 违规**） | 中（隐私） | 工作区由泳道 C 脱敏（已预检 `110a81b` 为 0 违规）；历史残留待 O6 前拍板是否 `git filter-repo` 清洗 |
| 测试夹具中的个人路径样例 | `test/qa-live-fixes.test.ts` 第 132/136 行（2 个历史 blob，跨 97 个 `--all` 提交 / 91 个 `origin/main` 提交） | 经 `scripts/check-secrets.mjs` 精确行 SHA-256 指纹临时放行 | 低（隐私） | 建议 O6 前改为 `/Users/demo/private.txt` 并撤除该 2 条指纹白名单 |
| 测试夹具中的第三方邮箱样例 | `test/runtime-cli-identity.test.ts:16` 含 1 处 `<REDACTED_GMAIL_ADDRESS>` | 非密钥规则项，人工交叉体检检出 | 低（隐私） | 建议 O6 前替换为 RFC 2606 保留域名（如 `user@example.com`） |
| Git 提交作者/提交者身份 | 92 条本地 `.local` 身份（`<REDACTED_LOCAL_AUTHOR>`）、38 条 `PiOS Worker <worker@pios.local>`、22 条 `PiOS Merge <merge@pios.local>` | 无真实公网邮箱泄露 | 低（隐私） | O6 前可按需决定是否连同历史路径用 `--mailmap` 统一映射 |

**总体结论**：本仓库从初始提交 `07d53d2`（2026-12-16）至今的全部 152 个提交中**零真实密钥泄露、零敏感凭据文件、零大文件/二进制残留**；自动化门禁 `scripts/check-secrets.mjs`、单测 `test/check-secrets.test.ts` 与 GitHub Actions CI（`.github/workflows/ci.yml`）均已就绪。当前唯一未归零的工作区违规为尚待总装合入泳道 C 的 `docs/SUPERVISOR_HANDOFF.md`（11 处 `<REDACTED_USER_PATH>`）；仓库现阶段保持 **Private**，待总装收口、老板统一测试及 O6 隐私清理决策后方可切公开。

---

## 二、扫描范围与多基线对象统计

本地对象库包含 54 条引用：`27` 条 `refs/heads/*`、`22` 条 `refs/pios/*`、`5` 条 `refs/remotes/*`（含 `origin/HEAD`、`origin/main` 及 3 条旧特性远端分支 `origin/feat/console-v2-ui`、`origin/fix/hindsight-install`、`origin/fix/managed-download-fallback`，均指向 `ade56bf`）。`git count-objects -vH` 显示当前松散对象总占盘 `24.63 MiB`。

| 扫描范围 | 目标提交 | 提交数 | Tree 数 | Blob 数 | 总对象数 | 历史路径数 | Blob 未压缩体积 | 元数据违规 | 二进制 / `>=1MiB` | 敏感文件名 | Raw 规则命中 | 白名单后残余 |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :---: | ---: | ---: | ---: |
| `--all`（全引用） | 全部可达 | 152 | 1,314 | 2,649 | 4,115 | 681 | 37,909,296 B | 0 | 0 / 0 | 0 | 202 | 66 |
| `main`（本地主干） | `dca0cbb` | 150 | 1,304 | 2,634 | 4,088 | 669 | 37,796,076 B | 0 | 0 / 0 | 0 | 202 | 66 |
| `origin/main`（远端主干） | `bd91cb7` | 146 | 1,288 | 2,614 | 4,048 | 655 | 37,652,354 B | 0 | 0 / 0 | 0 | 202 | 66 |
| `HEAD`（本泳道基线） | `f5eabd8` | 144 | 1,290 | 2,613 | 4,047 | 659 | 37,306,381 B | 0 | 0 / 0 | 0 | 202 | 66 |

> 说明：补丁流初筛（`git log --all -p --no-ext-diff --no-textconv --format='%H%n%B'`）共扫描 `13,593,713` 字节，未启用夹具白名单时命中 `personal-path: 26`、`token-literal: 24`、`token-assignment: 9`、`openai-key: 7`、`bearer-literal: 6`、`pem-private-key: 6`、`github-token: 2`。因补丁包含上下文与删除行，上述表格以**逐对象完整树复核**结果作为最终精确口径。

---

## 三、工作区当前状态与跨泳道兼容预检

1. **泳道 D 工作区实时扫描**（执行 `node scripts/check-secrets.mjs`，共 653 个受跟踪文件）：
   - 退出码 `1`，**仅命中唯一文件 `docs/SUPERVISOR_HANDOFF.md`**，共 11 处 `personal-path`：
     `第 3、43、45、83、89、119、120、121、123、132、135 行`。
   - **严禁宽免声明**：`docs/SUPERVISOR_HANDOFF.md` 未加入任何白名单；除该文件外，本工作区其余 **652 个文件（含本报告 `docs/OPEN_SOURCE_AUDIT_REPORT.md` 自身）全部为 0 违规**。
2. **跨泳道总装兼容性预检**（纯只读 `git ls-tree` 复核）：
   - 本地 `main`（`dca0cbb`，已合入泳道 A + B，共 663 个文件）：仅命中 `docs/SUPERVISOR_HANDOFF.md` 11 处，其余 662 个文件 0 违规。
   - 泳道 C 提交 `110a81b`（已完成 `docs/SUPERVISOR_HANDOFF.md` 脱敏，共 657 个文件）：**全树 0 违规**（`docs/SUPERVISOR_HANDOFF.md` 违规数已归零）。
   - 结论：总装合入泳道 C 后，`node scripts/check-secrets.mjs` 对整个工作区将返回退出码 `0`（`✓ secrets audit: 0 findings`）。
3. **窄口径显式白名单台账**（`scripts/check-secrets.mjs`）：
   - 采用**“仓库相对路径 + 整行去首尾空白 UTF-8 的 SHA-256 base64url 指纹”**精确登记机制；任何行内容变动即自动撤销放行，绝不宽免目录、整份测试文件或扫描脚本自身，且脚本中**零硬编码真实本机用户名明文**。
   - 当前共登记 **21 个 `test/` 文件、48 条精确测试夹具行**：
     - **纯合成密钥/令牌/PEM 测试样例（20 个文件、46 行）**：用于验证脱敏、加密、账号故障切换及安全护栏回归断言，覆盖 `test/fixtures/failover-cli.mjs`、`test/console-live-overhaul-frontend.test.ts`、`test/console-self-heal-status.test.ts`、`test/console-takeover-workspace-and-motion.test.ts`、`test/audit-batch1-hardening.test.ts`、`test/context-memory-mcp-parity.test.ts`、`test/phase3-collab-routines-voice-channels.test.ts`、`test/phase3-memory-browser-mcp.test.ts`、`test/pios-live-overhaul-backend.test.ts`、`test/product.test.ts`、`test/role-activity-traces-and-heartbeat.test.ts`、`test/runtime-account-failover.test.ts`、`test/runtime-discovery.test.ts`、`test/runtime-upstream-reconnect.test.ts`、`test/step2-4-architecture-and-fixes.test.ts`、`test/step2-workspace-hub-fullaccess-vault.test.ts`、`test/takeover-stage-a-coordination-tools.test.ts`、`test/tools-admin-and-imports.test.ts`、`test/tools-extensions.test.ts`、`test/unified-quota-and-failover.test.ts`。
     - **含开发机用户名样例的脱敏断言（1 个文件、2 行）**：`test/qa-live-fixes.test.ts` 第 `132` 行（`personal-path` + `token-assignment`）与第 `136` 行（`personal-path`），用于断言 `safeFailureReason()` 可阻断路径与密钥原文外泄。因泳道 D 写入白名单边界禁止改动 `test/qa-live-fixes.test.ts`，现以精确行指纹放行并列入 O6 公开前清理建议。

---

## 四、全历史深度扫描发现明细

### 1. 非 `test/` 文件历史残余（唯一命中文件）

在全部 2,649 个历史 blob 中，除上述 21 个测试文件的 48 条合成夹具外，**所有非 `test/` 文件仅 `docs/SUPERVISOR_HANDOFF.md` 命中 `personal-path`**（最早由 `f34739b` 引入，共 6 个历史 blob，全部属于 `<REDACTED_USER_PATH>`）：

| Blob 短号 | 命中路径 | 命中数 | 涉及提交数（`--all`） | 命中行号与规则 |
| --- | --- | ---: | ---: | --- |
| `d9fb94d61467` | `docs/SUPERVISOR_HANDOFF.md` | 11 | 57 | 3,43,45,83,89,119,120,121,123,132,135 (`personal-path`) |
| `4739e15ec907` | `docs/SUPERVISOR_HANDOFF.md` | 11 | 8 | 3,43,45,83,89,119,120,121,123,132,135 (`personal-path`) |
| `d3e425daab21` | `docs/SUPERVISOR_HANDOFF.md` | 11 | 6 | 3,44,46,83,89,119,120,121,123,132,135 (`personal-path`) |
| `8e5f05741603` | `docs/SUPERVISOR_HANDOFF.md` | 11 | 2 | 3,43,45,83,89,119,120,121,123,132,135 (`personal-path`) |
| `b28beaf00b25` | `docs/SUPERVISOR_HANDOFF.md` | 11 | 1 | 3,43,45,83,89,119,120,121,123,132,135 (`personal-path`) |
| `5ec47580562d` | `docs/SUPERVISOR_HANDOFF.md` | 11 | 1 | 3,43,45,82,88,121,122,123,125,134,137 (`personal-path`) |

### 2. 扩展交叉安全核查（额外高危特征与邮箱域名）

除 `scripts/check-secrets.mjs` 的 11 项默认规则外，另对全历史 2,649 个 blob 执行了补充交叉扫描：
- **SSH 私钥/公钥、npm 令牌（`npm_`）、PyPI 令牌（`pypi-`）、GitLab PAT（`glpat-`）、PGP 私钥块**：**全部 0 命中**。
- **X.509 证书标记**：仅 `packages/platform/src/desktop-boot.ts:37` 的格式校验正则表达式，无真实证书。
- **Linux `/home/` 路径**：仅命中 Kasm 通用容器目录 `/home/kasm-user/Desktop/PiOS-Exchange`（5 个相关代码/文档文件）与合成测试样例 `/home/sample/work`（`test/learning-promotion.test.ts:14`），无真实个人账户路径。
- **外部邮箱域名扫描**：除 `.local` / `example.*` / `invalid.test` / `github.com` / `registry.npmjs.org` 外，仅在 `test/runtime-cli-identity.test.ts:16` 检出 1 处第三方风格测试邮箱样例（`<REDACTED_GMAIL_ADDRESS>`）。

### 3. 历史大文件 Top 10（按路径去重最大 Blob 降序）

全历史 681 个文件路径全部为纯文本代码、文档与锁文件（`binary = 0`，`>= 1 MiB` 大文件 = `0`）：

| 排名 | 最大体积（字节） | 仓库相对路径 | 类型说明 |
| ---: | ---: | --- | --- |
| 1 | 118,269 | `docs/HANDOFF.md` | 项目里程碑交接文档 |
| 2 | 103,239 | `docs/MODULES.md` | 模块与依赖登记清单 |
| 3 | 100,499 | `apps/desktop/src-tauri/Cargo.lock` | Rust 锁定依赖清单 |
| 4 | 87,918 | `package-lock.json` | npm 锁定依赖清单 |
| 5 | 54,275 | `docs/ARCHITECTURE.md` | 系统架构设计文档 |
| 6 | 37,349 | `test/console-takeover-workspace-and-motion.test.ts` | 前端回归测试 |
| 7 | 37,186 | `apps/desktop/brief.ts` | 桌面主进程业务模块 |
| 8 | 34,523 | `test/runtime-cli-lifecycle.test.ts` | 运行时生命周期回归测试 |
| 9 | 34,185 | `test/supervision-switch-and-dept-workspace.test.ts` | 托管与部门工作区回归测试 |
| 10 | 33,940 | `packages/runtime/src/settings.ts` | 运行时配置与模型管理模块 |

---

## 五、O6 切公开前行动建议

在保持仓库 **Private** 并完成总装合入与老板统一测试的前提下，针对历史隐私残余给出两条透明决策路线：

1. **路线 A（推荐，彻底隐私无痕）—— O6 切公开前执行一次受控历史清洗**：
   - **前置源码收口**：总装合入泳道 C（归零 `docs/SUPERVISOR_HANDOFF.md`）；另行提交一次小修，将 `test/qa-live-fixes.test.ts` 第 132/136 行替换为 `/Users/demo/private.txt`（同步移除 `scripts/check-secrets.mjs` 中对应 2 条指纹），并将 `test/runtime-cli-identity.test.ts:16` 的 `<REDACTED_GMAIL_ADDRESS>` 替换为 `user@example.com`。
   - **私有仓历史重写**：在独立镜像克隆上使用 `git filter-repo --replace-text` 将历史中的 `<REDACTED_USER_PATH>` 替换为 `<REPO_ROOT>` 或 `/Users/demo`；若希望同时隐藏本地机器用户名/主机名，可叠加 `--mailmap` 将 92 条本地 `.local` 提交身份统一映射为公开维护者标识或 GitHub noreply 地址。
   - **分支清理与复验**：清理远端不再需要的 3 条历史开发分支（`feat/console-v2-ui`、`fix/hindsight-install`、`fix/managed-download-fallback`），复跑下方全历史逐对象审计脚本确认 `--all` 残余违规为 `0`，强推私有仓验证 CI 全绿后再切 Public。
2. **路线 B（最小改动，不重写历史）—— 仅做当前源码脱敏**：
   - 因全历史**无任何真实密钥或敏感凭据泄露**，若老板评估本机 macOS 用户名与 `.local` 主机名属于可公开接受的非敏感开发标识，则可跳过 `git filter-repo`；仅完成泳道 C 合入与上述两处测试样例字符串替换即可按原历史切公开。

---

## 六、可复验离线审计命令

在完整、非浅克隆的仓库根使用 Node 24 与 Git 运行以下只读命令。命令只输出统计计数、对象短号、仓库相对路径与规则名，不打印任何敏感正文。

```sh
git rev-parse --is-shallow-repository
git rev-parse HEAD main origin/main
git for-each-ref --format='%(refname)' | cut -d/ -f 1-2 | sort | uniq -c
git rev-list --all --count
git rev-list --objects --all | wc -l
git count-objects -vH
git rev-list --objects --all | git cat-file --batch-check='%(objecttype) %(objectsize) %(rest)' |
  grep '^blob ' | sort -nr -k2,2 | awk '!seen[$3]++ {print $2,$3}' | head -10
git log --all --format= --name-only --no-renames -z | node -e '
const names = new Set(require("node:fs").readFileSync(0,"utf8").split("\0").filter(Boolean));
console.log({names:names.size,sensitive:[...names].filter(n=>/(?:^|\/)\.env(?:\..*)?$|\.(?:pem|key|p12|pfx|jks|keystore|sqlite|sqlite3|db)$/i.test(n)).length})'
git log --all -p --no-ext-diff --no-textconv --format='%H%n%B' | node --input-type=module -e '
import {readFileSync} from "node:fs"; import {scanText} from "./scripts/check-secrets.mjs";
const text=readFileSync(0,"utf8"), hits=scanText(text,"<diff>",{allowFixtures:false});
console.log(Buffer.byteLength(text),Object.fromEntries(Object.entries(Object.groupBy(hits,h=>h.rule)).map(([k,v])=>[k,v.length])))'
```

逐对象全树复核（精确关联 blob 与每个提交中的路径，排除补丁上下文重复计数）：

```sh
GIT_NO_LAZY_FETCH=1 GIT_NO_REPLACE_OBJECTS=1 node --input-type=module <<'AUDIT'
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { scanText } from "./scripts/check-secrets.mjs";
const git = (args, input) => execFileSync("git", args, {
  input, maxBuffer: 128 * 1024 * 1024, stdio: ["pipe", "pipe", "pipe"],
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
const sensitive = [...paths].filter(f => /(?:^|\/)\.env(?:\..*)?$|\.(?:pem|key|p12|pfx|sqlite|sqlite3)$/i.test(f));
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
