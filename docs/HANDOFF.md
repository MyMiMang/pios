# PiOS · M2 交接

基线：本仓 `main` 的 M1 提交 `07d53d2`。本次改动留在工作区，交给总管审查。工程规则见 [AGENTS.md](../AGENTS.md)，边界与状态转换见 [ARCHITECTURE.md](ARCHITECTURE.md)，文件职责见 [MODULES.md](MODULES.md)。M1 原始交接可在基线版本查看。

## 交付与调用顺序

入口为 `@pios/company` 的 `openCompany`。库的生命周期由写锁包围，使用完毕必须 `close()`。所有下列方法都是本地宿主方法，不是页面可任意调用的接口。不能把数据库、调用者身份或可写路径交给模型。测试运行时只有模拟岗位资料，不取系统账号。

1. **开公司**：显式 `initializeCompany`，先选允许模型和唯一总经理。`configureExecutive` 用旧岗位版本号做条件更新，后续收件使用新选择；旧收件、已有项目、已排队尝试不改写。普通交流不必立项。`turnPage` 只换段。一次性交流在本版是收件隔离标记，不是阅后即焚。
2. **从收件到分工**：`submitMessage` 只收件，重复同键不能派第二单。由宿主为该条收件 `startRun`。总经理 `openMission` 可同时设项目部或复用常设部。开始部门任务后，主管 `staffAndAssign` 原子招人派活，之后还能再招、复用本部员工、`publishRoleVersion` 或 `retireRole`。普通建部和用人不增加老板确认步骤。
3. **防串台**：执行尝试由目标、目标版、项目代次、冻结岗位、独立会话与工作区标识定位。把实际会话绑定的尝试 ID 交给服务；不要使用“这个员工目前在哪段聊天”。责任只到员工。明确依赖与隐式父子等待一起判环。相同原因连续 3 次失败或累计 8 次失败熔断，最多同时占用 12 个执行槽。
4. **审批**：`createApproval` 从可信记录构造项目、部门、负责人、员工、模型和具体动作。`respondApproval` 严格校验代次、目标版、动作摘要、有效期与状态。若要执行，未来工具网关必须在派发前重新构造真实动作并 `consumeApproval` 一次；回答问题不是工具授权。未知结果不能记作普通失败直接重做。
5. **精准单停**：`pauseMission` 提交后，宿主才可按返回清单逐个排空；`markRunDrained` 不代表其他尝试也已停止。明确核实完每笔未知结果后 `confirmEffects`，再 `resumeMission`。恢复不复用任何旧票据或会话。关闭时未排空的工作重开后保守待核实。
6. **交付**：`submitArtifact` 接受实际内容；`verifyArtifact` 的确定性检查仅证明文件完整性。独立岗位复核与老板采纳分开。`finishRun` 交直属上级 `reviewTask`；退回必须启动新任务版，`reviseDeliverable` 只从最新原件派生新文件；总经理 `completeMission` 后主台才显示交付。所有项目结束才能 `archiveDepartment`。`listArtifacts` 与 `exportArtifact` 归档后仍可用，导出返回验证过的字节。
7. **查询**：`getConsoleSnapshot`、`getDepartmentViews`、`getMissionTree` 读取同一账本。先取快照，再从快照的 `cursor` 调 `getEventsAfter`。分页使用 `nextCursor` 而非本页最高水位；事件只作为刷新提示，不带用户正文和文件内容。

## 数据与升级

- 本次在原两表上追加 13 张严格业务表，包含一张不可改删的任务验收记录表，保留每次退回与通过所对应的成品。旧版安装身份和时间不改，禁止用清库替代升级。新结构不能交给只认识 v1 的旧程序回写。
- 迁移 1 校验和：`82a9b3e73843acd1afd0fb3dd5ef997388c9f02241ed71462be0ae2552ca1860`。
- 迁移 2 校验和：`77a93a0add78df17561dc60d2528c266ba58518573dd3264ed3568a28e091708`。结构由服务和测试分别按实际 DDL 核对。后续迁移只追加。
- 文件由平台层独占落在安装实例的私有目录，拒绝链接和越界。普通异常与提交失败补偿本次新文件。非正常掉电可能留下无引用文件，不自动清扫。备份和恢复须在安全关闭后将安装标识、公司库及成品目录视作同一套数据。
- 复用 M1 的独占锁、目录/所有权检查、SQLite 事务、产品清单、私有认证、桌面启动与离线测试器；未引入新依赖或第二个业务服务。M2 没有更换 M1 发布身份。

## 复验

Node 24.12–24.x。按仓库要求把 HOME、TEMP、TMP、TMPDIR、XDG、npm 和 Cargo 缓存指向本仓 `.local/` 的专用目录，依赖使用已有离线安装。以下命令均从本仓根执行：

```sh
git diff --check
npm run stage:desktop
npm run check
(cd apps/desktop/src-tauri && cargo check --offline)
(cd apps/desktop/src-tauri && cargo test --offline)
```

