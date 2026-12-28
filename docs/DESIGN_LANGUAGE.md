# PiOS 全局 UI 设计语言与交互规范

本规范是 PiOS 桌面工作台（`apps/console`）的唯一视觉与交互标尺。所有新增页面、重构组件与评审验收均须严格对齐本规范，并由 `scripts/check-static.mjs` 与前端回归测试永久守门。

---

## 一、设计气质：苹果原生极简（Native Desktop Minimalism）

- **克制与通透**：页面靠字阶、留白和 `1px` hairline 分割线自然立起层级，不靠边框、阴影和彩色徽章刷存在感。
- **双主题一致**：默认深邃碳黑（Deep Carbon Dark）与苹果暖白（Warm Light）必须同等精致，所有颜色一律走 `apps/console/src/styles/tokens.css` 语义变量，严禁散落硬编码色值。
- **信息直觉化**：界面布局、图标与克制动效应当自解释，绝不靠“加一行说明文字”掩盖模糊交互。

---

## 二、容器嵌套与层级上限（≤ 1 层）

| 层级 | 允许形态 | 严禁形态 |
| --- | --- | --- |
| L0 画布（Canvas） | `--bg-canvas` / `--bg-sidebar` / `--bg-inspector` 区域底色，靠 `1px solid var(--border-hairline)` 划界 | 多重嵌套外框 |
| L1 表面（Surface，上限） | 最多 1 层带 `--bg-surface` 与 `1px solid var(--border-hairline)` 的卡片或分区 | Surface 内再嵌套带背景/边框的子卡片（大框套小框） |
| L1 内部子层级 | 仅使用留白（`8px` / `12px` / `16px`）、`1px solid var(--border-hairline)` 分割线、字体大小/字重/透明度 | 为每条列表项、摘要块、复核条目套独立外框 |

- **扁平清透列表**：文件列表、侧边栏成员/话题列表、右侧现场项目列表统一采用无框清透行；仅在 `:hover` 与 `.is-selected` / `.is-active` 时给轻量背景态（`--bg-hover` / `--bg-active`）。
- **单线结构**：区块之间优先用单条 `1px hairline` 分隔，绝不在相邻区块叠加双线边框或套两层圆角容器。

---

## 三、字阶、色彩与状态语义

### 1. 字阶与对齐
- **页面主标题**：`18px – 20px`，`font-weight: 650 – 700`，`letter-spacing: -0.02em`
- **区块/条目标题**：`13px – 14.5px`，`font-weight: 550 – 650`
- **正文与摘要**：`12.5px – 13.8px`，`line-height: 1.55 – 1.72`
- **元数据与时间戳**：`11px – 12px`，`color: var(--text-tertiary)`；所有计数、百分比、时间统一加 `.tabular`（`font-variant-numeric: tabular-nums`），校验码与代码片段加 `.mono`。

### 2. 状态克制原则
- **单区域状态徽章 ≤ 2 个**：同一条标题行或列表行中，胶囊/标签数量不超过 2 个。
- **零值与常规态不造胶囊/方盒**：
  - `0` 项异常、`0` 改派、`0` 待确认等零值统计一律不在主视觉区占据独立小方盒；
  - 非活跃成员不展示静态「待命中」副标题噪音；
  - 仅**活跃态、异常态、待确认态**使用轻色点（`6px` 圆点或旋转细环）或 1 个紧凑语义标记。

---

## 四、反说明书清单（严禁回流）

以下低信噪比文案与交互模式永久禁止出现在主视口中：

1. **禁止冗余导航副标题**：如侧栏中的「主助理 · N 个话题」「强模型深度推演」、非活跃成员下的「待命中」。
2. **禁止空洞状态播报句**：如「当前有 1 个执行步骤正在推进中。」「已顺利完成，最终成品已放到「文件」里。」。
3. **禁止展台与卡片底部引导废话**：如「这份成果由团队内部审核完成后直接呈现给你；如果想调整内容或回退方向，直接回「聊天」告诉派司即可。」。
4. **禁止列表项底部常驻重复按钮墙**：如每条项目卡下方反复排布「看看现场」「看文件」「暂停」按钮行；改用**点击整行直达现场**，配合悬停/聚焦渐现的紧凑图标操作（键盘 `:focus-within` 与触屏下同样可访问）。
5. **禁止用重复面板展示同一信息**：如右侧现场栏同时堆叠「组织运行态势」「实时运行态势」「全局进行中项目」「近期交付」四块重复卡片；必须收口为顶部单行态势条 + 下方合并后的项目与活态列表。

