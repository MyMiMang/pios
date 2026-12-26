import assert from "node:assert/strict";
import { test } from "node:test";
import type {
  Id, IncidentId, IncidentRecord, InboxMessage, MessageId, MissionId, ModelPick,
  RoleId, Run, RunId, TaskId,
} from "@pios/contracts";
import { mergeAgentChatTurns } from "../apps/console/src/api/agent-chat-merge.ts";
import {
  buildRunDiagnosticSummary, formatRunFailureText,
} from "../apps/console/src/api/chat-format.ts";
import { emptyHostSnapshot, projectHostSnapshot } from "../apps/console/src/api/host-projection.ts";
import { mapErrorCodeToChinese } from "../apps/console/src/api/ipc-errors.ts";
import { formatIncident } from "../apps/console/src/api/supervision-format.ts";

const DEEPSEEK_LOW: ModelPick = {
  provider: "deepseek",
  model: "deepseek-flash",
  thinking: "低",
  fast: false,
};

test("1. unknown_channel gives plain Chinese guidance in chat without leaking raw code, while preserving diagnostics", () => {
  const chatText = formatRunFailureText("unknown_channel", "chat");
  const trimmedText = formatRunFailureText(" unknown_channel ", "chat");
  assert.equal(trimmedText, chatText);
  assert.match(chatText, /渠道暂时找不到/);
  assert.match(chatText, /再发一次/);
  assert.match(chatText, /输入框下方.*设置 › 模型与连接/);
  assert.doesNotMatch(chatText, /unknown_channel|未分类异常|点「重试」/);

  const diag = buildRunDiagnosticSummary({
    failureKey: "unknown_channel",
    modelLabel: "DeepSeek / deepseek-flash（低思考）",
    time: "22:46",
    runId: "c5ff6e3c-98f9-4e0e-a25f-eb1574689075",
    scope: "chat",
  });
  assert.equal(diag.stage, "模型渠道与鉴权");
  assert.equal(diag.code, "unknown_channel");
  assert.equal(diag.headline, chatText);
  assert.match(diag.copyText, /阶段：模型渠道与鉴权/);
  assert.match(diag.copyText, /失败代码：unknown_channel/);
  assert.match(diag.copyText, /说明：当前所选模型对应的渠道暂时找不到/);
});

