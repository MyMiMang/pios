# PiOS · 派司

[![License: Apache-2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)

**本地优先、物理隔离的桌面 AI Agent OS。**

PiOS 是一个面向个人与小团队的本地桌面智能体操作系统：以三层组织协同（前台接待 → 总控大脑立项终审 → 专属小组/专员隔离分支执行）为核心，内置零魔改官方 Pi SDK（`@earendil-works/pi-coding-agent@1.10.0`），并按需提供带外置硬护栏的受控本机自动化、独立预览浏览器、零目录挂载的隔离助理电脑以及可选本地语义记忆。

---

## 核心特性

- **三层组织协同与 Git 隔离交付**：前台负责快速沟通与熟活交办，总控大脑负责立项、拆解与终审，专属小组在独立 Git worktree 分支并行执行并通过 diff 审查后合入，结果可追溯、可回滚。
- **官方无改版 Pi SDK 底座**：`packages/pi-adapter` 封装无改版 `@earendil-works/pi-coding-agent@1.10.0` 与 `@earendil-works/pi-ai@1.10.0`，支持直连 API 与多渠道受管 CLI 隔离运行、私有 MCP、多文件 `SKILL.md` 技能与提示词模板。
- **按需扩展的受控自动化与隔离助理电脑**：
  - 可选开启本机桌面自动化（CUA / MiniSkydive 隔离适配层），所有安全护栏均外置在 PiOS 层强制执行；
  - 独立内置浏览器支持实时预览与敏感页人工接管；
  - 零目录挂载的独立助理电脑支持安全双向文件互传；
  - 可选本地语义记忆（Hindsight 1.3.0 + uv 0.13.7 + FlashRank 0.2.10），按需受管安装，不默认静默拉取。
- **原生桌面体验**：Tauri v2 壳 + React 19 极简工作台，支持浅/深双主题、窄屏自适应、中文输入法防误发与离线剪贴板兼容。

---

## 设置 › 模型与连接

- **一个账号额度用尽时**，开启自动切换后，派司会在同一渠道按顺序找能运行原模型的健康账号。只有配置就绪、有验证依据且不在冷却中的账号才能接手（允许匿名的 API 不要求登录）。未验证、已登出、资格校验未通过或本轮已试过的账号直接跳过，不占重试次数。没有可用备用号时会保留额度、登录或资格等实际原因，不把已识别的上游错误记成“未交付”（`missing_delivery`）。已输出正文或无法保证工具不会重复执行时，不自动重发。
- **首选看顺序，余量决定能否接手。** 手选账号优先；重新排序后按新顺序。备用号只是临时接手，首选冷却到期或复查确认可用后，下次请求会自动回到它。例如 `main` 排在第一且可用时，即使上次用了 `account-2`，下次也先用 `main`。两个账号都有余量时，不因周额度百分比高低反复切号。关闭自动切换后只尝试首选。
- **任务运行中也能保存配置。** 普通编辑保存成功即写入本机，已经发出的请求按原配置快照跑完，新请求自动用新配置，不必先停任务。主动切换账号仍按你选择的等待或取消方式处理。若另一项保存或切号正在提交，稍等片刻再试；若配置版本已变，先刷新核对再保存。

## 对话协同与交付回执

- **运行中插话与排队可靠送达**：前台、总控大脑与小组直聊在执行过程中发出的插话或排队消息均先落入本机账本并即时上屏；按通道能力立即插话、追加排队或收尾自动续跑，绝不静默丢消息；发送失败时完整回填输入草稿与附件。
- **项目结项自动回执与交付核验**：项目在单组直交或总控终审完成后，自动在源话题底部呈现结项回执卡片并唤醒前台回报，基于本机只读核验如实给出分支提交、是否已推 `origin/main` 与离线包路径，未完成项直接写明缺口且绝不阻断同仓排队接力。

## 平台支持矩阵

我们如实披露各平台的真实实现状态，不将路线图或契约槽位宣传为已完成能力：

| 平台 | 当前状态 | 真实能力边界 |
| --- | --- | --- |
| **macOS**（Apple Silicon / Intel） | **完整原生支持** | Tauri v2 桌面壳、TCC（辅助功能 / 屏幕录制）权限预检、CoreGraphics / Carbon 毫秒级安全状态探针（锁屏、密码框/安全输入、敏感窗口、焦点漂移、人工键鼠抢占）、CUA 与 MiniSkydive 钉版隔离适配层及离线打包。 |
| **Windows** | **Preview 路线** | 已建立跨平台抽象层（`HostWitness` / `HostExecutionBackend`）与 `win32_witness.rs` 契约槽位，保证 `packages/tools/` 零 macOS 专属 API 硬编码；原生 Win32 安全桌面、UI Automation 与 Raw Input 实机验证在下一阶段推进。 |
| **Linux** | **开发 / 实验性** | 提供实验性 X11 探针与开发态调试支持，尚未完成多桌面环境（Wayland/X11）与发行版打包验收。 |

---

## 四条不可妥协的安全底线

1. **物理与凭据隔离**
   - PiOS 使用完全独立的私有数据根、SQLite 账本、独占写锁与受管 CLI 运行目录，绝不与其他软件混用数据目录、活跃数据库或账号会话。
   - 严禁明文密钥或系统凭据落盘与外泄；所有运行态日志与审计记录均执行脱敏。
2. **外置本机操控护栏**
   - 全部本机自动化护栏由 PiOS 独立外置执行，不信任上游自动化后端的自检：锁屏拒绝、密码框/安全输入拒绝、敏感应用与标题拒绝、目标焦点一变即停、检测到人工键鼠介入即刻让权、全进程单一时段单操作者租约。
   - 在 MiniSkydive 适配层严格执行 4 工具白名单，**硬禁绕过护栏的自主 `computer_delegate`、任意 `save_path` 以及非 `http(s)` 协议**。
3. **显式审批与零私自换模**
   - 高风险外发（邮件/外部消息）与越权写操作采用单次绑定事项、版本、动作与有效期的显式审批，拒绝将自然语言当成执行票据。
   - **严禁系统或模型静默降级或私自切换模型**：上游 5xx / 429 / 闪断只允许同模型有界重试或同渠道同模型切号。开启轮换且能安全重试时，单号额度用尽先找可用备用号；项目确认整条渠道都耗尽或持续限流时，交由用户决定是否换模型。
4. **离线可复验与无后台静默更新器**
   - 受管外部组件（`cua-driver`、`MiniSkydive`、`uv`）全部采用不可变版本与完整 64 位 SHA-256 校验；上游源码零修改。
   - 桌面端默认关闭自动更新器（`createUpdaterArtifacts: false`），不内置远程发布源；桌面壳与本地侧车仅在 `127.0.0.1` 回环通信并执行双向 HMAC 验签。

---

## 权限与未公证安装说明（macOS）

> **诚实披露**：当前开源预览阶段构建的 `PiOS.app` **尚未经过 Apple Developer ID 签名与 Apple 公证（Notarization）**。

如果你选择安装本地构建包或预编译预览包，请按以下安全流程操作：

1. **先做完整性校验（推荐直接从源码本地离线构建）**
   ```sh
   shasum -a 256 PiOS.app/Contents/MacOS/pios-desktop
   ```
   若下载了社区或自构建归档包，先比对发布页或构建日志提供的完整 SHA-256 摘要，摘要不一致请立即中止安装。
2. **首次打开与 Gatekeeper 处理**
   - 首次运行未公证应用时，macOS Gatekeeper 会拦截提示。请在确认包体来源可信、SHA-256 核对无误后，前往 **系统设置 → 隐私与安全性** 点击「仍要打开」。
   - **严禁关闭 SIP（System Integrity Protection）或全局关闭 Gatekeeper（`spctl --master-disable`）**。
3. **本机自动化所需系统权限（仅按需授予）**
   - 仅当你希望使用本机操控能力时，才需要前往 **系统设置 → 隐私与安全性** 手动勾选授予 PiOS：
     - **辅助功能（Accessibility）**：用于受控控件读取与获准输入操作；
     - **屏幕录制（Screen Recording）**：用于窗口标题校验与受控界面感知。
   - 若不开启本机操控，PiOS 的对话、多小组代码协同与离线工具无需授予上述两项权限。

---

## 快速开始与离线复验

### 环境要求

- **Node.js**：`24.12–24.x`（使用原生可擦除 TypeScript 支持与 `npm workspaces`，无需全局 TS 加载器）
- **Rust 工具链**（仅构建/检查桌面壳时需要）：与 Tauri v2 匹配的 Rust / Cargo 与平台前置库
- **隔离缓存约定**：在独立工程根目录运行，将临时测试目录与离线缓存留在仓库 `.local/` 下，避免读写个人日常档案

### 离线安装、暂存与全量检查

```sh
# 1. 离线安装工作区依赖（不联网、不执行生命周期脚本）
npm ci --offline --ignore-scripts --no-audit --no-fund

# 2. 为桌面侧车暂存本地 Node 运行时、必要源文件与开发图标
npm run stage:desktop

# 3. 串行执行全量门禁：check:static -> check:isolation -> typecheck -> test -> build
npm run check
```

> 说明：
> - 测试全程离线运行，自动创建独立临时数据根、短命子进程与 `127.0.0.1` 回环替身，**不消耗任何真实模型额度**。
> - 控制台前端可单独检查：`npm run typecheck -w @pios/console && npm run build -w @pios/console`。
> - 仅在浏览器中打开控制台页面时不会探测本机端口，而是提示通过桌面壳启动。

### Rust / Tauri v2 桌面壳验证

在前端构建与 `npm run stage:desktop` 完成后，且离线 Cargo 依赖就绪时执行：

```sh
cd apps/desktop/src-tauri
cargo check --offline
cargo test --offline
cargo clippy --offline --all-targets -- -D warnings
```

> **分发边界提醒**：开发态暂存（`stage:desktop`）不等于可公开再分发的正式安装包。正式对外分发二进制前，须另行完成完整三方许可文本随包打包（特别是 `ring 0.17` 的 BoringSSL / ISC / OpenSSL 条款与各传递依赖）、代码签名、公证及安装/卸载验证。

---

## 核心文档导航

| 文档 | 说明 |
| --- | --- |
| [AGENTS.md](AGENTS.md) | 仓库工程规则、代码体量与隔离红线 |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | 系统边界、进程隔离与双向 HMAC 握手协议 |
| [docs/DESIGN_LANGUAGE.md](docs/DESIGN_LANGUAGE.md) | 桌面界面设计规范与零重排动画约束 |
| [docs/ROADMAP.md](docs/ROADMAP.md) | 能力矩阵、未验证边界与迭代路线图 |
| [docs/HANDOFF.md](docs/HANDOFF.md) | 全栈接线、迁移摘要与实测证据记录 |
| [docs/MODULES.md](docs/MODULES.md) | 模块职责与源码/测试索引 |
| [docs/THIRD_PARTY_AND_PROVENANCE.md](docs/THIRD_PARTY_AND_PROVENANCE.md) | 第三方组件来源、固定摘要与许可核对边界 |
| [docs/MINISKYDIVE_UPGRADE_SOP.md](docs/MINISKYDIVE_UPGRADE_SOP.md) | MiniSkydive 零修改上游的 6 步快速跟升与回退 SOP |
| [CONTRIBUTING.md](CONTRIBUTING.md) | 开源贡献流程、工程红线与 PR 自查标准 |
| [SECURITY.md](SECURITY.md) | 安全漏洞私密披露流程与响应边界 |
| [LICENSE](LICENSE) / [NOTICE](NOTICE) | Apache-2.0 许可证与完整三方开源署名 |

---

## 许可证

本项目以 [Apache License, Version 2.0](LICENSE) 开源。完整的第三方组件署名与分发许可提示见 [NOTICE](NOTICE)。
