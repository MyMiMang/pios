import { useCallback, useEffect, useMemo, useState } from "react";
import type {
  ArtifactId, ArtifactSummary, DepartmentId, DepartmentView, DepartmentWorkspaceEntry,
  ImportedFileSummary, RoleId, RoleView, SegmentId, SegmentSummary,
} from "@pios/contracts";
import {
  buildGlobalContextMenuItems, buildMessageContextMenuItems, buildTopicContextMenuItems,
  copyPlainText, findAnchorHref, getSelectionBeforeRightClick, readHiddenArchivedDepts,
  rememberSelectionBeforeRightClick, shouldAllowNativeContextMenu, writeHiddenArchivedDepts,
  type ContextMenuPoint, type ContextMenuState, type DesktopContextMenuItem,
  type MessageContextMenuRequest,
} from "../api/context-menu.ts";
import { hasNativeShell, pickNativeDirectory } from "../api/native-bridge.ts";
import { findRoleInDepartments, MAIN_CHAT_TAB, type WorkbenchTab } from "../api/workbench-tab-state.ts";
import type { InspectorTabId } from "../components/OrcaInspector.tsx";
import type { ActiveModal } from "./useConsoleApp.ts";
import type { ActionResult } from "./usePiSettingsActions.ts";

interface UseWorkbenchContextMenuParams {
  readonly departments: readonly DepartmentView[];
  readonly tabs: readonly WorkbenchTab[];
  readonly onOpenTab: (tab: WorkbenchTab) => void;
  readonly onSelectTab: (id: WorkbenchTab["id"]) => void;
  readonly onCloseTab: (id: WorkbenchTab["id"]) => void;
  readonly onCloseOtherTabs: (keepId: WorkbenchTab["id"]) => void;
  readonly onCloseRightTabs: (tabId: WorkbenchTab["id"]) => void;
  readonly onCloseRoleTabs: (roleIds: ReadonlySet<RoleId>) => void;
  readonly onOpenRoleTab: (roleId: RoleId) => void;
  readonly onOpenBrainTab: () => void;
  readonly onOpenInspectorTab: (tab: InspectorTabId) => void;
  readonly onOpenArtifactSplit: (id: ArtifactId) => void;
  readonly onOpenImportSplit: (id: string) => void;
  readonly onExportArtifact: (id: ArtifactId, title: string, mediaType: string) => void;
  readonly onRemoveImport: (id: string, name?: string) => Promise<boolean>;
  readonly onSelectSegment: (segmentId: SegmentId) => Promise<boolean>;
  readonly onCreateSegment: () => Promise<boolean>;
  readonly onSetDepartmentWorkspace: (
    deptId: DepartmentId,
    path?: string | null,
  ) => Promise<ActionResult<DepartmentWorkspaceEntry>>;
  readonly onSetModal: (modal: ActiveModal) => void;
  readonly onShowToast: (msg: string) => void;
}

