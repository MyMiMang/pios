# 模块地图
路径均相对仓库根。工作区包的入口为各自 `src/index.ts`，桌面侧车用显式相对导入，暂存后不依赖开发工作区链接。
| 目录或文件 | 责任与依赖 |
| --- | --- |
| `package.json`、`package-lock.json`、`.npmrc`、`tsconfig*.json` | 八个工作区、依赖闭包、安装行为和严格类型配置 |
| `packages/contracts/src/product.json`、`product.ts`、`hard-guard/ports.json` | 产品事实、配置校验、禁止端口及冻结入口 |
| `packages/contracts/src/organization.ts` | 品牌化 ID、模型池、技术保护常量、部门、岗位及不可变版本 |
| `packages/contracts/src/work.ts` | 收件、根项目、验收、责任树与 DAG、尝试、排空、确认卡和成品 |
| `packages/contracts/src/learning.ts` | 记忆分区与墓碑、复盘、版本头和回退 |
| `packages/contracts/src/ipc.ts` | 引导帧、身份、挑战与错误；业务契约见 runtime.ts |
| `packages/contracts/src/commands.ts` | 主台、在岗角色、调度宿主三类命令与输入，角色无权选择调用人 |
| `packages/contracts/src/views.ts` | 主台快照、项目树、完整事件信封、分页与水位 |
| `packages/contracts/src/incidents.ts` | 异常工单、升级路由与运行心跳只读契约 |
| `packages/platform/src/hard-guard/{index.ts,signatures.json}` | 跨产品拒绝表、路径词法、物理路径与工作区边界 |
| `packages/platform/src/{root,ownership}.ts` | 三平台私有根、标记、权限、SQLite 伴生路径 |
| `packages/platform/src/{writer,housekeeping}.ts` | OS 独占写锁、仅登记文件的清理能力 |
| `packages/platform/src/artifact-storage.ts` | 写锁下的私有字节库；文件名只由服务端生成，哈希读回与本次写入失败补偿 |
| `packages/platform/src/{ipc,client,proof}.ts` | 私有回环、客户端、双向证明；明确注入宿主后才开放业务入口 |
| `packages/company/src/index.ts` | 显式持锁、开关库、WAL、故障重开；仅隔离测试有原始 SQL 句柄 |
| `packages/company/src/{migrations,schema-v2}.ts` | M1 原摘要、增量 DDL、严格表、外键、索引、触发器与启动校验 |
| `packages/company/src/{services,ledger}.ts` | 本地领域入口、读写事务、受影响行数、错误类型、同事务事件 |
| `packages/company/src/{records,validate}.ts` | 行记录解码、输入白名单、模型及岗位校验、动作规范化 |
| `packages/company/src/{access,inbox}.ts` | 在途身份、执行与版本校验；独立收件、幂等、翻篇 |
| `packages/company/src/organization.ts` | 唯一岗位、模型池、部门与任命、版本头、结束聘任与归档 |
| `packages/company/src/{tasks,reviews}.ts` | 立项、建部、招聘并派单、依赖边、直接上级验收及根交付 |
| `packages/company/src/{runs,control}.ts` | 新尝试与失败熔断、排队派发、单停排空、核实、恢复与重开 |
| `packages/company/src/{schema-v8,incidents,supervision}.ts` | 增量工单、心跳与有效改派账本；按责任树监督、纠偏和升级 |
| `packages/company/src/approvals.ts` | 冻结穿透路径、待决、一次性应答与领用、撤销和过期 |
| `packages/company/src/artifacts.ts` | 版本链、同源续改、独立复核、校验与导出；提供同项目责任树 ACL 保护的 UTF-8 分段读取和二进制元数据保护；文件访问委托平台层 |
| `packages/company/src/views.ts` | 快照、组织、项目树、历史成品与增量游标投影 |
| `packages/runtime/src/index.ts` | 按实例组合目录、账号、适配器和会话；显式工厂 |
| `apps/console/{index.html,src/main.tsx,src/handshake.ts,src/App.tsx}` | 启动门禁、桥接验证与正式主台入口；完整模块见下方 M6 表 |
| `apps/desktop/sidecar.ts` | 接收父随机帧，明确启动、认证与 `stdin` EOF / `SIGTERM` / `SIGINT` 优雅退出收口 |
| `apps/desktop/src-tauri/{Cargo.toml,build.rs,tauri.conf.json}` | 应用身份、编译期一致性、资源与 CSP |
| `apps/desktop/src-tauri/src/{main,sidecar,protocol}.rs` | 壳命令、私有进程生命周期、身份验证和 Rust 负测 |
| `apps/desktop/src-tauri/runtime/README.md` | 暂存约定；二进制和源码副本不进入版本库 |
| `scripts/{files,check-static,check-isolation}.mjs` | 目录遍历、源码长度、类型、层次、产品及隔离门禁 |
| `scripts/{stage-desktop,desktop-icons}.mjs` | 暂存白名单、开发图标生成和 Node 版本复验 |
| `scripts/test.mjs`、`test/{support,product,storage,ipc,process,gates}.test.ts`、`test/fixtures/legacy.ts` | 本仓隔离临时根、串行原生 TS 测试；名称、环境、存储、HTTP/私管道、崩溃恢复与隔离负测夹具 |
| `test/company-support.ts` | 独立公司测试根、可控时钟、类型化岗位和任务构造、断言 |
| `test/company-lifecycle.test.ts` | 全生命周期、重复收件、翻篇与一次性标记、批量任命失败回滚 |
| `test/company-invariants.test.ts` | 越权、隐式环、验收追溯、运行隔离、熔断、在岗保护、已交付投影 |
| `test/company-control.test.ts` | 同人并行、精准暂停、失败回滚、重开核实、显式恢复 |
| `test/company-approvals.test.ts` | 穿透路径、权限与回答分离、动作绑定、过期、单次领用与外发禁止 |
| `test/company-storage.test.ts` | 真实 v1、在用 v2 库逐版升级至 v6、DDL 漂移、增量分页、文件校验、失败补偿、版本归属 |
## M3 新增模块

下表内的花括号列出同目录独立文件。运行时只依赖契约与注入能力；组合依赖集中在桌面侧车。

| 目录或文件 | 责任与边界 |
| --- | --- |
| `packages/contracts/src/runtime.ts` | 渠道目录、能力、配置命令、逐次观测、回执、显示流及命令返回映射 |
| `packages/company/src/outputs.ts` | v3 增量结构、终态与证据同事务、按消息对账 |
| `packages/platform/src/business.ts` | 原始正文双向 HMAC、防重放、私有客户端与有界命令入口 |
| `packages/platform/src/runtime-files.ts` | 写锁下的配置快照、账号目录、受管程序、工作目录与限网启动能力 |
| `packages/runtime/src/{protocol,guard}.ts` | 上下文、适配器通信、注册表、输入约束和安全错误 |
| `packages/runtime/src/{catalog,settings}.ts` | 精确目录与变体求解、固定出口、账号租约与切换 |
| `packages/runtime/src/{policy,session}.ts` | 角色工具集、单次签发、调用上限、观测合并与终态清理 |
| `packages/runtime/src/{api-request,api-response,direct,transport}.ts` | 各协议编码、流与整包解析、工具往返、HTTP/TLS 直连与指定代理 |
| `packages/runtime/src/{cli-child,cli-egress,mcp}.ts` | 独立进程、剔除宿主等待的读超时、限网中继和本次授权工具桥 |
| `packages/runtime/src/{acp,antigravity,opencode}.ts` | ACP 通用会话、官方档案与 OpenCode 拒绝优先配置 |
| `packages/runtime/src/{codex,claude-code}.ts` | 独立 app-server 线程与动态工具、受管流式 JSON 会话 |
| `apps/desktop/{host,commands}.ts` | 生产装配与关闭、主台命令分发及出错脱敏 |
| `apps/desktop/{orchestrator,dispatch,brief,brief-policies}.ts`、`apps/desktop/run-control.ts` | 收件、派发、停止、切号排队、依赖与终审唤醒；分角色验真策略与有界简报；插话与排队先入账，按会话能力分流，收尾未送达时用原消息接力（复用事件表，无迁移） |
| `apps/desktop/supervisor.ts`、`test/{supervisor-state-machine,supervisor-chat-sleep-and-heartbeat}.test.ts` | 故障隔离、安全封存、三层监管、单聊失败留痕、休眠看门狗、流式续心跳与默认岗位工具回归 |
| `apps/desktop/{tool-definitions,gateway}.ts` | 注册工具定义、宿主授权、问卡、领票和待核实证据 |
| `apps/desktop/{stream,subscription}.ts` | 短时增量与有界等待、游标对账和断连注销 |
| `apps/desktop/src-tauri/src/business.rs` | 本地壳业务签名、结果认证及共用测试向量 |
| `test/{runtime-support,scenario}.ts` | 私有测试根、模拟服务及可控三层工作流 |
| `test/fixtures/model-cli.mjs` | 独立离线协议子进程，不启动真实厂商程序 |
| `test/runtime-{api,cli}.test.ts` | 流、工具、计量、错误、账号切换、代理、CLI 隔离与终止 |
| `test/runtime-{company,ipc}.test.ts` | 贯通真实账本、并行、暂停、签名、命令、游标与归档导出 |
| `test/runtime-resilience-and-direct-delivery.test.ts`、`test/runtime-resilience-transport-cases.ts` | 离线验证进程收尾、上下文水位、组长直交与同仓接力、半成品观测 |

## M4 · 工具、现场和不可变交付

只由桌面宿主同时持有公司账本、模型会话和工具实现；不从工具层反向依赖公司或模型。以下包含新增模块和关键改动点。

| 目录或文件 | 责任与边界 |
| --- | --- |
| `packages/contracts/src/{tools,runtime,index}.ts` | 策略、现场、页面控制、审计与续改；六条命令及其返回类型 |
| `packages/platform/src/tool-files.ts` | 按持锁实例和会话验证工作根；有界读、独占写、原件备份、外部选择、挂载、档案与私有登记能力 |
| `packages/platform/src/{index,writer,hard-guard/index}.ts` | 仅从真实写锁取得测试根，复用路径检查；平台持有跨产品冲突提醒 |
| `packages/company/src/schema-v4.ts`、`migrations.ts` | 仅追加 v4 三张 STRICT 表、索引、触发器与策略初值 |
| `packages/company/src/tools.ts` | 策略版本、工具卡/领用/审计同事务、恢复不明结果、页面状态、现场一致读 |
| `packages/company/src/{approvals,services,control,views}.ts` | 沿用一次性决定与外发约束；开关、单停、重启、关闸与事件水位 |
| `packages/company/src/{revisions,inbox,tasks}.ts` | 结项后续改意图、来源对账、独立的幂等摘要和原项目约束继承 |
| `packages/runtime/src/{policy,protocol,session}.ts` | 递归防伪造、宿主专用固定出口、资源回收先于终态接受 |
| `packages/tools/package.json`、`src/{index,core}.ts` | 私有工作区包、执行工具公共接口、校验、动作计划、驱动超时与中止 |
| `packages/tools/src/toolkit.ts` | 每宿主独立目录、每尝试绑定、策略门禁、作业追踪与定向回收 |
| `packages/tools/src/workspace.ts` | 按尝试列举、分段读取、写入、差异和宿主一次性文件选择 |
| `packages/tools/src/{sandbox,sandbox-runner}.ts` | 固定命令、强制出口、挂载复核、macOS 沙箱、独立进程组和输出限制 |
| `packages/tools/src/{skills,mcp-client}.ts` | 技能摘要链、版本冻结；实例私有扩展、显式风险、回环 HTTP/SSE、结束回收 |
| `packages/tools/src/browser.ts` | 专用档案、页面版本、登录挑战、人工交接、过期操作拒绝、脱敏摘要 |
| `packages/tools/src/desktop.ts` | 助理桌面命名空间、按真实创建句柄登记和释放，不使用本机兜底 |
| `packages/tools/src/host-cua.ts` | 设备适配接口、单动作验证、焦点与屏幕绑定、锁屏/敏感窗口保护、全局键鼠租约 |
| `apps/desktop/{host,commands,orchestrator}.ts` | 工具组装、认证分派、策略撤销、页面控制和单停收尾 |
| `apps/desktop/{gateway,tool-definitions,tool-dispatch}.ts` | 公司动作与执行工具分离；操作准入、串行、规范摘要、领票、派发及待核实集合；artifact.read 分页读取与大成品复核前读证绑定 |
| `apps/desktop/brief.ts` | 员工读取钉住的技能；上级只见候选引用；续改材料按来源限量提供 |
| `apps/desktop/src-tauri/src/business.rs` | 为接管预留在途动作和驱动交接的双重响应时间；交回只等待一次驱动响应 |
| `apps/desktop/package.json`、`package-lock.json`、`tsconfig.json` | 一方工作区链接、显式包依赖、严格源码类型映射 |
| `scripts/{check-static,files,stage-desktop}.mjs` | 静态层次与命名空间、侧车暂存白名单及文件内容一致性 |
| `scripts/{test,test-workspaces}.mjs` | 离线串行测试；原生解析钩子只将六个私有包入口绑定到当前测试副本 |
| `test/{scenario,tools-support}.ts` | 按角色生成确定性协议回合、独立临时宿主、真实网关与认证客户 |
| `test/{company-storage,storage,product,process}.test.ts` | 旧版迁移夹具、清单与导入无副作用、独立暂存进程验收 |
| `test/tools-{workspace,storage,gates}.test.ts` | 文件硬闸和授权、旧版原位升级与失败回滚、审计与续改、真实静态检查反证 |
| `test/tools-{sandbox,extensions}.test.ts` | OS 限网、进程组与单停；技能固定、扩展协议、风险分级和换版拒绝 |
| `test/tools-{browser,computer}.test.ts` | 页面接管、六条签名命令、设备闸门、键鼠并发、驱动失联与回收失败 |

## M5 · 三层记忆和改进

| 位置 | 单一职责 |
| --- | --- |
| `packages/contracts/src/{learning,runtime,views}.ts` | 三层作用域、规矩、提案、证据与回放视图、可用命令/答复、策略端口、保留工具名和事件类型 |
| `packages/learning/{package.json,src/index.ts}` | 无资源副作用的私有工作区包，组合确定性策略并导出可选语义适配器 |
| `packages/learning/src/{invariants,sanitize}.ts` | 安全核、声明式变更白名单、两级记忆过滤（`standard` `safeMemory` / `strict` `publishable` 与 `checkMemorySafety`）、跨字段密钥防走私、原件规范化比对 |
| `packages/learning/src/{replay,semantic}.ts` | 真实案例清单对照；隔离命名空间、短截止时间和仅返回键的异步查询 |
| `packages/company/src/{schema-v5,migrations}.ts` | v5 追加式 DDL、分区与封存约束、版本历史/头一致性和审计防改删 |
| `packages/company/src/{services,learning-ledger}.ts` | 在既有数据库与事务边界内装配同步学习端口，读写前处理过期 |
| `packages/company/src/{memory,memory-query,learning-sources}.ts` | 规矩与撤销、可信复核摘要、晋升、三键可见性、墓碑过滤、对照关联原件 |
| `packages/company/src/{reviews,approvals,tools}.ts` | 复核事务内采集私有摘要；复用规矩或工具设置变更的未领票失效路径 |
| `packages/company/src/{evidence,evolution-records,evolution}.ts` | 核实证据、不可变提案和指纹、回放、状态转换、必要时解除旧版本 |
| `packages/company/src/{trials,version-heads}.ts` | 按尝试计次、过期收口、简报、主体历史、单调头与准确撤回 |
| `apps/desktop/{host,learning,commands,orchestrator,brief}.ts` | 装配策略和可选检索、有效期唤醒、签名命令、等待者释放和实际上下文 |
| `apps/desktop/tool-definitions.ts`、`packages/runtime/src/policy.ts` | 老板命令不可伪装为岗位工具，注册和执行同时检查 |
| `tsconfig.json`、`apps/desktop/package.json`、`package-lock.json` | 严格类型与本仓私有工作区链接，不增第三方依赖 |
| `scripts/{check-static,files,stage-desktop,test-workspaces}.mjs` | 层次与依赖清单、侧车副本一致性、暂存、离线同源解析 |
| `test/learning-support.ts`、`test/learning-{memory,promotion,lineage}.test.ts` | 真实项目与复核夹具；规矩、分区、撤销、外部返回、公开闸门和来源链 |
| `test/learning-{evolution,storage,gates,ipc}.test.ts` | 版本、试用、反例、审计、迁移、依赖反证及全部签名命令 |
| `test/{company-storage,storage,tools-storage,process,product}.test.ts`、`test/tools-support.ts` | 旧版升级样本及原断言、独立侧车、无副作用导入和可注入测试宿主 |

## M6 · 正式控制台界面（`apps/console`）

纯 React 19 + TypeScript 静态构建（Vite 8），生产模式严格校验原生壳桥与双向签名通道；仅开发期 `?demo=1` 开放本地离线演示。全界面零预算模块、零原生 `<select>`。

| 位置 | 单一职责 |
| --- | --- |
| `apps/console/src/{handshake,App,main}.tsx`、`components/StartupGate.tsx` | 启动验签门禁、外链拦截、主导航壳（聊天 / 部门 / 文件 / 成长）与全屏设置入口 |
| `apps/console/src/api/{client,ipc-errors,host-projection,types}.ts` | `IpcResult` 严解包、按场景通俗中文错误映射（含限额/限流）、M1–M10 全量业务命令封装与实时状态投影 |
| `apps/console/src/api/{catalog,provider-presets,host-tools-admin,tools-format,tools-admin-format,learning-format}.ts` | 允许模型池派生、回执切号轨迹格式化、厂商预设、工具/驱动管理 IPC、文件导入编码、规矩与记忆格式化 |
| `apps/console/src/api/{demo-data,demo-runtime,demo-transport,demo-actions,demo-tools-admin}.ts` | 仅限开发态 `?demo=1` 的离线交互演示传输层与运行/工具/驱动模拟（不进入真实宿主路径） |
| `apps/console/src/state/{useConsoleApp,useHostLiveSync,useModelWorkbenchActions,useToolsAdminActions,useLearningActions,useDemoActions,console-helpers}.ts` | 主台状态管理、`events.after` + `stream.after`（含 `cli.changed` / `driver.changed` / `runtime.changed`）双游标长轮询对账与各业务动作 Hook |
| `apps/console/src/components/{OnboardingView,OnboardingChannelStep}.tsx` | 空库首次启动两步引导（厂商预设/拉模型/测通/CLI 安装登录 → 初始化公司与总经理） |
| `apps/console/src/components/{ChatView,ChatCards,ChatImportPicker,ModelPickerPopover,ActionDialogs}.tsx` | 聊天流、冻结模型回执与自动切号轨迹、本机参考资料导入与双色附件胶囊、底部模型/思考切换、穿透确认与待核实卡片 |
| `apps/console/src/components/{DepartmentsView,DepartmentManageDialogs,RoleProfileFormFields,HostBrowserPanel,FilesView,FilePreviewPane}.tsx` | 部门实时现场与老板建部/招人/换模/停用/归档、独立浏览器接管/交回、成品与导入资料纯文本安全阅读、续改与导出 |
| `apps/console/src/components/{GrowthView,GrowthEvolutionColumn,MemoryGlobalSection,MemorySharedSection}.tsx` | 「记忆与成长」4 分段合一中心：全局约定与自动沉淀经验、各小组记忆、脱敏共享与核对、证据驱动复盘提案（软件建议仅人审） |
| `apps/console/src/components/{SettingsWorkbench,SettingsModelsPanel,ApiChannelComposer,ApiChannelsManager,ChannelFailoverPanel,DiscoveredModelsPicker,CliToolsSection,CliToolCard,CustomProxyPicker,SettingsProxiesCard,SettingsAllowedModelsCard}.tsx` | 全屏左右两栏「设置 › 模型与账号」完整工作台（8 厂商预设、发现测通删改、4 大 CLI 安装登录探测、同渠道多账号自动切号与冷却管理、固定代理与模型池） |
| `apps/console/src/components/{SettingsToolsPanel,SettingsHostDriverCard,SettingsSkillsSection,SettingsMcpSection,SettingsMemoryPanel}.tsx` | 「设置 › 工具与电脑」（三大引擎能力、独立本机驱动安装/进度/取消/卸载与权限指引、版本化技能库、私有 MCP 管理）与三层记忆设置 |
| `apps/console/src/{style.css,styles/{tokens,shell,views,integration,learning,models,tools-admin}.css}` | 浅色/深色主题变量、响应式桌面与移动端布局样式 |

## M7a · 模型发现、受管安装与隔离登录

| 文件 | 职责 |
|---|---|
| `packages/contracts/src/{runtime,ipc}.ts` | 发现、连通、删除、安装与账号操作，状态投影、变更帧和安全错误码 |
| `packages/runtime/src/{discovery,transport}.ts` | POST 地址预览与只读目录推导、固定出口 GET、认证、体积和时间限制；原有 POST/SSE |
| `packages/runtime/src/{catalog,settings,index}.ts` | 账号与目的地绑定、空 CLI 目录、维护互斥、探测目录和修订原子发布 |
| `packages/platform/src/managed-releases.json` | 四类官方发布物 × 六个平台：固定来源、版本、摘要、格式、入口 |
| `packages/platform/src/{managed-install,managed-archive,runtime-files}.ts` | 私有暂存、流式哈希、全包预检与安全提取、激活、兼容解析和账号目录生命周期 |
| `packages/runtime/src/{cli-lifecycle,cli-process,terminal-auth}.ts` | 安装/登录作业、终止进程组、受控终端交接、隔离环境、按账号退出与重查 |
| `packages/runtime/src/{cli-probe,cli-models}.ts` | 四种无对话协议探测，登录证据、实测模型、精确思考档与能力投影 |
| `packages/runtime/src/{cli-child,cli-egress,codex,acp}.ts` | 探测和实际运行共享 RPC、启动约束、出口中继、Codex 初始化与 ACP 档位校验 |
| `apps/desktop/{host,commands,orchestrator,stream,tool-definitions}.ts`、`packages/runtime/src/policy.ts` | 宿主装配、模型引用保护、进度广播、关闭排空与老板命令保留区 |
| `packages/platform/src/business.ts`、`apps/desktop/src-tauri/src/{business,protocol,sidecar}.rs` | 携带密钥前复验身份、指令超时、离线开关透传、暂存侧车真实状态测试 |
| `scripts/stage-desktop.mjs` | 完整复制上述运行模块与固定 JSON 清单，绝不捆绑账号或厂商程序 |
| `test/runtime-discovery.test.ts`、`test/runtime-cli-lifecycle.test.ts`、`test/runtime-cli-fixtures.ts`、`test/fixtures/managed-cli.mjs` | 受认证回环、行为探测替身、模拟终端、恶意归档、互斥取消和版本切换 |

## M8a · 独立网页、只读资料、技能与扩展、老板组织管理

