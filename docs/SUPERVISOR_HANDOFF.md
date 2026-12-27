# PiOS（派司）· 研发总管交接清单（给派司与维护小组）

交接日期：2026-12-25｜代码仓：`<REPO_ROOT>`（`main`）｜装机路径：`/Applications/PiOS.app`

本文档用于把此前研发阶段沉淀的产品定案、老板偏好、架构红线、实操避坑与当前待办完整移交给 PiOS 团队（派司 / 总控大脑 / PiOS 专属研发维护小组），接手后结合 `AGENTS.md`、`docs/HANDOFF.md`、`docs/MODULES.md`、`docs/ROADMAP.md` 即可直接开工。

---

## 一、项目现状速览

- **接手速览**：在记忆安全过滤两级分层（`a9da902`）、完整 Hindsight 1.3.0 / 可逆记忆清理 / 派司自管完全权限（`487d9d0`）、仿 DSH 高命中提示缓存（`c0d5978`）、双行工作台标签栏（`ee58f99`）与第一/二波大升级基础上，`main` 现已完成**已归档小组移出左侧栏改入设置 + 超 60 天自动清理（前端 `a5d437e8` + 后端 `5da6937b`，SQLite 增量迁移 `v13`、零新依赖）**：左侧栏彻底移除「已归档小组」折叠区与冗余隐藏补丁，在「设置 › 记忆与数据」（严守 6 个一级入口）提供单层清透的已归档小组管理卡与历史查阅入口；新增不可变 `department_purges` 清理墓碑与 IPC 后非阻塞分段定时观察器，满 60 天保留、超 60 天（`+1ms`）幂等自动清理并保全活跃/常设组、历史引用与记忆墓碑。
- **装机与待换装离线包状态**：已产出可换装离线包 `apps/desktop/src-tauri/target/release/bundle/macos/PiOS.app`（`130.78 MiB`，`Contents/MacOS/pios-desktop` SHA-256 `6f8ac5871f17b6909419b3894a1f5d0711400281efd89cbc1da55511b9d6d2ae`，运行资源 0 符号链接，9 个新增/更新核心后端脚本 SHA-256 与主仓一致）；严格遵循红线未在运行中自行退出或替换 `/Applications/PiOS.app`，待宿主机外部环境换装验活。
- **已落地核心能力**：
  1. 官方无改版 Pi SDK 1.10.0 执行底座（统一收口于 `packages/pi-adapter/`）、SQLite `v13` 不可变账本（含 v10 组长直聊派本组专员、v11 `department_memories`、v12 受控取消恢复、v13 `department_purges` 已归档超 60 天清理墓碑）、双向 HMAC 验签与物理隔离数据根。
  2. 多小组协同闭环：前台仅查组/交办熟活、总控大脑接管立项与顶层终审、原子化立项与目录绑定、组长直聊派本组专员、worktree 依赖复用与未合入禁上报/结项、过期异常/审批卡片自动退场与主对话永久交付卡。
  3. 长任务耐力、容错红线与外壳自恢复：解除不合理硬杀、超长输出续写、反重力三坑与文本态 429/限额/资格横幅拦截切号、并发轻量额度刷新；**严格禁止系统或模型私自换模型**（L0 渠道瞬时故障阶梯退避重试、CLI 多账号同渠道同模型自动切健康账号、同原因技术故障原地合并且不误报「需老板拍板」，仅全渠道耗尽或硬阻塞升级老板）；无未知外部副作用活跃项目重启自动续跑；Rust 侧车崩溃自动拉起与脱敏错误日志落盘。
  4. 真长期记忆、浏览器重构与全角色工具统一：专属小组跨任务记忆继承与跨组严隔离、对话与结项自动沉淀、项目任务自动召回、前台↔大脑同话题摘要互通、后台轻任务 2400 字预览与防循环回醒；内置浏览器完全权限畅通浏览、精准防导航栏「登录/Sign in」误冻、保留可读路径与普通数字（真实密码/验证码/登录页仍严接管）；全角色统一私有 MCP、目录技能与本机应用只读列表免审批。
  5. 全自动盯盘收官与 Orca 三栏工作台：Owner Git 分支差异/合并/安全回滚检视面板、专属小组记忆查看/撤销面板、真模型驱动复盘（离线优雅降级）、IPC 并发降载与单飞合并、断线/侧车重启全量重同步、跨话题全局进度板、主对话/直聊一键接管浏览器横幅、侧栏真全局搜索、改版跳转与定时提醒补齐。
