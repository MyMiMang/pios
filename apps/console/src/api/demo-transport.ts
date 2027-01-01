import { defaultSystemLifecycleState, type ApiDiscoveryInput, type ArtifactId, type ArtifactSummary, type CliChannelKind, type CompanyCommand, type CompanyEventEnvelope, type CompanySetup, type MissionId, type ModelPick, type ModelRef, type RoleId, type RoleView, type SegmentId, type SettingsChange, type SystemLifecycleState, type VersionId } from "@pios/contracts";
import { channelName, findChannelModel, formatFullModelDisplay } from "./catalog.ts";
import {
  applyCancelMission, applyPauseMission, applyRestoreMission, applyResumeMission, applySubmitMessage,
  type DemoActionContext,
} from "./demo-actions.ts";
import { applyDemoChannelUpdate } from "./demo-channel-update.ts";
import { createDemoCliSim } from "./demo-cli-sim.ts";
import { createDemoCoordination } from "./coordination-client.ts";
import { createDemoBrowserFrame } from "./demo-desktop-extras.ts";
import { createDemoDesktop } from "./demo-desktop.ts";
import { createDemoHindsight } from "./demo-hindsight.ts";
import { createDemoLearning } from "./demo-learning.ts";
import { createDemoPermissions } from "./demo-permissions.ts";
import { createDemoPhase3 } from "./demo-phase3.ts";
import { createDemoPiExtras } from "./demo-pi-extras.ts";
import {
  createDefaultDemoProjection, createEmptyDemoProjection, createOnboardingDemoProjection,
} from "./demo-data.ts";
import {
  applyDemoSettingsChange, clearDemoAccountCooldown, pruneExpiredDemoCooldowns,
  simulateDemoDiscover, simulateDemoTest,
} from "./demo-runtime.ts";
import { ConsoleApiError } from "./ipc-errors.ts";
import { refreshDemoRuntimeQuota } from "./demo-quota.ts";
import { createDemoStageCardsTransport } from "./demo-stage-cards.ts";
import { createDemoToolsAdmin } from "./demo-tools-admin.ts";
import { createDemoHeadDecisions } from "./host-head-decisions.ts";
import { createDemoRemote } from "./host-remote.ts";
import type {
  ChannelUpdateChange, ConsoleProjection, ConsoleTransport, GrowthLearning, HireInput, SpecialistScene, TakeoverState,
} from "./types.ts";

let idCounter = 500;
function nextId(prefix: string): string {
  idCounter += 1;
  return `${prefix}-${idCounter}`;
}

