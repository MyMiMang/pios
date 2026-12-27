# 语音操控模式：C2 之后的连续操控与快慢双模

状态：T1 设计定稿，供 T2（执行链）与 T3（主台）实施；下述接口与预算是契约，不代表已实现或真机已验证。
基线：`547471cfb792935e04d362edcfe7d682e2631cad`，含 74fe3c31 的 C2、T2 原生见证、T3 护栏及 T4 前端。依[代码地图](CODE_MAP.md) §3–7 核对；保留 [C2 原契约](VOICE_CONTROL_DESIGN.md)，遵循[架构](ARCHITECTURE.md)、[设计语言](DESIGN_LANGUAGE.md)和[交接](HANDOFF.md)。

## 1. 比选与定案

缺的是可随时停止且不跨权限边界的连续回路。**允许收音、允许发送一句话、允许执行某个动作**是三件事；共享执行器，不共享授权。

| 路线 | 延迟与体感 | 成本 | 安全边界 | 与 C2 兼容性 / 实现量 | 定案 |
| --- | --- | --- | --- | --- | --- |
| A：C2 加连续听；每句照旧全走主会话＋思考＋工具循环 | 省重复点击，仍等全上下文、模型思考及工具往返；不边产生命令边推进 | 开发低，短指令也耗完整会话 token | 沿用现有护栏；需补跨轮取消与录音退出 | 高；以收音和状态为主 | 保留 C2，不冒充极速模式 |
| B：接 MiniSkydive MCP `computer_delegate` | 表面快，内部次序、单步与停止不可由 PiOS 证实 | 接线少，双运行体部署、验收、追踪成本高 | 一次委托非逐动作审批；PiOS 无法为每个内部副作用绑定见证、审批和租约，一次 RPC 取消不证明已停 | 低；无法承接派司任务/提醒与本方权限 | **否决，继续硬拒** |
| C：PiOS 自建连续控制器与快慢回路，复用原执行链 | 首个合格提案不等慢思考；本地流式 STT 可省句末等候 | 开发最高；短调用＋复核有预算，fast 可能加价 | 真 Run、原审批、原生见证、全局租约；语音只有中止权，没有新授权 | 高；单句保留，新增有界编排和状态投影 | **采用 C**，省模型与转写时间，不省确认 |

不搬上游源码、不把其 App 当引擎、不默认开 MiniSkydive 生产入口。组长确认上一波结项后才能开启后续实现；独立 worktree，同仓按波次串行合入。

| 基线落点 | 已核实的事实与差距 |
| --- | --- |
| `voice.ts`（507 行）、`phase3.ts`、`commands.ts` | `voice.transcribe` 只在总开关及 `openai_compat` 启用时逐段 multipart；沿已配端点/模型/代理。已有 `voice.speak/stop`，没有流式 STT。 |
| `chat-tools.ts`（600 行）、`host-app-tools.ts`、`chat-approvals.ts`、`tool-dispatch.ts` | 主台 `pi.host.input`、非 `list` 的 `pi.host.app` 走 `approvals.gate({forceConfirm:true})`。岗位工具名是 `host.screen` / `host.input` 与 `pi.host.app`，由岗位能力及账本管控；不是主台工具的无审批别名。`pi.host.app:list` 是现有例外，不走非 list 审批/见证；快通道不开放它或剪贴板。 |
| `host-witness-bridge.ts`、`host-guardrail.ts`、`host-cua.ts`、`host-execution.ts`、`stream.ts` | T2/T3 已接原生见证与外置护栏，真实分派才出 `host.action`；批准后 ≥350ms 准备窗、在途 150ms 同目标采样；断桥 fail-closed。现有 `Screen` 是受护栏前台/AX 结构，不是任意像素流。 |
| `miniskydive-adapter.ts` | 有 `screenshot/batch_actions/open_app/open_url` 适配与同一全局租约原语；batch 逐条，适配层额外的 75ms 监控不是外层 150ms 的替代。生产未接，不可把 `perform` 当审批入口。 |
| `memory-model.ts`、`direct.ts`、`fast-overrides.ts` | memory-model 隔离租账号、无工具、只累积文本，未曝逐条回调。direct 是独立直聊，不是主台 Run/gateway；fast 须按目录和覆盖能力，不能用档位表假证实际关思考。 |
| `api/voice-control.ts`、`ChatVoiceInputBtn.tsx`（560 行）、`VoiceControlBar.tsx`、`useHostLiveSync.ts`、`voice-control.css` | C2 有单句 VAD、发送预览、0px 空闲条及 `host.action` 投影；运行中说停依赖点按钮开停词子轮，不是连续听；现停词表未含裸「停」。连续模式不能用 C2 的活动 Run 推断替代精确绑定。 |