test("2. all channel/account/routing/switching/capability runtime failure keys map to readable Chinese and accurate stages", () => {
  const chatFallback = formatRunFailureText("future_unmapped_code_xyz", "chat");
  const taskFallback = formatRunFailureText("future_unmapped_code_xyz", "task");

  const cases: readonly [string, RegExp, string][] = [
    ["unknown_channel", /渠道暂时找不到/, "模型渠道与鉴权"],
    ["channel_unavailable", /渠道暂时找不到/, "模型渠道与鉴权"],
    ["wrong_channel", /模型与渠道配置不匹配/, "模型渠道与鉴权"],
    ["wrong_provider", /模型与渠道配置不匹配/, "模型渠道与鉴权"],
    ["immutable_channel", /模型与渠道配置不匹配/, "模型渠道与鉴权"],
    ["invalid_channel", /模型与渠道配置不匹配/, "模型渠道与鉴权"],
    ["unknown_account", /账号已不存在/, "模型渠道与鉴权"],
    ["unknown_account_in_channel", /账号已不存在/, "模型渠道与鉴权"],
    ["account_unavailable", /暂时没有可用账号/, "模型渠道与鉴权"],
    ["account_switching", /正在切换账号或同步登录状态.*稍等/, "模型渠道与鉴权"],
    ["switch_pending", /另一项模型配置保存或账号切换正在提交中.*稍等/, "模型渠道与鉴权"],
    ["channel_busy", /切换账号或调整渠道配置.*稍等/, "模型渠道与鉴权"],
    ["cli_busy", /正在执行安装、登录或状态检测.*完成后再试/, "本地模型工具执行"],
    ["stale_settings", /设置刚刚有变动.*再发一次/, "模型渠道与鉴权"],
    ["stale_account", /设置刚刚有变动.*再发一次/, "模型渠道与鉴权"],
    ["stale_cli", /设置刚刚有变动.*再发一次/, "本地模型工具执行"],
    ["runtime_settings_changed_retry", /设置刚刚有变动/, "模型渠道与鉴权"],
    ["permission_mode_changed_retry", /设置刚刚有变动/, "模型渠道与鉴权"],
    ["unknown_model", /模型在渠道目录中找不到/, "模型渠道与鉴权"],
    ["invalid_model", /模型在渠道目录中找不到/, "模型渠道与鉴权"],
    ["unexpected_model", /模型在渠道目录中找不到/, "模型渠道与鉴权"],
    ["tools_unavailable", /不支持调用工具/, "模型渠道与鉴权"],
    ["cancellation_unavailable", /不支持安全中断能力/, "模型渠道与鉴权"],
    ["unsupported_fast", /未启用响应加速.*拒绝了加速参数.*关闭左下角.*响应加速/, "模型渠道与鉴权"],
    ["unsupported_level", /思考深度或加速档位/, "模型渠道与鉴权"],
    ["option_not_applied", /思考深度或加速档位/, "模型渠道与鉴权"],
    ["variant_conflict", /思考深度或加速档位/, "模型渠道与鉴权"],
    ["missing_variant", /思考深度或加速档位/, "模型渠道与鉴权"],
    ["missing_variants", /思考深度或加速档位/, "模型渠道与鉴权"],
    ["images_unavailable", /不支持识别图片/, "模型渠道与鉴权"],
    ["invalid_access_key", /访问密钥或认证方式配置无效/, "模型渠道与鉴权"],
    ["invalid_auth", /访问密钥或认证方式配置无效/, "模型渠道与鉴权"],
    ["missing_endpoint", /服务地址或模型目录配置异常/, "模型渠道与鉴权"],
    ["invalid_endpoint", /服务地址或模型目录配置异常/, "模型渠道与鉴权"],
    ["invalid_catalog", /服务地址或模型目录配置异常/, "模型渠道与鉴权"],
    ["bad_catalog", /服务地址或模型目录配置异常/, "模型渠道与鉴权"],
    ["wrong_egress", /固定代理或出口隔离配置异常/, "模型渠道与鉴权"],
    ["proxy_isolation_unavailable", /固定代理或出口隔离配置异常/, "网络与传输通道"],
    ["not_installed", /本地工具尚未安装/, "本地模型工具执行"],
    ["unknown_cli", /本地工具尚未安装/, "本地模型工具执行"],
    ["unsupported_platform", /当前电脑系统暂不支持/, "本地模型工具执行"],
    ["private_login_required", /官方账号完成登录授权/, "模型渠道与鉴权"],
    ["login_failed", /官方授权登录未能完成/, "模型渠道与鉴权"],
    ["probe_failed", /无法核实当前模型渠道/, "模型渠道与鉴权"],
    ["provider_rejected", /上游模型渠道拒绝/, "网络与传输通道"],
    ["incomplete_response", /传输途中意外截断/, "网络与传输通道"],
    ["request_too_large", /体积超出了模型渠道允许的上限/, "上下文容量检查"],
    ["response_too_large", /返回的内容超出了安全上限/, "上下文容量检查"],
    ["closing", /本机服务正在重启或收尾/, "对话执行"],
    ["runtime_closed", /本机服务正在重启或收尾/, "对话执行"],
    ["turn_failed", /模型会话未能正常完成/, "对话执行"],
    ["adapter_failed", /模型会话未能正常完成/, "对话执行"],
    ["cli_disconnected", /意外退出或重启/, "本地模型工具执行"],
    ["cli_aborted", /意外退出或重启/, "本地模型工具执行"],
    ["claude_failed", /意外退出或重启/, "本地模型工具执行"],
    ["acp_bridge_unavailable", /连接会话不兼容或已失效/, "本地模型工具执行"],
    ["bad_acp_version", /连接会话不兼容或已失效/, "本地模型工具执行"],
    ["wrong_acp_session", /连接会话不兼容或已失效/, "本地模型工具执行"],
  ];

  for (const [code, pattern, expectedStage] of cases) {
    const chatText = formatRunFailureText(code, "chat");
    const taskText = formatRunFailureText(code, "task");
    assert.notEqual(chatText, chatFallback, `${code} must not fall back in chat scope`);
    assert.notEqual(taskText, taskFallback, `${code} must not fall back in task scope`);
    assert.match(chatText, pattern, `${code} should match expected plain-Chinese pattern`);
    assert.equal(chatText.includes(code), false, `${code} must not leak raw code into chat copy`);
    assert.doesNotMatch(chatText, /未分类异常/);

    const diag = buildRunDiagnosticSummary({ failureKey: code, scope: "chat", runId: "run-map-1" });
    assert.equal(diag.stage, expectedStage, `${code} stage mismatch`);
    assert.equal(diag.code, code);
    assert.equal(diag.headline, chatText);
  }
});