| 文件 | 职责 |
|---|---|
| `packages/contracts/src/{tools-admin,runtime,index,commands,work}.ts` | 18 条主台命令与应答、工具保留名、消息引用和预览类型 |
| `packages/platform/src/{chromium,preview,tool-files,index}.ts` | 标准系统路径探测、按尝试绑定进程与独立档案、完整 UTF-8 验证、私有副本读写及受管扩展删除 |
| `packages/tools/src/{cdp-browser,cdp-client,cdp-dom,browser}.ts` | 模式切换、CDP 回环通信、隔离页面引用与动作复核、挑战暂停及人工交接 |
| `packages/tools/src/{toolkit,skills,mcp-client,index}.ts` | 三项能力、可用版本目录、扩展视图及有界只读探测、已登记调用的身份校验 |
| `packages/company/src/{schema-v6,migrations,inbox,records,artifacts}.ts` | 仅追加导入引用列、迁移前后结构核对、幂等收件和成品元数据 |
| `packages/company/src/{organization,services,views}.ts` | 老板身份直管常设部门与岗位，复用三层组织校验、版本、占用保护、事务事件和按部门投影 |
| `apps/desktop/{host,commands,orchestrator,brief,tool-definitions}.ts`、`packages/runtime/src/policy.ts` | 生产装配、管理命令分派、消息与各层运行复核资料、隔离模型工具面 |
| `packages/platform/src/business.ts`、`apps/desktop/src-tauri/src/{business,sidecar}.rs` | 仅导入使用大包预签、私有请求复验、探测和切窗超时、原生跨进程导入测试 |
| `scripts/stage-desktop.mjs` | 显式收录上述运行模块；不带测试浏览器或用户档案 |
| `test/tools-cdp-browser.test.ts`、`test/fixtures/cdp-peer.mjs` | 回环 WebSocket 子进程、隔离 DOM 脚本、挑战、接管、取消与残留检查 |
| `test/tools-admin-and-imports.test.ts`、`test/company-owner-org.test.ts` | 签名预览与文件、三层资料、技能和扩展、组织冲突、模型越权反例 |
| `test/runtime-ipc.test.ts` | 传正文前核对导入长度签名，拒绝用导入签名放宽其他命令 |
| `test/{storage,company-storage,tools-storage,learning-storage}.test.ts`、`test/learning-support.ts` | 历史库、在用 v5 原地升级、故障回滚及重复重开 |

## M9a · 受管本机驱动与独立桌面探测

| 文件 | 职责 |
| --- | --- |
| `packages/contracts/src/{tools-admin,runtime}.ts` | 四条老板命令、安装状态、不可冒用的管理前缀、空内容驱动更新帧 |
| `packages/platform/src/{cua-releases.json,cua-install.ts,managed-install.ts}` | 五份官方固定源、版本目录、校验、受管指针、所有者和安装树复核、安全移除 |
| `packages/platform/src/{managed-archive,managed-zip}.ts` | 先审完整归档再按计划创建普通文件；受限 PAX、Windows ZIP 目录及本地头、CRC 和解压总量 |
| `packages/platform/src/{cua-session,cua-channel,cua-focus}.ts` | 每次启动独立端点和最小清单，版本、就绪、MCP 通道与前台只读见证，不使用全局服务 |
| `packages/platform/src/{process-group,chromium,containers,index}.ts` | 复用浏览器整组退出流程；只查标准容器程序位置；平台出口 |
| `packages/runtime/src/{transport,index,policy}.ts` | 驱动专用 HTTPS 三域两跳下载，复用固定代理隧道；岗位禁注册、禁调用 |
| `packages/tools/src/{cua-host,cua-observation,host-cua}.ts` | 受管安装与会话互斥、焦点代次和权限、屏幕安全摘要、精确窗口单发及终态核实 |
| `packages/tools/src/{core,toolkit,index}.ts` | 策略、授权员工、尝试校验后的前置核验和占用；能力视图，不提供电脑回退 |
| `apps/desktop/{host,commands,orchestrator,stream,tool-dispatch,tool-definitions}.ts` | 生产组装、管理命令、关闸与退出、进度通知、确认前后复核与领票执行 |
| `apps/desktop/src-tauri/src/{business,sidecar}.rs`、`scripts/stage-desktop.mjs` | 写操作前认证、关停排空、暂存后真实 Rust ↔ Node 验证；不随包分发驱动 |
| `test/tools-host-driver.test.ts`、`test/tools-driver-support.ts`、`test/fixtures/cua-peer.mjs` | 只用回环镜像、隔离进程及独立端点验证安装、拒绝、取消、授权、排空和卸载 |
| `test/{tools-support.ts,tools-cdp-browser.test.ts,company-owner-org.test.ts}` | 签名宿主离线注入、容器状态分级、岗位目录和执行权限负测 |

## M10a 多账号额度用完自动切换接线速查

| 文件 | 职责 |
| --- | --- |
| `packages/contracts/src/{ipc,runtime,work}.ts` | 两种限额错误；`RuntimeView.failover[channelId]`、账号 `cooldownUntil / cooldownReason`；主台命令、变更帧、可选账号审计和重试工作目录派生 |
| `packages/runtime/src/{guard,failover}.ts` | 只保留分类和有界重试间隔；HTTP 日期、秒数、结构化重试字段、嵌套错误分类 |
| `packages/runtime/src/{transport,api-response,cli-child,acp,codex,claude-code}.ts` | 五种直接 API 的 HTTP / SSE / JSON 错误和四种受管 CLI 协议错误；不转交原文 |
| `packages/runtime/src/{settings,quota-cache,cli-lifecycle,index,session,cli-session-pool}.ts` | 账号验证与目录求解、手选及顺序、冷却到期回切；保存时保留在途快照，旧会话释放后回收；换号新开会话 |
| `apps/desktop/{commands,orchestrator,dispatch,stream}.ts` | `channel.failover.set`、`account.cooldown.clear`、同模型切号与无重放边界、整渠道耗尽判定、`stream.after` 的 `runtime.changed` |
| `packages/tools/src/toolkit.ts`、`packages/company/src/outputs.ts` | 工具绑定校验本轮独立工作目录；按原 SQLite 回执 JSON 校验读写 `ModelRouteSnapshot.accountId / failoverFrom`，不回填旧记录 |
| `packages/platform/src/business.ts`、`apps/desktop/src-tauri/src/{business,sidecar}.rs` | 主台验签、真实暂存侧车空视图与新命令重开验证 |
| `scripts/stage-desktop.mjs`、`test/{runtime-account-failover,antigravity-failover-and-self-heal}.test.ts`、`test/console-failover-and-busy-copy.test.ts`、`test/fixtures/failover-cli.mjs` | 暂存限额模块；回环 HTTP、CLI 替身、真实工具与并发回归；六账号切换、首选回切、轮换标签与保存提示回归 |

## M11a 中转站编辑与 CLI 下载修复接线速查

| 文件 | 职责 |
| --- | --- |
| `packages/runtime/src/{catalog,discovery,cli-lifecycle}.ts` | 区分 URL 的主机段、路径与代理，规范化前拒绝穿越及控制符；保留安装失败的具体错误码 |
| `packages/contracts/src/runtime.ts`、`packages/runtime/src/settings.ts` | API 渠道原地编辑、账号批量改绑、旧密钥转发确认、目录探测、在途保护、原子保存与冷却通知 |
| `apps/desktop/commands.ts` | 编辑/探测字段白名单；复用删除保护，仅核对本平台真正移除的模型引用 |
| `packages/platform/src/business.ts`、`apps/desktop/src-tauri/src/{business,sidecar}.rs` | 两端敏感命令复验；签名编辑、拒绝未确认换址、重开持久化 |
| `test/runtime-{cli-lifecycle,discovery,channel-edit}.test.ts` | 官方地址、作用域回环安装、协议与凭据切换、真实签名服务、岗位隔离、失败回滚和重开实发 |

## M12a 下载韧性与 Hindsight 1.3.0 记忆引擎接线速查

| 位置 | 职责 |
|---|---|
| `packages/platform/src/{managed-install,managed-zip}.ts`、`packages/runtime/src/transport.ts` | 三次有界重试、半包身份清理、镜像与官方重定向白名单、CONNECT；模型 ZIP 仅额外识别时间和 Unix 标识，不应用其中权限 |
| `packages/contracts/src/{learning,runtime,tools-admin}.ts`、`packages/platform/src/business.ts` | 独立主台命令、状态、通知与镜像选项；敏感命令复验 |
| `packages/platform/src/hindsight-{releases.json,install.ts,process.ts}` | uv 双通道五平台固定清单、Python 项目、模型暂存与激活、隔离环境和进程控制 |
| `packages/platform/src/hindsight-{store,http,daemon}.ts` | 私有目录和系统密钥、原生 HTTP、回环桥接、正反握手及关停 |
| `packages/runtime/src/memory-model.ts`、`{index,protocol,api-request,cli-child,acp,codex}.ts` | 不签发岗位身份的传输上下文，复用账号、模型协议、一次性工作区和取消 |
| `packages/company/src/{learning-ledger,memory-query}.ts`、`packages/learning/src/hindsight-adapter.ts` | 提交水位、活体投影、分库、可恢复删除及写入、重建与召回候选；不改变 SQLite 最终核验 |
| `apps/desktop/{host,hindsight,commands,stream,orchestrator}.ts` | 装配、管理命令、首选模型、健康巡检、失败退避及无正文刷新帧 |
| `apps/desktop/src-tauri/src/{business,sidecar}.rs`、`scripts/stage-desktop.mjs` | 身份复验、有限时长、父通道退出排空、真实暂存侧车与模块清单 |
| `test/{learning-hindsight,managed-download-retry,runtime-channel-edit}.test.ts`、`test/fixtures/hindsight-uv.mjs` | 离线断流重试、代理和镜像、真实子进程替身、记忆全链路、隔离及降级 |
| `packages/learning/src/hindsight-adapter.ts` | M12 记忆专修：发前持久化操作与版本身份；按库等待终态，读回文档、清理含正文的批次子任务与父任务；撤销续删、缺失复查、重建屏障 |
| `packages/company/src/memory-query.ts` | M12 记忆专修：SQLite 活体、墓碑、层及版本/摘要校验；同层保持语义顺序，词搜补位，最后截断 |
| `packages/platform/src/hindsight-{daemon,http}.ts` | M12 记忆专修：受管 profile 与进程环境关闭原文轨迹并启用随文删除；精确方法/路径，握手和远端 POST 前核验版本及隐私声明 |
| `apps/desktop/hindsight.ts`、`test/learning-hindsight-sync.test.ts` | M12 记忆专修：按目的地隔离队列、停止时中止并等待在途请求，主台区分待同步、隐私拒绝和故障；离线回环同步与隐私拒绝回归 |

## M13 独立助理电脑模块地图

| 位置 | 职责 |
|---|---|
| `packages/contracts/src/desktop.ts` | 桌面状态、视图票据与 9 条主台认证命令契约，`isDesktopCommandName` 隔离岗位注册 |
| `packages/platform/src/desktop-{releases.json,cli,image,owner,boot,kasm,viewer,guest,lifecycle}.ts` | 固定镜像摘要、私有 CLI、意图日志与精确归属恢复、一次性易失凭据读取与叶证书指纹校验、回环画面代理与 pinned `webutil` SHA-256 核验、纯 Node 回环 HTTP MCP 客体客户端、共享接管输入闸与 20 秒在途排空 |
| `packages/platform/assets/desktop-{viewer.html,viewer.js,rfb.js}` | 零内联脚本画面包装页与上游 noVNC 模块只读/可写适配层 |
| `packages/tools/src/{desktop-driver,desktop,host-cua,toolkit}.ts` | 生产 `createManagedDesktopEngine`（单租约 `busy()` 前置拦截、全可见窗口 `protectedText` 拦截、`scroll` 支持、`clipboard` 硬拒）、`desktop.screen/input` 对称 `preflight` 与真实 `capabilities(desktopStatus)` |
| `apps/console/src/{api/desktop-*,components/Desktop*,components/SettingsDesktopPanel.tsx,state/useDesktopActions.ts}` | 助理电脑设置工作台、侧边栏实时画面、一次性票据与接管/交回状态同步 |
| `test/desktop-{recovery,viewer-proxy,live-channels,status-format}.test.ts`、`test/desktop-{viewer,rfb}.browser.mjs` | 断点恢复、画面安全代理、真实宿主通道/接管排空/单租约/客体 MCP 与浏览器离线回归 |

## M14 一键完全权限与上游 5xx 自动重连切号模块地图

| 位置 | 职责 |
|---|---|
| `packages/contracts/src/{permissions,runtime,tools-admin}.ts` | `FullAccessState` 与 `permissions.full.get/set` 契约、`permissions.changed` 流帧、`permissions.*` 岗位禁授、`AccountCooldownReason` 新增 `upstream_unavailable` |
| `packages/company/src/{schema-v7,permissions,migrations,approvals,tools,services}.ts` | v7 增量迁移（`full_access_state` STRICT 表）、原子开关快照与损坏拒扩权、`tool/computer/org` 合规自动放行与 `approval.auto_approved` 审计、关回作废未消费自动许可、外发/提问硬保留 |
| `packages/runtime/src/{failover,transport,api-response,direct,settings}.ts` | 5xx/断连/超时精准分类、`DEFAULT_UPSTREAM_COOLDOWN_MS`（60 秒）、单轮未吐字有界重试（最多 2 次，不重放工具、不绕过固定代理）与冷却路由 |
| `apps/desktop/{commands,orchestrator,stream,tool-dispatch,host}.ts`、`apps/desktop/src-tauri/src/business.rs`、`scripts/{stage-desktop,files}.mjs` | 权限命令分发与白名单复验、`reconcilePolicy` 收口、流式广播、5xx 瞬态自动切号与冷却标记、运行包显式资产与源码打包清单 |
| `apps/console/src/{api/host-permissions,api/permissions-format,components/SettingsFullAccessCard,components/FullAccessBadge,components/FullAccessConfirmDialog,components/ChannelFailoverPanel,components/ApiChannelsManager,components/CliToolCard,state/usePermissionsActions}.tsx` | 全权卡片与二次确认弹窗、顶栏常驻警示与一键关回、冲突与未确认恢复、`describeAccountCooldown` 统一「上游波动」冷却标签 |
| `test/permissions-full-access.test.ts`、`test/runtime-upstream-reconnect.test.ts` | v6→v7 迁移、8 组初值还原、三类自动放行与四条底线、暂存侧车读写、502/断连重连零工具重放、自动切号冷却与固定代理保护回归 |

## Milestone C · 官方无改版 Pi SDK 适配层、CLI 额度与体验升级

| 位置 | 职责 |
|---|---|
| `packages/pi-adapter/{package.json,src/index.ts,src/skills.ts,src/stream-bridge.ts,src/session-runner.ts}` | 唯一允许导入 `@earendil-works/pi-coding-agent@1.10.0` 与 `@earendil-works/pi-ai@1.10.0` 的私有适配层；驱动无改版 Pi `AgentSession`（纯内存 `ModelRuntime`、`noTools: "builtin"`、隔离 `agentDir`、固定出口代理与 5xx 重连切号无损透传）并统一 Agent Skills 发现/解析/导入/`/skill:<name>` 展开 |
| `packages/contracts/src/{commands,runtime,tools-admin}.ts` | `skill.read` 只读领域命令、`skills.catalog` / `skills.import` 管理命令及 `PiSkillCatalog` 契约、CLI 真实账号 `identity` 与实时官方额度 `CliAccountQuota` 类型 |
| `packages/runtime/src/{acp,antigravity,cli-process,cli-probe,cli-lifecycle,cli-quota,direct,policy,index}.ts` | Antigravity ACP 1.6.0 拆分 `model`/`thought_level` 适配、强制文件令牌隔离（`AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1` 根除 macOS 钥匙串弹窗）、官方只读实时额度解析与注入可选 `directPerform` 执行器 |
| `packages/platform/src/desktop-lifecycle.ts`、`packages/tools/src/{desktop-driver,desktop,toolkit}.ts`、`apps/desktop/{brief,commands,gateway,host,orchestrator,tool-definitions}.ts` | 独立助理电脑 `ready`/`unchecked` 按需自动开机与单租约并发防重入、自然「派司 / 小组」人设、Pi 适配层宿主装配与 `skill.read` 网关执行 |
| `scripts/{check-static,files,stage-desktop,test-workspaces}.mjs` | 放行且仅放行 `packages/pi-adapter/src/*.ts` 导入官方 Pi SDK；桌面暂存复制无符号链接的 Pi 运行时依赖闭包到 `runtime/node_modules/` |
| `apps/console/src/{components/SettingsWorkbench,SettingsGeneralPanel,SettingsSkillsSection,SkillImportForm,CliAccountQuotaBar,PixelCatAvatar,MarkdownText,ChatCards,ChatView}.tsx`、`apps/console/src/{api/markdown-parse,api/skill-catalog-helpers,state/useSkillActions}.ts`、`apps/console/src/styles/{settings-clean,markdown}.css` | 清爽平铺设置页（搜索/分组/细分隔线）、实时 CLI 额度条与套餐徽标、像素小猫头像、零依赖 XSS 安全 Markdown 排版与思考态、「派司 / 小组」统一文案、标准 `SKILL.md` 导入与 `/skill:` 技能库界面 |
| `test/{pi-sdk-adapter,runtime-cli-identity,runtime-cli-quota,desktop-autostart}.test.ts` | Pi SDK 会话/隔离/技能/切号全链路、CLI 真实账号与实时额度、助理电脑按需自动开机离线回归 |

## Phase 1–4 · 全量 Pi SDK 底座、桌面/浏览器补齐、小组直聊、定时语音外发与稳定性加固

| 位置 | 职责 |
|---|---|
| `packages/pi-adapter/src/{skills-bundle,skills-zip,session-store,pi-tools,workspace-config,mcp-hub,prompts}.ts` | 多文件 Agent Skills 文件夹/ZIP 安全导入与文件树只读预览、官方 `SessionManager` 持久化话题/自动压缩与历史清洗、完整无改版 Pi 内置工具（`read/write/edit/grep/find/ls/bash`）与工作区 `AGENTS.md`/`CLAUDE.md`、官方 `createMcpExtension` + `createToolSearchExtension` 私有 stdio MCP 桥、提示词 `/template` 模板库 |
| `packages/contracts/src/phase3.ts`、`apps/desktop/{chat-tools,chat-approvals,approval-trust,diff,evolution-reflect,routines,voice,ext-channels}.ts`、`packages/platform/src/{desktop-exchange,secret-box}.ts` | 主助理直达工具与内联实时审批、统一文本 Diff、零目录挂载的容器文件互传（`desktop.files.*`）、有依据成长自动复盘与生效映射（`evolution.reflect/effects`）、定时例行任务、加密本地语音（macOS `say` / OpenAI TTS & Whisper）与 Webhook/飞书/Telegram 外部通知渠道 |
| `packages/tools/src/{cdp-client,cdp-browser,browser,toolkit}.ts`、`packages/platform/assets/desktop-viewer.js`、`apps/desktop/src-tauri/src/macos_perms.rs` | 独立浏览器无挑战时内存态实时 JPEG 画面预览（`browser.frame`）、WebKit `tauri://localhost` 画面兼容加固、零新增依赖 macOS 辅助功能/屏幕录制原生只读探测与系统设置深链跳转 |

## 全栈深度审计新增模块（2026-12-18）

| 位置 | 职责 |
|---|---|
| `apps/desktop/src-tauri/{Info.plist,src/native_ui.rs,src/native_notify.rs}` | 原生通知与角标、 macOS 麦克风权限声明（`NSMicrophoneUsageDescription`）、零新增依赖的受限系统外链打开（`open_external_url`）、原生选目录（`pick_directory`）与原生 base64 文件保存（`save_base64_file`） |
| `apps/console/src/api/{native-bridge,chat-format,mcp-form-helpers}.ts`、`apps/console/src/components/ChatSlashMenu.tsx` | Tauri 原生桥接封装（含安全文件名补全与浏览器回退）、17 项 `failureKey` 中文映射/中性取消/直聊归属/拖放分流/粘贴重命名与 `/` 技能模板自动补全菜单、MCP 表单与脱敏键展示辅助 |
| `test/{audit-batch1-hardening,audit-batch2-services,console-deep-audit-fixes,runtime-acp-mcp-recovery,chat-attachment-reading}.test.ts` | ACP 权限回调（Eager `mcp_pios_*` + Antigravity 1.6 Lazy `call_mcp_tool` 严格白名单 + `eagerMcpServers` + `systemPrompt.append` + 空回同会话自愈）、MCP `notifications/*` 202 与并发 `tools/call` 串行队列、聊天附件首屏预算与免审批分段读取 `pi.attachment.read`（含同话题追问回读与 6 类安全隔离负例）、Pi-Adapter/技能/预览、macOS `say` 冷启动竞态与停机、浏览器工具/直聊持久化/60k 预算裁剪/定时通知推送、拖放/斜杠补全/错误映射等全栈回归用例 |
| `packages/runtime/src/{api-request,api-response,cli-probe,cli-process,cli-quota}.ts`、`packages/pi-adapter/src/stream-bridge.ts`、`packages/platform/src/{hindsight-install,hindsight-daemon,managed-zip}.ts` | DeepSeek/OpenAI 兼容多轮 `reasoning_content` 捕获回传、网关怪癖容错、工具输出 ≤ 32 KiB 安全截断与有界 1 次伪工具纠偏、OpenCode `auth list` 账号识别、Hindsight 1.3.0 官方 `prithivida/flashrank` 下载源、安装期间真实目录写入字节 600ms 单调上报、同步中先断桥接与 `drain=2` 防残留停机、以及 macOS 归档 data descriptor 解包兼容 |
| `apps/console/src/components/{SettingsWorkbench,SettingsGeneralPanel,SettingsModelsPanel,SettingsToolsPanel,SettingsHindsightCard,HindsightInstallPanel,SettingsHostDriverCard,DepartmentDirectChat,DesktopExchangeCard,MacosPermissionsCard,RoutinesSection,VoiceSettingsCard,ExtChannelsSection,ChatComposer,ChatImageBar,ChatTopicPicker,ChatApprovalInline,ArtifactDiffView,SkillFilesBrowser,PromptTemplatesSection,McpStdioSection,WorkspaceDirCard}.tsx` | 全屏 6 项极简清爽设置工作台（常规 / 模型与连接 / 工具与电脑 / 技能与模板 / 记忆与数据 / 关于 PiOS）、记忆安装真实写入/处理中提示与忙时锁源、驱动目录异常精准文案、WKWebView 无 `crypto.subtle` 纯 TS SHA-256 画面修复、聊天发图/语音/停止/插话/话题与内联审批、小组直聊与成员实时流式输出、成长一键复盘与文件真 Diff |
| `test/{pi-sdk-full,pi-chat-tools-and-diff,desktop-exchange-and-browser-frame,phase3-collab-routines-voice-channels,deepseek-tool-hardening,hindsight-progress-and-stop,console-settings-cards}.test.ts` | 全量 Pi 底座、多文件技能、主助理工具/Diff、零挂载文件互传与浏览器帧、小组直聊/复盘/定时/语音/外发、DeepSeek 工具加固、Hindsight 真实字节进度与停机零残留、以及记忆/驱动设置卡前端状态回归 |

## 架构升级第 2A 阶段与监管前端接入（2026-12-20）

