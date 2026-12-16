# 模块地图

路径均相对仓库根。工作区包的入口为各自 `src/index.ts`，桌面侧车用显式相对导入，暂存后不依赖开发工作区链接。

| 目录或文件 | 责任与依赖 |
| --- | --- |
| `package.json`、`package-lock.json`、`.npmrc`、`tsconfig*.json` | 六个工作区、依赖闭包、安装行为和严格类型配置 |
| `packages/contracts/src/product.json`、`product.ts`、`hard-guard/ports.json` | 产品事实、配置校验、禁止端口及冻结入口 |
| `packages/contracts/src/organization.ts` | 品牌化 ID、公司、自治圈、部门、岗位及不可变版本 |
| `packages/contracts/src/work.ts` | 事项、验收、任务层级、依赖边、尝试、账款预留、审批、成品 |
| `packages/contracts/src/learning.ts` | 记忆分区与墓碑、复盘、版本头和回退 |
| `packages/contracts/src/ipc.ts` | 引导帧、身份、挑战、错误、命令、收件、快照、事件与游标 |
| `packages/platform/src/hard-guard/{index.ts,signatures.json}` | 跨产品拒绝表、路径词法、物理路径与工作区边界 |
| `packages/platform/src/{root,ownership}.ts` | 三平台私有根、标记、权限、SQLite 伴生路径 |
| `packages/platform/src/{writer,housekeeping}.ts` | OS 独占写锁、仅登记文件的清理能力 |
| `packages/platform/src/{ipc,client,proof}.ts` | 私有回环、客户端、双向证明；无业务路由 |
| `packages/company/src/{index,migrations}.ts` | 显式开关库、WAL、迁移与表校验；无模型 SDK |
| `packages/runtime/src/index.ts` | RunContext、能力、模型选择快照、适配器和注册表 |
| `apps/console/{index.html,src/main.tsx,src/handshake.ts,src/style.css}` | 启动检查、桥接验证、错误和重试；独立 Vite 构建 |
| `apps/desktop/sidecar.ts` | 接收父随机帧，明确启动、认证、退出 |
| `apps/desktop/src-tauri/{Cargo.toml,build.rs,tauri.conf.json}` | 应用身份、编译期一致性、资源与 CSP |
| `apps/desktop/src-tauri/src/{main,sidecar,protocol}.rs` | 壳命令、私有进程生命周期、身份验证和 Rust 负测 |
| `apps/desktop/src-tauri/runtime/README.md` | 暂存约定；二进制和源码副本不进入版本库 |
| `scripts/{files,check-static,check-isolation}.mjs` | 目录遍历、源码长度、类型、层次、产品及隔离门禁 |
| `scripts/{stage-desktop,desktop-icons}.mjs` | 暂存白名单、开发图标生成和 Node 版本复验 |
| `scripts/test.mjs`、`test/support.ts` | 本仓隔离临时根、最小环境、串行原生 TS 测试 |
| `test/{product,storage}.test.ts` | 名称、环境、无副作用、运行时、路径、清理、锁、数据库 |
| `test/{ipc,process}.test.ts` | 真实 HTTP、私管道、错误身份、崩溃和恢复 |
| `test/gates.test.ts`、`test/fixtures/legacy.ts` | 门禁自身反证和精确隔离负测夹具 |
