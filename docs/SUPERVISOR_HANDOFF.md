# PiOS（派司）· 研发总管交接清单（给派司与维护小组）

交接日期：2026-12-22｜代码仓：`/Users/dengdeng/work/pios`（`main`）｜装机路径：`/Applications/PiOS.app`

本文档用于把此前研发阶段沉淀的产品定案、老板偏好、架构红线、实操避坑与当前待办完整移交给 PiOS 团队（派司 / 总控大脑 / PiOS 专属研发维护小组），接手后结合 `AGENTS.md`、`docs/HANDOFF.md`、`docs/MODULES.md`、`docs/ROADMAP.md` 即可直接开工。

---

## 一、项目现状速览

- **主分支与本机应用状态**：`main` 已完成 **PiOS 四阶段全链路彻底改造 + 真机实战结项与自动记忆热修 + 完全权限跨软件只读解耦改造**，已离线重打包并原子替换本机 `/Applications/PiOS.app`（零符号链接），并通过真实在线 6 关全链路验收与装机版跨软件只读/底线实机验证后推送远端 `https://github.com/MyMiMang/pios.git`。
- **已落地核心能力**：
  1. 官方无改版 Pi SDK 1.10.0 执行底座（统一收口于 `packages/pi-adapter/`）、SQLite `v11` 不可变账本（含 v10 组长直聊派本组专员触发器、v11 `department_memories` 专属小组长期记忆表）、双向 HMAC 验签与物理隔离数据根。
  2. 多小组协同闭环：前台仅查组/交办熟活、总控大脑接管立项与顶层终审、原子化立项与目录绑定、组长直聊派本组专员、worktree 依赖复用与未合入禁上报/结项、主对话永久交付卡与精简两个空壳确认开关。
  3. 长任务耐力、容错红线与外壳自恢复：解除 32 轮/14 步/120s/20 分钟硬杀、超长输出续写、反重力三坑修复、可恢复报错退回模型自纠；**严格禁止系统或模型私自换模型**（上游 5xx/429/闪断阶梯重试、CLI 多账号同渠道同模型自动切健康账号、API 耗尽回主对话提醒，仅老板可显式 `task.owner.retry` 换模）；无未知外部副作用活跃项目重启自动续跑；Rust 侧车崩溃自动拉起与脱敏错误日志落盘。
  4. 真长期记忆、浏览器重构与全角色工具统一：专属小组跨任务记忆继承与跨组严隔离、对话与结项自动沉淀、项目任务自动召回、前台↔大脑同话题摘要互通、后台轻任务 2400 字预览与防循环回醒；内置浏览器完全权限畅通浏览、精准防导航栏「登录/Sign in」误冻、保留可读路径与普通数字（真实密码/验证码/登录页仍严接管）；全角色统一私有 MCP、目录技能与本机应用只读列表免审批。
  5. 全自动盯盘收官与 Orca 三栏工作台：Owner Git 分支差异/合并/安全回滚检视面板、专属小组记忆查看/撤销面板、真模型驱动复盘（离线优雅降级）、IPC 并发降载与单飞合并、断线/侧车重启全量重同步、跨话题全局进度板、主对话/直聊一键接管浏览器横幅、侧栏真全局搜索、改版跳转与定时提醒补齐。
- **当前门禁基准（Node `v24.20.0`、`PIOS_OFFLINE=1`）**：离线测试 **670/670**、Rust 侧车 **28/28 + Clippy 0 警告**、静态检查 **613 文件**、隔离检查 **608 文件**、前端主包 **472.59 kB**（0 条 `>500 kB` 告警）；本机 `/Applications/PiOS.app` 已通过 6 关真机在线全链路验收与完全权限跨软件只读/密钥及活跃库防写实机验证。

---

## 二、老板（用户）的明确偏好与协作铁律

1. **实事求是，绝不讨好附和**：
   - 必须严格基于真实代码与工程规律判断一件事能不能做、值不值得做。发现想法、假设或取舍存在错误、遗漏或风险，直接坦诚指出依据和后果，不迎合、不带着已知问题硬开工。
   - 跑过的检查才说通过；未实测的桌面人工交互、外部账号或未验证环节必须明确标注「未验证」。
2. **对老板用自然、有温度的大白话汇报**：
   - 先说结论，再补必要原因；汇报聚焦「做到哪了、接下来做什么、是否需要老板拍板」。
   - 回复正文避免堆砌工具名、函数名、字段名、内部 ID、代码片段或官话套话；需要做取舍时把推荐项放前面并讲清每个选项的后果。
