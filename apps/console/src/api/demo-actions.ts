import { ATTACHMENT_MAX_COUNT, ATTACHMENT_MAX_FILE_BYTES, formatAttachmentBytes } from "@pios/contracts";
import type {
  ArtifactId, ArtifactSummary, AttachmentTransformInfo, DepartmentId, DepartmentView, Id,
  ImportBatchNormalizeReply, ImportedFileRef, ImportedFileSummary,
  Mission, MissionId, ModelPick, RoleId, RoleView, RunId, Task, TaskId, VersionId,
} from "@pios/contracts";
import { formatModelWithThinking } from "./catalog.ts";
import { sanitizeImportFileName, toImportedFileRef } from "./tools-admin-format.ts";
import type { ConsoleProjection, SpecialistScene } from "./types.ts";

export interface DemoActionContext {
  readonly nextId: (prefix: string) => string;
  readonly nowHHMM: () => string;
  readonly cancelledTaskStates: Map<MissionId, ReadonlyMap<TaskId, Task["state"]>>;
  readonly prevStatusLabels: Map<string, string>;
}

export function applySubmitMessage(
  state: ConsoleProjection,
  ctx: DemoActionContext,
  content: string,
  targetMissionId?: MissionId,
  attachedFiles?: readonly string[],
  importedFileNames?: readonly string[],
  importedFiles?: readonly ImportedFileRef[],
): ConsoleProjection {
  const text = content.trim();
  if (!text) return state;
  const now = Date.now();
  const time = ctx.nowHHMM();
  const gmPick = state.snapshot.executive.profile.modelRoute;
  const gmLabel = formatModelWithThinking(gmPick);
  const resolvedImports = importedFiles && importedFiles.length > 0 ? importedFiles : undefined;
  const resolvedImportNames = importedFileNames && importedFileNames.length > 0
    ? importedFileNames
    : resolvedImports?.map(f => f.name);
  const userItem = {
    id: ctx.nextId("chat-u"),
    role: "user" as const,
    time,
    createdAt: now,
    text,
    ...(attachedFiles && attachedFiles.length > 0 ? { files: attachedFiles } : {}),
    ...(resolvedImportNames && resolvedImportNames.length > 0 ? { importedFileNames: resolvedImportNames } : {}),
    ...(resolvedImports ? { importedFiles: resolvedImports } : {}),
  };

  if (/^(以后|从现在起|定条规矩|记住)/.test(text) && !targetMissionId) {
    const clean = text.replace(/^(以后[，,]?|从现在起[，,]?|定条规矩[：:，,]?|记住[：:，,]?)/, "").trim() || text;
    return {
      ...state,
      rules: [{ id: ctx.nextId("rule"), text: clean, enabled: true }, ...state.rules],
      chat: [
        ...state.chat,
        userItem,
        {
          id: ctx.nextId("chat-g"),
          role: "gm",
          time,
          createdAt: now,
          gmModelLabel: gmLabel,
          text: "记下了！我已经写进「成长 › 我定过的规矩」里，从现在开始派司和所有小组照着办，不合适随时可以关掉或删掉。",
        },
      ],
    };
  }

  if (targetMissionId) {
    const target = state.snapshot.missions.find(m => m.id === targetMissionId);
    if (target) {
      const oldNote = state.missionNotes[targetMissionId];
      return {
        ...state,
        missionNotes: {
          ...state.missionNotes,
          [targetMissionId]: {
            missionId: targetMissionId,
            latestUpdate: `刚收到你的补充：「${text}」，组长已经转给成员按新要求调整。`,
            updatedAt: time,
            gmSnapshotLabel: oldNote?.gmSnapshotLabel ?? gmLabel,
          },
        },
        chat: [
          ...state.chat,
          userItem,
          {
            id: ctx.nextId("chat-g"),
            role: "gm",
            time,
            createdAt: now,
            gmModelLabel: gmLabel,
            text: `收到，我已经把这条补充直接转给「${target.title}」的负责人了，不会串到别的项目里。`,
          },
        ],
      };
    }
  }

  const isSimple = text.length <= 22 && (!attachedFiles || attachedFiles.length === 0)
    && !/(项目|方案|排期|简报|报告|整理|表格|核查|对比|做一份|帮我做)/.test(text);
  if (isSimple) {
    return {
      ...state,
      chat: [
        ...state.chat,
        userItem,
        {
          id: ctx.nextId("chat-g"),
          role: "gm",
          time,
          createdAt: now,
          gmModelLabel: gmLabel,
          text: `好想法。关于「${text}」，你可以先告诉我最看重的 1 到 2 个结果，如果要让我直接拉个小组落地做出文件，说一声我就安排。`,
        },
      ],
    };
  }

  const missionId = ctx.nextId("m") as MissionId;
  const deptId = ctx.nextId("dept") as DepartmentId;
  const stripped = text.replace(/^(帮我新开个项目[，,]?|帮我|新开个项目[，,]?|做一份|整理一份|顺便再帮我做件事[：:]?)/, "").trim();
  const title = stripped.length > 18 ? `${stripped.slice(0, 18)}…` : (stripped || "新安排的专项工作");
  const deptName = `${title.slice(0, 4)}部`;
  const headId = ctx.nextId("head") as RoleId;
  const sp1Id = ctx.nextId("emp") as RoleId;
  const sp2Id = ctx.nextId("emp") as RoleId;
  const gptPick: ModelPick = { provider: "api", model: "gpt-5-4", thinking: "高", fast: true };
  const agyPick: ModelPick = { provider: "antigravity", model: "gemini-4-neon", thinking: "高", fast: true };

  const makeDeptRole = (id: RoleId, kind: "head" | "specialist", rTitle: string, pick: ModelPick, reason: string): RoleView => {
    const verId = (`ver-${id}-1`) as VersionId;
    return {
      companyId: state.snapshot.company.id,
      id,
      kind,
      departmentId: deptId,
      profileHead: verId,
      rev: 1,
      status: "active",
      profile: {
        id: verId, roleId: id, kind, parentId: null, version: 1,
        authoredBy: state.snapshot.company.ownerPrincipal, createdAt: Date.now(),
        title: rTitle, responsibilities: [reason], persona: reason, modelRoute: pick,
        skillRefs: [], toolCaps: [], workspaceTemplate: kind, hireReason: reason,
      },
    };
  };

  const head = makeDeptRole(headId, "head", `${deptName}负责人`, gmPick, `统筹${title}`);
  const sp1 = makeDeptRole(sp1Id, "specialist", "调研整理员", gptPick, "梳理核心材料与要点");
  const sp2 = makeDeptRole(sp2Id, "specialist", "方案撰稿员", agyPick, "撰写清晰可读的成品文件");

  const newDept: DepartmentView = {
    companyId: state.snapshot.company.id, id: deptId, name: deptName, charter: title,
    headRoleId: headId, kind: "project", missionId, lifecycle: "active", rev: 1,
    head, specialists: [sp1, sp2], activeTasks: 2, liveRuns: 2, waiting: 0,
  };
  const newMission: Mission = {
    id: missionId, depth: 0, companyId: state.snapshot.company.id,
    executiveRoleId: state.snapshot.executive.id, sourceMessageId: ctx.nextId("msg") as Id<"message">,
    title, goal: text, acceptance: [], hardConstraints: [], rev: 1, epoch: 1,
    controlState: "active", resultArtifactId: null,
  };

  const overlap = state.learnings.find(l => l.id === "lrn-overlap");
  const hitRule = overlap?.status === "active" && /(排期|日程|时间)/.test(text);

  return {
    ...state,
    snapshot: {
      ...state.snapshot,
      departments: [...state.snapshot.departments, newDept],
      missions: [...state.snapshot.missions, newMission],
    },
    missionNotes: {
      ...state.missionNotes,
      [missionId]: {
        missionId,
        latestUpdate: hitRule
          ? "刚启用了你试用的「排期防撞车检查」，2 位员工正在同步梳理和核对。"
          : "刚拉起小组，2 位不同模型的员工已经开始分工干活了。",
        updatedAt: time,
        gmSnapshotLabel: gmLabel,
      },
    },
    scenes: {
      ...state.scenes,
      [sp1Id]: {
        roleId: sp1Id, status: "working", statusLabel: "梳理资料中",
        task: `把「${text}」需要的关键信息和材料整理清楚。`,
        hasBrowser: false, takeover: "idle",
        docPreview: [`正在根据你的要求拆解要点：${text}`, "整理完交给撰稿员汇总成清晰文档。"],
        steps: [`${time} 接到任务，开始整理关键信息`],
      },
      [sp2Id]: {
        roleId: sp2Id, status: "working", statusLabel: "同步起草中",
        task: "把核对好的内容写成一版清晰、好读的成品放到「文件」里。",
        hasBrowser: false, takeover: "idle",
        docPreview: ["文档大纲已经搭好，等资料核对完马上出成品。"],
        steps: [`${time} 搭好成品框架，等待要点汇入`],
      },
    },
    chat: [
      ...state.chat,
      userItem,
      {
        id: ctx.nextId("chat-g"),
        role: "gm",
        time,
        createdAt: now,
        gmModelLabel: gmLabel,
        text: `好，我新拉了一个「${deptName}」，已经安排负责人带着 2 位员工开始做了，做完我检查好直接放到「文件」里给你。`,
        missionId,
      },
    ],
  };
}

