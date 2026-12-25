import type {
  BusinessCommand, BusinessReply, CompanyKind, DepartmentId, DepartmentMemoryView, MemoryId,
  MemoryPartition, MemoryView, PrivateScope, PromotionView, ProposalId, ProposalInput, ProposalView,
  RuleBook,
} from "@pios/contracts";
import type { CommandErrorContext } from "./ipc-errors.ts";
import type { ConsoleProjection, ConsoleTransport } from "./types.ts";

type CallBusinessFn = <C extends BusinessCommand>(
  command: C,
  context?: CommandErrorContext,
) => Promise<BusinessReply<C>>;

interface HostLearningDeps {
  readonly callBusiness: CallBusinessFn;
  readonly syncAll: () => Promise<ConsoleProjection>;
  readonly setRuleBook: (book: RuleBook) => void;
}

type HostLearningMethods = Pick<
  ConsoleTransport,
  | "putRule"
  | "toggleRuleEntry"
  | "revokeMemory"
  | "searchMemory"
  | "promoteMemory"
  | "listDepartmentMemories"
  | "toggleDepartmentMemory"
  | "revokeDepartmentMemory"
  | "proposeEvolution"
  | "verifyEvolution"
  | "trialEvolution"
  | "adoptEvolution"
  | "revertEvolution"
  | "dismissEvolution"
>;

export function createHostLearning({
  callBusiness,
  syncAll,
  setRuleBook,
}: HostLearningDeps): HostLearningMethods {
  return {
    async putRule(input: {
      readonly expectedRulesEpoch: number;
      readonly companyKind: CompanyKind;
      readonly title: string;
      readonly content: string;
      readonly id?: MemoryId;
      readonly expectedRev?: number;
    }) {
      const cmd = input.id !== undefined && input.expectedRev !== undefined
        ? {
            kind: "rule.put" as const,
            expectedRulesEpoch: input.expectedRulesEpoch,
            companyKind: input.companyKind,
            title: input.title,
            content: input.content,
            id: input.id,
            expectedRev: input.expectedRev,
          }
        : {
            kind: "rule.put" as const,
            expectedRulesEpoch: input.expectedRulesEpoch,
            companyKind: input.companyKind,
            title: input.title,
            content: input.content,
          };
      setRuleBook(await callBusiness(cmd, "learning_rule"));
      return syncAll();
    },
    async toggleRuleEntry(input: {
      readonly id: MemoryId;
      readonly expectedRev: number;
      readonly expectedRulesEpoch: number;
      readonly enabled: boolean;
    }) {
      setRuleBook(await callBusiness({ kind: "rule.toggle", ...input }, "learning_rule"));
      return syncAll();
    },
    async revokeMemory(input: {
      readonly id: MemoryId;
      readonly expectedRev: number;
      readonly expectedRulesEpoch: number;
    }) {
      setRuleBook(await callBusiness({ kind: "rule.revoke", ...input }, "learning_rule"));
      return syncAll();
    },
    async searchMemory(input: {
      readonly query: string;
      readonly layer?: MemoryPartition["layer"];
      readonly scope?: PrivateScope;
      readonly limit?: number;
    }): Promise<readonly MemoryView[]> {
      return callBusiness({
        kind: "memory.search",
        query: input.query,
        ...(input.layer ? { layer: input.layer } : {}),
        ...(input.scope ? { scope: input.scope } : {}),
        ...(input.limit !== undefined ? { limit: input.limit } : {}),
      }, "learning_memory");
    },
    async promoteMemory(input: {
      readonly id: MemoryId;
      readonly expectedRev: number;
      readonly title: string;
      readonly content: string;
    }): Promise<{ readonly projection: ConsoleProjection; readonly promotion: PromotionView }> {
      const promotion = await callBusiness({ kind: "memory.promote", ...input }, "learning_memory");
      return { projection: await syncAll(), promotion };
    },
    async listDepartmentMemories(input?: {
      readonly departmentId?: DepartmentId;
      readonly query?: string;
      readonly limit?: number;
      readonly includeDisabled?: boolean;
    }): Promise<readonly DepartmentMemoryView[]> {
      const cleanQuery = input?.query?.trim();
      return callBusiness({
        kind: "memory.department.list",
        ...(input?.departmentId ? { departmentId: input.departmentId } : {}),
        ...(cleanQuery ? { query: cleanQuery } : {}),
        ...(input?.limit !== undefined ? { limit: input.limit } : {}),
        ...(input?.includeDisabled !== undefined ? { includeDisabled: input.includeDisabled } : {}),
      }, "learning_memory");
    },
    async toggleDepartmentMemory(input: {
      readonly id: MemoryId;
      readonly departmentId: DepartmentId;
      readonly enabled: boolean;
    }): Promise<DepartmentMemoryView> {
      return callBusiness({
        kind: "memory.department.toggle",
        id: input.id,
        departmentId: input.departmentId,
        enabled: input.enabled,
      }, "learning_memory");
    },
    async revokeDepartmentMemory(input: {
      readonly id: MemoryId;
      readonly departmentId: DepartmentId;
    }) {
      return callBusiness({
        kind: "memory.department.revoke",
        id: input.id,
        departmentId: input.departmentId,
      }, "learning_memory");
    },
    async proposeEvolution(
      clientId: string,
      proposal: ProposalInput,
    ): Promise<{ readonly projection: ConsoleProjection; readonly proposal: ProposalView }> {
      const created = await callBusiness({ kind: "evolution.propose", clientId, proposal }, "learning_evolution");
      return { projection: await syncAll(), proposal: created };
    },
    async verifyEvolution(
      id: ProposalId,
      expectedRev: number,
    ): Promise<{ readonly projection: ConsoleProjection; readonly proposal: ProposalView }> {
      const next = await callBusiness({ kind: "evolution.verify", id, expectedRev }, "learning_evolution");
      return { projection: await syncAll(), proposal: next };
    },
    async trialEvolution(
      id: ProposalId,
      expectedRev: number,
      limit: number,
      expiresAt: number,
    ): Promise<{ readonly projection: ConsoleProjection; readonly proposal: ProposalView }> {
      const next = await callBusiness({ kind: "evolution.trial", id, expectedRev, limit, expiresAt }, "learning_evolution");
      return { projection: await syncAll(), proposal: next };
    },
    async adoptEvolution(
      id: ProposalId,
      expectedRev: number,
    ): Promise<{ readonly projection: ConsoleProjection; readonly proposal: ProposalView }> {
      const next = await callBusiness({ kind: "evolution.adopt", id, expectedRev }, "learning_evolution");
      return { projection: await syncAll(), proposal: next };
    },
    async revertEvolution(
      id: ProposalId,
      expectedRev: number,
    ): Promise<{ readonly projection: ConsoleProjection; readonly proposal: ProposalView }> {
      const next = await callBusiness({ kind: "evolution.revert", id, expectedRev }, "learning_evolution");
      return { projection: await syncAll(), proposal: next };
    },
    async dismissEvolution(
      id: ProposalId,
      expectedRev: number,
    ): Promise<{ readonly projection: ConsoleProjection; readonly proposal: ProposalView }> {
      const next = await callBusiness({ kind: "evolution.dismiss", id, expectedRev }, "learning_evolution");
      return { projection: await syncAll(), proposal: next };
    },
  };
}
