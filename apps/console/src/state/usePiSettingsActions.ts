import { useCallback, useEffect, useState, type Dispatch, type SetStateAction } from "react";
import type {
  DepartmentId, DepartmentWorkspaceEntry, PiMcpServerInput, PiMcpServerView, PiMcpTestInput,
  PiMcpTestResult, PromptTemplateInput, PromptTemplateView, RoleId, SkillBundleImportInput,
  SkillDirectoryImportResult, SkillFileContent, SkillFilesResult, SkillZipImportInput,
  WorkspaceDirView,
} from "@pios/contracts";
import { isConsoleApiError } from "../api/ipc-errors.ts";
import type { ConsoleProjection, ConsoleTransport } from "../api/types.ts";

export type ActionResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly message: string; readonly code?: string };

interface UsePiSettingsActionsParams {
  readonly transport: ConsoleTransport | null;
  readonly initialized?: boolean;
  readonly setData: Dispatch<SetStateAction<ConsoleProjection | null>>;
  readonly showToast: (msg: string) => void;
  readonly handleApiError: (err: unknown) => Promise<void>;
}

export function usePiSettingsActions({
  transport,
  initialized = false,
  setData,
  showToast,
  handleApiError,
}: UsePiSettingsActionsParams) {
  const [workspaceDir, setWorkspaceDir] = useState<WorkspaceDirView | null>(null);
  const [workspaceBusy, setWorkspaceBusy] = useState(false);
  const [departmentWorkspaces, setDepartmentWorkspaces] = useState<Readonly<Record<string, string>>>({});
  const [deptWorkspaceBusyId, setDeptWorkspaceBusyId] = useState<DepartmentId | null>(null);

  const [piMcpServers, setPiMcpServers] = useState<readonly PiMcpServerView[]>([]);
  const [piMcpBusyKey, setPiMcpBusyKey] = useState<string | null>(null);

  const [prompts, setPrompts] = useState<readonly PromptTemplateView[]>([]);
  const [promptBusyKey, setPromptBusyKey] = useState<string | null>(null);

  const [skillExtraBusyKey, setSkillExtraBusyKey] = useState<string | null>(null);
  const [roleAvatars, setRoleAvatars] = useState<Readonly<Record<string, string>>>({});
  const [avatarBusyRoleId, setAvatarBusyRoleId] = useState<RoleId | null>(null);

  const pi = transport?.pi ?? null;

  const refreshWorkspaceDir = useCallback(async (): Promise<WorkspaceDirView | null> => {
    if (!pi) return null;
    try {
      const next = await pi.getWorkspaceDir();
      setWorkspaceDir(next);
      return next;
    } catch {
      return null;
    }
  }, [pi]);

  const saveWorkspaceDir = useCallback(async (path: string | null): Promise<ActionResult<WorkspaceDirView>> => {
    if (!pi) return { ok: false, message: "当前环境暂不支持更改工作目录。" };
    setWorkspaceBusy(true);
    try {
      const next = await pi.setWorkspaceDir(path);
      setWorkspaceDir(next);
      showToast(path === null ? "已恢复默认独立工作目录" : "已更新默认工作目录");
      return { ok: true, value: next };
    } catch (err) {
      await handleApiError(err);
      return {
        ok: false,
        message: isConsoleApiError(err) ? err.userMessage : "保存工作目录失败，请检查路径后重试。",
        ...(isConsoleApiError(err) ? { code: err.code } : {}),
      };
    } finally {
      setWorkspaceBusy(false);
    }
  }, [pi, showToast, handleApiError]);

  const refreshDepartmentWorkspaces = useCallback(async (): Promise<Readonly<Record<string, string>>> => {
    if (!pi) return {};
    try {
      const next = await pi.listDepartmentWorkspaces();
      setDepartmentWorkspaces(next);
      return next;
    } catch {
      return {};
    }
  }, [pi]);

  const setDepartmentWorkspace = useCallback(async (
    departmentId: DepartmentId,
    path?: string | null,
  ): Promise<ActionResult<DepartmentWorkspaceEntry>> => {
    if (!pi) return { ok: false, message: "当前环境暂不支持绑定小组专属目录。" };
    setDeptWorkspaceBusyId(departmentId);
    try {
      const entry = await pi.setDepartmentWorkspace(departmentId, path);
      setDepartmentWorkspaces(prev => ({ ...prev, [entry.departmentId]: entry.projectDir }));
      showToast(entry.autoCreated ? "已为小组自动建立独立工作目录" : "已更新小组专属工作目录");
      return { ok: true, value: entry };
    } catch (err) {
      await handleApiError(err);
      return {
        ok: false,
        message: isConsoleApiError(err) ? err.userMessage : "设置小组专属目录失败，请检查路径后重试。",
        ...(isConsoleApiError(err) ? { code: err.code } : {}),
      };
    } finally {
      setDeptWorkspaceBusyId(null);
    }
  }, [pi, showToast, handleApiError]);

  const refreshPiMcp = useCallback(async (): Promise<readonly PiMcpServerView[]> => {
    if (!pi) return [];
    setPiMcpBusyKey("list");
    try {
      const list = await pi.listPiMcp();
      setPiMcpServers(list);
      return list;
    } catch {
      return [];
    } finally {
      setPiMcpBusyKey(null);
    }
  }, [pi]);

  const savePiMcp = useCallback(async (input: PiMcpServerInput): Promise<ActionResult<PiMcpServerView>> => {
    if (!pi) return { ok: false, message: "当前环境暂不支持保存该类型扩展。" };
    setPiMcpBusyKey(`save:${input.id}`);
    try {
      const saved = await pi.putPiMcp(input);
      const list = await pi.listPiMcp();
      setPiMcpServers(list);
      showToast(`已保存扩展服务「${saved.id}」`);
      return { ok: true, value: saved };
    } catch (err) {
      await handleApiError(err);
      return {
        ok: false,
        message: isConsoleApiError(err) ? err.userMessage : "保存扩展服务失败，请核对配置后重试。",
        ...(isConsoleApiError(err) ? { code: err.code } : {}),
      };
    } finally {
      setPiMcpBusyKey(null);
    }
  }, [pi, showToast, handleApiError]);

  const removePiMcp = useCallback(async (id: string): Promise<boolean> => {
    if (!pi) return false;
    setPiMcpBusyKey(`rm:${id}`);
    try {
      await pi.removePiMcp(id);
      setPiMcpServers(prev => prev.filter(s => s.id !== id));
      showToast(`已删除扩展服务「${id}」`);
      return true;
    } catch (err) {
      await handleApiError(err);
      return false;
    } finally {
      setPiMcpBusyKey(null);
    }
  }, [pi, showToast, handleApiError]);

  const testPiMcp = useCallback(async (input: PiMcpTestInput): Promise<ActionResult<PiMcpTestResult>> => {
    if (!pi) return { ok: false, message: "当前环境暂不支持连通测试。" };
    setPiMcpBusyKey("test");
    try {
      const res = await pi.testPiMcp(input);
      showToast(`连接成功（延迟 ${res.latencyMs} 毫秒），发现 ${res.tools.length} 个工具`);
      return { ok: true, value: res };
    } catch (err) {
      await handleApiError(err);
      return {
        ok: false,
        message: isConsoleApiError(err) ? err.userMessage : "连通测试未通过，请检查命令或接口地址。",
        ...(isConsoleApiError(err) ? { code: err.code } : {}),
      };
    } finally {
      setPiMcpBusyKey(null);
    }
  }, [pi, showToast, handleApiError]);

  const refreshPrompts = useCallback(async (): Promise<readonly PromptTemplateView[]> => {
    if (!pi) return [];
    setPromptBusyKey("list");
    try {
      const list = await pi.listPrompts();
      setPrompts(list);
      return list;
    } catch {
      return [];
    } finally {
      setPromptBusyKey(null);
    }
  }, [pi]);

  const refreshRoleAvatars = useCallback(async (): Promise<Readonly<Record<string, string>>> => {
    if (!pi?.listRoleAvatars) return {};
    try {
      const next = await pi.listRoleAvatars();
      setRoleAvatars(next);
      return next;
    } catch {
      return {};
    }
  }, [pi]);

  const setRoleAvatar = useCallback(async (roleId: RoleId, avatarId: string | null): Promise<boolean> => {
    if (!pi?.setRoleAvatar) return false;
    let prevValue: string | undefined;
    setRoleAvatars(prev => {
      prevValue = prev[roleId];
      const next = { ...prev };
      if (avatarId === null) delete next[roleId];
      else next[roleId] = avatarId;
      return next;
    });
    setAvatarBusyRoleId(roleId);
    try {
      const res = await pi.setRoleAvatar(roleId, avatarId);
      setRoleAvatars(prev => {
        const next = { ...prev };
        if (res.avatarId === null) delete next[res.roleId];
        else next[res.roleId] = res.avatarId;
        return next;
      });
      showToast(res.avatarId === null ? "已恢复自动分配头像" : "已更新成员头像");
      return true;
    } catch (err) {
      setRoleAvatars(prev => {
        const next = { ...prev };
        if (prevValue === undefined) delete next[roleId];
        else next[roleId] = prevValue;
        return next;
      });
      await handleApiError(err);
      return false;
    } finally {
      setAvatarBusyRoleId(null);
    }
  }, [pi, showToast, handleApiError]);

  useEffect(() => {
    if (!pi || !initialized) {
      setWorkspaceDir(null);
      setPiMcpServers([]);
      setPrompts([]);
      setDepartmentWorkspaces({});
      setRoleAvatars({});
      return;
    }
    void refreshWorkspaceDir();
    void refreshPiMcp();
    void refreshPrompts();
    void refreshDepartmentWorkspaces();
    void refreshRoleAvatars();
  }, [pi, initialized, refreshWorkspaceDir, refreshPiMcp, refreshPrompts, refreshDepartmentWorkspaces, refreshRoleAvatars]);

  const savePrompt = useCallback(async (input: PromptTemplateInput): Promise<ActionResult<PromptTemplateView>> => {
    if (!pi) return { ok: false, message: "当前环境暂不支持保存提示词模板。" };
    setPromptBusyKey(`save:${input.name}`);
    try {
      const saved = await pi.putPrompt(input);
      const list = await pi.listPrompts();
      setPrompts(list);
      showToast(`已保存模板「/${saved.name}」，在聊天里直接输入即可调用`);
      return { ok: true, value: saved };
    } catch (err) {
      await handleApiError(err);
      return {
        ok: false,
        message: isConsoleApiError(err) ? err.userMessage : "保存提示词模板失败，请检查名称和正文。",
        ...(isConsoleApiError(err) ? { code: err.code } : {}),
      };
    } finally {
      setPromptBusyKey(null);
    }
  }, [pi, showToast, handleApiError]);

  const removePrompt = useCallback(async (name: string): Promise<boolean> => {
    if (!pi) return false;
    setPromptBusyKey(`rm:${name}`);
    try {
      await pi.removePrompt(name);
      setPrompts(prev => prev.filter(p => p.name !== name));
      showToast(`已删除模板「/${name}」`);
      return true;
    } catch (err) {
      await handleApiError(err);
      return false;
    } finally {
      setPromptBusyKey(null);
    }
  }, [pi, showToast, handleApiError]);

  const importSkillBundle = useCallback(async (
    input: SkillBundleImportInput,
  ): Promise<ActionResult<SkillDirectoryImportResult>> => {
    if (!pi) return { ok: false, message: "当前环境暂不支持导入技能文件夹。" };
    setSkillExtraBusyKey("skill-import");
    try {
      const res = await pi.importSkillBundle(input);
      setData(res.projection);
      showToast(`已导入多文件技能「${res.result.name}」（共 ${res.result.files.length} 个文件）`);
      return { ok: true, value: res.result };
    } catch (err) {
      await handleApiError(err);
      return {
        ok: false,
        message: isConsoleApiError(err) ? err.userMessage : "导入技能文件夹失败，请检查文件夹内是否包含 SKILL.md。",
        ...(isConsoleApiError(err) ? { code: err.code } : {}),
      };
    } finally {
      setSkillExtraBusyKey(null);
    }
  }, [pi, setData, showToast, handleApiError]);

  const importSkillZip = useCallback(async (
    input: SkillZipImportInput,
  ): Promise<ActionResult<SkillDirectoryImportResult>> => {
    if (!pi) return { ok: false, message: "当前环境暂不支持导入 .zip 技能包。" };
    setSkillExtraBusyKey("skill-import");
    try {
      const res = await pi.importSkillZip(input);
      setData(res.projection);
      showToast(`已从压缩包导入技能「${res.result.name}」（共 ${res.result.files.length} 个文件）`);
      return { ok: true, value: res.result };
    } catch (err) {
      await handleApiError(err);
      return {
        ok: false,
        message: isConsoleApiError(err) ? err.userMessage : "导入技能压缩包失败，请检查压缩包格式与内容。",
        ...(isConsoleApiError(err) ? { code: err.code } : {}),
      };
    } finally {
      setSkillExtraBusyKey(null);
    }
  }, [pi, setData, showToast, handleApiError]);

  const listSkillFiles = useCallback(async (name: string): Promise<SkillFilesResult | null> => {
    if (!pi) return null;
    try {
      return await pi.listSkillFiles(name);
    } catch (err) {
      await handleApiError(err);
      return null;
    }
  }, [pi, handleApiError]);

  const readSkillFile = useCallback(async (name: string, path: string): Promise<SkillFileContent | null> => {
    if (!pi) return null;
    try {
      return await pi.readSkillFile(name, path);
    } catch (err) {
      await handleApiError(err);
      return null;
    }
  }, [pi, handleApiError]);

  const removeDirectorySkill = useCallback(async (name: string): Promise<boolean> => {
    if (!pi) return false;
    setSkillExtraBusyKey(`skill-rm:${name}`);
    try {
      const res = await pi.removeSkill(name);
      setData(res.projection);
      showToast(`已删除目录技能「${name}」`);
      return true;
    } catch (err) {
      await handleApiError(err);
      return false;
    } finally {
      setSkillExtraBusyKey(null);
    }
  }, [pi, setData, showToast, handleApiError]);

  return {
    workspaceDir,
    workspaceBusy,
    refreshWorkspaceDir,
    saveWorkspaceDir,
    departmentWorkspaces,
    deptWorkspaceBusyId,
    refreshDepartmentWorkspaces,
    setDepartmentWorkspace,
    piMcpServers,
    piMcpBusyKey,
    refreshPiMcp,
    savePiMcp,
    removePiMcp,
    testPiMcp,
    prompts,
    promptBusyKey,
    refreshPrompts,
    savePrompt,
    removePrompt,
    skillExtraBusyKey,
    importSkillBundle,
    importSkillZip,
    listSkillFiles,
    readSkillFile,
    removeDirectorySkill,
    roleAvatars,
    avatarBusyRoleId,
    refreshRoleAvatars,
    setRoleAvatar,
  };
}

export type PiSettingsActions = ReturnType<typeof usePiSettingsActions>;