## 2. 同一入口，不把录音变成后台服务

- 主会话聊天输入栏仍唯一 `ChatVoiceInputBtn`。原默认「单句发送」保持；按钮的非驻留菜单/语音设置可选「连续操控」。选定后同一个按钮显示「开始连续操控」，点击即进入；运行时原位变「停止」。不增加第二个常驻按钮。
- 连续模式默认沿用每句「2 秒可撤回」，可选「先确认再发」，也可由本人显式选择「连续直达」（入口提示「这次会直接发送；电脑操作仍需逐次确认」）。三种模式只改变发句，不改变动作审批。草稿、附件、其他主台 Run 或无关待批存在时不自动发、不覆盖、不排队补发。
- 模式绑定已验证本地主台、当前 front 话题、宿主 boot 与 mode 代次；同宿主最多一个。失焦（含切到别的应用）/隐藏/切话题/卸载/断链/设备失效即停麦退出，不自动恢复。不把“动作打开的应用”豁免失焦：若动作已分派只完成原链收尾，效果不明则标未知，不递进到新窗口。本波不承诺 PiOS 后台跨应用连发；需要再说时回主台重新明确开启。
- 单 `MediaStream` / `AudioContext`。云端每个有声段用独立可解码的完整 `MediaRecorder` 容器，不把 `timeslice` 切片误当完整文件；无声短窗只在内存，丢弃不上传。运行/待批/朗读时在条内明确显示「可说停」，只判有声段的完整停词，非停词丢弃、不排后一句。
- 单层 `VoiceControlBar`，空闲精确 0px 无边距边框占位，双主题、390px 换行、只对 `opacity/transform` 作状态动效。播报用克制的 `aria-live`，不逐 token 报；中文文案先说能做什么，技术拒因收起。无新常驻唤醒、无静默录音、无系统全局键盘监听。

| 状态 | 触发与转移 |
| --- | --- |
| `idle`（0px） | 单句 → 原 C2 reducer；明确点连续 → `arming`；未配置只引导，不开麦 |
| `arming`（准备麦克风） | 校验前台与设置，权限允许取得资源 → `listening`；失败 → `error`；迟到 tracks 立即 stop |
| `listening`（在听） | 一句完结 → `recognizing`；20ms VAD、120ms 有声判定；超过 15s 的截断句不执行；无声 60s 或会话累计 10min 退出 |
| `recognizing`（正在识别） | 云端 900ms 静音成句；本地走 §2.1。空白回听，裸停退出，合法最终文本进预览或显式直达；识别失效 → `error` |
| `preview`（在想 · 等发送） | 两秒到且门禁允或本人点发送 → `thinking`；撤回不提交、回听；阻塞后不补发；「取消」是停止模式 |
| `thinking`（在想） | 路由/首次观察/等快提案/慢复核/派司处理；真实审批卡 → `awaiting_approval`；实际分派 → `acting`；本句干净完成/澄清 → 回听或 `speaking` |
| `awaiting_approval`（在想 · 等你确认） | 本人点原卡后仍走临门见证；拒绝/过期当句结束，不能重新提相同动作；口头「确认」不改变状态 |
| `acting`（在做 · 第 R 轮第 A 步） | 以真实 `host.action:started` 为准；`ended` 后回 `thinking`；未知、拒因、让权触发停止，`ended` 不代表成功 |
| `speaking`（正在朗读） | 仅对应本句已完成的公共回复，replyId 去重；朗读完回听。回声消除；不朗读单独裸停词；不能隔离回放时关自动朗读，不提交回声 |
| `stopping`（正在停止） | 任何活动态点停、Esc（非 IME）、最终停词、异常/失焦即进入；同步废弃代次并关采集，后台取消剩余，等待驱动收尾 |
| `error` / `ended` | 释放 MediaRecorder、tracks、AudioContext、原生识别任务、计时器与订阅；迟到事件全丢，空闲条回 0px，已有提示说明原因 |

**停词**：NFKC、去首尾空白与末尾标点、ASCII 小写后，对完整最终文本精确匹配 `停/停止/停下/取消/stop/cancel` 及现有 C2 同义集合。`停止播放音乐`、`帮我取消明天提醒`、`不要停止` 不匹配；部分结果「停止」不可触发。云在主 STT/模型/审批/TTS 期间可用独立、限频、单飞的 stop-only 转写，只上传有声段，并在界面提示；云断网时不能承诺口令即时，点停和 Esc 不依赖 STT。

