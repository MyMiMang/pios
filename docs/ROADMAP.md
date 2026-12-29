# PiOS（派司）· 产品现状、路线图与红线清单

更新日期：2026-12-29｜主分支：`main`（远端 `https://github.com/MyMiMang/pios.git`）

本文档明确区分**已合流并验证能力**、**明确未验证边界**、**后续待办规划**与**永久取消/暂停项**，避免新接手开发者或 Agent 重复返工、踩踏红线或将设计项误判为已上线能力。

---

## 一、版本与交付现状

| 维度 | 当前事实 |
| --- | --- |
| 公开正式分发版 | **暂无公开签名/公证安装包**（未开启自动更新，未配置 Apple Developer 公证与 GitHub Release 分发；O1–O5 开源合规文档、CI 与密钥/全历史体检已就绪，仓库保持 Private，O6 切公开待统一测试与历史清洗拍板） |
| 本地主线与装机版 | `main` 已完成 **PiOS 语音操控电脑全链路 V2 重构 + 内置离线高精度中文 ASR 引擎与真机全场景加固**，叠加前序 **Harness 架构优化第一期**、**语音稳定性 + 全渠道缓存补齐** 与 **macOS 原生视觉操控**：① **快速视觉主循环与全桌面兼容**：取消每步强等慢模型复核，同轮最多 3 步 FIFO 真队列、`open_url` 编码直达、外接屏像素坐标统一投影、防上下文投毒与纠偏文案隔离，原生层补齐中文应用显示名匹配、冷启动焦点切换竞态容错及同进程多窗/气泡（Chrome 翻译气泡/Finder 多窗）放行，普通应用日常回车与无害快捷键直通，高危确认 90s 等待配语音提醒与悬浮条「去确认」一键回前台；② **内置零 Python 依赖离线中文 ASR**：托管官方 `sherpa-onnx` v2.0.4 与 SenseVoice Small（158 MB）/ Paraformer（218 MB）双模型，设置主区一键下载/切换/卸载，前后端全链路支持 16kHz PCM16 话前环形缓冲 + 550ms VAD 离线转写（主包 `317.24 kB`）。新版离线包（`131.85 MiB`，SHA-256 `05ed8ced...`）已用本机固定证书内到外重签并原子换装 `/Applications/PiOS.app` 验活（2.5–4s 上线，辅助功能/录屏权限零复弹，已安装启用 SenseVoice Small 本地高精度模式，真机实测离线中文识别 0.87–1.34s、Chrome 搜索刘青云与气泡下滚屏、冷启动 TextEdit 写中文、Finder `Cmd+T` 新标签、系统设置硬拦与终端高危确认拒绝全部跑通）。 |
| 核心执行底座 | 官方无改版 `@earendil-works/pi-coding-agent@1.10.0` + `@earendil-works/pi-ai@1.10.0`，统一收口于 `packages/pi-adapter/` |
| 数据库模式版本 | SQLite `v15`（`v12` 终态恢复、`v13` 归档超 60 天清理、`v14` 主动提醒账本、`v15` `chat_routes.voice_fast_json`/`voice_slow_json`；`v1–v14` 校验和不可变） |
| 自动化门禁状态 | 本轮离线全量门禁通过（2026-12-29，Node `v24.20.0`、`PIOS_OFFLINE=1`）：全仓串行 `npm test` **1,356/1,356** 全绿，Rust **92/92**（+1 `#[ignore]` 手动 macOS 真机诊断）、Clippy **0 警告**、Obj-C **0 警告**；静态检查、隔离检查、动效守卫、类型检查、桌面暂存（0 符号链接）、前端构建（主包 **317.24 kB**，严格 `< 500 kB`）与 `git diff --check` 全通；已离线打包（`131.85 MiB`）并用固定证书重签换装 `/Applications/PiOS.app` 完成真机多场景验活。 |

---

## 二、已实现并验收通过的能力矩阵