| 位置 | 职责 |
|---|---|
| `packages/runtime/src/{transport,direct,guard,policy}.ts`、`apps/desktop/orchestrator.ts` | 直连与代理隧道 socket 统一开启 TCP Keep-Alive（15 秒）与 NoDelay；取消整轮固定总超时，改为按思考深度放宽首包等待（高 240s / 极高与最大 420s）并在首个响应体字节后切换为读空闲超时（SSE 字节/注释心跳自动续期）；细化 `connection_reset`/`socket_timeout`/`tls_error`/`proxy_unavailable`/`upstream_unavailable` 错误分类（`tls_error`/`proxy_unavailable` 严禁重试与绕代理） |
| `apps/desktop/brief.ts` | Antigravity 简报全字段多阶段收缩（历史/附件/材料/组织树）严守 42k 字符硬不变量，无法收缩时抛出 `context_budget_exceeded` |
| `packages/company/src/{artifacts,services}.ts`、`apps/desktop/{tool-definitions,gateway}.ts` | 扁平零 `anyOf` 只读分页工具 `artifact.read`（同项目责任树 ACL、UTF-8 边界分页、二进制保护）及 `> 8 KiB` 文本成品 `artifact.review` 当前运行已读证硬校验（`<= 8 KiB` 保持向后兼容） |
| `apps/console/src/api/{chat-format,host-projection,client,supervision-format,supervision-types}.ts`、`apps/console/src/components/{SupervisionStrip,ChatView,DepartmentsView}.tsx`、`apps/console/src/state/{useConsoleApp,useHostLiveSync}.ts`、`apps/console/src/styles/supervision.css` | 补齐全部 12 项传输/监管错误码中文提示；只读监管态势、实时心跳（活跃任务 3 秒轻量轮询）、改派归属徽章与升级工单展示（零阻断式验收按钮） |
| `test/{phase2-transport-and-review,console-supervision-panel}.test.ts` | 传输保活/首包/SSE 心跳/错误码/代理隔离/42k 硬不变量/`artifact.read` 与大成品读证门禁，以及前端 12 项错误文案、心跳、改派、升级工单与只读 SSR 回归 |

## 架构升级第 2B 阶段 · 零降智提示词缓存、工具循环效率与建组预配卡（2026-12-20）

| 位置 | 职责 |
|---|---|
| `packages/contracts/src/runtime.ts`、`packages/runtime/src/{protocol,api-request,api-response,session}.ts` | 四协议缓存读写用量观测及可选回执字段（`cachedInputTokens`/`cacheWriteTokens`，零迁移）；OpenAI Responses 与官方 OpenAI 会话级 `prompt_cache_key`（第三方兼容网关保守安全）、Anthropic 最多三个 `ephemeral` 缓存断点（不改原对话），跨轮累加，缺省兼容历史回执 |
| `packages/pi-adapter/src/stream-bridge.ts` | 转发真实 `cacheRead`/`cacheWrite` 用量；采用 32 KiB 检查点批量折叠发送投影中的旧大工具输出（未超阈值时历史前缀逐字节稳定保缓存，最近两轮沿用单结果安全上限，原始对话不变）；连续 ≥8 步纯只读或 ≥3 次重复同参只读触发非阻塞效率提醒（结构化结果保持有效 JSON） |
| `apps/console/src/api/{catalog,team-templates}.ts`、`apps/console/src/components/{ChatCards,DepartmentManageDialogs,TeamProvisioningForm}.tsx`、`apps/console/src/state/useToolsAdminActions.ts`、`apps/console/src/App.tsx`、`apps/console/src/styles/team-provision.css` | 回执用量缓存命中数/命中率与写入缓存透明展示（无硬预算锁，兼容旧回执）；建常设小组可编辑预配卡（3 套实用预设模板、组长与 0..4 位初始成员独立选模型与思考档位、联动全局「完全权限」状态提示、局部失败可仅重试剩余成员） |
| `test/{phase2b-prompt-cache-and-efficiency,console-phase2b-cache-and-team-card}.test.ts` | 四协议缓存字段/断点/会话缓存键、第 4–5 轮前缀逐字节稳定与 32 KiB 检查点批量折叠、只读空转刹车提醒、缓存命中率格式化与建组预配卡 SSR/容错回归 |

## 架构升级第 2C 阶段 · 受管 CLI 原生续聊与透明只读成果展台（2026-12-20）

| 位置 | 职责 |
|---|---|
| `packages/runtime/src/cli-session-pool.ts`、`packages/runtime/src/{index,settings,protocol,session}.ts`、`scripts/stage-desktop.mjs` | 实例内 64 条原生会话租约（提供受管稳定 `cwd`、忙锁防并发踩踏、仅提交成功时落盘句柄）；按公司、角色、话题、账号代次、模型、思考档、加速、目录、系统指令与工具白名单 SHA-256 严格隔离；更换账号或关闭时即时撤销，临时问答与一次性运行严禁复用 |
| `packages/runtime/src/{codex,claude-code,acp}.ts`、`apps/desktop/{brief,orchestrator}.ts` | Codex `thread/resume`、Claude Code 隔离 `CLAUDE_CONFIG_DIR` `--resume`、ACP `session/load` 原生恢复成功时仅发送增量 `resumePrompt`，不支持或早期失败自动无损回退完整简报新会话；四家官方 CLI 同步提取并透传缓存读写用量 |
| `apps/console/src/api/{artifact-showcase-format,host-projection}.ts`、`apps/console/src/components/{ArtifactShowcaseBanner,FilesView,FilePreviewPane}.tsx`、`apps/console/src/styles/showcase.css` | 透明只读成果展台：彻底移除阻断老板流程的「确认验收」按钮，呈现内部复核徽标/复核意见/验收要求/异常化解概览与多版本演进时间轴（支持任意历史版只读切换、前后版本 Diff、本地导出备份与一键切回最新版） |
| `test/{phase2c-cli-session-reuse,console-phase2c-deliverable-showcase}.test.ts` | 四大官方 CLI 原生续聊/回退/隔离/缓存回显回归，及成果展台版本链/复核证据/无阻断验收按钮 SSR 回归 |

## 架构升级第 3 阶段 · 卡点主动求助、活空转看门狗、Git 独立分支门禁合并与组织驾驶舱（2026-12-20）

| 位置 | 职责 |
|---|---|
| `packages/runtime/src/policy.ts`、`apps/desktop/{tool-definitions,gateway,supervisor,brief}.ts`、`packages/pi-adapter/src/stream-bridge.ts` | 新增员工专用扁平零 `anyOf` 工具 `task.report_blocker`（上报目录/依赖/规格卡点并秒级唤醒直属经理，零 SQLite 迁移、绝不冻死并行同事）；只读空转在提醒后仍达到 14 步或重复 5 次时抛出 `read_only_spin`，由监管层落 `stalled` 工单并自动唤醒直属经理救场 |
| `packages/platform/src/{git-collab,index}.ts`、`scripts/stage-desktop.mjs` | 零第三方依赖本地 Git 协作模块（严格隔离环境与 `hard-guard` 路径校验、禁止 shell 拼接与任何远程 push）：支持独立 `worktree` 分支准备、差异审验、门禁前校验与合并前生成 `refs/pios/rollback/*` 本地回退点、冲突干净 `merge --abort`、一键本地回退，以及非 Git 目录防重叠分区 `partitionNonGitScopes` |
| `apps/console/src/api/{chat-format,supervision-format,cockpit-format}.ts`、`apps/console/src/components/{OrganizationCockpitStrip,DepartmentsView}.tsx`、`apps/console/src/App.tsx`、`apps/console/src/styles/cockpit.css` | 补齐 4 项活空转与卡点求助中文文案及工单原因/涉及路径摘要；小组页顶部新增只读组织运行驾驶舱总览条（活跃小组/在岗成员/实时心跳/改派任务/未解决异常/需老板关注与全局权限模式徽标、焦点快捷定位，零阻断验收按钮） |
| `test/{phase3-blocker-spin-and-git-merge,console-phase3-cockpit-and-blockers}.test.ts` | 卡点求助秒唤经理与并行隔离、只读空转硬升级、真实本地临时 Git 仓独立分支合并/门禁拒合/冲突中止/一键回退与非 Git 冲突校验，以及驾驶舱统计与 SSR 回归 |

## 架构升级第 4 阶段与真机全功能闭环收尾（2026-12-20）

| 位置 | 职责 |
|---|---|
| `packages/runtime/src/{settings,index,policy}.ts`、`packages/company/src/runs.ts`、`apps/desktop/{commands,brief,dispatch,supervisor,tool-definitions,gateway,orchestrator,chat-tools}.ts` | 单账号中转 502 不锁死同渠道其余健康模型且不阻塞 `executive.configure` 与 `staffingOptions`；总经理部门视图补全专员子任务与组长复核摘要；故障工单附安全脱敏原因；修复部门任务 `task.retry` 遇漏分验收项的静默死锁（`freshRev` 单次补唤醒 + 缺失编号精准诊断 + `unassignedCriteriaIds`）；新增仅组长可用的无冲突秒批扩权工具 `task.approve_scope`（复用 `partitionNonGitScopes` 与 `hard-guard` 路径防护）；`withUnavailable` 不再将待机就绪/待检助理电脑误报进完全权限不可用列表；聊天工具按附件存在与引擎可用性按需轻载 |
| `apps/console/src/{App.tsx,state/useDesktopActions.ts,api/{desktop-format,tools-admin-format,team-templates}.ts,components/{SettingsDesktopPanel,DesktopSidebar,TeamProvisioningForm}.tsx,styles/shell.css}` | 助理电脑真实模式下首次启动自动静默只读探测（每 `bootId` 一次、零下载零开机），`ready` 态以绿色「待机就绪 · 自动开机」与克制次要按钮展示、侧边栏同步标明「待机就绪」；建组模板增加按岗位脑力档位推荐且 `fast` 恒默认 `false`；修正预配卡完全权限指路文案为「设置 › 常规」；`App.tsx` 对 6 个重型非首屏面板使用 `React.lazy` + `Suspense` 按需拆包，首屏 JS 从 842.68 kB 降至 461.17 kB（0 条 Vite >500 kB 告警） |
| `test/{qa-live-fixes,phase4-desktop-autoscope-and-efficiency,console-phase4-desktop-ux-and-splitting,desktop-status-format}.test.ts` | 真机 502 切换/部门重试死锁/安全诊断/脱敏断言、助理电脑免误报与免审批自动开机截屏、`task.approve_scope` 无冲突秒批与冲突/越权/坏路径隔离、聊天工具按需轻载，以及助理电脑友好文案、岗位思考档位推荐与前端拆包 SSR 回归 |

## 真机核心体验与整机完全权限专项整改（2026-12-20）

| 位置 | 职责 |
|---|---|
| `packages/runtime/src/{acp,cli-child,index,protocol,session}.ts`、`apps/desktop/{host,chat-tools,orchestrator,supervisor,brief}.ts` | Antigravity `session/load` 透传 `_meta.antigravity`（含 `eagerMcpServers` 与 `systemPrompt.append`）防退化 Lazy、内置工具被拒后即使已吐前缀文字仍最多自纠 2 次、失效续聊零副作用自动清缓存降级 `session/new`；CLI 与 `supervisor.ts` 看门狗按思考深度同步放宽超时（`high=240s/270s`、`xhigh/max=420s/450s`，每次工具调用前后刷新心跳防误杀 `stalled`）；Antigravity 首轮提示仍守 `60,000` 字符硬限，单次工具返回统一按 `7,500` 字符安全截断防触发 CLI `output.txt`，单轮累计工具预算独立提升至 `480,000` 字符防 42 KB 锁死；`pi.attachment.read` 按渠道自适应分页；单账号 CLI 零副作用断连/空回自动隔离目录原地重试 1 次；CLI `run.steer` 打断未回答带图消息时透传 `importedFiles`/`attachments` 并避免生成空 `reply`；`brief.ts` 支持无工作区直接输出 `pios-team-plan` 小组规划卡 |
| `packages/pi-adapter/src/pi-tools.ts`、`packages/platform/src/{cua-session,cua-channel}.ts`、`packages/tools/src/{host-cua,cua-observation}.ts`、`apps/desktop/host-app-tools.ts`、`scripts/stage-desktop.mjs` | 完全权限（`fullAccess=true`）下 `pi.read/write/edit/ls/find/grep/bash` 打通整机非受保护目录直读直写（支持 `~` 与 macOS `/tmp`/`/var` 目录软链、允许只读硬链仍禁写硬链）及白名单本机开发环境变量（真实 `HOME`/`SSH_AUTH_SOCK`/`GH_HOST`/`PATH` 等，严禁透传 `*_API_KEY`/`*_SECRET`/`*_TOKEN`/`*_PASSWORD`），同时将 PiOS 自身敏感运行数据（根目录/`pios-company.sqlite*`/`runtime-v1.json`/`managed`/`agy-acp`/`secrets*` 等，仍放行 `workspace`/`pi-tmp`）与外来产品 `data.db*` 升级为**读写双禁**（含 shell 路径拦截），标准模式 100% 保持原隔离；`CuaDriver 0.76.3` 能力清单启用 `display: true`、兼容 macOS Electron/WebView 窗口部分无障碍树、细分缺失辅助功能/录屏权限码、真正打通 `scroll` 并新增 macOS `pi.host.app` |
| `apps/console/src/{api/{chat-format,host-projection,types,markdown-parse,team-plan-card,permissions-format,tools-admin-format}.ts,components/{ChatCards,ChatView,MarkdownText,TeamPlanInlineCard,DepartmentManageDialogs,FullAccessConfirmDialog,SettingsFullAccessCard,SettingsGeneralPanel,SettingsToolsPanel}.tsx,state/useConsoleApp.ts,App.tsx,styles/{integration,team-provision}.css}` | 失败气泡补全 `cli_timeout`/`cli_closed`/`cli_failed`/`domain.bad_request`/`tool_denied` 等细化错误提示与可折叠一键复制脱敏诊断摘要；修复 Markdown 有序列表嵌套无序子项/空行导致序号归 `1.` 问题（支持 `<ol start>`）；支持渲染 `pios-team-plan` 交互式小组规划建议卡并一键打开预配弹窗（未绑定工作区亦可用）；同步完全权限真实整机接管文案 |
| `test/{pios-live-overhaul-backend,console-live-overhaul-frontend}.test.ts`、`test/runtime-support.ts` | ACP 续聊防退化/前缀纠偏/失效回退、CLI 思考超时、整机软硬链与 `pi.bash` 双模式隔离/白名单环境、Antigravity 7,500 字节分页上限、单号 CLI 零副作用断连重试、CLI steer 防丢图、`pi.host.app` 守卫，以及前端脱敏诊断/Markdown 续号/小组规划卡 SSR 回归 |

## 专员真实代码仓 Worktree 协作、长任务自主推进与统一附件入口（2026-12-21）

| 位置 | 职责 |
|---|---|
| `packages/platform/src/{git-collab,index}.ts`、`apps/desktop/worker-worktree.ts` | 补齐 `commitWorkerBranch` / `removeWorkerWorktree` 与本地无全局配置下的安全合并身份参数；新增 `createWorkerWorktrees` 服务，为授权 `pi.*` 代码仓工具且绑定真实 Git 仓的专员自动分配/复用独立 `pios/<mission>-<task>` worktree，交稿自动提交分支改动，支持真实 Diff 检视、验收后 `--no-ff` 门禁合并与 `refs/pios/rollback/*` 本地一键回退 |
| `packages/runtime/src/{policy,session,direct}.ts`、`packages/pi-adapter/src/stream-bridge.ts`、`apps/desktop/{tool-definitions,gateway,chat-tools,orchestrator,host,brief}.ts` | 为部门组长开放 `task.git_diff` / `task.git_merge`（强校验 `task.review` 已通过）/ `task.git_rollback`；将专员 `pi.*` 工具与 `AGENTS.md` 自动绑定到任务专属 worktree；将单轮长任务轮次与工具上限同步提升至 `128` 轮 / `256` 次调用（保留活空转看门狗与重复 ID 校验），避免复杂任务中途断停 |
| `apps/console/src/components/{ChatComposer,ChatImportPicker,ChatImageBar,FilePreviewPane}.tsx`、`apps/console/src/api/{tools-admin-format,team-templates,team-plan-card}.ts` | 合并聊天输入框重复的「图片」与「传文件」为单一「附件」入口（按类型展示，现含视频、图片与各类普通文件、去重勾选与移除）；角色工具目录、研发工程组模板与研发类 `pios-team-plan` 预配卡开放并预选 7 项 `pi.*` 代码仓工具 |
| `test/step1-worktree-and-composer.test.ts` | 覆盖专员真实 Git worktree 隔离/自动提交/组长 Diff/未过审拒合/过审合并/一键回退、70 步连续自主调用、统一附件入口 SSR 与研发代码仓工具回归 |

## 显眼默认总目录、小组成员整机完全权限与派司专属密码箱/独立工作邮箱（2026-12-21）

| 位置 | 职责 |
|---|---|
| `packages/pi-adapter/src/workspace-config.ts`、`apps/desktop/{mission-workspaces,worker-worktree,gateway,orchestrator,tool-definitions,host,brief}.ts` | 生产默认总目录升级为 `~/PiOS`（测试 fixture 仍保持隔离目录零污染），新增 `isGitDir`/`listProjects`/`ensureProjectDir`/`validateProjectDir` 与 `createMissionWorkspaces` 持久化项目目录表：非 Git 总目录下每次 `mission.open` 自动新建独立项目子文件夹；完全权限下支持 `mission.open` 可选 `workspaceDir` 直接接入本机已有项目/Git 仓并自动开独立 `worktree` 分支，无需每次改全局目录 |
| `apps/desktop/{chat-tools,host-app-tools,chat-approvals}.ts` | 为小组成员 `specialistHostTools` 透传 `{ fullAccess, writerRoot }` 彻底松绑完全权限下的本机非受保护目录读写与 Shell（仍严守 `.ssh`/`.env`/运行数据等硬红线），并补充 macOS 专员 `pi.host.app`；为 `chat-approvals.ts` 增加 `forceConfirm` 不可旁路外发强制确认锁 |
| `packages/contracts/src/{vault,pi-features,runtime,tools-admin,index}.ts`、`packages/platform/src/secret-box.ts`、`apps/desktop/{assistant-mail,assistant-vault,vault-tools,commands}.ts`、`scripts/stage-desktop.mjs` | 复用 AES-256-GCM `SecretBox` 新增 `assistant-vault` 命名空间，与用户个人钥匙串彻底隔离；零依赖 `node:net`/`node:tls` 实现原生 IMAP/SMTP 客户端（支持 RFC2047 中文头与 Base64/QP 解码、非回环强制 TLS、防 CRLF 注入）；新增 `vault.*` IPC 命令与 `pi.vault.list`/`pi.mail.list`/`pi.mail.read`/`pi.mail.send` 工具（查收/读信免打扰自动执行，对外发信无论是否开启完全权限均强制弹窗确认） |
| `apps/console/src/{components/{WorkspaceDirCard,AssistantVaultSection,SettingsToolsPanel,SettingsWorkbench}.tsx,api/{phase3-types,host-phase3,demo-phase3,tools-admin-format}.ts,state/usePhase3Actions.ts}` | 常规页目录卡片升级为「默认总文件夹 + 已有项目子文件夹列表」；在既有「工具与电脑」一级入口内新增「专属密码箱」子页签（严守 6 个一级设置入口与零原生 `<select>`），提供 QQ/163/Gmail/Outlook 一键预设、加密保存与连通测试；角色工具目录补齐 `pi.host.app` 与 `pi.vault.*`/`pi.mail.*` 中文标签 |
| `test/step2-workspace-hub-fullaccess-vault.test.ts` | 覆盖默认总目录自动分项目子文件夹、完全权限下按项目直连外部 Git 仓 worktree、专员完全权限读写及敏感凭据/运行数据拦截、本地回环模拟 IMAP/SMTP 加密密码箱全链路（收读免打扰 + 完全权限下发信强制确认）与前端 SSR 回归 |

## 应用原生自重启、本地新包原子替换与重启后自动续跑（2026-12-21）

| 位置 | 职责 |
|---|---|
| `apps/desktop/app-restart.ts`、`apps/desktop/{chat-tools,host,brief,sidecar}.ts`、`packages/platform/src/hindsight-daemon.ts`、`scripts/stage-desktop.mjs` | 新增 `pi.app.restart` 原生应用生命周期工具（仅主助理常规聊天可用，拒绝临时问答与进行中小组任务，完全权限免弹窗/标准模式弹确认卡）：支持可选 `bundlePath` 校验（真实 `com.pios.app`、零软链、含完整 `pios-desktop` 与 `sidecar.ts`、禁止运行数据目录内路径）并先 `ditto` 预暂存；落盘一次性 `0600` 续跑票据 `app-restart-resume.json` 后等待本轮聊天在 SQLite 干净落盘，再拉起脱离进程树的 zombie-safe macOS 守护脚本优雅退出旧应用、等待侧车释放写锁（配合 `sidecar.ts` 捕获 `SIGTERM`/`SIGINT` 优雅关闭与 `hindsight-daemon.ts` 独占写锁内按精确 `.venv/bin/hindsight-api` 路径清理孤儿进程，零残留零误伤）、原子替换 `.app`（失败自动回滚）并重新打开；新实例启动后一次性消费票据（先删防循环），自动切回原对话话题提交 `[系统自动续跑]` 无缝续聊 |
| `apps/console/src/components/ChatApprovalInline.tsx` | 聊天内确认卡补齐 `pi.app.restart`（「重启并续跑 PiOS 应用」）与 `pi.mail.send`（「对外发送工作邮件」）中文动作标签 |
| `test/app-restart-and-resume.test.ts` | 5 组离线回归覆盖 `PiOS.app` 包体与软链安全校验、标准/完全权限门禁与失败/进行中任务清理防护、跨启动 `startHost` 真实自动切回原话题续跑与过期防循环、独立 macOS 重启替换脚本实测与前端确认卡 SSR |

## 新一代多智能体架构（第 2–4 步）、专员容错与软件透视调度、全仓 IME 防误发（2026-12-21）

| 位置 | 职责 |
|---|---|
| `packages/contracts/src/coordination.ts`、`packages/company/src/{schema-v9,chat-routes,chat-directory,route-standing,diagnoses,owner-supervision}.ts` | 不可变追加 SQLite v9 STRICT 表（`chat_routes`、`chat_lanes`、`diagnoses`）；实现前台快模型与总控大脑独立路由、全层级直聊目标目录与历史隔离、熟活直通常设部门（`routeStanding`）、三类柔性自我诊断与审阅，以及受控老板/主助理级 `ownerRetryTask` / `ownerResolveIncident` |
| `apps/desktop/{async-work,coordination-commands,executive-tools,chat-tools-format}.ts`、`apps/desktop/{chat-tools,tool-dispatch,brief,commands,orchestrator,stream,host}.ts`、`packages/runtime/src/policy.ts`、`packages/pi-adapter/src/workspace-config.ts` | 新增后台异步轻任务（`async_task.*` + `work.progress` 实时帧）与 12 条协调命令；根治专员 `pi.*` 报错穿透及误触发 `unknown_effects` 冻结全组；新增主助理 `pi.missions.list`/`pi.mission.inspect`/`pi.mission.control` 全局透视调度；完全权限下直聊解禁本地读写与命令工具；补齐 `.pios/agents/*.md` 与全通道（含 CLI）`AGENTS.md` 注入 |
| `apps/console/src/{utils/ime.ts,api/coordination-client.ts,state/useCoordinationActions.ts,components/{ChatTargetBar,ChatWorkProgressStrip,ChatRoutesCard,GrowthDiagnosisCard}.tsx}`、`apps/console/src/api/chat-format.ts` | 全仓统一 macOS WKWebView 中文输入法（`compositionend` 时间窗 + `keyCode === 229`）回车防误发；主聊天接入全层级直聊切换条与后台实时步骤/耗时/紧凑交付卡；设置页「模型与连接」内新增前台/大脑路由卡；成长页新增柔性自我诊断审阅卡；修复工具类错误码误报模型渠道文案 |
| `test/step2-4-architecture-and-fixes.test.ts` | 覆盖 SQLite v9 路由与诊断、后台异步轻任务与取消、专员 `pi.*` 报错优雅返还、直聊完全权限解禁、主助理项目透视调度、`.pios/agents/*.md` 注入、错误文案与 IME 防护回归 |