- **聊天附件**：视频、图片及普通文件共享每条 50 个、单件 50 MB，入口见[模块地图](MODULES.md)。只处理副本，超量自动合包，超大尝试缩图、转码或 ZIP 压缩，失败提示大小、上限和可行操作。
- **本轮离线门禁**：Node **1020/1020**（150 个测试文件全覆盖，0 失败/取消/跳过）、Rust **52/52**、Clippy **0 警告**，主包 **481.55 kB**（gzip **150.65 kB**，0 chunk 告警，DIY 渲染器独立懒加载 `35.27 kB`），无头 Chrome 深/浅双主题与 390px 窄屏全绿，静态 **762 文件**（CSS 36）、隔离 **757 文件**，桌面暂存与离线包运行资源均为 **0 符号链接**。详情见第六节。

---

## 二、老板（用户）的明确偏好与协作铁律

1. **实事求是，绝不讨好附和**：
   - 必须严格基于真实代码与工程规律判断一件事能不能做、值不值得做。发现想法、假设或取舍存在错误、遗漏或风险，直接坦诚指出依据和后果，不迎合、不带着已知问题硬开工。
   - 跑过的检查才说通过；未实测的桌面人工交互、外部账号或未验证环节必须明确标注「未验证」。
2. **对老板用自然、有温度的大白话汇报**：
   - 先说结论，再补必要原因；汇报聚焦「做到哪了、接下来做什么、是否需要老板拍板」。
   - 回复正文避免堆砌工具名、函数名、字段名、内部 ID、代码片段或官话套话；需要做取舍时把推荐项放前面并讲清每个选项的后果。
3. **审查与自主换装纪律**：
   - 常规功能或修复逐段审查、全量离线门禁与无头浏览器浅/深色目检通过后，串行合入、逐条推送 `main`，离线打包并交接验活。**不得从正在运行的 PiOS 侧车内退出或替换自身**；需由宿主机外部环境执行换装，未核实前不记为已装机。
   - 涉及不可逆数据操作、新增外部支出、真实外发消息或修改隔离红线前，必须先向老板说明并确认。
4. **产品界面与交互定案**：
   - **极简克制、全屏零重复入口**：每个功能在屏幕上严格只出现一次，拒绝巨型弹窗、刺眼大按钮和视觉噪音；浅色与深色两套主题均须实际截图目检。
   - **设置页红线**：全屏左右两栏工作台，**严守 6 个一级分组**（常规 / 模型与连接 / 工具与电脑 / 技能与模板 / 记忆与数据 / 关于 PiOS），绝不做成居中窄弹窗；模型分流只保留「前台快模型 / 总控大脑强模型」两栏。
   - **只读透明，不阻断老板**：监管面板、成果展台、组织驾驶舱保持纯只读，**严禁添加「确认验收 / 打回」等阻断按钮**。
   - **完全权限红线（老板拍板方案 1）**：开启后允许读写本机项目与非受保护目录、复用 Git/SSH 登录态、操作浏览器/电脑，并允许**只读查看本机任意软件的目录、配置、工作区、会话记录与数据库**（查询其他软件活跃数据库须使用只读模式如 `sqlite3 -readonly`）；**四条底线永不松口**（对外发信/提问确认、锁屏与密码框保护、明文密钥与系统凭据读写双禁、PiOS 自身核心运行数据隔离与其他软件活跃数据库防写）。标准模式仍严格锁定当前工作区。

---

## 三、推荐组建的「PiOS 研发维护小组」方案

按老板确认的**「一个项目 = 一个专属小组 = 一个独立工作区」**原则，建议为 PiOS 自身维护建立独立常设小组，直接绑定 `<REPO_ROOT>` 为专属工作区（不与其他项目混用，防止记忆与上下文串台）。派司或总控大脑在正式建组前，先向老板展示 `pios-team-plan` 可编辑预配卡确认岗位与模型：

