import type {
  ArtifactSummary, CompanyId, ConsoleSnapshot, Id, MessageId, MessageResult, Mission,
  MissionTree, ModelPick, RoleId, Run, RuntimeView, SegmentId, VersionId,
} from "@pios/contracts";
import { deriveExecutiveModelCatalog, formatModelWithThinking } from "./catalog.ts";
import type {
  ApprovalDisplay, ChatItem, ConsoleProjection, ConsoleSettings, FileDetail,
  MissionProgressNote, SpecialistScene, UnresolvedEffectItem,
} from "./types.ts";

export function defaultHostSettings(): ConsoleSettings {
  return {
    agyActive: "",
    agyAccounts: [],
    proxyOn: false,
    proxyText: "在「模型与账号」里管理固定出口代理",
    builtinBrowser: false,
    assistantDesktop: false,
    hostControl: false,
    askBeforeOutbound: true,
    askBeforeEditFile: true,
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
        title: "总经理",
        responsibilities: ["与老板对话、统筹安排与把关交付"],
        persona: "直接、靠谱、清晰",
        modelRoute: placeholderPick,
        skillRefs: [],
        toolCaps: [],
        workspaceTemplate: "executive",
        hireReason: "默认总经理",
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

function fmtHHMM(ts: number): string {
  if (!ts) return "";
  return new Date(ts).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
}

function verificationLabel(level: ArtifactSummary["verificationLevel"]): string {
  switch (level) {
    case "owner_accepted": return "你已确认验收";
    case "peer_reviewed": return "主管已审阅通过";
    case "checked": return "系统已核验完整";
    default: return "待核验";
  }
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
    : "已立项，正在协调对应部门推进。";
}

export function projectHostSnapshot(params: {
  readonly initialized: boolean;
  readonly snapshot: ConsoleSnapshot;
  readonly runtimeView: RuntimeView | null;
  readonly artifacts: readonly ArtifactSummary[];
  readonly missionTrees: Readonly<Record<string, MissionTree>>;
  readonly messageResults: Readonly<Record<string, MessageResult>>;
}): ConsoleProjection {
  const { initialized, snapshot, runtimeView, artifacts, missionTrees, messageResults } = params;
  const catalog = runtimeView
    ? deriveExecutiveModelCatalog(runtimeView, snapshot.company.allowedModels)
    : [];

  const approvals: ApprovalDisplay[] = snapshot.waiting.map(card => ({
    id: card.id,
    kind: card.kind,
    missionId: card.missionId,
    missionEpoch: card.missionEpoch,
    targetRev: card.targetRev,
    actionDigest: card.actionDigest,
    who: card.originPath.slice(0, 3).join(" · ") || "部门员工",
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
  for (const m of snapshot.missions) {
    missionBySourceMsg.set(m.sourceMessageId, m);
  }

  const missionNotes: Record<string, MissionProgressNote> = {};
  for (const m of snapshot.missions) {
    const sourceMsg = snapshot.messages.find(msg => msg.id === m.sourceMessageId);
    const mRuns = snapshot.running.filter(r => r.missionId === m.id);
    const unresolvedCount = unresolvedEffects.filter(u => u.missionId === m.id).length;
    missionNotes[m.id] = {
      missionId: m.id,
      latestUpdate: missionUpdateText(m, mRuns, unresolvedCount),
      updatedAt: fmtHHMM(sourceMsg?.createdAt ?? Date.now()),
      gmSnapshotLabel: sourceMsg ? formatModelWithThinking(sourceMsg.executiveModelSnapshot, catalog) : "总经理",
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

  const attachedMissionIds = new Set<string>();
  const attachedApprovalIds = new Set<string>();
  const chat: ChatItem[] = [];

  for (const msg of snapshot.messages) {
    chat.push({
      id: msg.id,
      messageId: msg.id,
      role: "user",
      time: fmtHHMM(msg.createdAt),
      text: msg.content,
      ...(msg.attachments.length > 0 ? { files: msg.attachments.map(a => `附件 ${a.slice(0, 8)}`) } : {}),
    });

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
          time: fmtHHMM(rep.createdAt),
          text: rep.text || (missionId ? "已安排对应部门开始推进这件事。" : "已收到并处理完成。"),
          gmModelLabel: formatModelWithThinking(rep.receipt.route.selected, catalog),
          receipt: rep.receipt,
          ...(missionId ? { missionId } : {}),
          ...(pendingApproval ? { approvalId: pendingApproval.id } : {}),
        });
      }
    } else {
      const liveRun = snapshot.running.find(r => r.target.kind === "chat" && r.target.messageId === msg.id);
      const resInfo = messageResults[msg.id];
      const latestRun = liveRun ?? resInfo?.runs.at(-1);
      if (latestRun && (latestRun.state === "failed" || latestRun.state === "cancelled")) {
        chat.push({
          id: `err-${msg.id}`,
          messageId: msg.id,
          role: "gm",
          time: fmtHHMM(latestRun.createdAt),
          text: latestRun.state === "cancelled"
            ? "这条回复已中途停下。"
            : "刚才连接模型渠道时没能拿到完整回复，请检查渠道或账号设置后再试。",
          gmModelLabel: formatModelWithThinking(msg.executiveModelSnapshot, catalog),
          isError: true,
        });
      } else if (linkedMission) {
        attachedMissionIds.add(linkedMission.id);
        const pendingApproval = approvals.find(
          a => a.missionId === linkedMission.id && a.state === "pending" && !attachedApprovalIds.has(a.id),
        );
        if (pendingApproval) attachedApprovalIds.add(pendingApproval.id);
        chat.push({
          id: `mission-${linkedMission.id}`,
          messageId: msg.id,
          role: "gm",
          time: fmtHHMM(msg.createdAt),
          text: `已开启「${linkedMission.title}」并交给团队推进。`,
          gmModelLabel: formatModelWithThinking(msg.executiveModelSnapshot, catalog),
          missionId: linkedMission.id,
          ...(pendingApproval ? { approvalId: pendingApproval.id } : {}),
        });
      } else if (liveRun) {
        chat.push({
          id: `pending-${msg.id}`,
          messageId: msg.id,
          role: "gm",
          time: fmtHHMM(msg.createdAt),
          text: "正在思考并连接模型渠道…",
          gmModelLabel: formatModelWithThinking(msg.executiveModelSnapshot, catalog),
          isPending: true,
        });
      }
    }
  }

  for (const rep of orphanReplies) {
    chat.push({
      id: `reply-${rep.runId}`,
      role: "gm",
      time: fmtHHMM(rep.createdAt),
      text: rep.text,
      gmModelLabel: formatModelWithThinking(rep.receipt.route.selected, catalog),
      receipt: rep.receipt,
      ...(rep.missionId ? { missionId: rep.missionId } : {}),
    });
  }

  for (const m of snapshot.missions) {
    if (attachedMissionIds.has(m.id)) continue;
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

  const scenes: Record<string, SpecialistScene> = {};
  for (const dept of snapshot.departments) {
    for (const sp of dept.specialists) {
      const spTask = snapshot.tasks.find(t => t.ownerRoleId === sp.id);
      const spRun = snapshot.running.find(r => r.roleId === sp.id);
      const st = spRun
        ? runStateLabel(spRun.state)
        : (spTask?.state === "passed"
          ? { status: "done" as const, label: "已完成" }
          : { status: "working" as const, label: spTask ? "待推进" : "待命中" });
      scenes[sp.id] = {
        roleId: sp.id,
        status: st.status,
        statusLabel: st.label,
        task: spTask?.spec.instructions ?? sp.profile.responsibilities.join("；") ?? sp.profile.hireReason,
        hasBrowser: false,
        takeover: "idle",
        docPreview: [
          `当前职责：${sp.profile.responsibilities.join("；")}`,
          spTask ? `手头任务：${spTask.spec.title}` : "当前没有待办任务，等待负责人派活。",
          "提示：实时内置浏览器画面与人工接管将在下一阶段执行工具模块接入后启用。",
        ],
        steps: [
          `岗位已任命：${sp.profile.title}`,
          ...(spTask ? [`已分配任务：${spTask.spec.title}`] : []),
          ...(spRun ? [`最新运行状态：${st.label}`] : []),
        ],
      };
    }
  }

  const mergedArtifacts = artifacts.length > 0 ? artifacts : snapshot.recent;
  const fileDetails: Record<string, FileDetail> = {};
  for (const art of mergedArtifacts) {
    const mTitle = snapshot.missions.find(m => m.id === art.missionId)?.title
      ?? (art.kind === "deliverable" ? "已交付成品" : "进行中草稿");
    const kindText = art.kind === "deliverable" ? "正式交付" : "过程草稿";
    fileDetails[art.id] = {
      artifactId: art.id,
      projectTitle: mTitle,
      author: kindText,
      modelUsed: verificationLabel(art.verificationLevel),
      updatedAt: fmtHHMM(art.createdAt),
      summary: `${kindText} · 格式 ${art.mediaType} · 大小 ${art.sizeBytes} 字节 · ${verificationLabel(art.verificationLevel)}`,
      rows: [
        ["文件类型", kindText, art.mediaType],
        ["核验状态", verificationLabel(art.verificationLevel), `第 ${art.version} 版`],
        ...art.checks.map<[string, string, string]>(c => [
          c.level === "owner_accepted" ? "老板验收" : (c.level === "peer_reviewed" ? "主管审阅" : "系统校验"),
          c.note,
          fmtHHMM(c.at),
        ]),
      ],
    };
  }

  return {
    initialized,
    runtimeView,
    snapshot,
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
    settings: defaultHostSettings(),
    allPaused: snapshot.missions.length > 0 && snapshot.missions.every(m => m.controlState === "paused"),
  };
}