export function applyPauseMission(
  state: ConsoleProjection,
  ctx: DemoActionContext,
  missionId: MissionId
): ConsoleProjection {
  const time = ctx.nowHHMM();
  const target = state.snapshot.missions.find(m => m.id === missionId);
  if (!target || target.controlState === "paused" || target.controlState === "completed") return state;

  const dept = state.snapshot.departments.find(d => d.missionId === missionId);
  const deptRoleIds = new Set(dept ? dept.specialists.map(s => s.id) : []);

  const nextScenes: Record<string, SpecialistScene> = { ...state.scenes };
  for (const rid of deptRoleIds) {
    const sc = nextScenes[rid];
    if (sc && sc.status !== "done") {
      ctx.prevStatusLabels.set(rid, sc.statusLabel);
      nextScenes[rid] = { ...sc, status: "paused", statusLabel: "已暂停" };
    }
  }

  const nextApprovals = state.approvals.map(a =>
    a.missionId === missionId && a.state === "pending"
      ? { ...a, state: "cancelled" as const, note: "这件事已经暂停，不需要确认了" }
      : a
  );

  const other = state.snapshot.missions.find(m => m.id !== missionId && m.controlState === "active");
  let nextRecent = state.snapshot.recent;
  let nextFileDetails = state.fileDetails;
  const nextNotes = {
    ...state.missionNotes,
    [missionId]: {
      missionId,
      latestUpdate: "已按你的要求暂停，这件事相关的确认已自动取消，随时可以再恢复。",
      updatedAt: time,
      gmSnapshotLabel: state.missionNotes[missionId]?.gmSnapshotLabel ?? "",
    },
  };

  if (other) {
    const otherDept = state.snapshot.departments.find(d => d.missionId === other.id);
    if (otherDept) {
      for (const sp of otherDept.specialists) {
        const sc = nextScenes[sp.id];
        if (sc) nextScenes[sp.id] = { ...sc, status: "done", statusLabel: "已完成" };
      }
    }
    nextNotes[other.id] = {
      missionId: other.id,
      latestUpdate: "没有受暂停影响，已经全部做好并放进「文件」里了。",
      updatedAt: time,
      gmSnapshotLabel: state.missionNotes[other.id]?.gmSnapshotLabel ?? "",
    };
    const doneId = "file-q1-done" as ArtifactId;
    if (!nextFileDetails[doneId]) {
      const doneSummary: ArtifactSummary = {
        id: doneId, missionId: other.id, taskId: null, runId: "run-q1-done" as RunId,
        logicalId: "asset-q1" as Id<"asset">, version: 1, parentArtifactId: null,
        title: `《${other.title}》`, kind: "deliverable", mediaType: "text/markdown",
        contentHash: "hash-q1-1", sizeBytes: 15200, checks: [], verificationLevel: "peer_reviewed",
        createdAt: Date.now(),
      };
      nextRecent = [doneSummary, ...nextRecent];
      nextFileDetails = {
        ...nextFileDetails,
        [doneId]: {
          artifactId: doneId,
          projectTitle: other.title,
          author: "运营小组 · 分析员 & 撰稿员",
          modelUsed: "GPT-5.4 Codex + Claude Opus 4.6",
          updatedAt: time,
          summary: "核心结论：Q1 华东客户续费波动主要出在售后响应和定制确认偏慢，已附上 3 条下季度可直接执行的改进办法。",
          rows: [
            ["第一原因：售后响应慢", "8 家客户提到", "建议重点客户 24 小时内给回音"],
            ["第二原因：定制方案来回久", "6 家客户提到", "建议先出标准模板减少反复沟通"],
            ["第三原因：区域竞品促销", "4 家客户提到", "建议提前 30 天回访老客户"],
          ],
        },
      };
    }
  }

  const nextMissions = state.snapshot.missions.map(m => {
    if (m.id === missionId) return { ...m, controlState: "paused" as const, epoch: m.epoch + 1 };
    if (other && m.id === other.id) return { ...m, controlState: "completed" as const };
    return m;
  });

  return {
    ...state,
    snapshot: { ...state.snapshot, missions: nextMissions, recent: nextRecent },
    artifacts: nextRecent,
    missionNotes: nextNotes,
    approvals: nextApprovals,
    scenes: nextScenes,
    fileDetails: nextFileDetails,
  };
}

