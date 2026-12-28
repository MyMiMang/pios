# PiOS 语音 + 视觉电脑操控模式设计（路线 C 架构重做版）

状态：已落地 `main`（2026-12-28，基线 `ad337b7e` + 总装集成修复），正式取代旧版过度保守的 T1 设计。本设计保留 [C2 原契约](VOICE_CONTROL_DESIGN.md) 的统一聊天入口与单句能力，遵循 [架构](ARCHITECTURE.md)、[代码地图](CODE_MAP.md)、[设计语言](DESIGN_LANGUAGE.md) 与 [交接](HANDOFF.md)。

## 1. 路线裁定与架构原则

参照 `MiG-NJU/MiniSkydive` 的跨应用视觉闭环体验，同时坚持 **路线 C（PiOS 自建 macOS 原生视觉引擎 + 外置可中途拦截原生见证护栏 + 全局单操作者互斥租约）**：

- **继续否决并硬拒 MiniSkydive `computer_delegate` 自主循环**：任何模型或工具层尝试调用 `computer_delegate` 均由 `checkMiniSkydiveAction` 在校验层硬拒（`disallowed_tool`），确保外置原生见证护栏、分级确认与全局互斥租约永不可绕过。
- **彻底废除旧版致真机不可用的保守死锁**：
  1. 废除 `scale === 1` 单屏硬锁与 `include_screenshot: false` 强制禁图，支持 Retina 2x/3x 与负坐标多屏精准映射及低带宽视觉截图；
  2. 废除「每一步常规键鼠都写死 `forceConfirm: true`」的弹窗卡死，改为确定性三级风险策略；
  3. 废除「失焦即断麦」的前端/原生强制锁，改为跨应用非抢焦悬浮胶囊 + 后台持续收音 + 全局 `Esc` 秒停 + 真人物理键鼠毫秒让权；
  4. 废除仅认官方 OpenAI 与 `offOnWire` 强制关思考死校验，全面适配本机中转站、DeepSeek 与 Antigravity ACP 全部可用视觉模型，并废除 `1.2s`/`2.5s` 脱离真实网络的伪超时；
  5. 废除设置页双入口重复模型选择器，统一归口至「设置 → 模型与连接 → 对话模型与智能分流」，严守 6 个一级设置分组。

## 2. macOS 原生视觉引擎与跨层边界

为严守 `packages/tools` 零 macOS 原生 API 符号红线，macOS 原生视觉与执行能力全部收口在 Tauri 原生壳（Obj-C + Rust）并通过 Per-Boot HMAC 签名回环桥暴露给桌面侧车：

- **原生 Obj-C + Rust 桥接**：`apps/desktop/src-tauri/native/{host_native.m,host_overlay.m}`（在 `-fobjc-arc -Wall -Wextra -Werror` 下 arm64/x86_64 零警告编译）与 `src/{host_native.rs,host_native_policy.rs,host_overlay.rs}`，经 `witness_bridge.rs` 复用同一 Per-Boot HMAC + 256 条防重放窗的回环通道新增 `POST /v1/host-native`，提供 7 个受控 op：
  - `displays`：枚举全部活跃物理显示器（逻辑原点/宽高、backing scale、主屏标记、是否含负坐标外接屏）；
  - `capture`：优先 `ScreenCaptureKit`（macOS 13+，默认排除 PiOS 自家悬浮胶囊 `NSWindowSharingNone`），缺失或失败自动回退 `screencapture` + `ImageIO` JPEG 压缩缩放（长边 ≤1280px，JPEG ≤0.78，Base64 受控封顶），并附带同代签名元数据（`display`、`scale`、`frontmostApp`、`frontmostTitle`、`frontmostPid`、`frontmostWindowId`、`imageWidth`/`imageHeight`、`logicalBounds`）与轻量聚焦元素 AX 摘要；
  - `lease_acquire` / `lease_release`：全局单操作者互斥租约（按剩余租约预算 `millis(ending)` 计时；若发生 `dispatch_unconfirmed` 自动隔离挂起至租约到期，禁止并发接管或重放）；
  - `action`：全动作集（`click`/`double_click`/`right_click`/`middle_click`/`move`/`drag`/`scroll`/`type`/`hotkey`/`open_app`/`activate_app`/`wait`），严格核验租约、`actionDigest`（SHA-256 规范载荷）、聚焦窗口一致（`focusGuard(pid)`）及元素安全分级（`elementSafety`：`0` 安全 / `1` 敏感 / `2` 未知）；
  - `overlay`：原生 AppKit 非抢焦置顶 `NSPanel` 悬浮胶囊（`NSWindowStyleMaskNonactivatingPanel` + `canJoinAllSpaces` + `NSWindowSharingNone`，显示「在听/在想/在看/在做/等确认/已停」短状态、最近识别摘要与急停按钮）；
  - `emergency_stop_state`：查询/清除全局急停与物理让权状态。
