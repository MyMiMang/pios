# PiOS 三栏统一框架与右栏统一标签面板改造说明

> 范围：PiOS 桌面控制台（`apps/console`）左 / 中 / 右三栏结构收敛、右栏统一面板容器契约（`StagePanel`）、独立文件面板收口、Design Token 与动效统一。纯离线零新增依赖，严格保留已验收的右栏两行标签栏结构（AC5）。

## 一、改造前现状盘点对照表

| 区域 / 标签 | 改造前问题 | 改造后统一形态 |
| --- | --- | --- |
| 右栏内容容器（`OrcaInspector`） | 固定标签走 `.orca-insp-body` 外滚动 + padding，动态标签切 `.is-stage-flush` 自管滚动 + `--bg-canvas`；分隔拖条无视觉抓手 | 统一为纯净 Flex 视口 `.orca-insp-viewport`（`data-stage-viewport="true"`），面板自身按 `StagePanel` 契约管理标题/滚动/底栏；`.orca-stage-resizer` 增加居中柔和抓手胶囊 `.orca-stage-resizer-grip` |
| 「文件」入口与面板（`App` / `OrcaSidebar` / `OrcaTopBar` / `StageFilesList`） | 点左侧栏/顶栏「文件」或右栏「全部文件 →」跳往中栏 `view:files` 并收起右栏；右栏 `StageFilesList` 缺筛选/搜索/导入，存在 `.orca-insp-card > .orca-insp-file` 双层嵌套，`WorktreeGitPanel` 游离于外部 | 全应用文件入口统一路由至右栏 `ws.openInspectorTab("files")`（侧栏 `filesActive` 与「待你确认」一致）；`StageFilesList` 升级为独立完整文件面板：分段筛选 + 实时搜索 + 点击/拖放本机只读导入 + 扁平 1px hairline 行（去卡片嵌套与冗余装饰标签）+ 内部整合 `WorktreeGitPanel` |
| 现场（`StageSceneTab`） | 缺少统一顶部标题栏与面板语义容器 | 接入 `StagePanel`（`panelId="scene"`），单行清爽顶栏 + 待确认状态标（避免与下方驾驶舱计数重复），保留驾驶舱/待办/任务/监管/历史折叠极简结构 |
| 浏览器（`StageBrowserTab`） | 多成员接管切换与标题栏散落，空态手写 | 接入 `StagePanel`（`panelId="browser"`），多成员接管切换入 `toolbar`，空态统一 `StageEmptyState` |
| 助理电脑（`StageDesktopTab`） | 无统一标题栏，状态标散落卡片内 | 接入 `StagePanel`（`panelId="desktop"`），语义状态标入 `badge`，详细管理入 `actions`，单层 hairline 分区 |
| 配置（`OrcaInspectorConfigTab`） | 缺少统一面板顶栏，存在卡片套卡片层级 | 接入 `StagePanel`（`panelId="config"`），当前对象名称/职责入 `meta`，内部收口为单层 `.stage-section-block` + 1px hairline 分隔 |
| 待你确认（`OwnerPendingPanel`） | 独立手写 `.owner-pending-head` 与 `.owner-pending-empty` 样式 | 接入 `StagePanel`（`panelId="pending"`）与 `StageEmptyState`，保留聚焦脉冲动效（`inset box-shadow`，零布局偏移）及全部定位属性 |
| 文档预览（`StageDocumentTab`） | 独立容器与手写空态 | 接入 `StagePanel`（`panelId="artifact" \| "import"`），标题/元信息入统一顶栏，空态入 `StageEmptyState`，修改意见栏入 `footer` |
| 媒体画板（`StageMediaTab`） | 独立手写 `.orca-stage-media-head` 与 `.orca-stage-empty` | 接入 `StagePanel`（`panelId="video" \| "gallery"`, `padding="flush"`），控制条入 `actions`，多图缩略图条入 `footer`，错误/加载态入 `StageEmptyState` |
| 工作台视图（`StageCustomCardTab`） | 独立手写 `.stg-card-head` 与 `.orca-stage-empty` | 接入 `StagePanel`（`panelId="custom"`），复制/移除入 `actions`，原型草稿提示与意见栏入 `footer`，移除态入 `StageEmptyState` |

## 二、「一套右栏容器 + StagePanel 统一契约」架构

右栏全部 11 类面板（5 个固定入口 + 待你确认 + 文档成品/参考资料/视频/图片画板/自定义视图）共享唯一容器原语 `apps/console/src/components/StagePanel.tsx` 与统一样式表 `apps/console/src/styles/stage-panel.css`：

