# PiOS · M3 评审交接

基线 `main@1b371e1`（M2）。以下是待总管审查的后端、契约、平台、桌面壳、脚本、测试与文档改动，未自行提交。M1 的构建身份仍保留，不代表发行版本已变更。M2 账本交接见基线的本文件；状态机见 [架构](ARCHITECTURE.md)，文件职责见 [模块地图](MODULES.md)，外部来源与分发边界见 [来源记录](THIRD_PARTY_AND_PROVENANCE.md)。

## 本次可以验收什么

一条独立收件对应一轮真实总经理会话；需要落地时总经理开项目并任命负责人，负责人可以用不同模型招人、安排依赖、退回或通过，员工在自己的执行会话中完成工具回合及成品提交。主管复核并上交后总经理选择实际成品结项。每次尝试单独绑定工作目录、会话、岗位版、项目代次、账号与取消句柄。没有前置模型或硬编码专业分配表。

这次接通的是本地业务桥与全渠道协议，不是 GUI 交付。自动化用临时公司、真实 SQLite、受认证的本机服务、模拟模型端点和独立协议子进程。不能把它当作真实供应商在线测试、已登录账号、原生应用打包或整机验收。

## 前端接线顺序

1. 本地主窗口先调用 `verify_sidecar`，成功后通过 Tauri `company_command`，参数为 `{ command }`，其中 `command` 是 `@pios/contracts` 中的 `BusinessCommand` 判别联合。普通浏览器无该桥时保持不可用，禁止猜端口、保存私管道信息或直接向本机地址发送业务数据。
2. 分清两层错误：壳调用失败代表来源、连接或签名不可用；验签通过的业务结果为 `{ ok:true,value }` 或 `{ ok:false,code }`。不能把 HTTP 200 当作业务成功。`conflict / stale_version / cursor_expired` 先更新快照，不替老板重按审批或重发非幂等动作。发生断线先查已有记录。
3. 首次启动 `runtime.view` 可用，`console.snapshot` 在未建公司时返回 `not_found`。先登记实际渠道、账号和可选代理，再用 `company.initialize` 提交允许模型及总经理岗位。正常读取 `console.snapshot`；部门与历史项目分别读 `department.view`、`mission.tree`。既有公司跳过初始化。
4. `executive.configure` 带 `expectedRev`，只影响后续新消息。`company.models` 带 `expectedRulesEpoch`，只授权已登记的渠道与模型。展示时把“选了什么、发送了什么、服务确认了什么”分开；没有提供方回显不标为已确认。Fast 三态不由颜色或模型名字推断。用量未知显示未知。
5. `message.submit` 的 `message.clientId` 由主台为一次用户动作生成并保留到确认收件。网络重试使用原键、原载荷。返回的是收件而非模型回答；用 `message.result` 按收件 ID 对账。项目补充带 `targetMissionId / expectedEpoch`，引用指定 `replyToId`；独立新消息不带这两项。项目终审已被认领时，新的项目内追问可能返回 `busy`，本次未收件；刷新后让用户选择，不擅自改为独立消息。翻篇调用 `segment.turn`。临时问答仍有本地收件记录，不承诺阅后即焚。
6. `events.after` 从快照 `cursor` 开始，按 `nextCursor` 翻页，`hasMore` 为真时先读完；`stream.after` 独立维护 `bootId + nextCursor`，按 `runId + attempt` 拼接文本。两者都支持 `waitMs:0..25000`（不传立即返回），一次请求一个带签名的页面。断连或 `gap` 先以快照、项目树、收件结果重新对账，勿把不同启动代次拼到一起。`settled` 是停止显示流，不等同于业务成功。
7. `mission.pause` 带 `expectedEpoch`。界面显示 pausing，待目标运行实际排空后再显示 paused。已有 `pendingUnknownEffects` 时，老板逐个核实并调 `effects.confirm`，再明确 `mission.resume` 或 `mission.cancel`。不能用恢复旧连接代替恢复任务。半程恢复时已交待审成品仍由现任主管核对，未交任务才续跑。
8. `decision.respond` 原样带卡片 ID、项目代次、目标版和动作摘要；提问可 answer 或 reject，工具只能 approve 或 reject。无需向模型回发“同意”。`artifact.accept` 限项目活动期；结项后读 `artifact.list` 与 `artifact.export`（校验后的 base64 字节，非宿主文件路径）。草稿不当成最终交付。
9. 命令字段以 `packages/contracts/src/{commands,runtime}.ts` 为准，受认证端到端调用范例见 `test/runtime-ipc.test.ts`。宿主的角色／调度命令不对主台开放。

