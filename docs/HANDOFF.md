# PiOS · M1 交接

## 本次交付范围

独立的 npm 工作区与本地 Git 根。控制台只做启动核验；桌面壳负责启动、核验、关闭本次侧车。只有受控父子管道能拿到引导信息。库中只有迁移和安装元数据；没有用模拟回答、模拟员工、假订单或假成品冒充业务闭环。工程索引见 [MODULES.md](MODULES.md)，来源见 [THIRD_PARTY_AND_PROVENANCE.md](THIRD_PARTY_AND_PROVENANCE.md)。

## 接手复验

在仓库根、独立缓存和临时目录下，用 Node 24 执行：

```sh
npm run stage:desktop
npm run check
cd apps/desktop/src-tauri
cargo check --offline
cargo test --offline
```

- 开发机：macOS arm64，Node v24.20.0。使用本地已校验归档、独立测试根、模拟旧服务、真实回环和本次启动的真实测试子进程。单独运行的控制台构建不依赖运行中的桌面程序。
- 静态门禁：校验源码行数、空白、严格类型和依赖方向、产品版本与 Tauri/Cargo 一致、更新关闭。负向扫描对拒绝表校验摘要，白名单只接受精确文件；临时复制的门禁有真实污染反证。
- 关键负测：产品和环境隔离、无副作用加载、路径穿越与双产品保护、清理登记、独占写锁竞争和异常退出、外键强制与迁移漂移、私管道错误帧、错令牌、错身份、错端口、重放、错误来源、旧壳探针、HTTP 200 伪装、父进程退出与重新打开。
- Node 的验收覆盖暂存的 Node 二进制、对应动态库和 TS 侧车。父进程由测试程序模拟；这不等于已跑通 Rust 桌面壳。两端均有相同的固定 HMAC 测试向量，Rust 侧待编译实跑。
- 本机未找到 cargo 与 rustc；两项 Rust 命令均返回 127。未生成 Rust 锁文件、安装包或签名。没有运行发布构建、访问真实账号、调用外部模型、改动其他产品或发布远端。

## 后续进入条件

1. 配备 Rust/Tauri 平台前置工具与获准的独立依赖缓存，生成并审查锁文件，离线复跑 Rust 检查、单测及真实主台启动。对 Win32 ACL、Linux XDG、macOS 权限、长路径、重解析点和中断恢复分别实机验证。
2. 在干净测试账户/虚拟机做两套实际安装包的正反顺序、升级、卸载及签名测试。开发机暂存的运行时可能仍需本机的系统库，不可直接作为正式分发包。路径校验不替代抵抗恶意同用户并发替换目录的系统级隔离。
3. M2 从新迁移开始补足领域约束、收件幂等、账本事件、预算预留、责任树和审批。M3 注入真实渠道。不得把运行时注册表放进主台，不得从名称猜测原生工具的权限，也不得把普通消息当授权。
4. 当前仅为本地独立工程，未提交或推送。复核时用 `git status --short -uall` 查看初始文件；首次提交前 `git diff --check` 不覆盖未跟踪文件，须同时运行遍历源码的静态门禁。

## 本轮实跑结果（2026-12-16）

桌面资源暂存与总检查串行执行，退出码 0。静态检查遍历 66 项，含生成目录的包描述；隔离门禁核验 61 项，另有 5 项精确例外。依赖方向、产品清单、版本、更新禁用和前后端 TypeScript 检查通过。注册的隔离测试全部执行，无跳过。

```text
Local runtime staged: 1.0.0-m1.1 v24.20.0
✓ source size and hygiene: 66 files
✓ strict TypeScript and company import boundary
✓ manifest, workspaces, build identity and updater disabled
✓ isolation: 61 files; 19 signatures; 10 excluded ports
ℹ tests 22
ℹ suites 0
ℹ pass 22
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 2074.429
vite v8.3.4 building client environment for production...
✓ 24 modules transformed.
✓ built in 125ms
cargo check --offline   → command not found, exit 127
cargo test --offline    → command not found, exit 127
```

