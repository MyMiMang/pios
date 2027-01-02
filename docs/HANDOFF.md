# PiOS（派司）· 全栈交接与接线索引（截至 2027-01-02）

## 接手速览（新开发者 / Agent 必读第一屏）

- **2027-01-01 更新全量四泳道复查、底层治本修复与两轮非作者独立终验收口（2027-01-02，基线 `4a424b4..a411543` → 修复合入 `main@07533b7`，零新 SQLite 迁移/零新 npm 或 Cargo 依赖）**：① **四泳道深审问题总账（1 P0 + 13 P1 + 开源/跨端 P2）与修复提交**：**后端/契约/QA（`4e3a0a1`、`8be89ed`、`4965542`、`7752dd1`、`87ecee2`、`1d4e73f`）**根治 P0 `apps/desktop/chat-tools.ts:222` 专员 `host.input` 裸传退化为 `{}`（改为 `schema(inputSchema, ["kind"])` + 全工具 Schema 单测）；根治 P1 `packages/company/src/qa-gate.ts` 误杀同组专职验收岗自锁并补齐生产结项真实接线（新增 `apps/desktop/qa-target.ts` 并暂存，同步 `docs/AUTONOMOUS_ARCHITECTURE_V2.md` 第 98 行与 `schemaVersion` 契约，补齐临时 Git/SQLite 集成回归）、`orchestrator.ts` `drainBarrier` 队列竞态与发布不否认、`front-lane-gate.ts` 纯传图误触发、`remote-gateway.ts` 已配对上传体限额、`packages/platform/src/business.ts` 408 `ipc_timeout` 结构化响应、`release-probe.ts` 写锁超时释放与提交前复核、`packages/company/src/services.ts` 封存冻结保护；**Rust/Watchdog/Win32（`2e2442d`、`84680d0`、`80b6851`、`aa51b3a`）**根治 `watchdog/mod.rs` & `transaction.rs` 终态后安全清理废弃 `rollback_slot`（杜绝每次热升级泄漏 ~156 MB）、消除 `release_trial.rs`/`watchdog/uds.rs` 对 `schemaVersion==16` 硬编码、`watchdog/uds.rs` 非对象 JSON panic、`win32_acl.rs` ACE/SID/Base64 校验、`sidecar.rs` Job 析构顺序与超时分类、`ipc_policy.rs` 拆 `Transfer`/`MediaRead` 通道与 30s 聊天写入超时、`business.rs`/`ipc_transport.rs` 隔离 400/408/413/503 错误码不误报 `identity_mismatch`，并完成 `win32_job.rs`/`win32_acl.rs` 跨端 ABI 逐字段静态复核（0 P0/P1，记录 2 项跨端 P2）；**前端与二轮复验修复（`5d7b9cc`、`bf502fb`）**根治发消息瞬态重试与 `clientId` 对账（`runResilientSend`）、在途同步代次补丁、多图串行拥堵重试、错误分层/IME/`StartupGate`/单一人格投影，并针对第一轮独立终验检出的 P1（`index.html` 内联主题脚本违反严格 CSP `default-src 'self'`）与 P2（`useOrcaWorkbenchLayout.ts` `1280→480→1280` 缩放后侧栏不自动恢复）新建同源外部脚本 `apps/console/public/theme-init.js` 与 `resolveResponsivePanelTransition` 根治；**开源/CI/卫生（`23e8378`）**修复 `stage-desktop.mjs` 根上溯、`check-secrets.mjs` Linux 路径回归、`.gitignore` 忽略 worktree `node_modules` 链接、`.github/workflows/ci.yml` 顺序，并核实 37 个历史 detached worktree 中仅安全清理 `.local/tmp/v2-asr`（其余 36 个含未提交改动予以保留）。② **全量离线门禁（`main@07533b7`，Node `v24.20.0` + `PIOS_OFFLINE=1`）**：`npm run check` 全绿——`check:static`（1,108 文件 / 49 份 CSS 零重排 / 0 密钥）、`check:isolation`（1,103 文件）、`typecheck` 0 错、`npm test` **1,731/1,732 通过**（0 失败/取消，仅 1 项 Win-only 跳过）、主包 `index-CxuzPNDU.js` **`442.43 kB`**（`442,432 B < 500 kB`）+ `theme-init.js`（`603 B`）、`stage:desktop`（0 符号链接）；Rust `1.100.1` `cargo check` 通过、`cargo test` **142/142 通过**（`pios-desktop` 124 + `pios_watchdog` 18，+2 真机手测 ignored）、`cargo clippy --all-targets -- -D warnings` **0 警告**、`watchdog-e2e` **2/2 通过**。③ **重签离线包与专职非作者两轮独立终验**：离线打包并经 `"PiOS Local Code Sign"` 内到外重签通过 `codesign --verify --deep --strict`，交付包路径 `<REPO_ROOT>/apps/desktop/src-tauri/target/release/bundle/macos/PiOS.app`（`135.83 MiB` / `156M`，0 符号链接，`CDHash=285e605e6796abc0f7763530e048c39f15f25dfb`，`pios-desktop` SHA-256 `2d925cbf0fc1469c96fcb92fd40aa8f7817e38e8afb2b7d7a7f2eaac336c0d05`，`pios_watchdog` SHA-256 `e44979ed24767e65f6139cddf607e1ea59749ab7e465c3c50b8c7b2c2a195a2f`），未碰运行中的 `/Applications/PiOS.app`；专职「质量与体验验收专员」（`4768aa36`，全程只读零改动）首轮（`e4104ad7`）检出 P1 CSP + P2 缩放阻断打回，修复重签后二轮（`a25e93f0`）独立验活 **PASS 放行**（包内 `runSidecar` + `0700` 隔离底座 + 无头 Chromium 1243 实测 CSP `console/pageerror = 0/0`、浅/深双主题宽窄缩放侧栏与外观入口自动恢复、文字/14 KB 小图直传/5.8 MB 大图分片上传发送全 200 无弹回无误报、4 张双主题及 `480×760` 窄屏 PNG 零溢出全命中、11 项原版反例 70/70 + Release `pios_watchdog` UDS 2/2 含旧包槽位清理 + `host.input` 完整 Schema）。④ **明确未验证项**：进程内未破坏性热替换运行中 `/Applications/PiOS.app`（交外部宿主安全换装）、无物理 Windows 10/11 真机手测、离线未测线上付费模型长链路、仅本地签名未做 Apple/Windows 商业签名公证、本地无多模态人工审美目检。

