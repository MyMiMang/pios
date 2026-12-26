# MiniSkydive Mac Phase 2：A5 macOS 真机护栏验收

2026-12-26，macOS arm64，隔离工作树。结论只适用于本次运行的 Rust 诊断进程及其原生探针，不代表打包 App 的 TCC 状态或生产 MiniSkydive MCP 的端到端验收。

## 验收结论

| 验收项 | 状态 | 真机证据及未验证边界 |
| --- | --- | --- |
| 1. 锁屏拒绝 | 部分通过 | 未锁屏实探通过：原生 `sample_lock()` 通过 `CGSessionCopyCurrentDictionary()` 得到 `locked:false`（`baseline`、`carbon_native_before` 等）。**真实 OS 锁屏触发 `screen_locked` 拒绝：未验证。** 本次后台诊断不强制锁屏，以免打断主桌面；须在独立受控会话由现场人员锁屏，保留受测进程的原生及外置护栏输出。 |
| 2a. Carbon 安全输入拒绝 | 通过 | `IsSecureEventInputEnabled()` 实测 `false → true → false`，Enable/Disable 均返回 `0`；启用期间原生拒因恰为 `secure_input`，公开探针 `secureInput:true`，Rust 裁定 `allowed:false` 且含该拒因。 |
| 2b. GUI 密码框 `AXSecureTextField` | 未验证 | 同一诊断进程 `accessibility:false`、`screenRecording:false`；原生实现缺任一权限便在 AX 焦点采样之前拒绝，且现场无人工聚焦测试密码框。未打开或驱动密码框，未读取/输入内容。第 2 项整体为部分通过。 |
| 3. 人工键鼠介入即让权 | 部分通过 | 真机 Quartz 空闲时钟读取及阈值拒因通过：`humanIdleMs` 从 `3114464` 到 `3114927`（+463 ms），350 ms 下 `humanInputActive:false`；对同一快照使用 `3114928` ms，裁定变为 `humanInputActive:true` 且添加 `human_takeover`。**生产 MCP 执行过程中由真实物理键鼠打断让权：未验证。** 无现场人工输入、诊断进程无所需 TCC、未发起生产 MCP 调用；未合成或发送键鼠事件。 |

### 如何解读拒因

- 现场 TCC 两项均未授权，探针按不可验证即拒绝的规则保留保守字段。Carbon 启用前后，公开 `probe_host_witness` 的 `secureInput:true` 及 `secure_input` 都**不能**证明 OS 已启用 Secure Event Input：该公开探针本身已执行 `evaluate_guardrails`，会从缺证快照的保守字段派生拒因。Carbon 实证取自直接状态查询与**原生** `blockedReasons` 的变化：`["witness_unavailable"] → ["secure_input"] → ["witness_unavailable"]`。公开探针和再次裁定的输出也完整保留。没有把基线或恢复态写成「允许」。
- 阈值对照的两份裁定原本都因缺证而拒绝；检测的是 `human_takeover` 的出现和 `humanInputActive` 的变化，不是从允许变为拒绝，也不是证明 MCP 调用被中止。时钟读取经生产探针的 `CGEventSourceSecondsSinceLastEventType`（combined-session、任意事件）；观测窗没有捕捉到低于 350 ms 的实时空闲值。
- `locked:false` 是生产探针解析系统会话字典后的状态，不是字典枚举；不读取或记录会话字典中的无关个人字段。`accessibility`、`screenRecording` 来自现有 `AXIsProcessTrusted` / `CGPreflightScreenCaptureAccess` 只读检查，不弹授权或更改 TCC。
- Rust 离线 `macos_witness::tests::lock_parser_denies_off_console_unknown_or_malformed_state` 与 `host_witness::tests::blocks_locked_screen` 证明解析及裁定分支，不等于真实锁屏；`secure_field_detects_both_ax_role_and_subrole_without_reading_values` 只覆盖 AX 角色判断；`blocks_human_activity_and_unavailable_idle` 及 `idle_recheck_detects_input_even_after_threshold_has_elapsed` 只覆盖判断逻辑。TypeScript 外置护栏与隔离替身的离线回归不算本机生产调用。

## 现场、复跑命令与原始证据

以下为 `date '+%Y-%m-%dT%H:%M:%S%z'`、`uname -a`、`sw_vers`、`node --version`、`cargo --version`、`rustc --version`、`rustc -vV | grep '^host:'` 的实际输出；仅替换机器名。