- **小组名称**：`PiOS 研发维护组`（常设小组，专属目录 `<REPO_ROOT>`）
- **职责分工（1 组长 + 2 专员）**：
  1. **组长 · PiOS 架构总管**（强推理模型，建议中高思考）：
     - 负责先读真代码与文档再定架构方案、接口契约与文件写入边界（同一文件同一时间只保留一位写入者）；
     - 负责派单拆解、用 `task.git_diff` 逐段代码审查、独立跑全量门禁与无头浏览器实机目检、同步维护 `docs/` 文档、执行 `task.git_merge`、推仓、离线打包与宿主机换装交接；
     - 坚持把关与验收职责，不代替专员下场写大段业务代码。
  2. **专员 · 后端与底层研发**（擅长 TypeScript / Node 24 / SQLite / Rust）：
     - 负责 `packages/*`、`apps/desktop/*.ts`、`apps/desktop/src-tauri/*`、`scripts/*` 及后端/IPC 自动化回归测试；
     - 严守零第三方运行期依赖、Pi SDK 仅限 `packages/pi-adapter/src/` 收口与 SQLite 增量迁移不可变规则。
  3. **专员 · 前端与交互体验研发**（擅长 React 19 / TypeScript / CSS 视觉打磨）：
     - 负责 `apps/console/*` 与 `test/console-*.test.ts`；
     - 严守原生桌面质感、浅/深双主题与窄屏兼容、零原生 `<select>`、零 `dangerouslySetInnerHTML`、零布局重排过渡（禁 `grid-template-rows`/`height` 动画）与主包 `< 500 kB`。

---

## 四、不可逾越的工程、安全与隔离红线

1. **上游零魔改与依赖冻结**：
   - 严禁修改或分叉 `node_modules/@earendil-works/*`；仅 `packages/pi-adapter/src/*.ts` 允许导入官方 Pi SDK；其余业务包严禁引入未登记的第三方运行期依赖；不擅自升级或改动依赖版本。
2. **物理隔离与测试边界**：
   - 严守 **PiOS 自身运行物理隔离**：PiOS 使用独立数据根、自有数据库/端口/账号与受管 CLI 登录态，**绝不修改、写改、重启或干扰宿主机上其他桌面助理应用的运行状态、活跃数据库、端口、容器或账号凭据**；用户开启「完全权限」后，仅允许按需**只读查看**其他软件的公开目录、工作区、配置、会话与只读查询数据库（严禁读写明文密钥/凭据与改写活跃数据库）。
   - 仓库内（含文档）严禁出现隔离签名表中的旧产品标识或禁用端口（`npm run check:isolation` 强制门禁）。
   - 自动化测试只允许使用局部隔离临时目录与本地回环替身，绝不读写用户真实数据目录或消耗真实付费模型额度。
3. **代码质量与体量硬标准**：
   - 全部受检文件（含文档）严格 `≤ 600` 行，大文件只许拆短不许继续膨胀；零行尾空白；零显式 `any`；零外部 CDN；新实现替换旧逻辑时顺手清理死代码和废弃样式，拒绝补丁叠补丁。
   - SQLite `v1–v11` 迁移历史与校验和永久只读，新增表结构只能向后追加新版本并补迁移回归。
   - 严禁系统或模型私自换模型：上游 5xx/429/闪断只允许阶梯重试与 CLI 同渠道同模型健康切号，API 耗尽回主对话提醒用户；换模仅允许老板显式触发。
4. **明确永久取消或暂缓项（严禁私自恢复）**：
   - **永久取消**：预算 / 配额 / 花销硬锁控制模块；网页逆向模型接入。
   - **严禁事项**：不允许任何自我诊断/演化机制自动改代码。
   - **当前暂缓**：暂不重建云端助理电脑容器镜像；暂不做裸终端标签、Diff 行内批注、手机伴侣、远程 SSH、Apple 签名公证与飞书/Telegram 外网实发。

---

## 五、实操避坑清单（前任踩过的真坑）

1. **必须显式指定 Node 24 与本仓离线工具链**：
   - 本机默认 `node` 可能是 Node 25，会导致版本检查失败；执行命令前务必把 `/opt/homebrew/opt/node@24/bin` 置于 `PATH` 最前。
   - 离线 Rust 与 Tauri CLI 均已内置于仓内：`CARGO_HOME="<REPO_ROOT>/.local/rust/cargo"`、`RUSTUP_HOME="<REPO_ROOT>/.local/rust/rustup"`、Tauri CLI 路径 `<REPO_ROOT>/.local/tauri-cli/node_modules/.bin/tauri`。
2. **打包与包体完整性校验路径**：
   - 侧车在 `.app` 内的真实路径为 `Contents/Resources/runtime/apps/desktop/sidecar.ts`（不是 `runtime/sidecar.ts`）。
   - 每次打包必须确认 `Contents/Resources/runtime` 下**符号链接数为 0**，并比对 `Contents/MacOS/pios-desktop` 的 SHA-256。
