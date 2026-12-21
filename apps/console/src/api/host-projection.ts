import type {
  ArtifactId, ArtifactSummary, CliStatus, CompanyId, ConsoleSnapshot, EvolutionView,
  HostDriverStatus, Id, ImportedFileSummary, McpExtensionView, MessageId, MessageResult, Mission,
  MissionTree, ModelPick, PageSummary, PiSkillCatalog, RoleId, RuleBook, Run, RuntimeView, SegmentId,
  SkillSummary, ToolCapabilities, ToolPolicy, VersionId, WorkerScene,
} from "@pios/contracts";
import { formatVerificationBadge } from "./artifact-showcase-format.ts";
import { deriveExecutiveModelCatalog, formatModelWithThinking } from "./catalog.ts";
import {
  buildRunDiagnosticSummary, formatRunFailureText, isCancelledRun, isDirectDepartmentMessage,
} from "./chat-format.ts";
import { formatMessageClock } from "./context-menu.ts";
import { collectPrivateScopeOptions } from "./learning-format.ts";
import { isTaskReassigned, pickEffectiveTaskForRole } from "./supervision-format.ts";
import {
  formatBrowserStateInfo, formatLastToolSummary, formatWorkerStatusTag, formatWorkerStepText,
} from "./tools-format.ts";
import type {
  ApprovalDisplay, ChatItem, ConsoleProjection, ConsoleSettings, FileDetail,
  MissionProgressNote, SpecialistScene, UnresolvedEffectItem,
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

function isInternalHandoffMessage(clientId: string): boolean {
  return clientId.startsWith("brain-escalate-") || clientId.startsWith("standing-route-");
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

function missionUpdateText(mission: Mission, runs: readonly Run[], unresolvedCount: number): string {
  if (mission.controlState === "pausing") return "正在安全停下手头步骤，请稍候片刻…";
  if (mission.controlState === "paused") {
    return unresolvedCount > 0
      ? "已停下，但有尚未核实的外部步骤，需要你确认后再决定继续或取消。"
      : "已按要求安全暂停，随时可以点击「继续做」恢复，或取消这件事。";
  }
  if (mission.controlState === "completed") return "已顺利完成，最终成品已放到「文件」里。";
  if (mission.controlState === "cancelled") return "这件事已取消。";
  const waiting = runs.some(r => r.state === "waiting_approval");
  if (waiting) return "正在等你点个头确认，确认后会自动往下推进。";
  const activeCount = runs.filter(r => r.state === "running" || r.state === "queued").length;
  return activeCount > 0
    ? `当前有 ${activeCount} 个执行步骤正在推进中。`
    : "已立项，正在协调对应小组推进。";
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
}): ConsoleProjection {
  const {
    initialized, snapshot, runtimeView, cliStatus, toolPolicy, toolCapabilities, hostDriverStatus,
    importedFiles, skills, skillCatalog, mcpExtensions, ruleBook, evolution, workerScenes, releasedSummaries,
    artifacts, missionTrees, completedTrees, messageResults,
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

  const approvals: ApprovalDisplay[] = snapshot.waiting.map(card => ({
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
    state: card.state === "expired" ? "cancelled" : card.state,
    note: card.decisionNote ?? "",
  }));

  const unresolvedEffects: UnresolvedEffectItem[] = [];
  const seenEffectRuns = new Set<string>();
  for (const m of snapshot.missions) {
    const tree = missionTrees[m.id];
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

  const missionBySourceMsg = new Map<MessageId, Mission>();
  for (const m of snapshot.missions) missionBySourceMsg.set(m.sourceMessageId, m);
  for (const tree of Object.values(completedTrees)) {
    if (!missionBySourceMsg.has(tree.root.sourceMessageId)) {
      missionBySourceMsg.set(tree.root.sourceMessageId, tree.root);
    }
  }

  const missionNotes: Record<string, MissionProgressNote> = {};
  for (const m of snapshot.missions) {
    const sourceMsg = snapshot.messages.find(msg => msg.id === m.sourceMessageId);
    const mRuns = snapshot.running.filter(r => r.missionId === m.id);
    const unresolvedCount = unresolvedEffects.filter(u => u.missionId === m.id).length;
    missionNotes[m.id] = {
      missionId: m.id,
      latestUpdate: missionUpdateText(m, mRuns, unresolvedCount),
      updatedAt: fmtHHMMSS(sourceMsg?.createdAt ?? Date.now()),
      gmSnapshotLabel: sourceMsg ? formatModelWithThinking(sourceMsg.executiveModelSnapshot, catalog) : "派司",
    };
  }

  const repliesByMsg = new Map<MessageId, typeof snapshot.replies[number][]>();
  const orphanReplies: typeof snapshot.replies[number][] = [];
  for (const rep of snapshot.replies) {
    if (rep.messageId) {
      const list = repliesByMsg.get(rep.messageId) ?? [];
      list.push(rep);
      repliesByMsg.set(rep.messageId, list);
    } else {
      orphanReplies.push(rep);
    }
  }

  const currentSegmentMsgIds = new Set<MessageId>(snapshot.messages.map(m => m.id));
  const attachedMissionIds = new Set<string>();
  const attachedApprovalIds = new Set<string>();
  const chat: ChatItem[] = [];

  for (const msg of snapshot.messages) {
    // Keep direct role-targeted messages in the department direct-chat panel instead of main chat.
    if (isDirectDepartmentMessage(msg, snapshot)) {
      continue;
    }
    const isInternalHandoff = isInternalHandoffMessage(msg.clientId);
    const lanePatch = msg.chatLane ? { chatLane: msg.chatLane } : {};
    if (!isInternalHandoff) {
      const fileLabels = msg.attachments.map(attId => {
        const art = artifactById.get(attId);
        return art ? `${art.title}（第 ${art.version} 版）` : `附件 ${attId.slice(0, 8)}`;
      });
      const importedFileNames = (msg.importedFiles ?? []).map(f => f.name);
      chat.push({
        id: msg.id,
        messageId: msg.id,
        role: "user",
        time: fmtHHMMSS(msg.createdAt),
        createdAt: msg.createdAt,
        text: msg.content,
        ...lanePatch,
        ...(fileLabels.length > 0 ? { files: fileLabels } : {}),
        ...(importedFileNames.length > 0 ? { importedFileNames } : {}),
      });
    }

    const msgReplies = repliesByMsg.get(msg.id) ?? [];
    const linkedMission = missionBySourceMsg.get(msg.id);

    if (msgReplies.length > 0) {
      for (const rep of msgReplies) {
        const missionId = rep.missionId ?? linkedMission?.id;
        if (missionId) attachedMissionIds.add(missionId);
        const pendingApproval = missionId
          ? approvals.find(a => a.missionId === missionId && a.state === "pending" && !attachedApprovalIds.has(a.id))
          : undefined;
        if (pendingApproval) attachedApprovalIds.add(pendingApproval.id);
        chat.push({
          id: `reply-${rep.runId}`,
          messageId: msg.id,
          role: "gm",
          time: fmtHHMMSS(rep.createdAt),
          createdAt: rep.createdAt,
          text: rep.text || (missionId ? "已安排对应小组开始推进这件事。" : "已收到并处理完成。"),
          gmModelLabel: formatModelWithThinking(rep.receipt.route.selected, catalog),
          receipt: rep.receipt,
          ...lanePatch,
          ...(missionId ? { missionId } : {}),
          ...(pendingApproval ? { approvalId: pendingApproval.id } : {}),
        });
      }
    } else {
      const liveRun = snapshot.running.find(r => r.target.kind === "chat" && r.target.messageId === msg.id);
      const resInfo = messageResults[msg.id];
      const latestRun = liveRun ?? resInfo?.runs.at(-1);
      if (latestRun && (latestRun.state === "failed" || latestRun.state === "cancelled")) {
        const cancelled = isCancelledRun(latestRun);
        const modelLabel = formatModelWithThinking(msg.executiveModelSnapshot, catalog);
        const timeLabel = fmtHHMMSS(latestRun.createdAt);
        const diag = cancelled
          ? null
          : buildRunDiagnosticSummary({
              failureKey: latestRun.failureKey,
              modelLabel,
              time: timeLabel,
              runId: latestRun.id,
              scope: "chat",
            });
        chat.push({
          id: `err-${msg.id}`,
          messageId: msg.id,
          role: "gm",
          time: timeLabel,
          createdAt: latestRun.createdAt,
          text: cancelled ? "这条回复已中途停下。" : formatRunFailureText(latestRun.failureKey, "chat"),
          gmModelLabel: modelLabel,
          isError: !cancelled,
          ...lanePatch,
          ...(!cancelled && latestRun.failureKey ? { failureKey: latestRun.failureKey } : {}),
          ...(diag ? {
            diagnosticSummary: {
              stage: diag.stage,
              code: diag.code,
              copyText: diag.copyText,
            },
          } : {}),
        });
      } else if (linkedMission) {
        attachedMissionIds.add(linkedMission.id);
        const pendingApproval = approvals.find(
          a => a.missionId === linkedMission.id && a.state === "pending" && !attachedApprovalIds.has(a.id),
        );
        if (pendingApproval) attachedApprovalIds.add(pendingApproval.id);
        const doneText = linkedMission.controlState === "completed"
          ? `「${linkedMission.title}」已完成并交付，请前往「文件」查看或导出成品。`
          : `已开启「${linkedMission.title}」并交给团队推进。`;
        chat.push({
          id: `mission-${linkedMission.id}`,
          messageId: msg.id,
          role: "gm",
          time: fmtHHMMSS(msg.createdAt),
          createdAt: msg.createdAt,
          text: doneText,
          gmModelLabel: formatModelWithThinking(msg.executiveModelSnapshot, catalog),
          ...lanePatch,
          ...(snapshot.missions.some(m => m.id === linkedMission.id) ? { missionId: linkedMission.id } : {}),
          ...(pendingApproval ? { approvalId: pendingApproval.id } : {}),
        });
      } else if (liveRun) {
        chat.push({
          id: `pending-${msg.id}`,
          messageId: msg.id,
          role: "gm",
          time: fmtHHMMSS(msg.createdAt),
          createdAt: msg.createdAt,
          text: "正在思考并连接模型渠道…",
          gmModelLabel: formatModelWithThinking(msg.executiveModelSnapshot, catalog),
          isPending: true,
          ...lanePatch,
        });
      }
    }
  }

  for (const rep of orphanReplies) {
    chat.push({
      id: `reply-${rep.runId}`,
      role: "gm",
      time: fmtHHMMSS(rep.createdAt),
      createdAt: rep.createdAt,
      text: rep.text,
      gmModelLabel: formatModelWithThinking(rep.receipt.route.selected, catalog),
      receipt: rep.receipt,
      ...(rep.missionId ? { missionId: rep.missionId } : {}),
    });
  }

  if (currentSegmentMsgIds.size > 0) {
    for (const m of snapshot.missions) {
      if (attachedMissionIds.has(m.id) || !currentSegmentMsgIds.has(m.sourceMessageId)) continue;
      const pendingApproval = approvals.find(
        a => a.missionId === m.id && a.state === "pending" && !attachedApprovalIds.has(a.id),
      );
      if (pendingApproval) attachedApprovalIds.add(pendingApproval.id);
      chat.push({
        id: `active-mission-${m.id}`,
        role: "gm",
        time: missionNotes[m.id]?.updatedAt ?? "",
        text: `进行中的事项：${m.title}`,
        missionId: m.id,
        ...(pendingApproval ? { approvalId: pendingApproval.id } : {}),
      });
    }
  }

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
              : { status: "done" as const, label: spTask ? "待推进" : "待命中" });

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
    const activeMission = snapshot.missions.find(m => m.id === art.missionId);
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
