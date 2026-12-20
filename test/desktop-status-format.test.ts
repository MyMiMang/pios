import assert from "node:assert/strict";
import { test } from "node:test";
import { formatEngineCapabilityText } from "../apps/console/src/api/tools-admin-format.ts";

const diagnostic = "内部诊断：测试专用 /private/example?token=fixture";
const unavailableCases = [
  ["desktop_runtime_missing", "缺少运行工具", /安装/],
  ["desktop_unchecked", "自动检查中", /自动开机|确认助理电脑环境/],
  ["desktop_daemon_unavailable", "服务不可用", /启动|打开/],
  ["desktop_image_not_configured", "缺桌面镜像", /下载/],
  ["desktop_running", "已开机", /员工暂时无法操作/],
] as const;

for (const [reason, badge, guidance] of unavailableCases) {
  test(`助理电脑：${badge}不等于员工可用`, () => {
    const result = formatEngineCapabilityText("assistantDesktop", { available: false, reason, detail: diagnostic });
    assert.equal(result.available, false);
    assert.notEqual(result.tone, "ok");
    assert.equal(result.badge, badge);
    assert.match(result.detail, guidance);
    assert.doesNotMatch(result.detail, /desktop_|内部诊断|private|fixture/);
  });
}

test("助理电脑：待机就绪可由派司按需自动开机，且绝不回显宿主诊断", () => {
  const result = formatEngineCapabilityText("assistantDesktop", {
    available: false,
    reason: "desktop_ready",
    detail: diagnostic,
  });
  assert.equal(result.available, true);
  assert.equal(result.tone, "ok");
  assert.equal(result.badge, "待机就绪");
  assert.match(result.detail, /自动开机/);
  assert.doesNotMatch(result.detail, /desktop_|内部诊断|private|fixture/);
});

test("能力已就绪时以可用标记为准，不显示宿主诊断", () => {
  for (const reason of [null, "desktop_running"]) {
    const result = formatEngineCapabilityText("assistantDesktop", { available: true, reason, detail: diagnostic });
    assert.equal(result.available, true);
    assert.equal(result.tone, "ok");
    assert.equal(result.badge, "已就绪");
    assert.doesNotMatch(result.detail, /内部诊断|fixture|暂时无法/);
  }
});

test("缺失或未知状态不猜测原因，也不回显任何原文", () => {
  const fallback = formatEngineCapabilityText("assistantDesktop", null);
  assert.equal(fallback.available, false);
  assert.equal(fallback.tone, "muted");
  assert.equal(fallback.badge, "暂不可用");
  assert.match(fallback.detail, /无法确认|不能确认/);
  for (const reason of [null, "desktop_unavailable", "desktop_future", diagnostic, "__proto__"]) {
    assert.deepEqual(formatEngineCapabilityText("assistantDesktop", { available: false, reason, detail: diagnostic }), fallback);
  }
});
