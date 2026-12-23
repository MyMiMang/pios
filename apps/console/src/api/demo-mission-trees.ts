import type {
  ApprovalId, ConsoleSnapshot, Id, IncidentId, MissionId, MissionTree, ModelPick, RoleId, Run, RunId,
  RunOutput, Task, TaskId, VersionId,
} from "@pios/contracts";

function makeDemoReceipt(pick: ModelPick): RunOutput["receipt"] {
  const fast = { requested: Boolean(pick.fast), dispatched: Boolean(pick.fast), observed: "standard" as const };
  const usage = { inputTokens: 1840, outputTokens: 620, cachedInputTokens: 960, cacheWriteTokens: 0 };
  return {
    calls: 2,
    route: {
      selected: pick,
      sent: pick,
      transport: "demo",
      providerReportedModel: pick.model,
      fast,
      accountScope: "acct-demo" as Id<"profile">,
      accountGeneration: 1,
      endpointRef: "ep-demo" as Id<"endpoint">,
    },
    observations: [{ reportedModel: pick.model, fast, usage }],
    usage,
  };
}

function makeDemoRun(params: {
  readonly id: string;
  readonly taskId: TaskId;
  readonly missionId: MissionId;
  readonly roleId: RoleId;
  readonly roleVersionId: VersionId;
  readonly modelSnapshot: ModelPick;
  readonly state: Run["state"];
  readonly attempt: number;
  readonly createdAt: number;
}): Run {
  return {
    id: params.id as RunId,
    target: { kind: "task", taskId: params.taskId },
    targetRev: 1,
    missionId: params.missionId,
    missionEpoch: 1,
    roleId: params.roleId,
    roleVersionId: params.roleVersionId,
    attempt: params.attempt,
    execSessionId: (`sess-${params.id}`) as Id<"session">,
    workspace: (`ws-${params.id}`) as Id<"workspace">,
    modelSnapshot: params.modelSnapshot,
    state: params.state,
    checkpoint: null,
    pendingUnknownEffects: [],
    reconciliation: null,
    failureKey: null,
    consecutiveFailures: 0,
    createdAt: params.createdAt,
  };
}

