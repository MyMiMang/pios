# 第三方与来源记录

## 规格和只读基线

- 产品规格：`pios-v1-master-spec.md`，v1.0-spec-r1；架构依据：`ai-company-os-clean-slate-blueprint.md` 第 1、2、3、5 节。二者仅为设计输入，不是构建依赖。
- 对照项目 Pi Assistant：只读工作树 `wt-release-beta129`，提交 `bd9e36ea6c4cc43f4985e68107d5c255872e5654`。参考 `packages/shared/src/hard-guard.ts:169–177` 的目录边界与自身数据保护思路，在本仓重新实现为 `packages/platform/src/hard-guard/`。不移植命令执行、产品设置、数据迁移或服务入口；无运行期导入、Git 关联、旧配置或历史数据复制。
- 改造：拒绝优先，不保留“允许路径”越过产品保护的例外；加入双产品、凭据、设备名、路径规范化、符号/硬链接、明确工作区与保护根交集检查。旧品牌、命名空间和端口仅作为负向规则，在精确列出的规则文件、此文档和测试夹具中允许出现。未导入原项目安装器、发布公钥、模型登录或旧 SDK。

## 依赖来源与分发边界

| 组件 | 本阶段用途与来源 | 许可核对边界 |
| --- | --- | --- |
| Node 24.20.0 | 本机开发运行时、内置 SQLite、HTTP、密码学、测试 | Node 主体 MIT，包含多种第三方条款；SQLite 核心为公有领域。开发暂存取正在使用的本机二进制及匹配的动态库，并非官方可移植分发 |
| React、React DOM 19.3.0 | 控制台 UI | MIT |
| TypeScript 5.9.3、Vite 8.3.4 | 静态分析和前端构建 | 分别 Apache-2.0、MIT |
| @types/node 26.6.5、@types/react 与 @types/react-dom 19.3.0 | 编译期声明 | MIT；声明版本不代表真实运行时版本 |
| Tauri 2、tauri-build、serde、serde_json、reqwest、hex、ring | Rust 侧配置、序列化、限回环 HTTP、随机数与 HMAC | 清单声明，不代表已解析/下载；以未来锁定的版本和实际 NOTICE 为准，尤其 ring 所含多来源代码 |

npm 直接版本和所需传递项的归档元数据来自基线锁文件的依赖子集，保留 registry URL 与完整 integrity，以独立工作区根和本地归档缓存离线安装。不链接旧项目依赖。合并锁文件排版不改变条目内容。没有对上游包打补丁。开发图标由本仓程序绘制，不引用外部品牌素材。

正式分发前必须生成、复核 Rust 锁文件和各平台完整物料清单，锁定独立运行时来源及校验值，随包携带实际许可与第三方声明，验证动态库路径、签名、公证、安装与卸载。此页是工程来源记录，不是全量法律审计或分发许可保证。

## M3 · 渠道纯逻辑与协议出处

下表均以只读基线 `wt-release-beta129@bd9e36ea6c4cc43f4985e68107d5c255872e5654` 为坐标。路径中的 `S/` 表示 `packages/server/src/`，`A/` 表示其中的 `cli-agents/`，`R/` 表示本仓 `packages/runtime/src/`。按功能白名单重新实现，不是目录复制，也不将基线作为运行、构建或测试依赖。

