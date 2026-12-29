import { createHash } from "node:crypto";
import {
  normalizeMemoryText, PRODUCT_MANIFEST, type CompanyId, type DepartmentId, type MemoryId, type RecallHit, type RecallPlan, type VersionId,
} from "../../contracts/src/index.ts";

export type SemanticCandidate = Readonly<{
  sourceMemoryId: MemoryId; version: VersionId; normalizedDigest: string; content?: string;
}>;
export type SemanticObservation = Readonly<{
  text: string; layer: RecallHit["layer"] | "department"; departmentId?: DepartmentId;
}>;
export type SemanticQuery = Readonly<{ query: string; namespaces: readonly string[]; signal: AbortSignal }>;
export type SemanticReflection = Readonly<{ text: string; basedOnCount: number }>;
export interface SemanticAdapter {
  readonly timeoutMs?: number;
  readonly isLocal?: () => boolean;
  /** A read-only bank. The host never ships a conversation or grants a write capability. */
  recall(input: Readonly<{ namespace: string; query: string; limit: number; signal: AbortSignal }>):
    Promise<readonly SemanticCandidate[]>;
  recallObservations?(input: SemanticQuery & Readonly<{ limit: number }>): Promise<readonly SemanticObservation[]>;
  reflect?(input: SemanticQuery & Readonly<{ budget?: "low" | "mid"; maxTokens?: number }>): Promise<SemanticReflection | null>;
  consolidate?(): Promise<number>;
}
function sha(value: string) { return createHash("sha256").update(value).digest("hex"); }
export function semanticNamespace(instanceId: string, plan: RecallPlan, layer: RecallHit["layer"]) {
  if (!instanceId || !plan.companyId || !plan.layers.includes(layer) || (layer === "private" && !plan.scope))
    throw Error("Unbound recall namespace");
  const key = layer === "private" ? [plan.scope!.departmentId, plan.scope!.missionId] : [];
  return PRODUCT_MANIFEST.productId + "-" + layer + "-" + sha(JSON.stringify([instanceId, plan.companyId, layer, ...key]));
}

export function departmentSemanticNamespace(instanceId: string, companyId: CompanyId, departmentId: DepartmentId) {
  if (!instanceId || !companyId || !departmentId) throw Error("Unbound department namespace");
  return PRODUCT_MANIFEST.productId + "-department-" + sha(JSON.stringify([instanceId, companyId, "department", departmentId]));
}

function collect(values: readonly SemanticCandidate[], layer: RecallHit["layer"], limit: number) {
  const hits: RecallHit[] = [];
  if (!Array.isArray(values)) return hits;
  for (const v of values.slice(0, limit) as SemanticCandidate[]) {
    if (!v || typeof v.sourceMemoryId !== "string" || v.sourceMemoryId.length > 64 ||
        typeof v.version !== "string" || v.version.length > 64 || typeof v.normalizedDigest !== "string" ||
        !/^[a-f0-9]{64}$/.test(v.normalizedDigest)) continue;
    if (v.content !== undefined && (typeof v.content !== "string" || v.content.length > 4096 ||
      sha(normalizeMemoryText(v.content)) !== v.normalizedDigest)) continue;
    // Only keys cross the boundary. Neither untrusted scores nor text enter the prompt or database.
    hits.push({ layer, sourceMemoryId: v.sourceMemoryId, version: v.version, normalizedDigest: v.normalizedDigest });
  }
  return hits;
}

/** One deadline for all banks. Race even a non-cooperative adapter. Never wait while holding a DB transaction. */
export async function recall(adapter: SemanticAdapter | undefined, instanceId: string, plan: RecallPlan,
  parent?: AbortSignal): Promise<readonly RecallHit[]> {
  if (!adapter || !plan.query || !plan.layers.length || parent?.aborted) return [];
  const controller = new AbortController();
  const abort = () => controller.abort();
  const local = adapter.isLocal?.() === true, fallback = local ? 2400 : 800;
  const duration = Math.min(local ? 4000 : 800, Math.max(1, Math.trunc(adapter.timeoutMs ?? fallback) || fallback));
  const timer = setTimeout(abort, duration);
  const stop = new Promise<never[]>(resolve => controller.signal.addEventListener("abort", () => resolve([]), { once: true }));
  parent?.addEventListener("abort", abort, { once: true });
  try {
    // A query issued from a project can itself be private. Do not ship it to either shared bank.
    const banks = plan.scope ? plan.layers.filter(layer => layer === "private") : plan.layers;
    const pending = banks.map(async layer => {
      const values = await adapter.recall({
        namespace: semanticNamespace(instanceId, plan, layer),
        query: plan.query, limit: plan.limit, signal: controller.signal,
      });
      return controller.signal.aborted ? [] : collect(values, layer, plan.limit);
    });
    return await Promise.race([stop, Promise.all(pending).then(pages => pages.flat())]);
  } catch { return []; }
  finally {
    clearTimeout(timer);
    parent?.removeEventListener("abort", abort);
    abort();
  }
}