- **自主编排 V2 全波次收口（波次 0–3C + 启动卡顿/连接死循环急修 + 打包目录修正，2027-01-01，基线 `e124a08` → `8968540`，SQLite 增量 `v16`，零新 npm/Cargo 依赖）**：① **启动性能与前端连接稳态（`4a424b4`、`414724b`）**：消除启动期同步 Git 工作树风暴、`approvals` 与 9.5 万行 `events` 全表扫描；为 `useConsoleApp.ts` 补单调代际令牌 `verifySeqRef` 与单次挂载校验，根治重启后界面反复重连触发保护锁死在「连接已停止」。② **无人热升级与无损续跑（波次 3A：`5946a4a`、`8567cbf`、`9e06da2`、`8968540`）**：冻结 V4.1 跨端摘要与同 schema 边界契约，落地 Node 排空封存/单写提交/失败回交隔离、`apps/desktop/src-tauri/src/bin/pios_watchdog.rs` + `src/watchdog/*`（macOS APFS `renameatx_np` 原子双向换包、私密单写锁、普通启动崩溃恢复、Tauri 2 打包兼容布局）与真实 Rust↔Node 跨进程联调。③ **日常零推理健康守护（波次 3B：`9e06da2`、`96e9c6d`）**：复用 `v16` `watch_state`/`defect` 表落地 `health-policy.ts`（确定性指纹、假阳性排除、24h/每小时 2 单滑窗限流、本地 Hindsight 连败 3 次后每小时 ≤2 次防重启风暴、每日零模型纯规则反思与首拍延后 5 分钟防抢跑）。④ **四项收口加固（波次 3C：`931a197`）**：`qa-gate.ts` 非作者独立验收与归档防撞、`front-lane-gate.ts` 前台高危工具硬剥离与零推理升级转交、`effect-tier.ts`/`local-write-reconcile.ts` 工具效果 A/B/C 分级与本地 B 类写超时只读 Git 自动核实、ACP/MCP 冷启动挂载阈值加固。⑤ **全量离线门禁与固定证书换装验活**：Node `v24.20.0` + `PIOS_OFFLINE=1` 全仓 **`1,711/1,712` 通过**（0 失败/取消，仅 1 项 Win-only ACL 专测跳过）、主包 **`434.06 kB < 500 kB`**、Rust **`134/134` 通过**（`pios-desktop` 118 + `pios_watchdog` 16，+2 真机手测 ignored）、Clippy **0 警告**、`check:static`（1,101 文件 / 49 份 CSS / 0 密钥）、`check:isolation`（1,096 文件）全绿；离线打包并经 `"PiOS Local Code Sign"` 重签 `PiOS.app`（`135.73 MiB` / `156M`，0 符号链接，`pios-desktop` SHA-256 `c0e7c857...`，`pios_watchdog` SHA-256 `ab9047bb...`）后已安全热换装 `/Applications/PiOS.app`，实测双进程与两条前端长轮询连接稳定在线、SQLite `quick_check` 通过、`nativeReady: true` 无权限复弹、Hindsight `ready`（160 条已同步）且零错误日志。⑥ **明确未验证项**：真实断电/签章大包实机无人热升级演练、真实线上模型端到端维护闭环、物理 Windows 10/11 真机手测与 Apple/Windows 商业签名公证仍标为未验证。
- **主对话 / 专员接入共享原生悬浮控制胶囊（2027-01-01，基线 `5ba3938` → 合入 `59576d9`/`5e37eff` 与本波总装，零 SQLite 迁移/零新依赖/零新增悬浮 UI/复用既有 `host-native` overlay 与单操作者租约）**：① **统一协调器与三入口接线**：新增 `apps/desktop/host-overlay-coordinator.ts`（158 行，import 零副作用，显式 `close()`/`unref()` 清理，纳入 `scripts/stage-desktop.mjs`），在 `host.ts` 构造唯一共享实例并同时注入 `chat-tools.ts`（主对话 `invokeChatTool` 与专员 `guardedAgentHost` 的 `pi.host.{screen,input,app}`）与 `orchestrator.ts`/`voice-mode-orchestrator.ts`（语音 `voiceOverlay`）；`host-action-executor.ts` 仅在 `force_confirm` 推送 `awaiting_approval`（避免全权普通操作闪屏），并在 `pi.host.screen` 释放租约失败时复查急停态避免吞掉中途停手/接管；协调器串行发送文本清洗后的状态帧，结束/失败/取消/`8s` 空闲自动隐藏，急停/真人接管保留 `1.8s`「已停手」且不被紧随的 `finishRun` 抹除，并发 `lease_busy` 抢锁失败不关闭持有者胶囊，语音模式优先并在非语音操作后恢复 `voiceState`。② **全量离线门禁与可换装离线包**：Node `v24.20.0` + `PIOS_OFFLINE=1` 全仓 **1,610/1,611 通过**（229 文件，含新增 `test/host-overlay-coordinator.test.ts` 7/7，0 失败/取消，仅 1 项 Windows ACL 专测在 macOS 跳过）、Rust `1.100.1` **112/112 通过**（针对最新暂存 runtime 复跑，+2 既有真机手测 ignored）、Clippy **0 警告**、`check:static`（1,038 文件 / 0 密钥 / CSS 48 文件 0 违例）、`check:isolation`（1,033 文件）、`typecheck`、`build`（主包 **`390.46 kB < 500 kB`**）、`stage:desktop`（0 符号链接）全绿；离线打包完成并经 `"PiOS Local Code Sign"` 内到外重签与 `codesign --verify --deep --strict` 通过，可换装离线包路径 `apps/desktop/src-tauri/target/release/bundle/macos/PiOS.app`（`134.61 MiB` / 磁盘 `154M`，`pios-desktop` SHA-256 `872a2266823ef48cbe17725ede41806e26285e5a62af618779ad012dbddb5c1a`）。③ **明确未验证项**：严守进程内不自停、不重启侧车、不自行替换 `/Applications/PiOS.app` 铁律，待外部宿主/老板换装新包后在真机桌面复核主对话与专员操控时胶囊置顶不抢焦展示、阶段文案切换、点击「停手」/`Esc` 急停中止与自动收起。
- **MiniSkydive 上游迭代核查与路线 C 精选能力总装（2027-01-01，基线 `f525bb64` → 合入 `737062d2`/`dc97fa76`/`7715241b`/`1334f90a`/`c807e0e` 与本波总装，零 SQLite 迁移/零新依赖/零修改上游/`computer_delegate` 继续硬拒）**：① **上游核查与钉版裁定**：上游 `MiG-NJU/MiniSkydive` `main` 推进至 `b7c2c19`（相对 PiOS 钉版 `9cd2a19e` +217 提交/179 文件；相对官方 `v0.2.0` tag `a1ba7af5` +223 提交/221 文件），最新 Release `v0.2.1-windows-preview` 仅含 Windows 预览包，官方 macOS DMG 仍为 `v0.2.0`，故维持 `miniskydive-releases.json` 钉版 `9cd2a19e` 不变。② **路线 C 落地四项能力**：(a) 原生前台多屏定向截屏与悬浮胶囊跟屏（macOS + Win32 回传 `displays[]`，`host-action-executor`/`voice-mode-runner` 省略 `display` 绑定截屏所在副屏，显式跨屏点击先于强确认与派发拦截）；(b) 跨端自定义全局语音快捷键（`voice_hotkey_parse.rs` + 零 Node 依赖 `packages/contracts/src/voice-hotkey.ts` 禁区/别名对齐、原子热切换与冲突回滚、前端 `VoiceWakeSection` 物理 `ev.code` 录制 + IME 防护 + 中文提示）；(c) `voice-mode-ndjson.ts` DSML/JSON 容错恢复（结构校验后放行）；(d) `voice-asr-clean.ts` 识别元数据/模板噪声清洗；`stage-desktop.mjs` 同步登记 `voice-asr-clean.ts` 与 `voice-hotkey.ts`。③ **全量离线门禁与可换装离线包**：Node `v24.20.0` + `PIOS_OFFLINE=1` 全仓 **1,603/1,604 通过**（228 文件，0 失败/取消，仅 1 项 Windows ACL 专测在 macOS 跳过）、Rust `1.100.1` **112/112 通过**（+2 既有真机手测 ignored）、Clippy **0 警告**、`check:static`（1,036 文件 / 0 密钥 / CSS 48 文件 0 违例）、`check:isolation`（1,031 文件）、`typecheck`、`build`（主包 **`390.46 kB < 500 kB`**）、`stage:desktop`（0 符号链接）全绿；离线打包完成并经 `"PiOS Local Code Sign"` 内到外重签与 `codesign --verify --deep --strict` 通过，可换装离线包路径 `apps/desktop/src-tauri/target/release/bundle/macos/PiOS.app`（`134.25 MiB` / 磁盘 `154M`，`pios-desktop` SHA-256 `81a14b1df7f7125b00f9d7fd7a72a0f1235fc691bdb4ebadcdc9d8715dc521bd`）。④ **明确未验证项**：未自行替换 `/Applications/PiOS.app` 或退出运行中侧车（待老板外部换装）；Windows 编译与运行、物理外接双屏实测、macOS 真机自定义全局按键触发均标为未验证。
- **语音 + 视觉电脑操控架构级重做 + 真机全链路加固与 5 项打磨（路线 C · 2026-12-28，基线 `832b47f` 后新增真机加固与全通道截图透传，增量 SQLite v15、零新 npm/Cargo 依赖、严禁接入 `computer_delegate`）**：① **W1 macOS 原生视觉引擎与悬浮胶囊**：拆分 `apps/desktop/src-tauri/native/{host_native.m,host_native_input.m,host_native_private.h,host_overlay.m}`（arm64/x86_64 `-fobjc-arc -Wall -Wextra -Werror` 0 警告）与 `src/{host_native,host_native_policy,host_native_tests,host_overlay,host_overlay_tests}.rs`，经 Per-Boot HMAC 回环桥提供 `POST /v1/host-native`（7 op）；SCK 优先 + `screencapture`/`ImageIO` 缩放 JPEG（排除 `NSWindowSharingNone` 胶囊）、Retina 2x/3x 与负坐标多屏精准映射；**真机 6 项加固 + 5 项打磨**：解除非文本框窗口 AX 缺失/超时连坐（保留锁屏/Carbon 安全输入/敏感窗/`AXSecureTextField` 100% 硬拦，`fallbackAllowed` 仅检可见普通层窗）、`pios_host_tap` 带超时同步安装并优先 `kCGEventTapOptionDefault` 回退 `ListenOnly` 且剔除 `MouseUp/KeyUp/FlagsChanged` 防误杀、`openApp` 可靠激活前台窗口、识别 `UserNotificationCenter`/`CoreServicesUIAgent` 系统弹窗挡前台并硬拒返回 `system_dialog_active` 明确引导、主窗发消息/批准卡片允许本地恢复 `emergency_stop`、`voice_local.rs` 解除活跃录音期前景锁跨应用不断麦。② **W2A 多模态模型路由松绑与全通道工具截图透传**：`schema-v15.ts` 持久化 `voice_fast_json`/`voice_slow_json`；废除 `offOnWire()` 开放中转站/DeepSeek/Antigravity ACP 零工具看图；新增 `packages/runtime/src/tool-images.ts` 打通 MCP + Pi SDK + 直连 API 四协议对 `pi.host.screen`/`host.screen` 的真实多模态 Image 透传并自动清理超过 2 轮的历史工具截图。③ **W2B 统一执行层、三级风控与语音快慢打磨**：`host-action-executor.ts` 汇合语音/主对话/专员三入口共用租约与三级风控（全权下 `force_confirm` 仍强制人工确认；批准时若 PiOS 自身抢焦自动冷却并 `activate_app` 还原原目标窗口后 `assertNotDrifted` 复验，杜绝批准后漂移死锁）；`host-risk-policy.ts` 消除复合口令对 `open_app`/`scroll`/单行 `type` 的误伤连环弹窗，保留提交/支付/删除/全部 `return`/`enter` 与 `cmd+delete` 强确认；`voice-mode-runner.ts`/`voice-mode-ndjson.ts` 新增安全剥离 Markdown 代码围栏、单步 `host`/`pios` 免手算 UTF-16 `span`、`mixed` 原文子串校验、`isPureHostVoiceIntent` 确定性直通、`createFastDecoder` 容错缺尾随换行/空行、指针动作省略 `display` 默认 `"primary"`（配合 `pi.host.screen` 返回 `isPrimary`）；`voice-mode.ts` 空闲态点停止按钮不再误锁硬件急停。④ **W3 前端统一归口**：删除 `VoiceControlModelPicker.tsx`，严守 6 个一级设置分组并清理 3 处残留「逐次确认」及「独立 CuaDriver」旧文案。⑤ **全量离线门禁与真机实测结论**：Node `v24.20.0` + `PIOS_OFFLINE=1` 全仓 **1,272/1,272**（0 失败/取消/跳过）、Rust **87/87**（+1 既有手动诊断 ignored）、Clippy **0 警告**、`check:static`（879 文件 / 0 密钥）、`check:isolation`、`typecheck`、`stage:desktop`（0 符号链接）、主包 **`308.77 kB`**、离线包 `apps/desktop/src-tauri/target/release/bundle/macos/PiOS.app`（`131.67 MiB`，SHA-256 `1d841d6100bb4f899b0a537f5123c37ee1e5a9813ea7a19ed2236ce25919ab74`）全绿。macOS 真机已实测通过：主对话 SCK 截屏多模态透传 + 打开计算器视觉点击 `7 + 8 = 15`（缓存命中 92.7%）、TextEdit 零剪贴板中文输入、PiOS 抢焦态批准 `return` 确认卡自动切回换行并输入 `OK`、置顶不抢焦 `NSPanel` 悬浮胶囊（`layer=3`, `sharing=0`），以及本机 **7/7 款可用看图模型**（中转站/DeepSeek/Antigravity ACP）真实计算器坐标定位全部 ±1px 对齐（最快 `gpt-6.2-sol` 13.51s、`gemini-4-hydrogen` 15.24s、`gemini-helium` 16.69s、`gpt-6.3-astra` 17.63s）。⑥ **明确未验证项**：最新 5 项打磨离线包（`1d841d61...`）尚未替换 `/Applications/PiOS.app`（待老板确认是否配置本机固定签名证书以免换包重勾权限），故新版连续语音 `voice.mode.submit` 端到端、真机 `system_dialog_active` 弹窗提示、真实 OS 锁屏/GUI `AXSecureTextField`/真人执行中物理抢焦与真实麦克风本地转写尚待换装后实测。
- **前序 · 语音操控独立模型选择配置（`7bebe46`，已被上方 2026-12-28 路线 C 架构重做取代并统一归口「设置 → 模型与连接」）**：① 后端（`291fc21` / `9fcc1e8`）：`packages/contracts/src/{phase3,ipc}.ts` 新增 `VoiceConfigView.controlModel`（默认 `null` 跟随前台快模型）、`VoiceControlModelIssue`/`VoiceControlModelStatus` 与 `ErrorCode` 的 `route_unavailable`；`packages/runtime/src/model-text-stream.ts` 新增 `diagnose` 核验直连流式/abort/快通道 `thinking:'off'` 线缆生效/慢通道非 `off` 思考档；`apps/desktop/voice.ts` 原子持久化 `controlModel` 并校验必须位于 `allowedModels`；`apps/desktop/{voice-mode-runner,voice-mode-orchestrator,host,orchestrator}.ts` 用 `controlModel` 覆盖语音快（`thinking:'off'`）/慢（优先 `medium`）回路且绝不改动普通对话/大脑路由，不兼容时经 `CompanyError(\"route_unavailable\", ..., { userDetail })` 返回明确中文原因，补齐 `test/voice-control-model.test.ts`（281 行）。② 前端（`7bebe46` / `6335d0f`）：新建非原生选择器 `apps/console/src/components/VoiceControlModelPicker.tsx`（132 行，零原生 `<select>`），接入 `VoiceSettingsCard.tsx` / `SettingsGeneralPanel.tsx` / `SettingsWorkbench.tsx`，默认「跟随前台对话模型」并展示 `controlModelStatus` 不可用中文告警与「恢复跟随前台对话模型」按钮；`apps/console/src/api/{voice-control,ipc-errors,demo-phase3}.ts` 与 `apps/console/src/state/voice-mode-engine.ts` 无损透传 `route_unavailable` 中文详情不误报 `stream_lost`，补齐 `test/console-voice-control-model.test.ts`（555 行）。**全量离线门禁、目检与新包验活**：`main@7bebe46` 全量离线门禁全绿（Node 175 文件串行 **1229/1229** 零失败跳过、`check:static` 857 文件 / `check:isolation` 852 文件 / `typecheck` 0 错 / `stage:desktop` 零符号链接、主包 `index-CDVgm5yb.js` **308.21 kB**、Rust `check`/`test` **67/67** + 1 条既有真机诊断 ignored + `clippy --all-targets -- -D warnings` 0 警告）；无头 Chrome 4 场景目检全绿（light/dark × 1180/480，零原生 `<select>`、9 项可选、切换/不可用中文告警/一键恢复全部通过，均 `0px` 溢出/无菜单截断/0 报错）；`PIOS_OFFLINE=1` 新打离线 `PiOS.app` 位于 `apps/desktop/src-tauri/target/release/bundle/macos/PiOS.app`（版本 `1.0.0-m1.1`，构建时间 `2026-12-27 23:38:30 +0800`，6,807 文件 / `137,240,298` 字节 / 磁盘 `149M`，`Contents/MacOS/pios-desktop` `13,614,976` 字节、SHA-256 `6e4df77c83393fbb28b5dcbe60716c78130ca3756ed733ecd06fd8cac0a7cfd4`，8/8 关键源码逐字节一致）；隔离拉起包内真实 `sidecar.ts` 验活全绿（HMAC 握手、默认 `hostControl/fullAccess=false`、默认跟随前台→选定模型落盘重启持久化→切换 `supportsStreaming:false` 模型返回 `no_streaming` 中文提示且 `voice.mode.submit` 实拒 `route_unavailable`→恢复跟随、`chatRoutes` 零变动、`exit=0`）。当前 `/Applications/PiOS.app` 仍为旧装机包（`2026-12-27 14:42:41 +0800`，SHA-256 `dde97389eefd4d9b494d7beba2715649a470244314a29ef1aa7903d6d0a18215`）；依系统红线严禁在当前进程内停止侧车或自替换自身，已交付新离线包路径与校验和供外部宿主完成原子换装。
- **前序语音与 ACP 基线（`4670416`、`d03726c`、`a9ea12a` 已合 `main`）**：`4670416` 修复连续语音操控启动 `busy` 误报 `stream_lost`（结构化错误码判定纯函数 + `VoiceModeBar` 重试复原 `listening`，旧包 `9e039b52...` 已被本轮 `6e4df77c...` 取代）；`c0897c2`+`d03726c` 接入单句本地流式识别（`voice-single-local.ts`，不可用不回退云端）并修复前端错误吞没与 `voice.transcribe` 冲突中文提示；`70d3a82`+`a9ea12a` 将 Antigravity ACP 坏回包归为有界软故障、纯派司语音整句免 Fast 误拦，本机/混合/模糊仍守 `offOnWire`、逐动作真审批与统一护栏，`computer_delegate` 硬拒且 MiniSkydive 默认不接生产。
- **真机未验证（须老板现场）**：外部宿主原子换装 `/Applications/PiOS.app` 后的装机重启持久化与真实模型语音操控快慢回路实测；真实 OS 锁屏、无凭据真实 GUI 密码框（`AXSecureTextField`）及执行中真人键鼠打断让权。离线夹具与隔离包内侧车验活均不能代签。
- **前轮：语音操控模式——一键连续听、快慢双模动作回路与统一受护栏执行（T1–T3 + 总装收口）**（`dddf643` + `4b37ee8` + `256c891` + `28c81ef` + `211d332`，零 SQLite 迁移、零 Cargo/NPM 新依赖、零修改 MiniSkydive 上游）：① **三路线比选定案**：在[语音操控模式设计](VOICE_CONTROL_MODE_DESIGN.md) 对比 A（C2 仅加连续听）/ B（MiniSkydive MCP `computer_delegate`）/ C（PiOS 自建连续控制器与快慢回路，复用原执行链）并裁定 **方案 C**，否决且继续硬拒 `computer_delegate`；确立其他 Agent 复用既有岗位 `host.screen`/`host.input`/`pi.host.app` 汇合统一受护栏执行器 `apps/desktop/host-action-executor.ts`，共享同一租约与护栏但不共享授权；② **快慢双模与混合句路由**：`packages/runtime/src/model-text-stream.ts` 提供无工具流式文本增量与显式 wire `thinking:'off'`/`fast` 校验；`apps/desktop/{voice-mode,voice-mode-ndjson,voice-mode-runner,voice-mode-orchestrator}.ts` 落地 `Fast` NDJSON 边吐边排真审批、`Slow` 复核/熔断与同 Run 有序混合句（本机+派司任务/提醒/查询），本波仍保持逐动作真卡确认（开完全权限也不免卡），锁屏/密码框/敏感窗/焦点漂移/真人键鼠让权与 350ms 准备/150ms 在途照旧；③ **原生可选本地识别与同一入口前端**：Rust 新增默认关闭的 macOS 系统 `Speech`/`AVFoundation` 极薄 Obj-C shim（`voice_local*.rs` + `native/voice_local.m`，非 macOS stub），`session.rs` 守卫 `Scope` 租约与失焦/断链同步释资源；Console 保持主对话栏唯一 `ChatVoiceInputBtn`，非驻留菜单/设置切换单句或连续操控及 2 秒撤回/先确认/直达发送策略，支持在听/在想/在做可视状态与一键/裸停词/Esc/失焦/断链全释放麦克风；④ **未验真机项（需老板现场）**：真实 OS 锁屏、GUI 密码框（`AXSecureTextField`）、执行中老板手动打断、首次麦克风 TCC、可选本地识别资产与实配端点整轮端到端；本波严守红线不换装 `/Applications/PiOS.app`。
- **前轮：语音操控电脑一键入口（C2）+ Rust↔Node 原生见证桥 + MiniSkydive Phase 2 路线 C**（`7dc67aa`–`a12c518`、`908c622` + `39594f6`）：裁定 C2 单句入口（[设计](VOICE_CONTROL_DESIGN.md)），落地 `witness_bridge.rs` / `host-witness-bridge.ts` 双端 HMAC-SHA256 原生见证桥注入 `pi.host.*` 护栏与 `host.action` 投影；MiniSkydive Phase 2 裁定路线 C 并固定 `v0.2.0` `darwin-arm64` DMG（`9cd2a19e...`，`miniskydive-dmg.ts`、`manifestSha256` `843b1da1...2720`），隔离双次 MCP `initialize` 验通且留存 [Phase 2 真机护栏报告](MINISKYDIVE_PHASE2_REAL_MACHINE_REPORT.md)，生产入口默认仍未接通。
- **前轮：前台主动引擎 + 压屏治理、同岗并行、代码地图、响应加速与结项回执**（`907aa4b` + `bf12b92` + `10a152e`，SQLite `v14`；及 `1fd8643` + `059e1bf` + `aba8d89` + `528926b` + `7788e38` + `c68e54b`）：落地前台确定性主动提醒账本/防打扰/轻量思考与提醒防误写长期记忆、主对话单行活跃摘要条与四要素紧凑结项回执、同岗并发隔离、常设编制与 `docs/CODE_MAP.md`、响应加速真下发、事务性结项回执 Outbox 与全通道插话零竞态闭环。见[架构规则](ARCHITECTURE.md#前台主动引擎边界确定性骨架到点先想再开口与零记忆污染2026-12-26)。
- **版本与状态**：`https://github.com/MyMiMang/pios.git` · `main` · `com.pios.app` · `1.0.0-m1.1`（不自动更新）。在自动切号（`dfe37cb` + `b62b12f` + `d1a1f54`）、消息乐观回显、三栏统一框架、归档小组 60 天清理（SQLite `v13`）、Hindsight 1.3.0 / 自管权限、仿 DSH 提示缓存与双行标签栏基础上，主线已涵盖上下文预算与阈值交棒、全通道插话、结项回执、响应加速、压屏治理与代码地图、前台主动引擎（`10a152e`，SQLite `v14`）及本轮 MiniSkydive Mac Phase 2（`908c622` + `39594f6`）。
- **历史离线包（C2，不含本波修复）**：该轮语音操控入口与 Rust↔Node 原生见证桥（`a12c518`）离线 Tauri 打包产物当时为 `131.06 MiB`（`Contents/MacOS/pios-desktop` SHA-256 `c53bfdbeae2baf2d6098d92ee083277c24486e6139ace2bffda958a849052973`），已由本波 `main@0fb55a0` 新包（见首屏第 2 条）覆盖。
- **聊天附件**：视频、图片和各类普通文件共用每条 50 个、每个 50 MB 的限制。发送只读副本；可自动压缩、转码或合包，点击视频与图片组默认直接在右侧工作台多标签打开（全屏灯箱退为次级放大按钮）。入口见「成品预览和参考资料」。
- **历史离线验证（C2）**：`main@a12c518` 全量离线门禁通过：Node `v24.20.0`、`PIOS_OFFLINE=1` **1167/1167**（169 个测试文件分批串行，0 失败/取消/跳过），Rust `1.100.1` **60/60**（+1 `#[ignore]` 诊断）、Clippy **0 警告**；静态 **826 文件**（CSS 零重排 **41 文件**、`secrets audit: 0 findings`）、隔离 **821 文件**、`typecheck`、`build`（主包 **296.46 kB**，`< 500 kB`）、`stage:desktop`（0 符号链接）、无头 Chrome 浅/深双主题与窄屏 `480×760` 零报错目检及 `git diff --check` 全绿。详见文末。
- **12-23 四合一升级**：`front` / `brain` 并发与流式输出解耦（保留前台最后执行槽，`pi.brain.supplement` 静默追加或转向，`replyToId` / `unansweredPrior` 不再拼进原话）；CLI/API 共用 `UnifiedAccountQuota` 六态、脱敏 `0600` 缓存、批量探测、响应头和 DeepSeek 余额探针、同渠道切号、冷却复探与 `runtime.quota.refresh`（OpenCode 不支持官方额度查询）。前台、大脑直聊与任务态的 `pi.runtime.status` / `pi.runtime.probe` / `pi.runtime.account_ops` / `pi.diagnostics.recent` 保留角色隔离、脱敏、标准模式审批和跨模型禁令；界面逐屏重构受 `scripts/css-motion-guard.mjs` 零重排门禁约束，已修复并发 `review` 与 `yield` 竞态。
- **项目执行自愈与组长自助推进底座**：系统兜底处理空手结束、工具空转、前置未合入和范围冲突；组长只在本人负责的项目/部门内透视并安全推进，监管条、进度卡和项目板轻量披露状态。六项工具及边界见[项目执行自愈与组长自助推进](#项目执行自愈与组长自助推进2026-12-23)。
- **12-23~12-26 MiniSkydive Mac Phase 1–2 与开源就绪**：Phase 1 合入跨平台执行/单操作者租约、原生探针、受控 4 工具适配（默认不接生产，兼容 CUA `0.76.3`，硬拒 `computer_delegate`/任意 `save_path`/非 `http(s)`）、Apache-2.0 物料及 CI（`check:static` 禁止 `packages/tools/src/` 用 macOS API）。Phase 2（`908c622` + `39594f6`）裁定路线 C 并固定 `v0.2.0`（`9cd2a19e...`）`darwin-arm64` DMG（`f439c45f...4b1b`）与 `manifestSha256`（`843b1da1...2720`），新增 `miniskydive-dmg.ts` 打通 `miniSkydiveRelease()` 真实 asset 与隔离双次 MCP `initialize`（`darwin-x64`/Windows 继续 fail-closed），留存 A5 真机护栏诊断（[Phase 2 真机护栏报告](MINISKYDIVE_PHASE2_REAL_MACHINE_REPORT.md)，OS 锁屏/GUI 密码框/生产 MCP 真人打断标为未验证）；生产路径仍未接通。文件与升级步骤见[模块地图](MODULES.md)和[升级 SOP](MINISKYDIVE_UPGRADE_SOP.md)。
- **硬红线速查**：仅 `packages/pi-adapter/src/*.ts` 允许导入未修改的官方 Pi SDK；严禁系统或模型私自换模型（仅允许同渠道同模型健康切号与阶梯重试，换模仅由老板显式拍板）；设置页严守 6 个一级入口；UI 严守 `docs/DESIGN_LANGUAGE.md`（容器嵌套 ≤1 层、零布局重排 CSS 动画、关键信息渐进披露零删减）；SQLite 保持 v1–v14 不可变历史，仅允许追加新版本；永久取消预算/花销控制与 Gemini 网页逆向；所有测试严守隔离临时目录、绝不碰真实生产数据。

> 注：下文早期的 M5/M4/M3/M7a 阶段说明作为历史协议与接线契约保留；凡涉及当前产品形态、设置页结构、工具链就绪度、真机验证证据与实操步骤，均以本节「接手速览」、[研发总管交接清单](SUPERVISOR_HANDOFF.md)（面向派司与专属维护小组的偏好、组队建议、避坑与待办速查）、[路线图](ROADMAP.md) 与文末「最新交付状态、实测证据与接手清单」为准（覆盖旧段落中「待补齐 Rust 工具链」「未验真机 Hindsight/Docker」等历史表述）。执行边界见 [架构](ARCHITECTURE.md)，模块归属见 [模块地图](MODULES.md)，来源与边界见 [来源记录](THIRD_PARTY_AND_PROVENANCE.md)。

## 老板待处理卡片自动退场

- **什么会关闭**：任务通过验收、取消或已有可核对的替代交付（当前版本有被替代的取消审计），以及所属项目完成或取消，才让相应异常工单退场。仍有效的失败工单、待决定卡片和未核对的外部操作不会因为卡片旧而被关闭。项目审批到期、原执行结束或绑定失效时收回，包括已批准但尚未使用的授权；不重放旧操作，也不恢复旧卡。
- **怎么留痕**：终态变更和历史读取时均可补结；修复先于拒绝过期操作独立落账。`incident.resolved` / `approval.cancelled` / `approval.expired` 保留系统关闭标记、原因及时间，不删除原记录，不覆盖已批准的原备注。控制台从「需要你处理」和现场徽标移除失效卡，在「现场」折叠历史中保留原摘要、关闭原因与时间；旧记录缺确切审批关闭时间不猜造，直聊沿用原有历史范围。
- **误点怎么处理**：IPC 错误可附 `reason` 和面向用户的 `detail`（由宿主提供），前端展示并刷新。例如：「对应任务已通过验收，此卡片已自动关闭；未切换模型、未重跑任务。」卡片重试携带工单 ID，宿主先在事务内核对原工单，不仅看任务当前状态；即使项目恢复后同一任务再次失败，旧卡也不会重试或换模，有效的新卡仍可操作。
- **总装实测**：以 `2450580` 为基底的独立工作树，`PIOS_OFFLINE=1 npm_config_offline=true npm run check` 退出 0（851/851，含新增回归 26 条；主包 498,178 字节，Vite 报 498.17 kB / gzip 156.28 kB）；桌面暂存退出 0、零符号链接；Rust 离线 `check` / `test` / `clippy --all-targets -- -D warnings` 均退出 0（50/50）。未替换或重启 `/Applications/PiOS.app`，未在运行中的应用上验活。

## 12-23 换装回归：调度自愈、队列口径与取消恢复

本地 `main` 的 `570a75c` 合入后端修复、`50f8343` 合入控制台修复。以下是源码机制和离线验证范围，不代表新包已经换装，也不代表真实项目 `b7127a4b` 已恢复。

1. **有活无 run 自动接续。** 调度与看门狗共用就绪判定；`active` 项目有可派发的排队任务，但无已入队、运行中、待审批或排空中的 run，也无宿主活会话时，达到静默阈值则重新入调度并记 `mission.ghost_wakeup`。默认静默 60 秒、同项目唤醒冷却 120 秒；定时退避、审批、未核实副作用、未合入前置及熔断不被绕过。已交接、尚无项目级尝试的项目也在巡检范围内，组长收尾不必等用户再发消息。
2. **旧子任务收敛，队列只数可派工作。** 同一母任务下，只有替代子任务已通过（有工作分支时须已合入）、验收项集合完整覆盖，且旧项无当期排队/在途 run 或未知副作用，才收敛旧 `queued`/`returned`/`failed` 子任务，记录 `task.cancelled`（`reason=superseded`，含替代 ID）。正常替代要求后建、不同派发轮次；已取消前置能证明该分支已失效时，同波次也仍须完整覆盖才收敛。同波次并行兄弟不因共用验收项、失败或被退回就被误杀。监管队列用派发就绪判定剔除过期项；控制台进度分母、部门活跃项和后台未完成列表排除过期项，但监管历史保留；0 条执行中不得播放执行指示。例如 F2a/F2b 替代 F2、8 项通过且组长待收尾时，项目卡显示「未结项 · 8/8」，不是「执行中」。
3. **子任务取消与整盘取消分开。** `pi.mission.control({action:'cancel_task',taskId})` 只作用于子任务；整盘 `action:'cancel'` 必须传项目 `projectId`、布尔 `confirmWholeMission: true`，拒绝 `taskId` 字段或冒作项目 ID 的任务 ID，缺显式确认返回 `confirmation_required`。老板主台 `mission.cancel` 同样拦任务 ID；聊天项目卡、全局项目板的暂停态取消入口先弹出「取消整个项目」二次确认，默认「暂不取消」，以项目 ID 和打开弹窗时的代次为准，代次变更须重新确认。
4. **误取消可受控恢复，不改历史。** 聊天项目卡/全局项目板可对取消态项目发 `mission.restore({missionId,expectedEpoch,note?})`；总控工具为 `pi.mission.control({action:'restore',projectId,note?})`。必须匹配当前取消代次、有取消审计且无排队/在途 run 或未核实副作用；切回 `active`、递增代次后重新调度，不重放旧 run。仅恢复这次整盘取消连带封存的任务，保留已通过任务、成品、评审和历史尝试，不复活此前单独取消或已被替代的任务。v12 追加迁移收窄终态触发器的恢复例外；v1–v11 校验和不变。旧版 v11 只认可紧邻项目取消事件、同项目、同任务修订的旧级联取消批次。审计保留 `mission.cancelled` / `task.cancelled` 并追加 `mission.restored` / `task.restored`。

**12-23 历史包（非本轮换装目标）**：架构总管已在主线 `96423f0` 完成全量离线门禁与离线打包（`apps/desktop/src-tauri/target/release/bundle/macos/PiOS.app`，130.32 MiB，运行资源 0 符号链接，`pios-desktop` SHA-256 `0360bc20e73a957dd11b2ee3bd16ebd550db2f5dcda27fc77c65b8880c47b4c3`，`/Applications/PiOS.app` 保持未动）。当时交由前台主助理协调换装；恢复回归仍需在浅/深主题和窄屏检查队列态及确认弹窗，切回源话题核验该已取消项目的恢复入口及审计，按正常授权流程操作，不直接改库。

## 项目执行自愈与组长自助推进（2026-12-23）

**四层职责与权限**：模型按实执行和收尾；PiOS 调度/运行时只在安全条件内自动兜底；组长只推进本人负责的项目/部门；前台/老板保留审批、核实及跨项目统筹。详见[架构权限矩阵](ARCHITECTURE.md#项目执行自愈与组长自助推进)。

| 能力 | 模型侧 | PiOS 调度层 | 组长自助层 | 前台/老板守门层 | 强制边界 |
| --- | --- | --- | --- | --- | --- |
| 收尾与防停摆 | 响应黄牌，提交/报告/合法让出 | 黄牌/红牌、精准催办、合法 `yield`；L0–L2 有界恢复、巡检，L3 硬冻结 | 只等本部门在跑子项 | 接管升级与硬冻结 | 活跃会话、版本/退避/状态闸；不重放未知副作用 |
| 依赖与范围 | 不越界，有需才报 | 已通过且分支已合入，派发二次核验；安全快合或无冲突原地扩权 | 复核差异并验收 | 处理需审批的冲突 | `rollbackRef`、显式禁改区及范围零交集；不放宽安全策略 |
| 透视、关单、返工 | 不伪造项目或角色 | 从真实运行身份授权并记录审计 | 仅本部门透视、实名关闭软故障、重试 `failed`/`returned` 子任务、自身 `review` 撤回 | 硬故障守门 | 校验项目归属、状态与版本；留 `previousArtifactId` |
| 控制及终审 | 提交终审证据，不自批 | 未核实副作用阻断续跑；查验收、合入、预算 | 单部门 `pause`/`resume`，多部门仅本部门重排；符合条件可终审续跑 | 独占跨项目统筹及最终结项审批 | 本项目/本部门，`mission.closure_retried` 不是 `mission.complete` |
| 审批、换模与部署 | 可报告，不得自行应答 | 硬冻结或报老板 | 不得代批、解锁、换模、换装 | 独占应答、核实未知副作用、违规解锁、换模决定和换装验活 | 安全输入、票据、凭据、双产品隔离不降级 |

- **接线**：任务内及直聊均用 `projectId` 调 `pi.team.inspect` / `pi.team.resolve_incident` / `pi.team.retry_task` / `pi.team.reopen_review` / `pi.team.control` / `pi.team.retry_closure`；不接收外部自报 `missionId`。透视含本部门任务、工单 `failureKey`/`detail`、心跳和本部门分支。
- **熔断**：会话内精准催办 ≤ 2 次；单任务/单终审每 `(epoch, rev)` 自动重试或终审续跑总计 ≤ 2 次，持久化审计计数，达到上限后以 `circuit_open` 拒绝追加，自愈耗尽记 `run.self_heal_exhausted` 升级。退避不提前派发；暂停、取消、关闭时清理定时器。
- **红线**：不得跨项目/部门、自批 `mission.complete`、关闭 `unknown_effects` / `policy_violation` / 整渠道耗尽工单、绕过审批卡（尤其外发、锁屏、密码框）或破坏安全输入、凭据保护、双产品隔离；不得私自换模。
- **换装交接**：新版离线 `PiOS.app` 由主线构建，交前台主助理统一协调宿主机外部换装验活；禁止项目内自行替换或重启 `/Applications/PiOS.app`。

## 正式主台合流状态（M6a–M10b 已全部接入 `main`）

- 正式界面（`apps/console/`）已全面对接截至 M10 的双向 HMAC 认证业务命令：空库两步引导、8 厂商预设与自由地址拉模型/测通/增删改、4 大官方 CLI 一键安装/隔离登录/模型同步、同渠道多账号额度用完自动切换开关/优先级排序/实时冷却倒计时/一键清冷却与回执切号轨迹展示、三大引擎真实就绪状态与独立本机驱动按需安装/进度/取消/卸载/系统权限指引、独立内置浏览器人工接管/交回、聊天真实本机参考资料导入与文件页纯文本安全阅读、版本化技能库与本机回环私有扩展 MCP 管理、老板手动新建常设部门/招新员工/换模型/停用/归档、成长页规矩永久撤销与证据驱动改进闭环、设置页三层记忆检索与脱敏晋升公共经验。
- 生产构建无原生桥拒绝 `?demo=1` 回退；离线 Playwright 验收截图留档于工作区 `artifacts/pios-console-fe-r1..r8/`。

## M5 接线速查 · 13 条认证命令

先完成本地壳身份验证并初始化公司。用现有 `company_command({ command: { kind, ...字段 } })`，由宿主逐请求双向验签。成功取 `value`；失败只使用 `code`，不要向模型转交修改建议或把自然语言当作确认。以下访问是老板主台权限，**不是岗位工具**。

| kind | 请求字段（问号为选填） | 成功值和交互 |
| --- | --- | --- |
| `rule.list` | 无 | `{rulesEpoch,rules}`，含停用项，不含已撤项。展示开关时保存行 `rev`。 |
| `rule.put` | `expectedRulesEpoch, companyKind, title, content, id?, expectedRev?` | 新建不带后两项，编辑两项都带，类别不变。返回完整规矩簿；正文换版会换 ID，不能沿用旧行。 |
| `rule.toggle` | `id, expectedRev, expectedRulesEpoch, enabled` | 返回规矩簿。仅公司层可停用、再启用。 |
| `rule.revoke` | `id, expectedRev, expectedRulesEpoch` | 永久撤销并返回规矩簿；三层均用此命令。撤销私有源连带撤销其晋升项；归档私库不可改。 |
| `memory.search` | `query, layer?, scope?, runId?, limit?` | `MemoryView[]`。查询可为空；默认 40，范围 1–100。无范围查公司和公共；明确范围仅查私库；运行身份由宿主反查。 |
| `memory.promote` | `id, expectedRev, title, content` | 从本人选定的已核验私有记录晋升。新概括须脱敏，返回 `{entry,head}`；原记录版本前进，重新读取。 |
| `evolution.list` | 无 | `{proposals,evidence}`。证据为最近至多 100 条可核实事件；空列表正常，不生成示例。 |
| `evolution.propose` | `clientId, proposal` | 返回 `ProposalView`。同一动作重试保留原键和内容，撞键异参拒绝。不要传提议人或自填验证结果。 |
| `evolution.verify` | `id, expectedRev` | 返回新提案视图。对照失败也可能是命令成功：仍为 `proposed`，查看 `evaluation.counterexamples` 和 `cases[].missing`。 |
| `evolution.trial` | `id, expectedRev, limit, expiresAt` | 已验证时试用，1–100 次，截止为未来不超过 30 天的 UTC 毫秒时间戳。 |
| `evolution.adopt` | `id, expectedRev` | 已验证或试用后正式采纳；重新检查安全、来源、回放、目标头。 |
| `evolution.revert` | `id, expectedRev` | 试用或采纳后撤回，恢复原版本；不得覆盖后来生效的另一个头。 |
| `evolution.dismiss` | `id, expectedRev` | 待验证或已验证时忽略，不改变运行行为。 |

### 字段与显示规则

- `companyKind` 为 `rule / preference / verified`。标题最多 120 字符；规矩正文最多 2,048，晋升概括最多 1,024。规矩改动会取消旧的待答和未领票确认，主台应同步更新审批列表。已消费动作仍需真实终态。
- `layer` 为 `company / private / published`；`scope` 必须同时给出 `{departmentId,missionId}`。检索的 `scope` 和 `runId` 互斥。别在公共库展示私有来源或将原文自动填入公开概括。私库由真实主管复核生成；无数据时不创建空记录。一次性对话不进入三层记忆、外部检索、反例和试用。
- `proposal` 包含 `kind, subject, title, problemSummary, proposedChange, patch:{checks}, evidence, scope?`。主题键 `^[a-z][a-z0-9-]{0,47}$` 固定不跟标题改；两段说明各不超过 512 字符。`scope` 缺省为公司级，指定后只对该部门的该项目生效。`evidence` 必须从真实证据选取 1–32 个不重复的 `id`，不是传整条记录或一段解释。
- 种类为 `rule / skill / sop / role / model / organization / software_proposal`。`checks` 为不重复的非空列表：`sources` 依据、`format` 格式、`criteria` 验收项、`numbers` 数字、`review` 复核、`execution` 执行前提、`reconcile` 结果核实、`revision` 版本差异。没有可执行代码字段。前六类在非临时岗位简报中使用检查建议，不直接改角色权限、模型路由、技能文件或老板规矩。软件建议只能人审、核验或忽略，不给试用、采纳按钮。
- 回放用真实退回、运行失败、已核实的待确认结果、前后成品差异。`baseline` 和 `passRate` 是 0–1 的必要检查覆盖率，展示为“已覆盖 X/Y 条历史案例”，**不是**未来任务成功率。未覆盖案例需另提修改后的新建议。
- 用 `active` 判断是否实际生效，而非只看 `status`。试用按真实简报命中计次，同一尝试去重。最后一次照常使用，之后停止。`status=trial` 且 `trial.closed=expired / exhausted` 时显示“已到期 / 已用完”，头已复原，可重新读取再决定采纳或撤回。`target.version` 可恢复，`target.rev` 不会倒退。撤销来源会让相关旧提案失效，历史仍可查。
- `events.after` 收到 `entityType=memory / proposal`、审批作废或相关版本事件后，分别重取规矩、检索、提案和审批。没有新消息时仍能收到试用到期通知。任何计次都可能改变提案 `rev`；始终提交最新返回的 `expectedRev`。`conflict` 先刷新，不盲重试；`denied` 不尝试绕过；`bad_request` 核对字段和边界。参见 `packages/contracts/src/learning.ts` 和 `test/learning-ipc.test.ts`。
- 检索默认纯本地。宿主可注入只读 `SemanticAdapter`；只发送合规显式查询到实例专属分区，最长等待 800 ms，其余交给本地。仅取本地核实后的内容，普通简报不发语义请求。外部进程、数据根和数据保留政策必须另外核验；撤销不表示已物理抹除审计或第三方历史副本。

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

1. `startHost(fixture?, engines?, semantic?)` 统一装配。设备实现通过 `ToolEngines` 提供；应用源代码、模型参数和网页不能自行注册新能力。操作只在本次 `RunContext` 内有效。模型侧点号按 M3 编码为双下划线，审批与审计保留原名。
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
9. 命令字段以 `packages/contracts/src/{commands,runtime,tools,tools-admin,learning}.ts` 为准，受认证端到端调用范例见 `test/runtime-ipc.test.ts`。主台组织管理使用老板身份，不开放模型的派单和调度入口。

## 渠道与档案

- 所有设置写入携带上次 `runtime.view.revision` 作为 `expectedRevision`。`channel.put` 定义实际平台和模型能力；API 给出完整 POST 资源，不自动补路径。支持 OpenAI Chat、Responses、自定义兼容、Anthropic 和 Gemini。Gemini 路径含字面量 `{model}`；按是否流式选择对应生成资源。生产目的地须 HTTPS，明文直接服务只允许明确的本机回环。兼容服务才可选匿名。
- `proxy.put` 注册固定 HTTP 代理，`account.put` 显式选 `proxyId` 或 null。禁止改写被绑定的代理；先改绑，再 `proxy.remove`。连接失败不传到其他出口。`channel.put` 不可重写已有渠道的目的地与协议；API 原地编辑见末尾 M11a。API 密钥仅在设置写入或用户主动发起本次测试、发现时传入，不进入主台回读、事件和模型回执。不要把原始业务请求打印到日志。
- `account.select` 的 `drain:wait` 封新准入等待既有尝试，`cancel` 明确中止旧账号下的运行。等候时仍可收件，受影响渠道的新尝试先排队；绑定发生在真实启动时。切换账号不是暂停某一个项目。`account.remove` 去掉设置绑定，重建同名账号会取得新作用域，不自动接管旧登录数据。删除绑定不是擦除第三方档案。`profileRef` 是实例分配的档案散列，不是可由调用方指定的路径。CLI 的 `configured` 综合持久化验证、账号模型清单或身份、额度观测和适用的受管档案证据；缺乏依据先验证，不读取宿主账号。明确拒绝或登出优先，普通探测超时不能抹掉拒绝记录。
- 优先使用本实例受管安装清单；仍兼容旧的私有单文件 `managed/{agy,codex,claude,opencode}`（Windows 加 .exe）。没有 PATH 回退、刷新令牌导入或第三方共用登录。反重力只接受 `google_official`，其他 CLI 用 `managed`。独立安装与授权见下方 M7a。受管程序缺失、权限不符、工具或选档能力不足时停止，不换型号继续。
- 本地 `runtime-v1.json` 为所有者私有文件，含 API 访问材料，不是加密保险库。不要提交、复制到诊断或交给前端。账号档案独立不等于恶意二进制隔离，必须核验受管程序来源。绑定代理的 CLI 需要 OS 级限制，当前仅有 macOS 实现，其他平台拒绝该组合。

## 升级与退出

- v5 新增三层记忆和演进账本；v6 只追加 `inbox_messages.imported_files_json`，旧收件读作空数组，原请求摘要不重算。迁移摘要（按版本依次）：
  - v1 `82a9b3e73843acd1afd0fb3dd5ef997388c9f02241ed71462be0ae2552ca1860`
  - v2 `77a93a0add78df17561dc60d2528c266ba58518573dd3264ed3568a28e091708`
  - v3 `61be947484ad47a6120cb83b885ff5c877af09f9d1994d67539138ffe5944b82`
  - v4 `443f99b3060b92f72094ffa72ed386b24668026b754805e66a2ebcf28b1a99f7`
  - v5 `25b590af20b901a4cdce821dffbfecb7cb62423e22718b5106bb1518a611aecc`
  - v6 `1c02ed517fe933f81b2f665f8e0dd4dc3dfb8a890b53ef84e754a762f673a128`
  - v7 `6dec2d0237feaf0d76a8566ad60811c424d4b465ff8b4e3e660cd8bf21a19123`（新增 `full_access_state` STRICT 单行表，默认关闭 `enabled=0, rev=1`，不改任何既有 `tool_policies`）
  - v8 `6238de281684aa9031c19aea8612c75d7b36ca87c2f878f0d3cb0ed4b36d4a98`（新增 `incidents`、`run_heartbeats`、`task_reassignments` 三张 STRICT 表，零修改 v1–v7 校验和与既有表结构）
- 迁移失败整版回滚，不重写旧身份和时间，不为旧消息补发模型请求或伪造回执。升级前先安全关闭并做受控备份；下行恢复用匹配备份，不能让旧程序回写新结构。安装标记、公司库、私有成品、账号和运行配置同属实例；含敏感资料的内容按受控数据处理。
- 退出按宿主关闭协议执行。异常重开时不自动重派、不复用线程；未获外部确认的尝试保守处理。异常掉电可能留下无引用的文件，禁止用宽泛递归清理代替归属校验。

## 复验与范围

- Node 24.12–24.x，使用本仓已有离线依赖。将 HOME、TMPDIR、TMP、TEMP、XDG、npm 和 Cargo 缓存均定位到本仓 `.local/` 下独立目录。关闭外部请求，禁止借用个人账号。根目录先 `npm run stage:desktop`，再 `npm run check`。默认检查依次运行静态、物理隔离、类型、串行测试、主台构建。`git diff --check` 另做；未跟踪文件另查空白和行数。
- 原工作树不准写主台目录时，在 `.local/tmp/` 建等字节临时源码副本，主台取基线 Git 对象，核对摘要后用同一离线依赖运行完整门禁，构建产物只进临时副本。原工作树另跑无需写主台产物的门禁。未改默认构建入口或降低任何检查。
- Rust 在 `apps/desktop/src-tauri` 分别执行 `cargo check --offline` 与 `cargo test --offline`。工具链或离线依赖不可用必须报未验证。Node 侧协议向量不能替代编译结果。
- 当前已具备 Rust 工具链。M7a 实跑 `cargo test --locked -- --nocapture`（包括 Rust 启动暂存侧车、空账号读取四种发布清单）和 `cargo clippy --all-targets -- -D warnings`。这不等于本阶段已真机验证窗口、跨软件同机安装/升级/卸载。
- **其余未验证边界**：真实 Hindsight 外部进程与检索索引、真实供应商账号与付费模型在线调用、真实浏览器二进制、Docker/VM/WSL、真实 CUA 实体驱动与真机键鼠/锁屏/多显示器/系统授权、跨平台文件权限与限网、签名公证与安装包发布。当前自动化与浏览器验收均使用隔离临时目录、本地回环、离线模拟模型与测试替身，未探测个人数据或生产程序。

## M5 验收与改动清单

主工作树使用 Node v24.20.0、独立临时数据库、本机回环与内存语义适配器。`git diff --check`、`npm run stage:desktop`、`npm run check:static`、`npm run check:isolation`、`npm run typecheck`、`npm test` 串行退出 0。新增 M5 独立用例 33 条；另扩展原有迁移、暂存进程和无副作用检查。以下为主工作树测试原始末尾；含正式主台构建的完整 `npm run check` 另在同源临时副本验收，以对应原始记录为准。

```text
ℹ tests 165
ℹ suites 0
ℹ pass 165
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 32856.105375
```

共 56 个文件：新增 25 个，修改 31 个。行数包括空行；不含忽略的暂存资源和测试产物。

| 文件 | 变化 | 行数 |
| --- | --- | ---: |
| `apps/desktop/brief.ts` | 修改 | 109 |
| `apps/desktop/commands.ts` | 修改 | 105 |
| `apps/desktop/host.ts` | 修改 | 40 |
| `apps/desktop/learning.ts` | 新增 | 68 |
| `apps/desktop/orchestrator.ts` | 修改 | 271 |
| `apps/desktop/package.json` | 修改 | 4 |
| `apps/desktop/tool-definitions.ts` | 修改 | 92 |
| `docs/ARCHITECTURE.md` | 修改 | 179 |
| `docs/HANDOFF.md` | 修改 | 175 |
| `docs/MODULES.md` | 修改 | 132 |
| `docs/THIRD_PARTY_AND_PROVENANCE.md` | 修改 | 54 |
| `package-lock.json` | 修改 | 74 |
| `packages/company/src/approvals.ts` | 修改 | 140 |
| `packages/company/src/evidence.ts` | 新增 | 83 |
| `packages/company/src/evolution-records.ts` | 新增 | 109 |
| `packages/company/src/evolution.ts` | 新增 | 114 |
| `packages/company/src/learning-ledger.ts` | 新增 | 33 |
| `packages/company/src/learning-sources.ts` | 新增 | 79 |
| `packages/company/src/memory-query.ts` | 新增 | 113 |
| `packages/company/src/memory.ts` | 新增 | 139 |
| `packages/company/src/migrations.ts` | 修改 | 70 |
| `packages/company/src/reviews.ts` | 修改 | 60 |
| `packages/company/src/schema-v5.ts` | 新增 | 177 |
| `packages/company/src/services.ts` | 修改 | 83 |
| `packages/company/src/tools.ts` | 修改 | 188 |
| `packages/company/src/trials.ts` | 新增 | 87 |
| `packages/company/src/version-heads.ts` | 新增 | 56 |
| `packages/contracts/src/learning.ts` | 修改 | 129 |
| `packages/contracts/src/runtime.ts` | 修改 | 97 |
| `packages/contracts/src/views.ts` | 修改 | 31 |
| `packages/learning/package.json` | 新增 | 11 |
| `packages/learning/src/index.ts` | 新增 | 7 |
| `packages/learning/src/invariants.ts` | 新增 | 37 |
| `packages/learning/src/replay.ts` | 新增 | 30 |
| `packages/learning/src/sanitize.ts` | 新增 | 47 |
| `packages/learning/src/semantic.ts` | 新增 | 65 |
| `packages/runtime/src/policy.ts` | 修改 | 49 |
| `scripts/check-static.mjs` | 修改 | 126 |
| `scripts/files.mjs` | 修改 | 30 |
| `scripts/stage-desktop.mjs` | 修改 | 69 |
| `scripts/test-workspaces.mjs` | 修改 | 19 |
| `test/company-storage.test.ts` | 修改 | 298 |
| `test/learning-evolution.test.ts` | 新增 | 246 |
| `test/learning-gates.test.ts` | 新增 | 48 |
| `test/learning-ipc.test.ts` | 新增 | 228 |
| `test/learning-lineage.test.ts` | 新增 | 130 |
| `test/learning-memory.test.ts` | 新增 | 210 |
| `test/learning-promotion.test.ts` | 新增 | 82 |
| `test/learning-storage.test.ts` | 新增 | 125 |
| `test/learning-support.ts` | 新增 | 47 |
| `test/process.test.ts` | 修改 | 191 |
| `test/product.test.ts` | 修改 | 100 |
| `test/storage.test.ts` | 修改 | 159 |
| `test/tools-storage.test.ts` | 修改 | 173 |
| `test/tools-support.ts` | 修改 | 130 |
| `tsconfig.json` | 修改 | 5 |

## M7a 模型发现与 CLI 安装/登录接线速查

M7a 只交后端。M7b 在首次引导与「设置 › 模型与渠道」共用以下入口。无需先创建公司。沿用 `company_command({ command: { kind, ...字段 } })`；成功解 `{ ok:true, value }`，失败只用 `{ ok:false, code }`。这些是主台专用命令，不能注册为岗位工具。不要传文件路径、命令行、镜像、环境表或任意请求头。

### API 接入

`channelKind` 为 `openai | openai-compatible | openai-responses | anthropic | gemini`。发现和测试共用字段：

| 字段 | 口径 |
|---|---|
| `channelKind, endpoint` | 必填。新建填基础地址或完整 POST 资源；HTTPS 或 127.0.0.1 本地 HTTP。禁止用户名、密码、查询串和片段 |
| `channelId?, accountId?` | 刷新已存渠道时带原渠道 ID；改址/改协议探测的凭据规则见 M11a。未给账号用当前账号；只有给出渠道才可指定账号 |
| `secret?, anonymous?` | 临时密钥仅用一次，不保存、不回显；不用密钥时 `anonymous:true`，不能同时传密钥。借用已登记密钥时两者都省略。不要在日志、事件、存储或错误提示中回填密钥 |
| `proxyId?: string \| null` | 新建可指向已登记的固定出口；null 表示不绑定。已存账号省略则继承，不能用 null 绕开其固定出口 |

| kind | 其余字段 | 成功后的 value |
|---|---|---|
| `channel.models.discover` | 上表 | `{ resolvedEndpoint, modelsUrl, models }`；每个候选含 `id`，可选 `displayName, supportsImageInput, exactThinkingLevels, supportsFast` |
| `channel.test` | 上表，可选 `modelId` | `{ ok:true, latencyMs, modelCount, resolvedEndpoint }`。仅测试目录请求和可选型号是否在列，不发模型请求，不代表可实际推理或已取得 Fast |
| `channel.remove` | `channelId, expectedRevision` | 更新后的 `RuntimeView`。使用中拒绝；成功同步删除账号登记及选择绑定，不删除外部账号，不擅自清档 |

1. 新建时取 `resolvedEndpoint` 作为最终保存地址，别把目录 GET 地址存成 POST。OpenAI 默认补 v1、兼容 v3/v4；Responses 使用 responses，Anthropic 使用 messages，Gemini 使用含字面量 `{model}` 的模板。无版本 OpenAI 路径仅在首选列表路由返回 404/405 时再试次路径。每次 GET 最多 15s、4 MiB，不跟重定向。
2. 候选不是完整的 `ModelDefinition`。只把用户选择的型号和经确认的能力、平台写入 `channel.put`，再用返回的 revision 执行 `account.put`；临时测试不替代保存。缺少的能力是未知，不凭型号名臆测。兼容渠道才可把账号保存为 anonymous。原有 `channel.put` 仍严格保留输入端点，刷新旧渠道不要改写已有端点。
3. 原地编辑 API 渠道请用 M11a 的 `channel.update`，不要先删再建。删除遇 `conflict`，先重新读取版本；若版本未过时，提示“该渠道的模型仍在被总经理、岗位或启用清单使用，请先切换模型并取消启用后再删除”。需要删除 CLI 登录态时先对每个账号显式退出。

### 官方 CLI 接入

`channelKind` 指 `antigravity | codex | claude-code | opencode`；`channel` 是用户登记的渠道 ID，**不是类型名**。`accountId` 是该渠道下的账号 ID。安装按类型共用；登录按账号独立。所有命令均只走已认证的主台通道。

| kind | 输入（不含 kind） | 成功后的 value |
|---|---|---|
| `cli.status` | 空 | `CliStatus`，四个种类为顶层键，立即返回；不自动启动 CLI |
| `cli.install` | `channelKind, proxyId?` | `CliStatus`；已受理不等于已就绪，按 progress 展示下载、校验、提取、完成或失败 |
| `cli.cancel` | `channelKind, accountId?` | 停止该类型当前作业、清理后返回 `CliStatus`；取消安装不要传账号 |
| `cli.login.start` | `channel, accountId` | 返回受理时的 `CliStatus`。反重力和 OpenCode 使用隔离终端；Codex 和 Claude Code 由官方命令引导浏览器授权。登录成功后自动探测并同步 |
| `cli.login.cancel` | `channel, accountId` | 仅取消精确匹配的登录作业；跨渠道同名账号优先用此接口 |
| `cli.probe` | `channel, accountId, syncChannel?` | `{ status, runtimeView }`。不发 prompt，35s 上限。默认 true；false 只探测，不修改清单。即便命令成功，仍要检查 loggedIn |
| `cli.logout` | `channel, accountId` | `CliStatus`。无活跃租约才清理本实例该账号的独立档案；已安装时另用空档案复查。不执行系统全局退出或删除别的账号 |

- 接线顺序：取 `runtime.view` 和 `cli.status` → 按需安装 → `channel.put { id, kind, models:[] }`（作为 channel 字段；仅 CLI 允许空清单，不传 endpoint）→ `account.put`（反重力 auth 为 google_official，其余 managed，显式 proxyId）→ 登录或探测。首次账号自动选中。探测非活动账号只更新其自己的资料，`account.select` 后才替换当前目录；切换到未探测账号时不借用上个账号的探测清单。写设置始终携带最新 `expectedRevision`。
- `status[channelKind]` 包含 `installed, version, availableVersion, operation, channel, accountId, progress, error, accounts`。旧式单文件的 version 为 null。operation 是 install、login、probe 或 null；progress 含 `phase, downloadedBytes, totalBytes`，总长度未知为 null，不显示伪百分比。状态改变经 `stream.after` 的 `kind:"cli.changed", channelKind` 通知；该帧 runId 为 null，不进聊天。重连、缺口或收到通知后重新获取状态；作业中可低频轮询，结束后刷新 runtime.view，以最新 revision 为准。
- `accounts[channel + ":" + accountId]` 含 `loggedIn, state, lastCheckedAt, modelCount, models, error`。时间为 UTC 毫秒或 null；state 为 unknown、logging_in、probing、logged_in、logged_out、error。Codex 额外返回 credentialsPresent，只说明独立文件存在且非空，不证明可用。重启后状态从 unknown 开始。正常探测得到的 `login_required` 或 `model_unavailable` 只展示在该账号，不把其他账号或整个组件标为失败。
- 目录来自协议，不造思考档；反重力保留 family 与真实变体，切号后重新检查旧选择。Claude Code 的 `sonnet[1m]` 等完整型号原样保存；若服务声明不支持思考，即便附带档位菜单也不展示、不发送。
- 成功同步登录目录并不自动启用公司模型或更换总经理。继续用 `company.initialize` 或 `company.models`、`executive.configure`。探测失败、未认证、空列表均不覆盖原目录。
- 错误翻译：`unauthorized` 认证未通过；`provider_rejected` 对方拒绝或目录无效；`model_unavailable` 未找到型号；`proxy_unavailable` 固定出口不可用（不会直连）；`request_timeout / transport_failed` 超时或连接失败；`not_installed / unsupported_platform` 未安装或无当前平台发布；`integrity_mismatch / unsafe_archive / integrity_error` 校验或路径不安全；`login_required / login_failed / probe_failed` 需要登录、授权失败、无法核实；`busy` 等运行或维护排空；`cancelled` 已取消。不要自动重发登录或销毁性操作。
- 验证边界：官方元数据与发行摘要已只读核实。离线验收使用真实回环 HTTP/CONNECT、受管假程序、模拟终端和 Rust 启动的暂存侧车。未使用真实账号、浏览器 OAuth、系统终端、在线模型；未验证各厂商真实凭据存储、Windows/Linux 实机、正式发布包登录与代理环境。绑定代理的 CLI 目前只在具备强制出口隔离的 macOS 环境支持；浏览器授权属于用户和厂商，不接管浏览器设置。

## M8a 浏览器/文件/技能/MCP/部门接线速查

供 M8b 接线。新增 **18 条**老板主台命令，契约见 `packages/contracts/src/tools-admin.ts`。沿用 `verify_sidecar` 与 `company_command({command:{kind,…字段}})`：成功为 `{ok:true,value}`，失败为 `{ok:false,code}`；桥本身拒绝或断线也要处理。下表是 `value`，问号表示可省略，不传 `null` 代替省略。不要把原始请求、令牌、文件内容或响应明文落日志。

### 能力与网页

| kind | 入参 | 成功值 |
|---|---|---|
| `tools.capabilities` | 无 | `{builtinBrowser,assistantDesktop,hostControl}`，每项 `{available:boolean,detail:string,reason:string或null}` |

- 探测不启动浏览器、容器或操控驱动，不检查用户登录，不代表已开权限。与 `tools.policy.get` 的开关分开展示；即使开关为真，驱动缺失也不可用。浏览器未找到为 `browser_not_found`，独立桌面按 M9a 区分 `desktop_runtime_missing` / `desktop_image_not_configured`，本机缺驱动为 `host_driver_not_installed`。
- 仍用 `scene.list` 获取现场；`browser.takeover` 和 `browser.release` 均传 `runId,missionId,expectedEpoch`，不传浏览器路径或调试地址。接管成功返回浏览器状态；交回成功返回脱敏的 `{url,title,elements}`。登录、多因素验证、验证码或人机挑战需要人工接管；交回仍有挑战返回 `conflict`，重新读取现场，不能自动点按或重放旧动作。
- 系统标准路径有可执行 Chromium 系浏览器时使用本次尝试的独立档案。切窗会重启并恢复当前 URL，不能承诺保留页面内存、未提交表单、所有站点的会话 Cookie 或新开的其他标签页。暂停/结束会关闭并回收本尝试档案。无驱动不回退到用户已有浏览器、桌面或键鼠。

### 成品预览和参考资料

| kind | 入参 | 成功值 |
|---|---|---|
| `artifact.read` | `id:ArtifactId` | `{id,title,mediaType,sizeBytes,contentHash,isText,content,truncated}` |
| `import.put` | `name,mediaType,encoding,data,autoTransform?` | `ImportedFileSummary` |
| `import.list` | 无 | `ImportedFileSummary[]`，新到旧 |
| `import.remove` | `id` | `{id,removed:true}`，只移除本实例副本 |
| `import.read` / `import.read_chunk` | `id`；分块另传 `offsetBytes?,maxBytes?` | 预览摘要 / `ImportedFileChunk` |
| `import.upload.begin` → `import.upload.chunk` → `import.upload.commit` | `name,mediaType,totalBytes`；按 `uploadId,offsetBytes,dataBase64` 顺序追加，提交可带 `autoTransform` | 核对累计字节，完成后返回副本摘要或转换失败说明 |
| `import.batch_normalize` / `import.video_frames` | `items` / `id,maxFrames?` | 合包后引用及变更说明 / 抽帧结果与降级提示 |

- `ImportedFileSummary` 为 `{id,name,mediaType,sizeBytes,sha256,isText,createdAt,transform?}`。只传文件名（≤255 字节）与合法 MIME，未知类型用 `application/octet-stream`，不按扩展名筛除。直传用 `utf8` 或规范 `base64`，较大文件分块上传。`import.put` 和上传分块使用专用请求体上限。
- `packages/contracts/src/attachments.ts` 统一限定每条 50 个、单件 50 × 1024² 字节。原始上传暂存另有 256 MiB 安全边界，超过时不会启动转换，会提示本机压缩或拆分。边界内超限时尝试缩图、降码率或无损 ZIP，超数时合包，展示前后大小；失败保留原件。
- `message.submit` 的 `message.importedFiles` 按序传引用 `{id,name,mediaType,sizeBytes,sha256}`，与成品 `attachments` 分开。收件复核、拒重复、参与幂等。文本预览限 262144 字节，脚本不执行；媒体仅回读副本。视觉模型有独立输入预算，不能抽帧时仍发送视频。下载成品仍用 `artifact.export`。

### 技能和私有扩展

| kind | 入参 | 成功值 |
|---|---|---|
| `skills.list` | 无 | 健康版本头 `{id,version,ref,sha256,preview,body,totalVersions}[]` |
| `skills.publish` | `id,body,expectedVersion` | `SkillVersion`；首版传 0，后续用当前版本号 |
| `skills.get` | `id,version?` | `SkillVersion = {id,version,previous,body,sha256,ref}`，省略版本取最新 |
| `mcp.list` | 无 | `McpExtensionView[]` |
| `mcp.put` | `id,endpoint,token?,tools` | `McpExtensionView = {id,endpoint,tokenConfigured:true,tools}` |
| `mcp.remove` | `id` | `{id,removed:true}` |
| `mcp.test` | `id?,endpoint,token?` | `{ok:true,latencyMs,protocolVersion,remoteTools:[{name,description}]}`；此处内层 `ok` 与外层应答分开 |

- 技能标识是小写字母开头、仅小写字母/数字/短横线，不含连续短横线，最长 32；正文非空、最多 32768 个 UTF-16 单元。`previous` 是前版哈希或 `null`。给员工分配时完整保留 `ref`（`id@版本:摘要`），不要自行拼接；升级不覆盖旧版。坏链不在列表展示，明确读取坏版本则失败。
- 扩展仅限规范的 `http://127.0.0.1:端口/路径`，不接受用户信息、查询串、片段、重定向或任意域名。扩展标识和别名均须小写字母开头，最多 24 位小写字母、数字或短横线。`tools` 逐项写 `{alias,remote,risk}`，风险仅 `read`、`write`、`outbound`；1–48 项、别名与远端名各自去重。岗位可用的是已登记的 `mcp.扩展标识.别名`，不是管理命令。
- 新建需要 16–1024 字符的可打印非空白 ASCII 令牌；保存和探测只有同标识、同地址逐字相等才可省略，改址必须重填。界面只显示是否已配置；不要把占位符当令牌回传。每次保存都产生新代次，同名重建也不能兑现旧确认。探测只握手、通知、列出工具并释放已分配的会话，不调用工具。返回描述仅作不可信文本；显示列表不表示已授权。Rust 探测超时 20 秒。

### 老板管理部门和岗位

| kind | 入参 | 成功值 |
|---|---|---|
| `department.create` | `name,charter,head:RoleProfile` | `DepartmentView`，常设部和主管同时创建，不立项 |
| `role.hire` | `departmentId,expectedDepartmentRev,profile:RoleProfile` | 在岗员工 `RoleView` |
| `role.update` | `roleId,expectedRev,profile:RoleProfile` | 新版主管或员工 `RoleView`；总经理用 `executive.configure` |
| `role.retire` | `roleId,expectedRev` | `status:retired` 的员工 `RoleView`，不接受主管或总经理 |
| `department.archive` | `departmentId,expectedRev` | `lifecycle:archived` 的 `DepartmentView`，同步停用活跃岗位，历史和成品保留 |

- 先初始化公司，读取 `department.view`。`DepartmentView` 含 `id,name,charter,kind,lifecycle,rev,head,specialists,activeTasks,liveRuns,waiting` 等；`RoleView` 含 `id,kind,status,departmentId,rev,profileHead,profile` 等。招聘/归档用部门 `rev`，更新/停用用岗位 `rev`。写入后刷新部门及公司快照，不从总人数推算版本。任务占用、在途或未知副作用不可强行撤人；项目未结清、仍有待决或未消费确认也不能归档。
- `RoleProfile` 为完整对象 `{title,responsibilities:string[],persona,modelRoute:{provider,model,thinking:string或null,fast:boolean},skillRefs:string[],toolCaps:string[],workspaceTemplate,hireReason}`。只填这些字段，不把历史版本号、作者、路径等带回；模型须已在公司启用、支持工具和中止，思考档位与 Fast 按真实能力填写。老板身份由宿主确定，不能传运行身份或借员工通道操作。更新不修改旧尝试锁定的岗位版本。
- 错误处理：`bad_request` 核对字段、大小和编码；`denied` 检查权限、模型、路径或回环限制；`not_found` 刷新目录；`conflict` 刷新版本、检查占用、容量、摘要或改址凭据；`integrity_error` 停止使用损坏数据；`busy` 等当前操作完成；`unavailable` 检查驱动/协议或连接。断线后先查最新状态，尤其建部、导入等操作禁止盲目重试。
- 验收范围：真实 Rust 到暂存 Node 的签名大包与独立临时库，回环 WebSocket/HTTP 子进程及 DOM 替身、模拟模型和私有扩展服务。未启动真实浏览器或登录外站；第三方浏览器/扩展实机兼容、Windows/Linux 进程回收与界面接线仍需分别验证。电脑能力状态以 M9a 说明为准。

## M9a 本机驱动与容器检测接线速查

### 主台命令

只走桌面壳的双向认证 `/ipc/v1/command`。四条命令均在发送前重新核验实例，成功为 `{ok:true,value:HostDriverStatus}`，拒绝为 `{ok:false,code}`。不接收 URL、目录、程序、启动参数、环境、目标窗口或系统权限设置。整个 `host.driver.*` 命名空间只属于老板，不属于模型工具。

| kind | 其余字段 | 返回与交互 |
| --- | --- | --- |
| `host.driver.status` | 无 | 立即读当前实例状态；未初始化公司也可查。不安装、不启动、不询问系统权限。 |
| `host.driver.install` | 可选 `proxyId: string \| null` | 只在用户明确点安装时调用。已登记代理每一跳固定 CONNECT，空值或省略表示不指定代理。先返回受理状态；不要把受理当安装成功。 |
| `host.driver.cancel` | 无 | 仅取消正在安装的作业，等待中断与暂存清理后返回状态。无安装任务返回 `conflict`，不用于取消操控。 |
| `host.driver.uninstall` | 无 | 有前置检查、确认等待、动作或安装作业时返回 `busy`。空闲时先停本实例守护进程与通信子进程，再移除已登记安装；未安装可重复调用。 |

- `HostDriverStatus`：`installed:boolean`、`version:string|null`、`availableVersion:string|null`、`operation:"install"|"uninstall"|null`、`progress:InstallProgress|null`、`error:ErrorCode|null`、`daemonRunning:boolean`、`permissionsGuide:string`。可用发行版为 0.76.3，不支持的平台无可用版本。进度含 `phase`（`downloading / verifying / extracting / ready / error`）、`downloadedBytes`、`totalBytes`（未知为 null，不估百分比）。
- 复用已有 `stream.after` 游标。收到 `{seq,kind:"driver.changed",runId:null,attempt:0,missionId:null,messageId:null,text:""}` 后合并刷新状态和 `tools.capabilities`，绝不绘制聊天气泡。首次打开、断线重连或 `gap` 后重新读取；前端不要补发写命令。操作结束看 `operation === null` 和 `error`，失败或取消时之前的正常版本可能仍在。
- 参数错误 `bad_request`；不支持 `unsupported_platform`；代理失效 `proxy_unavailable`；拒绝跳转或离线外连 `denied`；网络 `transport_failed / provider_rejected / request_timeout`；主动中止 `cancelled`。摘要不符 `integrity_mismatch`、危险归档 `unsafe_archive`、本地安装异常 `integrity_error`、程序版本不符 `identity_mismatch` 均不得绕过或自动重试。未知文件、链接和归属不明的目录不扫除。

### 安装、授权与启动分开显示

1. `tools.capabilities.hostControl.available` 只表示已安装或有注入的驱动。缺失为 `host_driver_not_installed`；启动、查询、打开策略开关均不会下载。安装器只取固定官方发布，最多两跳 HTTPS 白名单。入口与校验值来源见 `THIRD_PARTY_AND_PROVENANCE.md`。
2. 总开关仍走 `tools.policy.get` / `tools.policy.set {expectedRev,patch:{hostControl}}`，默认关闭。展示 `permissionsGuide` 及同机冲突提示，不代用户更改系统权限。macOS 需本人在「系统设置 › 隐私与安全性」分别允许独立 CuaDriver 的「辅助功能」与「屏幕录制」。启动状态不等于授权成功。
3. 仅获准员工调用 `host.screen` / `host.input` 时按需启动，严格验版本、私有端点、限权清单和前台窗口。只返回当前可核验主屏和元素摘要，不返回屏幕原图、文本框值或底层句柄。写入逐次走 `computer` 确认，复核窗口、布局、屏幕、锁屏与安全输入。无法证明安全时拒绝；关开关、卸载或宿主退出回收本实例进程。已领票却无明确回执须先核实，不能重放。
4. `tools.capabilities.assistantDesktop`：接入独立桌面引擎才为真。标准位置有容器工具但缺镜像时为 `desktop_image_not_configured`，未找到为 `desktop_runtime_missing`。只检查程序文件，不运行命令、不探服务或登录态，不把本机当成独立桌面。

### 验证边界

- 离线验收使用回环发布镜像、私有端点和真实子进程协议替身，另跑 Rust ↔ 暂存 Node 认证命令。每个临时实例独立，测试不触发真实键鼠、剪贴板或系统授权。
- 未下载或运行真实驱动；官方发布物实际解压及签名、外网下载链、macOS 权限归属及前台见证、Windows 安全桌面与进程树、Linux X11/辅助功能、跨屏缩放和真机输入仍需经用户授权的实机验证。无法核实的图形会话（包括仅 Wayland）不放行。独立桌面镜像、容器启动及 M9b 界面接线不在本次交付范围。

## M10a 多账号额度用完自动切换接线速查

本节更新旧版“只用当前账号”的运行规则。只在同一个已登记的渠道 ID 下选择账号，不按渠道种类、供应商或相同模型名跨渠道替换。每个账号仍用自己的私有档案、密钥和固定出口，不改系统 CLI 登录。设置页的轮换面板分开展示未验证、资格或检测异常、额度耗尽与冷却。

### 设置页与实时刷新

| 主台命令 | 输入及成功值 |
| --- | --- |
| `runtime.view` | 无参数。返回 `RuntimeView`：`failover` 为渠道 ID 到布尔值的映射，旧配置缺开关视作开启。空库为 `{"revision":0,"channels":[],"accounts":[],"proxies":[],"failover":{}}`。每个账号新增只读 `cooldownUntil: number 或 null` 和 `cooldownReason: quota_exhausted / rate_limited / upstream_unavailable / null`。 |
| `channel.failover.set` | `expectedRevision, channel, autoFailover, order?`。可选顺序必须完整列出该渠道当前所有账号 ID，每个恰好一次；不传保留原顺序。返回新视图。显式提交 `order` 清除旧手选偏好，下一次请求按新顺序，不中断已开始的请求。版本冲突重取，不盲重试。 |
| `account.cooldown.clear` | `channel, accountId?`。省略账号表示清除该渠道全部冷却；不传版本，不增修订，返回新视图并广播。手动 `account.select` 成功也清除选中账号冷却，原等待或取消规则不变。清除不代表供应商已恢复，也不会重发消息。 |

- 设置页只走认证主台命令，不把原始设置命令直接注册为岗位工具。主台演示数据同步补齐视图、账号及新增账号的默认字段，设置模拟器也需处理新增分支。
- 沿用启动代次和 `stream.after` 游标。收到 `{seq,kind:"runtime.changed",channel,runId:null,attempt:0,missionId:null,messageId:null,text:""}` 时合并刷新 `runtime.view`，不要生成聊天或用量记录。冷却变动和自动接手不增加 revision，不能只按版本过滤；显式修改首选或顺序才是设置写入。重连或 gap 后重读。
- `cooldownUntil` 为 UTC 毫秒，到期刷新视图，不等额外通知。额度用尽、限流、上游波动默认分别为 30 分钟、5 分钟、60 秒；优先采用有效重试或重置时间。额度与限流冷却随脱敏额度缓存按档案作用域保存，上游波动短冷却在内存中。到期或复探 `available` 后，下次路由重新检查首选。
- `preferred` 手选优先，其余按列表顺序；旧 `current` 不代表手选。余量决定是否冷却，不按非零百分比重排。例如 `main` 排第一且可用，旧 `current` 指向 `account-2` 也先用 `main`；显式手选 `account-2` 后则优先用它。关闭轮换只检查首位，不绕过额度或限流冷却。`active` 是视图标记，全不可用时仍标首位，不能替代本次回执。
- `route()` 与 `hasCandidate()` 排除已试、未验证、资格受限、已登出、冷却或能力不符的账号，跳过不计重试。单项列表的上游波动短冷却例外，见[架构规则](ARCHITECTURE.md#同渠道账号准入与配置快照)。`dispatch.ts` 在同一账本尝试内最多尝试 16 个账号。已输出正文不重放；已有工具调用时必须能安全交接，换新会话后只允许未执行过的白名单读取和交付动作。不得跨渠道或偷偷换模型。
- 无候选保留额度、限流、上游、能力、资格、登录或账号不可用等实际原因；已识别的 ACP 错误不当正常结束处理，不误记 `missing_delivery`。项目遇到硬限制或限流且无切换屏障时，只有同渠道已配置账号非空且全部耗尽或处于剩余至少 60 秒的限流冷却，才按整渠道耗尽升级。未验证或未登录不算耗尽。
- 通过 `message.result` 或 `mission.tree` 的 `outputs[].receipt.route` 读取 `ModelRouteSnapshot.accountId`（本次实际账号）和 `failoverFrom`（本轮实际失败后换掉的账号 ID，按先后顺序）。例如 `["a","b"]` 和 `"c"` 显示“本次从 a → b → c，最终使用 c”。未发请求就被跳过的账号不列入。旧记录缺字段则隐藏，不能用当前配置补造历史。
- 验证使用仓内独立临时实例、回环 HTTP 和模拟官方 CLI，没有使用真实登录或付费请求。在线供应商错误格式、实际额度恢复、真实双账号与跨平台表现须另验。

## M11a 中转站编辑与 CLI 下载修复接线速查

### 编辑已有 API 渠道（M11b）

- 读取 `runtime.view`，保存时通过认证主台发送 `channel.update`。它和 `channel.put` 不同：只编辑已存在的 API 渠道，不新建、不改 ID、不转换 CLI。旧命令仍可用于新建或原址刷新目录。Rust 和 Node 主台在发出编辑前都复验实例；模型岗位无此权限。
- 必填 `expectedRevision, channelId, channel`。传完整 `ChannelDefinition`，`channel.id` 等于原 ID，`endpoint` 是实发 POST 资源（不是目录 GET 地址），Gemini 保留字面量 `{model}`。协议切换后重核平台、能力和模型列表。允许新增和移除未引用型号；本平台仍在公司启用清单或绑定总经理、在岗主管/员工的型号不能移除，先改绑定和启用清单。保留型号时，公司引用不阻止换地址、协议、密钥或代理。
- 可选 `accountUpdates` 仅列有改动的已登记账号，每项 `{id,auth,proxyId,secret?}`，同一渠道内 ID 不得重复。必须带当前或新固定代理 ID，解除填 null。代理先用 `proxy.put` 登记。选 `api_key` 时，空白输入应**省略** secret（保留原密钥），从匿名转回必须重填。仅 `openai-compatible` 可保存 `anonymous`，这会清掉密钥，切换到其他协议前须同时更新所有匿名账号。不要回填占位符、回显或记录密钥。
- **确认只对当前操作生效**。协议或完整地址逐字不同（包括只改路径），若任何一个密钥账号没有重填密钥，包括未编辑的备用账号，先展示旧、新目的地、协议及受影响账号，用户明确同意后才带 `confirmEndpointChange:true`；否则后端以 `conflict` 拒绝。全部重填或不再使用旧密钥无需确认。每次改变目的地、账号、配置版本或重新打开表单都要重置确认，不能收到冲突就自动补 true。
- `channel.models.discover` 和 `channel.test` 在编辑时同样带 `channelId`、可选 `accountId`（默认使用视图中 `active` 的账号）。使用新 `secret` 或 `anonymous:true` 时绝不借用存量密钥；两者互斥。改址/改协议借旧密钥必须在**发出探测前**单独确认并传 `confirmEndpointChange:true`。探测继承原账号出口，确认改址不能覆盖绑定的代理。仅 GET 模型目录，不改配置，不替代保存确认；需要试新出口可不带渠道和账号 ID，仅用新凭据或匿名及已登记的代理。
- 模型运行或 API 目录探测中也可保存。`channel.update` 成功即持久化并返回脱敏 `RuntimeView`，广播 `runtime.changed`；修订与该渠道代次各加一。已准入请求用旧快照跑完，新请求读新配置。换址或改协议成功后才清理该渠道旧冷却，旧请求的额度回写不能污染新配置。强制切号与删除渠道另按各自规则处理。
- `RuntimeError` 经主台通常只返回错误码。保存遇 `busy` 按操作场景提示稍后重试或等待切号、CLI 维护结束；遇 `conflict` 重新读取版本，核对绑定和换址确认后再提交。不要让用户为普通编辑先停任务。
- 前端除真实表单还需在 `apps/console/src/api/demo-runtime.ts` 的设置分支中处理 `channel.update`，演示数据不存真实密钥。

### 官方 CLI 安装

- 仍只调用 `cli.install {channelKind,proxyId?}`，不可提供下载地址。允许官方 npm 作用域路径及 API 路径中的 @；仍拒绝主机段的 @（包括空用户信息）、代理中的 @、控制字符、空白、反斜杠、查询串、片段、穿越和禁用端口。来源、SHA 校验、安全解压及激活流程不变。
- 受理后按 `cli.changed` 重取 `cli.status`。结束时检查 `operation / progress.phase / installed / error`，不把受理或残留的旧版当作成功。区分 `bad_request`（地址/参数）、`denied`（策略或隔离）、`forbidden_port`、代理、传输、服务拒绝、超时和校验/解压错误，不能统一提示稍后重试。
- 离线覆盖 24 份官方清单地址解析，Codex 与 Claude Code 都走本地回环模拟归档安装。未使用生产密钥，未联网下载真实发行包或做真机登录。

## M12a 下载韧性与 Hindsight 1.3.0 记忆引擎接线速查

### 下载与镜像

- `host.driver.install {proxyId?, mirror?}`：镜像是用户显式输入的 HTTPS 前缀（如 `https://ghfast.top/`），省略或 null 使用官方地址，不是任意包 URL。不得附加用户信息、查询、片段、空白、控制字符、穿越或禁用端口。镜像仅适用于本机驱动，不是 CLI 或语义引擎设置。不默认启用第三方镜像。
- CLI、驱动和 uv 受管归档只对传输故障、超时和不完整响应最多尝试三次，间隔 1 秒、2.5 秒。镜像传输失败后，下一次请求改为官方来源，仍使用绑定代理；代理不可用绝不改直连。每次重新创建文件、进度和摘要，已下载字节数可能回到零。拒绝、取消、错误摘要、危险归档不靠重试掩盖。所有驱动字节按同一官方 SHA-256 核验。
- 原有 `driver.changed`、`cli.changed` 和状态查询不变。镜像跳转仅限同源或官方 GitHub 资源域；不要把镜像地址、下载签名或密钥写入日志。

### 七条主台命令

全部通过标准认证业务通道调用；返回脱敏的 `HindsightStatus`。不属于运行时设置修订或学习命令，不给岗位工具授权。前端只存脱敏视图，不将 patch 写入持久状态、聊天或报错。

| 命令（共同前缀 memory.hindsight.） | 参数和结果 |
|---|---|
| status | 无。先查询；默认 off、enabled=false，首次启动不下载、不起子进程、不联网。 |
| configure | 仅传 `patch`，可部分修改下列字段。先停旧连接再保存；运行中的服务若仍启用会重连。初次配置后显式 start，缺本地环境只提示安装。 |
| install | 无。仅本地、未连接时使用，异步受理；不要把 installing 当成功。安装完成且 enabled=true 时可自动启动。 |
| cancel | 无。仅取消安装，等待进程组及暂存清理；不会卸掉已校验激活的 uv。 |
| start | 无。须 enabled=true；本地缺环境不自动安装；远程需地址。观察 ready 或 down 与错误码。 |
| stop | 无。断开、停止巡检及重试，关闭本机守护进程和桥。只停止本次；下次宿主启动仍按 enabled 异步连接。长期停用须配置 enabled=false。 |
| rebuild | 无。从 SQLite 重新安排清库、建库和写入，不删除本地记忆；未连接时保留待办。须提示用户只重建当前目的地的本实例索引。 |

- `enabled` 布尔；`mode` 为 local（默认）/remote；`mirror` 为 auto（默认，官方失败后尝试国内源）/official/china；`proxyId` 为已登记代理 ID 或 null。固定代理的本地子进程须有可强制执行的限网能力，目前仅支持 macOS IPv4 代理；不能强制时拒绝启动，不降级直连。
- `embeddingModel` 默认 intfloat/multilingual-e5-small，可选 BAAI/bge-m3；`reranker` 默认 ms-marco-MultiBERT-L-12，可选 ms-marco-MiniLM-L-12-v2 或 off（RRF）。切换向量模型会停机，清除本实例 home/.pg0 和旧向量签名后重建；缺模型须再点安装。操作前提示用户耗时和下载量。
- `remoteUrl` 仅 HTTPS 或 127.0.0.1 回环 HTTP，不能带认证、查询、片段或禁用端口。`remoteKey` 省略保留，空串清除，换目的地且原来有密钥必须重填或显式清除；视图只有 `hasRemoteKey`。远程模式不依赖本机 uv、Python 和模型。使用带密钥的服务时无密钥访问银行列表必须返回 401/403。
- `llmModel` 为 {provider,model} 或 null。默认尝试当前总经理路线，再选可用 API；没有可用模型时本地服务仍可就绪，事实抽取暂存，补配后再试。私有桥只在回环接收一次性无工具请求；模型供应商密钥由运行时持有。**告知用户**：本地向量计算不表示整个流程离线。事实抽取可能调用已配置的付费模型；远程模式会把合规的记忆文本和显式检索词发给所选服务。
- `stream.after` 收到 `hindsight.changed` 仅合并刷新 status，不进入聊天。重连或断档重取；不要用帧数量推断进度。状态看 state（off/not_installed/installing/starting/ready/down/error）、operation、detail、progress、lastError、lastErrorDetail；本机安装看 installed、uvInstalled、envInstalled、embeddingReady、rerankerReady。安装可能长时间没有确定总字节数。忙时防重复操作。
- `pendingSync` 统计待删库和按文档去重的待写、在途、待清理项；`syncedCount` 不再把异步受理算完成。新写入需等父子任务终结成功、读回同库同文档原文一致并清除任务记录，且仍是 SQLite 活体。约每 20 秒探活，两次失败退回 SQLite 并退避重连。三层库严格隔离，私有查询不去共享库；临时聊天不读写记忆。查询共用 800 ms 上限。
- 本机数据只在实例私有 hindsight/ 下。远端与租户密钥通过系统保管的包装密钥及 AES-256-GCM 保存；系统凭据服务不可用时不写明文。离线验证使用一次性私有测试密钥、回环 HTTP、模拟发行包和真实测试子进程，不等同于上游实包、系统钥匙串或跨平台真机验收。

### M12 记忆专修：部署前提与验收记录

- **服务端要求**：Hindsight 1.3.0 启动前设 `HINDSIGHT_API_LLM_TRACE_ENABLED=false`、`HINDSIGHT_API_LLM_TRACE_DELETE_WITH_DOCUMENT=true`。PiOS 受管启动同时写入 profile 和进程环境。远程部署由服务管理员配置所有实例；不是单库设置，PiOS 不替远端改全局配置。仅开启随文删除不足以防其他 worker 晚写。握手及远程每次写入/召回 POST 前检查 `GET /v1/version`：`api_version` 必须为 `1.3.0` 且 `features.llm_trace` 必须是布尔 `false`。版本、字段缺失或轨迹开启时禁止发送记忆/检索词，握手状态为 `down` / `denied`；修正并重启服务后重新连接。该接口不能证明随文删除开关、历史记录或备份状态。
- **撤销与补偿**：SQLite 立即隐藏。保留无正文的在途身份，等待原写入终结，再清子任务、父任务和旧版本文档，读回文档 404 才完成清理。早到的 404 不能清账。停止、断线或切换目的地时，原端点的未完成工作须在原端点恢复后续清；任务状态永久不可查时不能宣称已清除。新配置不追溯清空历史 `llm_requests`、旧版无操作编号的任务或外部备份，不直接写引擎库、不做全服务清理。
- **查询**：保留公司层优先及分区权限。每层对账本核验后的语义结果按引擎顺序去重，词搜补位后再截断；空查询用原顺序。PiOS 不保证引擎相关性：真实中文问法“针叶树种子放在哪里？”仍由引擎把会议记忆排第一。
- **证据与进度**（本机未跟踪路径）：总管冻结副本 `.local/memory-check.Gap2eo8m/check.log` 全量 309/309、静态/隔离/类型与前端构建通过。独立预装 1.3.0 隔离服务、远程模式、关闭原文轨迹、无付费调用：`.local/tmp/ipc-real.ruNcLJgu/review.PsggThbt/privacy.YIeH3EeZ/real-engine.log`。总管复验写入中撤销并关宿主、两次完整重启，七表中被撤销的测试标记为 0，对照保留，同步计数和同层排序与引擎一致。此前默认开启轨迹的失败记录保留。不是产品一键安装或整包验收；真实远程账号、生产模型、受管实包安装启动闭环和桌面整包均未验。后续回归差异见 `.local/memory-fix-progress.md`。

## M13 独立助理电脑、M14 一键完全权限与上游 5xx 自动重连切号

### M13 独立助理电脑（固定镜像 + 实时画面代理 + 客体驱动）

- **主台九条认证命令**：`desktop.status {check?}`、`desktop.prepare {proxyId?,mirror?}`、`desktop.cancel`、`desktop.start`、`desktop.stop`、`desktop.reset {confirm:true}`、`desktop.remove {confirm:true}`、`desktop.view`、`desktop.control {takenOver}`。全部经双向 HMAC 验签，前端仅收状态与一次性回环地址 `http://127.0.0.1:<合规端口>/view/<64-hex>`（120 秒有效、单次消费、仅内存），不暴露上游密码或容器端点；状态变化经 `stream.after` 推送 `desktop.changed`（`runId:null`，不进聊天）。
- **固定镜像与凭据安全**：锁定 `trycua/cua-ubuntu:0.2.0` 双架构摘要，`--network=bridge` 仅向 `127.0.0.1` 随机映射 6901（KasmVNC）和 3211（`cua-spacesd`），无宿主目录挂载、非特权、`no-new-privileges`。每次开机在容器 `/dev/shm/pios-boot` 生成随机 `VNC_PW` 与 `CUA_ENV_TOKEN`，宿主一次性读取并立即 unlink 销毁，同时核验 `$HOME/.vnc/self.pem` 公钥叶证书指纹；冷重启恢复运行中容器绝不猜旧密码，`capability()` 准确报 `available:false, reason:"desktop_running"`。
- **画面隔离与接管排空**：回环画面代理按角色注入 Kasm 鉴权（`kasm_viewer` 只读 / `kasm_user` 可写）并校验固定上游脚本 `webutil-DUkojxeL.js` SHA-256。`desktop.control(true)` 先关闭员工输入闸门并等待在途客体动作排空（20 秒上限），再吊销只读会话切换可写；`desktop.control(false)` 立即吊销可写会话并恢复员工资格（旧观察与审批不可复用）。
- **单租约与客体工具**：岗位通过 `desktop.attach / screen / input / detach` 经纯 Node 回环 HTTP MCP 客户端访问白名单 5 工具（`get_desktop_state / click / type_text / press_key / scroll`），明确拒收 `clipboard`，对全部可见窗口执行 `protectedText` 拦截；同桌面单租约并发 `attach` 在审批/领票前干净返回 `conflict / desktop_busy`；`detach`/暂停/结项仅释租不关机。真实 Docker 全链路验收日志位于仓内 `.local/tmp/m13-real-e2e-clean.vD5au7/verified.log`。

### M14 一键完全权限（`permissions.full.get / set`）

- **读写契约**：`permissions.full.get` 在初始化前可读（返回默认关闭 `enabled:false, rev:1, changedAt:null, unavailable:[]`）；`permissions.full.set {enabled,expectedRev}` 未初始化公司拒收 `denied`，严格校验布尔值、版本号、未知字段与并发乐观锁（旧版报 `conflict`）；所有 `permissions.*` 命名空间被 `isToolsAdminCommandName` 禁止授予岗位，Rust 侧 `business.rs` 强制执行身份复验；提交后广播 `stream.after` 帧 `permissions.changed`（不进聊天）。
- **原子快照与还原**：首次开启（`false -> true`）同事务保存 `tool_policies` 原三项开关 `{builtinBrowser,assistantDesktop,hostControl}` 并开启三项，作废旧工具待批卡（不批量重放旧卡）；重复开启绝不覆写原快照；关回（`true -> false`）校验快照完整性（损坏报 `integrity_error` 不静默扩权）、逐项还原原值、保留 `askBeforeOutbound / askBeforeEditFile` 等无关设置，并作废全部未消费自动许可；开启态按真实引擎就绪情况实时回报 `unavailable`，绝不自动安装、开机或申请系统权限。
- **合规自动放行与四条硬底线**：开启后仅对宿主识别为合规 `tool / computer / org` 类的新审批在同一事务自动批准并记录 `approval.auto_approved` 审计事件，仍须走完整一次性消费与临门焦点复核；**外发**（含 `outbound` MCP、外站浏览器写、非 offline 沙箱）与**提问**（`question`）仍须老板确认（项目硬约束禁止外发时继续硬拒绝）；系统锁屏/密码框、敏感凭据、双产品物理隔离、网站登录与验证码四条底线保持硬拦截。打包主台真实 Chrome + 真实宿主端到端验收日志位于 `.local/tmp/m14-console-e2e-run.Uho7Jm/verified.log`。

### 模型上游 5xx / 断线有界自动重连与自动切号

- **精准分类与有界重连**：`transport.ts` 识别 HTTP `500 / 502 / 503 / 504 / 529`（含中转站 `502 upstream_error`）为 `upstream_unavailable`，识别连接重置/断流/超时为 `transport_failed / incomplete_stream / request_timeout`。`direct.ts` 在每个逻辑轮次（`io.dispatched` 仅计 1 次）尚未吐字且未触发本轮工具副作用时，按有界退避最多原地重试 **2 次**，始终监听 `AbortSignal`；多步任务第 N 轮断线只重连第 N 轮模型请求，绝不重放已执行工具；已吐字断流和 4xx 请求错绝不重连。
- **同渠道切号与固定代理红线**：在上述重连仍失败、满足 M10a 安全重试条件、开启 `autoFailover` 且有健康备用号时，`dispatch.ts` 将故障号标为 `upstream_unavailable` 短暂冷却（默认 60 秒，前端显示「上游波动」并支持手动清除）并切至同渠道下一备用账号；所有账号耗尽即有界停机。代理不可达或 `407`（`proxy_unavailable`）绝不重试、绝不借切号绕过固定代理改直连。

## Milestone C · 官方原版 Pi SDK 底座、Agent Skills 与体验全面升级

### 官方无改版 Pi SDK 模块化接入（`@pios/pi-adapter`）

- **底座与边界**：全仓新增独立工作区包 `packages/pi-adapter/`，严格锁定官方无改版 `@earendil-works/pi-coding-agent@1.10.0` 与 `@earendil-works/pi-ai@1.10.0`（MIT），零修改 `node_modules`，`scripts/check-static.mjs` 强制仅允许 `packages/pi-adapter/src/*.ts` 导入 Pi SDK，其余业务包保持零第三方运行时依赖。
- **执行与隔离**：`apps/desktop/host.ts` 将 `createPiDirectPerform` 注入 `createRuntime`，直连 API 渠道运行在真实无改版 `AgentSession` 内，使用纯内存 `InMemoryCredentialStore`、`modelsPath: null`、`allowModelNetwork: false`、`refreshOnCreate: false`、`noTools: "builtin"` 与独立隔离 `agentDir`，绝不读写 `~/.pi`、`~/.agents/skills` 或其它旧助理路径；固定代理、5xx 有界重连、同渠道自动切号、单次审批与四条底线 100% 保留。
- **Agent Skills（`SKILL.md`）全链路**：统一合并 PiOS 版本化技能库与隔离 `<dataRoot>/pi-skills/` 目录（官方 `loadSkillsFromDir` / `parseFrontmatter` / `stripFrontmatter` / `formatSkillsForPrompt` / `parseSkillBlock`）；新增管理命令 `skills.catalog` 与 `skills.import`（保留既有 `skills.list` 返回结构 100% 兼容）；新增只读领域命令 `skill.read` 开放给主助理「派司」、小组长与执行成员；聊天输入 `/skill:<name>` 在直连 API 与四大官方 CLI 渠道统一展开。

### 官方 CLI 体验、助理电脑自动开机与控制台升级

- **官方 CLI 加固**：适配真实 Antigravity ACP 1.6.0 拆分 `model` / `thought_level`；所有 Antigravity 子进程注入 `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1` 消除 macOS 孤立环境钥匙串弹窗；自动采集真实登录账号 ID（`identity`）与官方只读实时额度（`antigravity usage --json` + `_meta.antigravity.tier.name`、Codex `account/rateLimits/read`，仅驻内存不落盘不进流）。
- **独立助理电脑按需自动开机**：当状态为 `ready` 或 `unchecked` 且未被接管时，`desktop.attach` 经确认或完全权限放行后自动拉起容器并建立实时通道（绝不静默拉取缺失镜像、绝不越过老板接管、保持并发 `desktop_busy` 单租约防重入）。
- **控制台体验升级**：设置页重构为清爽平铺双栏（返回应用 + 搜索 + 2 分组 6 顶层清晰入口 + 细分隔线）；CLI 账号卡片接入实时额度进度条与套餐徽标；全站统一「派司 / 小组」自然口吻与三套配色像素小猫头像；零依赖 XSS 安全 Markdown 聊天排版与轻量思考态；「设置 › 技能与模板」支持导入标准 `SKILL.md`/多文件技能包/ZIP、文件树查看与 `/skill:名称` 一键复制。

## Phase 1–4 · 全量能力补齐、6 项清爽设置与稳定性加固

### 完整 Pi SDK 能力与聊天工作台

- **持久化会话与运行控制**：直连 API 与官方 CLI 渠道共用隔离 `pi-sessions/`（官方 `SessionManager` 持久化、自动压缩、话题列表/切换/新建 `segment.list/select/create`）；支持运行中即时停止（`run.abort`）、运行中插话纠偏（`run.steer`）与排队追问（`run.follow_up`），以及聊天粘贴/拖拽多模态图片附件与内联只读/写操作实时审批（`chat.approvals.list/respond`）。
- **主助理直达工具、工作区与真 Diff**：主助理「派司」可直接安全调用无改版 Pi 内置读写搜索终端工具（`pi.read/write/edit/grep/find/ls/bash`，严格限定在用户选定的安全工作目录并遵守权限底线）、记忆读写、独立浏览器/助理电脑/本机操控与官方 stdio MCP（`mcp.stdio.*` + `tool_search`）；自动读取工作区 `AGENTS.md`/`CLAUDE.md`；文件页支持成品版本间真实统一 Diff（`artifact.diff`）与图片预览。
- **多文件技能与提示词模板**：支持导入整个技能文件夹（`skills.import.bundle`）或 ZIP 包（`skills.import.zip`，自动过滤系统垃圾目录与单层包壳、拦截链接/穿越/炸弹）、只读浏览包内文件（`skills.files`/`skills.file.read`）及移除隔离技能；提供独立提示词模板管理（`prompts.list/put/remove`）与 `/模板名` 展开。

### 助理电脑画面修复、文件互传、浏览器预览与 macOS 权限

- **画面与互传**：修复 macOS WKWebView `tauri://localhost` 缺失 `crypto.subtle` 与 WebKit `ancestorOrigins` 导致的助理电脑画面卡死问题（纯 TS FIPS 180-4 SHA-256 兜底 + 兼容帧校验）；零 Docker 宿主目录挂载实现容器 `/home/kasm-user/Desktop/PiOS-Exchange` 双向文件互传（`desktop.files.{list,push,pull,remove}`）。
- **实时网页画面与系统权限**：独立浏览器在无登录/验证码挑战且代理活跃时提供内存态实时 JPEG 画面（`browser.frame`），遇挑战或接管立刻清空；Rust 侧零新增依赖实现 macOS 辅助功能与屏幕录制只读权限探测（`host_macos_permissions`）与系统设置直达（`open_macos_privacy_pane`）。

### 小组直聊、定时任务、语音、外部渠道与底层加固

- **协作与自动化**：小组页支持向任意在岗组长/专职成员直发消息（`targetRoleId`）并查看成员级实时流式输出；成长页支持一键有依据复盘（`evolution.reflect`）与实际生效映射（`evolution.effects`）；新增定时例行任务（`routine.*`）、加密语音设置与播报转写（`voice.*`，支持本机 `say` 与 OpenAI 兼容接口）及 Webhook/飞书/Telegram 外部渠道通知（`ext.channels.*`，全走固定代理且凭据加密不回显）。
- **6 项极简设置重组**：左侧导航精简为「常规」「模型与连接（模型与账号 / 固定代理 / 外部通知）」「工具与电脑（助理电脑 / 本机操控与权限 / 外部扩展 MCP）」「技能与模板」「记忆与数据」「关于 PiOS」共 6 个顶层入口，权限与定时/语音集中收口，高阶项默认折叠。
- **DeepSeek 工具调用与 Hindsight 实机修复**：OpenAI 兼容协议层捕获并在多轮工具往返中原样回传 `reasoning_content`（不泄正文）、兼容中转站 `finish_reason:"stop"` + 空串参数、工具输出按 UTF-8 边界截断 ≤ 32 KiB、彻底杜绝伪工具归档文本注入并设 1 次有界自纠偏；Hindsight 1.3.0 修复官方 `prithivida/flashrank` 模型源、镜像重试不重跑已完成的 `uv sync`、`managed-zip.ts` 兼容 macOS 归档 data descriptor 本地头、对齐真实 Hindsight 1.3.0 的 `onnx`/`flashrank` 启动环境变量与 `openai>=2.0,<3.0` 依赖约束、macOS 无钥匙串/未签名环境私有包装密钥降级兜底，以及**安装期间非符号链接目录真实字节 600ms 轮询上报 / 0 字节显示「处理中…」 / 安装中锁定来源与代理 / 同步中停机先断模型桥接 + `HINDSIGHT_API_WORKER_SHUTDOWN_DRAIN_SECONDS=2` + `daemon stop` 有界重试**（并修正本机操控驱动目录完整性异常时误报平台不支持的文案）。

## 全栈深度审计根治修复（2026-12-18）

围绕真机暴露的 Antigravity 渠道空回复、桌面壳拖放失效以及全链路隐患，完成了覆盖 Tauri 壳、运行时、Pi 适配层、后台服务与 React 主台的系统性根治修复：

- **Tauri 桌面壳与原生体验**：主窗口关闭内置原生拖放拦截（`dragDropEnabled: false`）并扩展 CSP 支持 `img-src/media-src data: blob:`；补充 `Info.plist` 麦克风权限声明（`NSMicrophoneUsageDescription`）；新增 `src/native_ui.rs`（零新增依赖）提供受局部源校验的 `open_external_url`、`pick_directory`（原生文件夹选择器）与 `save_base64_file`（原生保存弹窗）；`company_command` 改用阻塞互斥锁消除并发 IPC 误报；放宽多文件技能包/ZIP（16 MiB）与语音转写（18 MiB）载荷上限。
- **CLI / 运行时与 Pi SDK 适配层**：彻底根治真实 Antigravity 1.6.0 MCP 工具断连与空回问题——`mcp.ts` 对全部合法 JSON-RPC `notifications/*`（含 `notifications/roots/list_changed`、`notifications/progress`、`notifications/cancelled`）返回 `202 Accepted`（防止开局 90ms 被 `400 Bad Request` 断开踢掉全部 `pios` 工具），`GET/DELETE` 返回 `405`，并对单轮并发到达的 `tools/call` 做轻量串行排队防 `session.ts` `!busy` 误拒 `tool_denied`（终态工具后排队项返回 `{ skipped: true, reason: "turn_completed" }`）；`acp.ts` 在 `session/new` 接入 `_meta.antigravity.systemPrompt.append` 注入 `mcp_pios_*` 路由禁令并传入 `_meta.antigravity.eagerMcpServers: ["pios"]` 避免 1.6 默认延迟加载缺参，`session/request_permission` 同时精确放行 Eager `mcp_pios_*` 与 Lazy `call_mcp_tool`（严格限定 `ServerName === "pios"` 且 `ToolName` 在白名单内且无 `CommandLine`/内置工具混入，严拒越权与 `execute`/`run_command` 伪装），缓存 `tool_call` 元数据并在 `reject_once` 触发 `CancelCascadeInvocation` 空回时同会话最多自动纠偏 2 次；修复 Codex 并行工具异常与视觉默认推断；提高图片 base64 上限并在 Antigravity 60k 字符预算内动态裁剪历史/附件/工具结果；修复 `pi.bash` Finder 极简 `PATH` 找不到 Node/Homebrew、工作区路径误拦、Pi SDK 自动压缩英文串台、直接 API 双重落盘、`mcp.stdio` 环境变量与无 `id` 测试、`skills` 合法文件误拒，以及 `.rs/.go/.sh/.swift/.toml/.vue/.md` 源码文本预览识别。
- **后台服务与安全防呆**：`pi.browser.open` 合规目录与脱敏、普通工具报错不炸整轮并接入 `reconcilePolicy`；`brief.ts` 放宽聊天附件首屏预算（非反重力单份 128 KiB / 合计 192 KiB；反重力单份 64 KiB / 合计 96 KiB 且按剩余文件数公平分配严守 ≤ 42,000 字符动态预算与 `AGY_MAX_CHARS = 60,000`），文本附件暴露 `id` 并在同话题追问轮提供轻量 `segmentAttachments` 目录；新增免审批只读工具 `pi.attachment.read`（严格限定当前话题与同角色线程内已上传文本附件，支持 UTF-8 安全字节边界与代理对保护分页读取，无需绑定工作目录即可读完大文档，严拒跨话题/临时对话/跨直聊角色/二进制文件）；`orchestrator.ts` 区分主动取消 `cancelled`、按 `segmentId` 标流、统一落盘含小组直聊（`direct-<roleId>`）与 CLI 追问保留目标角色/项目；`console.snapshot` 返回 `roleVersionOwners`；打通 `routine` 结算回写并推送外部渠道；`ext-channels` 支持带 `?query` 的 Webhook 并校验飞书/Telegram JSON 业务错；`voice.ts` 修复 macOS 默认音色 `Tingting`、新增 `voice.stop` 及冷启动音色探测期 `speakGen` 防竞态中断与音色缓存；`hindsight.ts` 跳过 CLI 默认记忆模型；`evolution-reflect.ts` 防假激活与 YAML 转义；`desktop-exchange.ts` 同步后清理暂存防复活。
- **控制台交互全面补齐**：全对话区（`.chat-view` + 输入框）支持图片与文档混合拖拽、全局 `window` 拖放防跳转与仅附件直接发送；输入框自适应高度并新增 `/` 技能与提示词模板自动补全菜单；按 17 种 `failureKey` 精准翻译中文错误并将主动取消中性展示；修复助理电脑文件导出错参、外链系统浏览器打开、原生目录选择与原生保存对话框；补齐话题重命名/删除、小组直聊稳定归属与防重流、Safari/WKWebView 语音 MIME 与可点击停止朗读、文件预览区分报错与二进制及设置页多项交互细节。

## 架构升级第 1 阶段 · 三层监管真状态机、异常工单、运行心跳与看门狗（2026-12-19）

- **增量账本（SQLite v8）**：新增 `packages/contracts/src/incidents.ts`、`packages/company/src/{schema-v8,incidents,supervision}.ts`，零改 v1–v7 校验和，追加三张 STRICT 表：`incidents`（异常工单与升级路由）、`run_heartbeats`（运行心跳与阶段快照）、`task_reassignments`（不改原始 `owner_role_id` 审计基线的有效改派投影 `effectiveOwnerRoleId`）；`MissionTree` 只读视图透出 `incidents` 与 `heartbeats`。
- **并行隔离与三层监管唤醒**：`apps/desktop/supervisor.ts`、`dispatch.ts`、`orchestrator.ts`、`gateway.ts`、`brief.ts`、`packages/company/src/{runs,control}.ts` 实现真正的三层上级监管状态机——单个员工普通运行失败/超时/失联不再调用 `pauseMission` 冻死并行同事，而是落盘 `incident` 并经 `incident.notified` 边单次唤醒直属部门经理（附 `activeIncidents` 故障现场）；部门经理失败时自动把名下未决工单升级至总经理；总经理失败或显式升级则上报老板；未知副作用（`unknown_effects`）与越权违规（`policy_violation`）仍严格保持安全封存，零放松安全边界。
- **扁平监管工具与严格 ACL**：在 `tool-definitions.ts`、`policy.ts`、`gateway.ts` 新增 5 个零 `anyOf` 扁平监管工具（`task.retry`、`task.reassign`、`task.cancel_subtask`、`incident.escalate`、`incident.resolve`）；严格按岗位与责任树隔离权限（员工不可见不可调、经理不可跨部门或越级直报老板、取消必选验收项阻断父级结项且不放行下游依赖任务）。
- **周期心跳、看门狗与重启恢复**：运行全阶段上报去抖心跳（`booting/thinking/tool/streaming/waiting_approval/draining`），5 秒看门狗自动隔离失联运行（150 秒无心跳）、预警超期审批（120 秒）并补调孤立就绪任务；异常重启 `recoverInterrupted` 为排队/运行中/待核实运行持久化精确分类的 `restart_interrupted` 工单且重开幂等。

## 架构升级第 2A 阶段 · 抗断连传输加固、42k 硬不变量、经理真验收与前端只读监管面板（2026-12-20）

- **底层抗 `ECONNRESET` 传输加固**：`packages/runtime/src/{transport,direct,guard}.ts` 与 `apps/desktop/orchestrator.ts` 为直连及代理隧道 socket 统一启用 `setKeepAlive(true, 15_000)` + `setNoDelay(true)`；取消整轮固定总超时，改为按思考深度放宽首包等待（`high` 240s、`xhigh`/`max` 420s），且维持首包预算至首个响应体字节到达后才切换为读空闲超时（每个 SSE 字节/注释心跳自动续期）；细化 `connection_reset`/`socket_timeout`/`tls_error`/`proxy_unavailable`/`upstream_unavailable` 错误码，保持零副作用有界重连，`tls_error` 与 `proxy_unavailable` 严禁重试且绝不绕代理。
- **Antigravity 42k 预算硬不变量与经理真验收**：`apps/desktop/brief.ts` 对历史/附件/材料/组织树执行多阶段收缩严守 42k 字符上限，无法收缩时抛出 `context_budget_exceeded`；`packages/company/src/{artifacts,services}.ts`、`packages/runtime/src/policy.ts`、`apps/desktop/{tool-definitions,gateway}.ts` 新增扁平零 `anyOf` 只读分页工具 `artifact.read`（同项目责任树 ACL、UTF-8 边界分页、二进制保护），并在 `> 8 KiB` 文本成品 `artifact.review` 前硬校验当前运行已读证（`<= 8 KiB` 保持向后兼容）。
- **前端监管态势与新错误文案**：`apps/console/src/api/{chat-format,host-projection,client,supervision-format,supervision-types}.ts`、`apps/console/src/components/{SupervisionStrip,ChatView,DepartmentsView}.tsx`、`apps/console/src/state/{useConsoleApp,useHostLiveSync}.ts` 补齐全部 12 项传输/监管细化错误中文提示，并在主台与小组页只读展示改派后执行人、实时心跳阶段（活跃任务 3 秒轻量轮询）与故障工单/升级去向（零阻断老板验收按钮）。

## 架构升级第 2B 阶段 · 零降智提示词缓存、工具循环效率与建组预配卡（2026-12-20）

- **全协议提示词缓存与真实缓存观测（零迁移）**：`packages/contracts/src/runtime.ts` 在 `Usage` 追加可选 `cachedInputTokens`/`cacheWriteTokens`；`packages/runtime/src/api-request.ts` 为 OpenAI Responses 与官方 OpenAI 稳定附带会话级 `prompt_cache_key`（第三方兼容网关保守不强塞），为 Anthropic 自动在 `system`、最后一条 `tool` 与 `dialog` 末尾 `user` 块附加 `ephemeral` 断点（严格 ≤ 3 个、不污染原对话）；`api-response.ts` / `session.ts` / `stream-bridge.ts` 解析并跨轮累加四协议真实缓存读写字数，透传至 Pi SDK 与前端回执。
- **32 KiB 检查点旧输出折叠与只读空转刹车**：`packages/pi-adapter/src/stream-bridge.ts` 改为仅当 2 轮以前的旧大工具结果累计超过 32 KiB 检查点阈值时才批量折叠并推进冻结边界，平时保证发送前缀逐字节稳定不击穿云端缓存，最近 2 轮工具结果与原始对话完整保留；连续 ≥ 8 步纯只读或 ≥ 3 次同参重复只读在结果中注入非阻塞效率提醒（结构化分页 JSON 保持可解析）。
- **缓存命中率透明体检与建常设小组可编辑预配卡**：`apps/console/src/api/{catalog,team-templates}.ts`、`components/{ChatCards,DepartmentManageDialogs,TeamProvisioningForm}.tsx`、`state/useToolsAdminActions.ts`、`App.tsx` 在用量回执展示真实缓存命中率与缓存写入（零预算锁），并把新建常设小组升级为支持 3 套模板、一次预配组长与 0–4 位独立模型成员、联动全局「完全权限」状态且支持局部失败仅重试剩余成员的可编辑预配卡。

## 架构升级第 2C 阶段 · 受管 CLI 原生续聊与透明只读成果展台（2026-12-20）

- **受管 CLI 原生会话池与缓存回显**：新增 `packages/runtime/src/cli-session-pool.ts`（登记于 `scripts/stage-desktop.mjs`），提供实例内 64 条受管隔离会话租约与稳定受管 `cwd`；按公司/角色/话题/账号代次/模型/思考档/加速/目录/系统指令/工具白名单 SHA-256 绑定，翻篇、换账号、切模型、改权限或临时问答严格隔离；`codex.ts`（`thread/resume`）、`claude-code.ts`（隔离 `CLAUDE_CONFIG_DIR` `--resume`，`oneShot` 严守 `--no-session-persistence`）与 `acp.ts`（`session/load`）原生续聊成功仅发增量 `resumePrompt`，不支持或早期失败自动无损回退完整简报新会话，并同步采集缓存读写字数透传至观测与回执。
- **透明只读成果展台**：`apps/console/src/api/{artifact-showcase-format,host-projection}.ts`、`components/{ArtifactShowcaseBanner,FilesView,FilePreviewPane}.tsx`、`styles/showcase.css` 彻底移除阻断老板流程的「确认验收」按钮，提供内部复核状态/复核意见/验收标准/多版本演进时间轴（支持任意历史版只读切换、前后版本 Diff 与本地导出备份），并引导在聊天直提修改。

## 架构升级第 3 阶段 · 卡点主动求助、活空转看门狗、Git 独立分支门禁合并与组织驾驶舱（2026-12-20）

- **卡点主动求助与活空转硬升级**：`packages/runtime/src/policy.ts`、`apps/desktop/{tool-definitions,gateway,supervisor,brief}.ts` 新增员工专用扁平零 `anyOf` 工具 `task.report_blocker`（上报目录/依赖/规格卡点，复用 v8 `conflict` 工单与 `detail.requestedPath` 秒级唤醒直属部门经理，零 SQLite 迁移、绝不冻死并行同事）；`packages/pi-adapter/src/stream-bridge.ts` 与 `supervisor.ts` 补齐“活着的空转”升级：在提醒后仍连续纯只读达到 14 步或重复同参 5 次时抛出 `read_only_spin`，落 `stalled` 工单并自动唤醒直属经理介入诊断。
- **Git 独立分支门禁合并与非 Git 分区**：新增零依赖 `packages/platform/src/git-collab.ts`（登记于 `scripts/stage-desktop.mjs`），全流程禁止 shell 拼接与远程 push，支持独立 `worktree` 分支准备、差异审验、门禁校验、合并前生成 `refs/pios/rollback/*` 本地回退点、冲突干净 `merge --abort`、一键本地回退及 `partitionNonGitScopes` 非 Git 目录冲突检测。
- **组织驾驶舱只读总览条与新文案**：`apps/console/src/api/{chat-format,supervision-format,cockpit-format}.ts`、`components/{OrganizationCockpitStrip,DepartmentsView}.tsx`、`styles/cockpit.css` 补齐 4 项活空转与卡点求助中文提示及工单原因/涉及路径摘要，并在小组页顶部呈现组织运行态势总览条（活跃小组/在岗成员/实时心跳/改派/异常/权限模式徽标与焦点快捷定位，零阻断验收按钮）。

## 架构升级第 4 阶段 · 助理电脑无感自动就绪、组长无冲突秒批扩权、零降智轻载与前端拆包（2026-12-20）

- **真机实测 5 项根治修复与助理电脑去误报**：`packages/runtime/src/{settings,index}.ts`、`packages/company/src/runs.ts`、`apps/desktop/{commands,brief,dispatch,supervisor,tool-definitions,orchestrator}.ts` 修复单账号中转 502 锁死同渠道其余模型与切换阻塞、补齐总经理视图组内专员分派与复核摘要、为失败工单附安全截断脱敏诊断原因、根治部门任务 `task.retry` 遇漏分验收项的静默死锁（`freshRev` + 缺失编号精准诊断 + `unassignedCriteriaIds`），并在 `withUnavailable` 中不再把按需自动开机的 `desktop_ready`/`desktop_unchecked` 误报进「完全权限不可用」告警。
- **组长无冲突秒批扩权与工具按需轻载**：`packages/runtime/src/policy.ts`、`apps/desktop/{tool-definitions,gateway,brief,chat-tools,orchestrator}.ts` 新增仅部门负责人（`head`）可用的扁平零 `anyOf` 工具 `task.approve_scope`（复用 `hard-guard` 与 `partitionNonGitScopes` 校验路径安全及同组并行无冲突，无冲突原子解单并重试放行员工，有冲突零副作用返回冲突清单）；聊天工具按当前/同话题是否存在附件及引擎可用状态按需轻载，严守零删减真实上下文。
- **前端助理电脑无感体验、岗位脑力档位与按需拆包**：`apps/console/src/state/useDesktopActions.ts`、`api/{desktop-format,tools-admin-format,team-templates}.ts`、`components/{SettingsDesktopPanel,DesktopSidebar,TeamProvisioningForm}.tsx`、`App.tsx`、`styles/shell.css` 实现真实桌面模式首次启动静默只读探测（每 `bootId` 一次、零下载零开机）、绿色「待机就绪 · 按需自动开机」展示与侧边栏状态联动、修正预配卡入口文案为「设置 › 常规」、建组模板按岗位推荐思考档位（`fast` 恒默认 `false`），并将 6 个重型非首屏面板改为 `React.lazy` + `Suspense` 按需拆包，首屏 JS 从 `842.68 kB` 降至 `461.17 kB`（gzip `144.28 kB`），彻底消除 Vite >500 kB chunk 告警。

## 真机核心体验与真·整机完全权限专项整改（2026-12-20）

- **Antigravity 防退化断连、防误杀与工具预算拆分（P0-1）**：`packages/runtime/src/acp.ts` 在 `session/load` 同样透传 `_meta.antigravity`（`eagerMcpServers` + `systemPrompt.append`），内置工具被拒后即使已吐前缀仍可自纠最多 2 次，失效续聊在零输出/零工具副作用时自动清缓存并降级 `session/new` 重跑 1 次；`cli-child.ts` 与 `supervisor.ts` 看门狗按思考深度同步放宽超时（`high=240s/270s`、`xhigh/max=420s/450s`，每次工具调用前后刷新心跳防误杀 `stalled`）；`protocol.ts` + `session.ts` 保留首轮提示 `60,000` 字符硬限，同时将 Antigravity 全部工具单次返回统一按 `7,500` 字符截断防 `output.txt` 陷阱、并将单轮累计工具预算独立提升至 `480,000` 字符消除 42 KB 锁死；`chat-tools.ts` 按渠道自适应 `pi.attachment.read` 分页；`orchestrator.ts` + `runtime/index.ts` 对单账号 CLI 零副作用断连/空回用独立尝试目录自动原地重试 1 次；前端 `ChatErrorBubble` 展示细化错误原因并支持折叠查看与一键复制脱敏诊断摘要。
- **真·整机完全权限接管、敏感运行数据双禁与真实 `CuaDriver 0.76.3` 修复（P0-2）**：`packages/pi-adapter/src/pi-tools.ts` 在 `fullAccess=true` 下打通 `pi.read/write/edit/ls/find/grep/bash` 跨目录整机访问（支持 `~`、macOS `/tmp`/`/var` 目录软链、允许只读硬链仍禁写硬链）并在 `pi.bash` 注入真实 `HOME` 与白名单非敏感开发变量（`USER`/`SSH_AUTH_SOCK`/`GH_HOST`/`PATH` 等，严禁透传任何密钥变量），同时对 PiOS 自身敏感运行数据（根目录/`pios-company.sqlite*`/`runtime-v1.json`/`managed`/`agy-acp`/`secrets*` 等，仍放行 `workspace`/`pi-tmp`）及外来产品 `data.db*` 实施**读写双禁**（含 shell 路径守卫），标准模式 100% 保持原隔离；`cua-session.ts` 启用 `display: true` 修复真实 `CuaDriver 0.76.3` `list_apps` 拒返，`cua-observation.ts` + `cua-channel.ts` 兼容 macOS Electron/WebView 部分无障碍树、细分缺失辅助功能/录屏权限码并真正打通 `scroll`；`host-app-tools.ts` 新增 macOS `pi.host.app`（`list`/`open`/`activate`/`clipboard_read`，受敏感应用与剪贴板脱敏拦截）与缺失权限引导 `hostPermissionsGuide`。
- **追问防丢图、Markdown 续号与无工作区规划分组卡（P1-1 / P2-1）**：`orchestrator.ts` + `brief.ts` 在 CLI `run.steer` 打断未回答带图消息时透传 `importedFiles`/`attachments` 并取消对未回答占位文本（如「请查看我发送的图片」）生成空 `reply`；`markdown-parse.ts` + `MarkdownText.tsx` 修复有序列表遇嵌套无序子项或空行重置为 `1.` 的问题并支持 `<ol start>`；新增 `team-plan-card.ts` + `TeamPlanInlineCard.tsx`，派司在未绑定工作区时亦可输出 `` ```pios-team-plan `` 交互卡片一键拉起预配弹窗。

## 全面接管升级：工具轨迹隐私边界、多智能体工具化闭环与苹果级前端重构（2026-12-21）

- **Stage A 后端与共享契约**：新增 `apps/desktop/tool-trace.ts`（建立后端隐私边界：敏感内容工具仅输出结构化摘要绝不写入正文，其余预览限 320 字并递归脱敏 PEM/JWT/Token/密钥键）与 `apps/desktop/coordination-tools.ts`（真正向执行会话暴露 `pi.async_task.*`/`pi.brain.escalate`/`pi.standing.route`/`pi.diagnosis.record`，绑定真实项目目录）；收紧 `packages/contracts/src/coordination.ts` 中 `chat.history` 契约（`front`/`brain` 必传 `segmentId`，`role` 允许省略以拉取跨话题最多 100 条完整记录）；`packages/company/src/views.ts` 补齐 `chat_lanes` 左连接，`diagnoses.ts` 支持模型多行柔性复盘且永不覆写已审阅提案；修复总控大脑会话写入侧栏假话题与暂停/取消任务计时推送。
- **Stage B 前端全局重构与交叉审查根治修复**：按 8 大体验原则与苹果级纯合成动效规范重构聊天、「小组」智能体对话工作台、「设置 › 模型与连接」分流卡与「成长」运行复盘标签页；清除 4 个旧临时拼接控件与全仓残余原生 `<select>`；经独立交叉审查后根治 3 项 P0 与 3 项 P1（`DepartmentsView` 按成员 `key` 隔离 + `targetKey` 防御重置杜绝切换串台；`useCoordinationState` 用 `reqId`/`segmentId`/`workEpoch` 合并杜绝旧查询覆盖实时状态；`agent-chat-merge` 双路径隐藏内部转交伪用户气泡保留大脑回复与轨迹；折叠面板移除 `grid-template-rows` 布局重排改为条件挂载 + 纯 GPU `opacity/transform` 动效并支持 `prefers-reduced-motion`）。

## Orca 桌面指令台重塑与五路引擎齐平升级（2026-12-21）

- **五路引擎上下文/记忆/私有 MCP 齐平**：`apps/desktop/brief.ts` 修正总控大脑历史键 `brain-${segmentId}`；`cli-session-pool.ts` + `session.ts` 建立按 `(companyId, roleId, threadKey)` 的单活原生会话槽位，任何跨引擎/换号/切 API 运行后立即失效旧槽位防丢上下文，同引擎连续对话仍保留原生续聊；新增 `context-memory.ts` 实现 `localOnly` 自动记忆召回（仅在本地回环 Hindsight 就绪时走语义检索，远程模式绝不干扰普通简报，查询清洗截断 ≤ 240 字，仅进用户 payload 保护系统前缀缓存）与不含敏感正文的工具摘要；新增 `mcp-bridge-tools.ts` 按需向五路引擎暴露 `pi.mcp.list`/`pi.mcp.call`（严守统一审批/完全权限/外发拦截）。
- **Orca 桌面指令台正式前端重构与 8 项复核根治**：`apps/console` 重构为默认深碳色（一键切暖雪白）三栏指令台（顶栏多标签/真历史前进后退/并排对照/检视开关、左侧话题树/团队/状态、右侧现场/文件/助理电脑/配置检视栏）、双列「模型 + 思考深度信号柱 + 响应加速开关」选择器、全屏两栏 6 入口全局搜索设置工作台与 5 组新模型预设（Qwen/Kimi/GLM/Grok/LM Studio）；经独立代码复核根治 8 项 P1（标签历史去重、侧栏切话题回主对话、浏览器接管可达性、失效角色自动回退、`chatRoutes` 增量合入、模型能力清洗与草稿防竞态、仅导入文件分屏与归档角色锁、流式回车拦截）并通过无头 Chrome 8 场景复检。

## 监督状态机换模/老板拍板闭环、全引擎零额度防打转看门狗与工作台减负（2026-12-21）

- **三层监管闭环与全引擎零额度防打转**：向组长/总经理开放池内换模重试工具 `task.switch_model`（严守 `allowedModels` 与 `pendingUnknownEffects` 底线）；新增老板级 `task.owner.retry` / `incident.owner.resolve`（补齐暂停项目拒重试、清理陈旧排队防死锁、关闭老板升级工单并立即唤醒复核）；新增保守引号感知分类器 `read-only-bash.ts` 与五路引擎通用零额度守卫 `packages/runtime/src/spin-guard.ts`（结果摘要感知 5 次连续无进展重复、近 40 步跨步 5 次同结果轮询熔断、连续 18 步只读且近 8 步重复行 ≥ 80% 变形空转熔断、3 次同参失败及 12 步交错滑窗、6 次连续失败循环、A↔B 震荡拦截）；`stream-bridge.ts` 同步纳入严格只读 `pi.bash`；`supervisor.ts` 将 20 分钟活跃时长上限（剔除审批等待并钳制休眠跳变）统一覆盖任务与单聊（`task` + `chat`）并根治审批超 150s 恢复误杀 `stalled`/`unknown_effects`。
- **一个项目 = 一个专属小组 = 一个独立工作区 & 工作台减负**：零迁移新增 `run/department-workspaces.json` 与 `department.workspace.{list,set}`，小组直聊/任务/工具/`AGENTS.md` 自动按小组专属目录隔离（建组预配卡与右侧配置页均可绑定或自动新建）；修复空闲专员误转橙色加载圈，侧栏删除重复「项目与工作区」、顶栏新增「文件」入口并支持小组持久化折叠；主对话（含空话题）与右栏「现场」双入口展示老板「异常升级 · 等你拍板」决策卡；右栏「助理电脑」未开机自动隐藏互传框、开机折叠收纳；设置「工具与电脑 › 助理电脑」新增可选「随 PiOS 启动自动常驻开机」开关（默认关闭，`run/desktop-prefs.json`）。

## 最新交付状态、实测证据与接手清单（2027-01-02）

### 1. 发布与分支状态
- **最新基线（`07533b7`）· 2027-01-01 更新全量四泳道审计、治本修复与两轮非作者独立终验收口（2027-01-02，SQLite `v16` 零新迁移、零新依赖）**：覆盖 `4a424b4..a411543` 四泳道全面复查并合入 13 笔修复提交（`23e8378`、`2e2442d`、`84680d0`、`5d7b9cc`、`80b6851`、`aa51b3a`、`4e3a0a1`、`8be89ed`、`4965542`、`7752dd1`、`87ecee2`、`1d4e73f`、`bf502fb`），根治 `host.input` 专员空 Schema、`qa-gate` 同组非作者隔离与生产结项接线（新增 `apps/desktop/qa-target.ts`）、`pios_watchdog` 终态回收 `rollback_slot` 与去 `schemaVersion==16` 硬编码、`ipc_policy`/`ipc_transport` 通道分流与错误隔离、`orchestrator`/`front-lane-gate`/`remote-gateway`/`release-probe`/`services` 边界、前端发消息/传图弹性与严格 CSP 外部脚本 `apps/console/public/theme-init.js` + 宽窄缩放侧栏恢复及开源/CI/worktree 卫生；已生成离线重签包 `<REPO_ROOT>/apps/desktop/src-tauri/target/release/bundle/macos/PiOS.app`（`135.83 MiB` / `156M`，`CDHash=285e605e6796abc0f7763530e048c39f15f25dfb`，`pios-desktop` `2d925cbf...0d05`，`pios_watchdog` `e44979ed...a2f`），供外部宿主安全换装（进程内未碰运行中的 `/Applications/PiOS.app`），详见首屏第一条。
- **前序基线（`8968540` / `a411543`）· 自主编排 V2（波次 0–3C）+ Windows 原生加固（2027-01-01，SQLite `v16`）**：启动稳态、V4.1 无人热升级 + `pios_watchdog`、日常零推理健康守护、波次 3C 收口加固与 Win32 ACL/Job Object 加固，详见首屏第二条；更早方案 B / 人类协作三件套（`15cdb67`）及 Windows 语义源/跨端互连/Hindsight 详见上文与 `ROADMAP.md`。

### 2. 已验证项与实测证据

- **全量离线门禁与独立终验实测（2027-01-02，`main@07533b7`，Node `v24.20.0`、`PIOS_OFFLINE=1`）**：① `npm run check` 全绿：`check:static`（1,108 文件 / 49 份 CSS 零重排 / 0 密钥）、`check:isolation`（1,103 文件）、`typecheck` 0 错、全仓串行 `npm test` **1,731/1,732 通过**（0 失败/取消，仅 1 项 Win-only 跳过）、`@pios/console` 主包 `index-CxuzPNDU.js` **`442.43 kB`**（`442,432 B`，gzip `140.30 kB`，`< 500 kB`）+ `theme-init.js`（`603 B`）、`stage:desktop`（0 符号链接）、`git diff --check` 全绿；② Rust `1.100.1` 离线 `cargo check` 通过、`cargo test` **142/142**（`pios-desktop` 124 + `pios_watchdog` 18，+2 手测 ignored）、`cargo clippy --all-targets -- -D warnings` **0 警告**、`watchdog-e2e` **2/2 通过**；③ 离线打包并经 `"PiOS Local Code Sign"` 内到外重签通过 `codesign --verify --deep --strict`；④ 专职质量验收专员（`4768aa36`，非作者零改动）二轮独立终验（`a25e93f0`）**PASS 放行**：隔离 `runSidecar` + 无头 Chromium 1243 实测 CSP `console/pageerror = 0/0`、浅/深双主题 `1280→480→1280` 侧栏与外观按钮自动恢复、文字/14 KB 小图直传/5.8 MB 大图分片上传发送全 200 无弹回无误报、4 张双主题及 `480×760` 窄屏 PNG 零溢出全命中、11 项原版反例 70/70 + Release `pios_watchdog` UDS 2/2（含旧包槽位自动清理）+ `host.input` 完整 Schema。
- **明确未验证项（客观边界，不外推）**：① 进程内禁止破坏性自换装，未热替换运行中的 `/Applications/PiOS.app`（交付重签离线包供外部宿主安全换装）；② 无物理 Windows 10/11 真机手测（Win32 ACL/Job/SAPI/安装链路仅静态核对与离线单测）；③ 离线环境未跑线上付费模型长链路；④ 仅使用本地自签证书 `"PiOS Local Code Sign"`，未做 Apple Developer 公证与 Windows EV 商业代码签名；⑤ 无本地 PNG 多模态人工审美目检（以像素亮度均值、DOM 矩形与命中实测取证）。

### 3. 复验、打包与推送操作手册
1. **工具链**：将 `/opt/homebrew/opt/node@24/bin` 置于 `PATH` 最前，确认 `node -v` 为 `v24.12–v24.x`。`CARGO_HOME="<REPO_ROOT>/.local/rust/cargo"`、`RUSTUP_HOME="<REPO_ROOT>/.local/rust/rustup"`，Tauri CLI 位于 `<REPO_ROOT>/.local/tauri-cli/node_modules/.bin/tauri`。
2. **离线门禁**：根目录按顺序运行 `npm run build -w @pios/console`、`npm run stage:desktop`、`npm run check:static`、`npm run check:isolation`、`npm run typecheck`、`PIOS_OFFLINE=1 npm test`、`git diff --check`；进入 `apps/desktop/src-tauri` 运行 `RUST_TEST_THREADS=1 cargo test --offline && cargo clippy --offline --all-targets -- -D warnings`。
3. **打包与交接**：在 `apps/desktop` 运行 `../../.local/tauri-cli/node_modules/.bin/tauri build --bundles app -- --offline`，内到外以固定证书 `"PiOS Local Code Sign"`（`--timestamp=none`）重签并通过 `codesign --verify --deep --strict`。宿主机换装前优雅退出旧应用，`ditto` 暂存并保留回滚副本；重开用干净环境 `env -i HOME=...` 避免隔离误报。详见[研发总管交接清单](SUPERVISOR_HANDOFF.md)第五至七节。
4. **交付纪律**：逐条审查、全量离线门禁、离线打包、外部宿主原子换装并端到端验活，验活后再推 `origin/main`。离线构建、换装、真机验活分开记录，未验证不得标为通过，不纳入临时目录。