export function applyResumeMission(
  state: ConsoleProjection,
  ctx: DemoActionContext,
  missionId: MissionId
): ConsoleProjection {
  const time = ctx.nowHHMM();
  const dept = state.snapshot.departments.find(d => d.missionId === missionId);
  const nextScenes: Record<string, SpecialistScene> = { ...state.scenes };
  if (dept) {
    for (const sp of dept.specialists) {
      const sc = nextScenes[sp.id];
      if (sc && sc.status === "paused") {
        nextScenes[sp.id] = { ...sc, status: "working", statusLabel: ctx.prevStatusLabels.get(sp.id) ?? "继续处理中" };
      }
    }
  }
  return {
    ...state,
    snapshot: {
      ...state.snapshot,
      missions: state.snapshot.missions.map(m =>
        m.id === missionId ? { ...m, controlState: "active" as const, epoch: m.epoch + 1 } : m
      ),
    },
    missionNotes: {
      ...state.missionNotes,
      [missionId]: {
        missionId,
        latestUpdate: "已从刚才停下的地方继续往下推进。",
        updatedAt: time,
        gmSnapshotLabel: state.missionNotes[missionId]?.gmSnapshotLabel ?? "",
      },
    },
    scenes: nextScenes,
  };
}

export function applyCancelMission(
  state: ConsoleProjection,
  ctx: DemoActionContext,
  missionId: MissionId,
): ConsoleProjection {
  const target = state.snapshot.missions.find(m => m.id === missionId);
  if (!target || target.controlState === "completed" || target.controlState === "cancelled") return state;
  const cancelledMission: Mission = {
    ...target, controlState: "cancelled", epoch: target.epoch + 1, rev: target.rev + 1,
  };
  const prevTree = state.missionTrees[missionId];
  const nextTrees = { ...state.missionTrees };
  delete nextTrees[missionId];
  const nextCompletedTrees = { ...(state.completedMissionTrees ?? {}) };
  const cascade = new Map((prevTree?.tasks ?? state.snapshot.tasks.filter(t => t.missionId === missionId))
    .filter(t => t.state !== "passed" && t.state !== "cancelled").map(t => [t.id, t.state]));
  ctx.cancelledTaskStates.set(missionId, cascade);
  const cancelTask = (task: Task): Task => cascade.has(task.id) ? { ...task, state: "cancelled" } : task;
  if (prevTree) {
    nextCompletedTrees[missionId] = {
      ...prevTree,
      root: cancelledMission,
      tasks: prevTree.tasks.map(cancelTask),
    };
  }
  const prevCompleted = (state.snapshot.completedMissions ?? []).filter(m => m.id !== missionId);
  return {
    ...state,
    snapshot: {
      ...state.snapshot,
      missions: state.snapshot.missions.filter(m => m.id !== missionId),
      completedMissions: [cancelledMission, ...prevCompleted],
      tasks: state.snapshot.tasks.map(cancelTask),
    },
    missionTrees: nextTrees,
    completedMissionTrees: nextCompletedTrees,
    missionNotes: {
      ...state.missionNotes,
      [missionId]: {
        missionId,
        latestUpdate: "这件事已取消。",
        updatedAt: ctx.nowHHMM(),
        gmSnapshotLabel: state.missionNotes[missionId]?.gmSnapshotLabel ?? "",
      },
    },
  };
}