3. **审查与自主换装纪律**：
   - 常规功能或修复在完成逐段代码审查、全量离线门禁与无头浏览器浅/深色目检后，**直接离线打包、原子替换 `/Applications/PiOS.app`、验活并推送 `main`**，不必每完成一个小改动就停下反问是否打包。
   - 涉及不可逆数据操作、新增外部支出、真实外发消息或修改隔离红线前，必须先向老板说明并确认。
4. **产品界面与交互定案**：
   - **极简克制、全屏零重复入口**：每个功能在屏幕上严格只出现一次，拒绝巨型弹窗、刺眼大按钮和视觉噪音；浅色与深色两套主题均须实际截图目检。
   - **设置页红线**：全屏左右两栏工作台，**严守 6 个一级分组**（常规 / 模型与连接 / 工具与电脑 / 技能与模板 / 记忆与数据 / 关于 PiOS），绝不做成居中窄弹窗；模型分流只保留「前台快模型 / 总控大脑强模型」两栏。
   - **只读透明，不阻断老板**：监管面板、成果展台、组织驾驶舱保持纯只读，**严禁添加「确认验收 / 打回」等阻断按钮**。
   - **完全权限红线（老板拍板方案 1）**：开启后允许读写本机项目与非受保护目录、复用 Git/SSH 登录态、操作浏览器/电脑，并允许**只读查看本机任意软件的目录、配置、工作区、会话记录与数据库**（查询其他软件活跃数据库须使用只读模式如 `sqlite3 -readonly`）；**四条底线永不松口**（对外发信/提问确认、锁屏与密码框保护、明文密钥与系统凭据读写双禁、PiOS 自身核心运行数据隔离与其他软件活跃数据库防写）。标准模式仍严格锁定当前工作区。

---

## 三、推荐组建的「PiOS 研发维护小组」方案

按老板确认的**「一个项目 = 一个专属小组 = 一个独立工作区」**原则，建议为 PiOS 自身维护建立独立常设小组，直接绑定 `/Users/dengdeng/work/pios` 为专属工作区（不与其他项目混用，防止记忆与上下文串台）。派司或总控大脑在正式建组前，先向老板展示 `pios-team-plan` 可编辑预配卡确认岗位与模型：

- **小组名称**：`PiOS 研发维护组`（常设小组，专属目录 `/Users/dengdeng/work/pios`）
- **职责分工（1 组长 + 2 专员）**：
  1. **组长 · PiOS 架构总管**（强推理模型，建议中高思考）：
     - 负责先读真代码与文档再定架构方案、接口契约与文件写入边界（同一文件同一时间只保留一位写入者）；
     - 负责派单拆解、用 `task.git_diff` 逐段代码审查、独立跑全量门禁与无头浏览器实机目检、同步维护 `docs/` 文档、执行 `task.git_merge`、本机离线打包替换 `/Applications/PiOS.app` 并推仓；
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
   - 离线 Rust 与 Tauri CLI 均已内置于仓内：`CARGO_HOME="/Users/dengdeng/work/pios/.local/rust/cargo"`、`RUSTUP_HOME="/Users/dengdeng/work/pios/.local/rust/rustup"`、Tauri CLI 路径 `/Users/dengdeng/work/pios/.local/tauri-cli/node_modules/.bin/tauri`。
2. **打包与包体完整性校验路径**：
   - 侧车在 `.app` 内的真实路径为 `Contents/Resources/runtime/apps/desktop/sidecar.ts`（不是 `runtime/sidecar.ts`）。
   - 每次打包必须确认 `Contents/Resources/runtime` 下**符号链接数为 0**，并比对 `Contents/MacOS/pios-desktop` 的 SHA-256。
3. **命令行重开 `/Applications/PiOS.app` 的环境陷阱**：
   - 绝不能从带有受保护路径 `HOME` 的沙箱子进程直接继承环境启动 `PiOS.app`，否则会触发双产品隔离守卫导致侧车拒启并显示「未能确认服务身份」。
   - 重开时务必使用干净的用户环境（`env -i HOME="/Users/dengdeng" USER="dengdeng" LOGNAME="dengdeng" SHELL="/bin/zsh" PATH="/usr/bin:/bin:/usr/sbin:/sbin" TMPDIR="$(getconf DARWIN_USER_TEMP_DIR)" /usr/bin/open -a /Applications/PiOS.app`），启动后等 2 秒复核 `pios-desktop` 与 `sidecar.ts` 同时存活、`writer.lock` 被侧车持有、SQLite `PRAGMA quick_check` 返回 `ok`。
