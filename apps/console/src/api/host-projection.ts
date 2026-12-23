import type {
  ArtifactId, ArtifactSummary, CliStatus, CompanyId, ConsoleSnapshot, EvolutionView,
  HostDriverStatus, Id, ImportedFileSummary, McpExtensionView, MessageResult,
  MissionTree, ModelPick, PageSummary, PiSkillCatalog, RoleId, RuleBook, Run, RuntimeView, SegmentId,
  SkillSummary, ToolCapabilities, ToolPolicy, VersionId, WorkerScene,
} from "@pios/contracts";
import { formatVerificationBadge } from "./artifact-showcase-format.ts";
import { deriveExecutiveModelCatalog } from "./catalog.ts";
import { formatMessageClock } from "./context-menu.ts";
import { buildHostChatTimeline } from "./host-projection-chat.ts";
import { collectPrivateScopeOptions } from "./learning-format.ts";
import type { SelfHealEventLike, SelfHealSignal } from "./self-heal-format.ts";
import { isTaskReassigned, pickEffectiveTaskForRole } from "./supervision-format.ts";
import {
  formatBrowserStateInfo, formatLastToolSummary, formatWorkerStatusTag, formatWorkerStepText,
} from "./tools-format.ts";
import type {
  ApprovalDisplay, ConsoleProjection, ConsoleSettings, FileDetail,
  SpecialistScene, UnresolvedEffectItem,
} from "./types.ts";

export function defaultHostSettings(toolPolicy: ToolPolicy | null = null): ConsoleSettings {
  return {
    agyActive: "",
    agyAccounts: [],
    proxyOn: false,
    proxyText: "在「固定代理」里管理固定出口代理",
    builtinBrowser: toolPolicy ? toolPolicy.builtinBrowser : true,
    assistantDesktop: toolPolicy ? toolPolicy.assistantDesktop : false,
    hostControl: toolPolicy ? toolPolicy.hostControl : false,
    askBeforeOutbound: toolPolicy ? toolPolicy.askBeforeOutbound : true,
    askBeforeEditFile: toolPolicy ? toolPolicy.askBeforeEditFile : true,
    deptMemoryOn: true,
    sharedExpOn: false,
  };
}

export function emptyHostSnapshot(): ConsoleSnapshot {
  const companyId = "company-uninitialized" as CompanyId;
  const execRoleId = "role-exec" as RoleId;
  const execVerId = "ver-exec-0" as VersionId;
  const segId = "seg-0" as SegmentId;
  const placeholderPick: ModelPick = { provider: "", model: "", thinking: null, fast: false };
  return {
    snapshotSeq: 0,
    cursor: 0,
    company: {
      id: companyId,
      ownerPrincipal: "owner" as Id<"owner">,
      executiveRoleId: execRoleId,
      segmentId: segId,
      allowedModels: [],
      orgRev: 0,
      rulesEpoch: 0,
    },
    executive: {
      companyId,
      id: execRoleId,
      kind: "executive",
      departmentId: null,
      profileHead: execVerId,
      rev: 0,
      status: "active",
      profile: {
        id: execVerId,
        roleId: execRoleId,
        kind: "executive",
        parentId: null,
        version: 1,
        authoredBy: "owner" as Id<"owner">,
        createdAt: 0,
        title: "派司",
        responsibilities: ["与你对话、统筹安排与把关交付"],
        persona: "直接、靠谱、清晰",
        modelRoute: placeholderPick,
        skillRefs: [],
        toolCaps: [],
        workspaceTemplate: "executive",
        hireReason: "主助理派司",
      },
    },
    departments: [],
    missions: [],
    tasks: [],
    replies: [],
    messages: [],
    running: [],
    waiting: [],
    recent: [],
  };
}

function fmtHHMMSS(ts: number): string {
  return formatMessageClock(ts);
}

function verificationLabel(level: ArtifactSummary["verificationLevel"]): string {
  return formatVerificationBadge(level).label;
}

function runStateLabel(state: Run["state"]): { readonly status: SpecialistScene["status"]; readonly label: string } {
  switch (state) {
    case "queued": return { status: "working", label: "排队等待中" };
    case "running": return { status: "working", label: "处理中" };
    case "waiting_approval": return { status: "working", label: "等你确认中" };
    case "draining": return { status: "paused", label: "正在安全停下…" };
    case "paused": return { status: "paused", label: "已暂停" };
    case "succeeded": return { status: "done", label: "已完成" };
    case "failed": return { status: "paused", label: "执行失败" };
    case "cancelled": return { status: "paused", label: "已取消" };
  }
}

