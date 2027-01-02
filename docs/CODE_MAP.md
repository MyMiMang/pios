# PiOS 仓内代码地图

| 校验字段 | 值 |
| --- | --- |
| `lastVerifiedCommit` | `main@07533b7`（2027-01-01 更新四泳道全量复查、治本修复与两轮非作者独立终验 PASS） |
| `lastVerifiedDate` | `2027-01-02` |
| 维护责任人 | PiOS 架构总管／对应波次组长；专员按图定位并报告失效 |

## 1. 先读、派单与维护

- **组长派单前**：按需检索本图和源码，在子任务说明中直接写明入口落点、接口契约、独占可写文件与定向单测；**禁止要求专员先通读 `HANDOFF`/`ARCHITECTURE`/`CODE_MAP` 等整篇大文档**。全仓 `npm run check`、桌面资源与 Rust 验证由组长合入主工作区后统一执行一次。
- **专员开工前**：读 `AGENTS.md` 与派单指定落点（及直接相关 1–2 个文件）；本图与 `docs/ARCHITECTURE.md`、`docs/DESIGN_LANGUAGE.md`、`docs/HANDOFF.md` 均作**按关键词按需查阅的字典**，严禁开工前全文通读大文档或盲翻全仓；续跑（`attempt > 1`）严禁重读文档或重扫仓库，直接按 `nextStep` 继续；自检仅跑本次改动相关定向单测、`typecheck` 与 `check:static`（非 Rust 改动禁在 worktree 跑 `cargo`）。
- **编制与并行**：按职能建常设岗，不为单任务或任务编号建岗；需并行时同岗多任务并发，每条任务独占文件白名单与 Git worktree；同仓不同维护项目仍按仓根串行。
- **更新时机**：增加、迁移、删除或改变核心模块、路由、状态机、前端核心组件，或主数据流／架构在总装合入时，组长须同一波核对路径、入口、测试与边界，并同步刷新本图及校验头。
- **怎么校验**：以 `git ls-files` 验证受版本控制的路径，对照调用／投影／回归断言；`lastVerifiedCommit` 指已核对的源码提交，不要求填包含本文件自身改动的提交。
- **失效标记**：专员发现路径、职责或测试和源码不符时，在交付写 `[CODE_MAP_STALE: 文件/条目与现状差异]`；若暂不能修，组长可先标 `[STALE]`，本波总装时修正并去标。
- **边界**：本图指路，不扩大当前派单权限。模块登记与来源不在此重复，见 `docs/MODULES.md`；换装与验活只认本波实际结果，见 `docs/HANDOFF.md`。

## 2. 一张图看分层

```text
用户交互：console → Tauri 壳 → 验证后的 desktop TS sidecar
项目指令：desktop commands / gateway → company 状态、审批和成品
尝试执行：desktop orchestrator → runtime → pi-adapter / 模型通道
工具执行：desktop gateway → tools → platform 或受控外部驱动
状态回显：company 投影 / desktop 订阅 → console 状态 → 聊天 / 工作台
```

| 目录 | 一句话职责 | 先从这里读 |
| --- | --- | --- |
| `packages/contracts/` | 公司、协议、品牌、命令和投影的共享类型与只读清单 | `packages/contracts/src/index.ts` |
| `packages/company/` | 账本、责任树、项目、尝试、审批和成品，不依赖 UI 或模型执行器 | `packages/company/src/index.ts` |
| `packages/runtime/` | 模型路由、账号能力、尝试会话、直接请求和 CLI 会话池 | `packages/runtime/src/index.ts` |
| `packages/tools/` | 工具能力、边界和执行驱动；不拥有项目状态机 | `packages/tools/src/index.ts` |
| `packages/pi-adapter/` | Pi SDK 收口、提示/工具桥、会话执行与技能包 | `packages/pi-adapter/src/index.ts` |
| `packages/platform/` | 本机 IPC、存储、Git、受管子进程等底座 | `packages/platform/src/index.ts` |
| `packages/learning/` | 学习事实清洗、约束、回放与语义层适配 | `packages/learning/src/index.ts` |
| `apps/desktop/` | TS 宿主与 sidecar，把账本、模型与工具编排成一个应用 | `apps/desktop/sidecar.ts` |
| `apps/desktop/src-tauri/` | Rust 桌面壳、本机验证与 sidecar 生命周期、应用打包 | `apps/desktop/src-tauri/src/main.rs` |
| `apps/console/src/` | WebView 前端、交互和视图投影；不权威改写账本 | `apps/console/src/App.tsx` |
| `scripts/` | 静态门禁、隔离检查、离线测试、桌面资源暂存 | `package.json` |
| `test/` | 离线跨包回归与本地 mock/fixture | `scripts/test.mjs` |

## 3. 常见改动落点速查表