| 对照文件与行段 | 本仓落点与差异 |
| --- | --- |
| `S/agent-runtime/model-selection.ts:19–80`、`A/agy-models.ts:16–103`、`packages/shared/src/thinking-levels.ts:4` | `R/catalog.ts`：保留明确选档不降级、旧变体冲突拒绝、无基础款时的偏好序；以显式目录和平台求解，去掉全局默认、名称猜测与旧配置读取 |
| `S/pi-adapter/fast-mode.ts:1–23,92–117,130–160` | `packages/contracts/src/runtime.ts`、`R/{session,api-response,codex}.ts`：拆分请求、实发、可信终态，逐次计量；混合或缺失证据不臆断 |
| `A/agy-acp-profile.ts:61–74,100–128`、`A/agy-account-gate.ts:1–22`、`A/agy-acp-candidate.ts:83–116,122–174`、`A/agy-acp-adapter.ts:159–169` | `R/{antigravity,settings,session}.ts`、`packages/platform/src/runtime-files.ts`：仅官方档案，账户代次与租约绑定，隔离创建修订、撤销、60,000 字符边界。没有刷新令牌导入、共用主目录或旧账号迁移 |
| `A/native-env.ts:21–69`、`A/native-mcp.ts:7–13`、`A/acp-process.ts:277–352,403` | `R/{cli-child,mcp,acp}.ts`：只保留必要协议字段、HTTP 头数组和初始化顺序；反向约束：不继承用户环境、不连接真实钥匙串、不允许原生提权、终端或文件回调。桥令牌只对当次尝试有效 |
| `S/pi-adapter/cli-models/codex.ts:90–158`、`A/codex-hub.ts:122–144,278–296`、`A/codex-events.ts:67–153` | `R/codex.ts`：参考 app-server 握手、能力查询、扩展档、动态工具与终态字段。一个尝试一个私有进程和线程，不复用共享 Hub，不靠全局重启取消请求 |
| `A/launch.ts:122–151`、`A/opencode-launch.ts:4–18,34–44,64–107` | `R/{claude-code,opencode}.ts`：参考流式 JSON 与 ACP 参数；临时配置和已授权工具从宿主生成，不发现系统 CLI，不加载项目插件或继承旧目录 |

- 直接 HTTP 协议编解码、固定出口、中继、公司调度、业务命令双向签名及离线协议替身为本仓实现。未引入厂商 SDK、运行时 npm 依赖、Rust 依赖或预制账号。基线为用户指定的内部工程参考，不推定其可按任意开源许可证再分发。
- 外部程序 agy、Codex、Claude Code、OpenCode 和系统 macOS 沙箱工具均不随本次提交提供；只定义受管启动与通信边界，未下载或运行商业客户端。正式分发如需随包提供，必须分别核对当时授权、版本、来源、签名和完整性。API 使用条款、远端数据留存与可用性由所配服务决定。
- 自动化验收使用 Node 24 内置 HTTP、TLS、事件、子进程、密码学和 SQLite，服务只监听本地回环；macOS 限网测试只运行由本仓提供的假 CLI。协议测试不等于供应商实机认证。

## M4 · 工具边界和适配器来源

- 规格：用户指定的 `pios-m4-m5-and-integration-spec.md` 第二节（v1.0-m4m5-r1）。内部基线为本仓 `main@f355b9f6e4b097e6f79f99e97690f49474982844`。本阶段没有从外部仓库引入实现代码、补丁、编译物、浏览器档案、登录材料或插件，也没有安装或调整第三方包。
- 本仓复用：`packages/platform/src/{writer,hard-guard/index,runtime-files}.ts` 的独占句柄、路径逐段检查和实例尝试布局，扩展为 `tool-files.ts`。沿用 `packages/company/src/{approvals,control,ledger}.ts` 的领用事务与关闸语义、`packages/runtime/src/{policy,session}.ts` 的岗位与账号围栏、`apps/desktop/gateway.ts` 的宿主分派。`packages/runtime/src/cli-egress.ts` 仅作为固定出口纪律参考，工具包不导入运行时。
- `@pios/tools` 为私有工作区模块，只依赖本仓平台与契约。锁文件只登记该本地包及其本地链接、桌面包对本仓运行时与工具的依赖；未改任何第三方版本、完整性或下载地址。测试解析钩子只作用于本仓包，不替换第三方 SDK。
- 执行与协议实现来自本仓：Node 24 内置文件、密码学、HTTP、子进程、SQLite 与权限模型；macOS 使用系统提供的 `/usr/bin/sandbox-exec` 与本仓拒绝优先的配置，未复制系统工具。沙箱是固定的 Node 运行/检查入口，不分发其他解释器。系统能力缺失时不以普通进程代替。
- MCP 工具客户端按 JSON-RPC 2.0 与 Streamable HTTP（2025-06-18，兼容 2025-03-26）实现限定子集：显式方法白名单、初始化、通知、调用、JSON 或 SSE 文本结果与会话结束。不包含第三方 MCP SDK 或自动发现。扩展配置、服务来源、鉴权和风险标签的可信预置是部署方职责。
- `CuaDriver` 仅定义对齐 `0.76.3` 安全边界的宿主接口，不是对上游的修改、分叉或随包分发。浏览器、容器、VM 和系统输入均以自有接口接入；仅有离线替身验证，未引入实际设备程序、第三方镜像、驱动或自动化框架。真实集成前另核版本、许可证、摘要、签名、系统权限、停止和数据隔离。不得把模拟画面或动作当成真机认证。