---

## 五、必要信息渐进披露（L1 / L2 / L3）

极简绝不是删减关键事实。验收结论、校验码、异常原因、各账号真实额度与重置时间必须完整可查：

- **L1 · 一行扫读结论（默认可见）**：
  - 文件展台标题下 1 行清透元数据栏：`✓ 校验状态 · 体积 · 产出角色 · 更新时间`（有未解决异常时同行仅显示 1 个紧凑告警标），右侧提供「详情 ▾」折叠入口与版本切换。
  - 右侧现场顶部单行紧凑态势：`N 组 · M 人 · K 运行中`（仅异常/待确认 `> 0` 时同行高亮 + 紧凑权限标记）。
  - 侧栏底部额度条单行汇总真实可用额度，右侧配纯 GPU 旋转刷新图标。
- **L2 · 单次点击平滑展开（完整证据零删减）**：
  - 文件展台点击「详情 ▾」平滑展开单层无嵌套披露区：完整校验码（支持离线/WKWebView 兼容一键复制，仅复制成功后切「已复制」）、交付目标、内部复核与校验记录、对应验收要求清单、版本演进切换与历史回退提示。
  - 成员工作记录与多账号额度面板展开后清晰展示各账号真实剩余百分比、窗口重置时间与显式失败原因，绝不留白或伪造 `100%`。
- **L3 · 独立深度视图**：
  - 前后版本 Diff 对照、完整工具调用轨迹、系统设置与账号凭据运维。

---

## 六、零布局重排 GPU 动效边界与统一苹果动效语言

为保证 macOS WKWebView 与窄屏下恒定满帧流畅，所有 CSS 过渡与关键帧动画均受 `scripts/check-static.mjs`（`scripts/css-motion-guard.mjs`）静态强制校验，并统一按「状态变化」收口于 `apps/console/src/styles/motion-primitives.css`、`apps/console/src/hooks/useSlidingIndicator.ts` 与 `apps/console/src/utils/motion-exit.ts`：

1. **允许的合成/绘制属性**：
   - `opacity`
   - `transform`（含 `translate` / `scale` / `rotate`）
   - `color`、`background`、`background-color`、`border-color`、`box-shadow`
   - `filter`、`clip-path`
2. **永久禁止在 `transition` / `transition-property` / `@keyframes` 中使用的属性**：
   - 尺寸与几何：`width`、`height`、`max-height`、`min-height`、`max-width`、`min-width`、`inline-size`、`block-size`、`max-inline-size`、`min-inline-size`、`max-block-size`、`min-block-size`
   - 定位与间距：`top`、`left`、`right`、`bottom`、`inset`、`margin`（含 `margin-*`）、`padding`（含 `padding-*`）
   - 排版与通配：`font-size`、`border-width`、`all`（严禁 `transition: all`）