3. **命令行重开 `/Applications/PiOS.app` 的环境陷阱**：
   - 绝不能从带有受保护路径 `HOME` 的沙箱子进程直接继承环境启动 `PiOS.app`，否则会触发双产品隔离守卫导致侧车拒启并显示「未能确认服务身份」。
   - 重开时务必使用干净的用户环境（`env -i HOME="$HOME" USER="$USER" LOGNAME="$USER" SHELL="/bin/zsh" PATH="/usr/bin:/bin:/usr/sbin:/sbin" TMPDIR="$(getconf DARWIN_USER_TEMP_DIR)" /usr/bin/open -a /Applications/PiOS.app`），启动后等 2 秒复核 `pios-desktop` 与 `sidecar.ts` 同时存活、`writer.lock` 被侧车持有、SQLite `PRAGMA quick_check` 返回 `ok`。
4. **macOS WKWebView 两项前端特坑**：
   - 中文输入法回车防误发统一复用 `apps/console/src/utils/ime.ts`（`isImeEvent`）。
   - 在 `tauri:` 协议下异步 `navigator.clipboard.writeText` 容易丢失用户手势；剪贴板复制须保持 `apps/console/src/api/context-menu.ts` 中非 HTTPS 优先同步 `execCommand("copy")` 并恢复焦点的实现，且仅在复制返回 `true` 时切为「已复制」。
5. **无头浏览器视觉巡检方式**：
   - 生产构建刻意禁止 `?demo=1`。巡检前端改动时，在 `apps/console` 起临时 Vite 开发服务访问 `?demo=1`，使用本机 Chromium Headless Shell 跑浅/深双主题截图并肉眼看图核验（确认 0 控制台报错、0 页面异常、0 横向溢出），结束后清理临时用户目录。
6. **提交前清理**：
   - 勿将仓内可能存在的未跟踪 `artifacts/` 或临时文件加入提交；提交前必跑 `git status -sb` 与 `git diff --check`。

---

## 六、现成待办清单（接手后可直接评估推进）

### 已完成归档（P0）

此前第 1–5 项按下列顺序串行合入 `main`，每次合入即推送 `origin/main`。各项数据对应当波代码；未回退 `225b694` 的额度探测、文本态 429 切号、自愈分流与过期红标清理。旧项目保持暂停，不另行启动。

