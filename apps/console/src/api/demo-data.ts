import type {
  ApprovalCard, ApprovalId, ArtifactId, ArtifactSummary, CompanyId, ConsoleSnapshot,
  DepartmentId, DepartmentView, Id, InboxMessage, MessageId, Mission, MissionId,
  ModelPick, RoleId, RoleView, RunId, SegmentId, TaskId, VersionId,
} from "@pios/contracts";
import {
  createDefaultDemoRuntime, createDemoFailoverReceipt, createOnboardingDemoRuntime,
} from "./demo-runtime.ts";
import { createInitialDemoToolsAdmin } from "./demo-tools-admin.ts";
import { buildDemoMissionTrees } from "./demo-mission-trees.ts";
import { emptyHostSnapshot } from "./host-projection.ts";
import type {
  ApprovalDisplay, BossRule, ChatItem, ConsoleProjection, ConsoleSettings,
  FileDetail, GrowthLearning, MissionProgressNote, SpecialistScene,
} from "./types.ts";

const COMPANY_ID = "cmp-pios-demo" as CompanyId;
const OWNER_ID = "owner-boss" as Id<"owner">;
const SEG_ID = "seg-1" as SegmentId;

function makeRole(params: {
  id: string;
  kind: "executive" | "head" | "specialist";
  deptId: DepartmentId | null;
  title: string;
  modelRoute: ModelPick;
  hireReason: string;
}): RoleView {
  const roleId = params.id as RoleId;
  const verId = (`ver-${params.id}-1`) as VersionId;
  const profile = {
    id: verId,
    roleId,
    kind: params.kind,
    parentId: null,
    version: 1,
    authoredBy: OWNER_ID,
    createdAt: Date.now() - 600_000,
    title: params.title,
    responsibilities: [params.hireReason],
    persona: params.hireReason,
    modelRoute: params.modelRoute,
    skillRefs: [],
    toolCaps: [],
    workspaceTemplate: params.kind,
    hireReason: params.hireReason,
  };
  if (params.kind === "executive") {
    return {
      companyId: COMPANY_ID,
      id: roleId,
      kind: "executive",
      departmentId: null,
      profileHead: verId,
      rev: 1,
      status: "active",
      profile,
    };
  }
  return {
    companyId: COMPANY_ID,
    id: roleId,
    kind: params.kind,
    departmentId: params.deptId!,
    profileHead: verId,
    rev: 1,
    status: "active",
    profile,
  };
}

export function createDemoSettings(): ConsoleSettings {
  return {
    agyActive: "acc-a",
    agyAccounts: [
      { id: "acc-a", name: "官方账号 A（常用主号）", email: "work@example.com", note: "当前使用中 · 与电脑上其它软件完全隔离" },
      { id: "acc-b", name: "官方账号 B（备用号）", email: "backup@example.com", note: "空闲待命 · 需要时随时切过来" },
    ],
    proxyOn: true,
    proxyText: "固定出口代理 · 新加坡节点（断线就暂停，绝不偷偷直连）",
    builtinBrowser: true,
    assistantDesktop: true,
    hostControl: false,
    askBeforeOutbound: true,
    askBeforeEditFile: true,
    deptMemoryOn: true,
    sharedExpOn: true,
  };
}

export function createOnboardingDemoProjection(): ConsoleProjection {
  const { runtimeView, cliStatus } = createOnboardingDemoRuntime();
  const toolsAdmin = createInitialDemoToolsAdmin();
  return {
    initialized: false,
    runtimeView,
    cliStatus,
    toolPolicy: null,
    toolCapabilities: toolsAdmin.toolCapabilities, hostDriverStatus: toolsAdmin.hostDriverStatus,
    importedFiles: [],
    skills: [], skillCatalog: null,
    mcpExtensions: [],
    ruleBook: null,
    evolution: null,
    privateScopes: [],
    workerScenes: [],
    completedFinalArtifactIds: [],
    snapshot: emptyHostSnapshot(),
    artifacts: [],
    missionTrees: {},
    unresolvedEffects: [],
    chat: [],
    missionNotes: {},
    approvals: [],
    scenes: {},
    fileDetails: {},
    learnings: [],
    rules: [],
    settings: createDemoSettings(),
    allPaused: false,
  };
}