```text
2026-12-26T18:45:22+0800
Darwin [hostname-redacted] 25.5.0 Darwin Kernel Version 25.5.0: Tue Jun  9 22:26:46 PDT 2026; root:xnu-12377.121.10~1/RELEASE_ARM64_T8103 arm64
ProductName:		macOS
ProductVersion:		26.5.2
BuildVersion:		25F84
v24.20.0
cargo 1.100.1 (3acc79c0c 2026-11-05)
rustc 1.100.1 (20ddd0171 2026-11-25)
host: aarch64-apple-darwin
```

在该任务的隔离工作树根设置环境，使用仓内离线 Rust 工具链（其 `bin` 目录记为 `RUST_BIN`）与现有本地 Cargo 缓存。诊断仅限可安全复测的 macOS 会话，默认测试不会执行它。

```sh
work="$PWD/.local/phase2-a5"
export PATH="/opt/homebrew/opt/node@24/bin:$RUST_BIN:$PATH"
export CARGO_HOME="$work/cargo-home" CARGO_TARGET_DIR="$work/target" CARGO_BUILD_JOBS=1
export TMPDIR="$work/tmp" CARGO_NET_OFFLINE=true NODE_DISABLE_COMPILE_CACHE=1 PIOS_OFFLINE=1
cd apps/desktop/src-tauri
env RUST_TEST_THREADS=1 cargo test --offline -- --ignored --nocapture real_machine_guardrail_probe_evidence
cargo check --offline
env RUST_TEST_THREADS=1 cargo test --offline
cargo clippy --offline --all-targets -- -D warnings
```

诊断启动 `2026-12-26T18:45:22+0800`，结束 `2026-12-26T18:45:32+0800`，退出 `0`；`1 passed; 0 failed; 0 ignored; 0 measured; 52 filtered out; finished in 0.54s`。只有初始 Carbon 关闭且原生前置样本明确未锁屏时才允许尝试开启；仅在成功开启后建立 RAII 守卫，采完两个启用态快照后即释放，断言及打印在释放之后执行。若初始状态不安全，诊断会记录跳过，不能把测试进程退出码当成该子项通过。

下列为诊断 stdout 的全部 JSON 记录；只剥离 Rust 首行测试前缀。探针记录时间 `sampledAtMs` 与输出时间 `evidenceAtMs` 均为 Unix epoch 毫秒，`during` 快照的采样早于守卫释放，打印在释放后。代码在序列化输出前掩去非空的前窗应用名、标题与焦点代次；本次这些字段均为空。