export function applyRestoreMission(
  state: ConsoleProjection,
  ctx: DemoActionContext,
  missionId: MissionId,
  note?: string,
): ConsoleProjection {
  const target = state.snapshot.completedMissions?.find(m => m.id === missionId)
    ?? state.snapshot.missions.find(m => m.id === missionId);
  if (!target || target.controlState !== "cancelled") return state;
  const restoredMission: Mission = {
    ...target, controlState: "active", epoch: target.epoch + 1, rev: target.rev + 1,
  };
  const prevTree = state.completedMissionTrees?.[missionId] ?? state.missionTrees[missionId];
  const nextCompletedTrees = { ...(state.completedMissionTrees ?? {}) };
  delete nextCompletedTrees[missionId];
  const nextTrees = { ...state.missionTrees };
  const cascade = ctx.cancelledTaskStates.get(missionId);
  ctx.cancelledTaskStates.delete(missionId);
  const restoreTask = (task: Task): Task => {
    const previous = cascade?.get(task.id);
    if (task.state !== "cancelled" || !previous) return task;
    return { ...task, state: previous === "running" ? "queued" : previous };
  };
  if (prevTree) {
    nextTrees[missionId] = {
      ...prevTree,
      root: restoredMission,
      tasks: prevTree.tasks.map(restoreTask),
    };
  }
  const restActive = state.snapshot.missions.filter(m => m.id !== missionId);
  return {
    ...state,
    snapshot: {
      ...state.snapshot,
      missions: [...restActive, restoredMission],
      completedMissions: (state.snapshot.completedMissions ?? []).filter(m => m.id !== missionId),
      tasks: state.snapshot.tasks.map(restoreTask),
    },
    missionTrees: nextTrees,
    completedMissionTrees: nextCompletedTrees,
    missionNotes: {
      ...state.missionNotes,
      [missionId]: {
        missionId,
        latestUpdate: note?.trim() ? `已恢复项目：${note.trim()}` : "项目已从误取消中恢复，正重新衔接推进。",
        updatedAt: ctx.nowHHMM(),
        gmSnapshotLabel: state.missionNotes[missionId]?.gmSnapshotLabel ?? "",
      },
    },
  };
}

