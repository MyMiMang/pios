import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { ATTACHMENT_MAX_COUNT, ATTACHMENT_MAX_FILE_BYTES, formatAttachmentBytes } from "@pios/contracts";
import type {
  ArtifactId, ArtifactPreview, BrowserLiveFrame, BrowserTarget, DepartmentId, HostDriverStatus,
  ImportBatchNormalizeReply, ImportedFileChunk, ImportedFileRef, ImportedFileSummary, McpProbe, McpToolBinding,
  RoleId, RoleProfile, RunId, TextPreview, ToolCapabilities, ToolSwitches, VideoFramesResult,
} from "@pios/contracts";
import { formatHostDriverInlineError, isConsoleApiError, persistentFailureCode } from "../api/ipc-errors.ts";
import type {
  ProvisionDepartmentInput, ProvisionDepartmentResult,
} from "../api/team-templates.ts";
import { formatToolSwitchName } from "../api/tools-format.ts";
import type { ConsoleProjection, ConsoleTransport } from "../api/types.ts";
import { useSkillActions } from "./useSkillActions.ts";

interface UseToolsAdminActionsParams {
  readonly transport: ConsoleTransport | null;
  readonly data: ConsoleProjection | null;
  readonly setData: Dispatch<SetStateAction<ConsoleProjection | null>>;
  readonly syncSelectionDefaults: (proj: ConsoleProjection) => void;
  readonly refreshProjection: () => Promise<number>;
  readonly refreshScenes: () => Promise<void>;
  readonly toggleDemoSetting: (key: keyof ToolSwitches) => Promise<void>;
  readonly showToast: (msg: string) => void;
  readonly handleApiError: (err: unknown) => Promise<void>;
  readonly onSelectRoleAfterChange: (roleId: RoleId) => void;
  readonly onSelectImportAfterAdd: (importId: string) => void;
}