## 全面接管升级：实时工具轨迹隐私边界、多智能体工具闭环、8大体验原则与苹果级动效重构（2026-12-21）

| 位置 | 职责 |
|---|---|
| `packages/contracts/src/{coordination,runtime}.ts`、`packages/company/src/{views,chat-directory,diagnoses,services}.ts` | 新增 `ToolTraceFrame`/`ToolTraceRecord`/`ToolTraceQuery` 与 `tool.traces` IPC；收紧 `chat.history` 契约（`front`/`brain` 必传 `segmentId`，`role` 允许省略实现跨话题最多 100 条完整记录）；`AsyncTaskInput` 新增 `workspace_search`；`views.ts` 补齐 `chat_lanes` 左连接；`diagnoses.ts` 新增 `submitDiagnosis()` 支持模型多行柔性复盘（永不覆写老板已审阅提案、绝不自动改代码） |
| `apps/desktop/{tool-trace,coordination-tools,async-work,stream,coordination-commands,commands,orchestrator,host,chat-tools,brief}.ts`、`scripts/stage-desktop.mjs` | 新增 `tool-trace.ts` 在后端建立工具轨迹隐私边界（`pi.read`/`pi.attachment.read`/`pi.mail.read`/`pi.vault.*`/`pi.write`/`pi.edit`/`pi.host.app` 剪贴板仅吐安全结构化摘要不透正文，其余预览收紧至 320 字并递归脱敏 PEM/JWT/Token/密钥键）与 400 条内存环形缓冲；新增 `coordination-tools.ts` 将 `pi.async_task.*`/`pi.brain.escalate`/`pi.standing.route`/`pi.diagnosis.record` 真正接进执行工具集并绑定真实工作区；修复暂停/取消任务冻结计时与 `work.progress` 推送、隔离总控大脑会话不污染侧栏话题 |
| `apps/console/src/{api/{agent-chat-merge,tool-trace-format,work-tray-format,coordination-client,host-projection,demo-data}.ts,state/{useConsoleApp,useCoordinationState,useHostLiveSync,usePhase3Actions}.ts,components/{ToolTraceBlock,BackgroundWorkTray,DepartmentsView,DepartmentAgentChat,DepartmentAgentDetail,DepartmentOrgCard,SettingsChatRoutesCard,SettingsModelsPanel,GrowthDiagnosisList,GrowthEvolutionColumn,RoutinesSection,ChatView,ChatCards}.tsx,styles/{tokens,motion-and-trace,agent-workspace}.css}` | 移除旧拼接控件并清理残余原生 `<select>`，建立统一苹果级动效体系（零 `grid-template-rows` 布局重排，改为条件挂载 + 纯合成 `opacity/transform` 与 `prefers-reduced-motion` 支持）；聊天与小组全屏共用可折叠 `ToolTraceBlock`；主聊天 2+ 项后台任务默认折叠为单行胶囊托盘并防旧查询覆盖更新的实时态；「小组」升级为完整智能体工作台（含左侧「总控大脑 · 直接对话」、按成员 `key` 隔离防历史/草稿/附件串台、双路径隐藏内部转交伪用户气泡、跨话题完整历史与统一附件入口）；「设置 › 模型与连接」跨 API/CLI 共用自定义分流卡；「成长」保持双栏内嵌运行复盘标签页 |
| `test/{takeover-stage-a-coordination-tools,console-takeover-workspace-and-motion}.test.ts` | 覆盖工具轨迹 PEM/JWT/嵌套密钥与敏感正文后端零泄露、`chat.history` 契约收紧、工作区异步搜索与大脑隔离，以及前端零 `<select>`/零重排折叠/成员隔离/进度竞态/大脑双路径去伪气泡/动效与 390px 窄屏回归 |

## Orca 桌面指令台重塑与五路引擎上下文/记忆/私有 MCP 齐平（2026-12-21）

| 位置 | 职责 |
|---|---|
| `packages/learning/src/semantic.ts`、`packages/runtime/src/{cli-session-pool,session,policy}.ts`、`packages/pi-adapter/src/mcp-hub.ts`、`apps/desktop/{context-memory,mcp-bridge-tools,brief,orchestrator,hindsight,learning,chat-tools,host}.ts`、`scripts/stage-desktop.mjs` | 修复总控大脑历史读取键（`brain-${segmentId}`）杜绝串入前台记录；实现按 `(companyId, roleId, threadKey)` 的原生 CLI 会话单活槽位与跨引擎/换号/切 API 立即失效，确保反重力↔Codex↔Claude Code↔OpenCode↔Pi API 任意互切零丢轮次且同引擎连续对话仍保持原生续聊与提示词缓存；新增 `context-memory.ts` 实现非阻塞 `localOnly` 自动记忆召回（仅在本地回环 Hindsight 1.3.0 就绪时语义召回、远程模式绝不拦截普通简报、清洗截断 ≤ 240 字防超 256 字误拒、仅注入用户侧 payload 保护系统提示词前缀缓存）与不含敏感正文的跨引擎工具操作摘要；新增 `mcp-bridge-tools.ts` 按需向五路引擎暴露 `pi.mcp.list`/`pi.mcp.call`（仅存在启用服务时显示，严守统一审批/完全权限/OFFLINE/外发拦截） |
| `apps/console/src/{App.tsx,state/{useOrcaWorkbenchLayout,useCoordinationState,console-helpers}.ts,api/{workbench-tabs,settings-search,catalog,model-presets}.ts,components/{OrcaTopBar,OrcaSidebar,OrcaInspector,OrcaSplitDiffPane,ChatPermissionToggle,ChatMissionProgressCard,ModelPickerPopover,SettingsWorkbench,SettingsModelsPanel,SettingsGeneralPanel,SettingsChatRoutesCard,ChatComposer,ChatView,DepartmentAgentChat,RoleProfileFormFields,Icons}.tsx,styles/{tokens,shell,orca-shell,orca-inspector,orca-picker,orca-settings}.css}` | 按 Orca 桌面指令台重构正式控制台：三栏默认舒展工作台（顶栏真历史前进后退/多标签/并排对照分屏/右侧检视开关、左侧话题树与团队/工作区状态、右侧现场/文件/助理电脑/配置检视栏），默认深碳色并支持暖雪白一键切换，零重复入口；重塑双列「模型 + 思考等级信号柱 + 响应加速开关」选择器（统一能力清洗与同步草稿防连点竞态）；重塑全屏两栏 6 入口设置工作台与跨 6 页实时全局搜索，新增通义千问 Qwen / Kimi / 智谱 GLM / Grok / LM Studio 5 组预设；完成 8 项独立复核修复（标签历史去重、侧栏切话题回主对话、浏览器接管可达性与现场引导、失效角色自动回退、`chatRoutes` 增量合入防覆盖、仅导入文件分屏展示与归档角色锁、流式运行回车拦截） |
| `test/{context-memory-mcp-parity,console-orca-workbench-and-settings}.test.ts` | 覆盖总控大脑隔离、五路引擎跨切失效与同引擎续聊、`localOnly` 记忆召回边界（远程不误调/本机就绪召回/超 256 字与纯标点安全处理）、私有 MCP 按需暴露与审批/外发拒止，以及 Orca 标签历史/失效角色/浏览器接管/模型清洗/路由合入/仅导入分屏/设置搜索全链路回归 |
| `packages/runtime/src/{catalog,index}.ts`、`apps/console/src/{App.tsx,api/{catalog,model-presets,settings-search}.ts,components/{ModelPickerPopover,ApiChannelEditor,SettingsChatRoutesCard,ChatView,OrcaInspector}.tsx,styles/channel-edit.css}`、`test/{runtime-api,console-api-thinking-levels,console-orca-workbench-and-settings,console-takeover-workspace-and-motion}.test.ts` | 补齐中转站与直连 API 标准思考强度回退（已保存渠道无需重配即按协议开放标准档位，CLI 仍严格按探测值），模型浮层为 API 模型新增「默认 · 不额外传参」安全默认项，渠道编辑器支持按模型自定义思考档位；同步将设置页模型分流精简为清晰的「前台快模型（日常主力）+ 总控大脑强模型」两栏，并将主对话底部选框、右侧检视栏与设置前台选框统一到唯一真相源并自动清理历史 `front` 冗余覆盖 |
| `apps/desktop/orchestrator.ts`、`scripts/desktop-icons.mjs`、`apps/console/{index.html,src/{components/{PixelCatAvatar,Icons,OrcaTopBar}.tsx,styles/{orca-shell,shell}.css}}`、`test/context-memory-mcp-parity.test.ts` | 根治分流聊天（`chat_routes.front` / `chat_routes.brain` 与底座模型不同时）在 `session.ts` 误触发 `wrong_attempt` 阻断发请求的 P0 缺陷（保留账本快照校验不变量）并补齐端到端回归；将桌面应用多分辨率 Retina 图标（`128/256/512/1024` `.icns`、`.png`、`.ico`）、顶栏/启动页/引导页品牌标与网页图标全部统一替换为「派司像素小猫头」 |

## 监督状态机换模闭环、防打转看门狗、项目专属工作区与工作台减负（2026-12-21）

| 位置 | 职责 |
|---|---|
| `packages/contracts/src/{coordination,pi-features,desktop,runtime}.ts`、`packages/company/src/{organization,incidents,supervision,owner-supervision,runs,services}.ts`、`packages/runtime/src/{policy,read-only-bash,spin-guard,session,index}.ts`、`packages/pi-adapter/src/stream-bridge.ts` | 开放 `task.switch_model` 给组长/总经理（严格限定在 `allowedModels` 内切换失败成员模型并立即重试留痕）；新增老板级 `task.owner.retry` / `incident.owner.resolve`（防暂停项目误报、清理陈旧排队运行防死锁、自动关闭老板升级工单并立即唤醒复核）；新增保守引号感知壳命令分类器 `read-only-bash.ts` 与五路引擎通用零额度防打转守卫 `spin-guard.ts`（结果摘要感知 5 次连续无进展重复、近 40 步跨步 5 次同结果轮询熔断、连续 18 步只读且近 8 步重复行占比 ≥ 80% 变形空转熔断、3 次同参失败及 12 步交错滑窗、6 次连续失败循环、A↔B 震荡拦截，忽略 `ok:true` 非失败载荷）；`stream-bridge.ts` 同步将严格只读 `pi.bash` 纳入步骤 8 提醒与步骤 14 空转熔断 |
| `apps/desktop/{tool-definitions,gateway,supervisor,mission-workspaces,desktop-prefs,commands,coordination-commands,coordination-tools,chat-tools,brief,host}.ts`、`apps/desktop/src-tauri/src/business.rs`、`scripts/stage-desktop.mjs` | `supervisor.ts` 新增任务与单聊（`task` + `chat`）统一 20 分钟活跃时长上限（剔除等待审批耗时并钳制系统休眠跳变）且根治审批超 150s 恢复误杀 `stalled`/`unknown_effects`；`mission-workspaces.ts` 新增 `run/department-workspaces.json` 与 `department.workspace.{list,set}`，实现「一个项目 = 一个专属小组 = 一个独立工作区」（直聊/任务/工具/`AGENTS.md` 自动按小组目录隔离，拒绝已归档小组改目录）；新增 `desktop-prefs.ts`（`run/desktop-prefs.json`，默认关闭，提供 `desktop.autostart.{get,set}` 可选常驻自启）；Rust `business.rs` 补齐新命令 HMAC 验签 |
| `apps/console/src/{App.tsx,api/{host-projection,demo-tools-admin,demo-flags,coordination-client,host-pi-extras,demo-pi-extras,demo-desktop,client,types,pi-extras-types,team-templates,chat-format}.ts,components/{OwnerEscalationCard,OrcaSidebar,OrcaInspector,OrcaInspectorConfigTab,ChatView,SettingsDesktopPanel,TeamProvisioningForm,DepartmentManageDialogs}.tsx,state/{useConsoleApp,useCoordinationState,useDesktopActions,usePiSettingsActions}.ts,styles/orca-supervision.css}` | 根治空闲专员橙色加载圈误转；左侧栏删除重复「项目与工作区」、顶栏增设一级「文件」入口、所有项目小组支持持久化折叠/展开与专属目录徽标；主对话（含空话题）与右侧「现场」双入口呈现老板「异常升级 · 等你拍板」决策卡（内嵌无裁切模型选择、换模重试、原模重试、先停下与未知副作用安全锁）；建组预配卡与右侧「配置」页支持选目录/自动建独立目录；右侧「助理电脑」未开机隐藏互传框、开机后折叠收纳；设置「工具与电脑 › 助理电脑」新增可选「随 PiOS 启动自动常驻开机」开关；补齐 `tool_spin`/`tool_error_loop`/`run_budget_exceeded` 大白话中文文案 |
| `test/{supervision-switch-and-dept-workspace,spin-guard-and-owner-fixes,spin-guard-polymorphic-and-chat-budget,console-supervision-workspace-ux}.test.ts` | 覆盖 `task.switch_model` / `task.owner.retry` / `incident.owner.resolve`、小组专属目录隔离、助理电脑自启偏好、全引擎防打转/震荡/滑窗/跨步 40 步同结果轮询/变形只读 bash 重复度坍塌与单聊/任务 20 分钟预算看门狗、审批超 150s 恢复与休眠防误杀，以及前端空闲投影/侧栏折叠/老板拍板卡/目录配置/自启开关全量回归 |

## 桌面级右键菜单、完整小组管理与全对话复制/引用（2026-12-22）

| 位置 | 职责 |
|---|---|
| `packages/contracts/src/tools-admin.ts`、`packages/company/src/{organization,services}.ts`、`apps/desktop/commands.ts`、`apps/desktop/src-tauri/src/business.rs` | 新增 `department.update` 老板主台命令（乐观锁 `expectedRev` 校验、拒绝已归档部门改名、递增版本并同事务写入 `department.updated` 审计事件），Rust 侧补齐 HMAC 验签，完成小组增/改/删全闭环 |
| `apps/console/src/{api/context-menu.ts,components/{DesktopContextMenu,ChatMessageQuote,ChatTopicPicker,OrcaSidebarDepartments}.tsx,state/useWorkbenchContextMenu.ts,styles/context-menu.css}` | 全局屏蔽 WKWebView 原生网页右键菜单（严格仅在文本输入框、图片与音视频保留系统原生菜单）；捕获 `mousedown` 记住右键前选区，消息气泡右键按选区提供「复制选中的文字 / 复制全文 / 引用回复 / 复制链接」，其余界面区域划选文字或命中链接右键提供「复制选中的文字 / 复制链接」，空白区静默拦截；`copyPlainText` 在 `tauri:`/非 HTTPS 下优先同步 `execCommand("copy")` 保留手势上下文并恢复焦点；全对话每条用户与助理消息正下方常显 `MessageFooterBar`（精确到秒发送时间 `HH:mm:ss` + 悬停完整年月日时分秒 + 实测成功后才切「已复制」的复制按钮 + 引用按钮），输入框按 `Esc` 优先取消引用不删草稿；左侧栏「历史话题」彻底去除巨型弹层与常驻重命名/删除按钮，重塑为「派司」下方的极简原生 28px 单行内联话题树 `SidebarTopicList`（默认最多显示 4 条并自动保活当前话题、带低调「展开全部 / 收起」开关、右侧紧凑时间悬停平滑切换 `⋯`、搜索直筛全部话题、「派司」行悬停 `+` 快捷新建话题，重命名与删除统一收口至原生右键/`⋯` 菜单）；侧栏小组/已归档小组/成员/派司与话题/总控大脑（右键 + 悬停 `⋯`）、顶栏标签、文件与导入列表全覆盖快捷菜单；删除小组默认支持彻底从侧栏隐藏并自动关闭关联标签，可在「设置 › 记忆与数据」一键恢复查看历史 |
| `apps/console/src/{App.tsx,api/{types,host-tools-admin,demo-tools-admin,demo-tools-admin-seed,workbench-tabs}.ts,state/{useConsoleApp,useOrcaWorkbenchLayout,useToolsAdminActions}.ts,components/{OrcaSidebar,OrcaTopBar,OrcaInspector,OrcaInspectorConfigTab,DepartmentManageDialogs,ActionDialogs,ChatView,ChatComposer,DepartmentAgentChat,FilesView,SettingsMemoryPanel,SettingsWorkbench}.tsx}` | 全工作台接入右键与组织管理闭环（编辑小组名称/说明、删除小组隐藏持久化与恢复、停用成员/删组关标签、极简内联话题树与右键重命名/删除、标签批量关闭、文件并排预览/导出/删除、主对话与大脑/成员直聊完整复制与引用） |
| `test/{department-update,console-context-menu-and-org-crud,console-sidebar-topics}.test.ts` | 覆盖 `department.update` 后端权限/乐观锁/归档拒绝/审计事件回归，前端右键屏蔽策略/视口钳制/菜单装配/同步剪贴板复制/常显底栏/小组隐藏与恢复/标签批量关闭/主与直聊消息复制引用 8 组回归，以及侧栏内联单行话题树裁剪/展开/搜索过滤/时间格式化/零旧弹层残留专项回归 |

## 看门狗休眠防误杀/流式续心跳与极简建组预配卡（2026-12-22）

| 位置 | 职责 |
|---|---|
| `packages/company/src/runs.ts`、`apps/desktop/{supervisor,orchestrator,commands,brief}.ts`、`packages/runtime/src/{protocol,api-response,direct,session}.ts`、`packages/pi-adapter/src/stream-bridge.ts` | 独立单聊（`missionId === null`）失败或超时不再创建无主监管工单；看门狗在定时器路径识别 `>= 30s` 系统休眠跳变并扣除休眠时长防唤醒 1 秒误杀 `stalled`；打通轻量 `onActivity`/`activity` 心跳覆盖思考流（`reasoning_content`/`thinking_delta`）、工具参数流、512 字伪工具缓冲期与瞬态 5xx 重试退避；`commands.ts` 精确放行岗位级 `artifact.read` 能力校验；`brief.ts` 的 `pios-team-plan` 范例支持可选 `workspaceDir` 并声明默认配齐常用工具 |
| `apps/console/src/{api/{chat-format,host-projection,agent-chat-merge,tools-admin-format,team-templates,team-plan-card}.ts,components/{TeamProvisioningForm,RoleProfileFormFields,DepartmentManageDialogs,TeamPlanInlineCard,ChatCards,DepartmentAgentChat,DepartmentDirectChat}.tsx,state/usePhase3Actions.ts,styles/{team-provision,orca-picker,tokens}.css}` | 区分 `scope="chat"` 与 `scope="task"` 失败文案与阶段（单聊不再提示「交由直属上级接手」）；修正 `desktop.start` 为真实工具 `desktop.attach`/`desktop.detach` 并补齐 `artifact.read`，导出 29 项标准工作工具 `DEFAULT_FULL_ROLE_TOOL_CAPS` 默认赋予所有模板、规划卡、加成员与手动招人；`parseTeamPlanBlock` 解析并透传 `workspaceDir`；重构 `TeamProvisioningForm` 为仅突出小组名、专属目录与「组长 + 成员」单行 `InlineModelPicker`（`position: fixed` 视口防裁切）的极简弹窗，所有职责/人设/技能/工具明细默认折叠进关闭状态的「高级设置」与「技能与工具权限」 |
| `test/{supervisor-chat-sleep-and-heartbeat,console-team-simple-and-chat-errors,console-phase2b-cache-and-team-card}.test.ts` | 覆盖单聊无孤儿工单、定时休眠跳变防误杀、四协议思考与工具流/512 字缓冲/瞬态重试续心跳、29 项默认全工具策略校验，以及前端 `chat`/`task` 报错文案分流、`workspaceDir` 规划卡透传与极简建组默认折叠 SSR 回归 |
| `apps/console/src/{App.tsx,api/{team-plan-card,workbench-tabs}.ts,components/{TeamPlanInlineCard,MarkdownText,ChatView,ChatCards,DepartmentAgentChat}.tsx,styles/team-provision.css}`、`test/console-team-plan-status.test.ts` | 建组后规划卡状态同步修复：`findCreatedDepartmentForTeamPlan` 按持久化活跃常设组匹配、`findDefaultActiveDepartmentRole` 过滤归档/离任、已建组切为「已创建小组」+「前往小组」按钮（归档后恢复可创建），补齐 5 项前端回归 |

## PiOS 四阶段全链路彻底改造（2026-12-22）

| 位置 | 职责 |
|---|---|
| `packages/company/src/{migrations,schema-v11,department-memory,inbox,memory,memory-query,runs,services,tasks,tools,views}.ts`、`packages/contracts/src/{coordination,learning,runtime,tools-admin,views,work}.ts` | 追加不可变迁移 v10（组长直聊派本组专员触发器）与 v11（`department_memories` STRICT 专属小组记忆表）；实现专属小组记忆跨任务继承/组间隔离/去重/撤销与 Owner 查询接口；新增 Owner `worktree.list/diff/merge/rollback` 与 `memory.department.list/revoke` 契约；移除 `task.switch_model` 自动私自换模入口；支持无未知外部副作用项目重启保留活跃自动续跑 |
| `apps/desktop/{async-followup,async-work,auto-memory,brief,chat-tools,commands,context-memory,coordination-commands,coordination-tools,dispatch,evolution-reflect,gateway,host-app-tools,host,learning,memory-tools,mission-workspaces,orchestrator,supervisor,tool-definitions,tool-dispatch,worker-worktree}.ts`、`apps/desktop/src-tauri/src/{sidecar,sidecar_log,session}.rs`、`scripts/stage-desktop.mjs` | 阶段 1–4 后端全链路：前台/大脑严格分工与同话题双向摘要互通、原子化立项目录绑定、worktree 依赖复用与未合入禁上报/结项；解除 32 轮/14 步/120s/20 分钟硬杀、超长输出续写、反重力三坑修复、可恢复报错退回模型自纠、上游阶梯重试/同渠道同模型切号/API 耗尽提醒；对话与结项自动沉淀、项目任务自动召回、异步任务 2400 字预览与单次防循环回醒；全角色统一私有 MCP 与目录技能、本机应用只读列表免审批；真模型驱动 `evolution.reflect` 与离线降级；Rust 外壳侧车崩溃自动拉起与脱敏 stderr 日志落盘 |
| `packages/tools/src/{browser,cdp-browser,cdp-dom}.ts`、`packages/pi-adapter/src/session-runner.ts`、`packages/runtime/src/{policy,failover,direct,session,api-response,antigravity,spin-guard}.ts` | 重构内置浏览器：`browser.open/click/type` 改为 `tool` 授权（完全权限畅通浏览、标准模式确认、真实认证仍严接管），精准 `challenge(frame)` 根除公开页导航栏「登录/Sign in」误冻，保留可读路径（剥 query/hash/高熵 token）与普通数字；全角色统一开放私有 MCP 桥接与 `pi.mcp.*`；强化上游阶梯重试与同渠道健康切号 |
| `apps/console/src/{App.tsx,api/{client,coordination-client,coordination-demo,host-learning,host-sync-coalescer,host-tools-admin,learning-format,worktree-format}.ts,state/{useConsoleApp,useCoordinationState,useHostLiveSync,useLearningActions,usePhase3Actions,useWorktreeActions}.ts,components/{BrowserTakeoverBanner,ChatView,DepartmentAgentChat,DepartmentMemoryCard,GlobalMissionsBoard,OrcaInspector,OrcaSidebar,OrcaSidebarSearchResults,RoutinesSection,SettingsGeneralPanel,SettingsMemoryPanel,SettingsWorkbench,WorktreeGitPanel}.tsx}` | 永久完结交付卡与精准「看文件」、精简两个空壳确认开关；IPC 并发降载 + 15s 低频缓存 + 单飞合并；断线/侧车重启全量重同步与共享事件游标复位；跨话题全局项目进度板；主对话与直聊一键接管内置浏览器横幅；侧栏真全局搜索（话题/当前对话/成员/成品/参考文件）；改版跳回主对话与定时任务启动同步/外部渠道引导；懒加载 `WorktreeGitPanel`（Git Diff/合并/冲突展示/安全回滚）与 `DepartmentMemoryCard`（小组记忆筛选/搜索/撤销） |
| `test/{phase1-delivery-supplement,phase1-team-collab-e2e,phase2-transport-and-review,project-startup-recovery,phase3-memory-browser-mcp,phase4-git-memory-reflect,console-phase1-collab-and-delivery,console-phase4-sync-and-workbench,console-phase4-git-and-dept-memory}.test.ts` | 四阶段前后端专项全链路回归，全仓 658/658 离线测试 + 28/28 Rust 测试全绿 |