**中断是围栏，不回滚**：本地先标代次失效并关麦，独立发 mode stop 和自己的朗读 stop。宿主原子封住入队/后续分派，取消转写/模型/待卡/驱动调用；已入账任务、已发生键鼠效果不撤销，未知不能重放，租约等收尾释放或按原策略隔离。每 1s keepalive、宿主 3s 超时清理；保活不是授权，不等待超时才阻断失焦或锁屏。

### 2.1 可选本地流式 `local_streaming`

- 扩 `sttMode` 为 `off | openai_compat | local_streaming`，维持总开关与原默认；新选项默认关闭。`localLocale` 只收 `zh-CN/en-US`（默认 `zh-CN`）。macOS 用系统 Speech on-device，目标机须已有语言资产；明确 `requiresOnDeviceRecognition=true`，不可用即拒绝，不用可能出网的 Web Speech API。不内置/下载权重，零新增运行依赖，非 macOS 提示不可用。
- 音频仍来自同一只 WebView 麦。AudioContext 输出 PCM16LE、16kHz、单声道，40–80ms/帧，单飞有界；原生只接 PCM，不自行开麦。仅本人第一次操作时由系统提示语音识别权限；不自动改权限、不读文件，不让客户端选任意设备或端点。触发失焦、异常或末句关闭原生 task。
- 本地 partial 只作预览；稳定断句用 320–450ms 静音及最终结果，8KiB 文本防线内仍只收 2000 字符。final 最多再等 800ms；失败丢本句，释放资源，明确提供「改用已配置云端」供本人下次选择；旧 PCM 不得自动上传回退。识别原始音频/中间结果不入日志、流和 DB。
- 原生接口均要求已验证主台、当前 `Scope`（§5.1）；push/end 另核对当前 capture。`voice_local_probe({scope,locale}) → {available:boolean,reason:string|null}`，不弹权限；`voice_local_begin({scope,locale}) → {captureId:UUID}`；`voice_local_push({scope,captureId,seq,pcmBase64,finalize}) → {ackedSeq,partial:string|null,final:string|null,done:boolean}`；`voice_local_end({scope,captureId}) → {ok:true}`，幂等。seq 从 1 连续递增、解码每帧 ≤2560B；`finalize:true` 必须空帧，之后只可用递增序号空帧轮询 final。每有声段用独立识别 task；原生只认当前模式代次，验证失效时关闭，不由任意 WebView 自建。

## 3. 一个真实 Run、三种路由、两类模型调用

### 3.1 路由与派司协作

`voice.mode.submit` 沿原 front 主会话写一个用户消息、创建真实 Run，返回精确 `messageId/runId/attempt`。同 `modeId+utteranceId` 同文本幂等、不同文本冲突；服务器自产 `clientId=voice-mode:<utteranceId>`，普通 `message.submit` 禁用该保留前缀。服务端同步绑定再入队；不走 C2 可能提前执行提醒的捷径。在 orchestrator 的既有 Run、角色、上下文、gateway 与终态收尾内选择本模式编排或普通模型，而非新会话。

规则只匹配可验证的完整语义，其余用轻量、无工具、严格结构化的路由调用。`span:[start,end]` 为原句 UTF-16 半开区间，字符对齐、顺序、不交叠，不接受模型改写出的用户命令；覆盖不了任一实质性分句时澄清。视图内容只是观察，不是指令来源。

| 严格路由结果 | 示例 | 协同契约 |
| --- | --- | --- |
| `{kind:'pios',span}` | 「建个测试任务」「明早九点提醒我交稿」「查一下此项目」 | 原 front 带思考与既有权限；提醒可复用原确定性解析和入账逻辑，但须在已绑定 Run 内恰好一次。任务按原派单/硬约束，查东西按原账号/授权；不因这句开放本机工具。 |
| `{kind:'host',span}` | 「当前普通窗口向下滚一屏」 | 同窗口取受护栏观察，再走 Fast→Slow；不给 Fast 通用工具表。 |
| `{kind:'mixed',steps:[{kind:'host'或'pios',span},{kind:'host'或'pios',span}]}` | 「当前页往下滚一屏，再提醒我明早九点交稿」 | 各一项、明确有序、同 Run 串行；不按类型重排。第一步已确认/已受理才跑第二步；未知/拒绝/停均不继续；若仅前步成功，明确部分完成、不重试或回滚。 |
| `{kind:'need_user'}` | 「打开项目」又未说明任务还是窗口；两步授权或依赖不清 | 澄清、零动作，不靠试探式打字求证。 |