| 改什么 | 第一落点 | 接着核对 | 代表性回归 |
| --- | --- | --- | --- |
| 分级信任授权、原生通知/角标、`⌘K` 命令面板与对话 `@` 引用 | `apps/desktop/approval-trust.ts`、`apps/desktop/chat-approvals.ts`、`apps/desktop/src-tauri/src/native_notify.rs`、`apps/console/src/api/command-palette.ts`、`apps/console/src/components/{ApprovalTrustStrip,CommandPalette,ChatMentionMenu}.tsx`、`apps/console/src/state/{useDesktopAlerts,useGlobalShortcuts,useComposerMentions,useWorkbenchPaletteAndAlerts}.ts`、`apps/console/src/styles/command-palette.css` | `packages/contracts/src/{pi-features,commands}.ts`、`packages/company/src/{approvals,tools}.ts`、`apps/desktop/{tool-dispatch,commands,host,orchestrator}.ts`、`apps/desktop/src-tauri/src/{main,business}.rs`、`apps/console/src/components/{ChatApprovalInline,OwnerPendingPanel,ChatCards,ChatMessageQuote,ChatMessageList,ChatComposer,OrcaTopBar}.tsx`；严守高危命令/外发/本机操控/`forceConfirm` 绝不批量放行、策略变更与重启自动失效、通知失焦限流零新 Cargo 依赖 | `test/approval-trust-and-grants.test.ts`、`test/console-collab-wave1.test.ts` |
| 角色独立头像、视觉降噪、跨小组任务看板与中断工具自愈上下文 | `apps/desktop/role-avatars.ts`、`packages/runtime/src/tool-conclusions.ts`、`apps/console/src/api/{role-avatars,mission-board-format}.ts`、`apps/console/src/components/{RoleAvatar,RoleAvatarContext,RoleAvatarGlyphs,MemberAvatarStrip,LiveActivityPill,MissionKanbanView}.tsx`、`apps/console/src/styles/{role-avatars,mission-board}.css` | `packages/contracts/src/pi-features.ts`、`packages/runtime/src/session.ts`、`apps/desktop/{commands,host,gateway,context-handoff,supervisor,self-heal,orchestrator}.ts`、`apps/console/src/{App.tsx,components/{OrcaSidebar,OrcaTopBar,OrcaInspectorConfigTab,GlobalMissionsBoard,ActiveWorkSummaryBar,ChatMissionProgressCard,ChatMessageList,ChatCards,DepartmentManageDialogs,ToolTraceBlock}.tsx}`；头像偏好原子存 `<writerRoot>/run/role-avatars.json`（零迁移，桌面与远程端同步），看板为中栏宽标签 `view:board`（仅正式项目，不改右栏 5 固定标签），中断在途工具现场经 `interrupted_context` 注入自愈续跑且不绕过 `unknown_effects` 闸门 | `test/role-avatars-and-interrupted-resume.test.ts`、`test/console-avatars-and-mission-board.test.ts`、`test/self-heal-orchestrator-e2e.test.ts` |
| 主对话与小组顶部单行“正在干的活”摘要 | `apps/console/src/components/ActiveWorkSummaryBar.tsx`、`apps/console/src/components/ChatView.tsx`、`apps/console/src/components/DepartmentMissionBanner.tsx`、`apps/console/src/styles/active-work-summary.css` | `apps/console/src/api/work-tray-format.ts`、`apps/console/src/components/OrcaTopBar.tsx`、`apps/console/src/App.tsx`；无活跃任务时零占位（`0px`），多条任务默认单行可展开、动作不在多处重复 | `test/console-top-summary-and-compact-receipt.test.ts`、`test/console-orca-workbench-and-settings.test.ts`、`test/console-role-worklog-and-live-progress.test.ts` |
| 对话流的紧凑结项回执与去重复 | `apps/console/src/components/ChatMessageList.tsx`、`apps/console/src/components/ChatCards.tsx`、`apps/console/src/api/completion-receipt-format.ts` | `apps/console/src/api/agent-chat-merge.ts`、`apps/console/src/styles/phase2.css`；四要素紧凑回执默认折叠核验原文，移除消息流重复大号项目状态卡，保留审批/未核实卡，历史与操控归右侧现场 | `test/console-top-summary-and-compact-receipt.test.ts`、`test/console-mission-completion-receipt.test.ts`、`test/console-stale-cards-and-retry-errors.test.ts` |
| 前台主动提醒、事件跟进、防打扰与记忆防误抓 | `apps/desktop/proactive-engine.ts`、`apps/desktop/proactive-nlp.ts`、`apps/desktop/proactive-tools.ts`、`packages/company/src/proactive.ts`、`apps/console/src/components/ProactiveRemindersSection.tsx` | `packages/contracts/src/proactive.ts`、`packages/company/src/schema-v14.ts`、`apps/desktop/auto-memory.ts`、`apps/desktop/host.ts`、`apps/console/src/state/useProactiveActions.ts`、`apps/console/src/components/ChatMessageList.tsx`、`apps/console/src/styles/proactive.css`；触发前零模型调用、不写入长期记忆 | `test/proactive-ledger-and-nlp.test.ts`、`test/proactive-engine.test.ts`、`test/console-proactive.test.ts` |
| 右侧工作台、现场、历史与操控 | `apps/console/src/components/OrcaInspector.tsx`、`apps/console/src/components/StageSceneTab.tsx` | `apps/console/src/components/OrcaStageBar.tsx`、`apps/console/src/components/ClosedCardsHistoryDisclosure.tsx`、`apps/console/src/components/StagePanel.tsx` | `test/console-unified-three-column-stage.test.ts` |
| Meta Muse 登录、探测、配额、ACP 与前端预设 | `packages/runtime/src/{muse,cli-probe,cli-models,cli-quota,discovery}.ts`、`apps/console/src/api/{catalog,model-presets}.ts` | `packages/platform/src/{managed-install.ts,managed-releases.json}`、`apps/console/src/components/{ModelPickerPopover,SettingsModelsPanel,ApiChannelComposer}.tsx`、`apps/desktop/src-tauri/src/sidecar.rs` | `test/muse-cli-integration.test.ts`、`test/console-muse-channel.test.ts` |
| 同岗 CLI 并行、续聊或交棒 | `apps/desktop/orchestrator.ts`、`apps/desktop/prompt-layout.ts` | `packages/runtime/src/cli-session-pool.ts`、`packages/runtime/src/session.ts`、`apps/desktop/context-handoff.ts` | `test/same-role-parallel-and-cache-key.test.ts`、`test/phase2c-cli-session-reuse.test.ts`、`test/context-handoff.test.ts` |
| Antigravity ACP 桥接挂载不变量、回包容错与无感重建自愈 | `packages/runtime/src/bridge-lease.ts`、`packages/runtime/src/mcp.ts`、`packages/runtime/src/acp.ts`、`packages/runtime/src/cli-child.ts`、`packages/runtime/src/cli-session-pool.ts` | `apps/desktop/{dispatch,self-heal}.ts`、`packages/company/src/incidents.ts`；`BridgeLease` 要求 `initialize`+`notifications/initialized`+`tools/list` 校验 `canonicalToolsHash` 方可激活；换端口 `session/load` 未挂载或运行期检出 `unknown tool` 时排空旧桥并限一次冷重建（有 delta/副作用绝不重放，纯换行首片安全等待判别、非空白正常前缀即时下发）；`acp_bridge_unmounted`/`acp_unknown_tool` 归软故障 | `test/bridge-ready.test.ts`、`test/acp-invalid-payload-recovery.test.ts`、`test/antigravity-failover-and-self-heal.test.ts`、`test/runtime-acp-mcp-recovery.test.ts` |
| 直连请求前缀缓存、粘性键与回放界限 | `apps/desktop/prompt-layout.ts`、`packages/runtime/src/{api-request,api-response,catalog}.ts` | `packages/pi-adapter/src/dialog-prefix.ts`、`packages/contracts/src/runtime.ts`、`apps/console/src/components/{ApiChannelEditParts,ApiChannelComposer,ApiChannelEditor}.tsx`；`shouldSendPromptCacheKey` 在 `auto` 模式下为 OpenAI 兼容 HTTPS 中转站的 GPT/o/codex 模型自动启用 `prompt_cache_key`（自动排除 DeepSeek/非 OpenAI 网关/内网），支持三态 `auto`/`enabled`/`disabled` | `test/same-role-parallel-and-cache-key.test.ts`、`test/phase2b-prompt-cache-and-efficiency.test.ts`、`test/harness-phase1-backend.test.ts`、`test/console-harness-phase1.test.ts` |
| 手机网页、Tailscale 引导与双机互联 | `apps/desktop/{remote-gateway,remote-network,remote-commands,peer-tools,tailscale-helper}.ts`、`apps/console/src/components/{RemoteGatewayCard,TailscaleSetupRow}.tsx` | `packages/contracts/src/remote.ts`、`packages/runtime/src/transport.ts`、`apps/desktop/{host,chat-tools}.ts`、`apps/desktop/src-tauri/Info.plist`（macOS 本地网络权限）、`apps/console/src/{api/host-remote,state/useRemotePeerActions}.ts` | `test/{remote-and-peer-interconnect,tailscale-helper,console-tailscale-and-win-desktop}.test.ts` |
| Windows CLI 探测、语义记忆镜像诊断与助理电脑 Docker 一键引导 | `packages/platform/src/{root,runtime-files,managed-zip,containers,desktop-lifecycle,hindsight-http,hindsight-install,hindsight-process,hindsight-store}.ts`、`packages/runtime/src/{cli-child,cli-probe,cli-process,transport}.ts`、`apps/desktop/docker-helper.ts` | `packages/contracts/src/desktop.ts`、`apps/desktop/{hindsight,commands,host}.ts`、`apps/console/src/{api/{host-desktop,desktop-format}.ts,state/useDesktopActions.ts,components/{DockerSetupRow,SettingsDesktopPanel}.tsx}`；Windows 瞬态锁清理、CP936 解码、Antigravity 两段式探测、SJTU/LZU 顺序回退与清旧 `uv.lock`、stderr 脱敏中文诊断、纯 .NET DPAPI，以及 Docker Desktop 半自动一键下载取消/拉起向导与一键打开 | `test/{windows-cli-probe-resilience,hindsight-mirror-and-diagnostics,docker-helper,console-docker-setup,managed-download-retry,desktop-status-format,console-tailscale-and-win-desktop}.test.ts` |
| Harness 二期：运行内交互终端、跨压缩工具结论 | `packages/pi-adapter/src/{pi-terminal,pi-tools-guard}.ts`、`packages/runtime/src/{session,tool-conclusions}.ts` | `apps/desktop/{chat-tools,context-handoff,gateway,orchestrator}.ts`、`packages/pi-adapter/src/{compaction-bridge,session-store}.ts` | `test/harness-phase2-terminal-and-compaction.test.ts` |
| Harness 只读工具并行、写串行与多文件补丁 `pi.patch` | `packages/contracts/src/tools.ts`、`packages/runtime/src/{mcp,direct,session}.ts`、`packages/pi-adapter/src/{pi-patch,pi-tools,session-runner}.ts`、`packages/company/src/{tools,control}.ts`、`apps/desktop/{gateway,tool-dispatch,tool-trace,chat-tools-format}.ts` | `PARALLEL_READ_ONLY_TOOLS` + FIFO 读写闸 `createToolLane()`（纯只读批次并发且按原序回报，任何写/审批/焦点敏感/导入票据工具严格串行）；`pi.patch` 两阶段原子多文件 `edit`/`create`/`delete`/`rename`（`O_NOFOLLOW` + 禁硬链/路径穿越/敏感文件，前端 30 项默认全工具对齐） | `test/harness-phase1-backend.test.ts`、`test/pi-sdk-adapter.test.ts`、`test/console-harness-phase1.test.ts`、`test/console-team-simple-and-chat-errors.test.ts` |
| 组长异步拍板、暂缓、改方案与取消接力 | `packages/contracts/src/head-decisions.ts`、`packages/company/src/head-decisions.ts`、`apps/desktop/head-decisions.ts`、`apps/console/src/{api/host-head-decisions.ts,components/HeadDecisionCard.tsx}` | `task.request_decision` → checked 草稿及事件账本 → 按需私有 JSON 镜像（无决策冷启动不预建目录）；`dispatch.ts` 阻断等待，`context-handoff.ts`/`brief.ts` 注入最新决定（非授权）；前端「待你处理」/主对话内联卡片/角标与手机单栏全接线 | `test/head-thinking-and-async-decision.test.ts`、`test/console-head-decisions.test.ts` |
| 简报、常设岗、派单、三层思维质疑与工具声明 | `apps/desktop/brief.ts`、`apps/desktop/brief-policies.ts`、`apps/desktop/coordination-tools.ts`、`apps/desktop/tool-definitions.ts` | `apps/desktop/gateway.ts`、`apps/desktop/head-tools.ts`、`packages/runtime/src/policy.ts`、`packages/company/src/tasks.ts`；按职责直派常设组，跨组统筹、扩编和新领域升级总控大脑，组长（`depth=1`）与专员（`depth=2`）均可调用 `task.report_blocker` 质疑前提 | `test/same-role-parallel-and-cache-key.test.ts`、`test/routing-guard-and-dsh-cache.test.ts`、`test/owner-socket-and-challenge-flow.test.ts` |
| 本机账号独占私有控台通道与 CLI | `apps/desktop/owner-socket.ts`、`scripts/pios-ctl.mjs` | `apps/desktop/host.ts`、`scripts/stage-desktop.mjs`、`packages/pi-adapter/src/pi-tools-guard.ts`；仅 POSIX 本机 `<dataDir>/ctl/`（`0700` 目录、`ctl.sock`/`ctl.json` `0600` + 每启动 256-bit 令牌、`timingSafeEqual`、禁 `internal.*`），同经宿主 `commandHandler` 与 `writer.lock`，不破网/浏览器隔离且对内部 Agent 读写双禁 | `test/owner-socket-and-challenge-flow.test.ts` |
| Worktree 文件隔离、终态清理与依赖刷新 | `apps/desktop/worker-worktree.ts` | `packages/platform/src/git-collab.ts`、`apps/desktop/mission-workspaces.ts`、`apps/desktop/repo-queue.ts` | `test/step1-git-workspace.test.ts`、`test/phase3-blocker-spin-and-git-merge.test.ts` |
| 打包、Rust 壳、sidecar 起停 | `apps/desktop/src-tauri/tauri.conf.json`、`apps/desktop/src-tauri/src/main.rs` | `scripts/stage-desktop.mjs`、`apps/desktop/src-tauri/src/session.rs`、`apps/desktop/src-tauri/src/sidecar.rs` | Rust 离线门禁；资源暂存后重跑静态检查 |
| 语音操控 V3、本地流式/离线神经语音/唤醒、多云端 TTS/ASR 与双平台桌面加固 | `docs/VOICE_CONTROL_MODE_DESIGN.md`、`apps/desktop/{voice,voice-config,voice-cloud-providers,voice-win32-tts,voice-asr-clean,local-asr,local-tts,local-kws,host-app-aliases,voice-mode,voice-mode-routing,voice-mode-runner,voice-mode-ndjson,voice-mode-orchestrator,host-action-executor,host-overlay-coordinator,host-risk-policy,host-screen-history}.ts`、`packages/platform/src/{local-asr-install,local-voice-assets}.ts`、`packages/platform/src/{local-asr-releases,local-tts-releases}.json`、`apps/console/src/api/{platform,voice-control,voice-tts-presets,voice-tts-queue,voice-mode-audio,voice-mode-capture,voice-single-local,voice-single-onnx,demo-local-asr,ipc-errors}.ts`、`apps/console/src/state/{useLocalAsrActions,useVoiceWakeAndHotkey,useContinuousVoiceMode,voice-mode-engine,voice-mode-prefs}.ts`、`apps/console/src/components/{VoiceSettingsCard,VoiceLocalAsrSection,VoiceLocalTtsSection,VoiceWakeSection,VoiceCloudConfigForm,VoiceCloudSttSection,SettingsHostDriverCard,MacosPermissionsCard,ChatVoiceInputBtn,voice-mode-bar}.tsx` | `packages/contracts/src/{voice-control-mode,voice-hotkey,phase3,host-execution,ipc,runtime}.ts`、`apps/desktop/src-tauri/src/{sherpa_ffi,sherpa_assets,sherpa_voice,voice_hotkey,voice_hotkey_parse,voice_local,voice_local_native,voice_local_tests,host_native,host_native_policy,host_overlay,native_ui,win32_ffi,win32_witness,win32_capture,win32_input,win32_overlay,win32_ui,session,main}.rs`、`apps/desktop/src-tauri/native/{voice_local.m,host_native.m,host_native_input.m,host_overlay.m}`；Rust 零端口 C-API 常驻流式 ASR 与离线 KWS 唤醒、`voice_hotkey_parse.rs`/`voice-hotkey.ts` 跨端自定义全局热键与冲突回滚、前台多屏定向与胶囊跟屏、DSML/JSON 容错恢复与 ASR 噪声清洗、三档 TTS + 6 家云端 ASR 独立混搭 | `test/host-overlay-coordinator.test.ts`、`test/voice-hotkey-and-multidisplay.test.ts`、`test/voice-dsml-reflect-and-asr-clean.test.ts`、`test/console-voice-hotkey.test.ts`、`test/local-tts-and-kws-voice-v3.test.ts`、`test/voice-cloud-providers.test.ts`、`test/console-voice-v3-tts-wake-streaming.test.ts`、`test/console-voice-cloud-providers.test.ts`、`test/windows-host-and-voice.test.ts`、`test/console-windows-adaptation.test.ts`、`test/voice-mode-v2-closed-loop.test.ts`、`test/local-asr-install-and-transcribe.test.ts`、`test/console-voice-v2-and-local-asr.test.ts`、`test/voice-phone-call.test.ts`、`test/console-voice-phone-call.test.ts`、`test/console-voice-control.test.ts`、`test/console-voice-mode.test.ts`、`voice_local_tests.rs` |
| 无框平铺设置工作台与 `?` 帮助气泡 | `apps/console/src/components/{SettingHelpTip,SettingsWorkbench,SettingsGeneralPanel,SettingsModelsPanel,SettingsToolsPanel,SettingsMemoryPanel}.tsx`、`apps/console/src/styles/settings-flat.css` | `apps/console/src/components/{SettingsFullAccessCard,WorkspaceDirCard,ProactiveRemindersSection,RoutinesSection,VoiceSettingsCard,VoiceCloudConfigForm,VoiceCloudSttSection,VoiceLocalAsrSection,VoiceLocalTtsSection,VoiceWakeSection,SettingsAllowedModelsCard,SettingsChatRoutesCard,SettingsHindsightCard}.tsx`、`apps/console/src/api/voice-control.ts`；严守 6 个一级设置分组、≤1 层容器与 WCAG 1.4.13 悬停/聚焦/点击/Esc 帮助浮层 | `test/console-settings-flat-helptip.test.ts`、`test/console-voice-cloud-providers.test.ts` |
| 外部渠道双向远程聊天（微信 ClawBot / 飞书 WS / Telegram）、回执与深层回推 | `apps/desktop/{ext-channels,ext-channel-inbound,ext-channel-delivery,ext-channel-loops,ext-channel-weixin,ext-channel-feishu-ws,ext-channel-feishu-proto,ext-channel-telegram,ext-channel-voice-policy,public-projection}.ts`、`apps/console/src/{api/qr-svg.ts,components/{ExtChannelsSection,ExtChannelForm,WeixinQrBindBox}.tsx}` | `packages/contracts/src/phase3.ts`、`packages/company/src/{inbox,services,progress-ledger}.ts`、`packages/runtime/src/index.ts`、`packages/platform/src/business.ts`、`apps/desktop/{commands,host,orchestrator}.ts`、`apps/desktop/src-tauri/src/business.rs`、`apps/console/src/{api/{phase3-types,host-phase3,demo-phase3,settings-search}.ts,state/usePhase3Actions.ts}`、`scripts/stage-desktop.mjs`；严守单人主人私聊白名单、绝不自动放行高危审批（6 位 ID 推送与 `确认/拒绝`）、入库零 `trim` 保留原串、按 `(channel, peerScope, inboundId)` 去重与逐片 `effect_receipt`（`planned→sent→confirmed`/`unknown` 禁盲重放）、深层 settled/重启补偿沿 `origin_link` 自动回推，默认文字回复仅按需或 `always` 附可导出 TTS | `test/ext-channels-weixin-policy.test.ts`、`test/ext-channels-tg-feishu-ws.test.ts`、`test/wave2b-ext-channel-receipt-and-pushback.test.ts`、`test/console-ext-channels-bidirectional.test.ts`、`test/phase3-collab-routines-voice-channels.test.ts` |
| 全站图标减负与统一苹果动效语言 | `apps/console/src/components/{ActionIconButton,ChatCompletionReceiptCard,ComposerToolbar}.tsx`、`apps/console/src/hooks/useSlidingIndicator.ts`、`apps/console/src/utils/motion-exit.ts`、`apps/console/src/styles/{motion-primitives,composer-toolbar,tokens}.css` | `apps/console/src/api/{catalog,model-presets,chat-format}.ts`、`apps/console/src/components/{ChatPermissionToggle,OrcaInspector,OrcaTopBar,OrcaSidebar,ActionDialogs,DepartmentManageDialogs,FullAccessConfirmDialog}.tsx`、`scripts/css-motion-guard.mjs`；全站零布局重排动画、规则级 `prefers-reduced-motion`、独立关闭令牌防重开误杀与退场防 `Esc → Enter` 误提交、分隔条 `rAF` 拖拽零落盘、`proactive-ack` 正反语义区分 | `test/console-motion-and-icon-reduction.test.ts`、`test/console-api-thinking-levels.test.ts`、`test/console-proactive.test.ts`、`test/console-wave1-stage-and-memory-hub.test.ts` |
| 离线门禁及跨包测试 | `package.json`、`scripts/test.mjs` | `scripts/test-workspaces.mjs`、`scripts/check-static.mjs`、`scripts/check-isolation.mjs` | `npm run check`；离线测试、产物与 Rust 结果分别记录 |