## 渠道与档案

- 所有设置写入携带上次 `runtime.view.revision` 作为 `expectedRevision`。`channel.put` 定义实际平台和模型能力；API 给出完整 POST 资源，不自动补路径。支持 OpenAI Chat、Responses、自定义兼容、Anthropic 和 Gemini。Gemini 路径含字面量 `{model}`；按是否流式选择对应生成资源。生产目的地须 HTTPS，明文直接服务只允许明确的本机回环。兼容服务才可选匿名。
- `proxy.put` 注册固定 HTTP 代理，`account.put` 显式选 `proxyId` 或 null。禁止改写被绑定的代理；先改绑，再 `proxy.remove`。连接失败不传到其他出口。已有渠道的目的地与协议不可重写，换址用新渠道和账号。API 密钥只在设置写入时传入，不进入主台回读、事件和模型回执。不要把原始业务请求打印到日志。
- `account.select` 的 `drain:wait` 封新准入等待既有尝试，`cancel` 明确中止旧账号下的运行。等候时仍可收件，受影响渠道的新尝试先排队；绑定发生在真实启动时。切换账号不是暂停某一个项目。`account.remove` 去掉设置绑定，重建同名账号会取得新作用域，不自动接管旧登录数据。删除绑定不是擦除第三方档案。`profileRef` 是实例分配的档案散列，不是可由调用方指定的路径。CLI 的 `configured` 不代表已经完成官方登录，不通过读取宿主账号来检测。
- 本机程序须由可信部署流程预置到本实例受管目录 `managed/{agy,codex,claude,opencode}`（Windows 加 .exe）。没有 PATH 回退、自动装包、刷新令牌导入或第三方共用登录。反重力只接受 `google_official`，其他 CLI 用 `managed`。各自需要独立官方授权；M3 不提供登录向导。受管程序缺失、权限不符、工具或选档能力不足时停止，不换型号继续。
- 本地 `runtime-v1.json` 为所有者私有文件，含 API 访问材料，不是加密保险库。不要提交、复制到诊断或交给前端。账号档案独立不等于恶意二进制隔离，必须核验受管程序来源。绑定代理的 CLI 需要 OS 级限制，当前仅有 macOS 实现，其他平台拒绝该组合。

## 升级与退出

- 只追加 v3 `run_outputs` 及其索引和不可变触发器。迁移摘要（按版本依次）：
  - v1 `82a9b3e73843acd1afd0fb3dd5ef997388c9f02241ed71462be0ae2552ca1860`
  - v2 `77a93a0add78df17561dc60d2528c266ba58518573dd3264ed3568a28e091708`
  - v3 `61be947484ad47a6120cb83b885ff5c877af09f9d1994d67539138ffe5944b82`
- 迁移失败整版回滚，不重写旧身份和时间，不为旧消息补发模型请求或伪造回执。升级前先安全关闭并做受控备份；下行恢复用匹配备份，不能让旧程序回写新结构。安装标记、公司库、私有成品、账号和运行配置同属实例；含敏感资料的内容按受控数据处理。
- 退出按宿主关闭协议执行。异常重开时不自动重派、不复用线程；未获外部确认的尝试保守处理。异常掉电可能留下无引用的文件，禁止用宽泛递归清理代替归属校验。