- 基线测试保留原有断言意图；版本数由 1 更新为 2，未知版本用 3，以独立原版 DDL 建库复验升级。测试使用本仓专属临时根、真实 SQLite、私有字节文件、测试子进程和本地回环，不调用模型。
- 核心故障注入：事件失败回滚整批收件/任命/暂停；延迟外键在 COMMIT 拒绝时不残留新文件；迁移记账失败撤销整版 DDL；子进程持库直接退出，未提交写入消失，已交付项目 B 保留，未排空的 A 保持暂停且必须核实。另有审批重放、冒用、伪造来源、伪造角色、同人并发和归档后导出负测。

## 未验证与下阶段

- 本机无 Rust 工具链，`cargo check --offline` 与 `cargo test --offline` 均返回 127。Node 侧车暂存与真实回环验证不等于 Tauri 原生壳已编译或打包。
- M2 是领域内核。真实模型接入、会话启动/中止与 Fast 实际生效属 M3，执行网关与真实设备属 M4，长期记忆与复盘属 M5，主台业务接线及桌面分发属 M6。授权和排空的账本测试不能替代这些真机验证。
- 未测 Windows、Linux 实机权限、签名、安装升级和异常断电；本轮未操作运行中的应用或其他产品的数据。平台层路径校验不声称能抵抗同一系统账号下恶意程序的并发换目录。

## 本轮验收记录

2026-12-16，Node v24.20.0，串行、离线。源码和 24 个新文件均通过路径、空白和行数检查，依赖清单及锁文件未变。原有测试 22 条，新增加 29 条（生命周期 3、责任树及防失控 8、单停与恢复 6、审批 5、存储与事件 7）。Rust 单独列出，不计入 Node 通过数。

```text
git diff --check                 exit 0
npm run stage:desktop            exit 0
Local runtime staged: 1.0.0-m1.1 v24.20.0
✓ source size and hygiene: 90 files
✓ strict TypeScript and company import boundary
✓ manifest, workspaces, build identity and updater disabled
✓ isolation: 85 files; 19 signatures; 10 excluded ports
tsc -p tsconfig.json && npm run typecheck -w @pios/console  exit 0
ℹ tests 51
ℹ suites 0
ℹ pass 51
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 4243.904417
vite v8.3.4 building client environment for production...
✓ 26 modules transformed.
✓ built in 126ms
npm run check exit: 0
cargo check --offline            exit 127 (command not found)
cargo test --offline             exit 127 (command not found)
```

## 本轮文件清单

共 38 个文件，14 个修改、24 个新增。行数为最终文件总行数，不含本地生成的运行时副本、图标、构建产物及临时目录。

| 文件 | 类型 | 行数 |
| --- | --- | ---: |
| `README.md` | 修改 | 39 |
| `docs/ARCHITECTURE.md` | 修改 | 68 |
| `docs/HANDOFF.md` | 修改 | 118 |
| `docs/MODULES.md` | 修改 | 48 |
| `packages/company/src/access.ts` | 新增 | 50 |
| `packages/company/src/approvals.ts` | 新增 | 122 |
| `packages/company/src/artifacts.ts` | 新增 | 131 |
| `packages/company/src/control.ts` | 新增 | 121 |
| `packages/company/src/inbox.ts` | 新增 | 61 |
| `packages/company/src/index.ts` | 修改 | 46 |
| `packages/company/src/ledger.ts` | 新增 | 95 |
| `packages/company/src/migrations.ts` | 修改 | 63 |
| `packages/company/src/organization.ts` | 新增 | 153 |
| `packages/company/src/records.ts` | 新增 | 126 |
| `packages/company/src/reviews.ts` | 新增 | 58 |
| `packages/company/src/runs.ts` | 新增 | 137 |
| `packages/company/src/schema-v2.ts` | 新增 | 274 |
| `packages/company/src/services.ts` | 新增 | 50 |
| `packages/company/src/tasks.ts` | 新增 | 101 |
| `packages/company/src/validate.ts` | 新增 | 67 |
| `packages/company/src/views.ts` | 新增 | 104 |
| `packages/contracts/src/commands.ts` | 新增 | 100 |
| `packages/contracts/src/index.ts` | 修改 | 7 |
| `packages/contracts/src/ipc.ts` | 修改 | 23 |
| `packages/contracts/src/organization.ts` | 修改 | 47 |
| `packages/contracts/src/views.ts` | 新增 | 29 |
| `packages/contracts/src/work.ts` | 修改 | 71 |
| `packages/platform/src/artifact-storage.ts` | 新增 | 76 |
| `packages/platform/src/index.ts` | 修改 | 7 |
| `packages/runtime/src/index.ts` | 修改 | 51 |
| `scripts/stage-desktop.mjs` | 修改 | 61 |
| `test/company-approvals.test.ts` | 新增 | 134 |
| `test/company-control.test.ts` | 新增 | 233 |
| `test/company-invariants.test.ts` | 新增 | 227 |
| `test/company-lifecycle.test.ts` | 新增 | 198 |
| `test/company-storage.test.ts` | 新增 | 239 |
| `test/company-support.ts` | 新增 | 114 |
| `test/storage.test.ts` | 修改 | 159 |