1. **「设置 › 模型与连接 › 账号与额度」方案 A**（`ef417b2` → 合入 `4a4477f` → 交接 `93d94a8`）：`SettingsModelsPanel` 的 `accounts` 页用 `<UnifiedAccountQuotaList scope="api-only" />`，顶部仅保留「全部实测刷新」与 API 渠道余额摘要，无 API 也可刷新。Antigravity、Codex、Claude Code、OpenCode 等官方订阅账号只在下方 `CliToolsSection` / `CliToolCard` 显示一次。已配置渠道优先，账号按 `priority` 排序，登录/退出、额度条、冷却/耗尽提示与「设为当前使用」在同一卡片，切号首屏可见。浅/深主题及窄屏无头 Chrome DOM 断言 7 个账号逐一计数均 `=== 1`，0 控制台报错、0 横向溢出；主包 `498.80 kB`，设置页懒加载块 `201.05 kB`，离线测试 `874/874`、Rust `50/50`。
2. **分支 1/4：`3aa96199` 前台 `unknown_channel`**（后端 `6014676` + 前端 `db61f15` 互补重放至 `a988430` → 合入 `d245bb8` → 交接 `92c68db`）：`runtimeToolFeedback` 将可恢复的工具与渠道引用报错转为结构化反馈，不中断对话；路由入场失败分类提示，前端过滤裸内部英文码，保留 `225b694` 的 `probeTimeouts` 与 `occurrences` 累计次数。离线测试 `883/883`、Rust `50/50`、Clippy 0 警告，主包 `499.06 kB`。
3. **分支 2/4：`dd075a8d` 独立「待你确认」老板清单**（`8348f03` 零冲突重放至 `60578ab` → 合入 `167780f` → 交接 `02e5265`）：左栏独立 `pending` 视图汇聚 5 类待办，支持激活反馈、空态与返回现场，复用异常净化和中文提示。`App.tsx` 移除 `pending-inbox-format.ts` 静态导入并懒加载 `OrcaTopBar` / `StartupGate`，主包由 `499.06 kB` 降至 `490.18 kB`（减少 `8.88 kB`）。离线测试 `889/889`、Rust `50/50`、Clippy 0 警告，8 组浅/深/宽/窄无头 Chrome 实测通过。
4. **分支 3/4：`c3df1d91` 界面降噪前置**（`2855250` 增量重放至 `bbba3d3` → 合入 `759d3cf` → 交接 `2bd1bda`）：跳过旧 `self-heal-format.ts`，保留 `225b694` 的 `escalateTo` 分流、6 种结算事件与 `hasAuthoritativeOwnerCount` 权威判零。新增 `owner-summary.ts`；`supervision-format.ts`、`host-projection-chat.ts` 接入 `isActiveSupervisionIncident` 过滤项目/任务终态过期工单，保留未核实的 `unknown_effects`、累计次数和裸码过滤。离线测试 `893/893`、Rust `50/50`、Clippy 0 警告，主包 `490.40 kB`。
5. **分支 4/4：`6e4c04cd` 工具调用与同类执行步骤默认折叠**：原始 `b3b2f7a`（11 个前端文件）加旧 worktree 两处原未提交测试收尾（`test/console-role-worklog-and-live-progress.test.ts`、`test/console-step-disclosure.test.ts`）共 **13 文件**，零重叠、零冲突重放至 `cee4b51` → 合入 `efd77f5`。`step-disclosure.ts` 与 `ControlledStepList.tsx` 统一 5 处工具轨迹、步骤及历史列表，默认折叠，展开先看前 8 条，限高滚动，可展开全部、不丢记录。浅/深 × 宽/窄屏无头 Chrome 0 控制台报错、0 横向溢出；主包 **490.45 kB**，全仓 **897/897**、Rust **50/50**、Clippy 0 警告。
6. **反重力多账号额度探测超时、文本态 429 自动切号与渠道瞬时故障自愈/「需老板拍板」误报根治（2026-12-24，旧单 `e0ead485` 已作废，不得续跑）** — 已由总管接手完成并换装 `/Applications/PiOS.app` + 推送 `origin/main`（提交 `225b694`）：批量刷新改为 `quotaOnly` 并发直查 `login --status` + `usage --json`（总超时 `35s`、单步 `20s`，6 账号实测 23.3s 零超时，透出账号资格受限固定中文提示）；`acp.ts` + `failover.ts` 拦截 Antigravity 1.6.x 文本态 `⚠` 限额/资格/5xx 横幅并解析 `Resets in` 精确冷却后自动同渠道同模型切号；`dispatch.ts` + `self-heal.ts` + `incidents.ts` + `runs.ts` + `self-heal-format.ts` 补齐单账号瞬时故障退避重试、L0 自动续跑、同原因技术异常合并计 `occurrences`、非老板自愈耗尽不再误报「需老板拍板」及过期红标自动清理。
7. **多智能体调度治本、同仓自动排队、单组直交与底座防假死（2026-12-24，已换装 `/Applications/PiOS.app`）**：
   - 彻底根治状态机死锁与假死：`pendingIncidentIds` 在上级 run 失败/取消后自动重投；软故障不抢走组长子异常、`ready()` 补齐组长自愈续跑边；`context_too_long` 不再误锁 `guarded`，自动干净续跑 1 次并附未提交半成品路径，耗尽重开工单交组长；看门狗新增 `drainMaxMs = 20s` 强制收口；
   - 零成本纯代码体检 `mission-patrol.ts`（日常推进零打扰大脑，异常先唤组长接管，仅组长失败/熔断才受限唤大脑，长耗时专员温和提醒）+ 原子持久同仓 FIFO 队列 `repo-queue.ts`（隔离与忽略目录不入队，完成/取消自动接力，前端显示「排队 #N」区分人工暂停）；
   - 单组项目支持 `task.report({ result, completeMission: true })` 一步原子结项直达主对话并触发队列接力；`cli-child.ts` 修复子进程退出后孙进程占管子导致的 450s 假死与 `draining` 卡死，`mcp.ts`/`cli-egress.ts` 有界 2s 收尾，`acp.ts` 异常清旧缓存，`session.ts` 补齐 75%/90% 上下文水位预警；`brief-policies.ts` 固化「一项目一新小组」与「开局按项目类型定制通用验真标准（不写死代码测试）」；
   - 全量门禁 **958/958** + Rust **52/52**（0 警告）+ 主包 **496.52 kB**；Wave 1/2 离线包（`130.57 MiB`，SHA-256 `c87e79be4680a253ce226a7dc7e80cd766fb23b7a7ee218e7f5cce775f857e7a`，0 符号链接）已原子换装并完成双进程/写锁/数据库/烟雾验活；同仓暂停/取消/组长恢复自动入队补丁已过门禁合入主线，待老板确认先换装还是并入下一波统一打包。原 `73fce19d` 失败自修复的 4 个脏分支已清理；旧单「DeepSeek 缓存优化」「左侧栏刷屏降噪」保留暂停，可供老板实机测试验证。
