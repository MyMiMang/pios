## 变更摘要

<!-- 简明说明本次 PR 解决的问题、核心思路与关联 Issue（例如 Closes #123） -->

## 平台与模块影响范围

- [ ] Core / Packages（跨平台逻辑）
- [ ] macOS 原生能力（Tauri / Rust / Host Witness）
- [ ] Windows Preview 契约或适配
- [ ] 控制台前端（`apps/console`）
- [ ] 文档、合规与 CI

## 离线复验与实测证据

<!-- 请贴出真实运行命令与结果摘要；未运行、跳过或缺工具的项必须如实说明原因，禁止虚报通过 -->

- `npm run stage:desktop`:
- `npm run check` (`check:static` / `check:isolation` / `typecheck` / `test` / `build`):
- `cd apps/desktop/src-tauri && cargo check --offline && cargo test --offline && cargo clippy --offline --all-targets -- -D warnings`:
- `git diff --check`:

## 必选工程红线自查清单

- [ ] **单文件体量 ≤ 600 行**：本次新增或修改的每个受检文件（不含锁文件）均严格 `<= 600` 行。
- [ ] **严格 TypeScript**：零显式 `any`，未引入绕过类型检查的注释。
- [ ] **零尾随空格**：`git diff --check` 与 `node scripts/check-static.mjs` 通过，零行尾空白。
- [ ] **依赖与上游红线**：零未登记运行期 npm / Cargo 依赖；未修改上游 Pi SDK（`node_modules/@earendil-works/*`）或 `MiG-NJU/MiniSkydive` 源码。
- [ ] **数据库迁移不可变**：未修改既有 SQLite 迁移历史与校验和（若有表结构变更，仅向后追加新版本并附回归测试）。
- [ ] **离线全门禁与 Rust Clippy**：已跑通离线 `npm run check`；涉及 Rust 改动时已跑通 `cargo check/test/clippy --offline` 且 0 警告。
- [ ] **密钥与个人路径扫描通过**：确认 diff 中不含真实 API Key、Token、私钥，不含 `/Users/<username>` 等真实个人路径，且未触发隔离禁止标识。
- [ ] **前端红线（如改动 `apps/console`）**：单区域嵌套 ≤ 1 层、零布局重排 CSS 动画、零原生 `<select>`、零危险 HTML 注入、主包 `< 500 kB`。
- [ ] **文档与来源登记同步**：如涉及新增模块、架构边界或第三方依赖，已同步更新 `docs/MODULES.md`、`docs/HANDOFF.md`、`docs/THIRD_PARTY_AND_PROVENANCE.md` 与 `NOTICE`。
- [ ] **Apache-2.0 贡献确认**：本次提交遵循仓库根目录 `LICENSE`（Apache License, Version 2.0）第 5 条贡献条款。