- **Retina 2x/3x 与多屏负坐标映射**：`packages/platform/src/host-native-client.ts` 与 Rust `map_point` 共享双向坐标换算与边界夹取，确保视觉模型返回的截图坐标系精准映射回真实逻辑屏幕坐标（含主屏左侧/上方负坐标副屏）。
- **轻量 AX 与截屏/写操作分层守门**：
  - `capture` 保持 `allow_missing_ax = true`，使 Chrome、Electron、微信、Finder 等无聚焦文本控件窗口可正常看图定位，同时仍硬校验锁屏、Carbon `IsSecureEventInputEnabled()`、敏感应用（`is_sensitive`）与可读 `AXSecureTextField`；
  - 所有写操作 `action` 强制 `allow_missing_ax = false`、`focusGuard(pid)` 与 `elementSafety` 全量 fail-closed 复核。
- **中英文多行输入与 `openApp` 隔离**：
  - 单行中英文输入走合成 `CGEventKeyboardSetUnicodeString`（带统一合成事件魔数标签 `0x50494F5353594E54`）；
  - 多行输入走纯 `AXSelectedTextAttribute` 写入非敏感可写 `AXTextArea`（TextEdit/Notes/Pages 白名单直通，其他非敏感可写 `AXTextArea` 需 `approved` 票据，不可写拒绝 `multiline_insert_unsupported`），**全程不使用 `NSPasteboard` 剪贴板，不把换行拆成裸 Return 键**；
  - `openApp` 将进程启动（`config.activates = NO`）与前台激活分离，激活前先经 `focusGuard`/`liveCheck` 复核。

## 3. 全员共用引擎、跨应用不断麦与毫秒让权

- **三入口统一汇流**：语音直接操控（`voice-mode-runner.ts` / `voice-mode-orchestrator.ts`）、主对话 `pi.host.*`（`chat-tools.ts` / `host-app-tools.ts`）与全员专员 `host.screen` / `host.input` / `pi.host.app`（`tool-dispatch.ts`）全部汇入 `apps/desktop/host-action-executor.ts` 与 `apps/desktop/host-native-backend.ts`（`NativeMacHostBackend`，内置 `MAC_APP_ALIASES` 中英文应用别名），共用同一全局互斥租约、原生见证、分级风控与审计记录。
- **跨应用失焦不断麦**：移除前端 `blur`/`visibilitychange` 自动断麦和 Rust `voice_local.rs` 活跃录音期前台窗口强制锁（仅在首次注册 `Scope` 时要求本机聚焦与有效票据），支持切到微信、Chrome、Finder、笔记等应用时持续收音与执行。
- **全局 `Esc` 秒停与物理键鼠毫秒让权**：
  - 原生 `CGEventTap` 监听全局 `Esc` 键（立即触发急停、撤销租约、更新悬浮胶囊、阻断后续派发）；
  - 所有 PiOS 合成键鼠事件打上自定义 userData 标签 `0x50494F5353594E54`；`CGEventTap` 过滤掉带该标签的合成事件，仅对真人物理事件生效（点击、拖拽、滚轮、按键 `0pt` 立即让权；纯鼠标移动设 `12pt` 防手抖死区）。

## 4. 分级安全边界与强确认租约交接铁律

`apps/desktop/host-risk-policy.ts` 与 Rust `host_witness.rs` / `host_native_policy.rs` 保持 100% 规则一致，实行三级分类：

1. **硬拦截（`hard_block`，永不放行、不可批准）**：
   - 锁屏、密码框/安全输入（`AXSecureTextField` / `IsSecureEventInputEnabled`）、钥匙串（`Keychain Access`）、隐私/系统安全页及**整个系统设置应用**（`System Settings` / `System Preferences` / `系统设置` / `com.apple.systempreferences` / `com.apple.systemsettings`，与原生 `host_witness.rs` 严格对齐）；
   - 危险系统快捷键（锁屏、关机、强制退出、切换安全输入等）与剪贴板敏感读取；
   - 急停激活或真人接管未清除状态。