8. **第一波大升级：左侧栏降噪、右侧多功能多标签工作台与成长记忆合一（2026-12-25，已随 Wave 2 换装 `/Applications/PiOS.app`）**：
   - 后端新增 `memory-merge.ts` + `auto-distill.ts`（零 SQLite 迁移、零新依赖）：中英文语义相似度合并、冲突规矩以新覆旧、基于真实退回/核实/≥2 次独立非程序缺陷诊断摩擦的静默自驱经验沉淀（严守软件提案与程序缺陷不自动生效、墓碑不可复活、公司软上限 24 条），`learningBrief` 有界截断（≤24 约定 + ≤6 经验，单条 ≤600 字）并向召回层去重杜绝重复注入；
   - 前端彻底删除 `OrcaSplitDiffPane`/`GrowthProposeCard`/`GrowthRulesColumn`：左侧栏隐藏暂停与 0s 僵尸任务、活跃项目置顶 ≤3 条；右侧升级为多标签工作台（现场/待你确认/文件对比+直发修改意见/视频播放/图片画板/独立实时浏览器/助理电脑/配置），支持拖拽与键盘调宽、一键宽幅展开（随视口与侧栏实时钳位）、新开标签自动滚入可视区、宽页自动收起与 `@container` 容器查询保障 1440/1180/1000/390px 输入栏零重叠；「记忆与成长」合一为 4 分段中心（自动识别后端静默沉淀经验）并去重设置页；主包降至 **478.01 kB**，全仓 **972/972** + Rust **52/52** + 无头 Chrome 13 场景目检全过。
9. **第二波大升级：助理主动推送右侧 DIY 工作台与回环安全沙箱（2026-12-25）**：
   - 后端新增 `packages/contracts/src/stage-cards.ts`、`apps/desktop/{stage-cards,stage-sandbox}.ts`（零迁移、零新依赖、已登记 `stage-desktop.mjs`），全角色开放 `pi.stage.present` 支持对比表/图表/声明式交互推演/离线原型，常规卡片原子落盘 `run/stage-cards.json`（最多 40 张，一次性问答不落盘）并推 `stage.card` 实时流帧；独立 `127.0.0.1` 回环沙箱采用 256-bit 短时票据、离线安全扫描与 `default-src 'none'; connect-src 'none'; sandbox allow-scripts` 强 CSP，支持删除/修订即时作废与对称关闭；
   - 前端新增懒加载 DIY 渲染器分包（`35.27 kB`，主包 **482.23 kB**）：稳定分组可排序对比表、纯 SVG 柱/折/环/指标图与明细切换、纯递归下降无 `eval` 实时推演交互卡片、`sandbox="allow-scripts"` 原型沙箱（禁 `allow-same-origin`、深浅同步、视口/源码切换、草稿回填人工确认）与「工作台视图」重开清单；全仓 **983/983** + Rust **52/52** + 无头 Chrome 16 场景浅/深 × 1440/1180/390px 复核全过。
10. **底座四项治本、双行工作台标签栏与仿 DSH 高命中提示缓存（2026-12-25，已原子换装 `/Applications/PiOS.app` 并完成开机验活）**：
   - 底座治本：新增 `standing-guard.ts` 与 `StandingWorkspaceConflict`，前台/大脑注入常设组目录并硬拦截对常设目录新建临时组（允许 `reuse` 复用、拦 `new_domain` 不扣配额）；`brief-policies.ts` 严禁侧车自退出/自换装；修复 `chatLane === undefined` 下 `pi.diagnosis.record` 误露给前台；`spin-guard.ts` 区分真探索读新文件与重复空转不再误杀；
   - 仿 DSH 高命中提示缓存：新增 `prompt-layout.ts`、`dialog-cache.ts`、`dialog-prefix.ts`，保持静态 `system` 与规范排序 `tools`，仅互动直聊启用跨轮只增 `DirectDialogCache`（LRU 32、160 KiB 换窗、账本 `accept` 后提交，项目/任务维持单轮最新态）与指纹尾部 `[上下文更新]` 增量，工具折叠检查点升至 128 KiB 且保护已缓存前缀，补齐冷启动 `historyTurns` 多轮回放与 DeepSeek `prompt_cache_hit_tokens` 解析；
   - 双行工作台标签栏精简（`ee58f99`）：`OrcaStageBar` 改为固定常驻行（40px）+ 按需动态横滚行（0 动态标签收起 41px、有动态标签 77px），去右栏冗余按钮与白底线，主包降至 **481.89 kB**；全仓 **989/989** + Rust **52/52** + 无头 Chrome 5 场景复核全过。