export function buildDemoMissionTrees(params: {
  readonly snapshot: ConsoleSnapshot;
  readonly now: number;
}): Record<string, MissionTree> {
  const { snapshot, now } = params;
  const trees: Record<string, MissionTree> = {};

  const deptLaunch = snapshot.departments.find(d => d.id === "dept-launch");
  const mLaunch = snapshot.missions.find(m => m.id === "m-launch");
  if (deptLaunch && mLaunch) {
    const head = deptLaunch.head;
    const empSched = deptLaunch.specialists[0];
    const empPlan = deptLaunch.specialists[1];
    const empReview = deptLaunch.specialists[2];

    const tHeadId = "t-launch-head" as TaskId;
    const tSchedId = "t-1" as TaskId;
    const tPlanId = "t-2" as TaskId;
    const tReviewId = "t-3" as TaskId;

    const tasks: Task[] = [
      {
        id: tHeadId,
        missionId: mLaunch.id,
        departmentId: deptLaunch.id,
        depth: 1,
        parentTaskId: null,
        ownerRoleId: head.id,
        effectiveOwnerRoleId: head.id,
        assignedByRunId: "run-gm-launch" as RunId,
        spec: {
          title: "统筹春季新品发布会方案与排期核对",
          instructions:
            "拆解发布会方案撰稿与场馆排期冲突核查任务，严格把控「先别往外发」红线。重点确认 4 月 17 日晚间能否提前进场搭建、4 月 18 日上午留足 3 小时彩排，并在全部专员交付后统一复核收口。",
          hardConstraints: ["先别往外发", "搭建与彩排时段必须完全错开"],
        },
        criteriaIds: ["c1", "c2"],
        rev: 2,
        resultArtifactId: null,
        reviewNote: "第 1 版排期表中主舞台搭建与彩排撞在 4 月 18 日 13:00，已要求排期员前移搭建并加派复核员二次逐页核对。",
        state: "queued",
      },
      ...(empSched ? [{
        id: tSchedId,
        missionId: mLaunch.id,
        departmentId: deptLaunch.id,
        depth: 2 as const,
        parentTaskId: tHeadId,
        ownerRoleId: empSched.id,
        effectiveOwnerRoleId: empSched.id,
        assignedByRunId: "demo-run-head-1" as RunId,
        spec: {
          title: "核对上海展馆 B 馆档期并重排搭建/彩排时间表",
          instructions:
            "对照老板上传的《春季发布会原始排期.xlsx》与 B 馆公开档期，把主舞台搭建调整至 4 月 17 日 18:00，彩排固定在 4 月 18 日 10:00-13:00，确保 14:00 正式开场零撞车。",
          hardConstraints: ["只读核对不发外部邮件"],
        },
        criteriaIds: ["c2"],
        rev: 2,
        resultArtifactId: snapshot.recent.find(a => a.id === "file-schedule")?.id ?? null,
        reviewNote: "请补充确认 4 月 17 日晚间场馆卸货通道与灯光电源开放截止时间。",
        state: "running" as const,
      }] : []),
      ...(empPlan ? [{
        id: tPlanId,
        missionId: mLaunch.id,
        departmentId: deptLaunch.id,
        depth: 2 as const,
        parentTaskId: tHeadId,
        ownerRoleId: empPlan.id,
        effectiveOwnerRoleId: empPlan.id,
        assignedByRunId: "demo-run-head-1" as RunId,
        spec: {
          title: "撰写 2026 春季新品闭门品鉴会完整方案",
          instructions: "围绕 180 位华东渠道与核心客户代表梳理主题定位、实机体验动线、25 分钟主讲节奏与应急预案，全文标记「仅内部看」。",
          hardConstraints: ["先别往外发"],
        },
        criteriaIds: ["c1"],
        rev: 2,
        resultArtifactId: snapshot.recent.find(a => a.id === "file-plan")?.id ?? null,
        reviewNote: null,
        state: "passed" as const,
      }] : []),
      ...(empReview ? [{
        id: tReviewId,
        missionId: mLaunch.id,
        departmentId: deptLaunch.id,
        depth: 2 as const,
        parentTaskId: tHeadId,
        ownerRoleId: empReview.id,
        effectiveOwnerRoleId: empReview.id,
        assignedByRunId: "demo-run-head-1" as RunId,
        spec: {
          title: "独立逐页复核发布会全案与新版排期一致性",
          instructions: "核对《发布会全案》第 2 版与《活动排期核对表》第 2 版中每个时间节点、嘉宾签到时段及外发拦截条款是否完全一致。",
          hardConstraints: ["发现时间口径差异立即标红退回"],
        },
        criteriaIds: ["c1", "c2"],
        rev: 1,
        resultArtifactId: null,
        reviewNote: null,
        state: "review" as const,
      }] : []),
    ];

    const runHead1 = makeDemoRun({
      id: "demo-run-head-1",
      taskId: tHeadId,
      missionId: mLaunch.id,
      roleId: head.id,
      roleVersionId: head.profileHead,
      modelSnapshot: head.profile.modelRoute,
      state: "succeeded",
      attempt: 1,
      createdAt: now - 360_000,
    });
    const runSched1 = empSched ? makeDemoRun({
      id: "demo-run-sp-1",
      taskId: tSchedId,
      missionId: mLaunch.id,
      roleId: empSched.id,
      roleVersionId: empSched.profileHead,
      modelSnapshot: empSched.profile.modelRoute,
      state: "succeeded",
      attempt: 1,
      createdAt: now - 240_000,
    }) : null;
    const runSchedLive = empSched ? makeDemoRun({
      id: "demo-run-sp-2",
      taskId: tSchedId,
      missionId: mLaunch.id,
      roleId: empSched.id,
      roleVersionId: empSched.profileHead,
      modelSnapshot: empSched.profile.modelRoute,
      state: "running",
      attempt: 2,
      createdAt: now - 45_000,
    }) : null;
    const runPlan1 = empPlan ? makeDemoRun({
      id: "run-2",
      taskId: tPlanId,
      missionId: mLaunch.id,
      roleId: empPlan.id,
      roleVersionId: empPlan.profileHead,
      modelSnapshot: empPlan.profile.modelRoute,
      state: "succeeded",
      attempt: 1,
      createdAt: now - 260_000,
    }) : null;

    trees[mLaunch.id] = {
      root: mLaunch,
      tasks,
      dependencies: [],
      runs: [
        runHead1,
        ...(runSched1 ? [runSched1] : []),
        ...(runSchedLive ? [runSchedLive] : []),
        ...(runPlan1 ? [runPlan1] : []),
      ],
      outputs: [
        {
          runId: runHead1.id,
          messageId: null,
          missionId: mLaunch.id,
          text: "已完成发布会任务拆解并下发 3 项子任务：策划员交付《发布会全案》第 2 版已通过；排期员发现 4 月 18 日搭建与彩排撞车后，已退回重排并临时加派复核员二次校验。",
          receipt: makeDemoReceipt(head.profile.modelRoute),
          createdAt: now - 310_000,
        },
        ...(runSched1 && empSched ? [{
          runId: runSched1.id,
          messageId: null,
          missionId: mLaunch.id,
          text: "第 1 轮核对完成：已定位主舞台搭建与嘉宾彩排撞车，拟将搭建前移至 4 月 17 日 18:00，彩排调至次日 10:00，并生成《活动排期核对表》v2。",
          receipt: makeDemoReceipt(empSched.profile.modelRoute),
          createdAt: now - 170_000,
        }] : []),
        ...(runPlan1 && empPlan ? [{
          runId: runPlan1.id,
          messageId: null,
          missionId: mLaunch.id,
          text: "已完成《发布会全案》v2，全部外发联络模板已按老板要求保留为内部草稿。",
          receipt: makeDemoReceipt(empPlan.profile.modelRoute),
          createdAt: now - 230_000,
        }] : []),
      ],
      approvals: [
        ...snapshot.waiting.filter(a => a.missionId === mLaunch.id),
        ...(empPlan ? [{
          id: "cf-auto-closed-plan" as ApprovalId,
          kind: "outbound" as const,
          missionId: mLaunch.id,
          taskId: tPlanId,
          runId: runPlan1 ? runPlan1.id : ("run-2" as RunId),
          requester: empPlan.id,
          roleVersionId: empPlan.profileHead,
          departmentId: deptLaunch.id,
          originPath: [deptLaunch.name, empPlan.profile.title],
          model: empPlan.profile.modelRoute,
          action: "曾申请先发送初版发布会场地确认函，后已按要求改为内部草稿并通过验收。",
          actionDigest: "d-auto-closed-plan",
          missionEpoch: 1,
          targetRev: 1,
          rulesEpoch: 1,
          expiresAt: now - 180_000,
          state: "cancelled" as const,
          decisionNote: "对应任务已通过验收，系统自动关闭此审批卡",
          consumedAt: now - 218_000,
        }] : []),
      ],
      artifacts: snapshot.recent.filter(a => a.missionId === mLaunch.id),
      cursor: snapshot.cursor,
      incidents: empPlan ? [{
        id: "demo-inc-auto-closed-1" as IncidentId,
        missionId: mLaunch.id,
        taskId: tPlanId,
        runId: runPlan1 ? runPlan1.id : ("run-2" as RunId),
        ownerRoleId: empPlan.id,
        supervisorRoleId: head.id,
        kind: "timeout" as const,
        severity: "high" as const,
        state: "resolved" as const,
        failureKey: "request_timeout",
        detail: { autoClosed: true, reason: "初版生成阶段接口请求超时" },
        escalatedTo: "owner" as const,
        resolutionNote: "对应任务已通过验收，系统自动关闭此过期异常工单",
        createdAt: now - 300_000,
        updatedAt: now - 215_000,
        resolvedAt: now - 215_000,
      }] : [],
      heartbeats: runSchedLive && empSched ? [{
        runId: runSchedLive.id,
        missionId: mLaunch.id,
        taskId: tSchedId,
        roleId: empSched.id,
        phase: "thinking",
        detail: "核对 4 月 17 日晚间卸货通道与电源开放时段",
        lastHeartbeatAt: now - 6_000,
        updatedAt: now - 6_000,
      }] : [],
      unresolvedEffects: [],
      reviews: [
        {
          taskId: tHeadId,
          targetRev: 1,
          reviewer: "run-gm-launch" as RunId,
          decision: "return",
          note: "搭建与彩排撞车必须彻底错开，且核对清楚所有外发拦截项后再汇总交付。",
          artifactId: null,
          createdAt: now - 210_000,
        },
        ...(empPlan ? [{
          taskId: tPlanId,
          targetRev: 2,
          reviewer: runHead1.id,
          decision: "pass" as const,
          note: "方案节奏清晰，已标注仅内部留存，复核通过。",
          artifactId: snapshot.recent.find(a => a.id === "file-plan")?.id ?? null,
          createdAt: now - 220_000,
        }] : []),
      ],
    };
  }

  const deptOps = snapshot.departments.find(d => d.id === "dept-ops");
  const mQ1 = snapshot.missions.find(m => m.id === "m-q1");
  if (deptOps && mQ1) {
    const head = deptOps.head;
    const empOps1 = deptOps.specialists[0];
    const empOps2 = deptOps.specialists[1];
    const tOpsHead = "t-ops-head" as TaskId;
    const tOps1 = "t-ops-1" as TaskId;
    const tOps2 = "t-ops-2" as TaskId;

    const runOps2Live = empOps2 ? makeDemoRun({
      id: "demo-run-ops-2",
      taskId: tOps2,
      missionId: mQ1.id,
      roleId: empOps2.id,
      roleVersionId: empOps2.profileHead,
      modelSnapshot: empOps2.profile.modelRoute,
      state: "running",
      attempt: 1,
      createdAt: now - 60_000,
    }) : null;

    trees[mQ1.id] = {
      root: mQ1,
      tasks: [
        {
          id: tOpsHead,
          missionId: mQ1.id,
          departmentId: deptOps.id,
          depth: 1,
          parentTaskId: null,
          ownerRoleId: head.id,
          effectiveOwnerRoleId: head.id,
          assignedByRunId: "run-gm-q1" as RunId,
          spec: {
            title: "统筹 Q1 华东客户续费复盘一页简报",
            instructions: "先由分析员拆解 18 家客户访谈记录归纳前三大续费阻力，再由撰稿员浓缩为一页高层复盘简报并附来源标注。",
            hardConstraints: ["自己内部看", "每条结论标明客户访谈出处"],
          },
          criteriaIds: ["c3"],
          rev: 1,
          resultArtifactId: null,
          reviewNote: null,
          state: "queued",
        },
        ...(empOps1 ? [{
          id: tOps1,
          missionId: mQ1.id,
          departmentId: deptOps.id,
          depth: 2 as const,
          parentTaskId: tOpsHead,
          ownerRoleId: empOps1.id,
          effectiveOwnerRoleId: empOps1.id,
          assignedByRunId: "run-ops-head-1" as RunId,
          spec: {
            title: "归纳 18 家华东客户访谈续费犹豫核心原因",
            instructions: "统计售后响应、定制周期与区域促销三类反馈的占比与代表性原话。",
            hardConstraints: ["不虚构未查到的比例数字"],
          },
          criteriaIds: ["c3"],
          rev: 1,
          resultArtifactId: null,
          reviewNote: null,
          state: "passed" as const,
        }] : []),
        ...(empOps2 ? [{
          id: tOps2,
          missionId: mQ1.id,
          departmentId: deptOps.id,
          depth: 2 as const,
          parentTaskId: tOpsHead,
          ownerRoleId: empOps2.id,
          effectiveOwnerRoleId: empOps2.id,
          assignedByRunId: "run-ops-head-1" as RunId,
          spec: {
            title: "撰写一页高层续费复盘简报",
            instructions: "将分析员结论压成 2 分钟可读完的一页结构，附下季度三项抓手与出处标注。",
            hardConstraints: ["自己内部看"],
          },
          criteriaIds: ["c3"],
          rev: 1,
          resultArtifactId: null,
          reviewNote: null,
          state: "running" as const,
        }] : []),
      ],
      dependencies: [],
      runs: runOps2Live ? [runOps2Live] : [],
      outputs: [],
      approvals: [],
      artifacts: [],
      cursor: snapshot.cursor,
      incidents: [],
      heartbeats: runOps2Live && empOps2 ? [{
        runId: runOps2Live.id,
        missionId: mQ1.id,
        taskId: tOps2,
        roleId: empOps2.id,
        phase: "tool",
        detail: "pi.write",
        lastHeartbeatAt: now - 8_000,
        updatedAt: now - 8_000,
      }] : [],
      unresolvedEffects: [],
      reviews: [],
    };
  }

  return trees;
}
