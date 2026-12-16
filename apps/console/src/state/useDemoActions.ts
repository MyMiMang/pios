import { useCallback } from "react";
import type { ArtifactId, MissionId, ModelPick, RoleId } from "@pios/contracts";
import { findCatalogModel, type ChannelOption } from "../api/catalog.ts";
import type {
  ConsoleProjection, ConsoleSettings, ConsoleTransport, GrowthLearning, HireInput, NavView,
} from "../api/types.ts";

interface DemoActionsDeps {
  readonly transport: ConsoleTransport | null;
  readonly data: ConsoleProjection | null;
  readonly executiveChannels: readonly ChannelOption[];
  readonly setData: (proj: ConsoleProjection) => void;
  readonly setSelectedRoleId: (id: RoleId | null) => void;
  readonly setSelectedArtifactId: (id: ArtifactId | null) => void;
  readonly setFileShowDiff: (v: boolean) => void;
  readonly setModal: (m: null) => void;
  readonly setExampleMenuOpen: (v: boolean) => void;
  readonly setReplyMissionId: (id: MissionId | null) => void;
  readonly setView: (v: NavView) => void;
  readonly syncSelectionDefaults: (proj: ConsoleProjection) => void;
  readonly showToast: (msg: string) => void;
}

export function useDemoActions({
  transport,
  data,
  executiveChannels,
  setData,
  setSelectedRoleId,
  setSelectedArtifactId,
  setFileShowDiff,
  setModal,
  setExampleMenuOpen,
  setReplyMissionId,
  setView,
  syncSelectionDefaults,
  showToast,
}: DemoActionsDeps) {
  const hireSpecialist = useCallback(async (input: HireInput) => {
    if (!transport) return;
    const res = await transport.hireSpecialist(input);
    setData(res.projection);
    setSelectedRoleId(res.newRoleId);
    setModal(null);
    showToast(`已招进新员工「${input.name}」`);
  }, [transport, setData, setSelectedRoleId, setModal, showToast]);

  const swapRoleModel = useCallback(async (roleId: RoleId, model: ModelPick) => {
    if (!transport) return;
    const next = await transport.swapRoleModel(roleId, model);
    setData(next);
    setModal(null);
    const { model: m } = findCatalogModel(executiveChannels, model.provider, model.model);
    showToast(`已切换为 ${m.shortName}`);
  }, [transport, executiveChannels, setData, setModal, showToast]);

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
          roleId, "returned", `你已交回画面，排期员按你刚选好的「${sc.selectedSlot ?? "档期"}」继续处理`,
        );
        setData(ret);
        showToast("已交回给它继续往下做");
      }, 300);
    }
  }, [transport, data, setData, showToast]);

  const updateBrowserScene = useCallback(async (
    roleId: RoleId,
    patch: { selectedSlot?: string; rehearsalIncluded?: boolean },
  ) => {
    if (!transport) return;
    setData(await transport.updateBrowserScene(roleId, patch));
    showToast(patch.selectedSlot ? "已切换档期" : (patch.rehearsalIncluded ? "已勾选包含提前彩排" : "已取消提前彩排"));
  }, [transport, setData, showToast]);

  const reviseFile = useCallback(async (artifactId: ArtifactId, instructions: string) => {
    if (!transport) return;
    const res = await transport.reviseFile(artifactId, instructions);
    setData(res.projection);
    setSelectedArtifactId(res.newArtifactId);
    setFileShowDiff(true);
    setModal(null);
    showToast("已经生成新版，旧版完整保留可随时对照");
  }, [transport, setData, setSelectedArtifactId, setFileShowDiff, setModal, showToast]);

  const setLearningStatus = useCallback(async (id: string, status: GrowthLearning["status"]) => {
    if (!transport) return;
    setData(await transport.setLearningStatus(id, status));
    showToast(status === "active" ? "已生效，后面遇到同类事会自动用上" : "已一键撤回，恢复原来的做法");
  }, [transport, setData, showToast]);

  const testLearning = useCallback(async (id: string) => {
    if (!transport) return;
    const next = await transport.testLearning(id);
    setData(next);
    const item = next.learnings.find(l => l.id === id);
    showToast(item?.status === "active" ? "新改进真的拦住了撞车排期" : "已确认恢复原来做法");
  }, [transport, setData, showToast]);

  const addRule = useCallback(async (text: string) => {
    if (!transport || !text.trim()) return;
    setData(await transport.addRule(text.trim()));
    showToast("新规矩马上生效");
  }, [transport, setData, showToast]);

  const toggleRule = useCallback(async (id: string) => {
    if (!transport) return;
    setData(await transport.toggleRule(id));
    showToast("规矩状态已更新");
  }, [transport, setData, showToast]);

  const deleteRule = useCallback(async (id: string) => {
    if (!transport) return;
    setData(await transport.deleteRule(id));
    showToast("已删除这条规矩，以后不会再用到它");
  }, [transport, setData, showToast]);

  const toggleSetting = useCallback(async (
    key: keyof Pick<ConsoleSettings,
      "proxyOn" | "builtinBrowser" | "assistantDesktop" | "hostControl"
      | "askBeforeOutbound" | "askBeforeEditFile" | "deptMemoryOn" | "sharedExpOn"
    >,
  ) => {
    if (!transport) return;
    setData(await transport.toggleSetting(key));
    showToast("设置已保存");
  }, [transport, setData, showToast]);

  const switchAgyAccount = useCallback(async (accountId: string) => {
    if (!transport) return;
    setData(await transport.switchAgyAccount(accountId));
    showToast("已切换反重力隔离账号");
  }, [transport, setData, showToast]);

  const runDemoScenario = useCallback(async (scenario: "empty" | "onboarding" | "pause" | "dept" | "growth" | "reset") => {
    setExampleMenuOpen(false);
    if (!transport?.loadScenario) return;
    const mode = scenario === "onboarding" ? "onboarding" : (scenario === "empty" ? "empty" : "default");
    const proj = await transport.loadScenario(mode);
    setData(proj);
    syncSelectionDefaults(proj);
    setReplyMissionId(null);
    if (scenario === "onboarding") {
      showToast("已切入首次引导体验，可预览服务商预设拉取与官方订阅工具安装登录");
    } else if (scenario === "dept") {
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
  }, [transport, setExampleMenuOpen, setData, syncSelectionDefaults, setReplyMissionId, setView, showToast]);

  return {
    hireSpecialist, swapRoleModel, triggerTakeover, updateBrowserScene,
    reviseFile, setLearningStatus, testLearning, addRule, toggleRule, deleteRule,
    toggleSetting, switchAgyAccount, runDemoScenario,
  };
}