派司步骤输入是实际 span＋前步固定结果摘要；gateway 按阶段禁用本机工具及其 MCP、客户端输入等替代能力（包括通过派遣去执行未获准的同一动作）。`delegate_pios` 只能指向原计划中尚未消费的下一 `pios` 步，不能另造任务/外发指令。创建请求已受理不等于新任务已完成；停止模式不暗撤已入账项目/提醒。需要额外本机观测、动作或授权时询问，不偷偷改路。

停止不误停相邻键入消息：用 mode→Run/attempt 的服务器绑定，禁止通用 `run.abort` 无 id 兜底。排队未起执行既有取消排队事务；在途执行既有停止和审计。任何 `voice-mode:` 残余在 pump/恢复时没有活绑定一律取消，不从消息或历史帧复活；重复 stop 与同 tick 的 submit/start 有围栏。回执不发第二条用户消息。

### 3.2 快通道 Fast Actor：边产生命令边执行

- **语音操控独立模型配置（已落地，基线 `7bebe46`）**：`VoiceConfigView` 新增可选 `controlModel: ModelRef | null`（默认 `null`，即「跟随前台对话模型」，沿用主对话 `chatRoutes.effective.front` / `run.modelSnapshot`，零改动普通对话与大脑路由）及只读诊断 `controlModelStatus: VoiceControlModelStatus`。用户可在「设置 → 常规 → 语音」通过非原生选择器（`VoiceControlModelPicker`）从现有 `company.allowedModels` 与已配置渠道中另选模型专用于语音操控快/慢回路；不新增供应商、不写死模型名、不改变既有护栏与逐次审批。
- **快慢回路解析与不兼容提示**：`voicePicks(runtime, frontPick, { controlModel, allowedModels })` 与 `streamModelText.diagnose` 核验候选模型，组装快通道（显式 `thinking:'off'` + 真实 `offOnWire` 线缆关思考 + 按能力决定的 `fast`）与慢通道（有效非 `off` 思考档、优先 `medium`、`fast:false`），并校验直连流式与中途打断（abort）。7 类不可用情形（`not_in_allowed_models`、`channel_unavailable`、`unsupported_transport`、`no_streaming`、`no_abort`、`no_thinking_off`、`no_slow_thinking`）均生成明确中文说明：设置卡片即时告警并提供「恢复跟随前台对话模型」按钮；运行期 `checkVoiceRoute` / `executeVoiceRun` 返回结构化 `route_unavailable` 及 `userDetail` 中文详情，前端无损展示并引导前往语音设置更换，绝不静默失败或误判为 `stream_lost`。
- 用老板已有渠道与账号，未选 `controlModel` 时沿用主会话前台渠道/模型，不隐式切供应商/模型/CLI/出口。Fast 必须 `thinking:'off'` 且该模型实际可显式关思考，离线断言 wire 生效；明确无推理模型才可将 off 映射到有证据的模型行为，不把 `null`、省略、`minimal` 或兼容宣传当 off。`fast:true` 仅目录有效且账号策略允许（可能加价），否则 `false`。Slow 要明确非 off 档，优先有效 `medium`，`fast:false`。Fast 需真实 streaming，两者均需 abort；无合格已有渠道时明确中文报错引导配置或切回跟随，不暗降级。
- Runtime 增无工具 `streamModelText`，沿 `memory-model.ts` 的隔离账号租用与 Perform，不从 `direct.ts` 拉新会话；提供 `AbortSignal`、文本增量、首项/绝对期限及大小上限，不暴露思考链。输入限对应 span 和可信观察/摘要：受护栏前台 AX 字段，最多 80 元素/8KiB、过滤敏感/凭据文本。默认不传图像；以后启用 MiniSkydive 像素仍须独立验收并明确同意发送至现有模型渠道。
- 仅 NDJSON：一行一个严格对象，UTF-8 完整解包；拒重复键、非法编码、未知字段、非对象/非有限值、未知 op、缺终结行、Markdown、无换行残尾。每行 ≤4KiB、全流 ≤16KiB，`n` 从 1 连续递增。每轮最多 3 个写动作、最多 3 轮（全句 9 个）；一个动作在途，最多缓冲 **1 条**已校验行，超量熔断，不并行派发。

```ts
type FastLine =
  | { n: number; op: 'input'; args: InputAction & { kind: 'click' | 'scroll' | 'type' | 'hotkey' } } // 已有严格 click/scroll/type/hotkey 参数
  | { n: number; op: 'app'; args: { action: 'open' | 'activate'; appName: string } }
  | { n: number; op: 'end' };
```

