# MiniSkydive 6 步快速跟升 SOP

本文档规定 PiOS 跟升上游 **MiG-NJU/MiniSkydive** 版本的标准操作流程（SOP）。
所有升级操作必须严守一条根本前提：**绝不修改、补丁、分叉或向本仓内嵌上游 MiniSkydive 源码**；PiOS 仅通过钉死提交清单 + SHA-256 校验 + 私有隔离运行根 + 外置安全护栏适配层受控接入。

---

## 基线元数据

| 字段 | 当前基线值 |
| --- | --- |
| 上游仓库 | `https://github.com/MiG-NJU/MiniSkydive` |
| 上游许可证 | `Apache-2.0` |
| 当前钉死基准提交 | `9cd2a19eb423d320017a5c50df64576580139c64` |
| 最近核查记录 | `2026-12-31 / 2027-01-01`：上游 `main` 推进至 `b7c2c19`（相对 `9cd2a19e` +217 提交 / 179 文件；相对官方 `v0.2.0` tag `a1ba7af5` +223 提交 / 221 文件）；最新 Release `v0.2.1-windows-preview` 仅含 Windows 预览资产，官方 macOS DMG 仍为 `v0.2.0`，故维持钉版 `9cd2a19e` 不动，仅按路线 C 在 PiOS 原生/后端/前端自研落地前台多屏、自定义快捷键、DSML/JSON 恢复与 ASR 清洗。 |
| 钉版清单文件 | `packages/platform/src/miniskydive-releases.json` |
| 外置护栏适配层 | `packages/platform/src/miniskydive-mcp.ts`、`packages/tools/src/miniskydive-adapter.ts` |
| 跨平台护栏边界 | `HostWitness` / `HostExecutionBackend`（macOS 原生 Rust 探针 + Windows `win32_witness.rs` 契约槽位） |

## Mac Phase 2：真机制品选型与验收边界

上游提交归档是**源码**，不是 PiOS 可 `spawn` 的运行时；官方 DMG 是完整 GUI 应用，而 PiOS 只需受控的 MCP stdio 后端，不注册、不打开 `MiniSkydive.app`。不为迁就旧 `tar.gz`/`zip` 槽位重打包。

| 路线 | 优点 | 代价与结论 |
| --- | --- | --- |
| A · 上游发布独立 MCP 可执行归档 | 形态与 PiOS 现有安装契约最接近，发布者负责二进制溯源 | 当前没有这样的官方 macOS 发行物；等待上游，不把源码归档当运行时 |
| B · 按固定提交自行构建与归档 | 能选择后端最小闭包，并控制构建输入 | 必须单独解决 Python/原生依赖钉版、可复现构建、签名及再分发合规；本轮不自行构建 |
| **C · 官方 DMG，按内容固定并只提取后端** | 零上游修改、可复验官方原始字节，避免运行 GUI 与依赖全局 Python | 依赖只读挂载与受限拷贝；明确核验源码对齐、处理 tag 可变性。**本轮采用** |

- 唯一已验证平台为 `darwin-arm64`；官方 `v0.2.0` 的 `MiniSkydive-macOS-arm64.dmg`（280,963,867 B，GitHub 记录创建于 `2026-12-22T08:38:57Z`）SHA-256 为 `f439c45f09e52e164a5b05ca1e6eeffb4379b6d32061ff95d554b2313fce4b1b`。同一 Release 列出 x86_64 DMG，但未在 Intel Mac 复验，不写入 pin；两个 Windows 槽位仅预览，均不返回下载资产；其他平台不支持。
- GitHub Release 为 `immutable: false`。tag URL **只作定位器**，不称其为 commit 不可变 URL；下载器只从清单起始 URL 发起 HTTPS 请求，最多跳转两次，仅限 GitHub 官方发布资产主机；在挂载前强校验完整 64 位小写 SHA-256，替换 tag 资产字节只会得到 `integrity_mismatch`。代码内另钉 `JSON.stringify(pins)` 的 `manifestSha256`；这不是上游签名。源码使用含完整 commit 的 `codeload` URL，下载归档 SHA-256 为 `fde57bcaa8b98d0b7d5fa2f50f5f8146e9b4711f7b5f41a6ac51bbf5f35fe361`。
- 对照 DMG 内 `skydive_agent/mcp_server.py`（`f4afed8ece700e2f91c56616313808f158c49d6fc94810eda3d7018ae5195b3f`）和 `actions/executor.py`（`f5aa64bc2aad9e4f4f75b6ebea3629411965a39e2d5ef9ab7422b1ec96cdf0b6`），与该提交归档同路径模块逐字节对齐；这不等于宣称整包可复现或每项构建输入均已追溯。
- 校验后只读挂载，仅从 `MiniSkydive.app/Contents/Resources/backend/python` 复制普通目录和文件至私有受管根：跳过符号链接，拒绝特殊文件、越界及超过 8192 项/768 MiB；退出卸载。凭 `current.json` 的参数和全树指纹复核后，使用 `python/bin/python3.12 -m skydive_agent.mcp_server`，不继承宿主 HOME 或配置，设置 `PYTHONDONTWRITEBYTECODE=1`。

