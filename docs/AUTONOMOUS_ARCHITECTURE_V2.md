# 派司自主编排 V2｜波次 0-A 后端决策稿

基线 `4cc2da58d2a98e5e8aaaa606c705d6349f541c8a`。这是静态审计与待实施设计，不是故障现场复现或上线证明。核心选择：**业务进度归公司账本，进程、模型窗口、桥和界面都是可替换的执行租约或投影**。任何恢复都从已提交事实开始，不能靠重放聊天猜测进度。

## 边界

fb89a104、bad2bcea 完成后方可启动本项目，由总装核对队列；同仓单项目串行波次，独立 worktree。调研重构不限模型消耗，日常巡检、去重和恢复默认零推理，不私换模型。主对话和微信/TG/飞书只见派司，桌面显式直聊大脑/组长保留；原话与附件不可被规划替换。无人更新必须先保护全部在途项目，不能安全接管则延迟更新而非停单。研发门禁不替代独立验收。产品资源、端口、账号、会话、更新信任根隔离；审批和未决副作用不因恢复失效而被绕过。

## 联网依据与取舍

本轮 curl 读取下列原文，固定论文/协议版本以便回查；仅借机制，不引入框架或外部实现。

1. [Anthropic Building Effective Agents](https://www.anthropic.com/engineering/building-effective-agents)：routing 处理已知分流，orchestrator-workers 动态拆解未知工作，evaluator-optimizer 用反馈修订。映射到规则快路、深层派工、独立验收；不让同一生成者给自己放行。
2. [Anthropic Context Engineering](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)：compaction、structured note-taking、多代理隔离互补。压缩工作观察，不压缩授权、老板原始输入或唯一证据；结构化笔记跨窗口。
3. [Yang 等 SWE-agent](https://arxiv.org/html/2405.15793v1)：ACI 控制观察界面，除最近五条外旧观测折成单行。借鉴分页与证据指针，不照搬固定条数，因为单条大结果也可击穿窗口。
4. [Wang 等 OpenHands](https://arxiv.org/html/2407.16741v2)：Action 经 runtime 产生 Observation，事件流隔开执行和决策。派司把工具错误也记成可判定结果；持久游标和恢复屏障是本设计增补，不假设流天然恰好一次。
5. [LangGraph Durable Execution 当前落页](https://docs.langchain.com/oss/python/langgraph/durable-execution) 实际为 Persistence，[Checkpointers](https://docs.langchain.com/oss/python/langgraph/checkpointers.md) 按 thread 和 super-step 保存快照及 pending writes。复用 thread ID 不等于恢复；逐节点提交、区分人工审批中断与自动恢复，外部写另做幂等对账。
6. [Shinn 等 Reflexion](https://arxiv.org/abs/2303.11366)：将反馈生成的反思文本放入 episodic memory 影响下一轮，而非更新权重。限定为有反例的候选经验；结合第 1 项的独立评价，禁止自动升格为公司规则。
7. MCP [生命周期](https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle)、[工具](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)、[传输](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)：initialize 协商后 initialized，tools/list 可分页，支持时 list_changed 重列；带会话 ID 遇 HTTP 404 应重新初始化。目录确认为本产品附加门槛，不把无状态桥等同持久 session。
8. [ACP Session Setup](https://agentclientprotocol.com/protocol/session-setup)：loadSession 能力决定能否 session/load；传当前 mcpServers，历史回放与实时结果分离。加载成功不证明本轮已发现工具。
9. [RAUC Using](https://rauc.readthedocs.io/en/latest/using.html)：系统实际可用才 mark-good，失败 mark-bad。映射为独立守护者管理双槽和试启动；不是直接在 macOS 安装嵌入式更新器。

## 事实与因果边界

路径简记：D=`apps/desktop/`，R=`packages/runtime/src/`，P=`packages/platform/src/`，C=`packages/company/src/`，K=`packages/contracts/src/`；下列文件均以 `.ts` 结尾。行号指基线。箭头为可发生路径，不把静态风险冒充唯一现场根因。

### 1 工具与 IPC：身份、连接、可用性是三件事

R/cli-session-pool:9–19 identity 含账号代次、模型、系统与白名单摘要，不证明新桥活着。R/acp:273–329 runAcp 每轮 withBridge，检查 HTTP 能力、load 返回模型选项并 select，失败可 new；activate 后 :351 prompt。R/mcp:81–97 分别响应 initialize、list，call 才检查 open。可加载旧会话但未观察到当前目录 → 无工具仍可返回自然语言 → :438–450 早期错误恢复不一定触发。R/session:453–490 已有 freshSession 与失效回收，不宜再套无条件重试。

P/ipc:59–77 startIpc 同一 server 分派业务 POST，3 秒收包及空闲 socket 销毁、64 连接上限；慢处理若未另设超时可被误杀，多消费者同时重连可放大排队。R/transport:392–397、445–522 是模型拒绝/首包/闲置分类，不是本机重连控制器；D/repo-queue:223–226、256–287 负责项目互斥与先恢复再移除，不负责网络重连。需原生端关联 boot、请求耗时、断开原因和重拨数才可归因。

### 2 窗口：启动前硬限与运行中软水位脱节

K/context-budget:60–69 从窗口扣输出及储备，用 usage 加增量字节/3 估算，未知可落 safe；R/context-budget:7–44 跟踪告警，R/session:481 仍需发送收尾提示。D/brief:267–340 trimAgyChatPrompt 另按字符扣 schema、system，:300、340 可在模型响应前抛 context_budget_exceeded；:358、417、541–567 又涉及图像、续跑与附加材料。D/context-handoff:148–198 已有交接与 WIP 兜底，但启动前失败可能没有新进度。D/dispatch:41、131、214–248 管账号切换与 ready，D/orchestrator:363–410 管工具、delta、retry；相同输入再排不降低硬限，账号健康与否无关。

### 3 消息：原件与规划、内部与公开没有同一强制边界

D/brief-policies:12–13、74–76 靠提示传递；真正升级在 D/coordination-tools:212–223，用 goal/context 拼正文，虽保留附件但无原文强绑定。D/brain-supplement:71–76 又从目标分隔符取预览；D/async-followup:10–18 将后台 preview 拼回消息。D/chat-tools:66、539–541 为工具与审批入口，D/gateway:75–90、402、454 校验尝试与成品，不能替代来源检查。C/chat-routes:6–22 是模型路由，C/tasks:14–37、60、83–140 约束组织派工，不等于原件链。

D/ext-channel-loops:82、139、209–246 三入口汇聚，语音可能为转写；D/ext-channel-inbound:260、284、296 先 trim 再提交且取 settled.text；D/ext-channels:112、443–450 发送校验不能判定正文受众。原文空白先丢、规划代替原件、内部回复混入公开投影是三种不同风险。截图证实主聊出现内部提示，不据此断言三渠道均已泄漏。

### 4 升级：换包成功早于可用性提交

D/app-restart:92–111 新包 mv 成功立即删除备份，之后才 open；:451、482、528–529 单次票据防循环但提交前删除有丢失窗口。D/host:344–364 有 drain；C/control:268–329 对不明效果可暂停项目，取消旧审批，跳过聊天重排，部分运行复制检查点；C/runs:108–129 支持执行与存点。D/self-heal:47、125、280 处理修订熔断，D/supervisor:265–289 处理睡眠与停滞，均不能在新宿主起不来时回滚。先删旧槽再探活会同时失去恢复执行者与可启动版本。

### 5 守护：已有局部探针，缺跨项目唯一决策

D/mission-patrol:24–26、70–86 默认 30 秒巡项目；C/incidents:64–79 按 run 或 mission/task/failureKey 合并，:334–354 记心跳，跨项目同因仍可能多次升级。D/hindsight:163、254–261 已有默认 20 秒 health 和 sync，P/hindsight-http:157–172 已有 health/handshake；P/hindsight-daemon:74、159–191、217 包含进程清理、可调用模型的记忆桥与启动，P/hindsight-process:14、90–124 管环境和子进程，P/hindsight-store:20、54–86 管本地存储。健康不等于同步游标推进，更不能用生成调用探活。D/evolution-reflect:87、190、207、253 分规则和模型反思，D/auto-distill:75–114 有经验过滤，C/evolution:68–110 有评测和回滚；缺统一的故障到唯一修复单及验收回写关系。

### 6 质量：成品通过不证明独立用户路径通过

D/gateway:402–454 的阅读/内容约束与 C/runs:178–214 的子任务及交付检查是必要条件；这些检查本身不能证明指定部门在该构建双主题真机实测。若仅据父子 passed 结案，回归、旧版录像和自评可能被误当现版证据。

### 前端 Console 专章

待组长并入并行审计：主聊流式、历史、通知与直聊投影，浅深主题、主包及断连状态。未以本稿代验。

### Rust 原生壳专章

待组长并入并行审计：连接所有者、超时、签名、脱离进程守护和平台换槽语义。未以本稿代验。

## 方案比选与唯一决策

|支柱|低成本方向及残留风险|选定方向、治本范围与代价|
|---|---|---|
|1|延长超时、每次冷启易做，无法证明挂载且浪费缓存|代次证明和单飞连接，增加一次握手等待，需适配懒加载|
|2|扩大字符限或自动摘要便宜，仍撞硬限或失真|双预算编译和增量存点，增加分页与磁盘读取|
|3|提示词或前端删前缀便宜，流和渠道可绕过|原件引用与受众隔离，增加持久关联和发布延迟|
|4|脚本重开成本低，无进程外裁决|双槽试启动与全局屏障，可恢复但占额外磁盘、需兼容迁移|
|5|定时唤醒大脑覆盖广，费用高且重复立项|规则事件聚合，成本随新事件增长，误聚类需可拆分|
|6|研发自签快但利益不独立|独立部门按构建签收，增加真机周期，证据缺失阻断发布|

### 统一契约与追加迁移

C/migrations:69、80–87 已登记 v15 并校验对象。仅新增 C/schema-v16，追加版本登记和期望对象测试，不改历史语句/校验和；沿用公司单写事务。以下是拟建表契约，非已执行 SQL。id、摘要、状态、JSON 为 TEXT，时间为 UTC 毫秒、计数/代次为 INTEGER；默认 NOT NULL，`?` 可空，JSON 校验结构与版本，状态 CHECK 限下述枚举，所有业务引用在事务内核对公司和归属。

```
origin(id PK, channel, peerScope, inboundId, rawRef, rawHash, attachmentsJson, createdAt, UNIQUE(channel,peerScope,inboundId))
origin_link(targetKind,targetId,seq,originId FK origin, PRIMARY KEY(targetKind,targetId,seq))
progress(targetId,epoch,seq,runId,rev,checkpointJson,digest, PRIMARY KEY(targetId,epoch,seq))
effect_receipt(actionKey PK,targetId,epoch,state,requestHash,resultRef?,updatedAt)
release_attempt(id PK,oldBuild,newBuild,phase,manifestHash,barrierJson,deadline,rev)
watch_state(scope PK,cursor,failures,nextAt,leaseUntil,rev)
defect(fp PK,state,count,firstAt,lastAt,nextAt,evidenceRef,missionId?,rev)
qa_receipt(missionId,rev,buildHash,round,departmentId,actorId,state,evidenceJson, PRIMARY KEY(missionId,rev,buildHash,round))
```

索引 progress(runId,seq)、defect(state,nextAt)、origin_link(originId)。原件和回执只追加；原始内容及附件走已有授权存储、受保留策略约束，日志仅摘要。`commitStep(target,expectedEpoch,expectedRev,prevSeq,delta)` CAS 同事务写进度、游标和待投递意图；冲突重读，不重复调用。actionKey 绑定公司、逻辑目标、修订、步骤、动作序号与请求摘要，跨尝试稳定；租约 epoch 另验。planned→sent→confirmed/unknown，unknown 仅查回执，绝不盲重放。审批另绑定动作、代次、版本、期限。迁移回归覆盖空库、v15 样本、重复启动、断电事务和旧包拒绝未来版本；回滚不靠逆迁移。

### 六个执行协议

1. `acquire(turn,epoch,expectedSchemaHash,deadline)`：NEW→NEGOTIATED→LISTED→ACTIVE→DRAINED。每轮新认证桥，观察同代真实客户端 initialize/initialized 和完整 list 响应，规范排序名称及 schema 后对照授权目录；空授权不强求工具。load 还需模型配置吻合，历史 update 不算实时。目录变更立即失效。懒发现适配器先验证是否能在 prompt 前发现；不能则走隔离的无业务探测轮、禁止业务调用与发布，仍无证据则明确不可用，不伪造客户端请求。超时销毁旧桥，未交付且未派发时同账号冷建一次，否则从已提交点恢复。IPC 每产品每 boot 唯一连接协调者，DISCONNECTED→CONNECTING→双向认证→READY→BACKOFF；旧代回调丢弃，认证失败停止，瞬断全抖动 250ms×2^n 封顶 30s，5 次开路 60s 单探针，稳定 30s 清零。保留短收包限制，已认证长操作返回有界任务句柄并查询状态，写请求不自动重发。
2. `compile(frame,limits)→fit|page|rotate|invalidConfig`：每次发送前对最终序列化结果同时核字符硬限和窗口减输出、储备、图片及工具开销，usage 加未计增量；未知按渠道保守上界，不把字节/3 当保证。先删重复观察、分页工具结果、折叠历史为证据引用，再缩可选记忆；必需政策、最新拍板、原件索引和下一步不裁。超长原件逐页无损传递并记读取覆盖，不以摘要替代。预计 75% 存点，90% 或下一包不适配即宿主轮换，不依赖模型愿意 handoff。checkpointJson={v,originIds,decisionRev,doneRefs,remaining,nextStep,branch,commit,wipHash,toolCursor,effectKeys,approvalRefs,frameHash}。同项目同角色同模型新尝试独占租约，校验 WIP 和最新决定，旧尝试退出才接管；同 frameHash 同游标连续失败一次即禁止原样重排，最小帧仍超限归配置缺陷。
3. `ingest(authenticatedEvent)→originId` 在 trim 前保存 UTF-8 原件、附件有序引用/摘要/类型/长度，转写另标派生来源；不能获得源附件则标缺失，不冒充完整。补充只追加。`route(originIds,reason,plan)` 由宿主从当前消息派生引用，模型不可传替代原文；逐层授权校验摘要，派工、重试、补充继承有序链。显式桌面直聊优先，普通问答快路，组内交既有组，跨组/重大分析或重复机制失败转深路，不改绑定模型。`publish({originId,seq,audience,kind,bodyRef})` 仅允许绑定入口的 public/final 或宿主固定进度，内部规划、工具流、回执、未分类旧记录默认不外发；深路独立产公开正文，禁止直接转发内部消息，校验失败只发安全状态。流式、历史、推送与渠道共用投影，按入口+seq 去重，直接会话独立 ACL。
4. `prepareRelease(expectedBuild,manifest)`：自动离线打包验签、产品身份和空间检查→STAGED→FENCING→SEALED→TRIAL→COMMITTED 或 ROLLING_BACK→RESTORED。先预检所有项目、聊天、审批、同仓队列与工作树；停止新写入调度，入口有序持久排队，运行到安全点，逐项记录 target/epoch/seq/digest、原状态及队列位置。未知效果、无法迁移审批、超时或快照不足即撤屏障继续旧版，不强杀。单写退出后由独立签名守护者持久化槽位日志、同卷原子切换活动指针；试启动只在一致数据库副本做迁移，原库和旧槽保留，禁外发。首次部署先验证旧版能读原库。60s 内核对新 build、双向 IPC、库完整性、工具握手、全部检查点可解析及恢复队列一一对应，失败/崩溃/断电未提交则守护者复位旧槽原库并验活、隔离坏版本。通过后原子提交包与库配对指针再开放单写，按屏障逐项 CAS 接力和确认，保持原暂停/排队语义；已提交后不得用旧快照覆盖新写。守护日志独立于候选库，重启按日志幂等收敛。无可靠守护者的平台禁换装。
5. 复用现有 tick 与 health，`observe(code,component,phase,buildFamily,evidenceRef)` 以产品域、组件、规范错误码、阶段、兼容版本族生成 fp，排除时间、用户文本和 runId。healthy→suspect→confirmed→filed→verifying→closed；10 分钟内两次独立证据或确定性最小帧复现才确认，鉴权、主动暂停、睡眠、断网分类排除。事务占位和建单关联，跨事务用 fp 幂等收件；每指纹 24h 最多一次，全局每小时最多两单，超额延迟，已有单追加证据。只在真实新缺陷唤醒大脑，排既有维护组，同仓不抢占；验收后同因复发重开关联。Hindsight 连败三次检查身份及同步积压，限自有进程退避重启（每小时至多两次），失败退本地，禁扫其他产品；每日一次有新证据才做规则反思并推进游标，不调用生成桥，模型反思仅合并到获准的新缺陷分析。
6. `recordQaVerification` 与 `verifyQaGate` 按角色隔离，不绑定固定部门。大脑可转交同部门非作者的专职验收岗；核验在岗身份与部门归属，排除研发任务原负责人、实际负责人、执行者及交付作者，要求构建及修订一致，证据含设备、主题、步骤、预期/实际、脱敏截图引用、反例和复测。pending→testing→rejected→新轮或 passed；任一未验证不放行。连续两轮同因退回触发重新设计。研发交付进入待验而非结案，独立验收任务不得递归要求自己再送验。发布与结案双门禁，候选包在隔离真机先测，正式换装后复核。

## 串行路线与独占白名单

以下沿用路径简记；`+` 为新增，测试名为拟新增仓内离线用例（总装先核测试目录）。同波各行互斥，跨波先合入依赖再开工。每条先跑真实模块正常路径，再做故障注入；协议替身只作反例，真实 CLI、渠道、桌面未实测不得记通过。

|波/验收|独占源文件及测试名|主路径断言；反例|
|---|---|---|
|1 基础|C/+schema-v16、migrations、+progress-ledger，K/+continuity；ledger-v16|v15 样本升级、重开读回；断电、双写 CAS、旧校验和|
|2A a2|R/acp、mcp、cli-session-pool、+bridge-lease；bridge-ready|真实新建/重启/load 后可列及调用授权只读工具；旧桥、空目录、迟到 delta、不重复写|
|2B a2|P/ipc、D/+ipc-jobs；ipc-reconnect|真实回环认证及慢操作完成；并发断连单飞、旧 boot、错误身份、睡眠恢复|
|2C a3|K/context-budget、R/context-budget、session、+frame-budget、D/brief、context-handoff、dispatch、+brief-compiler；budget-resume|长中文、多图、历史折叠后跨尝试完成；边界±1、未知 usage、超长单件、相同帧熔断|
|2D a4|D/coordination-tools、chat-tools、brain-supplement、async-followup、brief-policies、+origin-router，C/chat-routes、tasks；origin-chain|主聊快慢与两种直聊、补充后原件逐字节一致；伪造引用、附件换序、越权|
|2E a4|D/ext-channel-inbound、ext-channels、ext-channel-loops、+public-projection；channel-public|三渠道分别入站至公开回执；空白、重复消息、内部流、跨群误投|
|3A a5|D/app-restart、host、repo-queue、+release-barrier，C/control；release-resume|两在途项目加排队项目升级后逐一接力；坏包、守护者崩溃、审批待决、断电各阶段、旧库回滚|
|3B a6|D/mission-patrol、hindsight、evolution-reflect、auto-distill、self-heal、supervisor、+health-policy，P/hindsight-http、hindsight-daemon，C/incidents、evolution；watch-dedup|真实健康检查、同步、规则反思、跨项目一单；重启风暴、禁用、假阳性、日常模型调用计数为零|
|3C a7|C/reviews、organization、+qa-gate；qa-release-gate|按角色隔离，同部门非作者可退回和复验；作者自签、旧构建、缺主题、无设备证据均拒绝；连续两轮同因退回须重新设计|
|4 总装 a2–a7|D/orchestrator、commands、+continuity-wiring，包出口、登记与文档由组长单写；continuity-e2e|跨渠道长单→工具续聊→换包→恢复→独立验收；断连与超限叠加时无重复效果、无漏单|

Console、Rust 文件边界与收敛设计已并入下方专章。D/chat-tools 已 600 行，D/orchestrator 599、commands 584、brief 578、app-restart 559、ext-channels 534、gateway 526、R/transport 530、session 515：先迁出职责再接线，满档文件净减，transport 不承接 IPC；新模块目标 ≤350 行，全部 ≤600，零显式 any、零未登记依赖。公司层仅持久化与纯规则，不依赖模型 SDK/UI。组长同步 MODULES、CODE_MAP 与交接文档，串行全量离线门禁、桌面资源、Rust、主包 <500 kB、离线打包；非作者专职验收岗在操控提示可见的真机浅深双主题挑刺，失败回到对应波，验收通过后受保护换装、验活与推仓。

## 前端 Console 专章（波次 0-B 收敛设计）

### 1. 源码根因与级联链路
- **IPC 断连重连风暴（a2）**：`apps/console/src/state/useHostLiveSync.ts:296-481` 单次失败即置 `disconnected = true` 并发出 `stream_lost`，`classifyStreamRecovery`（L11-19）不区分 `bootChanged` 与同 `bootId` 瞬断，恢复时同时引爆 3 层重叠并发请求（LiveSync 直发 10 路 + `forceFullSync()` Wave 0/A/B + `fullResyncHandlerRef` 17 路），瞬时发射 38–65+ IPC（叠加 Rust 前置 `/handshake` 达 50–85+ 短连接 HTTP），直接撞满侧车 `maxConnections = 64` 与 3s 硬超时，形成自激重连循环；`useConsoleApp.ts:561-563` 无冷却重复弹「已重连」Toast；`client.ts:103-105` 抹平 Tauri 原始字符串错误码，`ipc-errors.ts:418,565` 将本机 IPC 拥塞与远端外网代理故障混报同一文案。
- **上下文超限提示（a3）**：任务作用域与主对话作用域复用同一提示路径，容易向用户暴露误导性的聊天「翻篇」文案；自动交棒间隙若旧 attempt 先显红卡会造成闪烁割裂。
- **统一「派司」单一人格（a4）**：`ChatMessageList.tsx` 对主对话中升级的大脑回复单独渲染「总控大脑」标签并原样透出「给前台的执行提示：…」引用块，破坏单一人格体感；须与左侧显式直聊「总控大脑」及各组长窗口清晰隔离。
- **生命周期与自主守护（a5/a6）**：无人升级排空/重启期间若直接切入全屏 `StartupGate blocked` 会打断浏览体验；健康巡检立项须融入既有任务看板且遵守单区域 `≤ 1` 层嵌套、`≤ 2` 徽章与零布局重排 CSS 动画红线。

### 2. 收敛方案与前端独占白名单
- **前端泳道 F1（通信稳定 + 生命周期与健康守护）**：
  - 新增 `apps/console/src/state/live-sync-machine.ts`（共享连接状态机：截断指数退避 + Full Jitter、`reconnecting/restarting/offline` 分态、暂停心跳/事件双循环互踩）、`apps/console/src/api/resync-scheduler.ts`（同 `bootId` 瞬断仅增量 `events.after` 不清 `drafts`；真 `bootChanged/gap` 按 3 波次 + 桌面并发 `≤ 4` / 远端 `≤ 3` 信号量 + VIP 写通道 + `keyedSingleFlight` 去重 + 30s Toast 冷却）、`apps/console/src/api/host-hydrate-aux.ts`、`apps/console/src/state/useResyncHandlers.ts`、`apps/console/src/api/ipc-domain-errors.ts`、`apps/console/src/api/ipc-transport-errors.ts`（保留 `unavailable/ipc_busy/ipc_restarting/ipc_timeout` 语义并与远端网络错误彻底分离）、`apps/console/src/components/SystemLifecycleBanner.tsx`（32px 单行 hairline，五态克制呈现，零布局重排动画）、`apps/console/src/api/health-guard-format.ts`。
  - 瘦身并接线：`ipc-errors.ts`（597→≤310）、`useConsoleApp.ts`（591→≤470）、`client.ts`（585→≤520）、`useHostLiveSync.ts`、`ipc-error-reasons.ts`、`SettingsAboutPanel.tsx`、`SettingsHindsightCard.tsx`、`GlobalMissionsBoard.tsx`、`MissionKanbanView.tsx`、`self-heal-format.ts`、`App.tsx`。
- **前端泳道 F2（统一「派司」单一人格 + 上下文自动续接体验）**：
  - 新增 `apps/console/src/api/unified-persona.ts`（主对话层将前端快回与升级深层统一投影为单一人格「派司」并防御性净化内部转达提示，同时 100% 保留独立直聊大脑/组长标签页身份与历史）、`apps/console/src/api/context-continuation-format.ts`（隔离 `chat` 与 `task` 作用域，消费 `context.continuation` 静默态，单测强制断言 `task` 永不含「翻篇」）。
  - 接线：`host-projection-chat.ts`、`ChatMessageList.tsx`、`ChatView.tsx`、`ChatCards.tsx`、`chat-format.ts`、`chat-approvals-filter.ts`、`agent-chat-merge.ts`、`useDesktopAlerts.ts`。
- **前端硬门禁**：单文件 `≤ 600` 行、零显式 `any`、零原生 `<select>`、零危险 HTML 注入、零布局重排动画、主包 `< 500 kB`、浅/深双主题 + 宽/中/窄三视口无头 Chromium 截屏目检。

## Rust 原生壳专章（波次 0-C 收敛设计）

### 1. 源码根因与不变量
- `apps/desktop/src-tauri/src/protocol.rs:199-220` 与 `business.rs:195-212` 每次调用都在阻塞线程内新建 `reqwest::blocking::Client` 且服务端 `packages/platform/src/ipc.ts` 显式 `Connection: close`，缺乏按启动代次隔离的复用连接池；并发敏感命令各自触发 `/handshake` 放大连接与 nonce 消耗（每 boot 65,536 上限）；`ipc.ts` 的 3s socket 空闲销毁会在慢上传/静默长轮询早于 Rust 截止断开。
- `apps/desktop/app-restart.ts:48-111` 的换包脚本用两次 `mv` 且在 `open` 前立即删备份，既无法阻止中间空窗，也不能在新包启动失败或健康检查不通过时自动回滚旧包；`hasActiveMissions` 遇在途任务直接拒绝而非协同排空封存。

### 2. 收敛方案与原生层文件白名单（零新增 Cargo 依赖）
- **按启动代次隔离的共享 IPC Transport**：
  - 新增 `apps/desktop/src-tauri/src/ipc_policy.rs`（统一命令分级表、分层超时、有界并发准入：控制 8 / 重载 4 / 轮询 8 / 验身保留 1，满则明确返回 `ipc_busy` + `retryAfter`）、`apps/desktop/src-tauri/src/ipc_transport.rs`（每已验证 Sidecar 启动代次持有共享 `reqwest::blocking::Client`，禁代理/重定向/隐式重试，keep-alive 池与 TS 侧 15s keepAliveTimeout 对齐；同代并发验身单飞合并，保留私管初验与敏感请求强绑定及「仅未发送且旧进程确死才转投一次」不变量）。
  - 精简接线：`business.rs`、`protocol.rs`、`session.rs`、`sidecar.rs`、`main.rs`（仅保留既有 crate：`tauri 2`/`serde`/`serde_json`/`ring`/`hex`/`reqwest`，零新增依赖，单文件均 `≤ 600` 行）。
- **macOS 原子换包 + 独立 Watchdog 探活自动回滚（含 Windows 平台契约槽位）**：
  - 新增 `apps/desktop/src-tauri/src/update_journal.rs`（原子落盘事务日志：`Prepared → Draining → Sealed → Exited → Swapped → Probing → Committed` / `RollbackIntent → RolledBack`）、`update_macos.rs`（同卷预检 + `renameatx_np(..., RENAME_SWAP)` 真原子目录交换，严禁两次 rename 与提前删旧槽）、`update_probe.rs`（拉起新包并按限定窗口轮询私管健康探针：核验挑战、tx、build/version、新 boot、IPC、库兼容与恢复队列就绪）、`update_windows.rs`（显式平台契约槽位，未实现返回明确 unsupported）、`update_handoff.rs`（Tauri 命令接线）、以及独立脱离进程辅助可执行文件 `apps/desktop/src-tauri/src/bin/pios_watchdog.rs`（负责退出确认、原子交换、健康探测、失败自动反向原子交换回滚拉起旧版并记录回滚诊断，异常重启按持久事务日志幂等收敛）。
  - 离线验证：Rust 单测 + 仓内 `.local/` 同卷双测试包真实换包与「坏新包启动失败自动回滚旧包」端到端演练，全量 `cargo check / test / clippy -- -D warnings` 零警告。