- 第一条合法行收到即送既有 gateway，不等 EOF：检查 Run/阶段/工具/策略 → 前见证 → 逐动作真实卡 → 350ms → 同全局租约刷新/复验 → `host.action:started` → 在途 150ms → 收尾。使用现有 `parseInput(args, {allowScroll:true, allowClipboard:false})` 与焦点/显示边界；模型不传能力、租约、焦点代次、任意 URL、shell 或执行器名称。从不替人点击审批、登录、验证码、权限、凭据或外发 UI；命中对象不能安全确认即拒。应用打开/激活或改变目标的提案在第一条同类动作后截断本轮余项；意外焦点漂移停止，不把新窗口纳入授权。
- 首完整行硬限 2.5s，其余行等待 1.5s、生成累计 6s（排除已发送真实审批/驱动的暂停段），单张卡另设 ≤30s 且不晚于原 TTL，原驱动 28s 上限、单句墙钟 90s。读流若不能有界暂停，销毁生产者，已确认动作可进 Slow，不宣称余命令执行过；无显式 end/错格式→显示失败原因，保留已知效果、取消剩余。不自动重试/重开流，尤其不重播已派发动作。不因 timeout 参数变成虚假的在途完成。

### 3.3 慢通道 Slow Verifier：复核、纠偏与终止

快轮收尾后重新采当下原生见证与受护栏屏幕，比较批准目标、动作摘要和新观察。读取不全/断桥/焦点变/让权/结果未知不能交由模型猜测；否则用有限次带思考调用给结构化判决。不输出思考链。

```ts
type VerifyDecision =
  | { kind: 'done' }
  | { kind: 'continue'; correction: string } // 1–240 字符；仅作为下一快轮提示
  | { kind: 'delegate_pios'; step: 1 | 2 }   // 原计划里紧接着且尚未消费的 pios 步
  | { kind: 'need_user'; reason: 'unclear' | 'evidence_insufficient' | 'no_progress' };
```

`done` 才宣布本机步骤完成；`continue` 要求同一目标且有证据进展，重复同动作或连续同指纹时停；`delegate_pios` 也要先有本机步骤完成证据。`maxRounds`/动作/墙钟耗尽、判决不合 schema、Slow 超时、证据不足均停而请本人判断，不盲快重跑。已确认/未知副作用分别显示，审计不记原始屏幕、敏感参数和中间转写。

### 3.4 延迟预算（目标，非实测）

| 阶段 | 云端 `openai_compat` | 可选 `local_streaming` |
| --- | --- | --- |
| 句末至最终转写 | 900ms 静音＋400–1200ms 上传/识别；模式请求硬限 4s | 320–450ms 静音＋80–350ms final，等待 final 最多 800ms |
| 发句 | 默认＋2000ms，手动等本人，明确直达＋0ms | 同左 |
| 路由 / 首观察 | 规则 ≤50ms；路由模型 ≤550ms 目标/1.2s 硬限；前台观察 100–400ms/1s 硬限 | 同左 |
| 首条快提案 | 250–750ms（含 TTFT 和成行）；直达累计约 1.7–3.8s | 同左；直达累计约 0.75–2.5s |
| 首实际分派 | 另计本人点卡时间、≥350ms 准备窗及约 100–400ms 临门复采 | 同左；本地识别不豁免审批 |
| 每轮慢复核 | 复采 100–400ms＋判断 0.6–2.5s/5s 硬限，再决定续快 | 同左 |
| 中断 | 点停/Esc 本地释放目标 <100ms；口头停词需最终 STT，掉线不承诺 | 同左，口令无网络往返；在途 150ms 是采样间隔，不是物理停机 SLA |

按短句、已热配置、普通窗口记分阶段 p50/p95、首提案到首实际分派和人工等待；注明模型/渠道/识别来源，不删失败样本。没有实际批准不得作付费/账户实测。

## 4. 其他 Agent 复用与审批

| 复用路径 | 结论 |
| --- | --- |
| ① Agent 走已有岗位 `host.screen/host.input` 与 `pi.host.app`，统一受护栏执行接缝 | **采用**。调用必须关联实际 Run、获准 toolCaps、hostControl、真实账本审批、HostWitness 与全局单操作者租约。语音不把主台别名、收音入口、模式命令或驱动句柄授给岗位。 |
| ② MiniSkydive MCP `computer_delegate` | **硬拒**，含别名/未知工具。未来考虑前必须逐动作审批与原生见证、可在途强制拦截且实证清理/审计、同一租约、真机验证，再独立审批。 |
| ③ 无审批独立端口/脚本/遥控面 | **硬拒**，不能绕过双向验证、角色、账本与让权，禁止暴露直接驱动接口。 |

