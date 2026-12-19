# PiOS（派司）· 产品现状、路线图与红线清单

更新日期：2026-12-20｜主分支：`main`（远端 `https://github.com/MyMiMang/pios.git`）

本文档明确区分**已合流并验证能力**、**明确未验证边界**、**后续待办规划**与**永久取消/暂停项**，避免新接手开发者或 Agent 重复返工、踩踏红线或将设计项误判为已上线能力。

---

## 一、版本与交付现状

| 维度 | 当前事实 |
| --- | --- |
| 公开正式分发版 | **暂无公开签名/公证安装包**（未开启自动更新，未配置 Apple Developer 公证与 GitHub Release 分发） |
| 本地主线与装机候选版 | `main` 分支已完成 **M1–M14 + Milestone C + Phase 1–4 + 真机验收修复 + 全栈深度审计根治修复 + 架构升级第 1–3 阶段（三层监管真状态机、抗断连传输加固、42k 硬不变量、经理大成品真验收、全协议提示词缓存与检查点折叠、四大官方 CLI 原生续聊、卡点主动求助与活空转看门狗升级、Git 独立分支门禁合并回退、建组预配卡、透明只读成果展台及组织驾驶舱总览）**；本机已离线构建并原子替换 `/Applications/PiOS.app`（arm64 本地 ad-hoc 签名），与远端 `origin/main` 完全同步 |
| 核心执行底座 | 官方无改版 `@earendil-works/pi-coding-agent@1.10.0` + `@earendil-works/pi-ai@1.10.0`，统一收口于 `packages/pi-adapter/` |
| 数据库模式版本 | SQLite `v8`（8 个不可变迁移校验和，含 v7 `full_access_state` 及 v8 `incidents`、`run_heartbeats`、`task_reassignments` STRICT 表） |
| 自动化门禁状态 | Node `v24.20.0` 全量单测 **469/469**、Rust 侧车 **17/17**、Clippy 0 警告、静态（487 文件）/隔离（482 文件）/类型/前端构建全绿；含卡点求助/活空转/Git 分支合并回退 3 项与前端组织驾驶舱 3 项回归 |

---

## 二、已实现并验收通过的能力矩阵

### 1. 底座、隔离与安全（M1–M4、M14）
- 物理隔离数据根、OS 独占写锁（`writer.lock`）、双向 HMAC 握手与业务命令验签（`verify_sidecar` / `company_command`）。
- 三层协作账本（公司 → 部门/小组长 → 成员）、三层上级监管真状态机（单员工普通故障不冻死并行同事、持久化 `incidents` 工单自动唤醒部门经理重派/改派/取消/升级至总经理/老板、`run_heartbeats` 与 5 秒周期看门狗隔离失联运行与重启工单恢复）、单次审批票据、精准单停排空、未知副作用核实、不可变版本成品与统一 Diff。
- 一键完全权限（`permissions.full.get/set`）：原子快照与还原、合规操作自动放行审计，**四条硬底线永不松口**（外发与提问仍须确认；锁屏/密码框、敏感凭据、双产品隔离、网站登录/验证码硬拦截）。

