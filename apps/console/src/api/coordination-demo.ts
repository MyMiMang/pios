import type {
  AsyncTaskView, ChatRoutesView, ChatTarget, Diagnosis, Id, MessageId, MissionId, ModelPick,
  RoleId, RunId, TaskId, ToolTraceRecord, VersionId, WorkProgress,
  WorktreeDiffView, WorktreeMergeView, WorktreeRollbackView, WorktreeSummary,
} from "@pios/contracts";
import type { ChatHistoryEntry, CoordinationTransport } from "./coordination-client.ts";
import { demoOwnerResolveIncident, demoOwnerRetryTask } from "./demo-owner-supervision.ts";
import type { ConsoleProjection } from "./types.ts";

function clonePick(pick: ModelPick): ModelPick {
  return {
    provider: pick.provider,
    model: pick.model,
    thinking: pick.thinking,
    fast: Boolean(pick.fast),
  };
}

export interface DemoVoiceRouteSnapshot {
  readonly voiceFast: ModelPick | null;
  readonly voiceSlow: ModelPick | null;
}

const demoVoiceRoutesByCompany = new Map<string, DemoVoiceRouteSnapshot>();

export function getDemoVoiceRoutes(companyId: string): DemoVoiceRouteSnapshot | null {
  return demoVoiceRoutesByCompany.get(companyId) ?? null;
}

interface DemoWorktreeRecord {
  summary: WorktreeSummary;
  readonly branchHead: string;
  readonly changedFiles: readonly string[];
  readonly diffStat: string;
  readonly diff: string;
}

