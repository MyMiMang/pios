# PiOS · M4 评审交接

基线 `main@f355b9f`（M3），本次为未提交的 M4 后端改动。原应用标识与开发版本保持不变。执行边界见 [架构](ARCHITECTURE.md)，模块归属见 [模块地图](MODULES.md)，依赖与适配器来源见 [来源记录](THIRD_PARTY_AND_PROVENANCE.md)。

## 可以验收的变化

- 实际员工会话可在获准范围内处理文件、运行隔离 Node、锁定技能版本或调用本实例的 MCP 扩展。总经理与主管不直接拥有执行工具。模型编造操作者、审批种类或尝试号无效。设备驱动按宿主注入，不是内置可用的真实设备。
- 领票和启动审计是一个事务。未消费授权不能借策略变更继续使用，已消费但未确认的动作进入待核实；主台先停本项目、排空真实尝试，再由老板核实。关闭或中断不能冒充成功，不能因有成品草稿就提前结项。
- 内置浏览器使用独立档案。员工遇到本人验证会等待，不解题、不提交、不重放。助理桌面与本机电脑不相互替代；本机总开关初始关闭。已验 macOS 系统沙箱与真实本地进程组，不等于验证了真实浏览器、容器或键鼠。
- 六条新命令均沿原双向签名通道接入。`apps/console/` 没有改动；正式主台须另行合流。现有开发壳能通过构建，不代表正式 UI 已接通。

## M4 接线速查

调用均为 `company_command({ command: { kind, ...字段 } })`。表中是验签且 `ok:true` 后的 `value`，不要直接使用整个信封。主台不接收工具执行、任意路径、安装驱动、批准令牌或引导通信的通用入口。

| kind | 字段 | 成功值与注意事项 |
| --- | --- | --- |
| `tools.policy.get` | 无 | `ToolPolicy`。初始化公司前可用。展示 `conflictWarning`，不能从进程扫描推断别的程序是否在用键鼠。 |
| `tools.policy.set` | `expectedRev, patch` | 返回新策略。只传改动的布尔项；空补丁、未知字段拒绝。过期版返回 `conflict`，重取设置，不自动重按。 |
| `scene.list` | 无 | `{cursor,policy,scenes}`。逐员工显示 `runId, missionId, missionEpoch, taskId, roleId, roleTitle, model, state, step, lastTool, browser, awaitingTakeover, screenshotIndex`。无索引显示“暂无画面”，不得伪造图片。 |
| `browser.takeover` | `runId, missionId, expectedEpoch` | `BrowserSessionView`。以当前现场中的 `missionEpoch` 为期望值。仅收到 `human_control` 后才允许人工操作。 |
| `browser.release` | 同上 | `PageSummary {title,url,elements}`。仍有挑战时返回 `conflict` 且继续人工控制，暂停/过期句柄不能交回。 |
| `artifact.revise.request` | `id, clientId, instruction` | `InboxMessage`。`id` 是已结项最终成品编号。按原键原参数重试幂等；不是审批、回答或覆盖。跟踪新的收件和项目，原件仍可导出。 |

- 策略为 `builtinBrowser=true, assistantDesktop=false, hostControl=false, askBeforeOutbound=true, askBeforeEditFile=true`，起始 `rev=1`。即使偏好设成不问，写入、外发、设备输入仍须单次确认。无相应引擎时返回不可用，打开策略不会自动装软件或授权所有岗位。
- 打开现场时取一次快照；按 `events.after` 的单独游标跟踪 `tool.* / browser.* / tools.policy.changed / artifact.revision_requested`，有变化再取现场。不要用现场水位跳过主时间线上未消费的事件。`takeover_requested` 表示在等你，`human_control` 表示由你操作，`returning` 在交接。控制权改变后旧卡不能再点击，交回不等于批准动作或恢复已暂停项目。断线先重查，不自动重放。
- 工具审批与 M3 共用 `decision.respond`；有 `pendingUnknownEffects` 时先显示待核实，查看实际结果后针对对应运行调 `effects.confirm`，再由本人明确继续或取消。`unknown` 既不是成功，也不等于未发生。不要在报错或重启时自动重试。
- 续改会在新项目继承原硬约束，不继承原审批。文本或 JSON 预览有 8,192 字节边界，二进制仅提供元数据；不是任意二进制编辑器。同一活动任务的版链续改仍用员工的 `artifact.revise`，不与主台完成后的新指令混用。
- 可直接对照 `test/tools-browser.test.ts` 的完整签名命令往返，以及 `test/process.test.ts` 对独立暂存侧车的运行验证。请求体、文件内容与页面敏感信息不应进入诊断日志。