export function createEmptyDemoProjection(): ConsoleProjection {
  const { runtimeView, cliStatus } = createDefaultDemoRuntime();
  const toolsAdmin = createInitialDemoToolsAdmin();
  const execPick: ModelPick = { provider: "api", model: "claude-opus-4-6", thinking: "high", fast: true };
  const executive = makeRole({
    id: "role-gm",
    kind: "executive",
    deptId: null,
    title: "派司",
    modelRoute: execPick,
    hireReason: "负责听你安排、按需拉起专长小组并把关交付",
  });
  const snapshot: ConsoleSnapshot = {
    snapshotSeq: 1,
    cursor: 1,
    company: {
      id: COMPANY_ID,
      ownerPrincipal: OWNER_ID,
      executiveRoleId: executive.id,
      segmentId: SEG_ID,
      allowedModels: [
        { provider: "api", model: "claude-opus-4-6" },
        { provider: "api", model: "gpt-5-4" },
        { provider: "deepseek", model: "deepseek-chat" },
        { provider: "antigravity", model: "gemini-4-neon" },
        { provider: "codex", model: "gpt-5-4-codex" },
        { provider: "claude", model: "opus[1m]" },
        { provider: "claude", model: "sonnet[1m]" },
      ],
      orgRev: 1,
      rulesEpoch: 1,
    },
    executive,
    departments: [],
    missions: [],
    tasks: [],
    replies: [],
    messages: [],
    running: [],
    waiting: [],
    recent: [],
  };
  return {
    initialized: true,
    runtimeView,
    cliStatus,
    toolPolicy: null,
    toolCapabilities: toolsAdmin.toolCapabilities, hostDriverStatus: toolsAdmin.hostDriverStatus,
    importedFiles: toolsAdmin.importedFiles,
    skills: toolsAdmin.skills, skillCatalog: toolsAdmin.skillCatalog,
    mcpExtensions: toolsAdmin.mcpExtensions,
    ruleBook: null,
    evolution: null,
    privateScopes: [],
    workerScenes: [],
    completedFinalArtifactIds: [],
    snapshot,
    artifacts: [],
    missionTrees: {},
    unresolvedEffects: [],
    chat: [],
    missionNotes: {},
    approvals: [],
    scenes: {},
    fileDetails: {},
    learnings: [],
    rules: [
      { id: "r1", text: "我说了「先别往外发」的项目，任何时候都不能替我发邮件或消息", enabled: true },
      { id: "r2", text: "写方案尽量用大白话、短句子，少用一堆看不懂的专业词", enabled: true },
    ],
    settings: createDemoSettings(),
    allPaused: false,
  };
}