11. **完整 Hindsight 1.3.0、可逆防误删记忆清理与派司全套 PiOS 自管完全权限（2026-12-25，已原子换装 `/Applications/PiOS.app` 并完成开机与隔离 Hindsight 验活）**：
   - 记忆与 Hindsight：新增 `pi.memory_forget`（先用 `pi.memory_recall` 查 ID，默认软停用随时可恢复且清 DSH 热缓存，仅显式永久撤销写墓碑）与 `pi.memory_reflect`；打通 Hindsight 1.3.0 小组独立分库、自动整理与观察结论消费（停用删文档、归档删库、删除挂起期零采用）、开放 `memory.hindsight.consolidate` 与 `memory.department.toggle`；
   - 派司全套 PiOS 自管完全权限：新增 `org-manage-tools.ts` + `self-manage-tools.ts`（仅 `executive` 非临时直聊开放 `pi.org.manage`/`pi.routine.manage`/`pi.app.manage`），完全权限零弹窗、标准模式审批，覆盖小组/成员/模型池/路由/定时/目录/工具策略/助理电脑/技能模板/可接入新 stdio MCP（带私存凭据扩展禁改启动命令）/Hindsight/话题与复盘草案，严守禁自提权、禁传明文凭据、后台禁私自换模；
   - 前端配套：小组记忆新增一键停用/恢复开关，设置 Hindsight 卡新增「立即整理记忆」按钮与新说明，补齐 6 项新工具中文标签（主包 **482.79 kB**）；全仓 **1002/1002** + Rust **52/52** + 无头 Chrome 4 场景全过。
12. **前台单聊 `stalled` / 空转文案与无主工单、Mac 休眠防误杀与极简建组预配卡（2026-12-22）** — 已落地。
13. **底座四项治本优化、陈旧工作树清理与离线换装验活（2026-12-28，已原子换装 `/Applications/PiOS.app` 并完成开机验活）**：
    - 工程规则与分级门禁：`AGENTS.md`、`brief-policies.ts`、`brief.ts`、`self-heal.ts` 明确 `docs/CODE_MAP.md`/大文档仅按关键词按需检索（严禁开工全文通读与续跑重扫仓库），专员在 worktree 仅跑相关定向单测、`typecheck` 与 `check:static`（非 Rust 改动禁跑 `cargo`），全仓门禁与 Rust 校验由组长合入主工作区后统一执行一次；
    - Antigravity 百万上下文：`context-budget.ts` + `session.ts` 将 Antigravity 默认窗口按模型族解析（`gemini-*` `1_000_000`、`claude-*`/`gpt-[56]`/`o[134]` `200_000`、未知 `160_000`），并动态对齐 `agyTurnLimit` 帧限避免 1M Gemini 会话在 640k 字符处误杀；
    - Rust 桌面壳启动锁冲突与优雅退出收口：`session.rs` 为首次启动加入 18.5s 阶梯退避（Condvar 监听退出即时唤醒，仍守 30s 上限且 `identity_mismatch` 绝不重试），修复 `Slot::Failed` 后 `Session::verify()` 可回收旧线程真重启并跨失败保留 `previous` 身份校验；`sidecar.rs` 将 `OwnedChild::drop` 优雅等待收口至 8s 防止主线程长挂与残留锁；
    - 终态工作树自动清理与存量瘦身：`worker-worktree.ts` + `git-collab.ts` + `orchestrator.ts` 新增 `cleanupMission`（完成清废弃目录/分支并保留已合入 `rollbackRef`，取消先同步再清目录、删空分支并保留有提交分支供 `mission.restore` 无缝 `reattachWorkerBranch` 复挂，运行中工位防误删）；停机换装前一次性安全清理 13 个已完成/已取消旧工作树，回收 `8.3 GB`（`8.3G -> 32K`）；全仓 **1232/1232** + Rust **70/70** + Clippy 0 警告、主包 **308.21 kB**。