## 宿主接入要点

1. `startHost(fixture?, engines?)` 统一装配。设备实现通过 `ToolEngines` 提供；应用源代码、模型参数和网页不能自行注册新能力。操作只在本次 `RunContext` 内有效。模型侧点号按 M3 编码为双下划线，审批与审计保留原名。
2. 文件选择能力由可信宿主调用 `kit.selectFile` 定向签发，不向主台开放任意路径接口。私有目录 `skills/` 和 `extensions/` 不依赖宿主全局设置。由可信部署方通过 `skillRegistry(files).publish`、`mcpRegistry(files).install` 配置；只有精确版本引用和明确风险生效。签发选择、安装扩展和管理技能没有独立 UI。
3. 内置沙箱只接受 `node` 和 `node-check`，默认无网，不是通用 shell。可写执行会备份本尝试工作文件，网络只能是具备系统级限制的固定回环代理。无受管运行器拒绝。终止仅面向本次拥有的进程组，不做全机扫描。
4. 真实浏览器必须按尝试给定的数据目录启动，支持动作代次比对与原子转交。设备实现必须保证锁屏、敏感窗口、系统安全输入与前台目标在真正发出动作时依然安全。助理桌面只关闭登记的句柄。适配器失联需保守处置，不能把中止请求当成操作已撤销。

## 前端接线顺序

1. 本地主窗口先调用 `verify_sidecar`，成功后通过 Tauri `company_command`，参数为 `{ command }`，其中 `command` 是 `@pios/contracts` 中的 `BusinessCommand` 判别联合。普通浏览器无该桥时保持不可用，禁止猜端口、保存私管道信息或直接向本机地址发送业务数据。
2. 分清两层错误：壳调用失败代表来源、连接或签名不可用；验签通过的业务结果为 `{ ok:true,value }` 或 `{ ok:false,code }`。不能把 HTTP 200 当作业务成功。`conflict / stale_version / cursor_expired` 先更新快照，不替老板重按审批或重发非幂等动作。发生断线先查已有记录。
3. 首次启动 `runtime.view` 可用，`console.snapshot` 在未建公司时返回 `not_found`。先登记实际渠道、账号和可选代理，再用 `company.initialize` 提交允许模型及总经理岗位。正常读取 `console.snapshot`；部门与历史项目分别读 `department.view`、`mission.tree`。既有公司跳过初始化。
4. `executive.configure` 带 `expectedRev`，只影响后续新消息。`company.models` 带 `expectedRulesEpoch`，只授权已登记的渠道与模型。展示时把“选了什么、发送了什么、服务确认了什么”分开；没有提供方回显不标为已确认。Fast 三态不由颜色或模型名字推断。用量未知显示未知。
5. `message.submit` 的 `message.clientId` 由主台为一次用户动作生成并保留到确认收件。网络重试使用原键、原载荷。返回的是收件而非模型回答；用 `message.result` 按收件 ID 对账。项目补充带 `targetMissionId / expectedEpoch`，引用指定 `replyToId`；独立新消息不带这两项。项目终审已被认领时，新的项目内追问可能返回 `busy`，本次未收件；刷新后让用户选择，不擅自改为独立消息。翻篇调用 `segment.turn`。临时问答仍有本地收件记录，不承诺阅后即焚。
6. `events.after` 从快照 `cursor` 开始，按 `nextCursor` 翻页，`hasMore` 为真时先读完；`stream.after` 独立维护 `bootId + nextCursor`，按 `runId + attempt` 拼接文本。两者都支持 `waitMs:0..25000`（不传立即返回），一次请求一个带签名的页面。断连或 `gap` 先以快照、项目树、收件结果重新对账，勿把不同启动代次拼到一起。`settled` 是停止显示流，不等同于业务成功。
7. `mission.pause` 带 `expectedEpoch`。界面显示 pausing，待目标运行实际排空后再显示 paused。已有 `pendingUnknownEffects` 时，老板逐个核实并调 `effects.confirm`，再明确 `mission.resume` 或 `mission.cancel`。不能用恢复旧连接代替恢复任务。半程恢复时已交待审成品仍由现任主管核对，未交任务才续跑。
8. `decision.respond` 原样带卡片 ID、项目代次、目标版和动作摘要；提问可 answer 或 reject，工具只能 approve 或 reject。无需向模型回发“同意”。`artifact.accept` 限项目活动期；结项后读 `artifact.list` 与 `artifact.export`（校验后的 base64 字节，非宿主文件路径）。草稿不当成最终交付。
9. 命令字段以 `packages/contracts/src/{commands,runtime,tools}.ts` 为准，受认证端到端调用范例见 `test/runtime-ipc.test.ts`。宿主的角色／调度命令不对主台开放。