在仓库根复验（序列化内容与原始文件字节是两个不同的摘要）：

```sh
node -e 'console.log(require("node:crypto").createHash("sha256").update(JSON.stringify(require("./packages/platform/src/miniskydive-releases.json"))).digest("hex"))'
# manifestSha256: 843b1da1ad95498ac643336d60587f01af07f92f156409001ada27649e6d2720
shasum -a 256 packages/platform/src/miniskydive-releases.json
# raw file: ef6da5407b25dbcae9352a5ef9a73c765e90b3e54d62df5ff71fdbd858330a55
```

制品复验仅在专门的取证步骤联网，不属于离线门禁。以下在仓库根下载并逐份对照清单，不解压或执行：

```sh
(
  set -eu
  mkdir -p .local
  scratch=$(mktemp -d .local/miniskydive-hash.XXXXXX)
  trap 'rm -rf "$scratch"' EXIT
  for key in source darwin-arm64; do
    url=$(node -p 'const p=require("./packages/platform/src/miniskydive-releases.json"); (process.argv[1]==="source"?p.source:p.assets[process.argv[1]]).url' "$key")
    sha=$(node -p 'const p=require("./packages/platform/src/miniskydive-releases.json"); (process.argv[1]==="source"?p.source:p.assets[process.argv[1]]).sha256' "$key")
    curl -fLsS --max-time 180 --proto '=https' --proto-redir '=https' --max-redirs 2 "$url" -o "$scratch/$key"
    printf '%s  %s\n' "$sha" "$scratch/$key" | shasum -a 256 -c -
  done
)
```

真机证据（Darwin arm64、Node 24.20.0、隔离测试档案）：安装器从官方 HTTPS 下载并校验 DMG；连续两个独立 MCP `initialize` 成功，每次确认关闭子进程、运行目录清理及已安装树指纹复验，无实际桌面动作。树指纹为 `b6f93bac8304d184001d9cb6b4df8cf5bfd097eb512ca8354ad425cc24b2eac6`（本次安装观测值，不是发布物校验和）。

| 现场项 | 状态 | 未跑原因与下一步 |
| --- | --- | --- |
| 锁屏 | **未验证** | 独立进程联调没有 PiOS 应用到 Node 适配器的原生见证链；接通后由现场人员锁定测试桌面，只验证调用被拒、无派发 |
| 密码框/安全输入 | **未验证** | 同上；现场人员聚焦无真实凭据的测试密码框，验证拒绝，不读取字段或输入密码 |
| 人工接管让权 | **未验证** | 同上；在授权测试窗口由现场人员手动移动或按键，核对取消、已发动作不重放、进程确认结束后才放回租约 |

以上状态不以离线注入快照或 MCP 握手替代。应用生产注册保持关闭；未打产品离线包、未换装 `/Applications/PiOS.app`。启用前须完成三项真机验收；若启用应用生产路径，再按总装流程离线打包、换装并验活。

### 升级前后不可破坏的安全不变量

1. **零修改上游源码**：不把上游文件拷贝进 PiOS 源码树，不对上游文件打本地补丁。
2. **外置护栏不可旁路**：锁屏拒绝、密码框/安全输入拒绝、敏感应用与标题拒绝、目标焦点漂移即停、人工键鼠介入即刻让权、全进程单操作者租约与脱敏审计，全部保持在 PiOS 层强制执行。
3. **4 工具封闭白名单与三项硬拒绝**：适配层仅放行经审计的 4 工具白名单；对绕过外置护栏的自主 **`computer_delegate`**、任意 **`save_path`** 写路径以及**非 `http(s)` 协议 URL** 始终硬拒绝。
4. **跨平台纯净边界**：`packages/tools/` 不得引入 macOS 专属 API 硬编码。

---

## 6 步快速跟升流程

### 第 1 步：上游差异与合规核查