## 4. 契约、账本与执行底座

### `@pios/contracts`：从类型声明追到实现

| 入口 | 核心边界 |
| --- | --- |
| `packages/contracts/src/product.json`、`packages/contracts/src/product.ts` | 产品身份和配置的只读基线，不从 UI 文案反推产品协议。 |
| `packages/contracts/src/ipc.ts`、`packages/contracts/src/commands.ts` | 证明、帧与业务命令声明；执行落在宿主/Rust 边界、命令分派和账本。 |
| `packages/contracts/src/work.ts`、`packages/contracts/src/organization.ts`、`packages/contracts/src/views.ts` | 项目、岗位、任务、尝试与视图类型；类型不是业务状态实现。 |
| `packages/contracts/src/runtime.ts`、`packages/contracts/src/context-budget.ts` | 通道、路由、上下文预算等共享字段。 |
| `packages/contracts/src/tools.ts`、`packages/contracts/src/permissions.ts`、`packages/contracts/src/stage-cards.ts` | 工具、权限、工作台卡片形状；工具说明不能代替授权。 |
| `packages/contracts/src/proactive.ts` | 主动提醒触发器、状态、决策、策略、命令与 `proactive-reminder-` / `proactive-ack-` 前缀只读契约。 |
| `packages/contracts/src/voice-control-mode.ts`、`packages/contracts/src/phase3.ts`、`packages/contracts/src/ipc.ts`、`packages/contracts/src/runtime.ts`、`packages/contracts/src/continuity.ts` | 连续语音操控模式作用域 `Scope`、本地流式识别事件、快慢阶段、`voice.mode.*` 命令/流帧、`VoiceConfigView.controlModel` / `VoiceControlModelStatus`、`ErrorCode`（含 `route_unavailable` 及 IPC 三层错误语义）与 V2 连续性/交接检查点契约。 |