## M5 · 记忆、版本和证据来源

- 依据：本项目 `main@16a1233442c0a15d92bd83f0cca0c500c5788758`，总管规格 `pios-m4-m5-and-integration-spec.md`（v1.0-m4m5-r1，第三节）。沿用本仓的公司账本、签名协议、审批失效、模型简报、独占写锁、成品完整性校验和事务事件。没有从其它产品复制记忆库、配置、账号、会话或实现。
- `@pios/learning`、v5 迁移、来源过滤、脱敏、反例检查、版本回滚和主台组合为本仓实现。使用 Node 24 内置加密、取消信号、计时器、SQLite 与本仓契约。锁文件仅增加本地学习包、工作区链接和桌面包对其的本地引用；无新增第三方运行时、开发依赖、原生扩展或许可变更。
- Hindsight 是可选查询服务的对接目标，不是本版随包软件。未引入、复制、修改或加载其 SDK、服务、索引和模型。测试用内存替身提供候选与故障，不访问真实外部服务。实际部署前须另行核对服务版本、许可、数据驻留、独立根目录、鉴权、退出与删除策略。当前接口只读，远端旧副本不可作本地事实源。
- 软件演进只存结构化人审建议，不下载、安装、生成可运行补丁或改写上游程序。未修改桌面 Rust 工程、上游模型 SDK、设备驱动或依赖目录。

## M7a · 按需获取的官方 CLI 与校验来源

基线 `main@533e166`。仅固化公开发行信息，不将厂商二进制、账号、临时下载物或外部项目源码加入版本库、侧车和开发依赖。入口由实际包内目录核对，不把平台名称当路径。

| 组件 | 固定来源与版本 | 许可核对边界 |
|---|---|---|
| Antigravity | `antigravity-cli@1.5.4-5037094733742080`。只读核对 `ctx-v2-main/third-party.json` 的同名公开发布记录；Google Storage 的 6 个地址，SHA-256 由十六进制无损转 SRI。Windows 为独立 exe，其他为 tar.gz | 适用 Google 官方条款，未主张再分发许可 |
| Codex | `@openai/codex@0.167.0` 的六个原生平台别名，按真实版本 `0.167.0-<os>-<arch>` 查官方 npm 注册表。入口 `package/vendor/<triple>/bin/codex[.exe]` | 注册表标注 Apache-2.0；附带组件仍须单独核对 |
| Claude Code | `@anthropic-ai/claude-code-<os>-<arch>@2.1.322`，入口 `package/claude[.exe]` | 原生包指向其 LICENSE.md，遵守 Anthropic 条款 |
| OpenCode | `opencode-<os>-<arch>@1.19.5`（Windows 发布名为 windows），入口 `package/bin/opencode[.exe]` | 主包标注 MIT；原生包及附属内容按供应商实际许可核对 |

- 逐平台核对 macOS/Linux/Windows 的 x64 与 arm64。三个 npm 系列按父包平台映射查询 `https://registry.npmjs.org` 的具体版本，采用各条 `dist.tarball` 和 `dist.integrity`（SHA-512），没有交给 npm 执行安装脚本。只读核对时，24 份公开发布物的实际下载摘要均匹配，未运行其程序。完整细目位于 `packages/platform/src/managed-releases.json`。
- 安装、归档解析、登录交接及协议探测由本项目基于 Node 24 内置能力实现。仅明确安装时下载对应程序；应用未提供其他来源选择和全局更新。修改固定清单需重新核对来源、摘要、入口和许可。来源核对不等于厂商登录实测、代码签名鉴定或法律许可审计。

## M9a · 本机驱动（明确安装时才下载）

