import { useCallback, type Dispatch, type SetStateAction } from "react";
import type { PiSkillCatalog, SkillImportInput, SkillImportResult, SkillVersion } from "@pios/contracts";
import { isConsoleApiError } from "../api/ipc-errors.ts";
import type { ConsoleProjection, ConsoleTransport } from "../api/types.ts";

export type SkillImportOutcome =
  | { readonly ok: true; readonly result: SkillImportResult }
  | { readonly ok: false; readonly message: string };

interface UseSkillActionsParams {
  readonly transport: ConsoleTransport | null;
  readonly setData: Dispatch<SetStateAction<ConsoleProjection | null>>;
  readonly setBusyKey: (key: string | null) => void;
  readonly showToast: (msg: string) => void;
  readonly handleApiError: (err: unknown) => Promise<void>;
}

export function useSkillActions({
  transport,
  setData,
  setBusyKey,
  showToast,
  handleApiError,
}: UseSkillActionsParams) {
  const getSkillDetail = useCallback(async (id: string, version?: number): Promise<SkillVersion | null> => {
    if (!transport?.getSkill) return null;
    try {
      return await transport.getSkill(id, version);
    } catch (err) {
      await handleApiError(err);
      return null;
    }
  }, [transport, handleApiError]);

  const publishSkill = useCallback(async (
    id: string,
    body: string,
    expectedVersion: number,
  ): Promise<SkillVersion | null> => {
    if (!transport?.publishSkill) return null;
    setBusyKey(`skill-${id || "new"}`);
    try {
      const res = await transport.publishSkill(id.trim(), body.trim(), expectedVersion);
      setData(res.projection);
      showToast(
        expectedVersion === 0
          ? `已发布新技能「${res.version.id}」（第 1 版）`
          : `已发布技能「${res.version.id}」第 ${res.version.version} 版，旧版保留不变`,
      );
      return res.version;
    } catch (err) {
      await handleApiError(err);
      return null;
    } finally {
      setBusyKey(null);
    }
  }, [transport, setData, setBusyKey, showToast, handleApiError]);

  const importSkill = useCallback(async (input: SkillImportInput): Promise<SkillImportOutcome> => {
    if (!transport?.importSkill) {
      return { ok: false, message: "当前环境暂不支持导入 SKILL.md。" };
    }
    setBusyKey("skill-import");
    try {
      const res = await transport.importSkill(input);
      setData(res.projection);
      showToast(`已导入技能「${res.result.name}」（第 ${res.result.skill.version} 版），派司和小组随时可用`);
      return { ok: true, result: res.result };
    } catch (err) {
      await handleApiError(err);
      return {
        ok: false,
        message: isConsoleApiError(err) ? err.userMessage : "导入技能失败，请检查文件内容后重试。",
      };
    } finally {
      setBusyKey(null);
    }
  }, [transport, setData, setBusyKey, showToast, handleApiError]);

  const refreshSkillCatalog = useCallback(async (): Promise<PiSkillCatalog | null> => {
    if (!transport?.getSkillCatalog) return null;
    setBusyKey("skill-catalog");
    try {
      const catalog = await transport.getSkillCatalog();
      setData(prev => (prev ? { ...prev, skillCatalog: catalog } : prev));
      showToast(`已刷新技能目录（共 ${catalog.skills.length} 项可用）`);
      return catalog;
    } catch (err) {
      await handleApiError(err);
      return null;
    } finally {
      setBusyKey(null);
    }
  }, [transport, setData, setBusyKey, showToast, handleApiError]);

  return {
    getSkillDetail,
    publishSkill,
    importSkill,
    refreshSkillCatalog,
  };
}