3. **统一动效曲线、节奏、打断与无障碍降级**：
   - 主缓动统一使用 `--ease-apple: cubic-bezier(0.22, 1, 0.36, 1)`，微交互使用 `--ease-snappy: cubic-bezier(0.2, 0, 0, 1)`，统一时长阶梯 `--dur-instant: 110ms` / `--dur-fast: 160ms` / `--dur-base: 220ms` / `--dur-panel: 260ms`；
   - **图标自解释优先（去冗词）**：底部输入栏、消息操作栏、顶栏、侧栏主题与弹窗关闭键统一用 `ActionIconButton` 与 `ComposerToolbar` 收敛为高识别图标 + `tooltip`（权限键保留安全非对称：标准态纯图标，完全权限态琥珀实心盾牌 + 2 字警示「全权」，窄屏收敛为盾牌+微点）；
   - **统一原语与可打断退场**：分段器/标签栏使用 `useSlidingIndicator`（同步监听容器与子项尺寸防错位）；原生 `<dialog>`、弹层、抽屉与 Toast 使用 `motion-exit.ts` 独立关闭令牌（支持快速重开不误杀、退场期禁用交互防 `Esc → Enter` 误提、保留展示内容直至动画完成）；
   - **1:1 跟手拖拽零卡顿**：工作台分隔条 `.orca-stage-resizer` 采用 `requestAnimationFrame` 合帧更新，拖拽期间 `0` 次 `localStorage.setItem`（仅正常 `pointerup` 落盘，`pointercancel`/`lostpointercapture` 立即回滚宽度与 `aria-valuenow`）；
   - **规则级减少动态效果**：所有循环与入场/退场动效必须配套 `@media (prefers-reduced-motion: reduce)` 规则级降级，并确保退场与终态不残留 `opacity: 0` 或不可交互锁定。

---

## 七、左中右三栏统一框架与右栏面板契约

- **三栏骨架**：左栏导航与状态（`--sidebar-w: 258px`）+ 中栏核心对话与主视口 + 右栏多功能多标签工作台（可拖拽分隔条 `.orca-stage-resizer` 配纯 `opacity` 居中柔和抓手胶囊 `.orca-stage-resizer-grip`）。
- **右栏两行标签栏（永久守卫）**：顶部固定行（`data-stage-fixed-row="true"`，一行不滚动，固定「现场 / 文件 / 浏览器 / 助理电脑 / 配置」5 项）+ 按需动态行（`data-stage-dynamic-row="true"`，仅存在动态标签时出现，横向滚动）。
- **唯一右栏面板原语（`StagePanel` + `StageEmptyState`）**：右栏全部固定、待办与动态标签均须包裹于 `StagePanel`（`data-stage-panel={panelId}`），统一使用 `.stage-panel-head` / `.stage-panel-toolbar` / `.stage-panel-body.scroller` / `.stage-panel-footer` 槽位与统一 Token（`--space-1..6`、`--text-meta/body/title/page`、`--r-xs..pill`、`--stage-pad-x/y`），空态一律使用 `StageEmptyState`。
- **右栏独立完整文件面板**：所有「文件」入口（左侧栏、顶栏、任务卡与右栏固定标签）统一聚焦右栏「文件」标签（不跳中栏、不折叠右栏），内置分段筛选（`role="tablist"`）、实时搜索、点击/拖放本机只读导入、单层 1px hairline 扁平列表行与 `WorktreeGitPanel` 整合；设计依据与参考源采纳详见 [`docs/UI_THREE_COLUMN_UNIFICATION.md`](UI_THREE_COLUMN_UNIFICATION.md)。

---

## 八、交互与工程硬红线

- **零原生下拉框**：严禁 `<select>`，所有选择器使用定制弹层组件。
- **零危险 HTML 注入**：严禁 `dangerouslySetInnerHTML`，Markdown 走纯 React AST 渲染。
- **中文输入法安全**：所有回车提交监听必须通过 `isImeEvent(e)` 拦截组字态。
- **离线剪贴板兼容**：复制操作一律走 `copyPlainText`（`apps/console/src/api/context-menu.ts`），仅真实返回 `true` 时反馈「已复制」。
- **乐观发送与零跳动交互**：主聊与直聊点击发送必须同 tick 清空输入框并以柔和「发送中…」乐观上屏（纯 GPU `opacity` 动效），不得以 IPC 往返阻塞继续输入；用户消息须绑定稳定 `clientId` key 并经 `React.memo` 隔离列表渲染，确保回执确认零闪烁、零滚动跳动；失败时输入框为空自动原样恢复草稿与附件并复用原 `clientId` 幂等，非空则就地提供「重试 / 放回输入框 / 移除」。
- **窄屏与性能红线**：`1440px` / 分屏 / `390px` 零横向溢出；单文件 `≤ 600` 行；前端主包 `< 500 kB`。