在仓库外部的独立临时审查目录（切勿在 PiOS 工作区内）拉取或检视上游从基准提交 `9cd2a19eb423d320017a5c50df64576580139c64` 到目标提交 `<TARGET_COMMIT>` 的完整变更：

```sh
# 在独立临时目录审查上游差异（示例）
git log --oneline 9cd2a19eb423d320017a5c50df64576580139c64..<TARGET_COMMIT>
git diff --stat 9cd2a19eb423d320017a5c50df64576580139c64..<TARGET_COMMIT>
```

逐项完成以下 4 项审查并留档记录：

1. **许可与合规核查**：确认上游 `LICENSE` / `NOTICE` 仍为 `Apache-2.0`，核对是否新增非 Apache-2.0 兼容许可依赖（如 GPL/AGPL）或新的原生二进制组件。
2. **工具契约变更审计**：逐条核对上游暴露的 MCP 工具名、参数 Schema、返回结构、CLI 启动参数与默认端口/传输协议变化。
3. **风险面审计**：重点排查是否新增自主多步代理工具（类似 `computer_delegate`）、任意文件路径写入参数（类似 `save_path`）、剪贴板/系统命令执行、非 `http(s)` URL 打开或隐式外网遥测。
4. **平台兼容矩阵确认**：核实目标提交在 macOS（arm64 / x86_64）与 Windows 下的运行前置要求变化，判断是否需要同步调整平台状态字段。

> 若第 1 步发现不兼容许可变更、无法通过外置护栏封堵的高危行为或不可接受的新运行期前置依赖，**立即中止升级**并维持当前基线提交。

---

### 第 2 步：更新钉版清单 `packages/platform/src/miniskydive-releases.json`

确认第 1 步通过后，获取目标提交对应的官方不可变归档（必须使用完整 40 位 Commit SHA 的官方归档地址，**严禁使用 `main` 等浮动分支 URL**），并在本地计算完整 64 位小写 SHA-256 摘要：

```sh
shasum -a 256 <downloaded-archive-file>
```

更新 `packages/platform/src/miniskydive-releases.json` 中的对应字段：

- `commit` / `source`：完整 40 位目标提交 SHA、其对应的官方 HTTPS 源码归档与实测 64 位小写摘要；
- `assets`：只有复验过的可执行制品可填 URL、完整 SHA-256、归档及启动契约。使用 tag URL 时须披露其可变性、内容固定方式及与提交的对应证据；未验证槽位不填下载资产；
- `miniskydive-install.ts`：同步 `commit` 和 `manifestSha256`，用本节前述两条命令复验。

核查要点：清单 JSON 严禁夹带个人本机路径、临时代理地址或未核验镜像信任根，零尾随空格。

---

### 第 3 步：核对与对齐 PiOS 外置护栏适配层

对照第 1 步审计出的工具契约变更，逐行检查 `packages/platform/src/miniskydive-mcp.ts` 与 `packages/tools/src/miniskydive-adapter.ts`：

1. **确认封闭式 4 工具白名单**：
   - 仅允许经显式审计并纳入白名单的 4 个受控工具经适配层转发；
   - 上游任何新增工具默认处于**拒绝（deny-by-default）**状态，未经过安全评审与专门立项绝不扩窗。
2. **确认三项硬拒绝不退化**：
   - **`computer_delegate`**（及任何同类自主越权代理入口）：在到达上游前直接硬拒绝；
   - **任意 `save_path`**（含相对路径穿越、符号链接逃逸或指向受控暂存区外路径）：在参数校验层硬拒绝；
   - **非 `http(s)` URL**（如 `file://`、`javascript:`、`data:`、`applescript://` 等协议）：在协议白名单校验层硬拒绝。
3. **确认 PiOS 外置护栏全链路生效**：
   - 每次调用前后仍完整经过 `HostWitness` 状态核验（锁屏、密码框/安全输入、敏感应用/标题、焦点一致性、人工键鼠介入抢占）与全进程单操作者租约；
   - 返回载荷与日志仍经过敏感信息脱敏，避免泄漏窗口密码或凭据。
4. **确认跨平台抽象不污染**：
   - 确认 `packages/tools/` 未新增任何 macOS 专属 API 硬编码，Windows 契约槽位保持可编译一致。

---

### 第 4 步：离线全量回归验证

在隔离临时环境中离线（`PIOS_OFFLINE=1`，不触发真实外网下载）依次跑通以下测试与全量门禁：