## 完全权限跨软件只读解耦与密钥/活跃库防写底线（2026-12-22）

| 位置 | 职责 |
|---|---|
| `packages/pi-adapter/src/{pi-tools-guard,pi-tools}.ts`、`scripts/stage-desktop.mjs` | 将权限守卫拆分至独立模块 `pi-tools-guard.ts`（375 行，登记于 `stage-desktop.mjs`）并精简 `pi-tools.ts`（435 行）；彻底解耦「PiOS 自身运行物理隔离」与「完全权限（`fullAccess=true`）跨软件只读查看能力」：完全权限下放开本机任意软件的数据目录、工作区、普通配置、会话记录（含 `.pi`/`.agents`/`.claude`/`.codex`/`.gemini` 及其他桌面应用目录）和数据库的只读访问（支持 `pi.read/ls/find/grep`、`sqlite3 -readonly`/`file:...?mode=ro` 含 `-markdown`/`.headers`/`.mode`/`.timeout` 只读展示命令与 `cp` 单文件只读拷贝），同时严守两条硬底线：① 明文密钥与凭据（`.ssh`/`.aws`/`.gnupg`/`.kube`/`.docker`/`.password-store`/`keychains`/`.secrets`/`.env*`/`*.pem`/`*.pfx`/`*.p12`/`*.key`/`id_*`/`credentials.enc`/`*-secrets.enc`/`antigravity-oauth-token`/`oauth_creds.json`/`mcp-auth.json` 及应用数据/点工具目录下的 `auth.json`/`credentials.json`/`.credentials.json`/`tokens.json`/`models-store.json`/`models.json`/`Login Data`/`Cookies`）读写双禁并在 `pi.ls`/`pi.find` 中自动隐藏；② PiOS 自身 `writerRoot`（除 `workspace`/`pi-tmp` 外）读写双禁，其他软件活跃数据库（`*.db`/`*.sqlite*`/`state.vscdb` 及其 `-wal`/`-shm`/`-journal`）只读放行、禁止写改/删除/危险 SQLite 点命令（`.shell`/`.output`/`.backup`/`.load` 等）；标准模式（`fullAccess=false`）100% 保持原工作区严格隔离 |
| `apps/desktop/{brief,chat-tools,host,mcp-bridge-tools}.ts` | 更新完全权限系统提示语（完整说明本机读写与 Git/SSH 复用 + 跨软件只读查看 + 活跃库只读模式与两条底线）；MCP 参数守卫 `mcpArgumentDenial` 按 `fullAccess` 与 `writerRoot` 联动复用 `isProtectedLocalReference` |
| `apps/console/src/{api/permissions-format.ts,components/{SettingsFullAccessCard,FullAccessConfirmDialog,SettingsToolsPanel}.tsx}` | 统一更新「完全权限」设置卡片、开启确认弹窗与工具页说明，清晰写明跨软件只读能力与「软件自身核心数据与活跃库防写红线」 |
| `test/{full-access-cross-app-read,pios-live-overhaul-backend,console-live-overhaul-frontend}.test.ts` | 新增 6 组跨软件只读/隐藏凭据/真实 SQLite WAL 只读与写改/危险点命令全拒/PiOS 自身核心数据双禁/MCP 联动/标准模式回归用例并同步前端文案断言，全仓离线测试升至 670/670 全绿 |

## 成员页签任务上下文、历史执行记录与实时进展修复（2026-12-22）

| 位置 | 职责 |
|---|---|
| `apps/desktop/{stream,supervisor,orchestrator}.ts` | `stream.ts` 将工具轨迹缓存扩容至 1,200 条并升级为按角色保底 80 条淘汰策略（无人超额时回退全局 FIFO），防高频并发挤掉其他成员切回/刷新后的步骤记录；`supervisor.ts` 对心跳 `detail` 实施安全工具标识正则+脱敏清洗（≤ 120 字符），相同阶段且相同细节才在 1 秒内去抖，`duringTool` 与审批往返透传工具名并在退出后切回 `thinking` 清空 `detail`；`orchestrator.ts` 接入 `toolHeartbeat` 并透传工具名 |
| `apps/console/src/{api/{role-worklog,tool-trace-format,demo-mission-trees,demo-data}.ts,components/{RoleWorklogPanel,DepartmentAgentChat}.tsx,state/useCoordinationState.ts,styles/role-worklog.css,style.css}` | 新增纯函数聚合器 `role-worklog.ts` 与原生低噪工作日志面板 `RoleWorklogPanel.tsx`（含双主题与 `≤ 820px` 窄屏样式 `role-worklog.css`），按成员归属全部活跃/历史任务上下文（项目目标、派单与返工纠偏说明、验收/硬约束折叠、组长下属进度、持久化各轮执行产出/评审/异常/成品），融合心跳/流式/工具轨迹展示 `booting/thinking/tool/streaming/waiting_approval/draining/queued` 实时进展并彻底替换旧仅 `status === "running"` 的孤立提示；`useCoordinationState.ts` 导出按角色保底 100 条/总上限 600 条的 `mergeTraceList`；`tool-trace-format.ts` 补齐 27 项组长与专员内部工具中文名及 `formatToolDetailText`；`demo-mission-trees.ts` 补充组长排队纠偏与专员思考/工具心跳演示树 |
| `test/{role-activity-traces-and-heartbeat,console-role-worklog-and-live-progress}.test.ts` | 新增后端 5 项离线回归（角色轨迹防挤出、硬上限回退、工具续心跳与异常清零、同秒细节切换与安全过滤、审批往返保留工具名）与前端 7 项离线回归（组长 `queued` 上下文/纠偏/子任务/历史产出、专员 `thinking` 实时进展与 `ok/error` 步骤、流式输出与 `tool` 心跳中文翻译、刷新持久化还原与过往任务折叠、空闲空态、多角色 `mergeTraceList` 防挤出、工具标签与演示渲染），全仓离线测试升至 687/687 全绿 |

## 四合一顶层升级：前后台异步解耦、全供应商统一额度自省底座与全局苹果极简 UI 重构（2026-12-23）

| 位置 | 职责 |
|---|---|
| `apps/desktop/{brain-supplement,coordination-tools,orchestrator,brief,chat-tools,host,gateway}.ts`、`packages/company/src/{inbox,runs,services,outputs}.ts`、`scripts/stage-desktop.mjs` | 新增 `apps/desktop/brain-supplement.ts`（纳入桌面暂存白名单）与前台协调工具 `pi.brain.supplement`（默认 `append` 不打断后台大脑推演，仅 `redirect` 触发转向）；保证 `front` 与 `brain` 通道完全并发调度且后台积压不占前台最后执行槽；根治同通道插话向 `inbox_messages.content` 硬拼「补充上下文（上一条尚未回答）」污染源，改由 `replyToId` 与隐藏 `unansweredPrior` 结构化注入；修复主管监管轮变更状态期间并行子任务进入 `review` 时的 `yield` 竞态 |
| `packages/contracts/src/{runtime,commands,ipc}.ts`、`packages/runtime/src/{quota-cache,api-quota,cli-probe,cli-quota,cli-lifecycle,api-request,api-response,failover,settings,policy}.ts`、`apps/desktop/{commands,sidecar,host}.ts`、`apps/desktop/src-tauri/src/protocol.rs` | 新增 `packages/runtime/src/quota-cache.ts` 与 `packages/runtime/src/api-quota.ts`（均纳入桌面暂存白名单）；定义 CLI + API 共用 `UnifiedAccountQuota` 六态显式模型（`available/exhausted/probe_failed/unsupported/logged_out/unchecked` + `reason`/`source`/`tier`/`fetchedAt`/`groups`/`balance`）、`0600` 脱敏磁盘缓存重启恢复、受管多账号隔离批量探测（反重力/Codex/Claude Code 显式失败透出、OpenCode 诚实标 `unsupported`）、API 响应头限流采集与 DeepSeek 官方余额探针、同渠道健康切号与到期复探闭环及主台 `runtime.quota.refresh` 命令（Rust 侧 90s 独立超时） |
| `apps/desktop/{runtime-ops-tools,chat-tools,orchestrator,gateway,dispatch,host}.ts`、`packages/runtime/src/{policy,settings}.ts` | 新增 `apps/desktop/runtime-ops-tools.ts`（纳入桌面暂存白名单），面向总经理前台、大脑直聊与大脑 mission 执行态开放 `pi.runtime.status`、`pi.runtime.probe`、`pi.runtime.account_ops` 与 `pi.diagnostics.recent`（普通组长/专员不可见且调用硬拒绝）；全链路白名单投影与深层凭据脱敏、硬拒绝跨模型/跨渠道换模、标准模式受控审批并复核版本与运行态、完全权限下自动执行同渠道运维及非自动轮换显式人工首选晋升 |
| `docs/DESIGN_LANGUAGE.md`、`scripts/{css-motion-guard,check-static}.mjs` | 固化全局苹果极简 UI 设计语言权威文档（容器嵌套上限 ≤1、Surface/Hairline/字阶、状态与图标语义、L1/L2/L3 渐进披露标准、零重排 GPU 动效与反说明书清单）；新增 `scripts/css-motion-guard.mjs` 接入 `check-static.mjs`，静态拦截 `apps/console/src/**/*.css` 中布局重排动画属性并强校验 `docs/DESIGN_LANGUAGE.md` 存在性 |
| `apps/console/src/{App.tsx,style.css,api/{client,quota-format,demo-quota,demo-runtime,demo-transport,host-projection-chat,agent-chat-merge,artifact-showcase-format,workbench-tabs,types}.ts,state/useModelWorkbenchActions.ts,components/{UnifiedAccountQuotaList,ArtifactShowcaseBanner,FilesView,FilePreviewPane,OrcaInspector,OrganizationCockpitStrip,GlobalMissionsBoard,SupervisionStrip,OrcaSidebar,OrcaSidebarDepartments,ChatView,ChatComposer,ChatMissionProgressCard,RoleWorklogPanel,ChatCards,GrowthView,CliAccountQuotaBar,CliToolCard,ApiChannelsManager,SettingsModelsPanel}.tsx,styles/{tokens,showcase,views,tools-admin,pi-features,orca-shell,orca-inspector,cockpit,role-worklog,integration,learning,agent-workspace,supervision,team-provision,motion-and-trace,unified-quota}.css}` | 主对话彻底解绑大脑占坑（`activeChatRunId` 仅绑 `front` 通道、新增非阻塞后台大脑状态胶囊与侧栏大脑脉冲点）并净化历史拼接段；逐屏重构交付展台（单行元数据 + 默认折叠详情层含完整校验码复制、信息零删减、去说明书引导语 + 扁平文件列表）、右侧现场栏（四卡合二、去 0 值方盒/按钮墙/模板废话）、左侧栏去噪与多账号真汇总真刷新动效、主对话进度卡/成员页签/成长页收敛；新增 `quota-format.ts`、`demo-quota.ts`、`UnifiedAccountQuotaList.tsx` 与 `unified-quota.css` 落地 CLI + API 统一极简多账号额度视图 |
| `test/{front-brain-decoupling-and-supplement,unified-quota-and-failover,runtime-self-inspection-and-ops,check-static-css-guard,console-front-brain-decoupling,console-ui-minimal-cards,console-ui-design-system}.test.ts` | 新增 7 个离线回归测试文件共 41 项用例，全面覆盖前后台并发与补充、统一额度底座与同渠道切号、完全权限自省运维、CSS 零重排负向拦截、前端解耦/净化、全局 UI 去嵌套与统一多账号六态视图，全仓离线测试升至 731/731 全绿 |

## 项目执行自愈与组长自助推进底座（2026-12-23）

| 位置 | 职责 |
|---|---|
| `packages/company/src/head-control.ts`、`packages/company/src/{supervision,incidents,control,outputs,services}.ts` | 新增组长自助领域校验：限定项目/部门/角色运行、只读透视、实名软故障销账、子任务重试、待审撤回、单部门启停或局部重排、终审续跑；领域接线支持运行故障与队列状态修正、审计计数、合法等待及终审资格检查 |
| `packages/runtime/src/{spin-guard,session,policy,protocol,acp,claude-code,codex,direct,index}.ts` | 运行时五类黄牌与两类红牌、收尾检查 `beforeAccept` 和会话内有界催办；共用会话策略及协议穿透 ACP、Claude Code、Codex 与 Direct，保持渠道边界 |
| `apps/desktop/self-heal.ts`、`apps/desktop/{dispatch,gateway,worker-worktree,supervisor,orchestrator}.ts` | 新增分级自愈、阶梯退避与幽灵巡检；接入会话催办及合法等待修正，依赖验收/合入双门禁、`prepareForRun` 二次核验、安全快合与回滚引用；同尝试无冲突范围扩展及审计 |
| `apps/desktop/head-tools.ts`、`apps/desktop/{brief,chat-tools,executive-tools,host,tool-definitions}.ts`、`scripts/stage-desktop.mjs` | 新增并接线六项 `pi.team.*` 工具，任务内与直聊共用领域授权及 `projectId` 解析，保留前台/老板审批边界；暂存白名单登记 `head-control.ts`、`self-heal.ts`、`head-tools.ts` |
| `apps/console/src/api/self-heal-format.ts`、`apps/console/src/api/{tool-trace-format,chat-format,types,host-projection,host-projection-chat,client}.ts` | 新增自愈状态格式化与文案投影，接通客户侧状态、聊天摘要和工具轨迹标签；格式模块随控制台前端构建 |
| `apps/console/src/{components/{SupervisionStrip,ChatMissionProgressCard,GlobalMissionsBoard}.tsx,styles/orca-inspector.css}` | 监管条、聊天进度卡与全局项目板渐进披露自愈/阻塞状态与细节，保持轻展示及既有视觉层级 |
| `test/{company-head-control,runtime-spin-warning-and-nudge,self-heal-gate-and-scope,self-heal-orchestrator-e2e,self-heal-head-tools-e2e,console-self-heal-status}.test.ts` | 新增 6 个离线回归文件：领域作用域与审计、黄牌/红牌与精准收尾、双门禁/快合及范围扩权、调度自愈/巡检端到端、组长双入口端到端、前端状态与轨迹展示 |
| `test/{phase4-desktop-autoscope-and-efficiency,project-startup-recovery,supervisor-state-machine}.test.ts` | 适配既有范围、启动恢复和监督状态机回归，锁定本轮接线后的调度行为 |

## 12-23 换装回归 · 调度自愈、队列口径与取消恢复

| 位置 | 职责与边界 |
| --- | --- |
| `packages/company/src/superseded.ts`（新增）及 `packages/company/src/{head-control,services,views}.ts` | 账本内查询/事务收敛被替代的叶子任务，核对同母任务、派发轮次、验收覆盖、分支合入与 run 安全边界；保留近邻并行任务和取消审计，项目/部门读模型过滤已收敛任务。公司包不读取 Git 或调用宿主，由调用方传入未合入任务 ID |
| `packages/company/src/schema-v12.ts`（新增）及 `packages/company/src/{control,migrations,reviews,owner-supervision,services,supervision}.ts` | v12 追加迁移，仅替换终态保护触发器以容许可审计的恢复；v1–v11 保持不可变。领域层区分单项取消和整盘级联，按取消证据恢复同批任务（含 v11 旧记录），保留成品、评审和历史 run；副作用不明时拒绝恢复 |
| `apps/desktop/{dispatch,self-heal,orchestrator,supervisor}.ts` | 共用队列就绪判定，巡检发现 active 项目静默且无在途 run 时按安全边界重调度；调度/收尾识别过期项、未合入前置、硬工单与终审/熔断边界 |
| `apps/desktop/{commands,coordination-commands,executive-tools,gateway,host}.ts`、`packages/contracts/src/{commands,runtime,ipc,views}.ts` | 监管快照/进度复用派发就绪口径；执行 `cancel_task`、带显式确认的整盘 `cancel`、带代次的 `mission.restore`，编排恢复后唤醒；更新命令回复、确认错误和事件中的任务 ID 列表契约，不把任务 ID 当项目 ID |
| `scripts/stage-desktop.mjs` | 将 `packages/company/src/superseded.ts` 和 `schema-v12.ts` 纳入运行资源白名单；无新增运行期依赖 |
| `apps/console/src/{App.tsx,state/useConsoleApp.ts,components/{ActionDialogs,ChatView,ChatMissionProgressCard,GlobalMissionsBoard}.tsx}`、`apps/console/src/api/{client,types,ipc-errors,demo-actions,demo-transport}.ts` | 控制台确认整盘取消、绑定弹窗时的项目 ID/代次；取消态项目恢复入口、未知副作用守卫、结果反馈及刷新；离线 Demo 模拟同作用域与代次约束 |
| `apps/console/src/api/{host-projection,host-projection-chat,self-heal-format,supervision-format,role-worklog,work-tray-format}.ts`、`apps/console/src/components/{BackgroundWorkTray,DepartmentMissionBanner,OrcaSidebar,OrcaInspector,SupervisionStrip}.tsx` | 分开显示未结项与实际在途执行，过滤被替代/已取消任务并保留历史和恢复审计；前端只呈现状态，不决定任务可派发性 |
| `test/mission-self-heal-and-cancel-guard.test.ts`（新增） | 离线覆盖无项目级尝试的静默唤醒、F2a/F2b 替代与同波次防误杀、精准进度、取消防呆与 v11 兼容恢复审计 |
| `test/{console-phase4-sync-and-workbench,console-self-heal-status,console-takeover-workspace-and-motion,console-ui-minimal-cards}.test.ts` | 已有离线前端回归补齐 8/8 未结项、确认/恢复按钮与事件状态 |
| `test/{company-storage,learning-storage,permissions-full-access,storage,supervisor-state-machine,tools-storage}.test.ts`、`test/company-support.ts` | 既有迁移、状态机和权限/存储回归跟进 v12 基线及受控取消边界 |

## MiniSkydive Mac Phase 1–2 与 GitHub 开源发布就绪（2026-12-23 / 2026-12-26）

| 位置 | 职责与边界 |
| --- | --- |
| `packages/contracts/src/host-execution.ts`、`packages/contracts/src/index.ts` | 跨平台 `HostWitnessSnapshot` / `HostWitness` / `HostExecutionBackend` / `HostInputLease` / `HostAuditRecord` 共享契约与 12 类护栏拒因枚举（camelCase / snake_case 与 Rust 对齐） |
| `packages/platform/src/{host-witness,miniskydive-install,miniskydive-dmg,miniskydive-mcp,cua-focus,index}.ts`、`packages/platform/src/miniskydive-releases.json` | 见证工厂与旧前景 fail-closed 回落；Phase 2（`39594f6`，路线 C，零修改上游）将 `MiG-NJU/MiniSkydive`（Apache-2.0）钉版升级至 `v0.2.0`（`9cd2a19eb423d320017a5c50df64576580139c64`），新增 `miniskydive-dmg.ts`（DMG 整包 SHA-256 校验、只读挂载、固定子树提取、拒符号链接/越界/特殊文件与全树指纹复验）；`miniSkydiveRelease()` 仅对 `darwin-arm64` 返回真实 DMG asset，`darwin-x64`（`awaiting_verified_binary`）与 Windows（`preview`）继续 fail-closed；stdio MCP 传 `-m skydive_agent.mcp_server` 与 `PYTHONDONTWRITEBYTECODE=1`（默认仍未接通生产应用入口） |
| `packages/tools/src/{host-backend,host-guardrail,miniskydive-adapter,host-cua,cua-host,index}.ts` | 进程全局单操作者租约与外置安全护栏、多后端适配与 Windows fail-closed 预览槽位、受控 MiniSkydive 4 工具白名单适配（硬拒 `computer_delegate`、任意 `save_path` 与非 `http(s)` URL）；`packages/tools/src/` 零 macOS 专属 API 硬编码 |
| `apps/desktop/src-tauri/src/{host_witness,macos_witness,win32_witness,main}.rs` | 零新增 Cargo 依赖的跨平台 `host_witness_snapshot` 探针：macOS 毫秒级锁屏/安全输入/AX 密码框/窗口焦点代次/人工键鼠空闲采样与 Windows 槽位（默认 fail-closed）；Phase 2（`908c622`）在 `host_witness.rs` 新增 `#[ignore]` 真机诊断 `real_machine_guardrail_probe_evidence` 留存 Carbon Secure Event Input 与 Quartz 空闲/阈值真机证据 |
| `LICENSE`、`NOTICE`、`README.md`、`CONTRIBUTING.md`、`SECURITY.md`、`.github/{ISSUE_TEMPLATE/*,PULL_REQUEST_TEMPLATE.md}`、`docs/{MINISKYDIVE_UPGRADE_SOP,MINISKYDIVE_PHASE2_REAL_MACHINE_REPORT,SUPERVISOR_HANDOFF,THIRD_PARTY_AND_PROVENANCE}.md` | Apache-2.0 许可与完整三方署名（Phase 2 同步 `v0.2.0`/`9cd2a19e` 与 `darwin-arm64` DMG 摘要）、对外 README、社区模板、MiniSkydive 路线 A/B/C 比选与 6 步跟升 SOP、A5 真机护栏验收报告（诚实标注 OS 锁屏/GUI `AXSecureTextField`/生产 MCP 真人打断未验证）、本机路径脱敏与三方来源边界补录 |
| `.github/workflows/ci.yml`、`scripts/check-secrets.mjs`、`docs/OPEN_SOURCE_AUDIT_REPORT.md`、`test/check-secrets.test.ts` | GitHub Actions 门禁（`secrets-audit` + `macos-gate` + 非阻塞 `windows-preview`，全固定 SHA）、零依赖密钥与个人路径扫描器（精确行 SHA-256 指纹白名单，禁宽免文档）、全历史 152 提交安全体检报告 |
| `scripts/{stage-desktop,check-static}.mjs`、`test/{host-guardrail,miniskydive-install,miniskydive-adapter,learning-gates,tools-gates}.test.ts` | 单点总装登记 Phase 1 8 项与 Phase 2 `packages/platform/src/miniskydive-dmg.ts` 运行资源；静态门禁必检 `LICENSE`/`NOTICE`、`packages/tools/src/` macOS API 禁令与密钥扫描；补齐路线 C DMG 安装/校验、受控 MCP 与跨平台护栏离线回归（`main@39594f6` 全仓 Node `1151/1151` + Rust `52/52`） |