export function useWorkbenchContextMenu({
  departments,
  tabs,
  onOpenTab,
  onSelectTab,
  onCloseTab,
  onCloseOtherTabs,
  onCloseRightTabs,
  onCloseRoleTabs,
  onOpenRoleTab,
  onOpenBrainTab,
  onOpenInspectorTab,
  onOpenArtifactSplit,
  onOpenImportSplit,
  onExportArtifact,
  onRemoveImport,
  onSelectSegment,
  onCreateSegment,
  onSetDepartmentWorkspace,
  onSetModal,
  onShowToast,
}: UseWorkbenchContextMenuParams) {
  const [menu, setMenu] = useState<ContextMenuState | null>(null);
  const [hiddenArchivedDepts, setHiddenArchivedDepts] = useState<ReadonlySet<string>>(readHiddenArchivedDepts);

  const closeMenu = useCallback(() => setMenu(null), []);

  const openMenu = useCallback((pos: ContextMenuPoint, items: readonly DesktopContextMenuItem[]) => {
    if (items.length === 0) return;
    setMenu({ x: pos.x, y: pos.y, items });
  }, []);

  // Capture right-click selection before WKWebView mutates it, and globally suppress WebView menus
  // outside text inputs / media while offering clean "Copy selection" / "Copy link" anywhere else.
  useEffect(() => {
    const onCaptureMouseDown = (e: MouseEvent) => rememberSelectionBeforeRightClick(e);
    const onGlobalContextMenu = (e: MouseEvent) => {
      if (e.defaultPrevented) return;
      if (shouldAllowNativeContextMenu(e.target)) return;
      e.preventDefault();
      const selectedText = getSelectionBeforeRightClick(null);
      const linkHref = findAnchorHref(e.target);
      const items = buildGlobalContextMenuItems({
        selectedText,
        linkHref,
        onCopySelection: sel => { void copyPlainText(sel).then(ok => onShowToast(ok ? "已复制选中文字" : "复制失败")); },
        onCopyLink: href => { void copyPlainText(href).then(ok => onShowToast(ok ? "已复制链接" : "复制失败")); },
      });
      setMenu(items.length > 0 ? { x: e.clientX, y: e.clientY, items } : null);
    };
    document.addEventListener("mousedown", onCaptureMouseDown, true);
    window.addEventListener("contextmenu", onGlobalContextMenu);
    return () => {
      document.removeEventListener("mousedown", onCaptureMouseDown, true);
      window.removeEventListener("contextmenu", onGlobalContextMenu);
    };
  }, [onShowToast]);

  const hideArchivedDept = useCallback((deptId: DepartmentId, silent = false) => {
    setHiddenArchivedDepts(prev => {
      if (prev.has(deptId)) return prev;
      const next = new Set(prev);
      next.add(deptId);
      writeHiddenArchivedDepts(next);
      return next;
    });
    if (!silent) onShowToast("已从侧栏移除显示，需要查历史可在设置中找回");
  }, [onShowToast]);

  const restoreHiddenArchivedDepts = useCallback(() => {
    setHiddenArchivedDepts(() => {
      const next = new Set<string>();
      writeHiddenArchivedDepts(next);
      return next;
    });
    onShowToast("已恢复全部历史归档小组在侧栏显示");
  }, [onShowToast]);

  const hiddenArchivedCount = useMemo(
    () => departments.filter(d => d.lifecycle === "archived" && hiddenArchivedDepts.has(d.id)).length,
    [departments, hiddenArchivedDepts],
  );

  const handleAfterArchiveDept = useCallback((dept: DepartmentView, hideFromSidebar: boolean) => {
    const roleIds = new Set<RoleId>([dept.head.id, ...dept.specialists.map(s => s.id)]);
    onCloseRoleTabs(roleIds);
    if (hideFromSidebar) hideArchivedDept(dept.id, true);
  }, [onCloseRoleTabs, hideArchivedDept]);

  const handleAfterRetireRole = useCallback((roleId: RoleId) => {
    onCloseRoleTabs(new Set<RoleId>([roleId]));
  }, [onCloseRoleTabs]);

  const handleChangeDeptWorkspace = useCallback((dept: DepartmentView) => {
    if (hasNativeShell()) {
      void pickNativeDirectory().then(picked => {
        if (picked) void onSetDepartmentWorkspace(dept.id, picked);
      });
      return;
    }
    onOpenRoleTab(dept.head.id);
    onOpenInspectorTab("config");
  }, [onSetDepartmentWorkspace, onOpenRoleTab, onOpenInspectorTab]);

  const openDeptMenu = useCallback((
    pos: ContextMenuPoint,
    dept: DepartmentView,
    collapsed: boolean,
    toggleCollapsed: () => void,
  ) => {
    openMenu(pos, [
      { id: "dept-open-head", label: "打开组长对话", onSelect: () => onOpenRoleTab(dept.head.id) },
      { id: "dept-toggle", label: collapsed ? "展开成员列表" : "收起成员列表", onSelect: toggleCollapsed },
      { kind: "separator", id: "sep-dept-1" },
      { id: "dept-hire", label: "添加新成员", onSelect: () => onSetModal({ kind: "hire", departmentId: dept.id }) },
      { id: "dept-edit", label: "编辑小组名称与说明", onSelect: () => onSetModal({ kind: "editDept", departmentId: dept.id }) },
      { id: "dept-ws", label: "更换专属工作区目录", onSelect: () => handleChangeDeptWorkspace(dept) },
      { kind: "separator", id: "sep-dept-2" },
      { id: "dept-delete", label: "删除小组", danger: true, onSelect: () => onSetModal({ kind: "archiveDept", departmentId: dept.id }) },
    ]);
  }, [openMenu, onOpenRoleTab, onSetModal, handleChangeDeptWorkspace]);

  const openArchivedDeptMenu = useCallback((pos: ContextMenuPoint, dept: DepartmentView) => {
    openMenu(pos, [
      { id: "arch-view", label: "查看历史对话", onSelect: () => onOpenRoleTab(dept.head.id) },
      { id: "arch-hide", label: "从侧栏移除显示", danger: true, onSelect: () => hideArchivedDept(dept.id) },
    ]);
  }, [openMenu, onOpenRoleTab, hideArchivedDept]);

  const openRoleMenu = useCallback((pos: ContextMenuPoint, dept: DepartmentView, role: RoleView) => {
    const readOnly = dept.lifecycle === "archived" || role.status !== "active";
    const items: DesktopContextMenuItem[] = [
      { id: "role-open", label: "打开对话", onSelect: () => onOpenRoleTab(role.id) },
      {
        id: "role-edit", label: "编辑名称、职责与模型", disabled: readOnly,
        onSelect: () => onSetModal({ kind: "editRole", roleId: role.id }),
      },
      {
        id: "role-config", label: "查看配置与专属目录",
        onSelect: () => { onOpenRoleTab(role.id); onOpenInspectorTab("config"); },
      },
      { kind: "separator", id: "sep-role-1" },
    ];
    if (role.kind === "specialist") {
      items.push({
        id: "role-delete", label: "删除成员", danger: true, disabled: readOnly,
        onSelect: () => onSetModal({ kind: "retireRole", roleId: role.id }),
      });
    } else {
      items.push(
        { id: "head-hire", label: "给小组添加成员", disabled: readOnly, onSelect: () => onSetModal({ kind: "hire", departmentId: dept.id }) },
        { id: "head-edit-dept", label: "编辑所属小组", disabled: readOnly, onSelect: () => onSetModal({ kind: "editDept", departmentId: dept.id }) },
        { id: "head-delete-dept", label: "删除所属小组", danger: true, disabled: readOnly, onSelect: () => onSetModal({ kind: "archiveDept", departmentId: dept.id }) },
      );
    }
    openMenu(pos, items);
  }, [openMenu, onOpenRoleTab, onOpenInspectorTab, onSetModal]);

  const openMainChatMenu = useCallback((
    pos: ContextMenuPoint,
    activeSeg: SegmentSummary | null,
    canDeleteTopic: boolean,
  ) => {
    openMenu(pos, [
      {
        id: "main-new-topic", label: "新建话题",
        onSelect: () => { void onCreateSegment().then(ok => { if (ok) onOpenTab(MAIN_CHAT_TAB); }); },
      },
      {
        id: "main-rename-topic", label: "重命名当前话题", disabled: !activeSeg,
        onSelect: () => {
          if (activeSeg) onSetModal({ kind: "renameTopic", segmentId: activeSeg.id, currentTitle: activeSeg.title });
        },
      },
      {
        id: "main-delete-topic", label: "删除当前话题", danger: true, disabled: !activeSeg || !canDeleteTopic,
        onSelect: () => {
          if (activeSeg && canDeleteTopic) {
            onSetModal({ kind: "deleteTopic", segmentId: activeSeg.id, title: activeSeg.title || "当前话题" });
          }
        },
      },
      { kind: "separator", id: "sep-main-1" },
      {
        id: "main-model", label: "调整派司主模型",
        onSelect: () => { onOpenTab(MAIN_CHAT_TAB); onOpenInspectorTab("config"); },
      },
    ]);
  }, [openMenu, onCreateSegment, onOpenTab, onSetModal, onOpenInspectorTab]);

  const openTopicMenu = useCallback((
    pos: ContextMenuPoint,
    seg: SegmentSummary,
    canDelete: boolean,
  ) => {
    openMenu(pos, buildTopicContextMenuItems({
      isActive: seg.active,
      canDelete,
      onSwitch: () => { void onSelectSegment(seg.id).then(ok => { if (ok) onOpenTab(MAIN_CHAT_TAB); }); },
      onRename: () => onSetModal({ kind: "renameTopic", segmentId: seg.id, currentTitle: seg.title }),
      onDelete: () => {
        if (canDelete) {
          onSetModal({ kind: "deleteTopic", segmentId: seg.id, title: seg.title || "未命名话题" });
        }
      },
    }));
  }, [openMenu, onSelectSegment, onOpenTab, onSetModal]);

  const openBrainMenu = useCallback((pos: ContextMenuPoint) => {
    openMenu(pos, [
      { id: "brain-open", label: "打开总控大脑直聊", onSelect: onOpenBrainTab },
      { id: "brain-model", label: "调整大脑强模型", onSelect: () => { onOpenBrainTab(); onOpenInspectorTab("config"); } },
    ]);
  }, [openMenu, onOpenBrainTab, onOpenInspectorTab]);

  const openTabMenu = useCallback((pos: ContextMenuPoint, tab: WorkbenchTab) => {
    const idx = tabs.findIndex(t => t.id === tab.id);
    const hasOthers = tabs.some(t => t.id !== MAIN_CHAT_TAB.id && t.id !== tab.id);
    const hasRight = idx >= 0 && tabs.slice(idx + 1).some(t => t.id !== MAIN_CHAT_TAB.id);
    const items: DesktopContextMenuItem[] = [
      { id: "tab-close", label: "关闭标签", disabled: tab.kind === "main", onSelect: () => onCloseTab(tab.id) },
      { id: "tab-close-others", label: "关闭其他标签", disabled: !hasOthers, onSelect: () => onCloseOtherTabs(tab.id) },
      { id: "tab-close-right", label: "关闭右侧标签", disabled: !hasRight, onSelect: () => onCloseRightTabs(tab.id) },
    ];
    if (tab.kind === "role") {
      const entry = findRoleInDepartments(departments, tab.roleId);
      const readOnly = !entry || entry.role.status !== "active" || entry.dept.lifecycle === "archived";
      items.push(
        { kind: "separator", id: "sep-tab-role" },
        { id: "tab-edit-role", label: "编辑成员配置", disabled: readOnly, onSelect: () => onSetModal({ kind: "editRole", roleId: tab.roleId }) },
        { id: "tab-open-cfg", label: "打开右侧配置", onSelect: () => { onSelectTab(tab.id); onOpenInspectorTab("config"); } },
      );
    }
    openMenu(pos, items);
  }, [tabs, departments, openMenu, onCloseTab, onCloseOtherTabs, onCloseRightTabs, onSetModal, onSelectTab, onOpenInspectorTab]);

  const openMessageMenu = useCallback((pos: ContextMenuPoint, req: MessageContextMenuRequest) => {
    const items = buildMessageContextMenuItems({
      text: req.text,
      selectedText: req.selectedText,
      linkHref: req.linkHref,
      onCopySelection: sel => { void copyPlainText(sel).then(ok => onShowToast(ok ? "已复制选中文字" : "复制失败")); },
      onCopyFull: full => { void copyPlainText(full).then(ok => onShowToast(ok ? "已复制全文" : "复制失败，请手动选中复制")); },
      onQuote: req.onQuote,
      onCopyLink: href => { void copyPlainText(href).then(ok => onShowToast(ok ? "已复制链接" : "复制失败")); },
    });
    openMenu(pos, items);
  }, [openMenu, onShowToast]);

  const openArtifactMenu = useCallback((pos: ContextMenuPoint, art: ArtifactSummary) => {
    openMenu(pos, [
      { id: "art-preview", label: "在右侧工作台打开", onSelect: () => onOpenArtifactSplit(art.id) },
      { id: "art-export", label: "导出保存到本地", onSelect: () => onExportArtifact(art.id, art.title, art.mediaType) },
      {
        id: "art-copy-name", label: "复制文件名",
        onSelect: () => { void copyPlainText(art.title).then(ok => onShowToast(ok ? "已复制文件名" : "复制失败")); },
      },
    ]);
  }, [openMenu, onOpenArtifactSplit, onExportArtifact, onShowToast]);

  const openImportMenu = useCallback((pos: ContextMenuPoint, imp: ImportedFileSummary) => {
    openMenu(pos, [
      { id: "imp-preview", label: "在右侧工作台打开", onSelect: () => onOpenImportSplit(imp.id) },
      {
        id: "imp-copy-name", label: "复制文件名",
        onSelect: () => { void copyPlainText(imp.name).then(ok => onShowToast(ok ? "已复制文件名" : "复制失败")); },
      },
      { kind: "separator", id: "sep-imp-1" },
      { id: "imp-delete", label: "删除参考文件", danger: true, onSelect: () => { void onRemoveImport(imp.id, imp.name); } },
    ]);
  }, [openMenu, onOpenImportSplit, onRemoveImport, onShowToast]);

  return {
    menu,
    closeMenu,
    hiddenArchivedDepts,
    hiddenArchivedCount,
    hideArchivedDept,
    restoreHiddenArchivedDepts,
    handleAfterArchiveDept,
    handleAfterRetireRole,
    openDeptMenu,
    openArchivedDeptMenu,
    openRoleMenu,
    openMainChatMenu,
    openTopicMenu,
    openBrainMenu,
    openTabMenu,
    openMessageMenu,
    openArtifactMenu,
    openImportMenu,
  };
}