2. **强制确认（`force_confirm`，即使开启「完全权限」也强制人工确认）**：
   - `packages/company/src/tools.ts` 的 `askTool(..., { forceConfirm: true })` 强制置 `allowAuto: false`；
   - 覆盖支付转账/下单、对外发信/发送消息、不可逆删除/清空废纸篓、高敏终端应用（Terminal / iTerm / Warp 等）、非白名单快捷键、非白名单多行文本写入，以及**全部 `return`/`enter` 回车键（裸键或组合键）与 `cmd+delete`/`cmd+backspace`**（与冻结原生 `host_native_policy.rs` 的 `approval_required_submit` 100% 对齐，杜绝误发消息/邮件/支付提交或终端执行）；
   - **强确认租约交接铁律**：等待老板点击确认卡片期间**绝对不持有全局键鼠租约**（确保真人随时可点按钮/切换窗口）；老板批准后才重新申请租约 → 重新截屏采见证并执行 `assertNotDrifted` 核对目标窗口/标题/焦点未漂移（漂移则立即 `focus_changed` 停手）→ 计算规范 `actionDigest` → 原子核销一次性 `approved` 票据 → 派发动作 → `finally` 释放租约。
3. **常规直通（`direct_safe`，连贯流畅执行，不逐次弹窗）**：
   - 普通非敏感应用切换（如微信/Chrome/Safari/Finder/备忘录/访达等）、常规指针点击/双击/右键/移动/拖拽/滚轮、普通单行中英文文本输入、白名单笔记类多行输入，以及全部非提交类安全快捷键（`cmd+c/v/a/z/shift+z/t/w/l/r/f/n`、`tab`/`shift+tab`、`space`、`backspace`/`delete`、`pageup`/`pagedown`、`home`/`end`、方向键、`escape`）。

## 5. 模型路由松绑、增量迁移 v15 与前端设置归口

- **全渠道多模态路由松绑**：
  - 删除 `packages/runtime/src/catalog.ts` 的 `offOnWire()` 硬拒绝；
  - `packages/runtime/src/model-text-stream.ts` 与 `acp.ts` 支持全部可用直连/中转站/DeepSeek 渠道及 Antigravity ACP 零工具多模态看图（`noTools` 下硬拒任何 `toolCall` 权限申请、`fs/*`/`terminal/*` 回调与 `tool_call` 通知，并继续兼容无 `toolCall` 的 ACP 协议探测帧）；
  - 思考档位优雅降级：快模型优先 `off`/`minimal`/`none`/`low` 或省略参数，慢模型优先 `medium`（单视觉模型可兼任快慢双角）；
  - 真实网络超时预算：替换旧版 `1.2s`/`2.5s` 伪硬限为适配真实多模态与中转站的合理预算，最多 8 轮视觉闭环。
- **SQLite 增量迁移 `schema-v15`**：
  - `packages/company/src/schema-v15.ts` 仅追加 `chat_routes.voice_fast_json` 与 `chat_routes.voice_slow_json`（严禁改动 `schema-v2..v14` 既有迁移与校验和），平滑兼容旧配置与自动择优回退。
- **前端统一归口（严守 6 个一级设置分组）**：
  - 删除重复组件 `VoiceControlModelPicker.tsx`；
  - 「设置 → 模型与连接 → 对话模型与智能分流」（`SettingsChatRoutesCard.tsx`）统一承载 4 行路由（前台快模型、总控大脑强模型、电脑操控快模型、电脑操控慢模型），`ModelPickerPopover.tsx` 显式展示「看图」/「仅文本」标签并按视觉能力排序；
  - 「设置 → 常规 → 语音」（`VoiceSettingsCard.tsx`）仅保留精简状态摘要与「前往模型与连接配置」一键跳转按钮；
  - 「设置 → 工具与电脑 → 本机操控」（`SettingsHostDriverCard.tsx`）在 macOS 原生引擎就绪时直接展示「macOS 原生视觉操控引擎 · 内置就绪」。

## 6. 明确披露的安全收紧项与有界残余风险

1. **两项有意识的安全收紧**：
   - 全部 `return`/`enter`（裸键或组合键）与 `cmd+delete`/`cmd+backspace` 均归入 `force_confirm` 人工确认，对齐冻结原生策略 `approval_required_submit`，防范误发消息、邮件或支付提交；
   - 整个系统设置（`System Settings` / `System Preferences` / `系统设置`）归入 `hard_block`，对齐原生见证 `host_witness.rs`，防止任何自动化修改系统隐私、安全或账号配置。
2. **明确接受的有界残余风险**：
   - `capture` 为支持 Chrome/Electron/微信/Finder 无聚焦文本框窗口看图保留 `allow_missing_ax = true`，但写操作 `action` 仍全量 fail-closed；
   - 多行 `type` 不走剪贴板且不拆裸 Return，不支持 `AXSelectedTextAttribute` 的自定义编辑框会明确返回 `multiline_insert_unsupported` 交由视觉点击/分段处理；
   - 同窗口内毫秒级动态网页 DOM 跳变、普通非敏感窗口内可见业务内容、极短暂弹窗与 `12pt` 纯鼠标防手抖死区（点击/按键/滚轮/拖拽仍为 `0pt` 即刻让权）属于有界残余风险，由操作者随时按全局 `Esc` 或物理点击瞬间接管兜底。