### 2. 模型、CLI、Pi SDK 与工具链（M3、M7a、M11a、Milestone C、Phase 1–4）
- 8 厂商直连 API 预设 + 自定义中转站原地编辑/模型发现/连通测试；同渠道多账号自动切号、冷却倒计时与手动清冷却。
- 上游 5xx / 断流底层加固与精准有界重连：直连与代理隧道 socket 统一开启 TCP Keep-Alive（15 秒）与 NoDelay，按思考深度放宽首包等待（高 240s / 极高与最大 420s）并在首字节后切换 SSE 读空闲续期，细化 `connection_reset`/`socket_timeout`/`tls_error`/`proxy_unavailable`/`upstream_unavailable` 错误码，单轮未吐字且无本轮工具副作用时最多原地重试 2 次、零工具重放、`tls_error`/`proxy_unavailable` 绝不重试且绝不绕过固定代理。
- 经理大成品真验收与 Antigravity 42k 预算硬不变量：新增扁平只读分页工具 `artifact.read`（同项目责任树 ACL、UTF-8 边界分页、二进制保护），`> 8 KiB` 文本成品须当前运行读过才允许 `artifact.review`；Antigravity 简报全字段多阶段收缩严守 42k 硬不变量，超限明确抛出 `context_budget_exceeded`。
- 零降智提示词缓存与工具循环效率：OpenAI Responses 与官方 OpenAI 稳定附带会话级 `prompt_cache_key`（第三方兼容网关保守安全），Anthropic 自动在系统前缀、最后一条工具与最新用户块加 `ephemeral` 断点（严格 ≤ 3 个，不污染原对话）；四协议解析汇总 `cachedInputTokens`/`cacheWriteTokens` 并透传至 Pi SDK 与前端回执透明体检；多轮工具循环采用 32 KiB 检查点批量折叠旧大日志（未超阈值前缀逐字节稳定保缓存，最近两轮完整保留），并对连续只读空转注入非阻塞提醒。
- 建常设小组可编辑预配卡：支持 3 套实用预设模板与空白自定义、一次预配组长及 0–4 位初始成员（支持按岗位独立选模型与思考档位省额度）、只读联动展示当前全局「完全权限」生效状态，局部失败时支持仅重试剩余成员。
- 四大官方 CLI 同话题原生续聊与缓存回显：实例内 64 条受管隔离会话租约，支持 Codex `thread/resume`、Claude Code 隔离 `CLAUDE_CONFIG_DIR` `--resume` 与 ACP `session/load`，成功续聊仅发增量简报、失败自动无损回退完整简报新会话，翻篇/换号/切模/临时问答严格隔离绝不串台，并透传真实缓存读写字数。
- 透明只读成果展台：彻底移除阻断老板流程的「确认验收」按钮，集中呈现内部复核状态、复核意见、验收标准、多版本演进时间轴（随时切回历史版只读查看/看前后 Diff/本地导出作回退备份），想调整直接回聊天告知派司。
- 防假活跃空转、Git 独立分支门禁合并与组织驾驶舱：新增员工主动求助工具 `task.report_blocker` 秒唤直属经理（不冻并行同事）；只读空转在提醒后仍持续空转时自动触发 `read_only_spin` 唤醒经理救场；新增零依赖本地 Git 协作模块（独立 `worktree` 分支、差异审验、门禁前校验、`refs/pios/rollback/*` 本地回退点与一键回退、冲突自动中止，及非 Git 目录防重叠分区）；小组页顶部新增只读组织运行驾驶舱总览条并补齐 4 条新中文提示。
- DeepSeek / OpenAI 兼容多轮工具调用根治加固：`reasoning_content` 捕获回传不泄正文、网关怪癖容错、工具输出 ≤ 32 KiB 截断与有界 1 次伪工具纠偏。
- 四大官方 CLI（Antigravity / Codex / Claude Code / OpenCode）独立受管安装、隔离档案登录、真实账号识别与官方只读额度展示（Antigravity 全路径注入 `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1` 根除 macOS 钥匙串弹窗；MCP 桥放行全部合法 JSON-RPC `notifications/*` 返回 `202` 根除断连，并对单轮并发 `tools/call` 串行排队防 `!busy` 撞锁；ACP `session/new` 注入 `_meta.antigravity.systemPrompt.append` 与 `eagerMcpServers: ["pios"]`，`session/request_permission` 同时精确放行 Eager `mcp_pios_*` 与 Lazy `call_mcp_tool` 的 `pios` 白名单调用并严拒 CLI 内置工具，空回时同会话最多自动纠偏 2 次，60k 字符预算动态裁剪历史与附件）。
- 官方无改版 Pi SDK 全能力：持久化会话话题管理（含重命名/删除与翻篇同步）、运行中停止/插话/排队追问、全对话区文件与图片拖拽导入、聊天附件首屏放宽（非反重力 128 KiB/192 KiB、反重力 64 KiB/96 KiB 且严守 42k 动态上限）+ 免审批分段只读工具 `pi.attachment.read`（未绑工作目录亦可分页读完大文档并严格按话题/角色隔离）、`/` 技能与模板自动补全、派司直达工作区安全工具（含 Finder 极简 `PATH` 补齐）、工作区 `AGENTS.md`/`CLAUDE.md` 自动识别、多文件技能包/ZIP 导入与源码文本预览、提示词模板与私有 stdio MCP + `tool_search`。