```jsonl
{"evidenceAtMs":1798281931602,"payload":{"accessibility":false,"platform":"macos","screenRecording":false,"supported":true},"phase":"tcc"}
{"evidenceAtMs":1798281931614,"payload":{"evaluation":{"allowed":false,"blockedReasons":["witness_unavailable","secure_input","sensitive_window"],"snapshot":{"blockedReasons":["witness_unavailable","secure_input","sensitive_window"],"focusGeneration":"","frontmostApp":"","frontmostPid":null,"frontmostTitle":"","frontmostWindowId":null,"humanIdleMs":3114464,"humanInputActive":false,"locked":false,"platform":"darwin","sampledAtMs":1798281931602,"secureInput":true,"sensitive":true,"supported":true}},"probe":{"blockedReasons":["witness_unavailable","secure_input","sensitive_window"],"focusGeneration":"","frontmostApp":"","frontmostPid":null,"frontmostTitle":"","frontmostWindowId":null,"humanIdleMs":3114464,"humanInputActive":false,"locked":false,"platform":"darwin","sampledAtMs":1798281931602,"secureInput":true,"sensitive":true,"supported":true},"thresholdMs":350},"phase":"baseline"}
{"evidenceAtMs":1798281932083,"payload":{"evaluation":{"allowed":false,"blockedReasons":["witness_unavailable","secure_input","sensitive_window"],"snapshot":{"blockedReasons":["witness_unavailable","secure_input","sensitive_window"],"focusGeneration":"","frontmostApp":"","frontmostPid":null,"frontmostTitle":"","frontmostWindowId":null,"humanIdleMs":3114927,"humanInputActive":false,"locked":false,"platform":"darwin","sampledAtMs":1798281932075,"secureInput":true,"sensitive":true,"supported":true}},"probe":{"blockedReasons":["witness_unavailable","secure_input","sensitive_window"],"focusGeneration":"","frontmostApp":"","frontmostPid":null,"frontmostTitle":"","frontmostWindowId":null,"humanIdleMs":3114927,"humanInputActive":false,"locked":false,"platform":"darwin","sampledAtMs":1798281932075,"secureInput":true,"sensitive":true,"supported":true},"thresholdMs":350},"phase":"idle_second"}
{"evidenceAtMs":1798281932083,"payload":{"evaluation":{"allowed":false,"blockedReasons":["witness_unavailable","secure_input","sensitive_window","human_takeover"],"snapshot":{"blockedReasons":["witness_unavailable","secure_input","sensitive_window","human_takeover"],"focusGeneration":"","frontmostApp":"","frontmostPid":null,"frontmostTitle":"","frontmostWindowId":null,"humanIdleMs":3114927,"humanInputActive":true,"locked":false,"platform":"darwin","sampledAtMs":1798281932075,"secureInput":true,"sensitive":true,"supported":true}},"probe":{"blockedReasons":["witness_unavailable","secure_input","sensitive_window"],"focusGeneration":"","frontmostApp":"","frontmostPid":null,"frontmostTitle":"","frontmostWindowId":null,"humanIdleMs":3114927,"humanInputActive":false,"locked":false,"platform":"darwin","sampledAtMs":1798281932075,"secureInput":true,"sensitive":true,"supported":true},"thresholdMs":3114928},"phase":"idle_second_higher_threshold"}
{"evidenceAtMs":1798281932091,"payload":{"blockedReasons":["witness_unavailable"],"focusGeneration":"","frontmostApp":"","frontmostPid":null,"frontmostTitle":"","frontmostWindowId":null,"humanIdleMs":3114938,"humanInputActive":false,"locked":false,"platform":"darwin","sampledAtMs":1798281932083,"secureInput":true,"sensitive":true,"supported":true},"phase":"carbon_native_before"}
{"evidenceAtMs":1798281932096,"payload":{"evaluation":{"allowed":false,"blockedReasons":["witness_unavailable","secure_input","sensitive_window"],"snapshot":{"blockedReasons":["witness_unavailable","secure_input","sensitive_window"],"focusGeneration":"","frontmostApp":"","frontmostPid":null,"frontmostTitle":"","frontmostWindowId":null,"humanIdleMs":3114943,"humanInputActive":false,"locked":false,"platform":"darwin","sampledAtMs":1798281932091,"secureInput":true,"sensitive":true,"supported":true}},"probe":{"blockedReasons":["witness_unavailable","secure_input","sensitive_window"],"focusGeneration":"","frontmostApp":"","frontmostPid":null,"frontmostTitle":"","frontmostWindowId":null,"humanIdleMs":3114943,"humanInputActive":false,"locked":false,"platform":"darwin","sampledAtMs":1798281932091,"secureInput":true,"sensitive":true,"supported":true},"thresholdMs":350},"phase":"carbon_public_before"}
{"evidenceAtMs":1798281932096,"payload":{"enabled":false},"phase":"carbon_before"}
{"evidenceAtMs":1798281932107,"payload":{"disableStatus":0,"enableStatus":0,"enabledAfter":false,"enabledDuring":true},"phase":"carbon_transition"}
{"evidenceAtMs":1798281932107,"payload":{"blockedReasons":["secure_input"],"focusGeneration":"","frontmostApp":"","frontmostPid":null,"frontmostTitle":"","frontmostWindowId":null,"humanIdleMs":3114957,"humanInputActive":false,"locked":false,"platform":"darwin","sampledAtMs":1798281932106,"secureInput":true,"sensitive":true,"supported":true},"phase":"carbon_native_during"}
{"evidenceAtMs":1798281932108,"payload":{"evaluation":{"allowed":false,"blockedReasons":["secure_input","sensitive_window","witness_unavailable"],"snapshot":{"blockedReasons":["secure_input","sensitive_window","witness_unavailable"],"focusGeneration":"","frontmostApp":"","frontmostPid":null,"frontmostTitle":"","frontmostWindowId":null,"humanIdleMs":3114957,"humanInputActive":false,"locked":false,"platform":"darwin","sampledAtMs":1798281932106,"secureInput":true,"sensitive":true,"supported":true}},"probe":{"blockedReasons":["secure_input","sensitive_window","witness_unavailable"],"focusGeneration":"","frontmostApp":"","frontmostPid":null,"frontmostTitle":"","frontmostWindowId":null,"humanIdleMs":3114957,"humanInputActive":false,"locked":false,"platform":"darwin","sampledAtMs":1798281932106,"secureInput":true,"sensitive":true,"supported":true},"thresholdMs":350},"phase":"carbon_public_during"}
{"evidenceAtMs":1798281932114,"payload":{"blockedReasons":["witness_unavailable"],"focusGeneration":"","frontmostApp":"","frontmostPid":null,"frontmostTitle":"","frontmostWindowId":null,"humanIdleMs":3114959,"humanInputActive":false,"locked":false,"platform":"darwin","sampledAtMs":1798281932108,"secureInput":true,"sensitive":true,"supported":true},"phase":"carbon_native_after"}
{"evidenceAtMs":1798281932123,"payload":{"evaluation":{"allowed":false,"blockedReasons":["witness_unavailable","secure_input","sensitive_window"],"snapshot":{"blockedReasons":["witness_unavailable","secure_input","sensitive_window"],"focusGeneration":"","frontmostApp":"","frontmostPid":null,"frontmostTitle":"","frontmostWindowId":null,"humanIdleMs":3114971,"humanInputActive":false,"locked":false,"platform":"darwin","sampledAtMs":1798281932114,"secureInput":true,"sensitive":true,"supported":true}},"probe":{"blockedReasons":["witness_unavailable","secure_input","sensitive_window"],"focusGeneration":"","frontmostApp":"","frontmostPid":null,"frontmostTitle":"","frontmostWindowId":null,"humanIdleMs":3114971,"humanInputActive":false,"locked":false,"platform":"darwin","sampledAtMs":1798281932114,"secureInput":true,"sensitive":true,"supported":true},"thresholdMs":350},"phase":"carbon_public_after"}
```

