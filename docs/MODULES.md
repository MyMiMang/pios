# 模块地图

路径均相对仓库根。工作区包的入口为各自 `src/index.ts`，桌面侧车用显式相对导入，暂存后不依赖开发工作区链接。

| 目录或文件 | 责任与依赖 |
| --- | --- |
| `package.json`、`package-lock.json`、`.npmrc`、`tsconfig*.json` | 六个工作区、依赖闭包、安装行为和严格类型配置 |
| `packages/contracts/src/product.json`、`product.ts`、`hard-guard/ports.json` | 产品事实、配置校验、禁止端口及冻结入口 |
| `packages/contracts/src/organization.ts` | 品牌化 ID、模型池、技术保护常量、部门、岗位及不可变版本 |
| `packages/contracts/src/work.ts` | 收件、根项目、验收、责任树与 DAG、尝试、排空、确认卡和成品 |
| `packages/contracts/src/learning.ts` | 记忆分区与墓碑、复盘、版本头和回退 |
| `packages/contracts/src/ipc.ts` | 引导帧、身份、挑战与错误；不向回环服务添加业务接口 |
| `packages/contracts/src/commands.ts` | 主台、在岗角色、调度宿主三类命令与输入，角色无权选择调用人 |
| `packages/contracts/src/views.ts` | 主台快照、项目树、完整事件信封、分页与水位 |
| `packages/platform/src/hard-guard/{index.ts,signatures.json}` | 跨产品拒绝表、路径词法、物理路径与工作区边界 |
| `packages/platform/src/{root,ownership}.ts` | 三平台私有根、标记、权限、SQLite 伴生路径 |
| `packages/platform/src/{writer,housekeeping}.ts` | OS 独占写锁、仅登记文件的清理能力 |
| `packages/platform/src/artifact-storage.ts` | 写锁下的私有字节库；文件名只由服务端生成，哈希读回与本次写入失败补偿 |
| `packages/platform/src/{ipc,client,proof}.ts` | 私有回环、客户端、双向证明；无业务路由 |
| `packages/company/src/index.ts` | 显式持锁、开关库、WAL、故障重开；仅隔离测试有原始 SQL 句柄 |
| `packages/company/src/{migrations,schema-v2}.ts` | M1 原摘要、增量 DDL、严格表、外键、索引、触发器与启动校验 |
| `packages/company/src/{services,ledger}.ts` | 本地领域入口、读写事务、受影响行数、错误类型、同事务事件 |
| `packages/company/src/{records,validate}.ts` | 行记录解码、输入白名单、模型及岗位校验、动作规范化 |
| `packages/company/src/{access,inbox}.ts` | 在途身份、执行与版本校验；独立收件、幂等、翻篇 |
| `packages/company/src/organization.ts` | 唯一岗位、模型池、部门与任命、版本头、结束聘任与归档 |
| `packages/company/src/{tasks,reviews}.ts` | 立项、建部、招聘并派单、依赖边、直接上级验收及根交付 |
| `packages/company/src/{runs,control}.ts` | 新尝试与失败熔断、排队派发、单停排空、核实、恢复与重开 |
| `packages/company/src/approvals.ts` | 冻结穿透路径、待决、一次性应答与领用、撤销和过期 |
| `packages/company/src/artifacts.ts` | 版本链、同源续改、独立复核、校验与导出；文件访问委托平台层 |
| `packages/company/src/views.ts` | 快照、组织、项目树、历史成品与增量游标投影 |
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
| `test/company-support.ts` | 独立公司测试根、可控时钟、类型化岗位和任务构造、断言 |
| `test/company-lifecycle.test.ts` | 全生命周期、重复收件、翻篇与一次性标记、批量任命失败回滚 |
| `test/company-invariants.test.ts` | 越权、隐式环、验收追溯、运行隔离、熔断、在岗保护、已交付投影 |
| `test/company-control.test.ts` | 同人并行、精准暂停、失败回滚、重开核实、显式恢复 |
| `test/company-approvals.test.ts` | 穿透路径、权限与回答分离、动作绑定、过期、单次领用与外发禁止 |
| `test/company-storage.test.ts` | 真实 v1 库升级、DDL 漂移、增量分页、文件校验、失败补偿、版本归属 |