function pickLiveSceneForRole(scenes: readonly WorkerScene[], roleId: RoleId): WorkerScene | undefined {
  const matched = scenes.filter(s => s.roleId === roleId);
  if (matched.length === 0) return undefined;
  return matched.find(s => s.awaitingTakeover)
    ?? matched.find(s => s.browser && s.browser.state !== "closed")
    ?? matched[matched.length - 1];
}

export function projectHostSnapshot(params: {
  readonly initialized: boolean;
  readonly snapshot: ConsoleSnapshot;
  readonly runtimeView: RuntimeView | null;
  readonly cliStatus: CliStatus | null;
  readonly toolPolicy: ToolPolicy | null;
  readonly toolCapabilities: ToolCapabilities | null;
  readonly hostDriverStatus: HostDriverStatus | null;
  readonly importedFiles: readonly ImportedFileSummary[];
  readonly skills: readonly SkillSummary[];
  readonly skillCatalog: PiSkillCatalog | null;
  readonly mcpExtensions: readonly McpExtensionView[];
  readonly ruleBook: RuleBook | null;
  readonly evolution: EvolutionView | null;
  readonly workerScenes: readonly WorkerScene[];
  readonly releasedSummaries: Readonly<Record<string, PageSummary>>;
  readonly artifacts: readonly ArtifactSummary[];
  readonly missionTrees: Readonly<Record<string, MissionTree>>;
  readonly completedTrees: Readonly<Record<string, MissionTree>>;
  readonly messageResults: Readonly<Record<string, MessageResult>>;
  readonly recentEvents?: readonly SelfHealEventLike[] | undefined;
  readonly missionLifecycleUpdates?: Readonly<Record<string, string>>;
  readonly selfHealSignals?: Readonly<Record<string, SelfHealSignal>> | undefined;
}): ConsoleProjection {
  const {
    initialized, snapshot, runtimeView, cliStatus, toolPolicy, toolCapabilities, hostDriverStatus,
    importedFiles, skills, skillCatalog, mcpExtensions, ruleBook, evolution, workerScenes, releasedSummaries,
    artifacts, missionTrees, completedTrees, messageResults, recentEvents, selfHealSignals, missionLifecycleUpdates,
  } = params;
  const catalog = runtimeView
    ? deriveExecutiveModelCatalog(runtimeView, snapshot.company.allowedModels)
    : [];

  const mergedArtifacts = artifacts.length > 0 ? artifacts : snapshot.recent;
  const artifactById = new Map<string, ArtifactSummary>();
  for (const a of mergedArtifacts) artifactById.set(a.id, a);
  for (const a of snapshot.recent) artifactById.set(a.id, a);

  const completedFinalSet = new Set<ArtifactId>();
  for (const a of snapshot.recent) {
    if (a.kind === "deliverable" && a.verificationLevel !== "unverified") {
      completedFinalSet.add(a.id);
    }
  }
  for (const tree of Object.values(completedTrees)) {
    const resId = tree.root.resultArtifactId;
    if (tree.root.controlState === "completed" && resId) {
      const art = artifactById.get(resId);
      if (art && art.kind === "deliverable" && art.verificationLevel !== "unverified") {
        completedFinalSet.add(art.id);
      }
    }
  }

  // Snapshot and trees are read separately. Honor a recorded settlement in a tree
  // newer than the snapshot, but never guess from a missing tree or an old version.
  const approvals: ApprovalDisplay[] = snapshot.waiting
    .filter(card => {
      if (card.state !== "pending") return false;
      const tree = missionTrees[card.missionId] ?? completedTrees[card.missionId];
      if (!tree || tree.cursor < snapshot.cursor) return true;
      return !tree.approvals.some(record => record.id === card.id && record.state !== "pending");
    })
    .map(card => ({
      id: card.id,
      kind: card.kind,
      missionId: card.missionId,
      missionEpoch: card.missionEpoch,
      targetRev: card.targetRev,
      actionDigest: card.actionDigest,
      who: card.originPath.slice(0, 3).join(" · ") || "小组成员",
      what: card.action,
      yesText: card.kind === "question" ? "发送回答" : (card.kind === "outbound" ? "确认发送" : "仅允许这一次"),
      noText: card.kind === "question" ? "暂不回答" : (card.kind === "outbound" ? "别发，留着我看" : "拒绝"),
      state: "pending",
      note: card.decisionNote ?? "",
    }));

  const unresolvedEffects: UnresolvedEffectItem[] = [];
  const seenEffectRuns = new Set<string>();
  for (const m of [...snapshot.missions, ...(snapshot.completedMissions ?? [])]) {
    const tree = missionTrees[m.id] ?? completedTrees[m.id];
    if (tree) {
      for (const item of tree.unresolvedEffects) {
        if (item.effects.length === 0 || seenEffectRuns.has(item.runId)) continue;
        seenEffectRuns.add(item.runId);
        unresolvedEffects.push({
          missionId: m.id,
          missionTitle: m.title,
          missionEpoch: m.epoch,
          runId: item.runId,
          effects: item.effects,
        });
      }
    }
  }
  for (const r of snapshot.running) {
    if (r.missionId && r.pendingUnknownEffects.length > 0 && !seenEffectRuns.has(r.id)) {
      const m = snapshot.missions.find(x => x.id === r.missionId);
      if (m) {
        seenEffectRuns.add(r.id);
        unresolvedEffects.push({
          missionId: m.id,
          missionTitle: m.title,
          missionEpoch: m.epoch,
          runId: r.id,
          effects: r.pendingUnknownEffects,
        });
      }
    }
  }

  const { chat, missionNotes } = buildHostChatTimeline({
    snapshot,
    catalog,
    artifactById,
    approvals,
    unresolvedEffects,
    missionTrees,
    completedTrees,
    messageResults,
    ...(recentEvents ? { recentEvents } : {}),
    ...(selfHealSignals ? { selfHealSignals } : {}),
    ...(missionLifecycleUpdates ? { missionLifecycleUpdates } : {}),
  });

  const scenes: Record<string, SpecialistScene> = {};
  for (const dept of snapshot.departments) {
    const headRun = snapshot.running.find(r => r.roleId === dept.head.id);
    const headSt = dept.lifecycle === "archived"
      ? { status: "paused" as const, label: "已归档" }
      : headRun
        ? runStateLabel(headRun.state)
        : { status: "done" as const, label: dept.kind === "standing" ? "常设待命" : "统筹中" };
    scenes[dept.head.id] = {
      roleId: dept.head.id,
      status: headSt.status,
      statusLabel: headSt.label,
      task: dept.charter || dept.head.profile.responsibilities.join("；"),
      hasBrowser: false,
      takeover: "idle",
      docPreview: [
        `小组职责：${dept.charter}`,
        `组长风格：${dept.head.profile.persona}`,
      ],
      steps: [`组长已就位：${dept.head.profile.title}`, `组内成员：${dept.specialists.length} 位`],
    };
    for (const sp of dept.specialists) {
      const spTask = pickEffectiveTaskForRole(snapshot.tasks, sp.id);
      const spRun = snapshot.running.find(r => r.roleId === sp.id);
      const liveWorker = pickLiveSceneForRole(workerScenes, sp.id);
      const liveBrowser = liveWorker?.browser ?? null;
      const inTakeoverFlow = liveBrowser?.state === "takeover_requested" || liveBrowser?.state === "human_control";
      const lastPageSummary = inTakeoverFlow ? null : (releasedSummaries[sp.id] ?? null);

      const st = liveWorker
        ? formatWorkerStatusTag(liveWorker)
        : spRun
          ? runStateLabel(spRun.state)
          : (spTask?.state === "passed"
            ? { status: "done" as const, label: "已完成" }
            : spTask?.state === "failed"
              ? { status: "paused" as const, label: "异常待处理" }
              : spTask && spTask.state !== "cancelled"
                ? { status: "done" as const, label: "待推进" }
                : { status: "done" as const, label: "待命中" });

      const stepLines: string[] = [`成员已加入：${sp.profile.title}`];
      if (spTask) {
        stepLines.push(isTaskReassigned(spTask) ? `已改派接手任务：${spTask.spec.title}` : `已分配任务：${spTask.spec.title}`);
      }
      if (liveWorker) {
        stepLines.push(`当前进展：${formatWorkerStepText(liveWorker)}`);
        const toolSummary = formatLastToolSummary(liveWorker.lastTool);
        if (toolSummary) stepLines.push(toolSummary);
        if (liveBrowser) {
          stepLines.push(`独立浏览器状态：${formatBrowserStateInfo(liveBrowser.state).label}`);
        }
      } else if (spRun) {
        stepLines.push(`最新状态：${st.label}`);
      }
      if (lastPageSummary) {
        stepLines.push(`已交回独立网页：${lastPageSummary.title || lastPageSummary.url}`);
      }

      const previewLines: string[] = [
        `当前职责：${sp.profile.responsibilities.join("；") || sp.profile.hireReason}`,
        liveWorker
          ? `当前步骤：${formatWorkerStepText(liveWorker)}`
          : (spTask ? `手头任务：${spTask.spec.title}` : "当前没有进行中的操作，等待组长安排下一项任务。"),
      ];
      const recentToolLine = liveWorker ? formatLastToolSummary(liveWorker.lastTool) : null;
      if (recentToolLine) previewLines.push(recentToolLine);

      scenes[sp.id] = {
        roleId: sp.id,
        status: st.status,
        statusLabel: st.label,
        task: spTask?.spec.instructions ?? sp.profile.responsibilities.join("；") ?? sp.profile.hireReason,
        hasBrowser: Boolean(liveBrowser || lastPageSummary),
        ...(liveBrowser?.currentUrl ? { browserUrl: liveBrowser.currentUrl } : {}),
        takeover: liveBrowser?.state === "human_control"
          ? "taken"
          : (liveBrowser?.state === "returning" ? "returning" : "idle"),
        docPreview: previewLines,
        steps: stepLines,
        ...(liveWorker ? { liveWorker } : {}),
        liveBrowser,
        lastPageSummary,
        awaitingTakeover: Boolean(liveWorker?.awaitingTakeover),
        screenshotIndex: liveWorker?.screenshotIndex ?? null,
      };
    }
  }

  const fileDetails: Record<string, FileDetail> = {};
  for (const art of mergedArtifacts) {
    const activeMission = snapshot.missions.find(m => m.id === art.missionId)
      ?? snapshot.completedMissions?.find(m => m.id === art.missionId);
    const doneTree = completedTrees[art.missionId];
    const mTitle = activeMission?.title
      ?? doneTree?.root.title
      ?? (art.kind === "deliverable" ? "已交付成品" : "进行中草稿");
    const kindText = art.kind === "deliverable" ? "正式交付" : "过程草稿";
    fileDetails[art.id] = {
      artifactId: art.id,
      projectTitle: mTitle,
      author: kindText,
      modelUsed: verificationLabel(art.verificationLevel),
      updatedAt: fmtHHMMSS(art.createdAt),
      summary: `${kindText} · 格式 ${art.mediaType} · 大小 ${art.sizeBytes} 字节 · ${verificationLabel(art.verificationLevel)}`,
      rows: [
        ["文件类型", kindText, art.mediaType],
        ["核验状态", verificationLabel(art.verificationLevel), `第 ${art.version} 版`],
        ...art.checks.map<[string, string, string]>(c => [
          c.level === "owner_accepted" ? "归档记录" : (c.level === "peer_reviewed" ? "内部复核" : "自动校验"),
          c.note,
          fmtHHMMSS(c.at),
        ]),
      ],
    };
  }

  const privateScopes = collectPrivateScopeOptions({
    snapshot,
    missionTrees,
    completedTrees,
    evidence: evolution?.evidence ?? [],
  });

  return {
    initialized,
    runtimeView,
    cliStatus,
    toolPolicy,
    toolCapabilities,
    hostDriverStatus,
    importedFiles,
    skills,
    skillCatalog,
    mcpExtensions,
    ruleBook,
    evolution,
    privateScopes,
    workerScenes,
    completedFinalArtifactIds: [...completedFinalSet],
    snapshot,
    messageResults: { ...messageResults },
    artifacts: mergedArtifacts,
    missionTrees,
    completedMissionTrees: { ...completedTrees },
    unresolvedEffects,
    chat,
    missionNotes,
    approvals,
    scenes,
    fileDetails,
    learnings: [],
    rules: [],
    settings: defaultHostSettings(toolPolicy),
    allPaused: snapshot.missions.length > 0 && snapshot.missions.every(m => m.controlState === "paused"),
  };
}