此处的 Node 验证覆盖两个独立本机服务、禁止端口改选、父子管道和真实进程互斥。旧端口分配由测试替身模拟，没有连接真实旧端口。它不是双安装包实机共存验收。

## 初始文件清单

以下为 Git 可见的初始文件，不包括本地依赖、缓存、生成图标、侧车副本和前端产物。行数按逻辑行统计。

| 文件 | 行数 |
| --- | ---: |
| `.gitignore` | 17 |
| `.npmrc` | 6 |
| `AGENTS.md` | 10 |
| `README.md` | 39 |
| `apps/console/index.html` | 13 |
| `apps/console/package.json` | 6 |
| `apps/console/src/handshake.ts` | 17 |
| `apps/console/src/main.tsx` | 49 |
| `apps/console/src/style.css` | 34 |
| `apps/console/tsconfig.json` | 8 |
| `apps/desktop/package.json` | 4 |
| `apps/desktop/sidecar.ts` | 41 |
| `apps/desktop/src-tauri/Cargo.toml` | 25 |
| `apps/desktop/src-tauri/build.rs` | 17 |
| `apps/desktop/src-tauri/runtime/README.md` | 2 |
| `apps/desktop/src-tauri/src/main.rs` | 50 |
| `apps/desktop/src-tauri/src/protocol.rs` | 217 |
| `apps/desktop/src-tauri/src/sidecar.rs` | 72 |
| `apps/desktop/src-tauri/tauri.conf.json` | 25 |
| `docs/ARCHITECTURE.md` | 39 |
| `docs/HANDOFF.md` | 129 |
| `docs/MODULES.md` | 29 |
| `docs/THIRD_PARTY_AND_PROVENANCE.md` | 21 |
| `package-lock.json` | 70 |
| `package.json` | 18 |
| `packages/company/package.json` | 11 |
| `packages/company/src/index.ts` | 32 |
| `packages/company/src/migrations.ts` | 52 |
| `packages/contracts/package.json` | 7 |
| `packages/contracts/src/hard-guard/ports.json` | 1 |
| `packages/contracts/src/index.ts` | 5 |
| `packages/contracts/src/ipc.ts` | 85 |
| `packages/contracts/src/learning.ts` | 27 |
| `packages/contracts/src/organization.ts` | 48 |
| `packages/contracts/src/product.json` | 21 |
| `packages/contracts/src/product.ts` | 19 |
| `packages/contracts/src/work.ts` | 57 |
| `packages/platform/package.json` | 10 |
| `packages/platform/src/client.ts` | 40 |
| `packages/platform/src/hard-guard/index.ts` | 101 |
| `packages/platform/src/hard-guard/signatures.json` | 6 |
| `packages/platform/src/housekeeping.ts` | 46 |
| `packages/platform/src/index.ts` | 6 |
| `packages/platform/src/ipc.ts` | 82 |
| `packages/platform/src/ownership.ts` | 40 |
| `packages/platform/src/proof.ts` | 37 |
| `packages/platform/src/root.ts` | 118 |
| `packages/platform/src/writer.ts` | 57 |
| `packages/runtime/package.json` | 10 |
| `packages/runtime/src/index.ts` | 51 |
| `scripts/check-isolation.mjs` | 34 |
| `scripts/check-static.mjs` | 91 |
| `scripts/desktop-icons.mjs` | 51 |
| `scripts/files.mjs` | 30 |
| `scripts/stage-desktop.mjs` | 59 |
| `scripts/test.mjs` | 28 |
| `test/fixtures/legacy.ts` | 11 |
| `test/gates.test.ts` | 36 |
| `test/ipc.test.ts` | 164 |
| `test/process.test.ts` | 104 |
| `test/product.test.ts` | 96 |
| `test/storage.test.ts` | 158 |
| `test/support.ts` | 15 |
| `tsconfig.base.json` | 10 |
| `tsconfig.json` | 5 |