## 复验与范围

- Node 24.12–24.x，使用本仓已有离线依赖。将 HOME、TMPDIR、TMP、TEMP、XDG、npm 和 Cargo 缓存均定位到本仓 `.local/` 下独立目录。关闭外部请求，禁止借用个人账号。根目录先 `npm run stage:desktop`，再 `npm run check`。默认检查依次运行静态、物理隔离、类型、串行测试、主台构建。`git diff --check` 另做；未跟踪文件另查空白和行数。
- 原工作树不准写主台目录时，在 `.local/tmp/` 建等字节临时源码副本，主台取基线 Git 对象，核对摘要后用同一离线依赖运行完整门禁，构建产物只进临时副本。原工作树另跑无需写主台产物的门禁。未改默认构建入口或降低任何检查。
- Rust 在 `apps/desktop/src-tauri` 分别执行 `cargo check --offline` 与 `cargo test --offline`。工具链或离线依赖不可用必须报未验证。Node 侧协议向量不能替代编译结果。
- 仍须另验：正式 UI 对接、原生壳、真实账号登录与模型动态目录、真实公网 TLS 代理与各系统限网、真实设备与高危工具、正式包签名分发。M3 无真实外发、电脑操控或任意文件／命令执行工具。

## 本轮文件清单与验收记录

原工作树基线 `1b371e1`，Node `v24.20.0`。在本仓隔离环境中串行运行：`git diff --check`、`npm run stage:desktop`、`npm run check:static`（129 份文件）、`npm run check:isolation`（124 份文件）、`npm run typecheck`、`npm test` 均退出 0。下列是**原工作树**测试摘要；完整构建的独立复验按上面的方法隔离进行，不能把两轮通过数相加。

```text
ℹ tests 95
ℹ suites 0
ℹ pass 95
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 13790.444583
```

- 相对 M2 的 51 条，增加 44 条：迁移及恢复 2 条，HTTP 及流式协议 11 条，本机渠道 12 条，真实调度 13 条，私有业务通信 6 条。此前的侧车进程用例也扩展至业务请求。全部为本地模拟及真实本地进程，不使用实际账号。
- 重点反例：已提交的下一条消息在换号排空时不能丢；旧档案租约和新档案不能同时放行；流式事件不能冒充完整服务回执；等待工具与模型无响应不能混为一谈；主管退回再交生成新版；暂停一件事不打断另一件；未收到终态的动作不得重做；重启不自动续跑。
- Rust 环境缺少 `cargo`、`rustc`；两个离线命令均未执行到编译或测试（命令不可用，退出 127）。编译、原生运行和供应商在线兼容性为待验项。
- 仅复用了 M1 的清单、私有启动管道、写锁、文件归属与 HMAC 基础，以及 M2 的收件、岗位版、任务、审批、成品、暂停与事件账本；外部渠道的逻辑对照逐项列于来源记录。未增加依赖，未修改原主台或锁文件。新增 39 份、修改 30 份；下表为工作树相对基线的净变更，非提交记录。