### 3. 电脑能力、记忆引擎与协作界面（M5、M6、M9a、M12–M13、Phase 2–4）
- 独立内置浏览器（隔离档案、挑战挂起与人工接管、内存态实时 JPEG 预览 `browser.frame`）。
- 独立助理电脑（固定 Docker 镜像 `trycua/cua-ubuntu:0.2.0`、按需自动开机、回环画面代理与 WKWebView 纯 TS SHA-256 兼容修复、零宿主目录挂载双向文件互传 `desktop.files.*`）。
- 本机操控独立驱动（`CuaDriver 0.76.3` 受管安装与完整性异常准确文案）+ macOS 辅助功能/屏幕录制原生只读权限探测与系统设置深链。
- Hindsight 1.3.0 本地/远程语义记忆引擎：三层记忆与永久墓碑撤销、隐私声明硬核验（`1.3.0` + `llm_trace:false`）、安装期间 600ms 真实目录字节上报与「处理中…」防假卡死、安装中锁定来源与代理、同步中先断桥接 + `drain=2` + 有限重试停机零残留。
- 6 项极简全屏设置工作台（常规 / 模型与连接 / 工具与电脑 / 技能与模板 / 记忆与数据 / 关于 PiOS），深浅色全页面验收通过；支持原生目录选择/原生保存文件/外链打开系统浏览器、29 种精细中文错误提示（含 12 项传输/监管细化错误）与中性取消态、主台与小组页只读监管态势/实时心跳/改派徽章与升级工单提示（零阻断老板验收按钮）、小组直聊持久化与稳定归属、成长一键有依据复盘、定时任务结算自动推送带 query 的 Webhook/飞书/Telegram、以及真实 macOS `say`（`Tingting` + 冷启动防竞态即时停止）。

---

## 三、明确未验证边界（诚实标注，不可宣称已验证）

1. **原生 macOS GUI 手动交互细节**：真实 WKWebView 窗口内手点原生选目录/保存对话框、鼠标实点助理电脑画面接管、跳转系统隐私设置弹窗、本机麦克风实录转写（已通过打包运行时验证真实 macOS `/usr/bin/say` 播报与冷启动/活跃态 2ms 打断，以及无头 Chrome CDP 验证全对话区拖放 `.md`、防跳转与 `/` 自动补全）。
2. **线上特定通道**：DeepSeek / Codex / Claude Code / OpenCode 真实付费在线多轮工具会话（Antigravity 1.6.0 已通过真实 20 工具并发在线 E2E，实机 GUI 窗口待用户直接点测）；钉钉/飞书/Telegram 外网实机投递未实发。
3. **跨平台与分发**：Windows 与 Linux 真机未验；Apple Developer 正式代码签名、公证（Notarization）、DMG/安装器与多平台 CI 分发未做。
4. **前端构建告警**：Vite 主包约 `792 kB`（gzip `232 kB`），存在 >500 kB chunk 提示，尚未做路由/面板懒加载拆包（不影响运行）。

---

## 四、后续待办与优先级建议（尚未开工）

| 优先级 | 事项 | 说明 |
| --- | --- | --- |
| P0 | 跨渠道/真实账号端到端持续压测与体验精修 | 结合真机多账号/多小组实战持续优化交互细节与稳定性 |
| P1 | 架构升级第 4–5 阶段扩展：桌面/浏览器/记忆跨部门闭环精进与前端按需拆包 | 消除 Vite >500 kB chunk 告警，持续打磨跨部门协作与记忆成长体验 |
| P1 | DeepSeek 真实中转/官方账号工具调用复测 | 待上游恢复或换稳定 DeepSeek 密钥后补一次真实多轮工具实测 |
| P1 | 原生 GUI 实点收口 | 人工/实机点测 WKWebView 助理电脑键鼠接管、系统隐私设置深链跳转、语音播报/录音 |
| P1 | 飞书 / Telegram 外网实发验证 | 用真实机器人 Webhook 验通加密配置、代理出口与实际送达 |
| P2 | 前端主包按需拆包 | 将设置工作台、文件预览等重面板做动态导入，消除 Vite >500 kB 告警 |
| P2 | 微信 / 邮箱接入（如产品确认需求） | 尚未设计，须先确认协议边界、隐私策略与审批红线后再立项 |
| P2 | 正式发布链路 | Apple Developer 证书签名与公证、DMG 封装、第三方完整 LICENSE/NOTICE 物料核对 |
| P3 | Windows / Linux 真机适配与验证 | 核验权限模型、沙箱/代理强制限网能力、驱动与桌面容器兼容 |

---

## 五、明确永久取消与暂停项（严禁私自恢复）

- **永久取消**：预算 / 配额 / 花销控制模块（界面与后端均已彻底清除，严禁重新引入）。
- **永久取消**：Gemini 网页逆向接入。
- **暂缓不动**：暂不重建 GHCR 容器镜像；暂不铺开远程手机配对功能。
- **架构禁区**：严禁修改或分叉 `node_modules/@earendil-works/*`；严禁在 `packages/pi-adapter/src/` 之外导入 Pi SDK；严禁擅自新增运行期 npm/Cargo 依赖；严禁修改既有 v1–v8 SQLite 迁移历史；设置页严守 6 个一级入口；单文件严守 ≤ 600 行、零 `any`、零 `dangerouslySetInnerHTML`。