4. **macOS WKWebView 两项前端特坑**：
   - 中文输入法回车防误发统一复用 `apps/console/src/utils/ime.ts`（`isImeEvent`）。
   - 在 `tauri:` 协议下异步 `navigator.clipboard.writeText` 容易丢失用户手势；剪贴板复制须保持 `apps/console/src/api/context-menu.ts` 中非 HTTPS 优先同步 `execCommand("copy")` 并恢复焦点的实现，且仅在复制返回 `true` 时切为「已复制」。
5. **无头浏览器视觉巡检方式**：
   - 生产构建刻意禁止 `?demo=1`。巡检前端改动时，在 `apps/console` 起临时 Vite 开发服务访问 `?demo=1`，使用本机 Chromium Headless Shell 跑浅/深双主题截图并肉眼看图核验（确认 0 控制台报错、0 页面异常、0 横向溢出），结束后清理临时用户目录。
6. **提交前清理**：
   - 勿将仓内可能存在的未跟踪 `artifacts/` 或临时文件加入提交；提交前必跑 `git status -sb` 与 `git diff --check`。

---

## 六、现成待办清单（接手后可直接评估推进）

### 已完成项（已于 2026-12-22 本轮一并收口装机，勿重复返工）

1. **前台单聊 `stalled` / 空转文案与无主工单修复** — 已落地（`packages/company/src/runs.ts`、`apps/desktop/supervisor.ts`、`apps/console/src/api/chat-format.ts` 及全部单聊调用点，附 `test/supervisor-chat-sleep-and-heartbeat.test.ts` 与 `test/console-team-simple-and-chat-errors.test.ts`）。
2. **Mac 休眠唤醒防误杀 + 模型思考/工具流式期续心跳** — 已落地（`supervisor.ts` `fromTimer` 休眠信用扣除、`api-response.ts` / `stream-bridge.ts` / `direct.ts` / `orchestrator.ts` 轻量 `activity` 心跳）。
3. **极简化新建小组与招人卡片（仅配模型思考强度 + 默认配齐 29 项全常用工具）** — 已落地（`TeamProvisioningForm.tsx`、`RoleProfileFormFields.tsx`、`team-plan-card.ts` 支持 `workspaceDir`、`tools-admin-format.ts` 修正 `desktop.attach`/`desktop.detach`/`artifact.read`）。

### P2 · 按老板后续指令再立项的中远期项

- **本机操控视觉辅助评估**：当前 `pi.host.screen` 仅返回界面控件树，对长对话 Electron/Web 窗口读不全；若老板需要增强桌面理解，须先设计敏感窗口/密码框遮罩方案并获老板拍板后再做。
- **外部消息渠道实发验证**：飞书 / Telegram 外网机器人真实投递（待老板提供测试 Webhook）。
- **正式发布与跨平台验证**：Apple Developer 正式签名公证、DMG 安装包、Windows / Linux 真机适配。

---

## 七、标准全量门禁与本地换装速查

```bash
export PATH="/opt/homebrew/opt/node@24/bin:/Users/dengdeng/work/pios/.local/rust/cargo/bin:$PATH"
export CARGO_HOME="/Users/dengdeng/work/pios/.local/rust/cargo"
export RUSTUP_HOME="/Users/dengdeng/work/pios/.local/rust/rustup"

cd /Users/dengdeng/work/pios
npm run build -w @pios/console
npm run stage:desktop
npm run check:static
npm run check:isolation
npm run typecheck
PIOS_OFFLINE=1 npm test
git diff --check

cd /Users/dengdeng/work/pios/apps/desktop/src-tauri
cargo test --offline && cargo clippy --offline --all-targets -- -D warnings

cd /Users/dengdeng/work/pios/apps/desktop
../../.local/tauri-cli/node_modules/.bin/tauri build --bundles app -- --offline
```

> 换装采用 `osascript` 优雅退出旧应用 → `ditto` 暂存并原子 `mv` 替换 `/Applications/PiOS.app`（失败自动回滚）→ 干净用户环境重开并核验双进程、`writer.lock` 与 SQLite 完整性 → 同步更新 `docs/HANDOFF.md`、`docs/MODULES.md`、`docs/ROADMAP.md` 后 `git pull --rebase origin main && git push origin main`。

---

## 八、仓库核心文档索引

- 工程与安全硬规：[AGENTS.md](../AGENTS.md)
- 全栈接线、迁移摘要与实测证据：[HANDOFF.md](HANDOFF.md)
- 模块职责与文件映射：[MODULES.md](MODULES.md)
- 能力矩阵、未验证边界与路线图：[ROADMAP.md](ROADMAP.md)
- 系统架构与信任边界：[ARCHITECTURE.md](ARCHITECTURE.md)
- 第三方组件来源与许可：[THIRD_PARTY_AND_PROVENANCE.md](THIRD_PARTY_AND_PROVENANCE.md)