### `@pios/company`：项目与任务状态追踪

| 改什么 | 准确落点 | 核对点 |
| --- | --- | --- |
| 本地账本入口与迁移 | `packages/company/src/ledger.ts`、`packages/company/src/migrations.ts` | 增量迁移只追加，不能改旧校验和；`test/company-storage.test.ts`。 |
| 岗位/组织/路由 | `packages/company/src/organization.ts`、`packages/company/src/route-standing.ts` | 责任树到专员；组织事实不可从简报或提示词反推；`test/routing-guard-and-dsh-cache.test.ts`。 |
| 建项、分派、依赖和尝试 | `packages/company/src/tasks.ts`、`packages/company/src/runs.ts` | 一尝试一执行会话；依赖生效时才放行。 |
| 项目暂停/取消与组长控制 | `packages/company/src/control.ts`、`packages/company/src/head-control.ts` | 区分单任务、整盘、代次与待核实副作用；`test/orchestration-takeover-and-queue.test.ts`。 |
| 成品、原件分页、验收和完成事实 | `packages/company/src/artifacts.ts`、`packages/company/src/origin-read.ts`、`packages/company/src/reviews.ts`、`packages/company/src/completion-receipt.ts` | 成品 `canReadArtifact` 与 `readArtifactSegment` 共用责任树 ACL；`origin-read.ts` 提供绑定当前项目的只读原件/补充 UTF-16 安全分页（禁任意 `messageId`、复用 `events` 存游标）；评审与完成判定分别验证。 |
| 审批、待办与投影 | `packages/company/src/approvals.ts`、`packages/company/src/owner-supervision.ts`、`packages/company/src/views.ts` | 审批绑定动作和版本；右侧操控读投影而不越过账本。 |
| 工作邮箱式收件与记忆 | `packages/company/src/inbox.ts`、`packages/company/src/memory.ts`、`packages/company/src/department-memory.ts` | 对话收件与语义记忆分开；记忆生命周期不作为会话状态。 |
| 主动提醒、语音路由与 v16 连续性账本持久化 | `packages/company/src/schema-v14.ts`、`packages/company/src/schema-v15.ts`、`packages/company/src/schema-v16.ts`、`packages/company/src/progress-ledger.ts`、`packages/company/src/proactive.ts`、`packages/company/src/tools.ts` | v14 主动提醒、v15 语音快慢路由与 v16 连续性/检查点/守护账本均为增量追加迁移，严禁改动 `v1–v15` 旧校验和；`tools.ts` 的 `askTool(..., { forceConfirm: true })` 在完全权限下亦强制置 `allowAuto: false`；v16 回归见 `test/ledger-v16.test.ts`。 |