### 1. 底座、隔离与安全（M1–M4、M14）
- 物理隔离数据根、OS 独占写锁（`writer.lock`）、双向 HMAC 握手与业务命令验签（`verify_sidecar` / `company_command`）。
- 三层协作账本（公司 → 部门/小组长 → 成员）、三层上级监管真状态机（单员工普通故障不冻死并行同事、持久化 `incidents` 工单自动唤醒部门经理重派/改派/**池内换健康模型重试 `task.switch_model`** /取消/升级至总经理或老板拍板卡一键换模恢复 `task.owner.retry` & `incident.owner.resolve`、`run_heartbeats` + 5 秒看门狗 + 全引擎零额度防打转/震荡/跨步轮询/变形只读 bash 重复度守卫 `spin-guard.ts` + 任务与单聊统一 20 分钟活跃时长上限与重启工单恢复）、单次审批票据、精准单停排空、未知副作用核实、不可变版本成品与统一 Diff；支持「一个项目 = 一个专属小组 = 一个独立工作区」隔离绑定。
- 一键完全权限（`permissions.full.get/set`）：原子快照与还原、合规操作自动放行审计；开启后可读写本机项目与非受保护目录、复用 Git/SSH 登录态，并支持**只读查看本机任意软件的目录、配置、工作区与数据库**，同时**四条硬底线永不松口**（外发与提问仍须确认；锁屏/密码框、明文密钥与系统凭据读写双禁、PiOS 自身核心运行数据隔离与其他软件活跃数据库防写、网站登录/验证码硬拦截）；标准模式 100% 保持原工作区严格隔离。

### 2. 模型、CLI、Pi SDK 与工具链（M3、M7a、M11a、Milestone C、Phase 1–4）
- 13 厂商直连 API 预设（含通义千问 Qwen / Kimi / 智谱 GLM / Grok / LM Studio 等）+ 自定义中转站原地编辑/模型发现/连通测试；同渠道多账号自动切号、冷却倒计时与手动清冷却；双列「模型 + 思考深度信号柱 + 响应加速开关」选择器支持全渠道实时搜索筛选。
- 上游 5xx / 断流底层加固与精准有界重连：直连与代理隧道 socket 统一开启 TCP Keep-Alive（15 秒）与 NoDelay，按思考深度放宽首包等待（高 240s / 极高与最大 420s）并在首字节后切换 SSE 读空闲续期，细化 `connection_reset`/`socket_timeout`/`tls_error`/`proxy_unavailable`/`upstream_unavailable` 错误码，单轮未吐字且无本轮工具副作用时最多原地重试 2 次、零工具重放、`tls_error`/`proxy_unavailable` 绝不重试且绝不绕过固定代理。
- 经理大成品真验收与 Antigravity 42k 预算硬不变量：新增扁平只读分页工具 `artifact.read`（同项目责任树 ACL、UTF-8 边界分页、二进制保护），`> 8 KiB` 文本成品须当前运行读过才允许 `artifact.review`；Antigravity 简报全字段多阶段收缩严守 42k 硬不变量，超限明确抛出 `context_budget_exceeded`。
- 仿 DSH 高命中提示词缓存与工具循环效率：全协议保持静态 `system` 与规范排序 `tools`，可变记忆/常设组基线移至用户首轮并仅在指纹变化时于尾部追加 `[上下文更新]`；互动直聊启用跨轮只增 `DirectDialogCache`（LRU 32、512 KB 换窗、账本 `accept` 后提交，项目/任务运行单轮独立取最新状态），支持冷启动 `historyTurns` 多轮回放；OpenAI Responses/官方 OpenAI 稳定附带会话级 `prompt_cache_key`，Anthropic 自动附加 ≤3 处 `ephemeral` 断点（含图片块），Antigravity/OpenCode ACP 完整采集 `cachedReadTokens`/`cachedWriteTokens`/`thoughtTokens` 并纳入上下文水位，DeepSeek 解析 `usage.prompt_cache_hit_tokens` 透传回执；多轮工具循环采用 128 KiB 检查点批量折叠旧日志且保护已缓存前缀，语音视觉保留 6 张历史截图，同时区分真探索读与重复空转不再误杀。
- 建常设小组可编辑预配卡：支持 3 套实用预设模板与空白自定义、一次预配组长及 0–4 位初始成员（支持按岗位独立选模型与思考档位省额度）、只读联动展示当前全局「完全权限」生效状态，局部失败时支持仅重试剩余成员。
- 四大官方 CLI 同话题原生续聊与缓存回显：实例内 64 条受管隔离会话租约，支持 Codex `thread/resume`、Claude Code 隔离 `CLAUDE_CONFIG_DIR` `--resume` 与 ACP `session/load`，成功续聊仅发增量简报、失败自动无损回退完整简报新会话，翻篇/换号/切模/临时问答严格隔离绝不串台，并透传真实缓存读写字数。
- 透明只读成果展台：彻底移除阻断老板流程的「确认验收」按钮，集中呈现内部复核状态、复核意见、验收标准、多版本演进时间轴（随时切回历史版只读查看/看前后 Diff/本地导出作回退备份），想调整直接回聊天告知派司。
- 防假活跃空转、Git 独立分支门禁合并与组织驾驶舱：新增员工主动求助工具 `task.report_blocker` 秒唤直属经理（不冻并行同事）；只读空转在提醒后仍持续空转时自动触发 `read_only_spin` 唤醒经理救场；新增零依赖本地 Git 协作模块（独立 `worktree` 分支、差异审验、门禁前校验、`refs/pios/rollback/*` 本地回退点与一键回退、冲突自动中止，及非 Git 目录防重叠分区）；小组页顶部新增只读组织运行驾驶舱总览条并补齐 4 条新中文提示。
- DeepSeek / OpenAI 兼容多轮工具调用根治加固：`reasoning_content` 捕获回传不泄正文、网关怪癖容错、工具输出 ≤ 32 KiB 截断与有界 1 次伪工具纠偏。
- 四大官方 CLI（Antigravity / Codex / Claude Code / OpenCode）独立受管安装、隔离档案登录、真实账号识别与官方只读额度展示（Antigravity 全路径注入 `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1` 根除 macOS 钥匙串弹窗；MCP 桥放行全部合法 JSON-RPC `notifications/*` 返回 `202` 根除断连，并对单轮并发 `tools/call` 串行排队防 `!busy` 撞锁；ACP `session/new` 注入 `_meta.antigravity.systemPrompt.append` 与 `eagerMcpServers: ["pios"]`，`session/request_permission` 同时精确放行 Eager `mcp_pios_*` 与 Lazy `call_mcp_tool` 的 `pios` 白名单调用并严拒 CLI 内置工具，空回时同会话最多自动纠偏 2 次，60k 字符预算动态裁剪历史与附件）。
- 官方无改版 Pi SDK 全能力：持久化会话话题管理（含重命名/删除与翻篇同步）、运行中停止/插话/排队追问、全对话区文件与图片拖拽导入、聊天附件首屏放宽（非反重力 128 KiB/192 KiB、反重力 64 KiB/96 KiB 且严守 42k 动态上限）+ 免审批分段只读工具 `pi.attachment.read`（未绑工作目录亦可分页读完大文档并严格按话题/角色隔离）、`/` 技能与模板自动补全、派司直达工作区安全工具（含 Finder 极简 `PATH` 补齐）、工作区 `AGENTS.md`/`CLAUDE.md` 自动识别、多文件技能包/ZIP 导入与源码文本预览、提示词模板与私有 stdio MCP + `tool_search`。

### 3. 电脑能力、记忆引擎与协作界面（M5、M6、M9a、M12–M13、Phase 2–4）
- 独立内置浏览器（隔离档案、挑战挂起与人工接管、内存态实时 JPEG 预览 `browser.frame`）。
- 独立助理电脑（固定 Docker 镜像 `trycua/cua-ubuntu:0.2.0`、按需自动开机 + 设置页可选「随 PiOS 启动自动常驻开机」默认关闭、回环画面代理与 WKWebView 纯 TS SHA-256 兼容修复、零宿主目录挂载双向文件互传 `desktop.files.*`，右栏未开机自动隐藏互传框、开机折叠收纳）。
- 本机操控独立驱动（`CuaDriver 0.76.3` 受管安装与完整性异常准确文案）+ macOS 辅助功能/屏幕录制原生只读权限探测与系统设置深链。
- Hindsight 1.3.0 本地/远程语义记忆引擎：三层与各常设小组独立分库、自动整理与观察结论/反思（`observations` + `auto_consolidation` + `pi.memory_reflect` + 「立即整理记忆」按钮）、可逆防误删清理（`pi.memory_forget` 默认软停用随时恢复，仅显式永久撤销写墓碑，停用联动删文档与清 DSH 热缓存，归档同步删库）、隐私声明硬核验（`1.3.0` + `llm_trace:false`）、安装期间 600ms 真实目录字节上报与停机零残留。
- 派司全套 PiOS 自管完全权限（仅限 `executive` 非临时直聊）：开放 `pi.org.manage`、`pi.routine.manage`、`pi.app.manage` 覆盖建/改/归档小组、招/局部改模与退任成员、定时任务全量管理、工作目录/模型池/直聊路由/工具开关/助理电脑/技能模板/可接入新 stdio MCP（带私存凭据扩展禁改启动命令）/Hindsight/话题与复盘草案；完全权限下免弹窗直接执行、标准模式走审批卡，死守禁自提权、禁传明文凭据、后台禁私自换模底线。
- 6 项极简全屏设置工作台（常规 / 模型与连接 / 工具与电脑 / 技能与模板 / 记忆与数据 / 关于 PiOS），深浅色全页面验收通过；支持原生目录选择/原生保存文件/外链打开系统浏览器、29 种精细中文错误提示（含 12 项传输/监管细化错误）与中性取消态、主台与小组页只读监管态势/实时心跳/改派徽章与升级工单提示（零阻断老板验收按钮）、小组直聊持久化与稳定归属、成长一键有依据复盘、定时任务结算自动推送带 query 的 Webhook/飞书/Telegram、以及真实 macOS `say`（`Tingting` + 冷启动防竞态即时停止）。

### 4. 12-23 换装回归：调度与取消恢复

- **零在途可接续**：`active` 且有可派发的排队任务、0 条在途 run 时，看门狗达到静默阈值会自动唤醒调度（含组长收尾），以 `mission.ghost_wakeup` 审计；不绕过审批、硬工单或未知副作用。
- **过期任务收敛与计数**：已通过且验收覆盖完整的替代任务可收敛旧任务（有分支时须合入）；同波次正常并行任务不因验收项重合而被误杀，取消前置导致失效的分支仍须有完整替代覆盖。派发队列剔除过期项，控制台区分「未结项」与真实运行，历史保留 `task.cancelled(reason=superseded)`。
- **取消防呆**：`pi.mission.control` 用 `cancel_task` 取消子任务；整盘 `cancel` 必须带 `confirmWholeMission: true`，并拒绝任务 ID。聊天项目卡和项目板有二次确认，基于打开对话框时的项目代次。
- **可审计恢复**：`mission.restore` / `pi.mission.control(restore)` 仅恢复当前取消代次及其连带取消的任务，兼容可举证的 v11 历史批次，追加 `mission.restored` / `task.restored`；保留已通过任务、成品和评审，有未核实副作用时拒绝恢复。详见[交接与换装验活](HANDOFF.md#12-23-换装回归调度自愈队列口径与取消恢复)。

### 5. MiniSkydive Mac Phase 1–2 受控制品链与 GitHub 开源就绪（P1-1~P1-3、Phase 2 A1–A5、O1–O5）

- **跨平台执行与护栏抽象（P1-1 + P1-2）**：新增 `HostWitness` / `HostExecutionBackend` / `HostInputLease` 共享契约（`packages/contracts/src/host-execution.ts`）与进程级单操作者互斥，`packages/tools/src/` 经静态门禁强制零 macOS 专属 API 硬编码，完整兼容既有 `CuaDriver 0.76.3`；Rust 侧零新增依赖落地 `host_witness.rs`、`macos_witness.rs`（CoreGraphics/Carbon/AX 锁屏、安全输入/密码框、窗口焦点代次与空闲采样）及 Windows fail-closed 槽位 `win32_witness.rs`。
- **MiniSkydive 钉版隔离适配与 Phase 2 路线 C 真机制品链（P1-3 + Phase 2 A1–A5）**：零修改上游 `MiG-NJU/MiniSkydive`（Apache-2.0），经方案比选裁定**路线 C（接纳上游官方 `v0.2.0` `darwin-arm64` DMG + 整包 64 位 SHA-256 校验 + 只读挂载/固定子树安全提取）**，钉版提交升级至 `9cd2a19eb423d320017a5c50df64576580139c64`（`v0.2.0` DMG SHA-256 `f439c45f09e52e164a5b05ca1e6eeffb4379b6d32061ff95d554b2313fce4b1b`，源码 `codeload` SHA-256 `fde57bcaa8b98d0b7d5fa2f50f5f8146e9b4711f7b5f41a6ac51bbf5f35fe361`，内嵌 `manifestSha256` 同步为 `843b1da1ad95498ac643336d60587f01af07f92f156409001ada27649e6d2720`）；`miniSkydiveRelease()` 现为 `darwin-arm64` 返回真实冻结 asset，`darwin-x64`（`awaiting_verified_binary`）与 Windows（`preview`）继续 fail-closed；新增 `packages/platform/src/miniskydive-dmg.ts`（登记桌面暂存），隔离档真 DMG 托管提取与连续两次独立 MCP `initialize` 握手已验通，4 工具封闭白名单与硬拒 `computer_delegate`/任意 `save_path`/非 `http(s)` URL 保持不变；A5 真机护栏诊断已留证（`docs/MINISKYDIVE_PHASE2_REAL_MACHINE_REPORT.md`）：Carbon Secure Event Input 开启/关闭切换与 Quartz 空闲时钟/阈值拒因已实测，真实 OS 锁屏、GUI `AXSecureTextField` 与生产 MCP 期间真人物理打断让权仍如实标为**未验证**；**应用生产执行路径默认仍未接通**，待 Rust→Node 原生见证桥接与三项现场验收闭环后再启用。详见 `docs/MINISKYDIVE_UPGRADE_SOP.md`。
- **开源发布合规、CI 与安全体检（O1–O5）**：落盘 Apache-2.0 `LICENSE`、完整三方署名 `NOTICE`、面向外部用户的 `README.md`、`CONTRIBUTING.md`、`SECURITY.md`、GitHub Issue/PR 模板与 `docs/SUPERVISOR_HANDOFF.md` 路径脱敏；新增 `.github/workflows/ci.yml`（`secrets-audit` + `macos-gate` + 非阻塞 `windows-preview`）与零依赖 `scripts/check-secrets.mjs`（已并入 `check:static`）；完成 152 提交全历史只读扫描（`docs/OPEN_SOURCE_AUDIT_REPORT.md`，零真实密钥泄露，零 `>= 1 MiB` 大文件），仓库维持 Private 待 O6 决策。

---

## 三、明确未验证边界（诚实标注，不可宣称已验证）

1. **原生 macOS 硬件/系统弹窗手点细节**：真实 WKWebView 窗口内手点系统选目录/保存对话框、鼠标实点助理电脑画面键鼠接管、跳转系统隐私设置弹窗、本机麦克风实录转写（注：本机 `/Applications/PiOS.app` 打包运行时已真机实测通过助理电脑冷启动自动开机截屏+画面票据+双向互传+接管/交回+关机、内置 Chrome 浏览器打开真实网页、Hindsight 1.3.0 语义记忆、macOS `/usr/bin/say` 播报与 10ms 打断、183 KB 大附件分页与 66.5% 缓存命中、定时任务触发、多人协作与反重力原生续聊，以及 25/25 浅深色/390px 窄屏视觉巡检）。
2. **线上特定付费通道与外发渠道**：Codex / Claude Code / OpenCode 真实付费在线多轮工具会话（Antigravity 与中转站均已真机实测闭环，其余三家已有完整离线自动化覆盖）；飞书 / Telegram / 钉钉外网机器人真实投递未实发。
3. **跨平台与分发**：Windows 与 Linux 真机未验（`win32_witness.rs` 与 Windows 执行后端当前为 fail-closed 预览槽位）；MiniSkydive `darwin-x64` 制品未验（保持 `awaiting_verified_binary` fail-closed）；A5 真机护栏中真实 OS 锁屏、GUI `AXSecureTextField` 焦点与生产 MCP 执行期间真人物理键鼠打断让权三项**未验证**（详见 `docs/MINISKYDIVE_PHASE2_REAL_MACHINE_REPORT.md`），且 Rust→Node 可信原生见证尚未接线，故应用生产执行路径仍默认未接通；Apple Developer 正式代码签名、公证（Notarization）、DMG/安装器与 O6 切公开仓库未执行。
4. **12-23 换装回归真机验活**：真实记录 `b7127a4b` 的恢复不属于离线验收，仍需在源话题核验恢复入口、队列与审计。
5. **真机已验与待现场手测项**：已换装固定证书签名新版 `/Applications/PiOS.app`（`131.85 MiB`，SHA-256 `05ed8ced...`），已真机实测通过：2.5–4s 干净启动双进程、SQLite `ok`、macOS 辅助功能/录屏权限零复弹（`nativeReady: true`）；官网实下校验解包 `sherpa-onnx` + `sensevoice-small` 并已启用本地高精度离线中文 ASR（热识别 `0.87–1.34s`）；连续语音操控 Chrome 搜索「刘青云」（`5.0–9.1s`）与 Google 翻译气泡下向下滚屏（`4.2s`）、真冷启动 TextEdit 新建文稿写中文「你好桌面操控测试」（`11.1s`）、Finder 容错「访答」并 `Cmd+T` 新建标签页（`7.3s` 零误弹确认）、系统设置硬拦 `sensitive_window`（`2.3s`）、终端高危命令暂停生成真实确认卡并语音提醒且拒绝返回 `owner_denied`（`3.8s`）、真人碰鼠让权 `human_takeover`。**已知限制与尚未真机手测**：macOS 自带计算器单次键盘事件仅接收首字符（小快模型视觉点小圆钮偶有偏移）；真实麦克风在 WKWebView 中的 `ScriptProcessorNode` 实录与 550ms VAD 截断、前端手点下载进度条与悬浮条「去确认」回前台、Paraformer（218 MB）实下实测、真实中转站/Responses 线上缓存命中率增量、大模型并发只读与 `pi.patch` 多文件实战、付费云端 TTS 音频流、`system_dialog_active` 弹窗引导、真实 OS 锁屏与真实 GUI `AXSecureTextField`。

---

## 四、后续规划（已对齐路线与远期项）

| 优先级 | 事项 | 说明 |
| --- | --- | --- |
| P0（已完成底座） | 专员真实代码仓 Git `worktree` 协作 + 长任务自主上限 + 单一附件入口 | 已打通专员独立分支读写/自动提交、组长 `task.git_diff`/`task.git_merge`/`task.git_rollback` 闭环、单轮 128 轮/256 次调用自主上限，并合并聊天「图片+传文件」为单一「附件」入口（坚持单入口、零重复按钮原则） |
| P0（已完成） | 新一代多智能体架构（第 2–4 步）+ 专员容错与软件透视调度 + 全仓 IME 防误发 | 已完整落地：1) 前台快模型与后台异步轻任务（`async_task.*` + 实时取消）；2) 熟活直通常设部门（`work.route`）与总控大脑按需唤醒、设置页前台/大脑模型路由卡（`ChatRoutesCard`）；3) 全层级直聊统一切换条（`ChatTargetBar`）与完全权限下直聊解禁本地读写/命令工具；4) 主聊天内嵌实时步骤/耗时条与紧凑交付摘要卡（`ChatWorkProgressStrip` + `work.progress`）；5) 柔性自我诊断三类归类与成长页优化提案审阅（`diagnosis.*` + `GrowthDiagnosisCard`）；6) 根治专员 `pi.*` 报错误冻全组 4 连环 Bug、新增主助理 `pi.missions.list`/`pi.mission.inspect`/`pi.mission.control` 受控透视调度、全通道注入 `AGENTS.md`/`.pios/agents/*.md`，以及全仓 macOS WebKit 中文输入法回车防误发 |
| P0（已完成） | 四合一顶层升级（前后台彻底解耦、全供应商统一额度自省底座与全局苹果极简 UI 重构） | 已完整落地并全绿合入 `main`：1) `front`/`brain` 并发解耦 + `pi.brain.supplement` 静默追加/转向 + 消除「补充上下文」正文拼接污染与历史气泡展示净化；2) CLI+API 统一六态额度快照模型、脱敏缓存、多账号隔离批量探测、API 响应头采集与 DeepSeek 余额探针、同渠道切号与冷却复探闭环及 `runtime.quota.refresh` 真刷新；3) 对总经理前台与总控大脑（直聊 + mission 态）开放 `pi.runtime.status`/`pi.runtime.probe`/`pi.runtime.account_ops`/`pi.diagnostics.recent`（深层脱敏、标准模式审批、跨模型换模硬拒绝）；4) 固化 `docs/DESIGN_LANGUAGE.md` 与 CSS 零重排静态门禁，逐屏重构交付展台、右侧现场、左侧栏、主对话/成员页签/成长页及设置统一多账号额度视图 |
| P0（已完成底座） | MiniSkydive Mac Phase 1 + GitHub 开源就绪（O1–O5） | 4 泳道零冲突合入 `main`：跨平台 `HostWitness`/`HostExecutionBackend`/`HostInputLease`、Rust 原生 macOS 探针与 Windows 槽位、MiniSkydive 钉版隔离安装与受控 4 工具适配（默认未接生产）、Apache-2.0 `LICENSE`/`NOTICE`、对外 `README.md`、6 步跟升 SOP、GitHub Actions CI、`check-secrets` 门禁及全历史安全体检；仓库维持 Private，O6 待统一测试后拍板 |
| P0（已完成） | 反重力多账号额度探测超时、文本态 429 自动切号与渠道故障自愈去误报（2026-12-24） | `quotaOnly` 并发直查 `login --status` + `usage --json`（总超时 35s/单步 20s，6 账号真机 23.3s 零超时 + 资格受限脱敏提示）；ACP 首包横幅拦截 429/资格/5xx 伪装文本并解析 `Resets in` 精确冷却同模型切号；单账号瞬时故障有限退避重试 + L0 自愈 + 同原因技术异常合并计 `occurrences` + 非老板自愈耗尽不再误报「需老板拍板」 |
| P0（已完成） | 「设置 › 模型与连接 › 账号与额度」方案 A（`4a4477f`） | 顶部 `scope="api-only"` 只留「全部实测刷新」与 API 余额摘要；官方订阅账号只在下方卡片显示一次，额度条、耗尽提示和「设为当前使用」首屏可见，同卡保留顺位和登录/退出。浅/深主题及窄屏无头 Chrome 核对 7 账号各 1 次，0 报错、0 横向溢出。 |
| P0（已完成） | 4 组隔离分支按序收口 + 聊天附件 50 件/50 MB | `3aa96199` → `efd77f5` 完成 4 组收口；`a1d25fd` 完成聊天附件统一 50 个/50 MB、视频抽帧/转码与画廊灯箱。 |
| P0（已完成；同仓恢复入队补丁待确认换装） | 多智能体调度治本、同仓自动排队（含暂停/取消恢复自动入队）、单组组长验真直交与执行器防假死（2026-12-24） | 彻底消除组长自愈 `ready()` 死锁、一次性 `incident.notified` 黑洞、`context_too_long` 误锁全项目与 `draining` 永久卡死（`drainMaxMs=20s`）；新增零成本纯代码体检 `mission-patrol.ts`（正常推进零唤醒大脑，失败先唤组长，组长熔断才受限唤大脑，长耗时温和提醒）、原子持久同仓 FIFO 队列 `repo-queue.ts`（支持新建、人工暂停恢复、取消恢复与组长恢复自动入队，守住老板工单/未核实副作用边界，前端区分「排队 #N」、`resumeAll` 防重发并提示顺位接力）；单组项目支持 `task.report({result,completeMission:true})` 原子直交结项；修复子进程退出后孙进程占管子导致 450s 假死并补齐反重力 75%/90% 上下文水位预警与未提交半成品只读透视；固化「一项目一新组」与开局按项目类型定制通用验真规则。全仓 958/958 + Rust 52/52 通过（底座已换装 `/Applications/PiOS.app`，同仓恢复入队小修待老板确认换装节奏）。 |
| P0（已完成并换装） | 第一波大升级：左侧栏降噪、右侧多功能多标签工作台与成长记忆合一（2026-12-25） | 后端新增语义去重合并/冲突覆写/静默自驱经验沉淀（严守软件提案与程序缺陷不自动生效、墓碑不可复活、公司软上限 24 条）与有界去重精准召回（零迁移）；前端彻底砍掉旧第四栏硬挤与默认全屏黑框，升级右侧可拖宽/宽幅展开多标签工作台（现场/待你确认/文档对比+直发意见/视频播放/图片画板/独立浏览器/助理电脑/配置 + 宽页自动收起 + `@container` 容器查询零重叠），合并「记忆与成长」4 分段中心并去重设置页；主包压至 **478.01 kB**，全仓 **972/972** + Rust **52/52** + 13 场景无头 Chrome 截图复核通过，已随 Wave 2 统一换装 `/Applications/PiOS.app`。 |
| P0（已完成并换装） | 第二波大升级：助理主动推送右侧 DIY 工作台内容与本地安全沙箱（2026-12-25） | 零云端依赖、零新依赖、零 SQLite 迁移：全角色开放 `pi.stage.present` 工具与 `stage.card` 实时流帧，支持结构化对比表（稳定分组/无障碍排序/差异筛选/复制）、纯 SVG 数据图表（柱/折/环/指标+数据明细）、5 类控件声明式交互推演（纯递归下降无 `eval` 实时求值并回发对话）、以及独立 `127.0.0.1` 256-bit 票据强 CSP 安全沙箱原型（`sandbox="allow-scripts"` 无 `allow-same-origin`、深浅色同步、视口/源码切换、草稿回填人工确认）；DIY 渲染器独立懒加载 `35.27 kB`，主包 `482.23 kB`，全仓 **983/983** + Rust **52/52** + 16 场景无头 Chrome 截图复核全过。 |
| P0（已完成并换装） | 底座四项治本、右侧双行工作台标签栏与仿 DSH 高命中提示缓存（2026-12-25） | 落地常设组目录 `StandingWorkspaceConflict` 硬拦截（允许 `reuse` 复用、拦 `new_domain` 不扣配额）、禁运行中侧车自退出/自换装、修复前台 `pi.diagnosis.record` 误露、`spin-guard` 区分真探索读与重复空转防误杀；实现仿 DSH 静态 `system`/排序 `tools`/互动直聊跨轮只增 `DirectDialogCache`/指纹尾部增量 `[上下文更新]`/128 KiB 折叠检查点/冷启动 `historyTurns` 回放与 DeepSeek `prompt_cache_hit_tokens` 解析（项目/任务仍单轮独立取最新态）；合入双行标签栏精简（`ee58f99`，0 动态标签单行 41px、有动态标签双行 77px，去冗余按钮，主包降至 `481.89 kB`）；全仓 **989/989** + Rust **52/52** + 无头 Chrome 复核全过并原子换装 `/Applications/PiOS.app` 开机验活。 |
| P0（已完成并换装） | 完整 Hindsight 1.3.0、可逆防误删记忆清理与派司全套 PiOS 自管完全权限（2026-12-25） | 零 SQLite 迁移、零新依赖：1) 打通 Hindsight 1.3.0 小组独立分库、自动整理与观察结论/反思（`observations`、`auto_consolidation`、`pi.memory_reflect`、`memory.hindsight.consolidate`），新增可逆防误删清理 `pi.memory_forget`（先查 ID、默认软停用随时可恢复且清 DSH 缓存，仅显式永久撤销写墓碑，停用/归档同步清理远端分库）；2) 面向派司非临时直聊开放 `pi.org.manage`、`pi.routine.manage`、`pi.app.manage` 覆盖全套 PiOS 自管（完全权限零弹窗、标准模式审批、允许接入新 stdio MCP 且禁重绑带凭据启动器，死守禁自提权、禁明文凭据、后台禁私自换模）；3) 前端补齐小组记忆一键停用/恢复开关、Hindsight「立即整理记忆」按钮与 6 项新工具中文标签（主包 `482.79 kB`）；全仓 **1002/1002** + Rust **52/52** + 无头 Chrome 4 场景全过并原子换装 `/Applications/PiOS.app` 完成双进程与隔离 Hindsight 验活。 |
| P0（受控制品链已完成，生产未接通） | MiniSkydive Mac Phase 2：路线 C 真机制品复验、清单/安装链与 A5 真机护栏诊断（2026-12-26） | 合入 `main`（`908c622` + `39594f6`）：裁定路线 C 并写进 SOP（对比 A/B/C）；固定 `v0.2.0`（`9cd2a19e...`）`darwin-arm64` DMG 64 位 SHA-256 与内嵌 `manifestSha256`，`miniSkydiveRelease()` 在 `darwin-arm64` 返回真实 asset，`darwin-x64`/Windows 继续 fail-closed；新增 `miniskydive-dmg.ts` 经隔离档真 DMG 提取与双次 MCP `initialize` 验通，4 工具护栏零旁路；A5 真机诊断验证 Carbon Secure Event Input 切换与 Quartz 空闲时钟/阈值拒因，诚实标注 OS 锁屏/GUI 密码框/生产 MCP 真人打断未验证；生产路径未接通故不换装 `/Applications/PiOS.app` |
| P0（已完成并换装） | 底座四项治本优化：按需查地图与分级门禁、反重力 1M 上下文、Rust 启动锁退避恢复与终态工作树清理（2026-12-28） | 零迁移、零新依赖：1) `AGENTS.md`/`brief-policies.ts`/`brief.ts`/`self-heal.ts` 禁止开工通读大文档与续跑重扫，专员仅跑定向单测与类型/静态检查、组长合入后统一跑全仓/Rust；2) `context-budget.ts` + `session.ts` 按模型族解锁 Antigravity `gemini-*` `1_000_000` 上下文窗口（`claude-*` `200_000`、未知 `160_000`）并动态对齐帧限；3) `session.rs` + `sidecar.rs` 增加首次启动 18.5s 阶梯退避（退出即时 Condvar 唤醒）、修复 `Slot::Failed` 后「重试连接」真拉起并保留旧身份替身校验、收口退出等待为 8s；4) `worker-worktree.ts` + `git-collab.ts` + `orchestrator.ts` 在完成/取消时自动清 worktree 目录（保留已合入 `rollbackRef` 与取消有提交分支的 `mission.restore` 复挂），并一次性清理 13 个历史陈旧工作树回收 `8.3 GB`。全仓 **1232/1232** + Rust **70/70** + Clippy 0 警告，主包 **308.21 kB**，已原子换装 `/Applications/PiOS.app` 验活。 |
| P0（已完成并换装） | 通用思维质疑架构重构与本机账号独占私有控台通道（2026-12-28） | 零迁移、零新依赖：1) 重构前台/总控大脑/组长/专员四层思维与质疑链（适用于任意领域项目）：前台遇复杂/设计/新功能/疑难/外部参考（含常设专长小组）经 `pi.brain.escalate(complex_analysis)` 唤醒总控大脑并传常设组上下文，大脑先验真与真实主路径验收，组长（`depth=1`）解锁 `task.report_blocker` 与专员共同支持前提打回质疑并唤醒总控大脑；2) 新增 POSIX 私有本机账号独占控台 `apps/desktop/owner-socket.ts`（`<dataDir>/ctl/` `0700`、`ctl.sock`/`ctl.json` `0600` + 每启动 256-bit 令牌、`timingSafeEqual`、禁 `internal.*`、复用宿主 `commandHandler` 与 `writer.lock`，不破网/浏览器隔离且对内部 Agent 读写双禁）与外部运维 CLI `scripts/pios-ctl.mjs`。全仓 **1237/1237** + Rust **70/70** + Clippy 0 警告，主包 **308.21 kB**，已原子换装 `/Applications/PiOS.app` 并实测 `pios-ctl.mjs` 连通验活。 |
| P0（已完成并经真机核心链路验证；最新 5 项打磨包待换装复测） | 路线 C 语音 + 视觉电脑操控架构级重做、6 项真机硬伤加固、全通道截图透传与 5 项打磨（2026-12-28） | 增量 SQLite `v15`、零新运行依赖、继续硬拒 `computer_delegate`：1) macOS 原生 `POST /v1/host-native`（SCK/JPEG、Retina/多屏映射、非抢焦 `NSPanel` 胶囊、全局 `Esc` 与主窗恢复、`0x50494F5353594E54` 物理让权、非文本框 AX 放宽、`pios_host_tap` 同步安装、`UserNotificationCenter` 系统弹窗硬拒 `system_dialog_active`、跨应用不断麦）；2) 废除 `offOnWire()` 开放全渠道多模态看图，新增 `tool-images.ts` 打通 MCP + Pi SDK + 直连四协议对 `pi.host.screen`/`host.screen` 真实截图透传与 >2 轮旧图清理；3) 三入口汇合 `host-action-executor.ts` 共用租约与三级风控（批准高危卡片后 PiOS 抢焦自动冷却切回目标窗复验、复合口令不误伤常规动作、全回车/删除/支付/外发强确认），并打磨连续语音 `parseVoicePlan`/`isPureHostVoiceIntent`/`createFastDecoder`、指针动作默认主屏 `"primary"` 与空闲停止不误锁急停；4) 设置归口 6 组并清旧文案。全仓 **1272/1272** + Rust **87/87** + Clippy 0 警告，主包 **308.77 kB**；真机已验主对话计算器点击 `7+8=15`、TextEdit 中文输入、强确认切回换行、非抢焦胶囊及本机 **7/7** 款看图模型 ±1px 定位摸底。 |
| P0（已完成并固定证书换装真机验活） | 全站减负苹果级动效 + 全协议关思考共享缓存 + 虚拟 AI 光标与屏幕历史回看 + 语音打电话体验重构与多进程 Chrome 激活修复（2026-12-28） | 零迁移、零新运行依赖：1) 前端完成全站 GPU 动效与图标减负（43 份 CSS 零重排、Chrome 60 fps 零掉帧）并改版为默认连续语音通话 + 自动朗读（修复 `proactive-ack-` 误标系统通知导致的静音断链，播报暂停收音防回声、一键打断、真实等云端音频播完，设置副标题改为「语音通话操控视觉模型（连续语音操控专用）」）；2) 全 5 类 API 协议开放 `"off"` 关闭思考与共享只追加缓存、`host_overlay.m` 虚拟 `↖ AI` 光标与青色涟漪、默认开启 `<dataDir>/screen-history` 与 `pi.host.history` 回看及跨应用 `Stop::Human` 死锁修复；3) 后端语音通话移除问号判失败、注入近期同话题通话与常设组、开放 `pi.brain.escalate`/`pi.async_task.*`/`pi.mission.control` 与质疑策略（禁直操/外发/代批），支持多行 JSON、非操控口语兜底、零副作用单次格式纠偏、切应用 3×250ms 瞬变重试及多实例 Chrome 优先激活可见正常窗。离线全门禁通过（主包 **312.14 kB**，Rust **89/89** + Clippy 0 警告），固定证书换装 `/Applications/PiOS.app` 真机实测 4 句连续通话与打开多实例 Chrome + `macos_say` 播报全过。 |
| P0（已完成并固定证书换装真机验活） | 语音静音/保活断线稳定性治理与全渠道提示词缓存 4 处补齐（2026-12-29） | 零迁移、零新运行依赖：1) 前端修复同步连接风暴、TTS 并发播报自掐竞态（改用非自掐停旧播新与 `cancelled` 静默收尾）、拿到 `scope` 即启动防重叠保活、终态首错即 `stream_lost` 而瞬态允许 1 次抖动连败 2 次 fail-closed、等回复落盘先暂停收音配 1500ms 兜底、空终态不清待播报队列；2) Rust 与后端放宽普通语音超时 `500ms -> 2s`、侧车存活单次超时不注销会话、IPC 连接上限 `32 -> 64`、云端播报前先停旧本机播报；3) 缓存补齐 Antigravity/OpenCode ACP 缓存读写与思考 Token 统计及上下文水位计入、Anthropic 末块支持图片缓存断点、直聊 `DirectDialogCache` 上限 `160 KB -> 512 KB`、语音视觉历史图 `4 -> 6` 张。全仓离线门禁 **1,309/1,309** + Rust **89/89** + Clippy 0 警告（主包 **313.00 kB**），固定证书换装 `/Applications/PiOS.app` 真机实测 16 并发快照保活、并发 `voice.speak` 防自掐与 2 轮连续语音通话全通。 |
| P0（已完成并固定证书换装验活） | PiOS Harness 架构优化第一期（借鉴开源 Codex · 2026-12-29） | 零迁移、零新运行依赖：1) 纯只读工具批真并发执行与按原序回报 + 写/审批/焦点敏感/导入票据工具 FIFO RW 锁严格串行；2) 新增两阶段原子多文件结构化补丁工具 `pi.patch`（`edit`/`create`/`delete`/`rename`、`O_NOFOLLOW` + 防软硬链/路径穿越/敏感文件、摘要脱敏、前端 30 项默认全工具对齐）；3) 系统提示词与工具目录瘦身（清 5 处重复安全套话与双份规则、按角色能力条件化注入展示/记忆/人事段落）；4) 新增三态 `promptCacheKeyMode`（`auto` 自动为 OpenAI 兼容 HTTPS 中转站 GPT/o/codex 发缓存粘性键并避开 DeepSeek/非 OpenAI 网关/内网）、Responses 缓存计数字段兼容与前端协议引导/三态分段控件（主包 **313.00 kB**）。全仓串行 1,324/1,325 + `context-handoff` 独立 7/7、Rust **89/89** + Clippy 0 警告，固定证书换装 `/Applications/PiOS.app` 验活。 |
| P0（已完成并固定证书换装真机 7 场景跑透） | PiOS 语音操控电脑全链路 V2 重构与内置离线高精度中文 ASR 引擎（2026-12-29） | 零迁移、零新运行依赖：1) 快速单步主循环 + 同轮最多 3 步 FIFO 队列、`open_url` 编码直达、外接屏像素坐标投影、防上下文投毒与模型/用户纠偏提示隔离、滚屏/快捷键/同音字安全兼容；2) 原生层全量已装中文应用名匹配、冷启动焦点竞态容错、同进程多窗/气泡（如 Chrome 翻译气泡）放行、普通桌面软件日常回车与无害快捷键直通、高危等待 90s 语音提醒与悬浮条「去确认」一键回前台；3) 内置零 Python 依赖 `sherpa-onnx` v2.0.4 与 SenseVoice Small（158 MB）/ Paraformer（218 MB）一键按需下载与离线识别，前后端补齐 16kHz PCM16 话前环形缓冲 + 550ms VAD 录音与主区设置卡（主包 **317.24 kB**）。全仓 **1,356/1,356** + Rust **92/92** + Clippy 0 警告，固定证书换装 `/Applications/PiOS.app` 真机实测离线中文识别、Chrome 搜索与气泡下滚屏、冷启动 TextEdit、Finder 新标签、系统设置硬拦与终端高危确认拒绝全部跑通。 |
| P1（下一阶段紧接推进） | Windows 原生视觉操控与桌面适配 | 老板 2026-12-28/29 明确排期：macOS 语音操控 V2 真机验收收口后紧接着落地 Windows 原生截屏/输入/护栏/虚拟光标/跨应用适配与离线测试 |
| P2（按需排期） | PiOS Harness 架构优化第二期（常驻交互终端池与跨厂商关键结论跨压缩保留） | 待第一期实战体感反馈后决定是否启动：会话级常驻终端与后台长命令管理、跨厂商通用的关键工具结论跨压缩保留 |
| P2（已定案按需排期） | 语音实时双向流可选槽位（Realtime / Live 语音流） | 本地离线高精度中文模型（SenseVoice Small / Paraformer）已于 2026-12-29 落地；实时双向语音流保留为后期模型配置可选槽位 |
| P1 | MiniSkydive 生产路径启用（原生见证桥接与现场三项验收） & O6 开源公开决策 | 补齐 Rust→Node 可信原生见证桥接、`darwin-x64` 制品复验，以及本人参与的真实 OS 锁屏/GUI `AXSecureTextField`/生产 MCP 物理打断让权三项现场验收后再接通生产入口并离线打包换装；由老板决定 O6 是否执行 `git filter-repo` 历史路径清洗并切换公开仓库 |
| P1 | 飞书 / Telegram 外网实发验证 | 待用户配置真实机器人 Webhook 后实测代理出口与消息送达 |
| P2 | 微信 / 邮箱接入（如产品确认需求） | 尚未设计，须先确认协议边界、隐私策略与审批红线后再立项 |
| P2 | 正式发布链路 | Apple Developer 证书签名与公证、DMG 封装、正式 Release 二进制与三方完整许可物料随包核对 |
| P3 | Windows / Linux 真机适配与验证 | 核验权限模型、沙箱/代理强制限网能力、驱动与桌面容器兼容 |

---

## 五、明确永久取消与暂停项（严禁私自恢复）

- **永久取消**：预算 / 配额 / 花销控制模块（界面与后端均已彻底清除，严禁重新引入）。
- **永久取消**：Gemini 网页逆向接入。
- **暂缓不动**：暂不重建 GHCR 容器镜像；暂不铺开远程手机配对功能。
- **架构禁区**：严禁修改或分叉 `node_modules/@earendil-works/*`；严禁在 `packages/pi-adapter/src/` 之外导入 Pi SDK；严禁擅自新增运行期 npm/Cargo 依赖；严禁修改既有 v1–v14 SQLite 迁移历史；严禁系统或模型私自换模型；设置页严守 6 个一级入口；单文件严守 ≤ 600 行、零 `any`、零 `dangerouslySetInnerHTML`。