function nowHHMM(): string {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}:${String(d.getSeconds()).padStart(2, "0")}`;
}

export function createDemoTransport(
  initialScenario: "default" | "empty" | "onboarding" = "default",
): ConsoleTransport {
  let state: ConsoleProjection = initialScenario === "onboarding"
    ? createOnboardingDemoProjection()
    : initialScenario === "empty"
      ? createEmptyDemoProjection()
      : createDefaultDemoProjection();
  const prevStatusLabels = new Map<string, string>();
  const prePauseAllMissions = new Set<string>();
  const ctx = { nextId, nowHHMM, prevStatusLabels, cancelledTaskStates: new Map() } satisfies DemoActionContext;
  const cliSim = createDemoCliSim({ get: () => state, set: next => { state = next; } });
  const hindsightSim = createDemoHindsight();
  const learningSim = createDemoLearning(initialScenario === "default");
  function newDesktop() {
    return createDemoDesktop(assistantDesktop => {
      if (state.toolCapabilities) state = { ...state, toolCapabilities: { ...state.toolCapabilities, assistantDesktop } };
    });
  }
  let desktopSim = newDesktop();
  let permissionsSim = createDemoPermissions(() => state.toolCapabilities);
  const toolsAdminSim = createDemoToolsAdmin({
    get: () => state, set: next => { state = next; }, nextId, nowHHMM,
  });
  const piExtrasSim = createDemoPiExtras({
    get: () => state, set: next => { state = next; }, nextId, nowHHMM,
  });
  const phase3Sim = createDemoPhase3({
    get: () => state, set: next => { state = next; }, nextId,
  });
  const coordinationSim = createDemoCoordination({ get: () => state });
  const stageCardsSim = createDemoStageCardsTransport();
  const remoteSim = createDemoRemote();
  const headDecisionsSim = createDemoHeadDecisions({ get: () => state, set: next => { state = next; } });

  function collectInUseChannels(): Set<string> {
    const used = new Set<string>();
    if (!state.initialized) return used;
    used.add(state.snapshot.executive.profile.modelRoute.provider);
    for (const ref of state.snapshot.company.allowedModels) used.add(ref.provider);
    for (const d of state.snapshot.departments) {
      used.add(d.head.profile.modelRoute.provider);
      for (const sp of d.specialists) used.add(sp.profile.modelRoute.provider);
    }
    return used;
  }

  /** `provider\0model` pairs that the company allow-list or any role currently relies on. */
  function collectInUseModelKeys(): Set<string> {
    const used = new Set<string>();
    if (!state.initialized) return used;
    const add = (r: { readonly provider: string; readonly model: string }) => used.add(`${r.provider}\0${r.model}`);
    add(state.snapshot.executive.profile.modelRoute);
    for (const ref of state.snapshot.company.allowedModels) add(ref);
    for (const d of state.snapshot.departments) {
      add(d.head.profile.modelRoute);
      for (const sp of d.specialists) add(sp.profile.modelRoute);
    }
    return used;
  }

  function updateExecutive(selection: ModelPick): ConsoleProjection {
    const prevExec = state.snapshot.executive;
    const nextVer = (`ver-gm-${prevExec.rev + 1}`) as VersionId;
    const nextExec: RoleView = {
      ...prevExec,
      rev: prevExec.rev + 1,
      profileHead: nextVer,
      profile: { ...prevExec.profile, id: nextVer, version: prevExec.profile.version + 1, modelRoute: selection },
    };
    state = { ...state, snapshot: { ...state.snapshot, executive: nextExec } };
    return state;
  }

  return {
    mode: "demo",
    get desktop() { return desktopSim; },
    hindsight: hindsightSim.api,
    get permissions() { return permissionsSim; },
    pi: piExtrasSim,
    phase3: phase3Sim,
    coordination: coordinationSim,
    stageCards: stageCardsSim,
    remote: remoteSim,
    headDecisions: headDecisionsSim,
    async load() { return state; },
    async approvalAuditPage(cursor) {
      const watermark = state.snapshot.cursor;
      const events: CompanyEventEnvelope[] = [];
      for (const tree of Object.values({ ...state.completedMissionTrees, ...state.missionTrees })) {
        const card = tree.approvals.find(a => a.id === "cf-auto-closed-plan");
        const closedAt = tree.incidents?.find(i => i.taskId === card?.taskId)?.resolvedAt;
        if (!card || !closedAt || !card.decisionNote || cursor >= watermark) continue;
        events.push({
          seq: watermark, eventId: "demo-close-approval" as CompanyEventEnvelope["eventId"],
          companyId: state.snapshot.company.id, missionId: card.missionId, entityType: "approval",
          entityId: card.id, entityRev: 2, kind: "approval.cancelled", safeSummary: card.decisionNote,
          payload: { by: "system", autoClosed: true, reasonCode: "approval_task_passed", closedAt }, createdAt: closedAt,
        });
      }
      return { events, nextCursor: watermark, hasMore: false, watermark };
    },
    async refreshRuntimeView() {
      if (state.runtimeView) {
        state = { ...state, runtimeView: pruneExpiredDemoCooldowns(state.runtimeView) };
      }
      return state;
    },
    async initializeCompany(setup: CompanySetup) {
      const base = createEmptyDemoProjection();
      const nextExec: RoleView = {
        ...base.snapshot.executive,
        profile: { ...base.snapshot.executive.profile, modelRoute: setup.executive.modelRoute },
      };
      state = {
        ...base,
        initialized: true,
        runtimeView: state.runtimeView,
        cliStatus: state.cliStatus,
        snapshot: {
          ...base.snapshot,
          company: { ...base.snapshot.company, allowedModels: setup.allowedModels },
          executive: nextExec,
        },
      };
      return state;
    },
    async changeSettings(change: SettingsChange) {
      if (!state.runtimeView || !state.cliStatus) return state;
      const next = applyDemoSettingsChange(
        state.runtimeView, state.cliStatus, change, collectInUseChannels(), collectInUseModelKeys(),
      );
      state = { ...state, runtimeView: next.runtimeView, cliStatus: next.cliStatus };
      return state;
    },
    async updateChannel(change: ChannelUpdateChange) {
      if (!state.runtimeView) return state;
      state = {
        ...state,
        runtimeView: applyDemoChannelUpdate(state.runtimeView, change, collectInUseModelKeys()),
      };
      return state;
    },
    async clearAccountCooldown(channel: string, accountId?: string) {
      if (!state.runtimeView) return state;
      state = { ...state, runtimeView: clearDemoAccountCooldown(state.runtimeView, channel, accountId) };
      return state;
    },
    async discoverChannelModels(input: ApiDiscoveryInput) {
      return simulateDemoDiscover(input);
    },
    async testChannel(input: ApiDiscoveryInput & { readonly modelId?: string }) {
      return simulateDemoTest(input);
    },
    async removeChannel(channelId: string, expectedRevision: number) {
      if (!state.runtimeView || !state.cliStatus) return state;
      const next = applyDemoSettingsChange(
        state.runtimeView,
        state.cliStatus,
        { kind: "channel.remove", channelId, expectedRevision },
        collectInUseChannels(),
      );
      state = { ...state, runtimeView: next.runtimeView, cliStatus: next.cliStatus };
      return state;
    },
    async updateAllowedModels(models: readonly ModelRef[]) {
      state = {
        ...state,
        snapshot: {
          ...state.snapshot,
          company: {
            ...state.snapshot.company,
            allowedModels: [...models],
            rulesEpoch: state.snapshot.company.rulesEpoch + 1,
          },
        },
      };
      return state;
    },
    async getCliStatus() { return cliSim.getStatus(); },
    async installCli(channelKind: CliChannelKind, proxyId?: string | null) {
      return cliSim.install(channelKind, proxyId);
    },
    async cancelCli(channelKind: CliChannelKind) { return cliSim.cancel(channelKind); },
    async startCliLogin(channel: string, accountId: string) { return cliSim.startLogin(channel, accountId); },
    async cancelCliLogin(channel: string, accountId: string) { return cliSim.cancelLogin(channel, accountId); },
    async probeCli(channel: string, accountId: string, syncChannel?: boolean) {
      return cliSim.probe(channel, accountId, syncChannel);
    },
    async refreshRuntimeQuota(channel?: string, accountId?: string) {
      if (!state.runtimeView || !state.cliStatus) {
        throw new Error("demo runtime not initialized");
      }
      const res = refreshDemoRuntimeQuota(state.runtimeView, state.cliStatus, channel, accountId);
      state = { ...state, runtimeView: res.runtimeView, cliStatus: res.cliStatus };
      return { ...res, projection: state };
    },
    async logoutCli(channel: string, accountId: string) { return cliSim.logout(channel, accountId); },
    async getBrowserFrame(target) {
      const match = Object.values(state.scenes).find(
        sc => sc.liveWorker?.runId === target.runId && sc.liveBrowser?.state === "agent_active",
      );
      if (!match || match.screenshotIndex == null) return null;
      return createDemoBrowserFrame(match.screenshotIndex);
    },
    ...toolsAdminSim.methods,
    ...learningSim.methods,
    async dispatch(command: CompanyCommand) {
      switch (command.kind) {
        case "console.snapshot": return state;
        case "executive.configure": return updateExecutive(command.selection);
        case "message.submit": {
          const files = command.message.attachments?.map(id => state.artifacts.find(a => a.id === id)?.title ?? String(id));
          const importedFiles = command.message.importedFiles;
          const importedNames = importedFiles?.map(f => f.name);
          state = applySubmitMessage(state, ctx, command.message.content, command.message.targetMissionId, files, importedNames, importedFiles);
          return state;
        }
        case "segment.turn":
          state = {
            ...state,
            snapshot: {
              ...state.snapshot,
              company: { ...state.snapshot.company, segmentId: nextId("seg") as SegmentId },
            },
            chat: [
              ...state.chat,
              { id: nextId("div"), role: "divider", time: nowHHMM(), text: "翻篇了 · 下面开始聊新话题（后台正在做的事不受影响）" },
            ],
          };
          return state;
        case "mission.pause":
          state = applyPauseMission(state, ctx, command.missionId);
          return state;
        case "mission.resume":
          state = applyResumeMission(state, ctx, command.missionId);
          return state;
        case "mission.cancel":
        case "mission.restore": {
          const { missionId, expectedEpoch } = command;
          const restore = command.kind === "mission.restore";
          const mission = state.snapshot.missions.find(m => m.id === missionId)
            ?? state.snapshot.completedMissions?.find(m => m.id === missionId);
          if (!mission) throw new ConsoleApiError("bad_request");
          if (mission.epoch !== expectedEpoch) throw new ConsoleApiError("stale_version");
          if (restore ? mission.controlState !== "cancelled" : ["cancelled", "completed"].includes(mission.controlState)) {
            throw new ConsoleApiError("bad_request");
          }
          if (restore && state.unresolvedEffects.some(u => u.missionId === missionId)) {
            throw new ConsoleApiError("bad_request");
          }
          state = restore ? applyRestoreMission(state, ctx, missionId, command.note) : applyCancelMission(state, ctx, missionId);
          return state;
        }
        case "decision.respond": {
          const resp = command.response;
          const approved = resp.decision === "approve" || resp.decision === "answer";
          const target = state.approvals.find(a => a.id === resp.id);
          if (!target || target.state !== "pending") {
            const historical = [...Object.values(state.missionTrees), ...Object.values(state.completedMissionTrees ?? {})]
              .flatMap(tree => tree.approvals).find(card => card.id === resp.id);
            if (historical?.state === "expired") throw new ConsoleApiError("conflict", "approval", "approval_expired");
            if (historical?.id === "cf-auto-closed-plan" && historical.state === "cancelled") {
              throw new ConsoleApiError("conflict", "approval", "approval_task_passed", historical.decisionNote ?? undefined);
            }
            if (target || historical) throw new ConsoleApiError("conflict", "approval", "approval_already_settled");
            throw new ConsoleApiError("not_found", "approval");
          }
          const nextApprovals = state.approvals.map(a =>
            a.id === resp.id
              ? {
                  ...a,
                  state: approved ? ("approved" as const) : ("rejected" as const),
                  note: resp.decision === "answer"
                    ? `你的回答：${resp.answer}`
                    : (approved ? `你已点「${a.yesText}」` : `你已点「${a.noText}」`),
                }
              : a,
          );
          const nextNotes = { ...state.missionNotes };
          const curNote = nextNotes[target.missionId];
          if (curNote) {
            nextNotes[target.missionId] = {
              ...curNote,
              latestUpdate: approved
                ? `你已允许「${target.who}」的请求，他们正在接着往下做。`
                : `已按你的意思拒绝，${target.who}继续用现有资料处理。`,
              updatedAt: nowHHMM(),
            };
          }
          state = { ...state, approvals: nextApprovals, missionNotes: nextNotes };
          if (approved && command.trustScope === "mission" && target.kind === "tool") {
            piExtrasSim.recordMissionTrust(target.missionId);
          }
          return state;
        }
        default: return state;
      }
    },
    cancelMission(missionId: MissionId, expectedEpoch: number) {
      return this.dispatch({ kind: "mission.cancel", missionId, expectedEpoch });
    },
    restoreMission(missionId: MissionId, expectedEpoch: number, note?: string) {
      return this.dispatch({ kind: "mission.restore", missionId, expectedEpoch, ...(note === undefined ? {} : { note }) });
    },
    async hireSpecialist(input: HireInput) {
      const dept = state.snapshot.departments.find(d => d.id === input.departmentId);
      const newRoleId = nextId("emp") as RoleId;
      if (!dept) return { projection: state, newRoleId };
      const verId = (`ver-${newRoleId}-1`) as VersionId;
      const newRole: RoleView = {
        companyId: state.snapshot.company.id, id: newRoleId, kind: "specialist",
        departmentId: dept.id, profileHead: verId, rev: 1, status: "active",
        profile: {
          id: verId, roleId: newRoleId, kind: "specialist", parentId: null, version: 1,
          authoredBy: state.snapshot.company.ownerPrincipal, createdAt: Date.now(),
          title: input.name, responsibilities: [input.task], persona: input.task,
          modelRoute: input.model, skillRefs: [], toolCaps: [], workspaceTemplate: "specialist",
          hireReason: input.task,
        },
      };
      state = {
        ...state,
        snapshot: {
          ...state.snapshot,
          departments: state.snapshot.departments.map(d =>
            d.id === dept.id ? { ...d, specialists: [...d.specialists, newRole] } : d,
          ),
        },
        scenes: {
          ...state.scenes,
          [newRoleId]: {
            roleId: newRoleId, status: "working", statusLabel: "刚上岗处理中",
            task: input.task, hasBrowser: false, takeover: "idle",
            docPreview: [`刚上岗，正在按你的要求处理：${input.task}`],
            steps: [`${nowHHMM()} 由负责人新招进「${dept.name}」，开始干活`],
          },
        },
      };
      return { projection: state, newRoleId };
    },
    async swapRoleModel(roleId: RoleId, model: ModelPick) {
      const fullLabel = state.runtimeView
        ? channelName(state.runtimeView, model.provider) + " · " + model.model
        : formatFullModelDisplay(model);
      const sc = state.scenes[roleId];
      state = {
        ...state,
        snapshot: {
          ...state.snapshot,
          departments: state.snapshot.departments.map(d => ({
            ...d,
            specialists: d.specialists.map(sp =>
              sp.id === roleId ? { ...sp, rev: sp.rev + 1, profile: { ...sp.profile, modelRoute: model } } : sp,
            ),
          })),
        },
        scenes: sc
          ? { ...state.scenes, [roleId]: { ...sc, steps: [...sc.steps, `${nowHHMM()} 已换成 ${fullLabel} 继续干活`] } }
          : state.scenes,
      };
      return state;
    },
    async setTakeover(roleId: RoleId, next: TakeoverState, stepNote?: string) {
      const sc = state.scenes[roleId];
      if (!sc) return state;
      const statusMap: Record<TakeoverState, string> = {
        idle: "核对排期中", taking: "正在把画面交给你…", taken: "正在由你操作",
        returning: "正在交回给它…", returned: "已交回继续处理",
      };
      state = {
        ...state,
        scenes: {
          ...state.scenes,
          [roleId]: {
            ...sc, takeover: next, statusLabel: statusMap[next],
            steps: stepNote ? [...sc.steps, `${nowHHMM()} ${stepNote}`] : sc.steps,
          },
        },
      };
      return state;
    },
    async updateBrowserScene(roleId: RoleId, patch) {
      const sc = state.scenes[roleId];
      if (!sc) return state;
      state = {
        ...state,
        scenes: {
          ...state.scenes,
          [roleId]: {
            ...sc,
            ...(patch.selectedSlot !== undefined ? { selectedSlot: patch.selectedSlot } : {}),
            ...(patch.rehearsalIncluded !== undefined ? { rehearsalIncluded: patch.rehearsalIncluded } : {}),
          },
        },
      };
      return state;
    },
    async reviseFile(artifactId: ArtifactId, instructions: string) {
      const origSummary = state.snapshot.recent.find(a => a.id === artifactId);
      const origDetail = state.fileDetails[artifactId];
      if (!origSummary || !origDetail) return { projection: state, newArtifactId: artifactId };
      const newId = nextId("file") as ArtifactId;
      const nextVer = origSummary.version + 1;
      const cleanNote = instructions.trim() || "已按最新要求完成修改";
      const gmName = findChannelModel(
        state.snapshot.executive.profile.modelRoute.provider,
        state.snapshot.executive.profile.modelRoute.model,
      ).model.shortName;
      const newSummary: ArtifactSummary = {
        ...origSummary, id: newId, version: nextVer, parentArtifactId: artifactId, createdAt: Date.now(),
      };
      const nextRecent = [newSummary, ...state.snapshot.recent];
      state = {
        ...state,
        snapshot: { ...state.snapshot, recent: nextRecent },
        artifacts: nextRecent,
        fileDetails: {
          ...state.fileDetails,
          [newId]: {
            artifactId: newId, projectTitle: origDetail.projectTitle, author: `${origDetail.author}（新改版）`,
            modelUsed: gmName, updatedAt: nowHHMM(), summary: `按你的最新要求改好了：${cleanNote}`,
            rows: [...origDetail.rows, ["新加调整", cleanNote, `第 ${nextVer} 版新增`]],
            diffV1: [{ label: "上一版内容", text: origDetail.summary, changed: true }],
            diffV2: [{ label: "按你的新要求调整", text: cleanNote, changed: true }],
          },
        },
      };
      return { projection: state, newArtifactId: newId };
    },
    async setLearningStatus(id: string, status: GrowthLearning["status"]) {
      state = { ...state, learnings: state.learnings.map(l => (l.id === id ? { ...l, status, testResult: null } : l)) };
      return state;
    },
    async testLearning(id: string) {
      state = {
        ...state,
        learnings: state.learnings.map(l => (l.id === id
          ? {
              ...l,
              testResult: l.status === "active"
                ? "实测结果：刚塞了一份时间撞车的排期表，新规矩立刻拦下来提醒改顺了！"
                : "实测结果：因为已经撤回，刚才塞进去的排期表按老办法直接放过了。",
            }
          : l)),
      };
      return state;
    },
    async addRule(text: string) {
      state = { ...state, rules: [{ id: nextId("r"), text, enabled: true }, ...state.rules] };
      return state;
    },
    async toggleRule(id: string) {
      state = { ...state, rules: state.rules.map(r => (r.id === id ? { ...r, enabled: !r.enabled } : r)) };
      return state;
    },
    async deleteRule(id: string) {
      state = { ...state, rules: state.rules.filter(r => r.id !== id) };
      return state;
    },
    async toggleSetting(key) {
      state = { ...state, settings: { ...state.settings, [key]: !state.settings[key] } };
      return state;
    },
    async switchAgyAccount(accountId: string) {
      state = {
        ...state,
        settings: {
          ...state.settings,
          agyActive: accountId,
          agyAccounts: state.settings.agyAccounts.map(acc => ({
            ...acc,
            note: acc.id === accountId ? "当前使用中 · 与电脑上其它软件完全隔离" : "空闲待命 · 需要时随时切过来",
          })),
        },
      };
      return state;
    },
    async pauseAll() {
      prePauseAllMissions.clear();
      const nextScenes: Record<string, SpecialistScene> = { ...state.scenes };
      for (const [k, sc] of Object.entries(nextScenes)) {
        if (sc.status === "working") {
          prevStatusLabels.set(k, sc.statusLabel);
          nextScenes[k] = { ...sc, status: "paused", statusLabel: "已暂停" };
        }
      }
      const nextMissions = state.snapshot.missions.map(m => {
        if (m.controlState === "active") {
          prePauseAllMissions.add(m.id);
          return { ...m, controlState: "paused" as const, epoch: m.epoch + 1 };
        }
        return m;
      });
      state = { ...state, allPaused: true, snapshot: { ...state.snapshot, missions: nextMissions }, scenes: nextScenes };
      return state;
    },
    async resumeAll() {
      const nextScenes: Record<string, SpecialistScene> = { ...state.scenes };
      for (const [k, sc] of Object.entries(nextScenes)) {
        if (sc.status === "paused") {
          nextScenes[k] = { ...sc, status: "working", statusLabel: prevStatusLabels.get(k) ?? "继续处理中" };
        }
      }
      const nextMissions = state.snapshot.missions.map(m =>
        prePauseAllMissions.has(m.id) ? { ...m, controlState: "active" as const, epoch: m.epoch + 1 } : m,
      );
      state = { ...state, allPaused: false, snapshot: { ...state.snapshot, missions: nextMissions }, scenes: nextScenes };
      return state;
    },
    async getSystemLifecycleStatus(): Promise<SystemLifecycleState> { return defaultSystemLifecycleState(true); },
    async loadScenario(scenario) {
      cliSim.clearAll();
      toolsAdminSim.resetBodies();
      piExtrasSim.reset();
      phase3Sim.reset();
      coordinationSim.reset();
      stageCardsSim.reset();
      ctx.cancelledTaskStates.clear();
      hindsightSim.reset();
      learningSim.reset(scenario === "default");
      desktopSim = newDesktop();
      permissionsSim = createDemoPermissions(() => state.toolCapabilities);
      state = scenario === "onboarding"
        ? createOnboardingDemoProjection()
        : scenario === "empty"
          ? createEmptyDemoProjection()
          : createDefaultDemoProjection();
      return state;
    },
  };
}