### `@pios/runtime` 与 `@pios/pi-adapter`：三类身份不混用

| 职责 | 落点 | 变更时核对 |
| --- | --- | --- |
| 模型路由、账号清单和响应加速 | `packages/runtime/src/settings.ts`、`packages/runtime/src/catalog.ts`、`packages/runtime/src/fast-overrides.ts` | 路由快照与实际发出参数分开；能力声明不能默认为真。 |
| 实际执行、取消、资源收尾 | `packages/runtime/src/session.ts`、`packages/pi-adapter/src/session-runner.ts` | 执行会话对应尝试；失败、交棒及账户变更清理有对称路径。 |
| CLI 原生续聊与租约 | `packages/runtime/src/cli-session-pool.ts`、`apps/desktop/prompt-layout.ts` | 任务按任务目标隔离，mission 级 run 用 mission 域；版本、代次、账号、模型、工具或系统前缀变化只作废相应旧续聊。 |
| 直连序列化、流式增量、多模态与用量 | `packages/runtime/src/api-request.ts`、`packages/runtime/src/api-response.ts`、`packages/runtime/src/direct.ts`、`packages/runtime/src/model-text-stream.ts`、`packages/runtime/src/tool-images.ts`、`packages/runtime/src/mcp.ts`、`packages/runtime/src/acp.ts` | `prompt_cache_key` 是上游路由，不是本地存储命名或尝试身份；已废除 `offOnWire()` 硬锁，`streamModelText` 与 `acp.ts` 支持全渠道（中转站/DeepSeek/Antigravity ACP 零工具看图）流式文本增量、思考档位优雅降级与能力诊断；`tool-images.ts` 打通 MCP + Pi SDK + 直连四协议对 `pi.host.screen`/`host.screen` 的多模态 Image 透传并自动清理 >2 轮旧截图；见 `test/voice-model-routing-multimodal.test.ts`、`test/tool-screenshot-{direct,mcp}.test.ts`。 |
| 对话前缀快照与 SDK | `packages/runtime/src/dialog-cache.ts`、`packages/pi-adapter/src/dialog-prefix.ts` | 只有实际聊天才回放已验收的本地前缀；项目任务读取各自账本简报，不跨任务回放。 |
| SDK 工具、多文件补丁、技能与工作区配置 | `packages/pi-adapter/src/{pi-tools,pi-patch,skills,workspace-config}.ts` | SDK 依赖收口在适配器；`pi.patch` 已登记 `scripts/stage-desktop.mjs`；工作区权限和技能资料不等于批准。 |
| 压缩与流式事件 | `packages/pi-adapter/src/compaction-bridge.ts`、`packages/pi-adapter/src/stream-bridge.ts` | 流事件是观测；尝试结论、回执和状态仍走宿主与账本。 |

排查顺序：先分清**尝试执行身份**、**CLI 续聊/作废域**、**上游提示缓存域**。
回归覆盖不能只断言 key 长相：验证同岗任务实际并发、互不撤销、独立文件与同岗直连请求的缓存键一致。
`test/context-handoff.test.ts` 覆盖警戒阈值、已核实进度、恢复与新线程；不同 revision/epoch 不复用旧进度。

### `@pios/tools`、`@pios/platform` 与 `@pios/learning`

| 范围 | 核心落点 | 回归 |
| --- | --- | --- |
| 工具工作区文件读写 | `packages/tools/src/workspace.ts`、`packages/platform/src/tool-files.ts` | `test/tools-workspace.test.ts` |
| 浏览器及宿主工具执行 | `packages/tools/src/browser.ts`、`packages/tools/src/cdp-browser.ts`、`packages/tools/src/host-guardrail.ts` | `test/tools-browser.test.ts`、`test/tools-host-driver.test.ts`、`test/tools-gates.test.ts` |
| macOS / Windows 双平台原生视觉桥、受控护栏与 MiniSkydive 隔离 | `packages/platform/src/{host-native-client,host-witness,miniskydive-install,miniskydive-dmg,miniskydive-mcp}.ts`、`packages/tools/src/{miniskydive-adapter,host-guardrail,host-backend,cua-host,host-cua,cua-observation,toolkit}.ts`、`apps/desktop/{host-witness-bridge,host-native-backend,host-app-aliases,host-risk-policy}.ts`、`apps/desktop/src-tauri/src/{host_witness,macos_witness,win32_ffi,win32_witness,win32_capture,win32_input,win32_overlay,win32_ui,witness_bridge,host_native,host_native_policy,host_overlay,native_ui}.rs`、`apps/desktop/src-tauri/native/{host_native.m,host_native_input.m,host_native_private.h,host_overlay.m}` | `test/windows-host-and-voice.test.ts`、`test/native-mac-host-backend.test.ts`、`test/host-risk-policy.test.ts`、`test/voice-vision-e2e.test.ts`、`test/host-witness-bridge.test.ts`、`test/host-guardrail.test.ts`；macOS 与 Windows 均经 Per-Boot HMAC `POST /v1/host-native` 共用同一套单租约/三级风控/64 位窗口句柄校验与非抢焦悬浮胶囊 + `↖ AI` 虚拟光标，继续硬拒 `computer_delegate`，`packages/tools/src/` 严禁 macOS 专属 API。 |
| 连接、根目录与生命周期 | `packages/platform/src/ipc.ts`、`packages/platform/src/root.ts`、`packages/platform/src/ownership.ts`、`packages/platform/src/process-group.ts` | `test/storage.test.ts`；桌面 Rust/sidecar 端到端门禁 |
| Git 单任务隔离 | `packages/platform/src/git-collab.ts` | `test/step1-git-workspace.test.ts`、`test/same-role-parallel-and-cache-key.test.ts` |
| 学习事实与语义适配 | `packages/learning/src/sanitize.ts`、`packages/learning/src/replay.ts`、`packages/learning/src/hindsight-adapter.ts` | `test/learning-storage.test.ts` |

## 5. Desktop 宿主、尝试与验收