## 渠道与档案

- 所有设置写入携带上次 `runtime.view.revision` 作为 `expectedRevision`。`channel.put` 定义实际平台和模型能力；API 给出完整 POST 资源，不自动补路径。支持 OpenAI Chat、Responses、自定义兼容、Anthropic 和 Gemini。Gemini 路径含字面量 `{model}`；按是否流式选择对应生成资源。生产目的地须 HTTPS，明文直接服务只允许明确的本机回环。兼容服务才可选匿名。
- `proxy.put` 注册固定 HTTP 代理，`account.put` 显式选 `proxyId` 或 null。禁止改写被绑定的代理；先改绑，再 `proxy.remove`。连接失败不传到其他出口。已有渠道的目的地与协议不可重写，换址用新渠道和账号。API 密钥只在设置写入时传入，不进入主台回读、事件和模型回执。不要把原始业务请求打印到日志。
- `account.select` 的 `drain:wait` 封新准入等待既有尝试，`cancel` 明确中止旧账号下的运行。等候时仍可收件，受影响渠道的新尝试先排队；绑定发生在真实启动时。切换账号不是暂停某一个项目。`account.remove` 去掉设置绑定，重建同名账号会取得新作用域，不自动接管旧登录数据。删除绑定不是擦除第三方档案。`profileRef` 是实例分配的档案散列，不是可由调用方指定的路径。CLI 的 `configured` 不代表已经完成官方登录，不通过读取宿主账号来检测。
- 本机程序须由可信部署流程预置到本实例受管目录 `managed/{agy,codex,claude,opencode}`（Windows 加 .exe）。没有 PATH 回退、自动装包、刷新令牌导入或第三方共用登录。反重力只接受 `google_official`，其他 CLI 用 `managed`。各自需要独立官方授权；当前不提供登录向导。受管程序缺失、权限不符、工具或选档能力不足时停止，不换型号继续。
- 本地 `runtime-v1.json` 为所有者私有文件，含 API 访问材料，不是加密保险库。不要提交、复制到诊断或交给前端。账号档案独立不等于恶意二进制隔离，必须核验受管程序来源。绑定代理的 CLI 需要 OS 级限制，当前仅有 macOS 实现，其他平台拒绝该组合。

## 升级与退出