1. **顶部双行标签栏（AC5 严格保留）**：`OrcaStageBar` 维持第一行固定 5 入口（`data-stage-fixed-row="true"`，一行不滚动）与第二行按需出现的动态标签条（`data-stage-dynamic-row="true"`，可横向滚动、`scrollIntoView({ inline: "nearest", block: "nearest" })`）。
2. **统一面板 DOM 骨架**：
   - `<section class="stage-panel stage-panel-enter" role="tabpanel" data-stage-panel={panelId}>`
   - `.stage-panel-head`：单行主标题、可选语义 `badge`、可选副标题/次级 `meta`（`tabular-nums`）与右侧 `actions`。
   - `.stage-panel-toolbar`（可选）：吸顶二级控制条（文件分段筛选+搜索、浏览器多成员切换）。
   - `.stage-panel-body.scroller`：唯一内部滚动视口（`default` 模式使用 `--stage-pad-x` / `--stage-pad-y`；`flush` 模式用于视频/图片全画幅展示）。
   - `.stage-panel-footer`（可选）：吸底意见反馈栏或缩略图条，与外框共用单条 `1px` hairline（消除双底线）。
   - `StageEmptyState`（`.stage-empty`）：全右栏唯一单层无嵌套空态组件。

## 三、外部参考源采纳清单与落地映射

> 所有参考源仅在开发期离线研读（位于仓外只读目录 `.local/ref-research/`，未提交到 Git），**零新增运行期依赖、零外链资源、零运行时网络请求**。

| 参考源 | 采纳的具体设计 / 交互范式 | PiOS 落地文件 |
| --- | --- | --- |
| `google-gemini/demolab`（`skills/gemini-frontend-design/SKILL.md`） | 1. **严格 3 阶正文字号纪律 + `tabular-nums`**：收敛 `--text-meta (11.5px) / --text-body (13px) / --text-title (14.5px)` 与 `--text-page (18px)`，数字元信息统一表格等宽。<br>2. **校准的敏捷动效节奏（140ms–260ms）与 `prefers-reduced-motion`**：统一动效 token 至 `110ms / 160ms / 220ms / 260ms`，面板切换仅用纯 GPU `opacity + translateY(4px)`，零布局重排属性。<br>3. **非按钮墙的分段控制（Segmented Control）与零卡片嵌套**：文件筛选采用单层分段条（`role="tablist"`），列表行以 1px hairline 与留白分隔，彻底消除 `.orca-insp-card > .orca-insp-file` 双层嵌套。 | `apps/console/src/styles/tokens.css`<br>`apps/console/src/styles/stage-panel.css`<br>`apps/console/src/components/StageFilesList.tsx`<br>`apps/console/src/components/StageFilesRows.tsx` |
| `thesysdev/openui`（`packages/react-ui/src/components/`） | 1. **`CardHeader` + `Workspace` 槽位范式**：将标题/元信息/状态标/操作区/工具条/滚动主体/底栏收口为统一组合原语 `StagePanel`。<br>2. **`ResizableSeparator` 柔和抓手胶囊**：借鉴 `resizableSeparator.scss` 的居中 `4px × 40px` 胶囊抓手（纯 `opacity` + `background-color` 过渡，悬停/聚焦/拖拽显隐）。<br>3. **`ArtifactBrowserPage` + `ListBlock` / `Tabs` 元信息合并**：文件行去掉右侧重复装饰标签，合并为单行「类型/版本 · 体积 · 时间」次级元信息并配套实时搜索与分类分段。 | `apps/console/src/components/StagePanel.tsx`<br>`apps/console/src/components/OrcaInspector.tsx`<br>`apps/console/src/styles/orca-stage.css`<br>`apps/console/src/components/StageFilesList.tsx`<br>`apps/console/src/components/StageFilesRows.tsx` |
| `Ilm-Alan/frontend-design`（`SKILL.md`） | 1. **内容克制与标准界面文案**：去除空洞装饰标签与冗余入口词（顶栏收口为「文件面板」，去除文件行静态「打开/预览」角标，空态直给真实说明与单一步骤主操作）。<br>2. **1px hairline 网格纪律与双主题 token 一致性**：浅/深两套主题同步精调边框与次级文本对比度，焦点环与壳层尺寸全走 CSS 变量。 | `apps/console/src/components/OrcaTopBar.tsx`<br>`apps/console/src/components/StageFilesRows.tsx`<br>`apps/console/src/styles/tokens.css`<br>`apps/console/src/styles/orca-shell.css`<br>`apps/console/src/styles/orca-inspector.css` |

## 四、三栏 Token、双主题与响应式保障

- **统一 Token 阶梯（`tokens.css`）**：新增 `--space-1`..`--space-6`（4px 基准）、`--text-meta/body/title/page`、`--r-xs`..`--r-pill`、`--topbar-h / --sidebar-w / --stage-fixed-row-h / --stage-dyn-row-h / --stage-pad-x / --stage-pad-y / --focus-ring`，浅/深主题全部通过变量切换。
- **零重排动效与窄屏安全**：全部样式遵守 `css-motion-guard`（严禁对布局属性做动画/过渡）；右栏依托 `container-type: inline-size` 与 `@media (max-width: 900px / 600px)` 在 1440px / 分屏 / 390px 宽度下保持零横向溢出。
