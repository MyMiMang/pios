# 贡献指南（Contributing to PiOS）

感谢你关注并参与 PiOS 的建设。提交 Issue 或 Pull Request 前，请先阅读本指南以及仓库根目录的 [AGENTS.md](AGENTS.md)。

---

## 一、开发环境要求

- **Node.js**：`24.12–24.x`（启用 `npm workspaces`，原生执行可擦除 TypeScript）
- **Rust / Cargo**（涉及桌面壳 `apps/desktop/src-tauri/` 时需要）：支持 Tauri v2 的 Rust 工具链及平台系统依赖
- **隔离开发约定**：
  - 缓存、临时文件与测试档案统一放在本仓 `.local/` 下；
  - 严禁在测试中读写用户真实主目录、真实应用配置或调用付费模型接口。

---

## 二、不可违背的工程红线

所有合入 `main` 的变更必须同时满足以下约束（多数已纳入自动门禁）：

1. **单文件体量 ≤ 600 行**：除锁文件（`package-lock.json`、`apps/desktop/src-tauri/Cargo.lock`）外，全部源码与文档文件严格 `<= 600` 行；超长文件必须按职责拆分。
2. **严格 TypeScript**：启用 `strict: true`，**零显式 `any`**，禁止添加绕过类型检查的注释。
3. **零尾随空格**：所有受检文件禁止行尾空格或制表符（`git diff --check` 必须通过）。
4. **零未登记运行期依赖**：
   - `packages/{contracts,platform,runtime,company,tools,learning}` 保持零第三方运行期 npm 依赖；
   - 官方 Pi SDK（`@earendil-works/pi-coding-agent`、`@earendil-works/pi-ai`）仅允许在 `packages/pi-adapter/src/*.ts` 中导入，严禁修改 `node_modules` 内上游代码；
   - 新增或变更任何 Rust / npm / 受管下载外部组件，必须同步登记来源、版本、许可与接入边界至 [NOTICE](NOTICE) 与 [docs/THIRD_PARTY_AND_PROVENANCE.md](docs/THIRD_PARTY_AND_PROVENANCE.md)。
5. **上游零修改与跨平台抽象**：
   - 严禁修改上游 `MiG-NJU/MiniSkydive` 源码；升级须严格遵循 [docs/MINISKYDIVE_UPGRADE_SOP.md](docs/MINISKYDIVE_UPGRADE_SOP.md)。
   - `packages/tools/` 禁止硬编码 macOS 专属 API，保持 `HostWitness` / `HostExecutionBackend` 跨平台边界。
6. **SQLite 迁移只追加**：既有迁移版本与校验和永久只读，新增表结构只能向后追加新版本并补齐迁移回归测试。
7. **模块边界与无副作用导入**：可复用模块 `import` 时不得建目录、开库、读账号、监听端口或启动后台任务；新增模块须登记在 [docs/MODULES.md](docs/MODULES.md)。
8. **前端设计与性能红线**（详见 [docs/DESIGN_LANGUAGE.md](docs/DESIGN_LANGUAGE.md)）：
   - 单区域容器嵌套 ≤ 1 层；
   - 零布局重排 CSS 动画（禁止对 `width/height/max-height/top/left/right/bottom/margin/padding/font-size/border-width/all` 做 `transition` 或 `@keyframes`）；
   - 零原生 `<select>`、零危险 HTML 注入、前端主包 `< 500 kB`。
9. **隐私与隔离底线**：
   - 严禁提交真实 API Key、Token、私钥或个人路径（如 `/Users/<username>/...`）；
   - 严禁触发 `scripts/check-isolation.mjs` 的禁止标识、禁用端口或静默更新器配置。

---

## 三、本地离线复验命令

提交 PR 前，请在本地独立环境中串行运行以下离线检查，并在 PR 描述中如实附带真实输出：

```sh
# 安装与暂存（离线）
npm ci --offline --ignore-scripts --no-audit --no-fund
npm run stage:desktop

# 全量 Node / TS / 隔离 / 测试 / 前端构建门禁
npm run check

# 空白与补丁卫生检查
git diff --check
```

若改动涉及 `apps/desktop/src-tauri/` 或跨平台探针，请额外运行 Rust 离线检查：

```sh
cd apps/desktop/src-tauri
cargo check --offline
cargo test --offline
cargo clippy --offline --all-targets -- -D warnings
```

> **如实汇报原则**：未运行、跳过或因缺少本地工具链未能执行的检查必须在 PR 中明确写明原因，绝不可声称通过。

---

## 四、PR 自查清单

提交 Pull Request 时，请确保完成 `.github/PULL_REQUEST_TEMPLATE.md` 中的全部检查项：

- 变更聚焦单一目标，避免无关重构混入同一 PR；
- 新功能与缺陷修复均附带离线自动化回归测试（串行、独立临时目录、回环替身）；
- 单文件 `<= 600` 行、零 `any`、零尾随空格、静态与隔离检查全绿；
- 已检查无真实密钥、凭据或本机个人用户名路径残留；
- 涉及模块增删、架构边界或第三方依赖时，已同步更新对应文档与 `NOTICE`。

---

## 五、安全漏洞与敏感报告

如果你发现了安全漏洞（如隔离逃逸、凭据泄露、本机护栏绕过等），**请勿通过公开 Issue 或 PR 提交**，请严格按照 [SECURITY.md](SECURITY.md) 的私密渠道报告。

---

## 六、开源贡献许可声明（Apache-2.0）

根据本仓库 [LICENSE](LICENSE)（Apache License, Version 2.0）第 5 条（Submission of Contributions），除非你在提交时以书面形式明确另行声明，否则你向本项目有意提交的所有代码、文档或其他贡献均默认在 **Apache License, Version 2.0** 条款下授权，不附加任何额外条款或条件。
