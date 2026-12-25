import { useCallback, useRef, useState } from "react";
import type {
  CompanyKind, DepartmentId, DepartmentMemoryView, MemoryId, MemoryPartition, MemoryView,
  PrivateScope, ProposalId, ProposalInput,
} from "@pios/contracts";
import { isConsoleApiError } from "../api/ipc-errors.ts";
import { buildAutoRuleTitle } from "../api/learning-scopes.ts";
import type { ConsoleProjection, ConsoleTransport } from "../api/types.ts";
import { makeClientId } from "./console-helpers.ts";

interface UseLearningActionsParams {
  readonly transport: ConsoleTransport | null;
  readonly data: ConsoleProjection | null;
  readonly setData: (next: ConsoleProjection) => void;
  readonly syncSelectionDefaults: (proj: ConsoleProjection) => void;
  readonly showToast: (msg: string) => void;
  readonly handleApiError: (err: unknown) => Promise<void>;
  readonly bumpMemorySync: () => void;
}

export function useLearningActions({
  transport,
  data,
  setData,
  syncSelectionDefaults,
  showToast,
  handleApiError,
  bumpMemorySync,
}: UseLearningActionsParams) {
  const [ruleBusyId, setRuleBusyId] = useState<string | null>(null);
  const [proposalBusyId, setProposalBusyId] = useState<string | null>(null);
  const pendingProposalRef = useRef<{ readonly key: string; readonly clientId: string } | null>(null);

  const currentRulesEpoch = (): number =>
    data?.ruleBook?.rulesEpoch ?? data?.snapshot.company.rulesEpoch ?? 1;

  const saveRule = useCallback(async (input: {
    readonly companyKind: CompanyKind;
    readonly title: string;
    readonly content: string;
    readonly id?: MemoryId;
    readonly expectedRev?: number;
  }): Promise<boolean> => {
    if (!transport?.putRule || !data) return false;
    const cleanContent = input.content.trim();
    if (!cleanContent) {
      showToast("请先填写规矩正文内容");
      return false;
    }
    const cleanTitle = input.title.trim() || buildAutoRuleTitle(cleanContent);
    const busyKey = input.id ?? "new";
    setRuleBusyId(busyKey);
    try {
      const next = await transport.putRule({
        expectedRulesEpoch: currentRulesEpoch(),
        companyKind: input.companyKind,
        title: cleanTitle,
        content: cleanContent,
        ...(input.id !== undefined && input.expectedRev !== undefined
          ? { id: input.id, expectedRev: input.expectedRev }
          : {}),
      });
      setData(next);
      syncSelectionDefaults(next);
      bumpMemorySync();
      showToast(input.id ? "规矩已更新，新的表述立即生效" : "新规矩已保存并立即生效");
      return true;
    } catch (err) {
      await handleApiError(err);
      return false;
    } finally {
      setRuleBusyId(null);
    }
  }, [transport, data, setData, syncSelectionDefaults, bumpMemorySync, showToast, handleApiError]);

  const toggleHostRule = useCallback(async (id: MemoryId, expectedRev: number, enabled: boolean) => {
    if (!transport?.toggleRuleEntry || !data) return;
    setRuleBusyId(id);
    try {
      const next = await transport.toggleRuleEntry({
        id,
        expectedRev,
        expectedRulesEpoch: currentRulesEpoch(),
        enabled,
      });
      setData(next);
      syncSelectionDefaults(next);
      bumpMemorySync();
      showToast(enabled ? "已重新启用这条规矩" : "已停用这条规矩");
    } catch (err) {
      await handleApiError(err);
    } finally {
      setRuleBusyId(null);
    }
  }, [transport, data, setData, syncSelectionDefaults, bumpMemorySync, showToast, handleApiError]);

  const revokeHostMemory = useCallback(async (
    id: MemoryId,
    expectedRev: number,
    isPrivateSource = false,
  ): Promise<boolean> => {
    if (!transport?.revokeMemory || !data) return false;
    setRuleBusyId(id);
    try {
      const next = await transport.revokeMemory({
        id,
        expectedRev,
        expectedRulesEpoch: currentRulesEpoch(),
      });
      setData(next);
      syncSelectionDefaults(next);
      bumpMemorySync();
      showToast(
        isPrivateSource
          ? "已永久撤销这条私有记录，并连带撤销由它整理出的共享经验"
          : "已永久撤销，以后不会再重新生效",
      );
      return true;
    } catch (err) {
      await handleApiError(err);
      return false;
    } finally {
      setRuleBusyId(null);
    }
  }, [transport, data, setData, syncSelectionDefaults, bumpMemorySync, showToast, handleApiError]);

  const searchHostMemory = useCallback(async (input: {
    readonly query: string;
    readonly layer?: MemoryPartition["layer"];
    readonly scope?: PrivateScope;
    readonly limit?: number;
  }): Promise<readonly MemoryView[] | null> => {
    if (!transport?.searchMemory) return null;
    try {
      return await transport.searchMemory(input);
    } catch (err) {
      await handleApiError(err);
      return null;
    }
  }, [transport, handleApiError]);

  const promoteHostMemory = useCallback(async (input: {
    readonly id: MemoryId;
    readonly expectedRev: number;
    readonly title: string;
    readonly content: string;
  }): Promise<boolean> => {
    if (!transport?.promoteMemory) return false;
    if (!input.title.trim() || !input.content.trim()) {
      showToast("请自己写明脱敏后的公开标题与通用做法");
      return false;
    }
    setRuleBusyId(input.id);
    try {
      const res = await transport.promoteMemory({
        id: input.id,
        expectedRev: input.expectedRev,
        title: input.title.trim(),
        content: input.content.trim(),
      });
      setData(res.projection);
      syncSelectionDefaults(res.projection);
      bumpMemorySync();
      showToast("已发布到脱敏共享经验库，不含私有原文");
      return true;
    } catch (err) {
      await handleApiError(err);
      return false;
    } finally {
      setRuleBusyId(null);
    }
  }, [transport, setData, syncSelectionDefaults, bumpMemorySync, showToast, handleApiError]);

  const listDepartmentMemories = useCallback(async (input?: {
    readonly departmentId?: DepartmentId;
    readonly query?: string;
    readonly limit?: number;
    readonly includeDisabled?: boolean;
  }): Promise<readonly DepartmentMemoryView[] | null> => {
    if (!transport?.listDepartmentMemories) return null;
    try {
      return await transport.listDepartmentMemories(input);
    } catch (err) {
      await handleApiError(err);
      return null;
    }
  }, [transport, handleApiError]);

  const toggleDepartmentMemory = useCallback(async (
    id: MemoryId,
    departmentId: DepartmentId,
    enabled: boolean,
  ): Promise<DepartmentMemoryView | null> => {
    if (!transport?.toggleDepartmentMemory) return null;
    setRuleBusyId(id);
    try {
      const updated = await transport.toggleDepartmentMemory({ id, departmentId, enabled });
      bumpMemorySync();
      showToast(enabled ? "已恢复这条小组记忆，后续任务会继续参考" : "已停用这条小组记忆，随时可以恢复");
      return updated;
    } catch (err) {
      await handleApiError(err);
      return null;
    } finally {
      setRuleBusyId(null);
    }
  }, [transport, bumpMemorySync, showToast, handleApiError]);

  const revokeDepartmentMemory = useCallback(async (
    id: MemoryId,
    departmentId: DepartmentId,
  ): Promise<boolean> => {
    if (!transport?.revokeDepartmentMemory) return false;
    setRuleBusyId(id);
    try {
      await transport.revokeDepartmentMemory({ id, departmentId });
      bumpMemorySync();
      showToast("已撤销该小组长期记忆，后续任务不再召回");
      return true;
    } catch (err) {
      await handleApiError(err);
      return false;
    } finally {
      setRuleBusyId(null);
    }
  }, [transport, bumpMemorySync, showToast, handleApiError]);

  const submitProposal = useCallback(async (proposal: ProposalInput): Promise<boolean> => {
    if (!transport?.proposeEvolution) return false;
    const key = JSON.stringify(proposal);
    const clientId = pendingProposalRef.current?.key === key
      ? pendingProposalRef.current.clientId
      : makeClientId();
    pendingProposalRef.current = { key, clientId };

    setProposalBusyId("new");
    try {
      const res = await transport.proposeEvolution(clientId, proposal);
      pendingProposalRef.current = null;
      setData(res.projection);
      syncSelectionDefaults(res.projection);
      showToast("已记下这条改进建议，先点「验证一下效果」核对历史案例");
      return true;
    } catch (err) {
      if (isConsoleApiError(err) && (err.code === "conflict" || err.code === "bad_request" || err.code === "denied")) {
        pendingProposalRef.current = null;
      }
      await handleApiError(err);
      return false;
    } finally {
      setProposalBusyId(null);
    }
  }, [transport, setData, syncSelectionDefaults, showToast, handleApiError]);

  const verifyProposal = useCallback(async (id: ProposalId, expectedRev: number) => {
    if (!transport?.verifyEvolution) return;
    setProposalBusyId(id);
    try {
      const res = await transport.verifyEvolution(id, expectedRev);
      setData(res.projection);
      syncSelectionDefaults(res.projection);
      const ev = res.proposal.evaluation;
      if (res.proposal.status === "verified") {
        showToast(ev ? `核验通过：已覆盖 ${ev.passed} / ${ev.total} 条历史案例` : "核验通过，可以决定试用或生效");
      } else {
        showToast(
          ev
            ? `核验完成：目前覆盖 ${ev.passed} / ${ev.total} 条历史案例，仍有未覆盖反例，请按提示另提建议`
            : "核验完成，仍有未覆盖案例，请调整核查要点后另提建议",
        );
      }
    } catch (err) {
      await handleApiError(err);
    } finally {
      setProposalBusyId(null);
    }
  }, [transport, setData, syncSelectionDefaults, showToast, handleApiError]);

  const startProposalTrial = useCallback(async (
    id: ProposalId,
    expectedRev: number,
    limit: number,
    days: number,
  ): Promise<boolean> => {
    if (!transport?.trialEvolution) return false;
    const clampedLimit = Math.max(1, Math.min(100, Math.round(limit)));
    const clampedDays = Math.max(1, Math.min(30, Math.round(days)));
    const ms = clampedDays === 30 ? 30 * 86_400_000 - 60_000 : clampedDays * 86_400_000;
    const expiresAt = Date.now() + ms;
    setProposalBusyId(id);
    try {
      const res = await transport.trialEvolution(id, expectedRev, clampedLimit, expiresAt);
      setData(res.projection);
      syncSelectionDefaults(res.projection);
      showToast(`已开始小范围试用：最多命中 ${clampedLimit} 次，有效期 ${clampedDays} 天`);
      return true;
    } catch (err) {
      await handleApiError(err);
      return false;
    } finally {
      setProposalBusyId(null);
    }
  }, [transport, setData, syncSelectionDefaults, showToast, handleApiError]);

  const adoptProposal = useCallback(async (id: ProposalId, expectedRev: number) => {
    if (!transport?.adoptEvolution) return;
    setProposalBusyId(id);
    try {
      const res = await transport.adoptEvolution(id, expectedRev);
      setData(res.projection);
      syncSelectionDefaults(res.projection);
      showToast("这条改进已正式生效，随时可以一键撤回");
    } catch (err) {
      await handleApiError(err);
    } finally {
      setProposalBusyId(null);
    }
  }, [transport, setData, syncSelectionDefaults, showToast, handleApiError]);

  const revertProposal = useCallback(async (id: ProposalId, expectedRev: number) => {
    if (!transport?.revertEvolution) return;
    setProposalBusyId(id);
    try {
      const res = await transport.revertEvolution(id, expectedRev);
      setData(res.projection);
      syncSelectionDefaults(res.projection);
      showToast("已无损撤回这条改进，恢复到了之前的版本");
    } catch (err) {
      await handleApiError(err);
    } finally {
      setProposalBusyId(null);
    }
  }, [transport, setData, syncSelectionDefaults, showToast, handleApiError]);

  const dismissProposal = useCallback(async (id: ProposalId, expectedRev: number) => {
    if (!transport?.dismissEvolution) return;
    setProposalBusyId(id);
    try {
      const res = await transport.dismissEvolution(id, expectedRev);
      setData(res.projection);
      syncSelectionDefaults(res.projection);
      showToast("已忽略这条建议，不会影响当前运行");
    } catch (err) {
      await handleApiError(err);
    } finally {
      setProposalBusyId(null);
    }
  }, [transport, setData, syncSelectionDefaults, showToast, handleApiError]);

  return {
    ruleBusyId,
    proposalBusyId,
    saveRule,
    toggleHostRule,
    revokeHostMemory,
    searchHostMemory,
    promoteHostMemory,
    listDepartmentMemories,
    toggleDepartmentMemory,
    revokeDepartmentMemory,
    submitProposal,
    verifyProposal,
    startProposalTrial,
    adoptProposal,
    revertProposal,
    dismissProposal,
  };
}