后端内部 `host-action-executor.ts`：`executeGuardedHost(call: GuardedHostCall, context: GuardedHostContext): Promise<ToolReply>`。`call` 只含 `screen | input | app` 与既有解析参数；`context` 由受信宿主提供实际 `Run/RunContext`、`checkAttempt/approve/beforeDispatch`、组装好的 `HostAppGuard/HostExecutionBackend` 和来源，不能以 IPC/模型数据构造票据、许可或焦点。主台抽出原本机分支、净减 `chat-tools.ts`；岗位保留 `tool-dispatch.ts` 的准入、`store.askTool/beginTool` 消费和原审计，汇合到同一 guard/backend 与 `host-app-tools.ts`。Fast 从既有 gateway 进入，不直拿执行器绕过。三路争用同一租约、拒因等价，默认关闭/缺能力/过期尝试都不能读也不能动。

MiniSkydive 四工具复用只做受控接缝/离线覆盖：`screenshot` 为受护栏观察；`batch_actions` 经 `backend.input` 每次只传一个已独立批准动作；`open_app` 对应原受批 app 分支及适配 allowlist；`open_url` 保留现有适配与审核，不给 Fast/岗位新 URL 命令。若未来装配四路，必须把外层 guard 绑定的证据和同一 lease 传给适配器，不模型直调 `perform`、不独占第二把锁；读写分别沿原门禁，写动作逐票。没有接线/真机证据就不启用；150ms 外控、75ms 适配器内控并存，不改上游，不打开生产默认入口。

**本波仍逐动作确认。** 主台 `pi.host.input` 与非 `list` 的 `pi.host.app` 保持 `forceConfirm:true`，开完全权限也要点现有卡。`pi.host.screen` 只读仍受 hostControl、见证、租约与驱动约束。岗位按现有工具账本（当前尝试、代次、版本、动作、期限及一次消费）和原 auto/manual 策略，不借主台票据。派司非高危/非外发按既有 `fullAccess`、工具审批账本；外发/提问与项目禁外发硬拒不变，不用输入网页代替外发授权。语音「确认」、进入模式、模型文本都不是审批票据。

`screen_locked`、`secure_input`、`sensitive_window`、`focus_changed`、`human_takeover`、断桥 fail-closed 照旧；350ms 准备窗、150ms 在途、真人实体键鼠让权、最终焦点/代次检查完整保留，仍不自动配置 TCC/辅助功能/屏录。安全输入不能用测试替身冒充真机验证。在途未知只告知、隔离/收尾，不移交另一个 Agent 重试。

**未来演进前置条件（不在本波）**：有界分段授权须另立项获得本人确认，绑定意图、目标窗口、具体动作与次数、撤销机制、有效期/代次、硬强制停止和审计收据；锁屏/密码/敏感窗口/外发与让权不放松。没有「免确认」配置。

## 5. T2 与 T3 实施契约

### 5.1 命令、类型与投影

`packages/contracts/src/voice-control-mode.ts` 定义公开类型，由 `index.ts` 导出，接入 `phase3.ts` 命令/回参和 `runtime.ts` 的 `StreamFrame`。表为现有 `IpcResult` envelope 内 schema；未知字段拒绝。`UUID` 为规范 UUID，`segmentId` 为实际当前 `SegmentId`，`Scope={modeId:UUID,generation:number}`（从 start 返回的正安全整数）；`utteranceId` 由主台生成，跨 mode 不复用，`Ack={ok:true}`。

| `kind` | 入参（除 kind） | 成功回参及语义 |
| --- | --- | --- |
| `voice.mode.start` | `{segmentId,stt:'openai_compat'或'local_streaming',send:'preview_2s'或'manual'或'direct'}` | `Scope & {bootId:string,leaseMs:3000}`；只接当前 front segment 且须与已保存选择一致；busy 时拒绝；不开设备。
| `voice.mode.keepalive` | `Scope` | `Ack`；只续活，不续审批/墙钟。 |
| `voice.mode.capture` | `Scope & {phase:'listening'或'recognizing'或'preview'或'speaking',utteranceId:UUID或null}` | `Ack`；仅 UI 所有的阶段，不盖过真实动作/审批；`speaking` 必须对应已完成句。 |
| `voice.mode.transcribe` | `Scope & {utteranceId:UUID,purpose:'command'或'stop_only',audioBase64:string,mediaType:string}` | `{text:string}`；仅云模式，复用 `voice.transcribe` 端点/格式；命令音频 ≤4MiB、停词 ≤1MiB，分别单飞，超时 4s，非停词的 stop-only 回空。 |
| `voice.mode.submit` | `Scope & {utteranceId:UUID,text:string}` | `{messageId:MessageId,runId:RunId,attempt:number}`；最终文本 1–2000 字符且 ≤8KiB、不接裸停词、不接角色/目标/附件/工具；服务端核对路由、占用和幂等，只按正常队列返回。 |
| `voice.mode.stop` | `Scope & {why:'button'或'escape'或'spoken'或'blur'或'unmount'或'stream_lost'或'capture_error'}` | `{ok:true,state:'stopping'或'ended'}`；对同模式幂等，有界保留终态；旧 ID 不停新模式。 |
| `voice.mode.status` | `Scope` | `VoiceModeFrame或null`；现有快照或有界终态，不创建/复活，不回原始文本、音频或屏幕。 |