export function useToolsAdminActions({
  transport,
  data,
  setData,
  syncSelectionDefaults,
  refreshProjection,
  refreshScenes,
  toggleDemoSetting,
  showToast,
  handleApiError,
  onSelectRoleAfterChange,
  onSelectImportAfterAdd,
}: UseToolsAdminActionsParams) {
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [liveCapabilities, setLiveCapabilities] = useState<ToolCapabilities | null>(null);
  const [liveHostDriver, setLiveHostDriver] = useState<HostDriverStatus | null>(null);
  const driverRequest = useRef(0);
  const driverWriting = useRef(false);
  const prevDriverOpRef = useRef<HostDriverStatus["operation"]>(null);
  const [policySavingKey, setPolicySavingKey] = useState<keyof ToolSwitches | null>(null);
  const [browserBusyRunId, setBrowserBusyRunId] = useState<RunId | null>(null);
  const [browserReleaseNotice, setBrowserReleaseNotice] = useState<{
    readonly roleId: RoleId;
    readonly text: string;
  } | null>(null);

  const effectiveHostDriver = liveHostDriver ?? data?.hostDriverStatus ?? null;

  useEffect(() => {
    if (data?.hostDriverStatus) {
      setLiveHostDriver(data.hostDriverStatus);
    }
  }, [data?.hostDriverStatus]);

  useEffect(() => {
    if (data?.toolCapabilities) {
      setLiveCapabilities(data.toolCapabilities);
    }
  }, [data?.toolCapabilities]);

  const toggleToolPolicySwitch = useCallback(async (key: keyof ToolSwitches) => {
    if (!transport || !data) return;
    if (transport.mode === "demo" || !transport.setToolPolicy) {
      await toggleDemoSetting(key);
      return;
    }
    const policy = data.toolPolicy;
    if (!policy) {
      await refreshProjection();
      showToast("正在同步工具设置，请稍后再试");
      return;
    }
    const nextVal = !policy[key];
    setPolicySavingKey(key);
    try {
      const next = await transport.setToolPolicy(policy.rev, { [key]: nextVal });
      setData(next);
      syncSelectionDefaults(next);
      const label = formatToolSwitchName(key);
      showToast(nextVal ? `已开启「${label}」` : `已关闭「${label}」，相关任务与确认已同步更新`);
    } catch (err) {
      await handleApiError(err);
    } finally {
      setPolicySavingKey(null);
    }
  }, [transport, data, toggleDemoSetting, refreshProjection, setData, syncSelectionDefaults, showToast, handleApiError]);

  const takeoverHostBrowser = useCallback(async (roleId: RoleId) => {
    if (!transport?.takeoverBrowser || !data) return;
    const worker = data.scenes[roleId]?.liveWorker;
    if (!worker) {
      await refreshScenes();
      return;
    }
    setBrowserBusyRunId(worker.runId);
    setBrowserReleaseNotice(prev => (prev?.roleId === roleId ? null : prev));
    try {
      const res = await transport.takeoverBrowser(worker.runId, worker.missionId, worker.missionEpoch);
      setData(res.projection);
      syncSelectionDefaults(res.projection);
      showToast(
        res.session.state === "human_control"
          ? "现在由你亲自操作独立网页，完成后点「交回给它继续」"
          : "已同步独立浏览器最新状态",
      );
    } catch (err) {
      await handleApiError(err);
    } finally {
      setBrowserBusyRunId(null);
    }
  }, [transport, data, refreshScenes, setData, syncSelectionDefaults, showToast, handleApiError]);

  const releaseHostBrowser = useCallback(async (roleId: RoleId) => {
    if (!transport?.releaseBrowser || !data) return;
    const worker = data.scenes[roleId]?.liveWorker;
    if (!worker) {
      await refreshScenes();
      return;
    }
    setBrowserBusyRunId(worker.runId);
    try {
      const res = await transport.releaseBrowser(worker.runId, worker.missionId, worker.missionEpoch);
      setBrowserReleaseNotice(null);
      setData(res.projection);
      syncSelectionDefaults(res.projection);
      showToast("已交回给成员继续推进，并收到最新页面摘要");
    } catch (err) {
      if (isConsoleApiError(err) && err.code === "conflict") {
        setBrowserReleaseNotice({ roleId, text: "页面上的验证或登录还没完成，完成后再点交回。" });
      }
      await handleApiError(err);
    } finally {
      setBrowserBusyRunId(null);
    }
  }, [transport, data, refreshScenes, setData, syncSelectionDefaults, showToast, handleApiError]);

  const getBrowserFrame = useCallback(async (target: BrowserTarget): Promise<BrowserLiveFrame | null> => {
    if (!transport?.getBrowserFrame) return null;
    try {
      return await transport.getBrowserFrame(target);
    } catch {
      return null;
    }
  }, [transport]);

  const refreshCapabilities = useCallback(async (): Promise<ToolCapabilities | null> => {
    if (!transport?.getToolCapabilities) return null;
    try {
      const caps = await transport.getToolCapabilities();
      setLiveCapabilities(caps);
      return caps;
    } catch {
      return null;
    }
  }, [transport]);

  const applyDriverUpdate = useCallback((next: HostDriverStatus, announceTransition: boolean) => {
    const prevOp = prevDriverOpRef.current;
    prevDriverOpRef.current = next.operation;
    setLiveHostDriver(next);
    if (announceTransition && prevOp !== null && next.operation === null) {
      void refreshCapabilities();
      if (next.error === "cancelled") {
        showToast("已取消本机驱动安装");
      } else if (next.error) {
        showToast(formatHostDriverInlineError(next.error) ?? "独立本机驱动操作未能完成");
      } else if (prevOp === "install" && next.installed) {
        showToast("独立本机驱动已安装并校验通过（默认仍关闭，请按需配置系统权限与开关）");
      } else if (prevOp === "uninstall") {
        showToast("已安全卸载独立本机驱动");
      }
    }
  }, [refreshCapabilities, showToast]);

  const refreshHostDriverStatus = useCallback(async (announce = true): Promise<HostDriverStatus | null> => {
    if (!transport?.getHostDriverStatus || driverWriting.current) return null;
    const start = driverRequest.current;
    try {
      const next = await transport.getHostDriverStatus();
      if (start !== driverRequest.current) return null;
      driverRequest.current += 1;
      applyDriverUpdate(next, announce);
      return next;
    } catch {
      return null;
    }
  }, [transport, applyDriverUpdate]);

  const handleDriverChanged = useCallback(async () => {
    await refreshHostDriverStatus(true);
    await refreshCapabilities();
  }, [refreshHostDriverStatus, refreshCapabilities]);

  const driverBusyOp = effectiveHostDriver?.operation ?? null;
  useEffect(() => {
    prevDriverOpRef.current = driverBusyOp;
    if (!driverBusyOp || !transport?.getHostDriverStatus) return;
    const timer = window.setInterval(() => {
      void refreshHostDriverStatus(true);
    }, 600);
    return () => window.clearInterval(timer);
  }, [driverBusyOp, transport, refreshHostDriverStatus]);

  const installHostDriver = useCallback(async (proxyId: string | null, mirror?: string): Promise<boolean> => {
    if (!transport?.installHostDriver || driverWriting.current || effectiveHostDriver?.operation) return false;
    driverWriting.current = true;
    driverRequest.current += 1;
    setBusyKey("driver-install");
    try {
      const accepted = await transport.installHostDriver(proxyId, mirror);
      applyDriverUpdate(accepted, false);
      if (accepted.operation === "install") {
        showToast("已受理安装请求，正在下载并校验官方独立驱动…");
      } else if (accepted.error) {
        showToast(formatHostDriverInlineError(accepted.error) ?? "独立驱动安装未能启动");
        return false;
      } else if (accepted.installed) {
        await refreshCapabilities();
        showToast("独立本机驱动已安装并校验通过");
      }
      return true;
    } catch (err) {
      await handleApiError(err);
      // Keep the precise reason on the card instead of leaving only a passing toast.
      const failure = persistentFailureCode(err);
      if (failure && effectiveHostDriver) {
        prevDriverOpRef.current = null;
        setLiveHostDriver({ ...effectiveHostDriver, operation: null, progress: null, error: failure });
      }
      return false;
    } finally {
      driverWriting.current = false;
      setBusyKey(null);
    }
  }, [transport, effectiveHostDriver, applyDriverUpdate, refreshCapabilities, showToast, handleApiError]);

  const cancelHostDriver = useCallback(async (): Promise<boolean> => {
    if (!transport?.cancelHostDriver || driverWriting.current) return false;
    driverWriting.current = true;
    driverRequest.current += 1;
    setBusyKey("driver-cancel");
    try {
      const next = await transport.cancelHostDriver();
      applyDriverUpdate(next, true);
      if (next.operation !== null) showToast("正在取消安装，请稍候…");
      if (next.error && next.error !== "cancelled") return false;
      return true;
    } catch (err) {
      await handleApiError(err);
      return false;
    } finally {
      driverWriting.current = false;
      setBusyKey(null);
    }
  }, [transport, applyDriverUpdate, showToast, handleApiError]);

  const uninstallHostDriver = useCallback(async (): Promise<boolean> => {
    if (!transport?.uninstallHostDriver || driverWriting.current) return false;
    driverWriting.current = true;
    driverRequest.current += 1;
    setBusyKey("driver-uninstall");
    try {
      const next = await transport.uninstallHostDriver();
      prevDriverOpRef.current = next.operation;
      setLiveHostDriver(next);
      await refreshCapabilities();
      if (next.operation === "uninstall") {
        showToast("正在安全停止并卸载独立本机驱动…");
      } else if (next.error) {
        showToast(formatHostDriverInlineError(next.error) ?? "卸载独立驱动失败");
      } else {
        showToast("已安全卸载独立本机驱动");
      }
      return true;
    } catch (err) {
      await handleApiError(err);
      return false;
    } finally {
      driverWriting.current = false;
      setBusyKey(null);
    }
  }, [transport, refreshCapabilities, showToast, handleApiError]);

  const readArtifactPreview = useCallback(async (id: ArtifactId): Promise<ArtifactPreview | null> => {
    if (!transport?.readArtifact) return null;
    try {
      return await transport.readArtifact(id);
    } catch (err) {
      await handleApiError(err);
      return null;
    }
  }, [transport, handleApiError]);

  const importLocalFile = useCallback(async (file: File): Promise<ImportedFileSummary | null> => {
    if (!transport) { showToast("当前环境暂不支持导入文件"); return null; }
    setBusyKey("import-put");
    try {
      const { uploadLocalFile } = await import("../api/attachment-media.ts");
      const res = await uploadLocalFile(file, transport);
      if (!res.ok) { showToast(res.message); return null; }
      if (res.projection) setData(res.projection);
      onSelectImportAfterAdd(res.item.id);
      showToast(res.notice ?? `已保存只读副本「${res.item.name}」，绝不改动原件`);
      return res.item;
    } catch (err) { await handleApiError(err); return null; }
    finally { setBusyKey(null); }
  }, [transport, setData, onSelectImportAfterAdd, showToast, handleApiError]);

  const readImportPreview = useCallback(async (id: string): Promise<(ImportedFileSummary & TextPreview) | null> => {
    if (!transport?.readImport) return null;
    try { return await transport.readImport(id); } catch (err) { await handleApiError(err); return null; }
  }, [transport, handleApiError]);

  const readImportChunk = useCallback(async (id: string, offsetBytes?: number, maxBytes?: number): Promise<ImportedFileChunk | null> => {
    if (!transport?.readImportChunk) return null;
    try { return await transport.readImportChunk(id, offsetBytes, maxBytes); } catch (err) { await handleApiError(err); return null; }
  }, [transport, handleApiError]);

  const normalizeImportBatch = useCallback(async (items: readonly ImportedFileRef[]): Promise<ImportBatchNormalizeReply | null> => {
    if (!transport?.normalizeImportBatch && items.length <= ATTACHMENT_MAX_COUNT) return { ok: true, items };
    const bytes = items.reduce((sum, f) => sum + f.sizeBytes, 0);
    const failure = `这次有 ${items.length} 个附件，共 ${formatAttachmentBytes(bytes)}，没能自动打包。` +
      `每条最多发 ${ATTACHMENT_MAX_COUNT} 个，单个不超过 ${formatAttachmentBytes(ATTACHMENT_MAX_FILE_BYTES)}，请分几条发送。`;
    try {
      const res = await transport?.normalizeImportBatch?.(items);
      if (!res?.ok || res.items.length > ATTACHMENT_MAX_COUNT || (!res.items.length && items.length) ||
          res.items.some(f => f.sizeBytes > ATTACHMENT_MAX_FILE_BYTES)) {
        showToast(failure);
        return res && !res.ok ? { ...res, message: failure } : null;
      }
      if (res.transform?.transformed || res.items.length !== items.length) {
        const after = res.items.reduce((sum, f) => sum + f.sizeBytes, 0);
        showToast(`已自动打包，原来 ${items.length} 个附件（${formatAttachmentBytes(bytes)}），现在 ${res.items.length} 个（${formatAttachmentBytes(after)}）。`);
      }
      return res;
    } catch { showToast(failure); return null; }
  }, [transport, showToast]);

  const readVideoFrames = useCallback(async (id: string, maxFrames?: number): Promise<VideoFramesResult | null> => {
    if (!transport?.readVideoFrames) return null;
    try { return await transport.readVideoFrames(id, maxFrames); } catch { return null; }
  }, [transport]);

  const removeImportFile = useCallback(async (id: string, name?: string): Promise<boolean> => {
    if (!transport?.removeImport) return false;
    setBusyKey(`import-rm-${id}`);
    try {
      const next = await transport.removeImport(id);
      setData(next);
      showToast(name ? `已移除副本「${name}」（不影响你的原文件）` : "已移除该参考资料副本");
      return true;
    } catch (err) {
      await handleApiError(err);
      return false;
    } finally {
      setBusyKey(null);
    }
  }, [transport, setData, showToast, handleApiError]);

  const skillActions = useSkillActions({ transport, setData, setBusyKey, showToast, handleApiError });

  const testMcpConnection = useCallback(async (input: {
    readonly id?: string;
    readonly endpoint: string;
    readonly token?: string;
  }): Promise<McpProbe | null> => {
    if (!transport?.testMcp) return null;
    setBusyKey("mcp-test");
    try {
      const probe = await transport.testMcp(input);
      showToast(`连接成功（延迟 ${probe.latencyMs} 毫秒），发现 ${probe.remoteTools.length} 个可用工具`);
      return probe;
    } catch (err) {
      await handleApiError(err);
      return null;
    } finally {
      setBusyKey(null);
    }
  }, [transport, showToast, handleApiError]);

  const saveMcpExtension = useCallback(async (input: {
    readonly id: string;
    readonly endpoint: string;
    readonly token?: string;
    readonly tools: readonly McpToolBinding[];
  }): Promise<boolean> => {
    if (!transport?.putMcp) return false;
    setBusyKey(`mcp-save-${input.id}`);
    try {
      const res = await transport.putMcp(input);
      setData(res.projection);
      showToast(`私有扩展「${res.extension.id}」已保存，现在可以在小组页授权给成员使用`);
      return true;
    } catch (err) {
      await handleApiError(err);
      return false;
    } finally {
      setBusyKey(null);
    }
  }, [transport, setData, showToast, handleApiError]);

  const removeMcpExtension = useCallback(async (id: string): Promise<boolean> => {
    if (!transport?.removeMcp) return false;
    setBusyKey(`mcp-rm-${id}`);
    try {
      const next = await transport.removeMcp(id);
      setData(next);
      showToast(`已删除私有扩展「${id}」`);
      return true;
    } catch (err) {
      await handleApiError(err);
      return false;
    } finally {
      setBusyKey(null);
    }
  }, [transport, setData, showToast, handleApiError]);

  const createDepartment = useCallback(async (
    name: string,
    charter: string,
    head: RoleProfile,
  ): Promise<boolean> => {
    if (!transport?.createDepartment) return false;
    setBusyKey("dept-create");
    try {
      const res = await transport.createDepartment(name.trim(), charter.trim(), head);
      setData(res.projection);
      syncSelectionDefaults(res.projection);
      onSelectRoleAfterChange(res.department.head.id);
      showToast(`专长小组「${res.department.name}」已成立，组长已就位`);
      return true;
    } catch (err) {
      await handleApiError(err);
      return false;
    } finally {
      setBusyKey(null);
    }
  }, [transport, setData, syncSelectionDefaults, onSelectRoleAfterChange, showToast, handleApiError]);

  const provisionDepartment = useCallback(async (input: ProvisionDepartmentInput): Promise<ProvisionDepartmentResult> => {
    if (!transport?.createDepartment || !transport?.hireRole) {
      return {
        ok: false, department: input.existingDepartment ?? null, createdMemberCount: input.startMemberIndex ?? 0,
        failedMemberIndex: null, failedMemberTitle: null, errorMessage: "当前环境暂不支持新建常设小组。",
      };
    }
    setBusyKey("dept-create");
    try {
      const { executeTeamProvisioning, formatProvisionSuccessToast } = await import("../api/team-templates.ts");
      const result = await executeTeamProvisioning({
        ...input,
        createDepartment: transport.createDepartment,
        hireRole: transport.hireRole,
        onStepApplied: (projection, dept) => {
          setData(projection);
          syncSelectionDefaults(projection);
          onSelectRoleAfterChange(dept.head.id);
        },
        formatError: err => (isConsoleApiError(err) ? err.userMessage : "操作未能完成，请稍后重试"),
      });
      if (result.ok && result.department) showToast(formatProvisionSuccessToast(result));
      else if (result.errorMessage) showToast(result.errorMessage);
      return result;
    } finally {
      setBusyKey(null);
    }
  }, [transport, setData, syncSelectionDefaults, onSelectRoleAfterChange, showToast]);

  const hireRole = useCallback(async (
    departmentId: DepartmentId,
    expectedDepartmentRev: number,
    profile: RoleProfile,
  ): Promise<boolean> => {
    if (!transport?.hireRole) return false;
    setBusyKey(`role-hire-${departmentId}`);
    try {
      const res = await transport.hireRole(departmentId, expectedDepartmentRev, profile);
      setData(res.projection);
      syncSelectionDefaults(res.projection);
      onSelectRoleAfterChange(res.role.id);
      showToast(`新成员「${res.role.profile.title}」已加入`);
      return true;
    } catch (err) {
      await handleApiError(err);
      return false;
    } finally {
      setBusyKey(null);
    }
  }, [transport, setData, syncSelectionDefaults, onSelectRoleAfterChange, showToast, handleApiError]);

  const updateRole = useCallback(async (
    roleId: RoleId,
    expectedRev: number,
    profile: RoleProfile,
  ): Promise<boolean> => {
    if (!transport?.updateRole) return false;
    setBusyKey(`role-update-${roleId}`);
    try {
      const res = await transport.updateRole(roleId, expectedRev, profile);
      setData(res.projection);
      syncSelectionDefaults(res.projection);
      showToast(`「${res.role.profile.title}」的职责与模型配置已更新，新步骤立即生效`);
      return true;
    } catch (err) {
      await handleApiError(err);
      return false;
    } finally {
      setBusyKey(null);
    }
  }, [transport, setData, syncSelectionDefaults, showToast, handleApiError]);

  const retireRole = useCallback(async (roleId: RoleId, expectedRev: number): Promise<boolean> => {
    if (!transport?.retireRole) return false;
    setBusyKey(`role-retire-${roleId}`);
    try {
      const res = await transport.retireRole(roleId, expectedRev);
      setData(res.projection);
      syncSelectionDefaults(res.projection);
      showToast(`成员「${res.role.profile.title}」已停用，历史工作记录完整保留`);
      return true;
    } catch (err) {
      await handleApiError(err);
      return false;
    } finally {
      setBusyKey(null);
    }
  }, [transport, setData, syncSelectionDefaults, showToast, handleApiError]);

  const updateDepartment = useCallback(async (
    departmentId: DepartmentId, expectedRev: number, name: string, charter: string,
  ): Promise<boolean> => {
    if (!transport?.updateDepartment) return false;
    setBusyKey(`dept-update-${departmentId}`);
    try {
      const res = await transport.updateDepartment(departmentId, expectedRev, name, charter);
      setData(res.projection);
      syncSelectionDefaults(res.projection);
      showToast(`已更新小组「${res.department.name}」`);
      return true;
    } catch (err) {
      await handleApiError(err);
      return false;
    } finally { setBusyKey(null); }
  }, [transport, setData, syncSelectionDefaults, showToast, handleApiError]);

  const archiveDepartment = useCallback(async (
    departmentId: DepartmentId, expectedRev: number,
  ): Promise<boolean> => {
    if (!transport?.archiveDepartment) return false;
    setBusyKey(`dept-archive-${departmentId}`);
    try {
      const res = await transport.archiveDepartment(departmentId, expectedRev);
      setData(res.projection);
      syncSelectionDefaults(res.projection);
      showToast(`小组「${res.department.name}」已删除并保留本地历史账本`);
      return true;
    } catch (err) {
      await handleApiError(err);
      return false;
    } finally { setBusyKey(null); }
  }, [transport, setData, syncSelectionDefaults, showToast, handleApiError]);

  return {
    busyKey, liveCapabilities, hostDriverStatus: effectiveHostDriver, policySavingKey,
    browserBusyRunId, browserReleaseNotice, toggleToolPolicySwitch, takeoverHostBrowser,
    releaseHostBrowser, getBrowserFrame, refreshCapabilities, refreshHostDriverStatus,
    handleDriverChanged, installHostDriver, cancelHostDriver, uninstallHostDriver,
    readArtifactPreview, importLocalFile, readImportPreview, readImportChunk, normalizeImportBatch,
    readVideoFrames, removeImportFile,
    getSkillDetail: skillActions.getSkillDetail, publishSkill: skillActions.publishSkill,
    importSkill: skillActions.importSkill, refreshSkillCatalog: skillActions.refreshSkillCatalog,
    testMcpConnection, saveMcpExtension, removeMcpExtension, createDepartment,
    provisionDepartment, updateDepartment, hireRole, updateRole, retireRole, archiveDepartment,
  };
}

export type ToolsAdminActions = ReturnType<typeof useToolsAdminActions>;