- 在 v3 基础上仅追加 v4 `tool_audit_log`、`browser_sessions`、`tool_policies` 及对应索引、触发器和初值。迁移摘要（按版本依次）：
  - v1 `82a9b3e73843acd1afd0fb3dd5ef997388c9f02241ed71462be0ae2552ca1860`
  - v2 `77a93a0add78df17561dc60d2528c266ba58518573dd3264ed3568a28e091708`
  - v3 `61be947484ad47a6120cb83b885ff5c877af09f9d1994d67539138ffe5944b82`
  - v4 `443f99b3060b92f72094ffa72ed386b24668026b754805e66a2ebcf28b1a99f7`
- 迁移失败整版回滚，不重写旧身份和时间，不为旧消息补发模型请求或伪造回执。升级前先安全关闭并做受控备份；下行恢复用匹配备份，不能让旧程序回写新结构。安装标记、公司库、私有成品、账号和运行配置同属实例；含敏感资料的内容按受控数据处理。
- 退出按宿主关闭协议执行。异常重开时不自动重派、不复用线程；未获外部确认的尝试保守处理。异常掉电可能留下无引用的文件，禁止用宽泛递归清理代替归属校验。

## 复验与范围

- Node 24.12–24.x，使用本仓已有离线依赖。将 HOME、TMPDIR、TMP、TEMP、XDG、npm 和 Cargo 缓存均定位到本仓 `.local/` 下独立目录。关闭外部请求，禁止借用个人账号。根目录先 `npm run stage:desktop`，再 `npm run check`。默认检查依次运行静态、物理隔离、类型、串行测试、主台构建。`git diff --check` 另做；未跟踪文件另查空白和行数。
- 原工作树不准写主台目录时，在 `.local/tmp/` 建等字节临时源码副本，主台取基线 Git 对象，核对摘要后用同一离线依赖运行完整门禁，构建产物只进临时副本。原工作树另跑无需写主台产物的门禁。未改默认构建入口或降低任何检查。
- Rust 在 `apps/desktop/src-tauri` 分别执行 `cargo check --offline` 与 `cargo test --offline`。工具链或离线依赖不可用必须报未验证。Node 侧协议向量不能替代编译结果。
- 本机未提供 `cargo`、`rustc`。仅调整 Rust 侧接管及交回请求的等待时限，未验证 Rust 编译、测试或真实原生窗口。没有新增 Rust 依赖。
- **未验证**：真实浏览器二进制、Docker/VM/WSL、真实 CUA 与键鼠、锁屏/多显示器/系统授权、跨平台文件权限与限网、正式主台集成、供应商真账号与联网、安装包签名发布。当前验证使用隔离临时目录、真实本地回环与测试驱动，没有探测个人数据或生产程序。

## M4 验收记录

主工作树使用 Node `v24.20.0`，执行 `git diff --check`、`npm run stage:desktop`、`npm run check:static`、`npm run check:isolation`、`npm run typecheck`、`npm test`。下列是主工作树串行测试的原始统计，完整构建另在同源临时副本执行。

```text
ℹ tests 132
ℹ suites 0
ℹ pass 132
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 24491.164458
```

复核要点：单项目停止不影响并行项目；先批准再撤权仍不能领票；父进程先退出的后代也会被收回；扩展握手期间换配置不能再发实际动作；页面交回没有自动点击；驱动迟到不能重新登记现场；领票、迁移失败整体回滚。文件和数据库确认的是不同事实，异常后不使用自动重试掩盖不明结果。

## 文件清单（相对仓库根）

共 65 个文件：新增 27 个，修改 38 个。行数包括空行；不含忽略的暂存资源和测试产物。