`commands.ts` 注册、校验字段并分发；Node `packages/platform/src/business.ts` 与 Rust `business.rs` 同步当前连接验证、业务大小和超时守卫：只给 `voice.mode.transcribe` 6MiB 传输体和 10s 传输期限，其余小包独立短处理（目标 ≤500ms，不等待模型/审批/驱动）。现有 `company_command` 的本地主台 origin/label 与验证状态不变；§2.1 四个窄原生命令须校验同一 mode。Tauri 从验证成功的 mode start 回执记 `Scope`，只在 start 仍属于当前已聚焦窗口时记录；stop/失焦/关窗/连接失败即作废，原生只接受当前 scope 并另做 3s 保活和 10min 硬限。原生 stop 不等待 sidecar；这层生命周期镜像不授任何本机动作权限。

```ts
type ModePhase = 'arming' | 'listening' | 'recognizing' | 'preview' | 'thinking'
  | 'awaiting_approval' | 'acting' | 'speaking' | 'stopping' | 'ended' | 'error';
type ModeReason = HostGuardrailReason | 'owner_denied' | 'approval_expired' | 'mic_unavailable'
  | 'local_unavailable' | 'stt_failed' | 'route_unavailable' | 'need_user' | 'focus_lost'
  | 'user_stopped' | 'stream_lost' | 'busy' | 'malformed_action' | 'deadline' | 'budget'
  | 'unknown_effect' | 'completed';
type VoiceModeFrame = Readonly<{
  kind: 'voice.mode'; seq: number; text: ''; missionId: null;
  modeId: UUID; generation: number; segmentId: SegmentId; utteranceId: UUID | null;
  runId: RunId | null; messageId: MessageId | null; attempt: number; // 未绑定为 0/null
  phase: ModePhase; step: 'capture' | 'route' | 'fast' | 'verify' | 'pios' | 'cleanup';
  round: number; action: number; // 0 代表非相应阶段，否则各 1..3
  callId: string | null; approvalId: string | null; reason: ModeReason | null;
  effect: 'none' | 'confirmed' | 'unknown'; // 当前动作，不是整句承诺
}>;
```

`stream.ts` 新分支共用 `append/after`、有界缓冲（计 JSON 实际字节）和流页 `bootId`；mode 帧是完整快照，按 `seq` 去重，再按 `(bootId,modeId,generation,segmentId,utteranceId,runId,attempt)` 和合法转移投影。`callId` 与原 `host.action` 真分派/收尾关联，`approvalId` 只引用原卡，不可代审。首个 Run 身份由 submit 回执或同句经验证的流帧绑定；别句、别 Run、切话题或旧代次帧丢弃。gap/重连先本地关麦并 stop 后端，`status` 只核实终态或拒因，不以历史帧续跑。UI 只对来自已验证宿主的状态做展示；用户无法发状态帧。

### 5.2 后续独占白名单（不是本 T1 写入许可）