- 固定上游 [trycua/cua 的 cua-driver-rs-v0.76.3 发布](https://github.com/trycua/cua/releases/tag/cua-driver-rs-v0.76.3)，MIT，Copyright © Cua AI, Inc. 本仓只携带描述清单、协议适配代码与自写离线替身；没有修改、分叉、内嵌或重新签名上游驱动。实际发行物及附属组件以对应许可和 NOTICE 为准。
- `packages/platform/src/cua-releases.json` 为五份固定资源的唯一生产来源。对照官方 [SHA256SUMS](https://github.com/trycua/cua/releases/download/cua-driver-rs-v0.76.3/SHA256SUMS) 与该标签的 [发布工作流](https://github.com/trycua/cua/blob/cua-driver-rs-v0.76.3/.github/workflows/cd-rust-cua-driver.yml)。macOS 两架构共用 universal，选择版本目录中的 `CuaDriver.app/Contents/MacOS/cua-driver`；Linux 两个 binary tar 取根下 `cua-driver`，Windows 两个 binary ZIP 取根下 `cua-driver.exe`。旧需求里的 macOS 短摘要缺位，以官方完整 64 位十六进制摘要为准。没有下载这五份二进制实物或验证其公证票据。
- 协议核对同标签 `libs/cua-driver/contract/{README.md,manifest.json}`、`docs/action-result-contract.md` 以及 Rust 的会话清单和启动语义。只读对照上文基线 `bd9e36ea6c4cc43f4985e68107d5c255872e5654` 的 `third-party.json`、`S/host-control-install.ts:57–65`、`S/host-control-daemon.ts:37–72,194–210` 与 `S/host-control.ts:107–136,263–266`。本仓自行实现固定下载、进程归属、状态核对和权限证明；每次只发给当前实例的随机私有端点，权限取守护进程归属的无提示答复，不使用默认端点的权限命令、旧应用路径、进程清扫或无限制模式。

## M12a · 可选语义服务及受管下载

未内嵌上游软件、SDK 或模型，未改动上游源码。Node 24 自有适配器只在主台要求安装时下载本地环境；远程模式不安装这些组件。以下许可按上游项目标识登记，离线验收未复核各实际发行包内的 LICENSE、NOTICE、模型卡与传递依赖，不作为再分发授权结论。

| 组件 | 来源、版本与许可 | 接入边界 |
|---|---|---|
| uv 0.13.7 | [astral-sh/uv](https://github.com/astral-sh/uv/releases/tag/0.13.7)、[PyPI](https://pypi.org/project/uv/0.13.7/)，MIT OR Apache-2.0 | 按本单提供的五平台十个 SHA-256 固化在 `packages/platform/src/hindsight-releases.json`。GitHub 归档优先，失败从允许的简单索引解析固定名称的 wheel，两个通道独立校验；没有使用全局 uv |
| Hindsight 1.3.0 | [vectorize-io/hindsight](https://github.com/vectorize-io/hindsight)，MIT；[hindsight-embed](https://pypi.org/project/hindsight-embed/1.3.0/)、[hindsight-api-slim](https://pypi.org/project/hindsight-api-slim/1.3.0/) | 独立 Python 3.12 项目，启用 local-onnx、embedded-db，固定 exclude-newer；通过命令行和 REST 对接，不依赖 npm SDK |
| FlashRank 0.2.10 | [PrithivirajDamodaran/FlashRank](https://github.com/PrithivirajDamodaran/FlashRank)、[PyPI](https://pypi.org/project/FlashRank/0.2.10/)，Apache-2.0 | 从官方公开 [模型仓](https://huggingface.co/prithivida/flashrank) 取所选重排 ZIP，自有解析器校验路径、大小、类型、data descriptor 与 CRC；off 使用 RRF |
| 向量模型 | [intfloat/multilingual-e5-small](https://huggingface.co/intfloat/multilingual-e5-small)、[BAAI/bge-m3](https://huggingface.co/BAAI/bge-m3) | 只取所选本地 ONNX 数据与分词配置。权重、分词器、重排模型、Python 运行时和嵌入数据库须分别核验许可；不把 uv 的哈希保证延伸到动态模型仓 |

可选源包括清华、阿里 PyPI 镜像、hf-mirror 和 npmmirror 的 Python 发行镜像。受管驱动允许用户显式填写 HTTPS GitHub 前缀，但始终复用 M9a 官方固定摘要。未将第三方镜像当作新的可信签名源。离线测试只使用自写替身和临时包，没有下载、启动或重新签名上游实物。

## Milestone C · 官方无改版 Pi SDK 与 Agent Skills 适配边界

- 规格：`pios-pi-sdk-adapter-spec.md`（v1.0-pi-sdk-r1）。
- 直接依赖：官方原版 `@earendil-works/pi-coding-agent@1.10.0` 与 `@earendil-works/pi-ai@1.10.0`（MIT），通过工作区包 `@pios/pi-adapter`（`packages/pi-adapter/package.json`）声明并由根 `package-lock.json` 锁定。零修改、零补丁、零分叉上游 `node_modules/@earendil-works/*` 内容。
- 分层与隔离边界：
  - 全仓仅允许 `packages/pi-adapter/src/*.ts` 导入 `@earendil-works/pi-coding-agent` 与 `@earendil-works/pi-ai`（由 `scripts/check-static.mjs` 强制校验）；`packages/{contracts,platform,runtime,company,tools,learning}` 保持零第三方运行时依赖。
  - 直连 API 渠道经 `packages/pi-adapter` 驱动无改版 `createAgentSession` / `AgentSession` / `ModelRuntime`，固定使用纯内存 `InMemoryCredentialStore`、`modelsPath: null`、`allowModelNetwork: false`、`refreshOnCreate: false`、`noTools: "builtin"` 与独立隔离 `agentDir`，绝不读写 `~/.pi`、`~/.agents/skills` 或旧版 Pi Assistant 路径。
  - 技能发现与格式化复用官方 `loadSkillsFromDir` / `parseFrontmatter` / `stripFrontmatter` / `formatSkillsForPrompt` / `parseSkillBlock`，严格限定在 `<writer.root>/pi-skills/` 与 PiOS 版本化技能注册表内。
  - 桌面暂存（`scripts/stage-desktop.mjs`）仅复制运行期传递依赖中的常规文件与目录（零符号链接、不改写上游字节、跳过文档与源码映射）。正式分发前须另行核对全部传递依赖的完整 LICENSE/NOTICE 物料清单。

## MiniSkydive（Mac Phase 2）· 可选受控桌面后端接入边界

- 上游来源与许可：[MiG-NJU/MiniSkydive](https://github.com/MiG-NJU/MiniSkydive)，Apache License 2.0（`Apache-2.0`）。
- 固定版本基准：钉死上游提交 `9cd2a19eb423d320017a5c50df64576580139c64`，官方不可变归档地址与完整 64 位小写 SHA-256 摘要固化在 `packages/platform/src/miniskydive-releases.json`。`darwin-arm64` 可执行物来自官方 `v0.2.0` DMG（SHA-256 `f439c45f09e52e164a5b05ca1e6eeffb4379b6d32061ff95d554b2313fce4b1b`），其中 MCP 与动作执行两个模块与该提交逐字节对齐。GitHub Release `immutable: false`，tag URL 仅是定位器；以完整内容 SHA-256 和独立代码内 `manifestSha256` 固定资产及其清单，下载字节变化即 `integrity_mismatch`，不会挂载；没有新增镜像信任根。
- 上游零修改与运行期隔离：
  - 绝不修改、补丁、分叉或向仓库内嵌上游 `MiG-NJU/MiniSkydive` 源码。
  - 安装器仅将官方 DMG 内未经修改的 Python 后端文件提取到 PiOS 私有受管隔离运行根，不把 DMG 打进默认桌面包，不使用宿主全局 Python 及用户配置。应用尚未注册启用；Intel Mac、Windows 均无已验证资产。
- 外置 PiOS 安全护栏与 4 工具白名单边界：
  - 全部本机安全护栏外置在 PiOS 层实现（`HostWitness` / `HostExecutionBackend` 跨平台抽象与 macOS 原生 Rust 探针；Windows 预留同契约 `win32_witness.rs` 槽位）：锁屏拒绝、密码框/安全输入拒绝、敏感应用与标题拒绝、目标焦点漂移即停、人工键鼠介入即刻让权、全进程单操作者租约与脱敏审计。
  - 适配层（`packages/platform/src/miniskydive-mcp.ts`、`packages/tools/src/miniskydive-adapter.ts`）仅放行经审计的 4 工具封闭白名单，对绕过外置护栏的自主 `computer_delegate`、任意 `save_path` 与非 `http(s)` 协议一律硬拒绝。
- 跟升与回退流程见 [MiniSkydive 6 步快速跟升 SOP](MINISKYDIVE_UPGRADE_SOP.md)；离线回归仅用隔离夹具；独立真机联调验证安装和两次 MCP 握手，不等于锁屏、密码框或人工接管已验。正式随包分发前仍须复核完整传递依赖与三方许可文本。