export function createDefaultDemoProjection(): ConsoleProjection {
  const { runtimeView, cliStatus } = createDefaultDemoRuntime();
  const toolsAdmin = createInitialDemoToolsAdmin();
  const now = Date.now();
  const gmPick: ModelPick = { provider: "api", model: "claude-opus-4-6", thinking: "high", fast: true };
  const agyPick: ModelPick = { provider: "antigravity", model: "gemini-4-neon", thinking: "xhigh", fast: false };
  const gptPick: ModelPick = { provider: "api", model: "gpt-5-4", thinking: "high", fast: true };
  const codexPick: ModelPick = { provider: "codex", model: "gpt-5-4-codex", thinking: "high", fast: true };
  const claudeLocalPick: ModelPick = { provider: "claude", model: "opus[1m]", thinking: "high", fast: false };

  const deptLaunchId = "dept-launch" as DepartmentId;
  const deptOpsId = "dept-ops" as DepartmentId;
  const mLaunchId = "m-launch" as MissionId;
  const mQ1Id = "m-q1" as MissionId;
  const msg1Id = "msg-1" as MessageId;
  const msg2Id = "msg-2" as MessageId;

  const executive = makeRole({
    id: "role-gm", kind: "executive", deptId: null, title: "派司", modelRoute: gmPick,
    hireReason: "负责听你安排、按需拉起专长小组并把关交付",
  });
  const headLaunch = makeRole({
    id: "role-head-launch", kind: "head", deptId: deptLaunchId, title: "发布组长", modelRoute: gmPick,
    hireReason: "统筹春季新品发布会全案与排期",
  });
  const empSched = makeRole({
    id: "emp-sched", kind: "specialist", deptId: deptLaunchId, title: "排期员", modelRoute: gptPick,
    hireReason: "核对活动排期和展馆档期冲突",
  });
  const empPlan = makeRole({
    id: "emp-plan", kind: "specialist", deptId: deptLaunchId, title: "策划员", modelRoute: agyPick,
    hireReason: "撰写新品发布会完整方案",
  });
  const empReview = makeRole({
    id: "emp-review", kind: "specialist", deptId: deptLaunchId, title: "复核员（临时加派）", modelRoute: claudeLocalPick,
    hireReason: "发现搭建和彩排时间撞车后临时加派做独立核对",
  });

  const headOps = makeRole({
    id: "role-head-ops", kind: "head", deptId: deptOpsId, title: "运营组长", modelRoute: gptPick,
    hireReason: "统筹华东客户续费复盘",
  });
  const empOps1 = makeRole({
    id: "emp-ops-1", kind: "specialist", deptId: deptOpsId, title: "分析员", modelRoute: codexPick,
    hireReason: "归纳 18 家客户访谈核心原因",
  });
  const empOps2 = makeRole({
    id: "emp-ops-2", kind: "specialist", deptId: deptOpsId, title: "撰稿员", modelRoute: gmPick,
    hireReason: "输出一页你能快速看完的复盘简报",
  });

  const departments: readonly DepartmentView[] = [
    {
      companyId: COMPANY_ID, id: deptLaunchId, name: "发布小组", charter: "春季新品发布会方案与排期",
      headRoleId: headLaunch.id, kind: "project", missionId: mLaunchId, lifecycle: "active", rev: 2,
      head: headLaunch, specialists: [empSched, empPlan, empReview], activeTasks: 2, liveRuns: 2, waiting: 1,
    },
    {
      companyId: COMPANY_ID, id: deptOpsId, name: "运营小组", charter: "Q1 华东客户续费复盘",
      headRoleId: headOps.id, kind: "standing", missionId: mQ1Id, lifecycle: "active", rev: 1,
      head: headOps, specialists: [empOps1, empOps2], activeTasks: 2, liveRuns: 2, waiting: 0,
    },
  ];

  const missions: readonly Mission[] = [
    {
      id: mLaunchId, depth: 0, companyId: COMPANY_ID, executiveRoleId: executive.id, sourceMessageId: msg1Id,
      title: "春季新品发布会方案与排期", goal: "完成新品发布会全案与活动排期表",
      acceptance: [
        { id: "c1", requirement: "完成发布会方案正文", check: "方案可读且标注仅内部看" },
        { id: "c2", requirement: "排期表无时间冲突", check: "搭建、彩排、开场完全错开" },
      ],
      hardConstraints: ["先别往外发"], rev: 2, epoch: 1, controlState: "active", resultArtifactId: null,
    },
    {
      id: mQ1Id, depth: 0, companyId: COMPANY_ID, executiveRoleId: executive.id, sourceMessageId: msg2Id,
      title: "Q1 华东客户续费复盘简报", goal: "整理一页高层复盘简报",
      acceptance: [{ id: "c3", requirement: "列出前三大原因并标来源", check: "一页内可读完" }],
      hardConstraints: ["自己内部看"], rev: 1, epoch: 1, controlState: "active", resultArtifactId: null,
    },
  ];

  const messages: readonly InboxMessage[] = [
    {
      id: msg1Id, clientId: "c-1", requestHash: "h1", segmentId: SEG_ID, ephemeral: false,
      replyToId: null, targetMissionId: mLaunchId, targetEpoch: 1,
      executiveRoleVersionId: executive.profileHead, executiveModelSnapshot: gmPick,
      content: "帮我新开个项目，做一份春季新品发布会方案和活动排期表，先别往外发。",
      attachments: [], createdAt: now - 1_200_000,
    },
    {
      id: msg2Id, clientId: "c-2", requestHash: "h2", segmentId: SEG_ID, ephemeral: false,
      replyToId: null, targetMissionId: mQ1Id, targetEpoch: 1,
      executiveRoleVersionId: executive.profileHead, executiveModelSnapshot: agyPick,
      content: "顺便再帮我做件事：把 Q1 华东客户续费复盘整理成一页简报，自己内部看。",
      attachments: [], createdAt: now - 480_000,
    },
  ];

  const cf1Id = "cf-host-read" as ApprovalId;
  const cf2Id = "cf-outbound" as ApprovalId;
  const waiting: readonly ApprovalCard[] = [
    {
      id: cf1Id, kind: "computer", missionId: mLaunchId, taskId: null, runId: "run-1" as RunId,
      requester: empSched.id, roleVersionId: empSched.profileHead, departmentId: deptLaunchId,
      originPath: ["发布小组", "排期员"], model: gptPick,
      action: "想读取你电脑上的《往年发布会参考.xlsx》，只看内容绝不改原文件，也不传给别人。",
      actionDigest: "d-host-read", missionEpoch: 1, targetRev: 1, rulesEpoch: 1,
      expiresAt: now + 3_600_000, state: "pending", decisionNote: null, consumedAt: null,
    },
    {
      id: cf2Id, kind: "outbound", missionId: mLaunchId, taskId: null, runId: "run-2" as RunId,
      requester: empPlan.id, roleVersionId: empPlan.profileHead, departmentId: deptLaunchId,
      originPath: ["发布小组", "策划员"], model: agyPick,
      action: "写好了一封向上海展馆确认档期的邮件，你之前交代过先别往外发，要发出去吗？",
      actionDigest: "d-outbound", missionEpoch: 1, targetRev: 1, rulesEpoch: 1,
      expiresAt: now + 3_600_000, state: "pending", decisionNote: null, consumedAt: null,
    },
  ];

  const astSchedId = "file-schedule" as ArtifactId;
  const astPlanId = "file-plan" as ArtifactId;
  const astSupplyId = "file-supply" as ArtifactId;
  const recent: readonly ArtifactSummary[] = [
    {
      id: astSchedId, missionId: mLaunchId, taskId: "t-1" as TaskId, runId: "run-1" as RunId,
      logicalId: "asset-sched" as Id<"asset">, version: 2, parentArtifactId: null,
      title: "《活动排期核对表》", kind: "deliverable", mediaType: "text/csv",
      contentHash: "hash-sched-2", sizeBytes: 18420, checks: [], verificationLevel: "peer_reviewed",
      createdAt: now - 180_000,
    },
    {
      id: astPlanId, missionId: mLaunchId, taskId: "t-2" as TaskId, runId: "run-2" as RunId,
      logicalId: "asset-plan" as Id<"asset">, version: 2, parentArtifactId: null,
      title: "《发布会全案》", kind: "deliverable", mediaType: "text/markdown",
      contentHash: "hash-plan-2", sizeBytes: 42100, checks: [], verificationLevel: "peer_reviewed",
      createdAt: now - 240_000,
    },
    {
      id: astSupplyId, missionId: "m-supply" as MissionId, taskId: null, runId: "run-0" as RunId,
      logicalId: "asset-supply" as Id<"asset">, version: 1, parentArtifactId: null,
      title: "《春季供应商资质核查表》", kind: "deliverable", mediaType: "text/csv",
      contentHash: "hash-supply-1", sizeBytes: 12300, checks: [], verificationLevel: "owner_accepted",
      createdAt: now - 9_600_000,
    },
  ];

  const snapshot: ConsoleSnapshot = {
    snapshotSeq: 12,
    cursor: 12,
    company: {
      id: COMPANY_ID, ownerPrincipal: OWNER_ID, executiveRoleId: executive.id, segmentId: SEG_ID,
      allowedModels: [
        { provider: "api", model: "claude-opus-4-6" },
        { provider: "api", model: "gpt-5-4" },
        { provider: "api", model: "gemini-2-5-pro" },
        { provider: "deepseek", model: "deepseek-chat" },
        { provider: "antigravity", model: "gemini-4-neon" },
        { provider: "codex", model: "gpt-5-4-codex" },
        { provider: "claude", model: "opus[1m]" },
        { provider: "claude", model: "sonnet[1m]" },
      ],
      orgRev: 3, rulesEpoch: 2,
    },
    executive, departments, missions, tasks: [], replies: [], messages, running: [], waiting, recent,
  };

  const chat: readonly ChatItem[] = [
    {
      id: "chat-u1", role: "user", time: "14:05:12", createdAt: now - 1_500_000,
      text: "帮我新开个项目，做一份春季新品发布会方案和活动排期表，先别往外发。",
      files: ["春季发布会原始排期.xlsx"],
    },
    {
      id: "chat-g1", role: "gm", time: "14:05:18", createdAt: now - 1_494_000, messageId: msg1Id,
      gmModelLabel: "Claude Opus 4.6（高思考）",
      text: "好，我刚拉起一个「发布小组」，安排组长带着 3 位成员同步开工了。放心，已经叮嘱全员只做内部文件、绝不往外发，做完我检查过发你。",
      missionId: mLaunchId,
      approvalId: cf1Id,
    },
    {
      id: "chat-u2", role: "user", time: "14:16:08", createdAt: now - 840_000,
      text: "顺便再帮我做件事：把 Q1 华东客户续费复盘整理成一页简报，自己内部看。",
    },
    {
      id: "chat-g2", role: "gm", time: "14:16:15", createdAt: now - 833_000, messageId: msg2Id,
      gmModelLabel: "Gemini 4 Neon（极高思考）",
      text: "没问题，这件事交给「运营小组」单独处理，和发布会完全分开跑、不会串在一起。整理好直接放到「文件」里给你。",
      missionId: mQ1Id,
      receipt: createDemoFailoverReceipt(agyPick),
    },
  ];

  const missionNotes: Record<string, MissionProgressNote> = {
    [mLaunchId]: {
      missionId: mLaunchId,
      latestUpdate: "刚发现场馆搭建和彩排时间撞车了，组长临时加了位复核员正在重排核对。",
      updatedAt: "14:22",
      gmSnapshotLabel: "Claude Opus 4.6（高思考）",
    },
    [mQ1Id]: {
      missionId: mQ1Id,
      latestUpdate: "18 家客户访谈要点已经理顺，正在写最后一页核心结论。",
      updatedAt: "14:24",
      gmSnapshotLabel: "Gemini 4 Neon（极高思考）",
    },
  };

  const approvals: readonly ApprovalDisplay[] = [
    {
      id: cf1Id, kind: "computer", missionId: mLaunchId, missionEpoch: 1, targetRev: 1,
      actionDigest: "d-host-read", who: "发布小组 · 排期员",
      what: "想读取你电脑上的《往年发布会参考.xlsx》，只看内容绝不改原文件，也不传给别人。",
      yesText: "仅允许这一次", noText: "不给看", state: "pending", note: "",
    },
    {
      id: cf2Id, kind: "outbound", missionId: mLaunchId, missionEpoch: 1, targetRev: 1,
      actionDigest: "d-outbound", who: "发布小组 · 策划员",
      what: "写好了一封向上海展馆确认档期的邮件，你之前交代过先别往外发，要发出去吗？",
      yesText: "确认发送", noText: "别发，留着我看", state: "pending", note: "",
    },
  ];

  const scenes: Record<string, SpecialistScene> = {
    [headLaunch.id]: {
      roleId: headLaunch.id, status: "working", statusLabel: "统筹把关中",
      task: "统筹春季新品发布会全案与排期，审阅成员交付并把控外发红线。",
      hasBrowser: false, takeover: "idle",
      docPreview: ["当前统筹 3 位成员：排期员、策划员、复核员。", "严格执行「先别往外发」要求，把关所有草稿。"],
      steps: ["14:05 由派司安排为发布小组组长", "14:20 发现排期撞车后临时加派复核员"],
    },
    [headOps.id]: {
      roleId: headOps.id, status: "working", statusLabel: "常设统筹中",
      task: "统筹华东客户续费复盘，确保结论有出处、一页讲清。",
      hasBrowser: false, takeover: "idle",
      docPreview: ["常设运营小组组长，负责日常客户复盘与经营简报。", "当前统筹分析员与撰稿员 2 位成员。"],
      steps: ["14:16 接收 Q1 华东客户续费复盘任务"],
    },
    [empSched.id]: {
      roleId: empSched.id, status: "working", statusLabel: "核对排期中",
      task: "对照原始排期表和上海展馆公开档期，把搭建、彩排和开场时间全部理顺不撞车。",
      hasBrowser: true, browserUrl: "https://sh-expo.example/hall-b/calendar",
      selectedSlot: "4 月 18 日 · 下午场（含上午搭建）", rehearsalIncluded: true, takeover: "idle",
      tableRows: [
        { cells: ["主舞台进场搭建", "原表：4 月 18 日 13:00（和彩排撞车）", "改后：4 月 17 日 18:00 提前进场"], tone: "warn" },
        { cells: ["嘉宾动线与灯光彩排", "原表：4 月 18 日 13:00", "改后：4 月 18 日 10:00（留足 3 小时）"], tone: "ok" },
        { cells: ["正式闭门品鉴会开场", "4 月 18 日 14:00", "4 月 18 日 14:00（时间充足）"], tone: "normal" },
      ],
      steps: [
        "14:06 读取你上传的《春季发布会原始排期.xlsx》副本",
        "14:12 查出搭建和彩排都被排在 4 月 18 日 13:00，互相冲突",
        "14:19 打开内置浏览器核对 B 馆 4 月 17 日晚间能否提前进场搭建",
      ],
    },
    [empPlan.id]: {
      roleId: empPlan.id, status: "done", statusLabel: "方案初稿已写好",
      task: "撰写春季新品发布会完整方案，把主题、流程节奏和应急预案整理成清晰文档。",
      hasBrowser: false, takeover: "idle",
      docPreview: [
        "主题定位：2026 春季新品闭门品鉴会（上海 B 馆 · 邀请 180 位核心伙伴）",
        "流程亮点：14:00 现场实机体验 → 14:40 25 分钟主题分享 → 15:15 面对面答疑交流",
        "已按你的叮嘱标记「仅内部看，不往外发」，等排期定稿后自动同步最终时间表。",
      ],
      steps: [
        "14:07 整理新品核心亮点与嘉宾分层清单",
        "14:15 写出《发布会全案》第 1 版并交给组长审阅",
        "14:18 组长审阅通过，已同步更新至第 2 版",
      ],
    },
    [empReview.id]: {
      roleId: empReview.id, status: "working", statusLabel: "核对冲突中",
      task: "组长因为发现排期时间撞车临时加派进来的独立复核员，负责逐行检查方案和排期表有没有对不上的地方。",
      hasBrowser: false, takeover: "idle",
      docPreview: [
        "已确认修复：主舞台进场搭建已前移至 4 月 17 日晚间，彻底错开彩排时段。",
        "已确认合规：全文未包含任何对外发送动作，场馆联系草稿已安全拦下。",
        "正在核对：方案第 3 页的嘉宾签到时间和排期表第 5 行是否完全一致。",
      ],
      steps: [
        "14:20 由发布组长临时加派，独立重新审阅排期与全案",
        "14:22 确认时间冲突已解开，正在做最后一遍逐页对照",
      ],
    },
    [empOps1.id]: {
      roleId: empOps1.id, status: "working", statusLabel: "整理客户反馈中",
      task: "把华东区 18 家客户访谈拆解清楚，找出续费犹豫最集中的两三个真实原因。",
      hasBrowser: false, takeover: "idle",
      docPreview: [
        "18 家客户访谈归纳结果：",
        "1. 售后响应速度偏慢（8 家提到，占比最高）",
        "2. 定制需求来回确认耗时长（6 家提到）",
        "3. 区域竞品季度促销影响（4 家提到）",
      ],
      steps: [
        "14:17 读取华东区 18 份访谈记录副本",
        "14:22 完成归类汇总，正在交给撰稿员写一页总结",
      ],
    },
    [empOps2.id]: {
      roleId: empOps2.id, status: "working", statusLabel: "撰写一页简报中",
      task: "把分析员整理好的原因浓缩成一页你 2 分钟就能看完的复盘简报。",
      hasBrowser: false, takeover: "idle",
      docPreview: [
        "一句话核心结论：Q1 华东续费波动不是产品不行，主要是交付和响应慢了半拍。",
        "下季度先抓三件事：重点客户 24 小时内回方案、增设交付进度同步、提前 30 天回访。",
      ],
      steps: [
        "14:18 搭好一页简报框架",
        "14:24 正在填入最终客户案例出处",
      ],
    },
  };

  const fileDetails: Record<string, FileDetail> = {
    [astSchedId]: {
      artifactId: astSchedId, projectTitle: "春季新品发布会方案与排期",
      author: "发布小组 · 排期员 & 复核员", modelUsed: "GPT-5.4 + Claude Opus 4.6", updatedAt: "14:22",
      summary: "已经把撞车的搭建和彩排时间错开，每个环节前后都留足了缓冲空档。",
      rows: [
        ["4 月 17 日 18:00", "主舞台与视听进场搭建", "提前一晚完工，不占当天时间"],
        ["4 月 18 日 10:00", "全场灯光音响与嘉宾动线彩排", "留足 3 小时，有问题当场调"],
        ["4 月 18 日 13:30", "180 位受邀伙伴签到体验", "体验区提前半小时开放"],
        ["4 月 18 日 14:00", "新品闭门品鉴会正式开场", "25 分钟主讲 + 面对面交流"],
      ],
      diffV1: [
        { label: "主舞台进场搭建", text: "排在 4 月 18 日 13:00，和彩排时间完全撞车", changed: true },
        { label: "彩排时长", text: "只留了 30 分钟，现场来不及调试", changed: true },
        { label: "正式开场时间", text: "4 月 18 日 14:00", changed: false },
      ],
      diffV2: [
        { label: "主舞台进场搭建", text: "前移到 4 月 17 日 18:00 提前进场，彻底错开", changed: true },
        { label: "彩排时长", text: "调整到 4 月 18 日 10:00，留足 3 小时从容彩排", changed: true },
        { label: "正式开场时间", text: "4 月 18 日 14:00（保持不变）", changed: false },
      ],
    },
    [astPlanId]: {
      artifactId: astPlanId, projectTitle: "春季新品发布会方案与排期",
      author: "发布小组 · 策划员", modelUsed: "Gemini 4 Neon", updatedAt: "14:21",
      summary: "面向 180 位核心伙伴的闭门品鉴会全案，已同步最新版排期，全程仅内部保存。",
      rows: [
        ["活动主题", "「把复杂留给后台，把顺手还给你」春季新品闭门品鉴会", "已敲定"],
        ["核心受众", "180 位华东重点渠道与老客户代表", "名单待你最后扫一眼"],
        ["外发控制", "严格遵守你的交代，所有联络文案仅留内部草稿", "未往外发"],
      ],
      diffV1: [
        { label: "搭建时间说明", text: "写的是当天下午临时搭建", changed: true },
        { label: "展馆沟通方式", text: "建议直接给场馆发确认邮件", changed: true },
      ],
      diffV2: [
        { label: "搭建时间说明", text: "已同步为 4 月 17 日晚间提前进场，避免冲突", changed: true },
        { label: "展馆沟通方式", text: "按你的要求改为仅存草稿，等你点头再发", changed: true },
      ],
    },
    [astSupplyId]: {
      artifactId: astSupplyId, projectTitle: "已完成 · 供应商资质核查",
      author: "合规小组", modelUsed: "DeepSeek R2", updatedAt: "11:34",
      summary: "12 家供应商全部查完，有 2 家证照 30 天内到期已标出来提醒，其它 10 家都很稳。",
      rows: [
        ["华盛印务", "质检证照 18 天后到期", "建议这周提醒续期"],
        ["星河搭建", "施工资质 26 天后到期", "建议备选一家备用"],
        ["其余 10 家供应商", "全部有效超过半年", "正常合作"],
      ],
    },
  };

  const learnings: readonly GrowthLearning[] = [
    {
      id: "lrn-overlap",
      title: "排期表交给你之前，先自动查一遍有没有撞车",
      status: "pending",
      problem: "今天做发布会排期表时，搭建和彩排被排在同一时间，返工重排了一遍。",
      solution: "以后只要交活动排期或时间表，系统先自动核对每一段起止时间，发现重叠直接拦下来改好再发给你。",
      testResult: null,
    },
    {
      id: "lrn-source",
      title: "方案里提到的关键数字，顺手写明是从哪份表看来的",
      status: "active",
      problem: "之前写方案时容易顺手估算，你审稿时还要自己翻回原表格核对。",
      solution: "现在写进方案的数字都会附上一句来源说明，没查到的直接标「待确认」，绝不瞎编。",
      testResult: null,
    },
  ];

  const rules: readonly BossRule[] = [
    { id: "r1", text: "我说了「先别往外发」的项目，任何时候都不能替我发邮件或消息", enabled: true },
    { id: "r2", text: "写方案尽量用大白话、短句子，少用一堆看不懂的专业词", enabled: true },
    { id: "r3", text: "没查到的信息直接告诉我还不知道，千万不要自己编", enabled: true },
  ];

  return {
    initialized: true, runtimeView, cliStatus, toolPolicy: null,
    toolCapabilities: toolsAdmin.toolCapabilities, hostDriverStatus: toolsAdmin.hostDriverStatus, importedFiles: toolsAdmin.importedFiles,
    skills: toolsAdmin.skills, skillCatalog: toolsAdmin.skillCatalog, mcpExtensions: toolsAdmin.mcpExtensions,
    ruleBook: null, evolution: null, privateScopes: [], workerScenes: [],
    completedFinalArtifactIds: recent.map(a => a.id),
    snapshot, artifacts: recent, missionTrees: buildDemoMissionTrees({ snapshot, now }), unresolvedEffects: [],
    chat, missionNotes, approvals, scenes, fileDetails, learnings, rules,
    settings: createDemoSettings(), allPaused: false,
  };
}