## 7. 真机加固、全通道截图透传与 7 款视觉模型摸底（2026-12-28）

在 `832b47f` 基础上，通过 macOS 真机实测完成了两轮定向加固与打磨：

1. **6 项真机底层加固**：
   - 拆分 `host_native.m` / `host_native_input.m` / `host_native_private.h`（全部 `<= 600` 行，0 警告），解除非文本框窗口 AX 缺失/超时连坐，保留锁屏/安全输入/敏感窗/`AXSecureTextField` 100% 硬拦并收窄 `fallbackAllowed` 仅检可见普通层窗口；
   - `pios_host_tap` 改为带超时同步安装、优先 `kCGEventTapOptionDefault` 回退 `ListenOnly`、剔除 `MouseUp`/`KeyUp`/`FlagsChanged` 防误杀，并修复 `openApp` 后台可靠激活前台窗口；
   - `host-action-executor.ts` 在高危强确认批准后若 PiOS 自身抢焦，自动冷却并调用 `activate_app` 还原原目标窗口，再执行 `assertNotDrifted` 严格复验；
   - `host-risk-policy.ts` 精确区分动作语义，复合口令不再误伤 `open_app`/`scroll`/单行 `type`；
   - `main.rs` 允许本地聚焦主窗口发消息或批准卡片时显式恢复 `emergency_stop`（严禁模型或侧车自清）；
   - 新增 `packages/runtime/src/tool-images.ts`，打通 MCP + Pi SDK + 直连 API 四协议对 `pi.host.screen`/`host.screen` 的真实多模态 Image 透传，并自动清理超过 2 轮的旧工具截图。
2. **5 项真机体验打磨**：
   - `voice-mode-runner.ts` / `voice-mode-ndjson.ts` 增加安全代码围栏剥离、单步 `host`/`pios` 免手算 UTF-16 `span`、`mixed` 原文精确子串校验、`isPureHostVoiceIntent` 确定性直通、`createFastDecoder` 容错缺尾随换行与空行；
   - `parseInput` 允许指针类动作省略 `display` 默认 `"primary"`，配合 `pi.host.screen` 返回 `isPrimary`；
   - `voice-mode.ts` 空闲态点击停止按钮不误锁硬件 `emergencyStop`；
   - `host_native.m` / `macos_witness.rs` / `host_witness.rs` 识别 `UserNotificationCenter` / `CoreServicesUIAgent` 系统弹窗挡前台并硬拒返回 `system_dialog_active` 明确中文引导；清理 2 处「独立 CuaDriver」及前端 3 处「逐次确认」旧文案。
3. **macOS 真机实测与 7 款视觉模型定位摸底**（逻辑屏 `1680×1050` @2x，截图 `1280×800`，计算器窗口图像框 `x=297..472, y=376..686`）：
   - 真机已实测通过：主对话 SCK 截屏多模态透传 + 打开计算器视觉点击 `7 + 8 = 15`（92.7% 缓存命中）、TextEdit 零剪贴板中文输入、PiOS 抢焦态批准 `return` 确认卡自动切回换行并输入 `OK`、置顶不抢焦 `NSPanel` 胶囊（`layer=3`, `sharing=0`）。
   - 本机 7/7 款可用看图模型在统一计算器单步看图定位中 **100% 通过且 4 键图像坐标互相一致在 ±1px 内**（`7:[323,536..537]`、`+:[446..447,619]`、`8:[364..365,536..537]`、`=:[446..447,660..661]`）：`gpt-6.2-sol`（**13.51s**，55 tok，推荐快模型）、`gemini-4-hydrogen:low`（**15.24s**）、`gemini-helium:low`（**16.69s**）、`gpt-6.3-astra`（**17.63s**，55 tok，推荐慢复核）、`gpt-6.1-terra`（18.34s）、`deepseek-flash`（30.41s，内置长思考 2.7k–3.9k tok）、`gemini-4-neon:low`（30.41s）。
   - **未验证边界**：含 5 项打磨的新离线包（`131.67 MiB`，SHA-256 `1d841d61...`）待换装后现场复测新版连续语音 `voice.mode.submit` 端到端、`system_dialog_active` 弹窗引导、真实 OS 锁屏、真实 GUI `AXSecureTextField`、执行中物理让权与真实麦克风本地转写。
