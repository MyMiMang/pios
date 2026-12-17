import { createHash } from "node:crypto";
import { PRODUCT_MANIFEST as product, normalizeMemoryText, type MemoryView, type RecallHit } from "../../contracts/src/index.ts";
import { semanticNamespace, type SemanticAdapter, type SemanticCandidate } from "./semantic.ts";

export type BankRequest = (path: string, method: "GET" | "PUT" | "POST" | "DELETE", body: unknown,
  signal: AbortSignal) => Promise<unknown>;
type Doc = RecallHit & { bank: string; document: string };
type Queue = { banks: Record<string, string>; synced: Doc[]; retain: Doc[]; remove: Doc[]; drop: string[] };
type Storage = { read(): unknown; write(queue: Queue): void };
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const bankPath = (bank: string) => "/v1/default/banks/" + encodeURIComponent(bank);
const object = (v: unknown): v is Record<string, unknown> => typeof v === "object" && !!v && !Array.isArray(v);
const validBank = (s: string) => typeof s === "string" && s.startsWith(product.productId + "-") &&
  /^(company|private|published)-[a-f0-9]{64}$/.test(s.slice(product.productId.length + 1));

function describe(instance: string, item: MemoryView): Doc {
  const { scope, content, id, version } = item;
  const bank = semanticNamespace(instance, { companyId: scope.companyId, query: "", limit: 1, layers: [scope.layer],
    scope: scope.layer === "private" ? { departmentId: scope.departmentId, missionId: scope.missionId } : null }, scope.layer);
  const normalizedDigest = sha(normalizeMemoryText(content));
  return { sourceMemoryId: id, version, layer: scope.layer, normalizedDigest, bank,
    document: sha(JSON.stringify([bank, id, version, normalizedDigest, item.rev])) };
}

function restore(raw: unknown): Queue {
  if (raw === null) return { banks: {}, synced: [], retain: [], remove: [], drop: [] };
  const q = raw as Queue;
  if (!object(raw) || !object(q.banks) || !Object.keys(q.banks).every(validBank) ||
      !Array.isArray(q.drop) || !q.drop.every(validBank)) throw Error("integrity_error");
  for (const list of [q.synced, q.retain, q.remove]) {
    if (!Array.isArray(list) || list.some(d => !d || !validBank(d.bank) || !d.bank.startsWith(product.productId + "-" + d.layer + "-") ||
      !/^[a-f0-9]{64}$/.test(d.document) ||
      typeof d.version !== "string" || typeof d.sourceMemoryId !== "string" || !/^[a-f0-9]{64}$/.test(d.normalizedDigest)))
      throw Error("integrity_error");
  }
  return q;
}