| 入口 / 环节 | 落点 | 排查要点 |
| --- | --- | --- |
| Sidecar 入口、宿主组装、原生见证桥与私有控台 | `apps/desktop/sidecar.ts`、`apps/desktop/host.ts`、`apps/desktop/owner-socket.ts`、`apps/desktop/host-witness-bridge.ts`、`apps/desktop/chat-tools.ts`、`apps/desktop/host-app-tools.ts`、`apps/desktop/stream.ts` | 显式打开资源、退出对称清理；`owner-socket.ts` 监听 `<dataDir>/ctl/ctl.sock`（`0700`/`0600` + 启动令牌），`close()` 先停听断连再安全按 inode 清理不阻断收尾；一次性绑定的 Rust→Node 原生见证桥注入 `pi.host.*` 护栏，真正分派后投影 `host.action`；未绑定/断桥一律 fail-closed，测试不用真实运行数据。 |
| 业务命令与订阅 | `apps/desktop/commands.ts`、`apps/desktop/dispatch.ts`、`apps/desktop/subscription.ts` | 交互投影由状态和订阅产生，不能仅在 UI 客户端补写状态。 |
| 独立验收、前台分流、本地写入核查 | `packages/company/src/{qa-gate,effect-tier}.ts`、`apps/desktop/{front-lane-gate,local-write-reconcile,qa-target}.ts` | 非作者同组专职角色隔离签收与生产结项接线（`qa-target.ts`）、前台工具剥离/分流与 Git 只读核验；回归见 `test/qa-release-gate.test.ts`、`test/qa-gate-production-wiring.test.ts`、`test/front-lane-hard-gate.test.ts`。 |
| 工具调用守门 | `apps/desktop/gateway.ts`、`apps/desktop/tool-definitions.ts` | 检查尝试、路由与可用工具；有说明不代表获得审批。 |
| 任务派单与合入 | `apps/desktop/head-tools.ts`、`apps/desktop/worker-worktree.ts` | 白名单、任务身份、验收和合入分离；同岗兄弟任务不共享工作树，按 `taskId` 定位。 |
| 同仓队列与工作区绑定 | `apps/desktop/repo-queue.ts`、`apps/desktop/mission-workspaces.ts` | 仓根负责波次串行且 `repo-queue.ts` 已异步化消除同步 Git 阻塞；任务仍可在独立 worktree 并行，不能把仓根当作子任务工作目录。 |
| 执行尝试与人工控制 | `apps/desktop/orchestrator.ts`、`apps/desktop/run-control.ts` | 尝试绑定运行上下文；插话、取消与续跑按当前尝试判定。 |
| 首次/续跑简报、双预算编译与公开投影防泄 | `apps/desktop/brief.ts`、`apps/desktop/brief-compiler.ts`、`apps/desktop/brief-policies.ts`、`apps/desktop/prompt-layout.ts`、`apps/desktop/public-projection.ts`、`apps/desktop/coordination-tools.ts` | 稳定政策与易变事实分开；`compileBrief` 实施字符+Token 双硬限、Tier 6→5→4 75% 软目标压缩、能力感知零扩权指针化与 `ownerOriginalRequest` 不可冒充不变量（超预算有 `origin_read` 时下发独立 `ownerOriginPointer`，无读取能力超硬限拒发），`resolveOwnerSourceMessage` 锁死逐字老板原话与原始附件；显式 `brain_escalation`/`acceptBrainEscalation` 为可信升级唯一入口并继承 `origin_link`；`public-projection.ts` 在流式、快照、历史与外接出站层防泄内部转达提示且保留 DB 原始审计；回归见 `test/wave2b-escalation-and-origin-invariant.test.ts`。 |
| 交棒、自愈与巡检 | `apps/desktop/context-handoff.ts`、`apps/desktop/self-heal.ts`、`apps/desktop/mission-patrol.ts`、`packages/runtime/src/session.ts`、`packages/company/src/outputs.ts` | 复用已明确核查的成品或 WIP，不重放未核实的副作用；`HOST_HANDOFF_RATIO=0.90` 五条件安全点宿主自动交棒（先发交棒 nudge、清旧 CLI、零进展同 `frameHash` 触发 `circuit_open`、双层禁消费 `supplementThrough`），回归见 `test/wave2a-dual-budget-and-host-handoff.test.ts`。 |
| 结项回执与验收事实 | `apps/desktop/mission-completion-receipt.ts`、`apps/desktop/mission-delivery-facts.ts` | 账本完成事实 → 幂等回执 → 消息流；不能用缺失/失败的换装记录冒充成功。 |
| 右侧结构化卡片与离线原型 | `apps/desktop/stage-cards.ts`、`apps/desktop/stage-sandbox.ts` | 结构化事件进工作台；原型离线、无外链和宿主访问。 |
| 前台主动提醒与记忆排除 | `apps/desktop/proactive-engine.ts`、`apps/desktop/proactive-nlp.ts`、`apps/desktop/proactive-tools.ts`、`apps/desktop/auto-memory.ts` | 确定性骨架零 token 等候，到点/事件/条件命中后经单次轻量思考决定说/静默/改期，开机补发不漏不重；`isReminderUtterance` 拦截提醒误写长期记忆。 |
| 语音通话与视觉操控模式、屏幕历史回看与统一受护栏本机执行 | `apps/desktop/{voice,voice-asr-clean,voice-mode,voice-mode-runner,voice-mode-ndjson,voice-mode-orchestrator,host-action-executor,host-overlay-coordinator,host-native-backend,host-risk-policy,host-screen-history}.ts` | 路线 C（见 `docs/VOICE_CONTROL_MODE_DESIGN.md`）：`voice-mode-orchestrator` 接入同话题脱敏近期通话记忆、常设小组名录、`pi.brain.escalate(complex_analysis)` 总控大脑与质疑策略及自然口语收尾；`voice-mode-ndjson` 兼容紧凑/多行 JSON 与 DSML 容错恢复（结构校验后放行），`voice-asr-clean` 清洗 ASR 元数据与模板噪声，`voice-mode-runner` 省略 `display` 时绑定当前截屏所在副屏并先于强确认拒绝显式跨屏点击、兜底非操控口语、零副作用纠偏 1 次、切应用后瞬变 `witness_unavailable`/`focus_changed` 最多 3×250ms 重试观察不重放动作；快通道默认 `off`、慢复核默认 `low` 共用不可变前缀与只追加 `priorTurns` + `prompt_cache_key`；`<dataDir>/screen-history` 默认开启定额滚删与 `pi.host.history` 多模态回看；主对话/专员/语音三入口汇合 `executeGuardedHost` 同一原生引擎、单操作者租约与 `host-overlay-coordinator` 原生悬浮胶囊（`looking`/`acting`/`awaiting_approval`/`stopped`/自动收起，语音优先恢复）。 |
| 外部渠道双向远程聊天桥（微信/飞书/Telegram）、回执与深层回推 | `apps/desktop/{ext-channels,ext-channel-inbound,ext-channel-delivery,ext-channel-loops,ext-channel-weixin,ext-channel-feishu-ws,ext-channel-feishu-proto,ext-channel-telegram,ext-channel-voice-policy,public-projection}.ts` | 官方腾讯微信 iLink ClawBot 扫码/长轮询/AES-128-ECB CDN 防 SSRF（仅 `*.weixin.qq.com` 或回环同源）、纯 TS 飞书官方 RFC 6455 WS + `pbbp2` Protobuf（`<3s` ACK + 固定代理 `tunnel`）、Telegram 双向长轮询与音频下载转写；全渠道原串零 `trim` 保留，`ext-channel-delivery.ts` 实现 `(channel, peerScope, inboundId)` 去重、逐片 `effect_receipt`（`planned→sent→confirmed`/`unknown` 禁盲重放）及深层 settled/重启补偿沿 `origin_link` 自动回推，严守单人主人私聊白名单与高危 6 位 ID 审批；回归见 `test/wave2b-ext-channel-receipt-and-pushback.test.ts`。 |

关键回归入口：`test/orchestration-takeover-and-queue.test.ts`（队列和代次），
`test/self-heal-orchestrator-e2e.test.ts`（真实编排链路、假模型、Git 依赖），
`test/step1-worktree-and-composer.test.ts`（工作区和界面接续），
`test/stage-cards-and-sandbox.test.ts`（卡片与离线原型）。

## 6. Console：先找投影，再改显示