test("3. unmapped failure codes never leak English codes into chat copy, while task scope and diagnostics remain compatible", () => {
  const syntheticSecret = ["sk", "synthetic", "1234567890"].join("-");
  for (const raw of ["future_routing_edge_case", "brand_new_provider_code", null, undefined, syntheticSecret]) {
    const chatText = formatRunFailureText(raw, "chat");
    assert.match(chatText, /本次回复未能顺利完成/);
    assert.match(chatText, /先确认上一条请求是否已办完/);
    assert.doesNotMatch(chatText, /未分类异常|future_routing_edge_case|brand_new_provider_code|synthetic|任务状态|点「重试」|再发一次/);

    const diag = buildRunDiagnosticSummary({
      ...(raw !== undefined ? { failureKey: raw } : {}),
      scope: "chat",
      runId: "run-unmapped-1",
    });
    assert.equal(diag.headline, chatText);
    assert.doesNotMatch(diag.headline, /future_routing_edge_case|brand_new_provider_code|synthetic/);
  }
  const secretDiag = buildRunDiagnosticSummary({ failureKey: syntheticSecret, scope: "chat", runId: "run-unmapped-sec" });
  assert.equal(secretDiag.code, "unknown");

  const knownUnmappedDiag = buildRunDiagnosticSummary({
    failureKey: "future_routing_edge_case",
    scope: "chat",
    runId: "run-unmapped-2",
  });
  assert.equal(knownUnmappedDiag.code, "future_routing_edge_case");
  assert.match(knownUnmappedDiag.copyText, /失败代码：future_routing_edge_case/);
  assert.doesNotMatch(knownUnmappedDiag.headline, /future_routing_edge_case/);

  // Task scope preserves existing diagnostic code fallback compatibility
  const taskUnknown = formatRunFailureText("custom_tool_error", "task");
  assert.equal(formatRunFailureText("custom_tool_error"), taskUnknown);
  assert.match(taskUnknown, /custom_tool_error/);
});