1. **定向回归单测**（核实安装器、适配层与外置护栏全绿）：
   - `miniskydive-install` 相关测试：验证 SHA-256 校验失败拒绝、归档路径穿越拦截、独立隔离运行根与原子暂存逻辑；
   - `miniskydive-adapter` 相关测试：验证 4 工具白名单放行，以及 `computer_delegate`、任意 `save_path`、非 `http(s)` URL 的硬拒绝；
   - `host-guardrail` 相关测试：验证锁屏、密码框/安全输入、敏感窗口、焦点漂移、人工键鼠介入让权与单操作者租约。
2. **仓库全量离线门禁**：
   ```sh
   export PIOS_OFFLINE=1 npm_config_offline=true
   npm run stage:desktop
   npm run check
   git diff --check
   ```
3. **原生 Rust 探针检查**（如同步调整了 `HostWitness` 契约或探针代码）：
   ```sh
   cd apps/desktop/src-tauri
   cargo check --offline
   RUST_TEST_THREADS=1 cargo test --offline
   cargo clippy --offline --all-targets -- -D warnings
   ```

> 要求：0 失败、0 跳过、Rust Clippy 0 警告；若需实机联调新版本归档，必须在独立测试档案中进行，并如实记录离线门禁与实机验证各自的结果边界。

---

### 第 5 步：同步三方署名与工程文档

测试全绿后，同步更新以下文档，确保代码、清单与对外合规声明完全一致：

1. **`NOTICE`**：刷新 `MiG-NJU/MiniSkydive` 的 `Pinned Baseline Commit` 及任何新增/变更的上游三方许可声明；
2. **`docs/THIRD_PARTY_AND_PROVENANCE.md`**：更新 MiniSkydive 章节的固定提交 SHA、接入边界与任何变更说明；
3. **`docs/HANDOFF.md`、`docs/ROADMAP.md` 与 `docs/MODULES.md`**：记录本次跟升提交、回归测试结果与实机验证状态；
4. **`docs/MINISKYDIVE_UPGRADE_SOP.md`**：将本文档顶部「当前钉死基准提交」同步更新为新基线 SHA。

---

### 第 6 步：受控发布与秒级回退机制

#### 受控隔离部署（原子切换）

- PiOS 受管安装器始终在私有隔离运行根下为新提交创建独立版本目录进行解压与 SHA-256 校验（确认零符号链接逃逸与关键入口完整）；
- 安装器校验入口与全树指纹，分别原子发布版本目录及 `current.json`，指针发布失败则移回暂存区；发布给应用用户之前另做真实握手及真机护栏验收；
- 升级过程绝不触碰宿主机用户目录、全局 Python 环境或其他桌面软件数据。

#### 异常秒级回退

若升级在试运行或验收阶段出现异常（协议不兼容、进程拉起失败、护栏误判或回归告警），按以下 3 步秒级回退：

1. **代码与钉版清单回退**：
   ```sh
   git revert <upgrade-commit-sha>
   ```
   立即将 `packages/platform/src/miniskydive-releases.json`、适配层与文档恢复至上一个已验证稳定基线；如回到 Phase 1 源码 pin，不启用后端。
2. **隔离运行根清理与切回**：
   - 通过 PiOS 受管生命周期优雅停止当前异常 MiniSkydive 子进程并释放单操作者租约；
   - 仅用已验证的上一版本安装机制恢复；没有可执行基线时继续拒绝调用。确认进程退出并卸载磁盘映像后，按受管生命周期清理故障版本；未确认卸载时不递归删除。
3. **回退后健康复核**：
   - 运行离线门禁 `npm run check`（及定向 `miniskydive-*` / `host-guardrail` 单测）确认恢复全绿，并复核外置护栏状态探针正常响应。

---

## 升级 PR 速查清单

- [ ] 第 1 步：完成上游 `git diff`、Apache-2.0 许可与风险面审计，无上游源码内嵌或补丁
- [ ] 第 2 步：`packages/platform/src/miniskydive-releases.json` 已更新 40 位固定 commit、不可变源码 URL、可执行物内容 pin 与 `manifestSha256`
- [ ] 第 3 步：`miniskydive-mcp.ts` / `miniskydive-adapter.ts` 保持 4 工具封闭白名单，硬拒绝 `computer_delegate`、任意 `save_path` 与非 `http(s)` URL
- [ ] 第 4 步：定向单测 + `npm run stage:desktop && npm run check` +（按需）Rust 离线检查全绿
- [ ] 第 5 步：`NOTICE`、`docs/THIRD_PARTY_AND_PROVENANCE.md`、`docs/HANDOFF.md` 与本文档基线同步更新
- [ ] 第 6 步：确认原子切换与故障目录清理回退路径可用