// Demo mode has no native codecs. Preserve the entire file in a lossless archive.
export async function gzipDemoFile(bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

// ZIP entries use the same raw deflate payload and CRC as the browser's gzip encoder.
async function zipDemoFiles(
  items: readonly ImportedFileRef[], read: (id: string) => Uint8Array<ArrayBuffer>,
): Promise<Uint8Array<ArrayBuffer> | null> {
  const data: BlobPart[] = [];
  const directory: BlobPart[] = [];
  let offset = 0;
  let dirSize = 0;
  for (const [i, item] of items.entries()) {
    const bytes = read(item.id);
    if (bytes.length !== item.sizeBytes || sanitizeImportFileName(item.name) !== item.name) return null;
    const name = new TextEncoder().encode(`${i + 1}-${item.name}`);
    const gzip = await gzipDemoFile(bytes);
    if (gzip[3] !== 0) return null; // Don't guess lengths for optional gzip headers.
    const body = gzip.subarray(10, -8);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x800, true); // UTF-8
    local.setUint16(8, 8, true); // deflate
    local.setUint16(12, 33, true); // 1980-01-01
    new Uint8Array(local.buffer, 14, 4).set(gzip.subarray(-8, -4));
    local.setUint32(18, body.length, true);
    local.setUint32(22, bytes.length, true);
    local.setUint16(26, name.length, true);
    const central = new DataView(new ArrayBuffer(46));
    central.setUint32(0, 0x02014b50, true);
    central.setUint16(4, 20, true);
    new Uint8Array(central.buffer, 6, 26).set(new Uint8Array(local.buffer, 4));
    central.setUint32(42, offset, true);
    data.push(local.buffer, name, body);
    directory.push(central.buffer, name);
    offset += local.byteLength + name.length + body.length;
    dirSize += central.byteLength + name.length;
    if (offset + dirSize + 22 > ATTACHMENT_MAX_FILE_BYTES) return null;
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, items.length, true);
  end.setUint16(10, items.length, true);
  end.setUint32(12, dirSize, true);
  end.setUint32(16, offset, true);
  return new Uint8Array(await new Blob([...data, ...directory, end.buffer]).arrayBuffer());
}