| 入口 | 文件 | 职责 |
| --- | --- | --- |
| 分级信任条、原生通知/角标、`⌘K` 命令面板、改写重发与 `@` 引用 | `apps/console/src/api/command-palette.ts`、`apps/console/src/components/{ApprovalTrustStrip,CommandPalette,ChatMentionMenu}.tsx`、`apps/console/src/state/{useDesktopAlerts,useGlobalShortcuts,useComposerMentions,useWorkbenchPaletteAndAlerts}.ts`、`apps/console/src/styles/command-palette.css` | 安全白名单分级放行与一键收回、失焦桌面通知与未读角标同步、6 组全局快捷键与 `⌘K` 秒搜、消息改写重发/换个说法重试与 `@` 引用（含原生选目录）；回归见 `test/console-collab-wave1.test.ts`。 |
| 角色独立头像、视觉降噪组件与宽屏任务看板 | `apps/console/src/api/{role-avatars,mission-board-format}.ts`、`apps/console/src/components/{RoleAvatarContext,RoleAvatarGlyphs,RoleAvatar,MemberAvatarStrip,LiveActivityPill,MissionKanbanView}.tsx`、`apps/console/src/styles/{role-avatars,mission-board}.css` | 13 套双主题几何矢量头像（同组零碰撞 + 持久化覆写）、顶部成员头像角标条、1 行悬停动态胶囊与懒加载四栏/列表跨小组任务看板（`view:board`）；回归见 `test/console-avatars-and-mission-board.test.ts`。 |
| 应用组合、严格 CSP 主题启动与右栏开合 | `apps/console/{index.html,public/theme-init.js}`、`apps/console/src/App.tsx`、`apps/console/src/state/useOrcaWorkbenchLayout.ts` | 零内联脚本同源主题初始化（适配 `default-src 'self'`）、顶栏/主区/右栏组合与宽窄缩放后自动折叠侧栏恢复；回归见 `test/console-orca-workbench-and-settings.test.ts`、`test/console-send-upload-audit.test.ts`。 |
| 宿主对话投影和消息合流 | `apps/console/src/api/host-projection-chat.ts`、`apps/console/src/api/agent-chat-merge.ts` | 正式消息、运行回显和结项回执去重；不要把回执认作用户消息。 |
| 主对话容器、单行摘要与输入 | `apps/console/src/components/ChatView.tsx`、`apps/console/src/components/ActiveWorkSummaryBar.tsx`、`apps/console/src/components/DepartmentMissionBanner.tsx`、`apps/console/src/components/ChatComposer.tsx` | 展示区/摘要条/输入区职责分开；无活跃项自动退场零占位，动作与历史归右栏现场。 |
| 实时消息与紧凑回执卡片 | `apps/console/src/components/ChatMessageList.tsx`、`apps/console/src/components/ChatCards.tsx`、`apps/console/src/api/completion-receipt-format.ts` | 结项回执以单层四要素紧凑卡留时间线并默认折叠原文，移除重复项目状态卡，保留审批/未核实卡。 |
| 工作台布局、待办与现场 | `apps/console/src/components/OrcaInspector.tsx`、`apps/console/src/components/OwnerPendingPanel.tsx`、`apps/console/src/components/StageSceneTab.tsx` | 审批、待处理信息与完成历史渐进披露；核对每个入口实际挂载位置。 |
| 工作台标签、卡片状态 | `apps/console/src/components/OrcaStageBar.tsx`、`apps/console/src/api/stage-tabs.ts`、`apps/console/src/state/useStageCards.ts` | 固定入口与新开的工作台视图分开；订阅投影不代替持久状态。 |
| 风格、动效原语与布局 | `apps/console/src/styles/{tokens,motion-primitives,composer-toolbar,orca-shell,orca-stage,stage-panel,active-work-summary}.css`、`apps/console/src/hooks/useSlidingIndicator.ts`、`apps/console/src/utils/motion-exit.ts`、`apps/console/src/components/{ActionIconButton,ComposerToolbar,ChatCompletionReceiptCard}.tsx` | 设计规范见 `docs/DESIGN_LANGUAGE.md`：单层容器、全站图标减负、零布局重排统一苹果动效、规则级 `prefers-reduced-motion`、主包预算（`311.29 kB < 500 kB`）与渐进披露。 |
| 主动提醒管理与聊天标识 | `apps/console/src/components/ProactiveRemindersSection.tsx`、`apps/console/src/state/useProactiveActions.ts`、`apps/console/src/styles/proactive.css` | 挂在设置通用面板（维持 6 个一级入口），支持新建、改期、取消、静默时段/频控与投递记录；聊天时间线对提醒消息显式标明提醒来源。 |
| 语音通话统一入口、三档 TTS/云端混搭、唤醒与原生引擎展示 | `apps/console/src/components/{ChatView,ChatVoiceInputBtn,VoiceControlBar,VoiceSettingsCard,VoiceLocalTtsSection,VoiceWakeSection,VoiceCloudConfigForm,VoiceCloudSttSection,SettingsChatRoutesCard,ModelPickerPopover,SettingsHostDriverCard,voice-mode-trigger,voice-mode-bar}.tsx`、`apps/console/src/state/{useVoiceWakeAndHotkey,useContinuousVoiceMode,useVoiceModeFrames,voice-mode-engine,voice-mode-engine-types,voice-mode-prefs,useHostLiveSync,usePhase3Actions}.ts`、`apps/console/src/api/{native-bridge,host-projection-chat,voice-control,voice-tts-presets,voice-tts-queue,voice-single-local,voice-single-onnx,voice-mode-audio,voice-mode-capture,voice-mode-client,voice-mode-demo,ipc-errors}.ts`、`apps/console/src/styles/voice-control.css` | 保留唯一主对话输入栏按钮与 6 个一级设置分组（主包 `390.46 kB < 500 kB`）：支持三档 TTS、6 家云端 ASR 9 预设独立混搭、离线 KWS 待命与零权限 `voice_hotkey_wait`/`voice_hotkey_set` 自定义全局快捷键录制（物理 `ev.code` + IME 防护 + 原子冲突回滚与中文提示）；回归见 `test/console-voice-hotkey.test.ts`、`test/console-voice-v3-tts-wake-streaming.test.ts`、`test/console-voice-cloud-providers.test.ts`、`test/console-voice-phone-call.test.ts` 与 `test/console-voice-mode.test.ts`。 |
| 无框平铺设置页、`?` 帮助气泡与外部渠道扫码/双向配置 | `apps/console/src/components/{SettingHelpTip,SettingsWorkbench,SettingsGeneralPanel,ExtChannelsSection,ExtChannelForm,WeixinQrBindBox}.tsx`、`apps/console/src/api/qr-svg.ts`、`apps/console/src/styles/settings-flat.css` | 6 组无框细分隔线平铺样式、常规页 4 分段筛选（默认「全部」）、统一 `?` 悬停/聚焦/点击/Esc 帮助浮层；外部渠道 4 标签（微信 ClawBot 零依赖 ISO/IEC 18004 QR SVG 扫码 / 飞书应用长连接与 Webhook / Telegram / Webhook）与默认「按需」语音回复策略；回归见 `test/console-settings-flat-helptip.test.ts`、`test/console-ext-channels-bidirectional.test.ts`。 |
| Console IPC 错误分层、单次瞬断防风暴与有界同步状态机 | `apps/console/src/api/{ipc-errors,ipc-transport-errors,ipc-domain-errors,resync-scheduler,host-hydrate,host-hydrate-aux,run-control-toast}.ts`、`apps/console/src/state/{live-sync-machine,useResyncHandlers,useHostLiveSync}.ts` | 三层错误语义分层（业务拒/通道忙/本地断链），同 `bootId` 单次瞬断不触发 `fullResync` 并发风暴与循环重连提示，有界退避与单飞重同步；回归见 `test/console-ipc-resilience.test.ts`、`test/console-phase4-sync-and-workbench.test.ts`。 |
| 上下文报错作用域分流与非错误态续接投影 | `apps/console/src/api/{context-continuation-format,chat-format,role-worklog,self-heal-format,supervision-format}.ts`、`apps/console/src/components/{ChatCards,RoleWorklogPanel}.tsx`、`apps/console/src/styles/role-worklog.css` | 严格区分 `task`/`chat` 作用域（后台任务永不展示聊天「翻篇/新话题」文案），将 `handoff`/`host_handoff` 与上下文自愈投影为中性进展；回归见 `test/console-context-continuation.test.ts`、`test/console-supervision-panel.test.ts`。 |
| 主对话统一「派司」单一人格与直聊入口保留 | `apps/console/src/api/unified-persona.ts`、`apps/console/src/api/{host-projection-chat,chat-approvals-filter}.ts`、`apps/console/src/components/{ChatCards,ChatMessageList,ChatView}.tsx`、`apps/console/src/state/useDesktopAlerts.ts` | 桌面主对话快慢双层对外统一呈现「派司」单一人格、剥离「总控大脑」割裂徽章并净化内部转达提示，同时完整保留左侧直聊大脑与各组长入口；回归见 `test/console-unified-persona-a4.test.ts`。 |

