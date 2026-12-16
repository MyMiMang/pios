import { useCallback, useEffect, useRef, useState } from "react";
import type { ApprovalId, ArtifactId, DepartmentId, MissionId, ModelPick, RoleId } from "@pios/contracts";
import { findChannelModel } from "../api/catalog.ts";
import { bootstrapConsoleHost } from "../api/client.ts";
import type {
  ConsoleProjection, ConsoleSettings, GrowthLearning, HireInput,
  HostGateStatus, NavView, SettingsTab, ThemePref,
} from "../api/types.ts";

export type ActiveModal =
  | null
  | { readonly kind: "hire"; readonly departmentId: DepartmentId }
  | { readonly kind: "swap"; readonly roleId: RoleId }
  | { readonly kind: "revise"; readonly artifactId: ArtifactId }
  | { readonly kind: "pauseAll" };

function readThemePref(): ThemePref {
  const raw = document.documentElement.dataset.themePref;
  return raw === "dark" || raw === "light" || raw === "system" ? raw : "light";
}

function resolveTheme(pref: ThemePref): "light" | "dark" {
  if (pref !== "system") return pref;
  return window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function writeThemeToDom(pref: ThemePref): "light" | "dark" {
  const resolved = resolveTheme(pref);
  document.documentElement.dataset.themePref = pref;
  document.documentElement.dataset.theme = resolved;
  const meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
  if (meta) meta.content = pref === "system" ? "light dark" : resolved;
  try { localStorage.setItem("pios-theme", pref); } catch { /* ignore storage errors */ }
  return resolved;
}

export function useConsoleApp() {
  const [gate, setGate] = useState<HostGateStatus>({ state: "checking" });
  const [data, setData] = useState<ConsoleProjection | null>(null);
  const [view, setView] = useState<NavView>("chat");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("models");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [exampleMenuOpen, setExampleMenuOpen] = useState(false);
  const [selectedRoleId, setSelectedRoleId] = useState<RoleId | null>(null);
  const [selectedArtifactId, setSelectedArtifactId] = useState<ArtifactId | null>(null);
  const [fileShowDiff, setFileShowDiff] = useState(true);
  const [mobileDetailOpen, setMobileDetailOpen] = useState(false);
  const [replyMissionId, setReplyMissionId] = useState<MissionId | null>(null);
  const [modal, setModal] = useState<ActiveModal>(null);
  const [themePref, setThemePref] = useState<ThemePref>(() => readThemePref());
  const [resolvedTheme, setResolvedTheme] = useState<"light" | "dark">(() => resolveTheme(readThemePref()));
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((msg: string) => {
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    setToastMsg(msg);
    toastTimerRef.current = window.setTimeout(() => {
      setToastMsg(null);
      toastTimerRef.current = null;
    }, 2400);
  }, []);

  const dismissToast = useCallback(() => {
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = null;
    setToastMsg(null);
  }, []);

  const setTheme = useCallback((pref: ThemePref, silent = false) => {
    const next = writeThemeToDom(pref);
    setThemePref(pref);
    setResolvedTheme(next);
    if (!silent) showToast(pref === "system" ? "外观已改为跟随系统" : (next === "dark" ? "已切换到深色外观" : "已切换到浅色外观"));
  }, [showToast]);

  const toggleLightDark = useCallback(() => {
    const next: ThemePref = resolvedTheme === "dark" ? "light" : "dark";
    setTheme(next);
  }, [resolvedTheme, setTheme]);

  useEffect(() => {
    if (!window.matchMedia) return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => {
      if (readThemePref() === "system") setResolvedTheme(writeThemeToDom("system"));
    };
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  const syncSelectionDefaults = useCallback((proj: ConsoleProjection) => {
    const firstSp = proj.snapshot.departments.flatMap(d => d.specialists)[0];
    setSelectedRoleId(prev => {
      if (prev && proj.scenes[prev]) return prev;
      return firstSp ? firstSp.id : null;
    });
    const firstArt = proj.snapshot.recent[0];
    setSelectedArtifactId(prev => {
      if (prev && proj.snapshot.recent.some(a => a.id === prev)) return prev;
      return firstArt ? firstArt.id : null;
    });
  }, []);

  const verifyHost = useCallback(async () => {
    setGate({ state: "checking" });
    const status = await bootstrapConsoleHost();
    setGate(status);
    if (status.state === "ready") {
      const proj = await status.transport.load();
      setData(proj);
      syncSelectionDefaults(proj);
    }
  }, [syncSelectionDefaults]);

  useEffect(() => {
    void verifyHost();
  }, [verifyHost]);

  const transport = gate.state === "ready" ? gate.transport : null;

  const configureExecutive = useCallback(async (selection: ModelPick) => {
    if (!transport || !data) return;
    const next = await transport.dispatch({
      kind: "executive.configure",
      expectedRev: data.snapshot.executive.rev,
      selection,
    });
    setData(next);
    const { model } = findChannelModel(selection.provider, selection.model);
    const label = selection.thinking ? `${model.shortName}（${selection.thinking}思考）` : model.shortName;
    showToast(`总经理已换为「${label}」，只对后面的新对话生效`);
  }, [transport, data, showToast]);

  const submitChat = useCallback(async (content: string, files: readonly string[]) => {
    if (!transport) return;
    const trimmed = content.trim();
    if (!trimmed) return;
    const target = replyMissionId;
    const attachments = files.length > 0 ? (files as unknown as readonly ArtifactId[]) : undefined;
    const next = await transport.dispatch({
      kind: "message.submit",
      message: {
        clientId: `c-${Date.now()}`,
        content: trimmed,
        ...(target ? { targetMissionId: target } : {}),
        ...(attachments ? { attachments } : {}),
      },
    });
    setData(next);
    syncSelectionDefaults(next);
    if (target) {
      setReplyMissionId(null);
      showToast("已把补充要求转给对应负责人");
    } else if (/^(以后|从现在起|定条规矩|记住)/.test(trimmed)) {
      showToast("新规矩已马上生效");
    }
  }, [transport, replyMissionId, syncSelectionDefaults, showToast]);

  const turnTopic = useCallback(async () => {
    if (!transport) return;
    const next = await transport.dispatch({ kind: "segment.turn" });
    setData(next);
    setReplyMissionId(null);
    showToast("已翻篇，下面开始新话题");
  }, [transport, showToast]);

  const pauseMission = useCallback(async (missionId: MissionId) => {
    if (!transport || !data) return;
    const mission = data.snapshot.missions.find(m => m.id === missionId);
    if (!mission) return;
    const next = await transport.dispatch({
      kind: "mission.pause",
      missionId,
      expectedEpoch: mission.epoch,
    });
    setData(next);
    syncSelectionDefaults(next);
    showToast(`已暂停「${mission.title}」`);
  }, [transport, data, syncSelectionDefaults, showToast]);

  const resumeMission = useCallback(async (missionId: MissionId) => {
    if (!transport || !data) return;
    const mission = data.snapshot.missions.find(m => m.id === missionId);
    if (!mission) return;
    const next = await transport.dispatch({
      kind: "mission.resume",
      missionId,
      expectedEpoch: mission.epoch,
    });
    setData(next);
    showToast(`已恢复「${mission.title}」`);
  }, [transport, data, showToast]);

  const respondApproval = useCallback(async (approvalId: ApprovalId, approve: boolean) => {
    if (!transport || !data) return;
    const card = data.snapshot.waiting.find(w => w.id === approvalId);
    const next = await transport.dispatch({
      kind: "decision.respond",
      response: {
        id: approvalId,
        expectedEpoch: card?.missionEpoch ?? 1,
        targetRev: card?.targetRev ?? 1,
        actionDigest: card?.actionDigest ?? "digest",
        decision: approve ? "approve" : "reject",
      },
    });
    setData(next);
    showToast(approve ? "已允许这一次" : "已按你的意思拒绝");
  }, [transport, data, showToast]);

  const hireSpecialist = useCallback(async (input: HireInput) => {
    if (!transport) return;
    const res = await transport.hireSpecialist(input);
    setData(res.projection);
    setSelectedRoleId(res.newRoleId);
    setModal(null);
    showToast(`已招进新员工「${input.name}」`);
  }, [transport, showToast]);

  const swapRoleModel = useCallback(async (roleId: RoleId, model: ModelPick) => {
    if (!transport) return;
    const next = await transport.swapRoleModel(roleId, model);
    setData(next);
    setModal(null);
    const { model: m } = findChannelModel(model.provider, model.model);
    showToast(`已切换为 ${m.shortName}`);
  }, [transport, showToast]);

  const triggerTakeover = useCallback(async (roleId: RoleId) => {
    if (!transport || !data) return;
    const sc = data.scenes[roleId];
    if (!sc || !sc.hasBrowser) return;
    if (sc.takeover === "idle" || sc.takeover === "returned") {
      setData(await transport.setTakeover(roleId, "taking"));
      window.setTimeout(async () => {
        const taken = await transport.setTakeover(roleId, "taken", "你接手了浏览器画面，员工暂时停手等你操作");
        setData(taken);
        showToast("现在由你直接操作网页，弄好点「交回给它继续」就行");
      }, 320);
    } else if (sc.takeover === "taken") {
      setData(await transport.setTakeover(roleId, "returning"));
      window.setTimeout(async () => {
        const ret = await transport.setTakeover(
          roleId,
          "returned",
          `你已交回画面，排期员按你刚选好的「${sc.selectedSlot ?? "档期"}」继续处理`
        );
        setData(ret);
        showToast("已交回给它继续往下做");
      }, 300);
    }
  }, [transport, data, showToast]);

  const updateBrowserScene = useCallback(async (
    roleId: RoleId,
    patch: { selectedSlot?: string; rehearsalIncluded?: boolean }
  ) => {
    if (!transport) return;
    const next = await transport.updateBrowserScene(roleId, patch);
    setData(next);
    showToast(patch.selectedSlot ? "已切换档期" : (patch.rehearsalIncluded ? "已勾选包含提前彩排" : "已取消提前彩排"));
  }, [transport, showToast]);

  const reviseFile = useCallback(async (artifactId: ArtifactId, instructions: string) => {
    if (!transport) return;
    const res = await transport.reviseFile(artifactId, instructions);
    setData(res.projection);
    setSelectedArtifactId(res.newArtifactId);
    setFileShowDiff(true);
    setModal(null);
    showToast("已经生成新版，旧版完整保留可随时对照");
  }, [transport, showToast]);

  const setLearningStatus = useCallback(async (id: string, status: GrowthLearning["status"]) => {
    if (!transport) return;
    const next = await transport.setLearningStatus(id, status);
    setData(next);
    showToast(status === "active" ? "已生效，后面遇到同类事会自动用上" : "已一键撤回，恢复原来的做法");
  }, [transport, showToast]);

  const testLearning = useCallback(async (id: string) => {
    if (!transport) return;
    const next = await transport.testLearning(id);
    setData(next);
    const item = next.learnings.find(l => l.id === id);
    showToast(item?.status === "active" ? "新改进真的拦住了撞车排期" : "已确认恢复原来做法");
  }, [transport, showToast]);

  const addRule = useCallback(async (text: string) => {
    if (!transport || !text.trim()) return;
    setData(await transport.addRule(text.trim()));
    showToast("新规矩马上生效");
  }, [transport, showToast]);

  const toggleRule = useCallback(async (id: string) => {
    if (!transport) return;
    setData(await transport.toggleRule(id));
    showToast("规矩状态已更新");
  }, [transport, showToast]);

  const deleteRule = useCallback(async (id: string) => {
    if (!transport) return;
    setData(await transport.deleteRule(id));
    showToast("已删除这条规矩，以后不会再用到它");
  }, [transport, showToast]);

  const toggleSetting = useCallback(async (
    key: keyof Pick<ConsoleSettings,
      "proxyOn" | "builtinBrowser" | "assistantDesktop" | "hostControl"
      | "askBeforeOutbound" | "askBeforeEditFile" | "deptMemoryOn" | "sharedExpOn"
    >
  ) => {
    if (!transport) return;
    setData(await transport.toggleSetting(key));
    showToast("设置已保存");
  }, [transport, showToast]);

  const switchAgyAccount = useCallback(async (accountId: string) => {
    if (!transport) return;
    setData(await transport.switchAgyAccount(accountId));
    showToast("已切换反重力隔离账号");
  }, [transport, showToast]);

  const pauseAll = useCallback(async () => {
    if (!transport) return;
    setData(await transport.pauseAll());
    setModal(null);
    showToast("已暂停所有正在做的事");
  }, [transport, showToast]);

  const resumeAll = useCallback(async () => {
    if (!transport) return;
    setData(await transport.resumeAll());
    showToast("已恢复全部工作");
  }, [transport, showToast]);

  const runDemoScenario = useCallback(async (scenario: "empty" | "pause" | "dept" | "growth" | "reset") => {
    setExampleMenuOpen(false);
    if (!transport?.loadScenario) return;
    const proj = await transport.loadScenario(scenario === "empty" ? "empty" : "default");
    setData(proj);
    syncSelectionDefaults(proj);
    setReplyMissionId(null);
    if (scenario === "dept") {
      setView("departments");
      showToast("点右边「我来接手操作」试试接管网页");
    } else if (scenario === "growth") {
      setView("growth");
      showToast("点「试用这条改进」再点「测一下效果」看看");
    } else if (scenario === "empty") {
      setView("chat");
      showToast("已切换到空公司，直接跟总经理说话试试");
    } else if (scenario === "pause") {
      setView("chat");
      showToast("点第一张卡片上的「暂停」，看第二件事照常完成");
    } else {
      setView("chat");
      showToast("已恢复默认示例");
    }
  }, [transport, syncSelectionDefaults, showToast]);

  return {
    gate, data, view, setView, settingsOpen, setSettingsOpen, settingsTab, setSettingsTab,
    drawerOpen, setDrawerOpen, exampleMenuOpen, setExampleMenuOpen,
    selectedRoleId, setSelectedRoleId, selectedArtifactId, setSelectedArtifactId,
    fileShowDiff, setFileShowDiff, mobileDetailOpen, setMobileDetailOpen,
    replyMissionId, setReplyMissionId, modal, setModal,
    themePref, resolvedTheme, setTheme, toggleLightDark,
    toastMsg, showToast, dismissToast, verifyHost,
    configureExecutive, submitChat, turnTopic, pauseMission, resumeMission,
    respondApproval, hireSpecialist, swapRoleModel, triggerTakeover, updateBrowserScene,
    reviseFile, setLearningStatus, testLearning, addRule, toggleRule, deleteRule,
    toggleSetting, switchAgyAccount, pauseAll, resumeAll, runDemoScenario,
  };
}