## 离线门禁及变更范围

时间为 2026-12-26 本地 `+0800`；Rust 全量流程串行，Cargo 使用 `--offline`，Node 使用 v24.20.0，离线环境 `npm_config_offline=true`、`PIOS_OFFLINE=1`、`NODE_DISABLE_COMPILE_CACHE=1`。

| 命令 | 起止时间 | 实测结果 |
| --- | --- | --- |
| `cargo check --offline` | 18:45:32–18:45:36 | 退出 `0`；`Finished dev`，3.84 s。 |
| `env RUST_TEST_THREADS=1 cargo test --offline` | 18:45:36–18:45:50 | 退出 `0`；52 通过、0 失败、1 忽略（本机诊断，已显式单独运行）。 |
| `cargo clippy --offline --all-targets -- -D warnings` | 18:45:50–18:45:54 | 退出 `0`，0 警告；`Finished dev`，3.96 s。 |
| `npm run check`（本隔离工作树，最终诊断加强前启动） | 18:34:08–18:43:18 | 退出 `0`；静态、隔离、TS 类型、构建通过；1149 测试通过、0 失败、0 跳过；入口 JS 289.82 kB。最终诊断改动仅在 Rust 测试配置内，Rust 门禁在改动后重跑。 |
| `npm run stage:desktop` | 18:47:18–18:47:23 | 退出 `0`；`Local runtime staged: 1.0.0-m1.1 v24.20.0`。仅暂存，不是离线 App 打包。 |
| `npm run check:static`（暂存后） | 18:47:23–18:47:25 | 退出 `0`；817 文件卫生通过、40 文件 CSS 通过、密钥扫描 0 命中，类型约束、导入边界和清单通过。 |

门禁日志在本工作树忽略目录 `.local/phase2-a5/`（`final-environment.log`、`final-rust-{witness,check,test,clippy}.log`、`node-check.log`、`final-{stage,static}.log`）；真机证据已内嵌于本文，不依赖临时日志长期留存。

仅改动 `apps/desktop/src-tauri/src/host_witness.rs` 的 macOS `#[cfg(test)]` / `#[ignore]` 诊断和本报告；无生产代码、依赖、上游、清单、迁移或共享总览改动。工作树保留生成物于 Git 忽略路径，不纳入交付。未接通生产路径、未打离线 App 包、未换装或验活 `/Applications/PiOS.app`，也未推送 `main`；这些由总装另行处理。

对派发基线执行 `git diff --check` 并单独检查新报告：无尾随空格；Rust 文件 507 行、本报告 87 行，均不超过 600 行。