14. **通用思维质疑架构重构与本机账号独占私有控台通道（2026-12-28，已原子换装 `/Applications/PiOS.app` 并实测连通验活）**：
    - 通用三层思维与质疑重构：`AGENTS.md`、`brief-policies.ts`、`coordination-tools.ts`、`tool-definitions.ts`、`gateway.ts`、`packages/runtime/src/policy.ts` 建立面向所有领域的「先核实真实现场 → 审慎定真实主路径可用性验收 → 组长/专员发现前提失实可主动 `task.report_blocker` 打回唤醒大脑」闭环；前台遇复杂分析/设计/新功能/疑难根因/外部参考时（即使归常设专长小组）走 `pi.brain.escalate(complex_analysis)` 并透传常设组上下文交总控大脑先分析，不再把复杂改造直塞 `pi.standing.route`；
    - 本机账号独占私有控台：`apps/desktop/owner-socket.ts`（登记 `stage-desktop.mjs`）+ `scripts/pios-ctl.mjs` 在 `<dataDir>/ctl/`（`0700`）监听 `0600` Unix 域套接字 `ctl.sock` 并以每启动 256-bit 令牌 `ctl.json`（`0600`、`timingSafeEqual`、禁 `internal.*`）鉴权，复用同一 `commandHandler` 与 `writer.lock`，不破坏任何浏览器/网络隔离且对内部 Agent 读写双禁；全仓 **1237/1237** + Rust **70/70** + Clippy 0 警告、主包 **308.21 kB**。

### P1 · 待推进事项（真机交互实测与后续项）

- **新版 `/Applications/PiOS.app` 真机交互与在线模型实测**：已完成 2026-12-28 离线打包与原子换装及开机健康/隔离 Hindsight/私有控台 `pios-ctl.mjs` 连通验活（`131.23 MiB`，0 符号链接，回滚备份位于 `.local/backups/PiOS.app.bak-20261228-wave1`）；待在真实在线研发与日常使用中核验前台自动升级大脑、组长质疑打回、反重力百万上下文少交棒效果，以及麦克风/锁屏/密码框打断等真机交互。

### P2 · 按老板后续指令再立项的中远期项

- **本机操控视觉辅助评估**：当前 `pi.host.screen` 仅返回界面控件树，对长对话 Electron/Web 窗口读不全；若老板需要增强桌面理解，须先设计敏感窗口/密码框遮罩方案并获老板拍板后再做。
- **外部消息渠道实发验证**：飞书 / Telegram 外网机器人真实投递（待老板提供测试 Webhook）。
- **正式发布与跨平台验证**：Apple Developer 正式签名公证、DMG 安装包、Windows / Linux 真机适配。

---

## 七、标准全量门禁与本地换装速查

```bash
export PATH="/opt/homebrew/opt/node@24/bin:<REPO_ROOT>/.local/rust/cargo/bin:$PATH"
export CARGO_HOME="<REPO_ROOT>/.local/rust/cargo"
export RUSTUP_HOME="<REPO_ROOT>/.local/rust/rustup"

cd <REPO_ROOT>
npm run build -w @pios/console
npm run stage:desktop
npm run check:static
npm run check:isolation
npm run typecheck
PIOS_OFFLINE=1 npm test
git diff --check

cd <REPO_ROOT>/apps/desktop/src-tauri
RUST_TEST_THREADS=1 cargo test --offline && cargo clippy --offline --all-targets -- -D warnings

cd <REPO_ROOT>/apps/desktop
../../.local/tauri-cli/node_modules/.bin/tauri build --bundles app -- --offline
```

> **仅供宿主机外部换装交接**：先复核新包路径、资源与本轮重新生成的可执行文件校验值，勿沿用历史包散列；优雅退出旧应用并确认已停止，再用 `ditto` 暂存、核对副本、保留回滚版本并原子替换 `/Applications/PiOS.app`。用干净用户环境启动，按第五节复核双进程、写锁与 SQLite 完整性；记录实际结果，失败回滚。不得以旧版验活记录或本轮离线门禁代替新包实测。

---

## 八、仓库核心文档索引

- 工程与安全硬规：[AGENTS.md](../AGENTS.md)
- 全栈接线、迁移摘要与实测证据：[HANDOFF.md](HANDOFF.md)
- 模块职责与文件映射：[MODULES.md](MODULES.md)
- 能力矩阵、未验证边界与路线图：[ROADMAP.md](ROADMAP.md)
- 系统架构与信任边界：[ARCHITECTURE.md](ARCHITECTURE.md)
- 第三方组件来源与许可：[THIRD_PARTY_AND_PROVENANCE.md](THIRD_PARTY_AND_PROVENANCE.md)