test("4. front-desk projection, agent chat merge, incident summary, and IPC not_found handle unknown_channel cleanly", () => {
  const snap = emptyHostSnapshot();
  const msgId = "msg-unknown-ch-1" as MessageId;
  const runId = "c5ff6e3c-98f9-4e0e-a25f-eb1574689075" as RunId;
  const failedRun: Run = {
    id: runId,
    target: { kind: "chat", messageId: msgId },
    targetRev: 1,
    missionId: null,
    missionEpoch: null,
    roleId: snap.executive.id,
    roleVersionId: snap.executive.profileHead,
    attempt: 1,
    execSessionId: "sess-ds-1" as Id<"session">,
    workspace: "ws-ds-1" as Id<"workspace">,
    modelSnapshot: DEEPSEEK_LOW,
    state: "failed",
    checkpoint: null,
    pendingUnknownEffects: [],
    reconciliation: null,
    failureKey: "unknown_channel",
    consecutiveFailures: 1,
    createdAt: 1700000000000,
  };
  const msg: InboxMessage = {
    id: msgId,
    clientId: "cid-ds-1",
    requestHash: "hash-ds-1",
    segmentId: snap.company.segmentId,
    ephemeral: false,
    replyToId: null,
    targetMissionId: null,
    targetEpoch: null,
    executiveRoleVersionId: snap.executive.profileHead,
    executiveModelSnapshot: DEEPSEEK_LOW,
    content: "帮我看下当前状态",
    attachments: [],
    createdAt: 1700000000000,
  };

  const proj = projectHostSnapshot({
    initialized: true,
    snapshot: { ...snap, messages: [msg] },
    runtimeView: null,
    cliStatus: null,
    toolPolicy: null,
    toolCapabilities: null,
    hostDriverStatus: null,
    importedFiles: [],
    skills: [],
    skillCatalog: null,
    mcpExtensions: [],
    ruleBook: null,
    evolution: null,
    workerScenes: [],
    releasedSummaries: {},
    artifacts: [],
    missionTrees: {},
    completedTrees: {},
    messageResults: { [msgId]: { runs: [failedRun], outputs: [] } },
  });
  const errBubble = proj.chat.find(c => c.id === `err-${msgId}`);
  assert.ok(errBubble, "front-desk chat should render failed run bubble");
  assert.equal(errBubble.isError, true);
  assert.match(errBubble.text, /渠道暂时找不到/);
  assert.doesNotMatch(errBubble.text, /unknown_channel|未分类异常/);
  assert.equal(errBubble.failureKey, "unknown_channel");
  assert.equal(errBubble.diagnosticSummary?.stage, "模型渠道与鉴权");
  assert.equal(errBubble.diagnosticSummary?.code, "unknown_channel");

  const merged = mergeAgentChatTurns({
    mode: "role",
    role: snap.executive,
    snapshot: { ...snap, messages: [msg] },
    history: [{ message: msg, result: { runs: [failedRun], outputs: [] } }],
    streams: [],
    directTurns: [],
  });
  assert.equal(merged.length, 1);
  assert.equal(merged[0]?.isError, true);
  assert.match(merged[0]?.errorText ?? "", /渠道暂时找不到/);
  assert.doesNotMatch(merged[0]?.errorText ?? "", /unknown_channel|未分类异常/);

  // Incident summary must not echo bare internal RuntimeError code in detail.reason
  const inc: IncidentRecord = {
    id: "inc-unknown-ch" as IncidentId,
    missionId: "mis-1" as MissionId,
    taskId: "task-1" as TaskId,
    runId,
    ownerRoleId: "role-sp" as RoleId,
    supervisorRoleId: "role-head" as RoleId,
    kind: "run_failed",
    severity: "error",
    failureKey: "unknown_channel",
    detail: { reason: "unknown_channel" },
    state: "open",
    resolutionNote: null,
    escalatedTo: null,
    createdAt: 1000,
    updatedAt: 1000,
    resolvedAt: null,
  };
  const formattedInc = formatIncident(inc, {});
  assert.match(formattedInc.summaryText, /渠道暂时找不到/);
  assert.doesNotMatch(formattedInc.summaryText, /unknown_channel|原因：/);
  assert.doesNotMatch(formattedInc.summaryText, /累计发生/);

  // IPC not_found copy for channel/model management contexts
  for (const ctx of ["runtime_settings", "channel_remove", "company_models"] as const) {
    assert.match(mapErrorCodeToChinese("not_found", ctx), /模型渠道或账号/);
  }
});

test("incident summary hides internal reasons but keeps repeat counts", () => {
  const incident: IncidentRecord = {
    id: "inc-repeated-route" as IncidentId,
    missionId: "mis-1" as MissionId,
    taskId: null,
    runId: "c5ff6e3c-98f9-4e0e-a25f-eb1574689075" as RunId,
    ownerRoleId: "role-sp" as RoleId,
    supervisorRoleId: "role-head" as RoleId,
    kind: "run_failed",
    severity: "error",
    failureKey: "unknown_channel",
    detail: {},
    state: "open",
    resolutionNote: null,
    escalatedTo: null,
    createdAt: 1000,
    updatedAt: 1000,
    resolvedAt: null,
  };
  for (const reason of ["unknown_channel", "route.missing"]) {
    const { summaryText } = formatIncident({ ...incident, detail: { reason, occurrences: 3 } }, {});
    assert.match(summaryText, /渠道暂时找不到.*累计发生 3 次/);
    assert.doesNotMatch(summaryText, /unknown_channel|route\.missing|原因：/);
  }
  const { summaryText } = formatIncident({
    ...incident, detail: { reason: "账号已移除", occurrences: 3 },
  }, {});
  assert.match(summaryText, /原因：账号已移除.*累计发生 3 次/);
});