/** Only references are durable. Re-read the live SQLite projection before every outbound retain. */
export function hindsightIndex(instance: string, signature: string, storage: Storage, entries: () => readonly MemoryView[],
  changed: () => void) {
  let queue = restore(storage.read());
  let request: BankRequest | undefined;
  const pending = () => queue.retain.length + queue.remove.length + queue.drop.length;
  function commit(next: Queue) {
    storage.write(next);
    queue = next;
    changed();
  }
  function reconcile(rebuild = false) {
    const live = entries().map(item => describe(instance, item));
    const keep = new Set(live.map(d => d.document));
    const known = [...queue.synced, ...queue.retain];
    const stale = Object.keys(queue.banks).some(bank => queue.banks[bank] !== signature);
    if (rebuild || stale) {
      const drop = [...new Set([...queue.drop, ...Object.keys(queue.banks), ...known.map(d => d.bank),
        ...queue.remove.map(d => d.bank), ...live.map(d => d.bank)])];
      commit({ banks: {}, synced: [], retain: live, remove: [], drop });
      return;
    }
    const synced = queue.synced.filter(d => keep.has(d.document));
    const done = new Set(synced.map(d => d.document));
    const remove = [...new Map([...queue.remove, ...known].filter(d => !keep.has(d.document)).map(d => [d.document, d])).values()];
    const next = { ...queue, synced, remove, retain: live.filter(d => !done.has(d.document)) };
    if (JSON.stringify(next) !== JSON.stringify(queue)) commit(next);
  }
  function connect(client?: BankRequest) { request = client; }
  async function drain(signal: AbortSignal, hasModel: () => boolean) {
    const call = request;
    if (!call) return;
    while (request === call && pending()) {
      signal.throwIfAborted();
      const bank = queue.drop[0];
      if (bank) {
        await call(bankPath(bank), "DELETE", undefined, signal);
        signal.throwIfAborted();
        commit({ ...queue, drop: queue.drop.filter(b => b !== bank) });
        continue;
      }
      const del = queue.remove[0];
      if (del) {
        await call(bankPath(del.bank) + "/documents/" + del.document, "DELETE", undefined, signal);
        signal.throwIfAborted();
        commit({ ...queue, remove: queue.remove.filter(d => d.document !== del.document) });
        continue;
      }
      const doc = queue.retain[0];
      if (!doc || !hasModel()) return;
      const path = bankPath(doc.bank);
      if (queue.banks[doc.bank] !== signature) {
        await call(path, "PUT", { retain_mission: "只保留已核验的原始事实，不推断个人信息。",
          reflect_mission: "只根据本库已核验的事实回答，不跨库推断。" }, signal);
        signal.throwIfAborted();
        commit({ ...queue, banks: { ...queue.banks, [doc.bank]: signature } });
        continue;
      }
      const item = entries().find(v => v.id === doc.sourceMemoryId);
      if (!item || describe(instance, item).document !== doc.document) { reconcile(); continue; }
      const { sourceMemoryId, version, normalizedDigest, layer } = doc;
      const ack = await call(path + "/memories", "POST", { items: [{ document_id: doc.document, content: item.title + "：" + item.content,
        metadata: { sourceMemoryId, version, normalizedDigest, layer }, tags: [layer] }], async: true }, signal);
      signal.throwIfAborted();
      if (object(ack) && ack.success === false) throw Error("provider_rejected");
      // A concurrent revoke already queued a delete. Never restore its old index mapping.
      if (queue.retain.some(d => d.document === doc.document)) commit({ ...queue,
        synced: [...queue.synced, doc], retain: queue.retain.filter(d => d.document !== doc.document) });
    }
  }
  const adapter: SemanticAdapter = {
    async recall({ namespace, query, limit, signal }) {
      const call = request;
      if (!call || !validBank(namespace) || queue.banks[namespace] !== signature || signal.aborted) return [];
      try {
        const result = await call(bankPath(namespace) + "/memories/recall",
          "POST", { query, budget: "low", max_tokens: Math.min(4096, limit * 128) }, signal);
        if (signal.aborted || request !== call || !object(result) || !Array.isArray(result.results)) return [];
        const hits: SemanticCandidate[] = [];
        for (const row of result.results.slice(0, limit) as unknown[]) {
          if (!object(row)) continue;
          const meta = object(row.metadata) ? row.metadata : null;
          const doc = queue.synced.find(d => d.bank === namespace &&
            (typeof row.document_id === "string" ? d.document === row.document_id :
              meta && d.sourceMemoryId === meta.sourceMemoryId && d.version === meta.version &&
              d.normalizedDigest === meta.normalizedDigest));
          if (!doc || (meta && Object.entries({ sourceMemoryId: doc.sourceMemoryId, version: doc.version,
            normalizedDigest: doc.normalizedDigest, layer: doc.layer }).some(([k, v]) => k in meta && meta[k] !== v))) continue;
          hits.push({ sourceMemoryId: doc.sourceMemoryId, version: doc.version, normalizedDigest: doc.normalizedDigest });
        }
        return hits;
      } catch { return []; }
    },
  };
  return { adapter, reconcile, connect, drain, pending, synced: () => queue.synced.length };
}