export async function normalizeDemoBatch(
  items: readonly ImportedFileRef[], read: (id: string) => Uint8Array<ArrayBuffer>,
  save: (name: string, data: Uint8Array<ArrayBuffer>, transform: AttachmentTransformInfo) => ImportedFileSummary,
): Promise<ImportBatchNormalizeReply> {
  if (items.length <= ATTACHMENT_MAX_COUNT) return { ok: true, items };
  const kept = items.slice(0, ATTACHMENT_MAX_COUNT - 1);
  const rest = items.slice(kept.length);
  const originalBytes = items.reduce((sum, f) => sum + f.sizeBytes, 0);
  const data = await zipDemoFiles(rest, read).catch(() => null);
  if (!data) return {
    ok: false, reason: "batch_too_large", originalBytes, limitBytes: ATTACHMENT_MAX_FILE_BYTES,
    originalCount: items.length, limitCount: ATTACHMENT_MAX_COUNT,
    message: `这次有 ${items.length} 个附件，共 ${formatAttachmentBytes(originalBytes)}，没能自动打包。` +
      `每条最多发 ${ATTACHMENT_MAX_COUNT} 个，单个上限为 ${formatAttachmentBytes(ATTACHMENT_MAX_FILE_BYTES)}。请分几条发送。`,
  };
  const finalBytes = kept.reduce((sum, f) => sum + f.sizeBytes, data.length);
  const transform: AttachmentTransformInfo = {
    transformed: true, strategy: "batch_bundle", originalName: `${items.length} 个附件`, originalBytes, finalBytes,
    originalCount: items.length, finalCount: ATTACHMENT_MAX_COUNT,
    notice: `已把最后 ${rest.length} 个附件打成一个压缩包。原来 ${items.length} 个（${formatAttachmentBytes(originalBytes)}），` +
      `现在 ${ATTACHMENT_MAX_COUNT} 个（${formatAttachmentBytes(finalBytes)}），可以一起发送。`,
  };
  const bundle = save(`附件合集（${rest.length} 个文件）.zip`, data, transform);
  return { ok: true, items: [...kept, toImportedFileRef(bundle)], transform };
}
