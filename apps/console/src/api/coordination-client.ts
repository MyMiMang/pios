import type {
  AsyncTaskView, BusinessCommand, BusinessReply, ChatLane, ChatRouteSettings, ChatRoutesView,
  ChatTarget, Diagnosis, Id, InboxMessage, IncidentId, MessageId, MessageResult, MissionId,
  ModelPick, RoleId, RoleView, RunId, SegmentId, Task, TaskId, ToolTraceQuery, ToolTraceRecord,
  UtcMillis, VersionId, WorkProgress,
} from "@pios/contracts";
import type { CommandErrorContext } from "./ipc-errors.ts";
import type { ConsoleProjection } from "./types.ts";

export interface ChatHistoryEntry {
  readonly message: InboxMessage;
  readonly result: MessageResult;
}

export interface CoordinationTransport {
  getChatRoutes(): Promise<ChatRoutesView>;
  setChatRoutes(
    expectedRev: number,
    routes: Pick<ChatRouteSettings, "front" | "brain">,
  ): Promise<ChatRoutesView>;
  getChatHistory(
    target: Readonly<{ readonly kind: ChatLane }>,
    opts: { readonly segmentId: SegmentId; readonly limit?: number; readonly before?: MessageId },
  ): Promise<readonly ChatHistoryEntry[]>;
  getChatHistory(
    target: Readonly<{ readonly kind: "role"; readonly roleId: RoleId }>,
    opts?: { readonly segmentId?: SegmentId; readonly limit?: number; readonly before?: MessageId },
  ): Promise<readonly ChatHistoryEntry[]>;
  listToolTraces(query?: ToolTraceQuery): Promise<readonly ToolTraceRecord[]>;
  listWorkProgress(segmentId: SegmentId): Promise<readonly WorkProgress[]>;
  cancelAsyncTask(id: string): Promise<AsyncTaskView>;
  listDiagnoses(limit?: number): Promise<readonly Diagnosis[]>;
  reviewDiagnosis(id: string, status: "reviewed" | "dismissed"): Promise<Diagnosis>;
  ownerRetryTask(
    taskId: TaskId,
    opts?: { readonly selection?: ModelPick; readonly note?: string },
  ): Promise<Readonly<{ task: Task; role: RoleView | null }>>;
  ownerResolveIncident(
    incidentId: IncidentId,
    note?: string,
  ): Promise<Readonly<{ id: IncidentId; state: "resolved"; resolutionNote: string; resolvedAt: UtcMillis }>>;
}

type CallBusinessFn = <C extends BusinessCommand>(
  command: C,
  context?: CommandErrorContext,
) => Promise<BusinessReply<C>>;

export function createHostCoordination(callBusiness: CallBusinessFn): CoordinationTransport {
  return {
    getChatRoutes: () => callBusiness({ kind: "chat.routes.get" }),
    setChatRoutes: (expectedRev, routes) =>
      callBusiness({ kind: "chat.routes.set", expectedRev, routes }),
    getChatHistory(
      target: ChatTarget,
      opts?: { readonly segmentId?: SegmentId; readonly limit?: number; readonly before?: MessageId },
    ) {
      if (target.kind === "role") {
        return callBusiness({
          kind: "chat.history",
          target,
          ...(opts?.segmentId ? { segmentId: opts.segmentId } : {}),
          ...(opts?.limit !== undefined ? { limit: opts.limit } : {}),
          ...(opts?.before ? { before: opts.before } : {}),
        });
      }
      if (!opts?.segmentId) return Promise.resolve([]);
      return callBusiness({
        kind: "chat.history",
        target,
        segmentId: opts.segmentId,
        ...(opts.limit !== undefined ? { limit: opts.limit } : {}),
        ...(opts.before ? { before: opts.before } : {}),
      });
    },
    listToolTraces: query =>
      callBusiness({
        kind: "tool.traces",
        ...(query?.roleId ? { roleId: query.roleId } : {}),
        ...(query?.messageId ? { messageId: query.messageId } : {}),
        ...(query?.missionId ? { missionId: query.missionId } : {}),
        ...(query?.limit !== undefined ? { limit: query.limit } : {}),
      }),
    listWorkProgress: segmentId => callBusiness({ kind: "work.progress", segmentId }),
    cancelAsyncTask: id => callBusiness({ kind: "async_task.cancel", id }),
    listDiagnoses: limit =>
      callBusiness({
        kind: "diagnosis.list",
        ...(limit !== undefined ? { limit } : {}),
      }),
    reviewDiagnosis: (id, status) => callBusiness({ kind: "diagnosis.review", id, status }),
    ownerRetryTask: (taskId, opts) =>
      callBusiness({
        kind: "task.owner.retry",
        taskId,
        ...(opts?.selection ? { selection: opts.selection } : {}),
        ...(opts?.note?.trim() ? { note: opts.note.trim() } : {}),
      }),
    ownerResolveIncident: (incidentId, note) =>
      callBusiness({
        kind: "incident.owner.resolve",
        incidentId,
        ...(note?.trim() ? { note: note.trim() } : {}),
      }),
  };
}