验收不要只截一张静态图：分别验证进行中、完成/取消/失败、恢复和历史打开，覆盖回执去重与审批仍可操作。
已有回归见 `test/console-phase4-sync-and-workbench.test.ts`、`test/console-supervision-workspace-ux.test.ts`；回执与三栏专测见速查表。

## 7. Rust 壳、脚本与离线门禁

| 环节 | 落点 | 核对点 |
| --- | --- | --- |
| App 壳命令和启动 | `apps/desktop/src-tauri/src/main.rs`、`apps/desktop/src-tauri/src/business.rs` | 本机窗口、命令验证、业务结果返回；不要用公开发现或任意代理。 |
| Sidecar 监管、共享 IPC 传输/准入、协议与原生见证桥 | `apps/desktop/src-tauri/src/{session,sidecar,protocol,ipc_policy,ipc_transport,witness_bridge}.rs`、`packages/platform/src/{ipc,client}.ts` | 验证后连接；双层准入、附件 `Transfer`/`MediaRead` 通道分流与 30s 聊天写入超时、隔离 400/408/413/503 错误码不误报 `identity_mismatch`；首次启动 18.5s 阶梯退避与 `Slot::Failed` 后保留旧身份真重启、8s 优雅退出收口；回环一次性绑定原生见证 HTTP 桥；回归见 `test/ipc-reconnect.test.ts` 与 Rust 离线门禁。 |
| 本地流式语音、离线唤醒/全局快捷键与双平台原生视觉操控桥 | `apps/desktop/src-tauri/src/{sherpa_ffi,sherpa_assets,sherpa_voice,voice_hotkey,voice_hotkey_parse,voice_local,voice_local_native,voice_local_tests,host_native,host_native_policy,host_native_tests,host_overlay,host_overlay_tests,native_ui,win32_ffi,win32_witness,win32_capture,win32_input,win32_overlay,win32_ui,session,main}.rs`、`apps/desktop/src-tauri/native/{voice_local.m,host_native.m,host_native_input.m,host_native_private.h,host_overlay.m}`、`apps/desktop/src-tauri/{build.rs,Info.plist}` | 零 Cargo/NPM 新依赖、保持 `"capabilities": []`：`sherpa_{ffi,assets,voice}.rs` 零端口动态加载 `libsherpa-onnx-c-api` 提供常驻流式 ASR 与离线 KWS 唤醒；`voice_hotkey.rs`/`voice_hotkey_parse.rs` 提供双平台自定义全局热键解析、禁区拦截与原子切换（`voice_hotkey_set`/`voice_hotkey_wait`）及 5s 单次非聚焦触发令牌；macOS Obj-C（0 警告）与 Windows 纯 Rust Win32 FFI 提供前景多屏定向截屏与悬浮胶囊跟屏/虚拟光标。 |
| App 身份与打包输入 | `apps/desktop/src-tauri/tauri.conf.json`、`apps/desktop/src-tauri/Cargo.toml`、`apps/desktop/src-tauri/Info.plist` | 身份对照契约；运行资源从本波源码暂存，禁止提交生成的运行目录。 |
| 运行资源暂存 | `scripts/stage-desktop.mjs`、`apps/desktop/src-tauri/runtime/README.md` | `npm run stage:desktop` 后重查静态门禁；没有暂存证据不能宣称桌面资源通过。 |
| 静态质量、隔离与 CSS | `scripts/check-static.mjs`、`scripts/check-isolation.mjs`、`scripts/css-motion-guard.mjs` | `npm run check:static`、`npm run check:isolation`；手写文件与生成物的边界见 `scripts/files.mjs`。 |
| 串行离线测试 | `scripts/test.mjs`、`scripts/test-workspaces.mjs` | Node 24；自动枚举并排序 `test/*.test.ts`（含 ACP 新回归，无手工清单）；临时 HOME、`PIOS_OFFLINE=1`、只绑定回环、受测私有包解析回当前工作树。 |
| 前端构建与自动 CI | `apps/console/vite.config.ts`、`.github/workflows/ci.yml` | `npm run typecheck`、`npm run build`；CI 含 `secrets-audit`、`macos-gate` 与阻塞式 `windows-gate`（含 17 组 Windows Node 专项测试、Rust `check/test/clippy` 与 NSIS `.exe` 安装包产出）；本机发布不以 CI 配置代替实际真机验收。 |

本地总装命令速查：

```bash
# 根目录：静态、隔离、TS 类型、串行测试和 console 构建
npm run check
# 暂存桌面运行资源后复检
npm run stage:desktop
npm run check:static
# 在已就绪的 Rust 离线工具链与缓存下执行
cd apps/desktop/src-tauri
cargo check --offline
RUST_TEST_THREADS=1 cargo test --offline
cargo clippy --offline --all-targets -- -D warnings
```

未运行、失败和跳过分别写入交付；不要把工作树单测写成离线打包、换装或验活已经完成。
离线打包、替换安装、验证、回滚顺序见 `docs/SUPERVISOR_HANDOFF.md` 的「标准全量门禁与本地换装速查」及 `docs/HANDOFF.md`；由总装按本波证据执行。

## 8. 三条数据链怎么追

**任务从哪里开始，改动写到哪？**

1. 从 `apps/desktop/head-tools.ts` 的派单入口找到 `packages/company/src/tasks.ts` 的分派逻辑，先确认任务与尝试分别属于谁。
2. 在 `apps/desktop/orchestrator.ts` 核对尝试拿到的工作区；在 `apps/desktop/worker-worktree.ts` 按任务定位工作树，再查 `packages/platform/src/git-collab.ts` 的分支创建和合入。
3. 看 `test/same-role-parallel-and-cache-key.test.ts` 是否验证了两个任务实际重叠执行，不能把两条串行运行的任务当并发验收。

**项目为何已经结束，主对话仍显示在做？**

1. 从 `packages/company/src/reviews.ts` 查真实结项，再到 `apps/desktop/mission-completion-receipt.ts` 核对回执产生、恢复和幂等身份。
2. 在 `apps/console/src/api/agent-chat-merge.ts` 查消息合并；在 `apps/console/src/components/ChatView.tsx` 和 `apps/console/src/components/ChatMessageList.tsx` 分别核对工作摘要和回执的显示条件。
3. 确认关掉或移除显示位置不等于丢失历史；需要操作或回查就定位 `apps/console/src/components/StageSceneTab.tsx`。

**组长续跑为什么看不到本组？**

1. `apps/desktop/context-handoff.ts` 提供已核实的接续上下文，不是组织名录来源。
2. 在 `apps/desktop/brief.ts` 对照首次和 continuation 分支，核对权限范围内的 `team`、`projectWorkspaceDir` 和 `gitWorktrees`；组长行为规则查 `apps/desktop/brief-policies.ts`。
3. 用 `test/same-role-parallel-and-cache-key.test.ts` 验证续跑简报实际渲染名录和工作区，而不只看类型声明。

## 9. 接单时用的最小模板

```text
地图：docs/CODE_MAP.md → §3 [改什么]、§[对应层]
先读：[入口文件]、[决定该行为的下游]、[对应规格/验收]
可写：[独占文件清单]；其他只读；独立 worktree 分支：[派发值]
验收：[指定回归] + [失败/并行/恢复等至少一个反例]
改完：[是否改变模块入口/数据流]；如有地图不符，逐条标记
```

读到跨层变化时先确认边界：类型形状找契约，状态迁移找账本，工具副作用找宿主，消息呈现找前端。
先定位再放大检索范围；有只读边界或发现共享文件需改时，由组长协调，不跨任务工作树直接落盘。
