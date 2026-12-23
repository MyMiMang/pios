# MiniSkydive 6 步快速跟升 SOP

本文档规定 PiOS 跟升上游 **MiG-NJU/MiniSkydive** 版本的标准操作流程（SOP）。
所有升级操作必须严守一条根本前提：**绝不修改、补丁、分叉或向本仓内嵌上游 MiniSkydive 源码**；PiOS 仅通过钉死提交清单 + SHA-256 校验 + 私有隔离运行根 + 外置安全护栏适配层受控接入。

---

## 基线元数据

| 字段 | 当前基线值 |
| --- | --- |
| 上游仓库 | `https://github.com/MiG-NJU/MiniSkydive` |
| 上游许可证 | `Apache-2.0` |
| 当前钉死基准提交 | `1d828838ad9a9900a343149898f28bd771608701` |
| 钉版清单文件 | `packages/platform/src/miniskydive-releases.json` |
| 外置护栏适配层 | `packages/tools/src/miniskydive-mcp.ts`、`packages/tools/src/miniskydive-adapter.ts` |
| 跨平台护栏边界 | `HostWitness` / `HostExecutionBackend`（macOS 原生 Rust 探针 + Windows `win32_witness.rs` 契约槽位） |

### 升级前后不可破坏的安全不变量

1. **零修改上游源码**：不把上游文件拷贝进 PiOS 源码树，不对上游文件打本地补丁。
2. **外置护栏不可旁路**：锁屏拒绝、密码框/安全输入拒绝、敏感应用与标题拒绝、目标焦点漂移即停、人工键鼠介入即刻让权、全进程单操作者租约与脱敏审计，全部保持在 PiOS 层强制执行。
3. **4 工具封闭白名单与三项硬拒绝**：适配层仅放行经审计的 4 工具白名单；对绕过外置护栏的自主 **`computer_delegate`**、任意 **`save_path`** 写路径以及**非 `http(s)` 协议 URL** 始终硬拒绝。
4. **跨平台纯净边界**：`packages/tools/` 不得引入 macOS 专属 API 硬编码。

---

## 6 步快速跟升流程

### 第 1 步：上游差异与合规核查

在仓库外部的独立临时审查目录（切勿在 PiOS 工作区内）拉取或检视上游从基准提交 `1d828838ad9a9900a343149898f28bd771608701` 到目标提交 `<TARGET_COMMIT>` 的完整变更：

```sh
# 在独立临时目录审查上游差异（示例）
git log --oneline 1d828838ad9a9900a343149898f28bd771608701..<TARGET_COMMIT>
git diff --stat 1d828838ad9a9900a343149898f28bd771608701..<TARGET_COMMIT>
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

- `pinnedCommit`：更新为完整 40 位目标提交 SHA；
- 归档 URL：更新为与该固定提交一一对应的官方 HTTPS 归档地址；
- `sha256`：更新为上述实测 64 位小写十六进制摘要；
- 平台状态字段：诚实标注各平台支持状态（macOS 支持态、Windows Preview/契约状态、Linux 实验态），不虚标未实测平台。

核查要点：清单 JSON 严禁夹带个人本机路径、临时代理地址或未核验镜像信任根，零尾随空格。

---

### 第 3 步：核对与对齐 PiOS 外置护栏适配层

对照第 1 步审计出的工具契约变更，逐行检查 `packages/tools/src/miniskydive-mcp.ts` 与 `packages/tools/src/miniskydive-adapter.ts`：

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
   npm run stage:desktop
   npm run check
   git diff --check
   ```
3. **原生 Rust 探针检查**（如同步调整了 `HostWitness` 契约或探针代码）：
   ```sh
   cd apps/desktop/src-tauri
   cargo check --offline
   cargo test --offline
   cargo clippy --offline --all-targets -- -D warnings
   ```

> 要求：0 失败、0 跳过、Rust Clippy 0 警告；若需实机联调新版本归档，必须在独立测试档案中进行，并如实记录离线门禁与实机验证各自的结果边界。

---

### 第 5 步：同步三方署名与工程文档

测试全绿后，同步更新以下文档，确保代码、清单与对外合规声明完全一致：

1. **`NOTICE`**：刷新 `MiG-NJU/MiniSkydive` 的 `Pinned Baseline Commit` 及任何新增/变更的上游三方许可声明；
2. **`docs/THIRD_PARTY_AND_PROVENANCE.md`**：更新 MiniSkydive 章节的固定提交 SHA、接入边界与任何变更说明；
3. **`docs/HANDOFF.md`**（及必要时 `docs/MODULES.md`）：记录本次跟升提交、回归测试结果与实机验证状态；
4. **`docs/MINISKYDIVE_UPGRADE_SOP.md`**：将本文档顶部「当前钉死基准提交」同步更新为新基线 SHA。

---

### 第 6 步：受控发布与秒级回退机制

#### 受控隔离部署（原子切换）

- PiOS 受管安装器始终在私有隔离运行根下为新提交创建独立版本目录进行解压与 SHA-256 校验（确认零符号链接逃逸与关键入口完整）；
- 仅在完整性校验与启动探针自检全部通过后，原子切换当前生效版本指针指向新隔离运行根；
- 升级过程绝不触碰宿主机用户目录、全局 Python 环境或其他桌面软件数据。

#### 异常秒级回退

若升级在试运行或验收阶段出现异常（协议不兼容、进程拉起失败、护栏误判或回归告警），按以下 3 步秒级回退：

1. **代码与钉版清单回退**：
   ```sh
   git revert <upgrade-commit-sha>
   ```
   立即将 `packages/platform/src/miniskydive-releases.json`、适配层与文档恢复至上一个已验证稳定基线（当前为 `1d828838ad9a9900a343149898f28bd771608701`）。
2. **隔离运行根清理与切回**：
   - 通过 PiOS 受管生命周期优雅停止当前异常 MiniSkydive 子进程并释放单操作者租约；
   - 将受管版本指针切回上一已校验基线目录，删除故障版本的独立隔离运行子目录，防止残留脏状态。
3. **回退后健康复核**：
   - 运行离线门禁 `npm run check`（及定向 `miniskydive-*` / `host-guardrail` 单测）确认恢复全绿，并复核外置护栏状态探针正常响应。

---

## 升级 PR 速查清单

- [ ] 第 1 步：完成上游 `git diff`、Apache-2.0 许可与风险面审计，无上游源码内嵌或补丁
- [ ] 第 2 步：`packages/platform/src/miniskydive-releases.json` 已更新 40 位固定 Commit、不可变 URL 与 64 位 SHA-256
- [ ] 第 3 步：`miniskydive-mcp.ts` / `miniskydive-adapter.ts` 保持 4 工具封闭白名单，硬拒绝 `computer_delegate`、任意 `save_path` 与非 `http(s)` URL
- [ ] 第 4 步：定向单测 + `npm run stage:desktop && npm run check` +（按需）Rust 离线检查全绿
- [ ] 第 5 步：`NOTICE`、`docs/THIRD_PARTY_AND_PROVENANCE.md`、`docs/HANDOFF.md` 与本文档基线同步更新
- [ ] 第 6 步：确认原子切换与故障目录清理回退路径可用