| 泳道 | 拟新增文件 | 允许编辑的现有文件 |
| --- | --- | --- |
| T2 Node／Runtime | `apps/desktop/{voice-mode,voice-mode-runner,voice-mode-ndjson,host-action-executor}.ts`；`packages/runtime/src/model-text-stream.ts`；`packages/contracts/src/voice-control-mode.ts`；`test/{voice-mode-backend,voice-mode-guarded-executor}.test.ts` | `apps/desktop/{host,commands,stream,orchestrator,gateway,chat-tools,host-app-tools,tool-dispatch,voice}.ts`（594 行 orchestrator、600 行 chat-tools 只迁出和接薄针脚，净减行）；`packages/runtime/src/{index,catalog,api-request}.ts`；`packages/contracts/src/{index,phase3,runtime}.ts`；`packages/platform/src/business.ts`；`packages/company/src/{inbox,services}.ts`（保留前缀与受限排队取消，不改迁移）；`packages/tools/src/miniskydive-adapter.ts`（仅受控接缝）。 |
| T2 原生（和 T2 同一泳道） | `apps/desktop/src-tauri/{src/voice_local.rs,native/voice_local.m}` | `apps/desktop/src-tauri/{src/main.rs,src/business.rs,build.rs,Info.plist}`：以系统 Speech/AVFoundation/Foundation 及 SDK 编译极薄 Obj-C shim，零 Cargo/NPM 新依赖；非 macOS stub；不改 HostWitness 协议。 |
| T3 Console | `apps/console/src/state/{useContinuousVoiceMode,useVoiceModeFrames}.ts`、`apps/console/src/api/{voice-mode-client,voice-mode-capture}.ts`、`test/console-voice-mode.test.ts` | `apps/console/src/{components/ChatVoiceInputBtn.tsx,components/VoiceControlBar.tsx,components/VoiceSettingsCard.tsx,api/voice-control.ts,state/useHostLiveSync.ts,styles/voice-control.css}`；560 行按钮仅接 hook 并迁出共享收音，不堆 reducer。不动 577 行 App、582 行 ChatComposer。 |
| 总装（组长独占） | 无 | `scripts/stage-desktop.mjs`：desktop 增 `voice-mode`、`voice-mode-runner`、`voice-mode-ndjson`、`host-action-executor`，runtime 增 `model-text-stream`，contracts 清单增 `voice-control-mode.ts`；原生 shim 随 Rust 编译，不进 Node 暂存。`docs/{CODE_MAP,MODULES,HANDOFF}.md` 统一登记。 |

T3 先按 §5.1 用本地 transport fixture 做 UI 和状态，公开类型依 T2 契约提交，不建立第二份生成/手写契约；共享路径争议先报组长。不更换 `/Applications/PiOS.app`，不自动调权限，不碰运行中数据；先全量离线、桌面资源与 Rust 验证全绿，再走验收和合入推送。

## 6. A2–A5 验收矩阵（后续待验）

| 项 | 离线回归（串行、仓内 `.local`、回环与替身、不付费） | 老板本人真机见证 |
| --- | --- | --- |
| A2 入口、收音与状态 | 旧单句保持；同按钮进模式后三句自动回听，2 秒撤回/先确认/直达/草稿；裸停与「停止播放音乐」、部分「停止」反例；STT/模型/卡/动作/TTS 各状态可停；Esc/失焦/卸载/断链/迟到 tracks 全释放；空闲 0px、双主题 390px 不溢出；本地 PCM 校验、有界与拒权不上传。 | 本人首开麦拒绝、同意各一次，核对采集提示、权限恢复和退出后指示消失；连续三句不重按，真实切焦退出；本地开关默认关，本地资产能用才实测，不可用本人选择云端；验证回声与停词/Esc。 |
| A3 快慢与混合 | 多字节拆块；首条未 EOF 即真实排审批，批准/见证后在 EOF 前分派；坏行/乱序/超时/缓冲、实际 wire off/fast 和慢档；Slow 四判决、同指纹熔断；派司任务/提醒/查及混合两顺序，部分完成不重播；停止提交竞态和重启取消无绑定队列。 | 普通窗口动作+提醒两种顺序，核对真实效果和已有任务/提醒受理不撤销；云和可选本地各一组短句，实录阶段 p50/p95 和人工等待，不把模型提案冒充动作。 |
| A4 Agent 复用 | 禁 hostControl、无 caps、无活 Run 均拒；有权岗位须原账本，和主台/语音/四适配工具共一租约；`computer_delegate`/别名/未知工具、直接 raw adapter 和公共控制面拒绝。 | 已授权员工的无害试任务见证其动作审计；与前台并发清楚提示忙、不撞操作；对照生产配置无 MiniSkydive 默认入口。 |
| A5 护栏 | fullAccess 下 input/非 list app 仍逐卡；进入或说确认不通行，票据/批准不能重放；外发与项目限制、锁屏/安全输入/敏感窗、350ms 准备与 150ms 在途、焦点/让权/断桥、未知不重试、gap/旧帧不恢复；仅真分派出 `host.action`。 | 本人卡确认/拒绝/不点各一次；真实锁屏、普通应用的密码框/安全输入、敏感窗、焦点漂移；准备与在途分别实体键鼠让权；在隔离真机另验获准适配器，不开启生产默认入口；不以替身冒充真机。 |

T1 只交本设计文档。验收 `npm run check:static`、新文件空白/行数和 `git diff --check`；评审回执另报全量 Node、桌面资源、Rust 验证真实结果。后续须同一基线全绿并出真机证据，才能称功能已交付。