| 文件 | 变化 | 行数 |
| --- | --- | ---: |
| `apps/desktop/brief.ts` | 修改 | 104 |
| `apps/desktop/commands.ts` | 修改 | 94 |
| `apps/desktop/gateway.ts` | 修改 | 170 |
| `apps/desktop/host.ts` | 修改 | 34 |
| `apps/desktop/orchestrator.ts` | 修改 | 267 |
| `apps/desktop/package.json` | 修改 | 4 |
| `apps/desktop/src-tauri/src/business.rs` | 修改 | 103 |
| `apps/desktop/tool-definitions.ts` | 修改 | 91 |
| `apps/desktop/tool-dispatch.ts` | 新增 | 77 |
| `docs/ARCHITECTURE.md` | 修改 | 143 |
| `docs/HANDOFF.md` | 修改 | 163 |
| `docs/MODULES.md` | 修改 | 110 |
| `docs/THIRD_PARTY_AND_PROVENANCE.md` | 修改 | 47 |
| `package-lock.json` | 修改 | 72 |
| `packages/company/src/approvals.ts` | 修改 | 124 |
| `packages/company/src/control.ts` | 修改 | 130 |
| `packages/company/src/inbox.ts` | 修改 | 65 |
| `packages/company/src/migrations.ts` | 修改 | 68 |
| `packages/company/src/revisions.ts` | 新增 | 37 |
| `packages/company/src/schema-v4.ts` | 新增 | 46 |
| `packages/company/src/services.ts` | 修改 | 79 |
| `packages/company/src/tasks.ts` | 修改 | 108 |
| `packages/company/src/tools.ts` | 新增 | 197 |
| `packages/company/src/views.ts` | 修改 | 109 |
| `packages/contracts/src/index.ts` | 修改 | 10 |
| `packages/contracts/src/runtime.ts` | 修改 | 96 |
| `packages/contracts/src/tools.ts` | 新增 | 47 |
| `packages/platform/src/hard-guard/index.ts` | 修改 | 103 |
| `packages/platform/src/index.ts` | 修改 | 13 |
| `packages/platform/src/tool-files.ts` | 新增 | 317 |
| `packages/platform/src/writer.ts` | 修改 | 63 |
| `packages/runtime/src/policy.ts` | 修改 | 49 |
| `packages/runtime/src/protocol.ts` | 修改 | 78 |
| `packages/runtime/src/session.ts` | 修改 | 221 |
| `packages/tools/package.json` | 新增 | 11 |
| `packages/tools/src/browser.ts` | 新增 | 251 |
| `packages/tools/src/core.ts` | 新增 | 101 |
| `packages/tools/src/desktop.ts` | 新增 | 107 |
| `packages/tools/src/host-cua.ts` | 新增 | 151 |
| `packages/tools/src/index.ts` | 新增 | 8 |
| `packages/tools/src/mcp-client.ts` | 新增 | 188 |
| `packages/tools/src/sandbox-runner.ts` | 新增 | 161 |
| `packages/tools/src/sandbox.ts` | 新增 | 55 |
| `packages/tools/src/skills.ts` | 新增 | 80 |
| `packages/tools/src/toolkit.ts` | 新增 | 145 |
| `packages/tools/src/workspace.ts` | 新增 | 107 |
| `scripts/check-static.mjs` | 修改 | 118 |
| `scripts/files.mjs` | 修改 | 30 |
| `scripts/stage-desktop.mjs` | 修改 | 67 |
| `scripts/test-workspaces.mjs` | 新增 | 19 |
| `scripts/test.mjs` | 修改 | 28 |
| `test/company-storage.test.ts` | 修改 | 295 |
| `test/process.test.ts` | 修改 | 180 |
| `test/product.test.ts` | 修改 | 100 |
| `test/scenario.ts` | 修改 | 105 |
| `test/storage.test.ts` | 修改 | 159 |
| `test/tools-browser.test.ts` | 新增 | 281 |
| `test/tools-computer.test.ts` | 新增 | 251 |
| `test/tools-extensions.test.ts` | 新增 | 220 |
| `test/tools-gates.test.ts` | 新增 | 34 |
| `test/tools-sandbox.test.ts` | 新增 | 232 |
| `test/tools-storage.test.ts` | 新增 | 170 |
| `test/tools-support.ts` | 新增 | 130 |
| `test/tools-workspace.test.ts` | 新增 | 179 |
| `tsconfig.json` | 修改 | 5 |