## 额度探测、渠道自愈、设置与界面降噪（2026-12-24）

| 位置 | 职责与边界 |
|---|---|
| `packages/company/src/{incidents,approvals,services}.ts`、`apps/console/src/{api/{ipc-error-reasons,supervision-history,demo-owner-supervision}.ts,components/ClosedCardsHistoryDisclosure.tsx}`、`test/{stale-card-reconciliation,console-stale-cards-and-retry-errors}.test.ts` | 老板待处理卡片自动退场：以终态或审批绑定证据关闭过期卡（保留含未核查外部操作的异常工单与原批准备注），独立提交历史修复；前端安全透传拒绝原因并在「现场」可折叠历史区展示关闭原因与时间，补齐离线回归。 |
| `packages/runtime/src/{cli-probe,cli-process,cli-lifecycle,index}.ts`、`apps/desktop/host.ts` | 反重力探测默认总超时 `35s`、`usage --json` 单步 `20s`（支持测试注入短超时）、批量刷新 `90s`；批量额度刷新改为 `quotaOnly` 并发直查 `login --status` + `usage --json`（保留模型目录与 `tier`，不拉起 `models`/`acp`）；受限 8 KiB stderr 分类器精准透出账号资格受限固定文案 |
| `packages/runtime/src/{failover,acp}.ts` | `parseResetDurationMs` 限幅解析相对冷却时长；`classifyInlineCliError` 与 `acp.ts` 首包横幅缓冲拦截 Antigravity 1.6.x 伪装成 `end_turn` 文本的 429/限额/资格受限/5xx 横幅，未外泄文本即触发冷却并无缝顺位切到同渠道同模型健康号 |
| `apps/desktop/{dispatch,self-heal,orchestrator}.ts`、`packages/company/src/{incidents,runs}.ts` | 单账号瞬时故障可取消阶梯退避重试、确定性错绝不误重试；`self-heal` 统一接住 L0 瞬时故障与 L1 软故障；同目标同原因未关闭技术异常原地合并计 `occurrences` 并在恢复后自动关闭；终审未确认异常门禁；仅全渠道耗尽（`allAccountsExhausted: true`）或硬阻塞才升级老板 |
| `apps/console/src/api/{self-heal-format,host-projection-chat,supervision-format}.ts` | `run.self_heal_exhausted` 按 `payload.escalateTo` 分流杜绝非老板误报「需老板拍板」；恢复事件与权威无老板异常自动清理过期红标；展示合并异常的累计次数 `occurrences` |
| `test/{antigravity-failover-and-self-heal,console-self-heal-status,unified-quota-and-failover,self-heal-gate-and-scope,self-heal-orchestrator-e2e,supervision-switch-and-dept-workspace}.test.ts` | 覆盖 `quotaOnly` 并发刷新、资格受限脱敏、4 类文本态横幅拦截切号与交付、退避重试/上限/取消/非渠道拒重试、工单合并去重与前端红标分流清除的离线回归 |
| `packages/runtime/src/{guard,index,session}.ts`、`packages/pi-adapter/src/session-runner.ts`、`apps/desktop/{chat-tools,supervisor}.ts`、`apps/console/src/api/{chat-format,ipc-errors,supervision-format}.ts`、`test/console-chat-error-mapping.test.ts` | `3aa96199` → `d245bb8`：`runtimeToolFeedback` 处理可恢复的工具与渠道引用错误、路由入场失败分类中文提示并保留 `probeTimeouts`/累计次数。 |
| **「设置 › 账号与额度」去重、独立待确认清单与默认折叠（2026-12-24，`4a4477f`/`167780f`/`efd77f5`）** | `SettingsModelsPanel`/`UnifiedAccountQuotaList`/`CliToolsSection`/`OwnerPendingPanel`/`ControlledStepList`/`ToolTraceBlock` 等：顶部 `scope="api-only"` 与 CLI 卡片额度去重、5 类老板待办汇聚与点击脉冲聚焦、过滤终态过期异常及 5 处执行步骤默认折叠。 |

## 聊天附件统一 50 个 / 50 MB：视频、图片、各类普通文件与超限自动转换（2026-12-24）

| 位置 | 职责与边界 |
|---|---|
| `packages/contracts/src/attachments.ts`、`packages/contracts/src/{index,tools-admin}.ts`、`packages/company/src/inbox.ts` | 数量与单件大小唯一来源，定义分类、转换回执、分块与抽帧契约；收件校验只读副本引用、顺序和大小。 |
| `packages/platform/src/{attachment-transform,import-upload,video-frames,tool-files,business}.ts`、`packages/platform/src/{preview,index}.ts` | 顺序分块、完整性校验、只读预览与清理；图片重编码、视频转码、ZIP 压缩或合包。macOS 转换可调用本机 sips / FFmpeg，抽帧可用本机 FFmpeg；不随包引入二进制，失败不丢原件。 |
| `apps/desktop/{commands,brief,orchestrator}.ts`、`apps/desktop/src-tauri/src/business.rs`、`scripts/stage-desktop.mjs` | 已认证导入与分块回读、按命令限制传输体积；视觉模型共享图片与关键帧预算，抽帧失败不阻断发送；显式暂存契约和三个平台模块。 |
| `apps/console/src/api/attachment-media.ts`、同目录 `{types,chat-format,tools-admin-format,agent-chat-merge,host-projection-chat,host-tools-admin,ipc-errors,demo-actions,demo-tools-admin,demo-transport}.ts` | 上传前缩图、渐进读取、并发去重与缓存回收；主对话、直聊和历史保留引用，兼容仅有文件名的旧记录；演示传输与中文提示。 |
| `apps/console/src/App.tsx`、`apps/console/src/state/{usePhase3Actions,useToolsAdminActions}.ts`、`apps/console/src/components/{ChatMediaContext,ChatAttachmentGallery,ChatMediaLightbox,ChatImageBar,ChatImportPicker,FilePreviewPane,FilesView,ChatMessageQuote,ChatView,ChatComposer,DepartmentAgentChat,DepartmentAgentComposer}.tsx`、`apps/console/src/style.css`、`apps/console/src/styles/attachments.css` | 选择与发送、合包反馈、引用和文件库，画廊先展示 9 张，可展开 50 张、看大图和播放视频。 |
| `test/{attachments-limits-and-transform,console-attachment-transport,console-attachment-ui,video-preview-and-frames,step1-worktree-and-composer,tools-admin-and-imports}.test.ts`、`business.rs` 内联测试 | 49/50/51 件、单件上限 ±1 字节、混合文件、ZIP 可还原、分块校验、历史画廊、真实视频与失败降级、桥接请求边界。 |

## 多智能体调度治本、单组直交与底座韧性升级（2026-12-24）

| 位置 | 职责与边界 |
|---|---|
| `packages/contracts/src/views.ts`、`apps/desktop/{repo-queue,mission-patrol,brief-policies}.ts`、`scripts/stage-desktop.mjs` | 新增 `MissionQueueEntry` 与 `ConsoleSnapshot.missionQueue`；`repo-queue.ts` 基于原子 `run/repo-queue.json` 实现同 Git 仓 FIFO 排队、暂停/取消恢复自动入队（`prepareResume` / `assertQueuedCanResume`，防老板阻塞与未核实副作用绕过）与完成/取消自动接力（隔离目录与 `.gitignore` 目录不入队）；`mission-patrol.ts` 零成本纯代码体检（组长优先接管、仅组长耗尽/熔断才受限唤醒大脑、长耗时专员温和提醒）；`brief-policies.ts` 固化一项目一新组与开局按项目类型定制验真规则。 |
| `packages/company/src/{incidents,runs,head-control,reviews,outputs,views,services}.ts`、`apps/desktop/{dispatch,self-heal,supervisor,orchestrator,gateway,tool-definitions,head-tools,worker-worktree,commands,host,executive-tools,coordination-tools}.ts` | `pendingIncidentIds` 在上级 run 失败/取消后自动重投；软故障不提前抢走组长子工单、`ready()` 补齐组长自愈续跑边；`context_too_long` 不锁全项目且干净续跑 1 次后交组长；看门狗 `drainMaxMs=20s` 强制收口防卡死；单组项目 `task.report({result,completeMission:true})` 原子直交结项；`inspectWorktreeWip` 只读透视半成品脏文件。 |
| `packages/runtime/src/{cli-child,mcp,cli-egress,acp,session}.ts`、`apps/console/src/{api/{client,self-heal-format,host-projection-chat,owner-summary}.ts,state/useConsoleApp.ts,components/{GlobalMissionsBoard,DepartmentMissionBanner}.tsx}` | 孙进程占管子退出/取消 `< 1s` 清理整进程组、桥接与代理有界 `2s` 收尾、异常清除旧 CLI 会话、反重力 75%/90% 上下文水位预警；主台区分「排队 #N」与人工暂停、`resumeAll` 跳过已在同仓队内项、单项目/取消恢复与全部恢复按最新队列快照提示顺位接力，并展示接管/纠偏/接力进展。 |
| `test/{orchestration-takeover-and-queue,runtime-resilience-and-direct-delivery,console-queue-and-patrol}.test.ts`、`test/runtime-resilience-transport-cases.ts` | 离线覆盖状态机不死锁、通知重投、零成本巡检分级、强制 `drain`、同仓 FIFO 排队（含暂停/取消恢复入队、老板工单与未核实副作用守卫）与重启接力、子进程占管子收口、上下文预警、单组直交与多组拦截、半成品透视及前端排队/恢复提示回归。 |

## 第一波大升级：记忆自驱合流、侧栏降噪与右侧多功能多标签工作台（2026-12-25）
| 位置 | 职责与边界 |
|---|---|
| `packages/company/src/memory-merge.ts`（新增）、同目录 `{memory,department-memory,memory-query,trials,services}.ts` | 中英文语义相似度去重合并、冲突规矩以新覆旧、同组存量合并与墓碑/安全闸门保护；`learningBrief` 按层有界注入（≤24 约定 + ≤6 经验、单条 ≤600 字）并导出 `companyBriefRecallKeys` 供召回去重。 |
| `apps/desktop/auto-distill.ts`（新增）、同目录 `{auto-memory,brief,context-memory,orchestrator}.ts`、`scripts/stage-desktop.mjs` | 基于真实退回/核实/≥2 次独立非程序缺陷诊断摩擦的静默自驱沉淀（5 分钟冷却、严拒软件提案与程序缺陷自动生效、公司软上限 24 条），任务与对话按需召回排除已入系统简报的重复键；新模块登记进桌面暂存。 |
| `apps/console/src/api/{stage-tabs,workbench-tab-state,learning-scopes,service-address,verification-badge}.ts`（新增）、`state/useOrcaWorkbenchLayout.ts`、`App.tsx` | 右侧多功能多标签工作台状态机（多动态标签开闭、画板切图、随视口/侧栏实时钳位拖宽与宽幅展开、宽页自动收起与回对话恢复）及前端主包瘦身拆分（主包降至 `478.01 kB`）。 |
| `apps/console/src/components/{OrcaStageBar,StageSceneTab,StageDocumentTab,StageMediaTab,StageBrowserTab,StageDesktopTab,StageFilesList}.tsx`、`OrcaInspector.tsx`、`OrcaSidebar.tsx`、`OrcaTopBar.tsx`、`ChatAttachmentGallery.tsx`、`ChatMediaContext.tsx`、`styles/{orca-stage,orca-shell,orca-inspector}.css` | 彻底删除 `OrcaSplitDiffPane`；左侧栏降噪隐藏暂停/历史 0s 僵尸行、活跃项目上限 3 条；右侧独立多标签工作台承接现场、文档对比+直发修改意见、视频播放、图片画板、实时浏览器与助理电脑，新开标签自动滚入可视区，`@container` 容器查询保障宽幅展开与窄屏下输入栏零重叠。 |
| `apps/console/src/components/{GrowthView,GrowthEvolutionColumn,MemoryGlobalSection,MemorySharedSection,SettingsMemoryPanel}.tsx`、`styles/learning.css` | 彻底删除 `GrowthProposeCard`/`GrowthRulesColumn`；「记忆与成长」合一为 4 分段中心（自动识别后端静默沉淀 `verified` 经验与来源筛选）；设置「记忆与数据」去重仅留引擎、三层开关与归口入口。 |
| `test/{memory-auto-merge-and-distill,console-wave1-stage-and-memory-hub,phase3-memory-browser-mcp}.test.ts` 及 6 份适配的 `test/console-*.test.ts` | 离线覆盖语义合并/覆盖/墓碑/自驱沉淀/有界去重召回（新增 9 项）、侧栏降噪/多标签工作台/窄桌面钳位/容器查询/记忆成长合一与死代码清零守卫（新增 5 项）及 Phase 3 任务期召回不重复注入断言对齐。 |

## 第二波大升级：助理主动推送 DIY 工作台与回环安全沙箱（2026-12-25）
| 位置 | 职责与边界 |
|---|---|
| `packages/contracts/src/stage-cards.ts`（新增）、同目录 `{index,runtime}.ts`、`packages/runtime/src/policy.ts`、`packages/company/src/tools.ts` | 定义 4 类工作台视图契约（`comparison`/`chart`/`interactive`/`prototype`）、`stage.cards.{list,remove}`、`stage.card.sandbox` 命令与 `stage.card` 实时流帧；向全角色放行 `pi.stage.present` 并严拒主台命令入模型工具目录。 |
| `apps/desktop/{stage-cards,stage-sandbox}.ts`（新增）、同目录 `{stream,orchestrator,chat-tools,gateway,tool-definitions,tool-dispatch,commands,host,brief-policies}.ts`、`scripts/stage-desktop.mjs` | 严格结构化校验、离线原型外链/网络/宿主 API 扫描、原子落盘 `run/stage-cards.json`（临时问答仅内存不落盘）；独立回环 `127.0.0.1` 256-bit 票据安全沙箱（强 CSP `default-src 'none'; connect-src 'none'; sandbox allow-scripts`、双主题变量、受控 `piosStage` 桥接与对称关停）；新增模块登记暂存。 |
| `apps/console/src/api/{stage-cards-client,stage-card-formula,demo-stage-cards,stage-tabs,types,client,demo-transport}.ts`、`state/{useStageCards,useHostLiveSync,useConsoleApp,useOrcaWorkbenchLayout}.ts`、`components/{StageCustomCardTab,StageComparisonView,StageChartView,StageChartSvg,StageInteractiveView,StagePrototypeView,StageFilesList,OrcaInspector}.tsx`、`App.tsx`、`styles/orca-stage-cards.css`、`test/{stage-cards-and-sandbox,console-wave2-stage-cards,runtime-self-inspection-and-ops}.test.ts` | 懒加载 4 类 DIY 渲染器（`35.27 kB`，主包 `482.23 kB`）：可排序稳定分组对比表与 Markdown 复制、零依赖纯 SVG 柱/折/环/指标图与数据表切换、纯递归下降无 `eval` 实时推演交互卡、`sandbox="allow-scripts"` 原型预览（深浅同步/视口源码切换/草稿回填确认）；覆盖 11 项前后端离线回归测试。 |