| 文件 | 变更 | 行数 |
| --- | --- | ---: |
| `apps/desktop/brief.ts` | 新增 | 91 |
| `apps/desktop/commands.ts` | 新增 | 84 |
| `apps/desktop/dispatch.ts` | 新增 | 36 |
| `apps/desktop/gateway.ts` | 新增 | 181 |
| `apps/desktop/host.ts` | 新增 | 32 |
| `apps/desktop/orchestrator.ts` | 新增 | 213 |
| `apps/desktop/sidecar.ts` | 修改 | 39 |
| `apps/desktop/src-tauri/src/business.rs` | 新增 | 100 |
| `apps/desktop/src-tauri/src/main.rs` | 修改 | 71 |
| `apps/desktop/src-tauri/src/protocol.rs` | 修改 | 221 |
| `apps/desktop/src-tauri/src/sidecar.rs` | 修改 | 76 |
| `apps/desktop/stream.ts` | 新增 | 30 |
| `apps/desktop/subscription.ts` | 新增 | 49 |
| `apps/desktop/tool-definitions.ts` | 新增 | 90 |
| `docs/ARCHITECTURE.md` | 修改 | 112 |
| `docs/HANDOFF.md` | 修改 | 137 |
| `docs/MODULES.md` | 修改 | 75 |
| `docs/THIRD_PARTY_AND_PROVENANCE.md` | 修改 | 38 |
| `packages/company/src/artifacts.ts` | 修改 | 141 |
| `packages/company/src/control.ts` | 修改 | 124 |
| `packages/company/src/inbox.ts` | 修改 | 65 |
| `packages/company/src/index.ts` | 修改 | 51 |
| `packages/company/src/ledger.ts` | 修改 | 99 |
| `packages/company/src/migrations.ts` | 修改 | 65 |
| `packages/company/src/outputs.ts` | 新增 | 85 |
| `packages/company/src/services.ts` | 修改 | 73 |
| `packages/company/src/views.ts` | 修改 | 109 |
| `packages/contracts/src/commands.ts` | 修改 | 102 |
| `packages/contracts/src/index.ts` | 修改 | 9 |
| `packages/contracts/src/product.json` | 修改 | 22 |
| `packages/contracts/src/runtime.ts` | 新增 | 95 |
| `packages/contracts/src/views.ts` | 修改 | 31 |
| `packages/contracts/src/work.ts` | 修改 | 71 |
| `packages/platform/src/business.ts` | 新增 | 134 |
| `packages/platform/src/index.ts` | 修改 | 11 |
| `packages/platform/src/ipc.ts` | 修改 | 88 |
| `packages/platform/src/runtime-files.ts` | 新增 | 150 |
| `packages/runtime/src/acp.ts` | 新增 | 86 |
| `packages/runtime/src/antigravity.ts` | 新增 | 10 |
| `packages/runtime/src/api-request.ts` | 新增 | 80 |
| `packages/runtime/src/api-response.ts` | 新增 | 170 |
| `packages/runtime/src/catalog.ts` | 新增 | 123 |
| `packages/runtime/src/claude-code.ts` | 新增 | 49 |
| `packages/runtime/src/cli-child.ts` | 新增 | 147 |
| `packages/runtime/src/cli-egress.ts` | 新增 | 95 |
| `packages/runtime/src/codex.ts` | 新增 | 107 |
| `packages/runtime/src/direct.ts` | 新增 | 33 |
| `packages/runtime/src/guard.ts` | 新增 | 56 |
| `packages/runtime/src/index.ts` | 修改 | 77 |
| `packages/runtime/src/mcp.ts` | 新增 | 88 |
| `packages/runtime/src/opencode.ts` | 新增 | 17 |
| `packages/runtime/src/policy.ts` | 新增 | 45 |
| `packages/runtime/src/protocol.ts` | 新增 | 76 |
| `packages/runtime/src/session.ts` | 新增 | 204 |
| `packages/runtime/src/settings.ts` | 新增 | 236 |
| `packages/runtime/src/transport.ts` | 新增 | 124 |
| `scripts/check-static.mjs` | 修改 | 92 |
| `scripts/files.mjs` | 修改 | 30 |
| `scripts/stage-desktop.mjs` | 修改 | 65 |
| `test/company-storage.test.ts` | 修改 | 292 |
| `test/fixtures/model-cli.mjs` | 新增 | 172 |
| `test/process.test.ts` | 修改 | 125 |
| `test/runtime-api.test.ts` | 新增 | 311 |
| `test/runtime-cli.test.ts` | 新增 | 307 |
| `test/runtime-company.test.ts` | 新增 | 403 |
| `test/runtime-ipc.test.ts` | 新增 | 264 |
| `test/runtime-support.ts` | 新增 | 123 |
| `test/scenario.ts` | 新增 | 104 |
| `test/storage.test.ts` | 修改 | 159 |