export function createDemoCoordination(deps: {
  readonly get: () => ConsoleProjection;
}): CoordinationTransport & { readonly reset: () => void } {
  let routeRev = 1;
  let frontRoute: ModelPick | null = null;
  let brainRoute: ModelPick | null = null;
  let voiceFastRoute: ModelPick | null = null;
  let voiceSlowRoute: ModelPick | null = null;
  let demoTraces: readonly ToolTraceRecord[] = [];
  let demoAsyncTasks: readonly AsyncTaskView[] = [];
  let demoDiagnoses: readonly Diagnosis[] = [];
  let demoWorktrees: DemoWorktreeRecord[] = [];
  let seeded = false;

  const ensureSeeded = () => {
    if (seeded) return;
    seeded = true;
    const proj = deps.get();
    const now = Date.now();
    const execId = proj.snapshot.executive.id;
    const segId = proj.snapshot.company.segmentId;
    const firstDept = proj.snapshot.departments[0];
    const firstSp = firstDept?.specialists[0];
    const firstMsgId = (proj.chat.find(c => c.messageId)?.messageId ?? "demo-msg-1") as MessageId;
    const firstMission = proj.snapshot.missions[0] ?? null;
    const firstMissionId = (firstMission?.id ?? null) as MissionId | null;

    demoTraces = [
      {
        seq: 1,
        kind: "tool.end",
        runId: "demo-run-gm-1" as RunId,
        attempt: 1,
        missionId: null,
        messageId: firstMsgId,
        roleId: execId,
        roleTitle: "派司",
        segmentId: segId,
        chatLane: "front",
        callId: "demo-call-1",
        tool: "pi.memory_recall",
        argsSummary: "查询历史发布会排期与偏好规矩",
        status: "ok",
        outputPreview: "命中 2 条历史偏好：对外文档先给中文大白话摘要；时间排期务必查重。",
        durationMs: 420,
        startedAt: now - 140_000,
        text: "",
      },
      {
        seq: 2,
        kind: "tool.end",
        runId: "demo-run-gm-1" as RunId,
        attempt: 1,
        missionId: firstMissionId,
        messageId: firstMsgId,
        roleId: execId,
        roleTitle: "派司",
        segmentId: segId,
        chatLane: "brain",
        callId: "demo-call-2",
        tool: "mission.open",
        argsSummary: "立项并安排活动策划小组并行推进",
        status: "ok",
        outputPreview: "已指派活动策划组长与场馆排期专员开工。",
        durationMs: 860,
        startedAt: now - 138_000,
        text: "",
      },
      {
        seq: 3,
        kind: "tool.end",
        runId: "demo-run-brain-1" as RunId,
        attempt: 1,
        missionId: null,
        messageId: "demo-brain-1" as MessageId,
        roleId: execId,
        roleTitle: "总控大脑",
        segmentId: segId,
        chatLane: "brain",
        callId: "demo-call-brain-1",
        tool: "pi.missions.list",
        argsSummary: "汇总春季发布会与运营复盘两条线的关键时间节点",
        status: "ok",
        outputPreview: "已读取 2 个进行中项目节点：场馆搭建集中在 4 月 17–18 日，建议供应商终审提前至 4 月 14 日前收口。",
        durationMs: 540,
        startedAt: now - 236_000,
        text: "",
      },
      ...(firstDept ? [{
        seq: 4,
        kind: "tool.end" as const,
        runId: "demo-run-head-1" as RunId,
        attempt: 1,
        missionId: firstMissionId,
        messageId: (`demo-role-hist-${firstDept.head.id}`) as MessageId,
        roleId: firstDept.head.id,
        roleTitle: firstDept.head.profile.title,
        segmentId: segId,
        callId: "demo-call-head-1",
        tool: "department.view",
        argsSummary: "核查发布小组 3 位成员当前进度与排期冲突",
        status: "ok" as const,
        outputPreview: "已确认加派复核员正在二次校验，彩排与搭建时段已错开。",
        durationMs: 390,
        startedAt: now - 176_000,
        text: "" as const,
      }] : []),
      ...(firstSp ? [
        {
          seq: 5,
          kind: "tool.end" as const,
          runId: "demo-run-sp-1" as RunId,
          attempt: 1,
          missionId: firstMissionId,
          messageId: (`demo-role-hist-${firstSp.id}`) as MessageId,
          roleId: firstSp.id,
          roleTitle: firstSp.profile.title,
          segmentId: segId,
          callId: "demo-call-3",
          tool: "pi.read",
          argsSummary: "核对上海展馆 B 馆春季档期表.md",
          status: "ok" as const,
          outputPreview: "已确认 4 月 18 日下午场与彩排时间窗无冲突。",
          durationMs: 610,
          startedAt: now - 175_000,
          text: "" as const,
        },
        {
          seq: 6,
          kind: "tool.end" as const,
          runId: "demo-run-sp-1" as RunId,
          attempt: 1,
          missionId: firstMissionId,
          messageId: (`demo-role-hist-${firstSp.id}`) as MessageId,
          roleId: firstSp.id,
          roleTitle: firstSp.profile.title,
          segmentId: segId,
          callId: "demo-call-4",
          tool: "browser.read",
          argsSummary: "查验上海展馆 B 馆 4 月 17 日晚间搭台许可",
          status: "ok" as const,
          outputPreview: "B 馆支持 4 月 17 日 18:00 提前进场搭建，彩排可延后至次日 10:00。",
          durationMs: 890,
          startedAt: now - 174_000,
          text: "" as const,
        },
      ] : []),
    ];

    demoAsyncTasks = [
      {
        id: "demo-async-1",
        segmentId: segId,
        messageId: firstMsgId,
        kind: "workspace_search",
        phase: "reading",
        title: "核对春季发布会物料与预算清单",
        createdAt: now - 14_000,
        elapsedMs: 14_000,
        summary: null,
      },
    ];

    const headId = (firstDept?.head.id ?? execId) as RoleId;
    demoDiagnoses = [
      {
        id: "diag-demo-1",
        createdAt: now - 3600_000 * 3,
        runId: "demo-run-1" as RunId,
        roleId: firstSp?.id ?? execId,
        category: "operation",
        signal: "friction",
        summary: "检索展馆档期网页时首次加载稍慢，重试一次后已顺利拿到全部场次信息。",
        proposal: null,
      },
      {
        id: "diag-demo-2",
        createdAt: now - 3600_000 * 2,
        runId: "demo-run-2" as RunId,
        roleId: headId,
        category: "experience",
        signal: "blocker",
        summary: "汇总多份活动排期草稿时，先统一采用「月/日 时段」格式能减少跨成员核对反复。",
        proposal: null,
      },
      {
        id: "diag-demo-3",
        createdAt: now - 1800_000,
        runId: "demo-run-3" as RunId,
        roleId: execId,
        category: "design",
        signal: "friction",
        summary: "用户在没有绑定工作目录时希望直接从聊天发起常设小组创建，建议保留轻量直连入口。",
        proposal: {
          title: "支持无工作目录场景一键拉起小组预配卡",
          suggestion: "聊天内识别常设小组建议时直接呈现可编辑预配卡，避免先强制配置工作目录打断思路。",
          status: "pending",
        },
      },
    ];

    demoWorktrees = firstMission ? [
      {
        summary: {
          taskId: "demo-wt-task-1" as TaskId,
          missionId: firstMission.id,
          missionTitle: firstMission.title,
          taskTitle: "补充发布会倒计时与排期校验逻辑",
          departmentName: firstDept?.name ?? "产品研发组",
          branch: "pios/task/schedule-check",
          baseCommit: "a1b2c3d4e5f6",
          repoRoot: "/demo/workspace",
          merged: false,
          mergeCommit: null,
          rollbackRef: null,
          hasWorktree: true,
        },
        branchHead: "f9e8d7c6b5a4",
        changedFiles: ["src/schedule/check.ts"],
        diffStat: " src/schedule/check.ts | 4 +++-\n 1 file changed, 3 insertions(+), 1 deletion(-)",
        diff: [
          "diff --git a/src/schedule/check.ts b/src/schedule/check.ts",
          "index 1122334..5566778 100644",
          "--- a/src/schedule/check.ts",
          "+++ b/src/schedule/check.ts",
          "@@ -10,4 +10,6 @@ export function checkVenueOverlap(slots: readonly Slot[]) {",
          "-  return slots.length > 0;",
          "+  const sorted = [...slots].sort((a, b) => a.start - b.start);",
          "+  return sorted.every((slot, i) => i === 0 || sorted[i - 1].end <= slot.start);",
          " }",
        ].join("\n"),
      },
    ] : [];
  };

  const syncVoiceRouteStore = () => {
    const companyId = deps.get().snapshot.company.id;
    demoVoiceRoutesByCompany.set(companyId, {
      voiceFast: voiceFastRoute ? clonePick(voiceFastRoute) : null,
      voiceSlow: voiceSlowRoute ? clonePick(voiceSlowRoute) : null,
    });
  };

  const buildRoutesView = (): ChatRoutesView => {
    const main = clonePick(deps.get().snapshot.executive.profile.modelRoute);
    const vf = voiceFastRoute ? clonePick(voiceFastRoute) : null;
    const vs = voiceSlowRoute ? clonePick(voiceSlowRoute) : null;
    return {
      rev: routeRev,
      front: frontRoute ? clonePick(frontRoute) : null,
      brain: brainRoute ? clonePick(brainRoute) : null,
      voiceFast: vf,
      voiceSlow: vs,
      effective: {
        front: frontRoute ? clonePick(frontRoute) : main,
        brain: brainRoute ? clonePick(brainRoute) : main,
        voiceFast: vf,
        voiceSlow: vs,
      },
    };
  };

  const buildDemoHistory = (target: ChatTarget): readonly ChatHistoryEntry[] => {
    const proj = deps.get();
    const now = Date.now();
    const segId = proj.snapshot.company.segmentId;
    const model = proj.snapshot.executive.profile.modelRoute;
    const mkEntry = (
      id: string,
      roleVer: VersionId,
      roleId: RoleId,
      prompt: string,
      reply: string,
      agoMs: number,
      chatLane?: "front" | "brain",
    ): ChatHistoryEntry => {
      const msgId = id as MessageId;
      const runId = `run-${id}` as RunId;
      const createdAt = now - agoMs;
      return {
        message: {
          id: msgId,
          clientId: `cid-${id}`,
          requestHash: `hash-${id}`,
          segmentId: segId,
          ephemeral: false,
          replyToId: null,
          targetMissionId: null,
          targetEpoch: null,
          executiveRoleVersionId: roleVer,
          executiveModelSnapshot: model,
          content: prompt,
          attachments: [],
          createdAt,
          ...(chatLane ? { chatLane } : {}),
        },
        result: {
          runs: [{
            id: runId,
            target: { kind: "chat", messageId: msgId },
            targetRev: 1,
            missionId: null,
            missionEpoch: null,
            roleId,
            roleVersionId: roleVer,
            attempt: 1,
            execSessionId: "demo-sess" as Id<"session">,
            workspace: "demo-ws" as Id<"workspace">,
            modelSnapshot: model,
            state: "succeeded",
            checkpoint: null,
            pendingUnknownEffects: [],
            reconciliation: null,
            failureKey: null,
            consecutiveFailures: 0,
            createdAt,
          }],
          outputs: [{
            runId,
            messageId: msgId,
            missionId: null,
            text: reply,
            createdAt: createdAt + 1200,
            receipt: {
              route: {
                selected: model,
                sent: model,
                transport: "demo",
                providerReportedModel: model.model,
                fast: { requested: false, dispatched: false, observed: "standard" },
                accountScope: "demo" as Id<"profile">,
                accountGeneration: 1,
                endpointRef: "demo" as Id<"endpoint">,
              },
              usage: { inputTokens: 1420, outputTokens: 210, cachedInputTokens: 1080 },
              calls: 1,
              observations: [],
            },
          }],
        },
      };
    };

    if (target.kind === "brain") {
      return [
        mkEntry(
          "demo-brain-1",
          proj.snapshot.executive.profileHead,
          proj.snapshot.executive.id,
          "帮我从整体上看一下春季发布会和供应商核查两条线有没有资源撞车。",
          "我已通盘对比两条线的关键节点：\n\n1. **场馆搭建与彩排**：集中在 4 月 17 日晚至 4 月 18 日全天，由活动策划小组主导。\n2. **供应商资质终审**：建议提前到 4 月 14 日前收口，不与主会场搭建重叠。\n\n如需我直接向对应组长发协同指令，在这里告诉我即可。",
          240_000,
          "brain",
        ),
      ];
    }

    if (target.kind === "role") {
      const role = proj.snapshot.departments
        .flatMap(d => [d.head, ...d.specialists])
        .find(r => r.id === target.roleId);
      if (!role) return [];
      return [
        mkEntry(
          `demo-role-hist-${role.id}`,
          role.profileHead,
          role.id,
          `你这边目前「${role.profile.title}」手头最关键的进展是什么？`,
          "目前核心资料都已就位。我正按组里约定的核查清单逐项核对关键时间与细节，有任何需要补充的材料或新要求，直接在这里发我文件或留言就行。",
          180_000,
        ),
      ];
    }

    return [];
  };

  return {
    reset() {
      routeRev = 1;
      frontRoute = null;
      brainRoute = null;
      voiceFastRoute = null;
      voiceSlowRoute = null;
      demoVoiceRoutesByCompany.delete(deps.get().snapshot.company.id);
      seeded = false;
      demoTraces = [];
      demoAsyncTasks = [];
      demoDiagnoses = [];
      demoWorktrees = [];
    },
    async getChatRoutes() {
      ensureSeeded();
      return buildRoutesView();
    },
    async setChatRoutes(_expectedRev, routes) {
      ensureSeeded();
      routeRev += 1;
      frontRoute = routes.front ? clonePick(routes.front) : null;
      brainRoute = routes.brain ? clonePick(routes.brain) : null;
      if ("voiceFast" in routes) voiceFastRoute = routes.voiceFast ? clonePick(routes.voiceFast) : null;
      if ("voiceSlow" in routes) voiceSlowRoute = routes.voiceSlow ? clonePick(routes.voiceSlow) : null;
      syncVoiceRouteStore();
      return buildRoutesView();
    },
    async getChatHistory(target) {
      ensureSeeded();
      return buildDemoHistory(target);
    },
    async listToolTraces(query) {
      ensureSeeded();
      return demoTraces.filter(t => {
        if (query?.roleId && t.roleId !== query.roleId) return false;
        if (query?.messageId && t.messageId !== query.messageId) return false;
        if (query?.missionId && t.missionId !== query.missionId) return false;
        return true;
      }).slice(-(query?.limit ?? 100));
    },
    async listWorkProgress(segmentId) {
      ensureSeeded();
      const proj = deps.get();
      const now = Date.now();
      const out: WorkProgress[] = demoAsyncTasks.map(task => ({
        kind: "async",
        task: task.phase === "reading" || task.phase === "queued" || task.phase === "summarizing"
          ? { ...task, elapsedMs: Math.max(task.elapsedMs, now - task.createdAt) }
          : task,
      }));
      for (const m of proj.snapshot.missions) {
        if (m.controlState === "completed" || m.controlState === "cancelled") continue;
        const active = m.controlState === "active";
        out.push({
          kind: "department",
          task: {
            runId: `demo-run-${m.id}` as RunId,
            missionId: m.id,
            taskId: `demo-task-${m.id}` as TaskId,
            segmentId,
            messageId: m.sourceMessageId,
            title: m.title,
            phase: m.controlState === "paused" ? "paused" : "running",
            startedAt: now - 42_000,
            elapsedMs: 42_000,
            summary: null,
            missionState: m.controlState,
            active,
          },
        });
      }
      return out;
    },
    async cancelAsyncTask(id) {
      ensureSeeded();
      let updated: AsyncTaskView | null = null;
      demoAsyncTasks = demoAsyncTasks.map(t => {
        if (t.id !== id) return t;
        updated = {
          ...t,
          phase: "cancelled",
          summary: { title: t.title ?? "后台检索", preview: "已按你的要求停止这项后台任务。", status: "cancelled" },
        };
        return updated;
      });
      if (!updated) throw new Error("Async task not found");
      return updated;
    },
    async listDiagnoses(limit) {
      ensureSeeded();
      return limit ? demoDiagnoses.slice(0, limit) : demoDiagnoses;
    },
    async reviewDiagnosis(id, status) {
      ensureSeeded();
      let found: Diagnosis | null = null;
      demoDiagnoses = demoDiagnoses.map(d => {
        if (d.id !== id || !d.proposal) return d;
        found = { ...d, proposal: { ...d.proposal, status } };
        return found;
      });
      if (!found) {
        const existing = demoDiagnoses.find(d => d.id === id);
        if (existing) return existing;
        throw new Error("Diagnosis not found");
      }
      return found;
    },
    async ownerRetryTask(taskId, opts) {
      ensureSeeded();
      return demoOwnerRetryTask(deps.get(), taskId, opts);
    },
    async ownerResolveIncident(incidentId, note) {
      ensureSeeded();
      return demoOwnerResolveIncident(deps.get(), incidentId, note);
    },
    async listWorktrees(missionId) {
      ensureSeeded();
      return demoWorktrees
        .filter(item => !missionId || item.summary.missionId === missionId)
        .map(item => item.summary);
    },
    async diffWorktree(taskId, maxDiffBytes): Promise<WorktreeDiffView> {
      ensureSeeded();
      const rec = demoWorktrees.find(item => item.summary.taskId === taskId);
      if (!rec) throw new Error("Task has no Git worktree");
      const truncated = maxDiffBytes !== undefined && rec.diff.length > maxDiffBytes;
      return {
        taskId,
        missionId: rec.summary.missionId,
        branch: rec.summary.branch,
        baseCommit: rec.summary.baseCommit,
        branchHead: rec.branchHead,
        changedFiles: rec.changedFiles,
        diffStat: rec.diffStat,
        diff: truncated ? rec.diff.slice(0, maxDiffBytes) : rec.diff,
        truncated,
        merged: rec.summary.merged,
        mergeCommit: rec.summary.mergeCommit,
        rollbackRef: rec.summary.rollbackRef,
      };
    },
    async mergeWorktree(taskId): Promise<WorktreeMergeView> {
      ensureSeeded();
      const rec = demoWorktrees.find(item => item.summary.taskId === taskId);
      if (!rec) throw new Error("Task has no Git worktree");
      if (rec.summary.merged) {
        return {
          taskId,
          merged: true,
          alreadyMerged: true,
          ...(rec.summary.mergeCommit ? { mergeCommit: rec.summary.mergeCommit } : {}),
          rollbackRef: rec.summary.rollbackRef,
          conflicts: [],
        };
      }
      const mergeCommit = "c0ffee123456";
      const rollbackRef = "refs/pios/rollback/demo-wt-task-1";
      rec.summary = { ...rec.summary, merged: true, mergeCommit, rollbackRef };
      return {
        taskId,
        merged: true,
        mergeCommit,
        rollbackRef,
        changedFiles: rec.changedFiles,
        conflicts: [],
      };
    },
    async rollbackWorktree(taskId): Promise<WorktreeRollbackView> {
      ensureSeeded();
      const rec = demoWorktrees.find(item => item.summary.taskId === taskId);
      if (!rec || !rec.summary.merged || !rec.summary.rollbackRef) {
        throw new Error("Task has no recorded merge rollback ref");
      }
      const rollbackRef = rec.summary.rollbackRef;
      rec.summary = { ...rec.summary, merged: false, mergeCommit: null };
      return {
        taskId,
        rolledBackTo: rec.summary.baseCommit,
        rollbackRef,
      };
    },
  };
}