## 底座治本、双行工作台标签栏与仿 DSH 高命中提示缓存（2026-12-25）
| 位置 | 职责与边界 |
|---|---|
| `apps/desktop/{standing-guard,prompt-layout}.ts`（新增）、同目录 `{brief,brief-policies,coordination-tools,gateway,orchestrator,dispatch,host,commands}.ts`、`scripts/stage-desktop.mjs` | 常设组目录识别与 `StandingWorkspaceConflict` 硬拦截（拒绝为常设目录新建临时组、允许 `reuse` 复用原组，拦截 `new_domain` 不扣配额）、禁运行中侧车自退出/自换装、修复 `chatLane === undefined` 下 `pi.diagnosis.record` 误露给前台；`system` 纯静态与可变基线指纹拆分；新模块登记暂存。 |
| `packages/runtime/src/dialog-cache.ts`（新增）、`packages/pi-adapter/src/dialog-prefix.ts`（新增）、`packages/runtime/src/{api-request,api-response,protocol,session,spin-guard,index}.ts`、`packages/pi-adapter/src/{session-store,stream-bridge,session-runner}.ts` | 仅针对互动直聊的跨轮只增 `DirectDialogCache`（LRU 32、160 KiB 换窗、账本 `accept` 后提交、仅指纹变更在尾部追加 `[上下文更新]`）、规范排序 `tools`、128 KiB 折叠检查点且保护已缓存前缀、冷启动 `historyTurns` 多轮回放、解析 DeepSeek `prompt_cache_hit_tokens`；`spin-guard` 区分真探索读与重复空转不再误杀。 |
| `apps/console/src/api/stage-tabs.ts`、`apps/console/src/components/{OrcaStageBar,OrcaInspector}.tsx`、`apps/console/src/state/useOrcaWorkbenchLayout.ts`、`apps/console/src/styles/orca-stage.css`、`test/{routing-guard-and-dsh-cache,console-wave1-stage-and-memory-hub}.test.ts` 及 15 份适配回归 | 右侧工作台标签栏升级为固定常驻行（40px）+ 按需动态视图横滚行（无动态标签自动收起 41px，有动态标签 77px），移除旧右栏控制按钮与激活白底线（主包 `481.89 kB`）；补齐 6 项真实本地 HTTP 字节前缀与路由/防空转回归及 15 份存量测试对齐。 |
## 完整 Hindsight 1.3.0、可逆记忆清理与派司全套自管权限（2026-12-25）
| 位置 | 职责与边界 |
|---|---|
| `packages/contracts/src/learning.ts`、`packages/company/src/{department-memory,learning-ledger,memory-query,memory,organization,services,tools}.ts`、`packages/learning/src/{hindsight-adapter,semantic,index}.ts`、`packages/platform/src/{hindsight-daemon,hindsight-http}.ts`、`apps/desktop/src-tauri/src/business.rs` | 零 SQLite 迁移接入 Hindsight 1.3.0 小组独立分库、自动整理与观察结论/反思（`observations`/`auto_consolidation` 显式开启、停用同步删文档、归档同步删库、删除挂起期零采用、`memory.hindsight.consolidate` 45s 反思/整理路由）；新增 `memory.department.toggle` 软停用/恢复与 `includeDisabled`；`setAllowedModels` 支持在岗派司直聊调整模型池并保活当前路由。 |
| `apps/desktop/{memory-tools,hindsight,learning,context-memory,org-manage-tools,self-manage-tools}.ts`、`apps/desktop/{brief-policies,brief,chat-tools,commands,gateway,host,tool-trace}.ts`、`packages/runtime/src/{policy,index}.ts`、`scripts/stage-desktop.mjs` | 新增 `pi.memory_forget`（默认软停用可恢复、`permanent:true` 永久墓碑、先查 ID 再删、停用联动清 DSH 热缓存）与 `pi.memory_reflect`（优先 Hindsight 反思、离线降级本地）；新增仅限派司非临时直聊的 `pi.org.manage`/`pi.routine.manage`/`pi.app.manage`（完全权限零弹窗、标准模式走审批卡，覆盖小组/成员/模型池/路由/定时/工作目录/工具策略/助理电脑/技能模板/可接入新 stdio MCP 且禁重绑带凭据启动器/Hindsight/话题/复盘草案，严守禁自提权、禁传明文凭据、后台禁私自换模红线）；新模块登记桌面暂存。 |
| `apps/console/src/{App.tsx,api/{demo-hindsight,demo-learning,demo-transport,hindsight-format,host-hindsight,host-learning,pending-inbox-format,tool-trace-format,types}.ts,components/{ChatApprovalInline,DepartmentMemoryCard,GrowthView,SettingsHindsightCard,SettingsMemoryPanel,SettingsWorkbench}.tsx,state/{useHindsightActions,useLearningActions}.ts,styles/learning.css}`、`test/{hindsight-full-and-memory-forget,executive-self-manage-tools,console-memory-toggle-hindsight-and-tools,learning-hindsight,console-settings-cards}.test.ts` | 前端「记忆与成长 › 各小组记忆」支持展示停用条目并一键恢复/停用；「设置 › 记忆与数据」Hindsight 卡更新简介并新增「立即整理记忆」按钮；补齐 6 项新工具中文轨迹/审批/待办标签（主包 `482.79 kB`）；新增 13 项前后端离线回归，全仓 `1002/1002` + Rust `52/52` + 无头 Chrome 4 场景通过。 |
| `packages/contracts/src/learning.ts`、`packages/learning/src/{sanitize,index}.ts`、`packages/company/src/{memory,department-memory,memory-query,trials}.ts`、`apps/desktop/{memory-tools,auto-memory,auto-distill,learning,hindsight}.ts`、`test/{memory-safety-tiers,live-delivery-memory}.test.ts` | 记忆安全过滤两级分层收口（2026-12-25，零迁移/零新依赖）：普通公司与小组记忆读写/合并/召回/本地 Hindsight 索引与查询切至 `standard`（`safeMemory`，放行中文引号/斜杠/反引号/标准日期，保留并加固密钥/凭据词/注入/系统标签/控制字符/跨字段拼接拦截），私密晋升/演化提案/远程 Hindsight 出机写入与查询继续严守 `strict`（`publishable`）；新增 7 项全链路正反回归，全仓 `1009/1009` + Rust `52/52` + Clippy 0 警告。 |
| `packages/contracts/src/organization.ts`、`packages/company/src/{schema-v13,department-purge,migrations,views,services}.ts`、`apps/desktop/{archived-department-purge,mission-workspaces,host}.ts`、`apps/console/src/{App.tsx,api/{context-menu,demo-tools-admin,settings-search}.ts,components/{OrcaSidebar,OrcaSidebarDepartments,SettingsArchivedDeptsCard,SettingsMemoryPanel,SettingsWorkbench,DepartmentManageDialogs,DepartmentsView}.tsx,state/useWorkbenchContextMenu.ts,styles/context-menu.css}`、`scripts/stage-desktop.mjs`、`test/{archived-department-purge,console-archived-departments,console-context-menu-and-org-crud,console-wave1-stage-and-memory-hub,company-storage,learning-storage,permissions-full-access,storage,tools-storage}.test.ts` | 已归档小组超 60 天自动清理与设置归口（2026-12-25，SQLite v13 不可变 `department_purges` 墓碑表，v1–v12 不动）：满 60 天保留、超 60 天原子写墓碑+清活记忆+发 `department.purged`，宿主非阻塞 `.unref()` 观察器清理工作区索引（不删项目文件）；前端移除左侧栏折叠区，在「设置 › 记忆与数据」落位单层 `SettingsArchivedDeptsCard` 展示倒计时与只读历史（登记暂存，Node `1020/1020`）。 |
| `apps/console/src/{App.tsx,style.css,components/{StagePanel,StageFilesRows,OrcaInspector,OrcaSidebar,OrcaTopBar,StageSceneTab,StageFilesList,StageBrowserTab,StageDesktopTab,OrcaInspectorConfigTab,OwnerPendingPanel,StageDocumentTab,StageMediaTab,StageCustomCardTab}.tsx,styles/{stage-panel,tokens,orca-stage,orca-inspector,orca-shell,orca-stage-cards,orca-pending}.css}`、`docs/UI_THREE_COLUMN_UNIFICATION.md`、`test/{console-unified-three-column-stage,console-phase4-git-and-dept-memory}.test.ts` | 左中右三栏统一框架（2026-12-25，零新依赖）：新增 `StagePanel`/`StageEmptyState`/`StageFilesRows` 收口全部 11 类右栏标签与纯净 `.orca-insp-viewport`、升级独立「文件」面板含筛选/搜索/拖放导入与 `WorktreeGitPanel`、补齐 Token 与纯 GPU 动效并保活 AC5 两行标签栏（主包 `481.65 kB`，全仓 `1024/1024`）。 |
| `apps/console/src/{state/{optimistic-chat,useOptimisticChat,useDirectChatOptimistic,run-control-toast,run-control-feedback}.ts,api/{client-optimistic,agent-chat-merge,host-pi-extras,demo-pi-extras,pi-extras-types,ipc-error-reasons,ipc-errors}.ts,components/ChatMessageList.tsx,styles/optimistic-send.css}`（新增/升级）、同目录 `{App.tsx,style.css,api/{types,client,host-projection-chat}.ts,state/{useConsoleApp,usePhase3Actions,usePiSessionActions}.ts,components/{ChatView,ChatComposer,ChatMessageQuote,ChatImageBar,DepartmentAgentChat,DepartmentAgentComposer,DepartmentDirectChat,DepartmentsView}.tsx}`、`test/{console-optimistic-send,console-run-control}.test.ts`（新增） | 消息发送与插话/排队全通道乐观回显、诚实提示与失败回滚（2026-12-26，`05b3ffa` + `5734b14` + `7b87e772`，纯前端零新依赖）：主聊/大脑/部门直聊同 tick 清空与乐观上屏、按真实 `RunControlAction` 给大白话提示与直连/CLI 通道提示条、`inTurnReceipts` 前台与直聊不倒挂对齐（保留 `brain-supplement-*` 静默隐藏）、失败完整草稿/图片/附件回填与 `clientId` 幂等防重发，保留 `>50` 附件/IME/斜杠/引用（主包 `499.79 kB`）。 |
| `packages/contracts/src/context-budget.ts`（新增）、`packages/runtime/src/context-budget.ts`（新增）、`packages/pi-adapter/src/compaction-bridge.ts`（新增）、`apps/desktop/context-handoff.ts`（新增）、`packages/{contracts,runtime,company,pi-adapter}/src/*`、`apps/desktop/{tool-definitions,gateway,brief,dispatch,self-heal,supervisor,orchestrator}.ts`、`scripts/stage-desktop.mjs`、`test/{context-budget,direct-compaction,context-handoff}.test.ts`（新增） | 统一上下文预算、直连 Pi SDK Compaction 与阈值前交棒/受控续跑闭环（2026-12-26，`08bc67e` + `ebdcde1` + `24f0406`，零迁移、零新依赖）：通道/模型窗口与单次 usage/字节增量水位 SSOT（`safe`/`warning`/`critical`）、全通道预算追踪与溢出归一化、直连非 `oneShot` 接回 SDK 压缩与单次有界 overflow 重试、`Disposition: handoff`（`MAX_HANDOFFS_PER_REV = 8`）与 `task.handoff` 自动提交分支+草稿交接单、`brief` 受控续跑零旧对话重放、`supervisor`/`self-heal` 脱敏诊断；新增 4 模块登记暂存，新增 31 项回归。 |
| `packages/company/src/completion-receipt.ts`（新增）、同目录 `{reviews,inbox,services}.ts`、`apps/desktop/{mission-delivery-facts,mission-completion-receipt}.ts`（新增）、同目录 `{gateway,orchestrator,brief,brief-policies,auto-memory,context-memory}.ts`、`apps/console/src/{api/{host-projection-chat,agent-chat-merge,types}.ts,components/{ChatCards,ChatMessageList}.tsx,styles/phase2.css}`、`apps/console/vite.config.ts`（新增）、`scripts/stage-desktop.mjs`、`test/{mission-completion-receipt,console-mission-completion-receipt,runtime-resilience-and-direct-delivery,runtime-support,tools-admin-and-imports}.test.ts` | 项目结项自动回执、确定性交付核验与前端底部回执卡（2026-12-26，`26a828e7` + `70884c36`，零 SQLite 迁移、零新依赖）：`mission.completed` 附事务性 `receiptPending: true` Outbox 标记；受信任内部意图 `mission_receipt`（`mission-receipt-<missionId>` 全局唯一防伪造、严守 `completed` 与非 `ephemeral`、免切话题投递至源 `segmentId` 前台泳道并排队叫醒前台）；离线防符号链接与过滤驱动加固的 Git/离线包新鲜度与缺失项核验（同仓 `released()` 前抓快照，异常隔离不阻断接力）+ `gateway.ts` 立项硬约束单次防忘门禁提醒；前端单层 L1 `.completion-receipt-card` 固定落底、前台失败保留回执不转红错泡、同话题历史楼层去重、`vite.config.ts` 拆分 `react-vendor` 将主包压降至 `282.07 kB`；3 项后端模块登记桌面暂存，新增 15 项回归（全仓 Node `1107/1107` + Rust `52/52`）。 |
| `packages/runtime/src/fast-overrides.ts`（新增）、`packages/contracts/src/runtime.ts`、`packages/runtime/src/{catalog,discovery,settings,cli-lifecycle,codex,cli-child,transport,api-response,index}.ts`、`apps/console/src/components/{ApiModelCapabilitiesPanel,CliModelsGrid}.tsx`（新增）、同目录 `{ApiChannelComposer,ApiChannelEditor,ApiChannelsManager,ChatCards,CliToolCard,ModelPickerPopover}.tsx`、`apps/console/src/api/{catalog,channel-edit,chat-format,model-presets}.ts`、`apps/console/src/styles/{channel-edit,cli-tools,integration,orca-picker}.css`、`scripts/stage-desktop.mjs`、`test/{runtime-fast-overrides,console-fast-declaration,console-api-thinking-levels,console-chat-error-mapping}.test.ts` | 响应加速声明、参数下发与如实回执机制修复（2026-12-26，`aba8d89` + `528926b`，零迁移/零新依赖）：新增 `fast-overrides.ts`（协议白名单 `openai`/`openai-compatible`/`openai-responses`/`codex`、`ChannelDefinition.fastOverrides` 校验、目录覆写与 Codex `resolveCodexPutModels` 及 400/422/RPC 拒收识别，登记桌面暂存）；`discovery.ts` 不再将空/缺失 `service_tiers` 判死，`settings.ts` 保持 `account.catalog` 存原始清单并动态投影（多账号切号/撤销零残留、恢复原生能力）；兼容接口真实传 `service_tier: "priority"`、Codex 真实传 `serviceTierForTurn: "priority"` 并如实回执 `requested`/`dispatched`/`observed`；前端新增 `ApiModelCapabilitiesPanel` 与 `CliModelsGrid` 提供逐模型「⚡ 支持加速」声明与搜索过滤，非支持模型继续禁用并给出可读原因与去设置引导（主包 `282.62 kB`，Node `1117/1117` + Rust `52/52` + Chrome 双主题全绿）。 |
| `docs/CODE_MAP.md`（新增）、`AGENTS.md`、`apps/desktop/{prompt-layout,orchestrator,brief,brief-policies,tool-definitions}.ts`、`packages/runtime/src/{cli-session-pool,session}.ts`、`apps/console/src/{api/{completion-receipt-format,work-tray-format}.ts,components/{ActiveWorkSummaryBar,ChatCards,ChatMessageList,ChatView,DepartmentMissionBanner}.tsx,styles/{active-work-summary,agent-workspace,phase2}.css}`（新增 3 项前端模块）、`test/{same-role-parallel-and-cache-key,console-top-summary-and-compact-receipt}.test.ts`（新增）及 6 份存量回归 | 任务卡片压屏治理、同岗并行与编制收敛、仓内代码地图（2026-12-26，`1fd8643` + `059e1bf`，零迁移/零新依赖）：前端新增 `ActiveWorkSummaryBar`、`completion-receipt-format.ts` 与 `active-work-summary.css`，主对话与小组顶部收敛为单行活跃摘要（无活跃 `0px` 自动消失，忙态单行 `37px` 可展开），消息流移除重复大号项目状态卡并压实四要素紧凑结项回执（原文默认折叠），历史与操控归右侧现场；后端分离 `cliProjectThreadKey`（任务级隔离防同岗并发互踢）与 `directProjectThreadKey`（剥离 `taskId` 共享同岗前缀缓存），`cli-session-pool.ts` 按账本 `target` 隔离并发租约，`session.ts` 保持直连冷启动前缀键，`brief.ts` 补齐组长续跑 `team`/`projectWorkspaceDir`/`gitWorktrees`；停聘收敛临时专员并落盘常设编制规则，新增 `docs/CODE_MAP.md` 固化组长维护与专员先读闭环（主包 `282.67 kB`，Node `1126/1126` + Rust `52/52` + Chrome 6 场景全绿）。 |
| `packages/contracts/src/proactive.ts`、`packages/company/src/{schema-v14,proactive}.ts`、`apps/desktop/{proactive-nlp,proactive-engine,proactive-tools}.ts`、`apps/console/src/{components/ProactiveRemindersSection.tsx,state/useProactiveActions.ts,styles/proactive.css}`（新增 9 项模块）及接线改造 `auto-memory.ts`/`commands.ts`/`host.ts`/`orchestrator.ts`/`self-manage-tools.ts`/`brief-policies.ts`/`ChatMessageList.tsx`/`SettingsGeneralPanel.tsx`/`scripts/stage-desktop.mjs`、`test/{proactive-ledger-and-nlp,proactive-engine,console-proactive}.test.ts`（新增 3 份回归） | 前台主动引擎（2026-12-26，Wave 1 `907aa4b` + Wave 2A `bf12b92` + Wave 2B `10a152e`，SQLite v14 增量迁移、零新运行依赖）：确立「确定性骨架 0 token 等候 + 到点/事件/条件命中后单次轻量模型思考（speak/silent/reschedule）」双层主动提醒体系；新增一次性绝对时刻、事件（`mission.completed`/`task.failed`/`mission.stalled`）与廉价条件（`mission_idle`）账本、事务认领防重、开机漏发补发一次、静默时段/频控/冷却与合并顺延、中文自然语言建/改/撤提醒、`pi.reminder.manage` 工具及 `auto-memory.ts` 提醒防误抓长期记忆；前端在设置通用页提供单层提醒与免打扰管理面板并在原对话显式标记提醒消息；6 项后端模块均已登记桌面暂存，离线门禁全绿（主包 `289.82 kB`，Node `1149/1149`，Rust `52/52`，Chrome `6/6`）。 |
| `docs/VOICE_CONTROL_DESIGN.md`、`apps/desktop/src-tauri/src/witness_bridge.rs`、`apps/desktop/host-witness-bridge.ts`、`apps/console/src/{api/voice-control.ts,components/VoiceControlBar.tsx,styles/voice-control.css}`（新增 6 项模块）及接线改造 `apps/desktop/src-tauri/src/{main,sidecar,protocol,business}.rs`、`apps/desktop/{sidecar,host,orchestrator,chat-tools,host-app-tools,tool-dispatch,tool-trace,stream,voice}.ts`、`packages/contracts/src/runtime.ts`、`packages/platform/src/{business,index}.ts`、`packages/tools/src/{cua-host,host-cua,toolkit}.ts`、`apps/console/src/{App.tsx,main.tsx,api/demo-phase3.ts,components/{ChatComposer,ChatView,ChatVoiceInputBtn,VoiceSettingsCard}.tsx,state/{useConsoleApp,useHostLiveSync}.ts}`、`scripts/stage-desktop.mjs`、`test/{host-witness-bridge,console-voice-control}.test.ts`（新增 2 份回归） | 语音操控电脑一键入口与 Rust↔Node 原生见证桥（2026-12-27，`7dc67aa` + `b52af76` + `c014953` + `f33e489` + `a12c518`，零 SQLite 迁移、零新运行依赖、零修改 MiniSkydive 上游）：① 方案 C2 定稿（统一主会话 + 常驻一键按钮 + 停顿自动结束 + 2 秒可撤回自动送出 + 随时点停/口令停，复用既有 `voice.transcribe`/`voice.speak` 与主会话审批）；② Rust 侧新增回环一次性绑定见证桥 `witness_bridge.rs`（双端 HMAC-SHA256、256 条防重放、时钟回拨熔断）并接入启动握手；③ Node 侧新增 `host-witness-bridge.ts`（登记桌面暂存）并注入生产 `pi.host.screen`/`pi.host.input`/`pi.host.app` 护栏与在途 150ms 监控及 `host.action` 事件投影，MiniSkydive 生产入口默认仍未接通；④ 前端落地 `VoiceControlBar`（空闲 `0px`、未开启/未配置/无权限明确引导）、`App.tsx` 守在 577 行内，主包 `296.46 kB`，全仓 Node `1167/1167`（169 文件）+ Rust `60/60`（+1 `#[ignore]`）+ Clippy 0 警告 + 无头 Chrome 浅/深双主题与窄屏零报错通过，离线包已建待外部宿主换装。 |
| `docs/VOICE_CONTROL_MODE_DESIGN.md`、`packages/contracts/src/voice-control-mode.ts`、`packages/runtime/src/model-text-stream.ts`、`apps/desktop/{host-action-executor,voice-mode,voice-mode-ndjson,voice-mode-runner,voice-mode-orchestrator}.ts`、`apps/desktop/src-tauri/{src/{voice_local,voice_local_native,voice_local_tests}.rs,native/voice_local.m}`、`apps/console/src/{api/voice-mode-{audio,capture,client,demo}.ts,components/voice-mode-{bar,trigger}.tsx,state/{useContinuousVoiceMode,useVoiceModeFrames,voice-mode-engine,voice-mode-engine-types,voice-mode-prefs}.ts}`、`test/{voice-mode-backend,voice-mode-guarded-executor,console-voice-mode}.test.ts`（新增 26 项文件，含后端/原生/前端模块与 3 份回归）及接线改造 `contracts/{index,phase3,runtime,host-execution}.ts`、`company/{inbox,services}.ts`、`platform/business.ts`、`runtime/{api-request,catalog,index}.ts`、`tools/{cua-host,cua-observation,miniskydive-adapter}.ts`、`desktop/{chat-tools,commands,gateway,host-app-tools,host,orchestrator,stream,tool-dispatch,voice}.ts`、`src-tauri/{Info.plist,build.rs,src/{business,main,protocol,session}.rs}`、`console/{api/{demo-phase3,host-phase3,native-bridge,phase3-types,voice-control}.ts,components/{ChatComposer,ChatVoiceInputBtn,VoiceControlBar,VoiceSettingsCard}.tsx,state/useHostLiveSync.ts,styles/voice-control.css}`、`scripts/stage-desktop.mjs` | 语音操控模式：一键连续听、快慢双模动作回路与统一受护栏执行（2026-12-27，`dddf643` + `4b37ee8` + `256c891` + `28c81ef` + `211d332`，零 SQLite 迁移、零 Cargo/NPM 新运行依赖、零修改 MiniSkydive 上游）：① 在 `VOICE_CONTROL_MODE_DESIGN.md` 对比 A/B/C 三方案裁定方案 C（保留 C2 统一入口并增量扩展连续收音与快慢双模），否决并继续硬拒 MiniSkydive `computer_delegate`，确立其他 Agent 经既有岗位 `host.screen`/`host.input`/`pi.host.app` 汇合统一受护栏执行器 `host-action-executor.ts` 共用同一租约与护栏；② 新增无工具 `streamModelText`（严格 wire `thinking:'off'`/`fast` 校验）、NDJSON 边吐边排真审批、`Slow` 复核/熔断、同 Run 有序混合句路由与 `voice-mode:` 绑定取消/重启防复活；③ Rust 侧经系统 `Speech`/`AVFoundation` 极薄 Obj-C shim 新增默认关闭的本地流式识别（非 macOS stub），`session.rs` 同步守卫 `Scope`/失焦/断链释放；④ 前端保持唯一 `ChatVoiceInputBtn`，菜单/设置可选单句或连续操控与 2 秒撤回/先确认/直达策略，实时投影在听/在想/在做并支持点停/裸停词/Esc/失焦/断链全释放麦克风；6 项新增 Node 模块登记桌面暂存，主包 `305.40 kB`，全仓 Node `1186/1186`（172 文件）+ Rust `67/67`（+1 `#[ignore]`）+ Clippy 0 警告全绿（本波不换装 `/Applications/PiOS.app`）。 |
| `packages/runtime/src/{acp,cli-child}.ts`、`apps/desktop/{dispatch,self-heal,voice-mode,voice-mode-runner,voice-mode-orchestrator,orchestrator,voice}.ts`、`packages/company/src/incidents.ts`、`apps/console/src/{api/{voice-single-local,voice-control}.ts,components/{ChatVoiceInputBtn,VoiceControlBar,VoiceSettingsCard}.tsx,state/usePhase3Actions.ts}`、`test/{acp-invalid-payload-recovery,voice-mode-backend,console-voice-control,phase3-collab-routines-voice-channels}.test.ts` | 语音操控收尾与单句本地流式（2026-12-27，`70d3a82` + `c0897c2` + `d03726c` + `4670416` + `27926a7`）：ACP 空确认与有界软恢复、确定性派司指令免 Fast；新增 `voice-single-local.ts` 打通单句 `local_streaming` 与中文错误反吞没；修复连续操控启动 `busy` 误报，并新增设置页「语音操控模型」独立选择器。 |
| `AGENTS.md`、`docs/CODE_MAP.md`、`apps/desktop/{brief-policies,brief,self-heal,worker-worktree,orchestrator}.ts`、`packages/contracts/src/context-budget.ts`、`packages/runtime/src/session.ts`、`packages/platform/src/git-collab.ts`、`apps/desktop/src-tauri/src/{session,sidecar}.rs`、`test/{context-budget,context-handoff,orchestration-takeover-and-queue,same-role-parallel-and-cache-key,step1-git-workspace}.test.ts` | 底座四项治本优化（2026-12-28，`78215f0`，零迁移/零新依赖）：① 大文档改按需检索字典、严禁开工通读与续跑重扫，实施专员定向/组长全量分级门禁；② Antigravity 按模型族解锁 `gemini-*` `1_000_000` 窗口并动态对齐 `agyTurnLimit`；③ Rust `session.rs` 首次启动 18.5s 阶梯退避与 `Slot::Failed` 保留旧身份真重启，`sidecar.rs` 优雅退出收口 8s；④ `worker-worktree.ts`/`git-collab.ts` 终态自动清理工作树并保留 `rollbackRef` 与 `mission.restore` 复挂（Node `1232/1232` + Rust `70/70`）。 |
| `AGENTS.md`、`apps/desktop/{brief-policies,coordination-tools,tool-definitions,gateway,host,owner-socket}.ts`、`packages/runtime/src/policy.ts`、`scripts/{stage-desktop,pios-ctl}.mjs`、`test/owner-socket-and-challenge-flow.test.ts` | 通用思维质疑架构重构与本机账号独占私有控台通道（2026-12-28，零迁移/零新依赖）：① 原前台路由（已由下方常设组长异步决策替代）曾要求复杂事项经 `pi.brain.escalate(complex_analysis)` 唤醒总控大脑并透传常设组上下文，大脑立项前须先验真并要求真实主路径可用性验收，组长（`depth=1`）解锁 `task.report_blocker` 与专员共同支持前提打回质疑唤醒大脑；② 新增 POSIX 本机私有控台 `owner-socket.ts`（`<dataDir>/ctl/` `0700`、`ctl.sock`/`ctl.json` `0600` + 每启动 256-bit 令牌、`timingSafeEqual`、禁 `internal.*`、复用 `commandHandler`、不破网/浏览器隔离且对内部 Agent 读写双禁）与独立 CLI `scripts/pios-ctl.mjs`（登记桌面暂存，Node `1237/1237` + Rust `70/70` + Clippy 0 警告并已换装连通验活）。 |
| `apps/desktop/src-tauri/native/{host_native.m,host_native_input.m,host_native_private.h,host_overlay.m}`、`apps/desktop/src-tauri/src/{host_native,host_native_policy,host_native_tests,host_overlay,host_overlay_tests}.rs`、`packages/company/src/schema-v15.ts`、`packages/platform/src/host-native-client.ts`、`packages/runtime/src/tool-images.ts`、`apps/desktop/{host-risk-policy,host-native-backend}.ts`、`test/{voice-model-routing-multimodal,host-risk-policy,native-mac-host-backend,voice-vision-e2e,tool-screenshot-direct,tool-screenshot-mcp}.test.ts`（新增）；联动改造 `src-tauri/{build.rs,src/{host_witness,macos_witness,witness_bridge,voice_local,session,main,sidecar}.rs}`、`contracts/{host-execution,phase3,runtime,tools,voice-control-mode,views}.ts`、`company/{migrations,organization,tools,views,services}.ts`、`runtime/{catalog,model-text-stream,acp,api-request,direct,mcp,protocol,session,index}.ts`、`pi-adapter/src/{compaction-bridge,session-runner,stream-bridge}.ts`、`platform/src/host-witness.ts`、`tools/{cua-observation,desktop-driver,host-cua,host-guardrail,miniskydive-adapter,toolkit}.ts`、`desktop/{host,commands,host-action-executor,tool-dispatch,host-app-tools,chat-tools,voice-mode-ndjson,voice-mode-runner,voice-mode-orchestrator,voice-mode,voice}.ts`、`console/{components/{SettingsChatRoutesCard,ModelPickerPopover,VoiceSettingsCard,SettingsHostDriverCard,SettingsGeneralPanel,SettingsModelsPanel,SettingsToolsPanel,SettingsWorkbench,voice-mode-bar,voice-mode-trigger}.tsx,api/{ipc-errors,demo-tools-admin-seed}.ts,state/voice-mode-engine.ts}`（删除 `VoiceControlModelPicker.tsx`）、`scripts/stage-desktop.mjs` | 语音 + 视觉电脑操控架构级重做与真机全链路加固打磨（路线 C · 2026-12-28，增量 SQLite v15、零新依赖、Obj-C `-Wall -Wextra -Werror` arm64/x86_64 0 警告、继续硬拒 `computer_delegate`）：① 原生 `POST /v1/host-native`（7 op）实现 SCK/JPEG 缩放截屏、Retina/负坐标多屏映射、非文本框 AX 缺失放宽与可见窗防连坐、`pios_host_tap` 带超时同步安装（优先 `Default` 回退 `ListenOnly`，剔除 `MouseUp/KeyUp/FlagsChanged`）、`openApp` 可靠激活、识别 `UserNotificationCenter`/`CoreServicesUIAgent` 系统弹窗硬拒返回 `system_dialog_active`、非抢焦 `NSPanel` 胶囊、全局 `Esc` 秒停与主窗显式恢复、`0x50494F5353594E54` 物理让权与跨应用不断麦；② 废除 `offOnWire()` 开放全渠道零工具看图与 v15 `voice_fast_json`/`voice_slow_json`，`tool-images.ts` 打通 MCP + Pi SDK + 直连四协议对 `pi.host.screen`/`host.screen` 截图多模态透传并清理超 2 轮旧截图；③ 三入口汇合 `host-action-executor.ts` 共用租约与三级风控（批准时 PiOS 抢焦自动冷却切回目标窗复验、复合口令不误伤常规步、全回车/删除/支付/外发强确认），`voice-mode-runner`/`ndjson` 支持代码围栏剥离、单步免算 `span`、`mixed` 原文子串校验、`isPureHostVoiceIntent` 直通、缺尾随换行容错、指针动作默认主屏 `"primary"` 与空闲停止按钮不误锁急停；④ 前端严守 6 组设置并清理残留旧文案（主包 `308.77 kB`，全仓 Node `1272/1272` + Rust `87/87` + Clippy 0 警告，真机已验主对话视觉点击/中文输入/强确认切回/非抢焦胶囊及 7/7 款看图模型 ±1px 摸底）。 |
| `apps/console/src/{components/{ActionIconButton,ChatCompletionReceiptCard,ComposerToolbar}.tsx,hooks/useSlidingIndicator.ts,utils/motion-exit.ts,styles/{motion-primitives,composer-toolbar}.css}`、`apps/desktop/host-screen-history.ts`、`test/{console-motion-and-icon-reduction,runtime-thinking-off,host-screen-history,voice-phone-call,console-voice-phone-call}.test.ts`（新增 13 项文件）；联动改造 `packages/runtime/src/{catalog,protocol,api-request,model-text-stream}.ts`、`apps/desktop/{chat-tools,host-action-executor,voice-mode-ndjson,voice-mode-runner,voice-mode-orchestrator}.ts`、`apps/desktop/src-tauri/{build.rs,native/{host_overlay.m,host_native_input.m,host_native_private.h},src/{host_native,host_native_tests,voice_local,voice_local_tests,session,main}.rs}`、`apps/console/src/` 全站减负动效/关闭思考与语音打电话交互全套组件样式及 `scripts/stage-desktop.mjs` | 全站减负动效、全协议关思考共享缓存、虚拟光标与屏幕历史回看及语音打电话体验重构（2026-12-28，零迁移/零新依赖）：① 前端统一 GPU 动效与图标减负（43 份 CSS 零重排、60 fps 零掉帧）并改版为默认连续语音通话+自动朗读（`pios.voiceModePrefs.v2`），修复 `proactive-ack-` 被标为系统通知导致全程静音的断链、补齐播报中防回声暂停与一键打断/真实等云端音频播完，修正设置页副标题「语音通话操控视觉模型（连续语音操控专用）」；② 全 5 类 API 协议开放 `"off"` 关思考（不为 CLI 伪造）与共享只追加缓存，`host_overlay.m` 绘制虚拟 `↖ AI` 光标与点击涟漪，`host-screen-history.ts` 默认开启脱敏滚删与 `pi.host.history` 回看，`session.rs`/`main.rs` 修复跨应用 `Stop::Human` 死锁；③ `voice-mode-orchestrator` 移除问号判失败、注入同话题脱敏近期通话与在岗常设组并开放 `pi.brain.escalate`/`pi.async_task.*`/`pi.mission.control` 与质疑策略（禁直操/外发/代批），`voice-mode-ndjson`/`runner` 支持多行 JSON、非操控口语兜底、零副作用单次格式纠偏、切应用 3×250ms 瞬变观察重试及自然口语总结，`host_native_input.m` 补齐中文别名并修复多实例 Chrome 选错无头进程缺陷。主包 `312.14 kB`，Rust `89/89` + Clippy 0 警告，固定证书签名换装 `/Applications/PiOS.app` 实测 4 句连续通话与打开多实例 Chrome（PID 66953）+ `macos_say` 播报全通。 |
| `apps/console/src/{api/{client,host-sync-coalescer}.ts,state/{usePhase3Actions,voice-mode-engine,voice-mode-engine-types}.ts}`、`packages/pi-adapter/src/pi-patch.ts`、`packages/{platform/src/ipc,contracts/src/{context-budget,tools,runtime},company/src/{tools,control},runtime/src/{acp,api-request,api-response,catalog,dialog-cache,direct,mcp,policy,session},pi-adapter/src/{pi-tools,session-runner}}.ts`、`apps/desktop/{voice,voice-mode-runner,gateway,tool-definitions,tool-dispatch,tool-trace,chat-tools,chat-tools-format,brief-policies,prompt-layout,worker-worktree,org-manage-tools}.ts`、`apps/desktop/src-tauri/src/{business,session}.rs`、`test/{console-voice-stability,all-channel-cache-parity,harness-phase1-backend,console-harness-phase1}.test.ts` | 语音稳定性 + 全渠道缓存补齐（`c8cad3a`）与 PiOS Harness 架构优化第一期（`9ec0eef`，2026-12-29，零迁移/零新依赖）：前端治同步风暴与 TTS 防自掐、Rust/IPC 并发扩至 64 与语音超时 2s、ACP/Anthropic/直聊/视觉 4 处缓存补齐；纯只读工具批真并发 + 写串行 RW 门禁、`pi.patch` 两阶段原子多文件补丁、系统提示瘦身、中转站三态 `promptCacheKeyMode` 与 Responses 引导（Rust `89/89`）。 |
| `apps/desktop/{local-asr,voice-mode-routing,host-app-aliases,voice-win32-tts}.ts`、`packages/platform/src/{local-asr-install.ts,local-asr-releases.json}`、`apps/desktop/src-tauri/src/win32_{ffi,capture,input,overlay,ui,witness}.rs`、`apps/console/src/api/{platform,demo-local-asr,voice-single-onnx}.ts`、`test/{host-open-url,local-asr-install-and-transcribe,voice-mode-v2-closed-loop,console-voice-v2-and-local-asr,windows-host-and-voice,console-windows-adaptation}.test.ts` 及配套接线 | 语音操控 V2、离线中文 ASR 与 Windows 版纯 Rust Win32 全栈适配（2026-12-29，零迁移/零新依赖）：快速单步闭环与 3 步 FIFO、托管 `sherpa-onnx` v2.0.4 双平台离线 ASR；纯 Rust Win32 FFI Per-Monitor-V2 GDI+ 截图、64 位 `HWND`、UIA 密码框、`SendInput` 双射键鼠与中文输入、`Esc` 急停/让权、非抢焦胶囊/虚拟光标、SAPI5 无黑框播报、`windows-gate` CI 与 NSIS `.exe` 出包（`dcb0830`，Run `#52496275264` 全绿发布 `v1.0.0-m1.1-win-preview`）。 |
| `packages/platform/src/{local-voice-assets.ts,local-tts-releases.json,local-asr-install.ts,local-asr-releases.json}`、`apps/desktop/{local-tts,local-kws,voice-config,voice-cloud-providers,voice,local-asr,commands,host,stream,orchestrator}.ts`、`apps/desktop/src-tauri/src/{sherpa_ffi,sherpa_assets,sherpa_voice,voice_hotkey,voice_local,voice_local_native,voice_local_tests,main,business}.rs`、`apps/console/src/{api/{voice-tts-presets,voice-tts-queue,voice-control,voice-mode-capture,native-bridge,demo-phase3,demo-phase3-helpers}.ts,state/{useVoiceWakeAndHotkey,voice-mode-engine,usePhase3Actions,useLocalAsrActions}.ts,components/{VoiceSettingsCard,VoiceLocalTtsSection,VoiceWakeSection,VoiceCloudConfigForm,VoiceCloudSttSection,ChatVoiceInputBtn}.tsx}`、`scripts/stage-desktop.mjs`、`test/{local-tts-and-kws-voice-v3,voice-cloud-providers,console-voice-v3-tts-wake-streaming,console-voice-cloud-providers}.test.ts` | 语音 V3 全栈升级与 7 家云端 TTS / 6 家云端 ASR 原生多协议全家桶（2026-12-29，零迁移/零新依赖/零开放端口/`"capabilities": []`）：① Rust 零端口 C-API 常驻流式 ASR（~280ms 边说边出字 + WAV 回落，旧 `-no-tts` 自动升级）与离线 KWS 唤醒（默认关闭，`kws-zh-en-3m` 31 MB，`你好派司`/`嗨派司` 5 音调变体，与云端 TTS/ASR 解耦混搭）；② 双平台全局热键 `voice_hotkey_wait`（`Option+Space`/`Ctrl+Shift+Space`）+ 5s 单次非聚焦触发令牌；③ 三档 TTS（系统 / 本地离线神经 MeloTTS&Kokoro 分句流水线 / 7 家云端 10 预设）+ 6 家云端 ASR 9 预设原生纯 HTTPS 协议（火山 V3/MiniMax/百炼防 SSRF OSS 下载/Fish/ElevenLabs/Azure/Deepgram/Groq/硅基流动/OpenAI 兼容，独立 `sttEndpoint`/`sttApiKey` 同源安全回退与非 OpenAI 自动 16 kHz WAV 采集）；全仓 Node **1,408/1,408** + Rust **101/101** + Clippy 0 警告，主包 `353.80 kB`，已固定证书签名原子换装 `/Applications/PiOS.app`（`dbdc0f81...`）验活。 |
| `apps/desktop/{ext-channels,ext-channel-inbound,ext-channel-loops,ext-channel-weixin,ext-channel-feishu-ws,ext-channel-feishu-proto,ext-channel-telegram,ext-channel-voice-policy}.ts`、`apps/console/src/{api/{qr-svg,phase3-types,host-phase3,demo-phase3,settings-search,voice-control}.ts,state/usePhase3Actions.ts,styles/settings-flat.css,components/{SettingHelpTip,WeixinQrBindBox,ExtChannelForm,ExtChannelsSection,SettingsWorkbench,SettingsGeneralPanel,SettingsModelsPanel,SettingsToolsPanel,SettingsMemoryPanel,SettingsFullAccessCard,WorkspaceDirCard,ProactiveRemindersSection,RoutinesSection,VoiceSettingsCard,VoiceCloudConfigForm,VoiceCloudSttSection,VoiceLocalAsrSection,VoiceLocalTtsSection,VoiceWakeSection,SettingsAllowedModelsCard,SettingsChatRoutesCard,SettingsHindsightCard}.tsx}`、`packages/{contracts/src/phase3.ts,runtime/src/index.ts,platform/src/business.ts}`、`apps/desktop/{commands,host}.ts`、`apps/desktop/src-tauri/src/business.rs`、`scripts/stage-desktop.mjs`、`test/{console-settings-flat-helptip,ext-channels-weixin-policy,ext-channels-tg-feishu-ws,console-ext-channels-bidirectional}.test.ts` | 无框平铺设置页重构与 `?` 帮助气泡 + 外部渠道双向远程聊天与语音闭环（2026-12-29，零迁移/零新依赖/零开放端口/`"capabilities": []`）：① 6 组设置去层叠卡片改为细分隔线无框扁平区段，常规页增设 4 分段子筛选（默认全部），统一 `SettingHelpTip`（悬停/聚焦/点击/Esc）收敛冗长说明；② 7 个后端双向渠道模块登记暂存，落地官方微信 iLink ClawBot（扫码/长轮询/`AES-128-ECB` CDN 防 SSRF）、飞书官方纯 TS RFC 6455 WS + `pbbp2` Protobuf（固定代理 + `<3s` ACK）与 Telegram 双向长轮询，入站语音自动转写、默认仅文字回复（按需或 `always` 附可导出 TTS）、严守单人主人私聊白名单与高危审批 6 位 ID 确认；③ 前端新增纯 TS ISO/IEC 18004 QR SVG 编码器与 4 渠道表单；全仓 Node **1,418/1,418** + Rust **101/101** + Clippy 0 警告，主包 `355.23 kB`，14 张双主题/窄屏无头 Chrome 截图 0 报错 0 溢出。 |
| `packages/pi-adapter/src/pi-terminal.ts`、`packages/runtime/src/tool-conclusions.ts` | Harness 二期：按运行隔离的交互终端池与进程树回收；宿主采集有界脱敏工具结论，用于压缩、任务续接和直聊历史。 |
| `packages/contracts/src/{remote,tools-admin}.ts`、`packages/runtime/src/transport.ts`、`apps/desktop/{remote-network,remote-gateway,remote-commands,peer-tools,tailscale-helper}.ts`、`apps/desktop/src-tauri/{Info.plist,src/business.rs}`、`apps/console/src/{api/{remote-web-client,host-remote,skill-bundle-helpers,workbench-metrics,desktop-format}.ts,state/useRemotePeerActions.ts,utils/qr-svg.ts,styles/mobile-remote.css,components/{RemotePairingGate,RemoteAndPeersSection,RemoteGatewayCard,TailscaleSetupRow,PeerConnectPanel,SettingsDesktopPanel,SettingsToolsPanel,SettingsAboutPanel}.tsx}`、`test/{remote-and-peer-interconnect,console-remote-and-peer,tailscale-helper,console-tailscale-and-win-desktop,memory-recall-usability-fix}.test.ts` | 默认关闭的手机网页 PWA、双机 PiOS 单跳 HMAC 互联与 Tailscale 半自动安装/取消/登录引导（方案 2：官方白名单 HTTPS + 固定代理下载 + 魔数校验 + 随时取消 + Windows 多盘符探测 + 唤起安装向导与登录，不含数字签名校验）；Rust `business.rs` 补齐 `remote.*`/`peer.*` 核验与 20s/35s/130s 超时，`isRemotePeerCommandName` 封堵岗位工具暴露；补齐 macOS `NSLocalNetworkUsageDescription`、局域网地址排序、报错透传与 WKWebView `copyPlainText` 复制；同步落地记忆系统本地超时、同库去重与中文分词兜底。 |
| `packages/platform/src/{root,runtime-files,process-group,desktop-cli,cua-focus,cua-install,local-asr-install,local-voice-assets,hindsight-http,hindsight-install,hindsight-process,hindsight-store,hindsight-daemon,managed-install,managed-zip,containers,desktop-lifecycle}.ts`、`packages/contracts/src/desktop.ts`、`packages/runtime/src/{cli-child,cli-probe,cli-process,transport}.ts`、`apps/desktop/{docker-helper,hindsight,voice-win32-tts,commands,host}.ts`、`apps/console/src/{api/{host-desktop,hindsight-format}.ts,state/useDesktopActions.ts,components/{DockerSetupRow,SettingsDesktopPanel,SettingsWorkbench,SettingsMemoryPanel,SettingsHindsightCard,HindsightInstallPanel}.tsx}`、`test/{windows-cli-probe-resilience,windows-hardening-and-parity,hindsight-mirror-and-diagnostics,docker-helper,console-docker-setup,managed-download-retry}.test.ts` | Windows 真机链路、运行时韧性与一键安装专项加固（2026-12-30～31）：① `removePrivateTempDir` 扩展至 Hindsight 向量重置、CUA 与本地语音安装/卸载抗 Defender 锁，`windowsSystemRoot`/`WINDIR` 全面去硬编码，`voice-win32-tts.ts` 切换纯 .NET BCL 零 cmdlet，Windows `reapStaleDaemons` 纯 .NET 孤儿清理（UTF-8 支持中文目录），`hindsight.ts` 修复 `halt()` 等待在途 `inspect()` 竞态；② Hindsight 国内同步源切为 SJTU/LZU 顺序回退、清旧 `uv.lock`、`uv-cache` 计进度、`runUv` 8 KiB stderr 中文诊断、纯 .NET DPAPI，前端按平台在 Windows 本地模式诚实引导镜像并支持一键清除旧代理绑定；③ `docker-helper.ts`/`dockerDownloader`/`desktop.runtime.{status,install,cancel,open}`/`DockerSetupRow.tsx` 落地 Docker Desktop 半自动一键下载拉起与客户端启动（不含数字签名校验）。 |
| `packages/contracts/src/head-decisions.ts`、`packages/company/src/head-decisions.ts`、`apps/desktop/head-decisions.ts`、`apps/console/src/{api/host-head-decisions.ts,state/useHeadDecisionActions.ts,components/HeadDecisionCard.tsx}`、`test/{head-thinking-and-async-decision,console-head-decisions}.test.ts` | 按职责直派常设组；一级组长调用 `task.request_decision` 后结束运行。已核验草稿与事件保存决策，按需原子镜像（零决策冷启动不预建 `run/`），桌面「待你处理」/主对话内联卡片与手机单栏全接线，老板可继续、暂缓或取消；方案调整不替代工具审批。 |
| `packages/runtime/src/muse.ts`、`packages/platform/src/managed-releases.json`、`apps/console/src/{api/{catalog,model-presets,workbench-tabs,settings-search,demo-runtime,demo-quota}.ts,components/{ModelPickerPopover,SettingsModelsPanel,ApiChannelComposer}.tsx}`、`test/{muse-cli-integration,console-muse-channel}.test.ts` | Meta Muse Code `1.5.5-R11585.1` 全六平台官方二进制受管安装、隔离登录、原生 ACP v1（含 `serve model/list` 兜底与 8 档思考）、1M 长上下文、双窗口订阅额度及 Meta Muse API 直连预设（默认预填模型与视觉家族推断）；复用私有 MCP 桥和会话池，不内嵌 CLI。 |
| `packages/contracts/src/{pi-features,commands}.ts`、`packages/runtime/src/{tool-conclusions,session}.ts`、`packages/company/src/{approvals,tools}.ts`、`apps/desktop/{role-avatars,approval-trust,chat-approvals,tool-dispatch,commands,host,gateway,context-handoff,supervisor,self-heal,orchestrator}.ts`、`apps/desktop/src-tauri/src/{native_notify,business,main}.rs`、`apps/console/src/{api/{role-avatars,mission-board-format,command-palette,demo-approval-trust,native-bridge,pi-extras-types,host-pi-extras,demo-pi-extras,stage-tabs,tool-trace-format}.ts,state/{usePiSettingsActions,usePiSessionActions,useConsoleApp,useDesktopAlerts,useGlobalShortcuts,useComposerMentions,useWorkbenchPaletteAndAlerts,workbench-tab-state}.ts,components/{RoleAvatarContext,RoleAvatarGlyphs,RoleAvatar,MemberAvatarStrip,LiveActivityPill,MissionKanbanView,ApprovalTrustStrip,CommandPalette,ChatMentionMenu,ChatApprovalInline,OwnerPendingPanel,OrcaSidebar,OrcaSidebarDepartments,OrcaTopBar,OrcaInspector,OrcaInspectorConfigTab,StageSceneTab,GlobalMissionsBoard,ActiveWorkSummaryBar,ChatMissionProgressCard,ChatMessageList,ChatMessageQuote,ChatCards,ChatView,ChatComposer,AgentTabPane,DepartmentAgentChat,DepartmentManageDialogs,DepartmentOrgCard,DepartmentsView,ToolTraceBlock,Icons}.tsx,styles/{role-avatars,mission-board,command-palette}.css}`、`scripts/stage-desktop.mjs`、`test/{role-avatars-and-interrupted-resume,console-avatars-and-mission-board,approval-trust-and-grants,console-collab-wave1}.test.ts` | 方案 B + 人类自然协作三件套（2026-12-31，零 SQLite 迁移/零新依赖）：① 13 套双主题独立矢量头像（`role-avatars.ts` 原子存 `<writerRoot>/run/role-avatars.json`）、视觉降噪组件（`MemberAvatarStrip`/`LiveActivityPill`/1 行工具轨迹）、宽屏懒加载四栏/列表「任务看板」（`view:board`，仅正式项目，右栏 5 固定标签不变）及中断前在途工具自愈续跑上下文；② 分级信任授权（`approval-trust.ts` 仅放行安全白名单操作、检查原始参数硬拦高危命令/外发/本机操控/`forceConfirm`，策略变更/暂停取消/重启自动收回，支持对话「本会话同类放行」与项目「本项目同类放行」及 `ApprovalTrustStrip` 一键收回）；③ 原生桌面通知与未读角标（`native_notify.rs` 零新 Cargo 依赖，失焦防重限流与 `set_badge_count`）；④ 懒加载 `⌘K/Ctrl+K` 全局命令面板 + 6 组全局快捷键、消息「改写重发 / 换个说法重试」、主对话 `@` 快捷引用（含原生选文件夹）及「待你确认」三类心智总览条。 |
| `apps/desktop/src-tauri/src/voice_hotkey_parse.rs`（新增）、`packages/contracts/src/voice-hotkey.ts`（新增）、`apps/desktop/voice-asr-clean.ts`（新增）；联动升级 `apps/desktop/src-tauri/native/{host_native.m,host_native_private.h,host_overlay.m}`、`apps/desktop/src-tauri/src/{host_native,host_native_tests,host_overlay,host_overlay_tests,voice_hotkey,win32_capture,win32_overlay,main}.rs`、`packages/contracts/src/{host-execution,phase3,index}.ts`、`packages/platform/src/host-native-client.ts`、`apps/desktop/{host-action-executor,host-native-backend,voice-config,local-asr,voice-mode-ndjson,voice-mode-routing,voice-mode-runner,voice-mode,voice}.ts`、`apps/console/src/{api/native-bridge.ts,components/{VoiceSettingsCard,VoiceWakeSection}.tsx,state/useVoiceWakeAndHotkey.ts,styles/voice-control.css}`、`scripts/stage-desktop.mjs`、`test/{voice-hotkey-and-multidisplay,voice-dsml-reflect-and-asr-clean,console-voice-hotkey,voice-mode-backend}.test.ts` | MiniSkydive 上游迭代核查与路线 C 精选能力落地（2027-01-01，零 SQLite 迁移/零新依赖/零修改上游/`computer_delegate` 继续硬拒）：① 原生前台多屏定向截屏与悬浮胶囊跟屏（macOS + Win32 `displays[]` 回传、`host-action-executor`/`voice-mode-runner` 省略 `display` 绑定截屏所在副屏并先于强确认拦截显式跨屏点击）；② 跨端自定义全局语音快捷键（`voice_hotkey_parse.rs` + 零 Node 依赖 `voice-hotkey.ts` 禁区/别名对齐、原子热切换与冲突回滚、前端物理 `ev.code` 录制 + IME 防护 + 中文提示）；③ `voice-mode-ndjson.ts` DSML/JSON 容错恢复与结构校验、`voice-asr-clean.ts` 识别元数据/模板噪声清洗；2 项新增 TS 模块登记桌面暂存。 |
| `apps/desktop/host-overlay-coordinator.ts`（新增）、`test/host-overlay-coordinator.test.ts`（新增）；联动升级 `apps/desktop/{chat-tools,host-action-executor,host,orchestrator,voice-mode-orchestrator}.ts`、`scripts/stage-desktop.mjs` | 主对话、专员与语音操控共用原生悬浮控制胶囊协调器（2027-01-01，零 SQLite 迁移/零新依赖/复用既有 `host-native` overlay 与原生胶囊）：串行下发控制字符清洗后的阶段文案，把主对话 `invokeChatTool` 与专员 `guardedAgentHost` 的 `pi.host.{screen,input,app}` 接入统一受护执行器与单操作者租约；仅强确认推送 `awaiting_approval`，`pi.host.screen` 释放租约失败复查急停态，结束/失败/取消/8s 空闲自动收起，急停/接管保留 1.8s「已停手」且不被 `finishRun` 抹除，并发抢锁失败不隐藏持有者胶囊，语音模式优先并自动恢复 `voiceState`；新模块登记桌面暂存。 |