function clonePick(pick: ModelPick): ModelPick {
  return {
    provider: pick.provider,
    model: pick.model,
    thinking: pick.thinking,
    fast: Boolean(pick.fast),
  };
}

export function createDemoCoordination(deps: {
  readonly get: () => ConsoleProjection;
}): CoordinationTransport & { readonly reset: () => void } {
  let routeRev = 1;
  let frontRoute: ModelPick | null = null;
  let brainRoute: ModelPick | null = null;
  let demoTraces: readonly ToolTraceRecord[] = [];
  let demoAsyncTasks: readonly AsyncTaskView[] = [];
  let demoDiagnoses: readonly Diagnosis[] = [];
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
    const firstMissionId = (proj.snapshot.missions[0]?.id ?? null) as MissionId | null;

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
  };

  const buildRoutesView = (): ChatRoutesView => {
    const main = clonePick(deps.get().snapshot.executive.profile.modelRoute);
    return {
      rev: routeRev,
      front: frontRoute ? clonePick(frontRoute) : null,
      brain: brainRoute ? clonePick(brainRoute) : null,
      effective: {
        front: frontRoute ? clonePick(frontRoute) : main,
        brain: brainRoute ? clonePick(brainRoute) : main,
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
          `目前核心资料都已就位。我正按组里约定的核查清单逐项核对关键时间与细节，有任何需要补充的材料或新要求，直接在这里发我文件或留言就行。`,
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
      seeded = false;
      demoTraces = [];
      demoAsyncTasks = [];
      demoDiagnoses = [];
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
      if (!updated) {
        throw new Error("Async task not found");
      }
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
      const proj = deps.get();
      const existing = proj.snapshot.tasks.find(t => t.id === taskId);
      if (!existing) throw new Error("Task not found");
      const task: Task = { ...existing, state: "queued" };
      let updatedRole: RoleView | null = null;
      if (opts?.selection) {
        const targetRoleId = existing.effectiveOwnerRoleId ?? existing.ownerRoleId;
        for (const d of proj.snapshot.departments) {
          const r = d.head.id === targetRoleId
            ? d.head
            : d.specialists.find(s => s.id === targetRoleId);
          if (r) {
            updatedRole = { ...r, profile: { ...r.profile, modelRoute: clonePick(opts.selection) } };
            break;
          }
        }
      }
      return { task, role: updatedRole };
    },
    async ownerResolveIncident(incidentId, note) {
      ensureSeeded();
      return {
        id: incidentId,
        state: "resolved",
        resolutionNote: note?.trim() || "已由老板确认并关闭",
        resolvedAt: Date.now() as UtcMillis,
      };
    },
  };
}
