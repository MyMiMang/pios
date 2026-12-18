# PiOS · 派司

独立 macOS 桌面 AI Agent OS（物理隔离于其它助理软件，零外部服务侵入，内置无改版官方 Pi SDK `@earendil-works/pi-coding-agent@1.10.0`）。

当前主线已合流完成 **M1–M14、Milestone C（官方无改版 Pi SDK 适配层与 `SKILL.md`）与 Phase 1–4 完整功能闭环**：物理隔离底座与独占写锁、三层公司/小组内核、多渠道模型与 4 大官方 CLI 隔离运行/额度/多账号自动切号、DeepSeek/OpenAI 兼容多轮工具加固、完整 Pi 内置工具与多文件技能/提示词模板/私有 MCP、独立浏览器实时预览与人工接管、零目录挂载的独立助理电脑与双向文件互传、一键完全权限、Hindsight 1.3.0 本地语义记忆一键安装与启停、小组直聊/成长自动复盘/定时任务/语音/外部通知渠道，以及 6 项极简清爽全屏设置工作台。

桌面侧车入口为 `apps/desktop/host.ts` 的 `startHost`；本地离线的 Rust / Tauri v2 工具链与打包脚本均已就绪并完成 `PiOS.app` 打包验证（未做苹果公证）。

## 环境与复验

- Node 24.12–24.x、npm workspaces。原生执行可擦除的 TypeScript；不用全局 TS 加载器。
- 在独立工程根运行；把 HOME、TMPDIR、XDG、npm 和 Cargo 缓存指到本仓 `.local/` 下的专用目录。不要用在用的个人档案做测试。
- 锁文件记录 npm 版本和包摘要。空机器先为项目自己的缓存准备已校验归档；下面的安装命令不联网。

```sh
npm ci --offline --ignore-scripts --no-audit --no-fund
npm run stage:desktop
npm run check
```

`npm run check` 串行执行 `check:static`、`check:isolation`、`typecheck`、`test`、`build`。测试创建自己的临时数据根、短命子进程和真实 IPv4 回环服务；不调用模型。控制台可单独执行 `npm run typecheck -w @pios/console` 和 `npm run build -w @pios/console`。

## 桌面壳

`stage:desktop` 只为本机开发暂存当前 Node、必要的源文件及开发图标。它不安装或启动应用。更新侧车源码后如有旧暂存，先重新暂存再运行检查。浏览器单独打开页面时只说明需要桌面壳，不探测本机端口。

已装 Rust、Tauri 2 平台前置库、离线依赖齐备时，在前端构建和资源暂存后运行：

```sh
cd apps/desktop/src-tauri
cargo check --offline
cargo test --offline
```

开发暂存不是可分发的运行时。正式打包前需另行验证各平台运行时闭包、许可、签名、公证和升级/卸载。此版本关闭更新，不配置发布源。

## 阅读顺序

1. [工程规则](AGENTS.md)
2. [产品现状、路线图与红线](docs/ROADMAP.md)
3. [交接记录与实操手册](docs/HANDOFF.md)
4. [系统边界及握手](docs/ARCHITECTURE.md)
5. [模块与测试索引](docs/MODULES.md)
6. [来源与许可](docs/THIRD_PARTY_AND_PROVENANCE.md)
