# PiOS · 派司

独立桌面产品。M2 已实现本地公司内核：收件、任命、分派、验收、暂停、单次确认、归档与事件查询。入口为 `@pios/company` 的 `openCompany`；不开默认公司、不自动运行模型。桌面主台仍只做启动核验，未开放业务接口。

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
2. [系统边界及握手](docs/ARCHITECTURE.md)
3. [模块与测试索引](docs/MODULES.md)
4. [交接记录](docs/HANDOFF.md)
5. [来源与许可](docs/THIRD_PARTY_AND_PROVENANCE.md)
