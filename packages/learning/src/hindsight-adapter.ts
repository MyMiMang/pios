import { createHash, randomUUID } from "node:crypto";
import { PRODUCT_MANIFEST as product, normalizeMemoryText, type MemoryView, type RecallHit } from "../../contracts/src/index.ts";
import { semanticNamespace, type SemanticAdapter, type SemanticCandidate } from "./semantic.ts";

export type BankRequest = (path: string, method: "GET" | "PUT" | "POST" | "DELETE", body: unknown,
  signal: AbortSignal, beforePost?: () => void) => Promise<unknown>;
type Doc = RecallHit & { bank: string; document: string };
/** Persist before POST. These keys, never the text, survive revocation, rebuild and lost replies. */
type Flight = Doc & { operationId: string; phase: "sending" | "accepted" | "completed" | "failed"; children?: string[] };
const uuid = (id: unknown): id is string => typeof id === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id);
const terminal = (status: unknown) => status === "completed" || status === "failed" || status === "cancelled";
type Queue = { banks: Record<string, string>; synced: Doc[]; retain: Doc[]; remove: Doc[]; drop: string[]; flights: Flight[] };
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
  if (raw === null) return { banks: {}, synced: [], retain: [], remove: [], drop: [], flights: [] };
  const q = raw as Queue;
  if (!object(raw) || !object(q.banks) || !Object.keys(q.banks).every(validBank) ||
      !Array.isArray(q.drop) || !q.drop.every(validBank)) throw Error("integrity_error");
  if (!Object.hasOwn(q, "flights")) q.flights = [];
  for (const list of [q.synced, q.retain, q.remove, q.flights]) {
    if (!Array.isArray(list) || list.some(d => !d || !validBank(d.bank) || !d.bank.startsWith(product.productId + "-" + d.layer + "-") ||
      !/^[a-f0-9]{64}$/.test(d.document) ||
      typeof d.version !== "string" || typeof d.sourceMemoryId !== "string" || !/^[a-f0-9]{64}$/.test(d.normalizedDigest)))
      throw Error("integrity_error");
  }
  if (q.flights.some(f => !uuid(f.operationId) || (f.children !== undefined &&
    (!Array.isArray(f.children) || !f.children.every(uuid))) ||
    !["sending", "accepted", "completed", "failed"].includes(f.phase))) throw Error("integrity_error");
  return q;
}

/** Only references are durable. Re-read the live SQLite projection before every outbound retain. */
export function hindsightIndex(instance: string, signature: string, storage: Storage, entries: () => readonly MemoryView[],
  changed: () => void) {
  let queue = restore(storage.read());
  let request: BankRequest | undefined;
  const pending = () => queue.drop.length + new Set([...queue.retain, ...queue.remove, ...queue.flights].map(d => d.document)).size;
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
        ...queue.remove.map(d => d.bank), ...queue.flights.map(d => d.bank), ...live.map(d => d.bank)])];
      commit({ banks: {}, synced: [], retain: live, remove: [], drop, flights: queue.flights });
      return;
    }
    const synced = queue.synced.filter(d => keep.has(d.document));
    const done = new Set(synced.map(d => d.document));
    const remove = [...new Map([...queue.remove, ...known].filter(d => !keep.has(d.document)).map(d => [d.document, d])).values()];
    const next = { ...queue, synced, remove, retain: live.filter(d => !done.has(d.document)) };
    if (JSON.stringify(next) !== JSON.stringify(queue)) commit(next);
  }
  function connect(client?: BankRequest) { request = client; }
  function current(doc: Doc) {
    if (queue.drop.includes(doc.bank) || !queue.retain.some(d => d.document === doc.document)) return;
    return entries().find(item => item.id === doc.sourceMemoryId && describe(instance, item).document === doc.document);
  }
  function saveFlight(f: Flight) {
    commit({ ...queue, flights: [...queue.flights.filter(v => v.operationId !== f.operationId), f] });
    return f;
  }
  async function drain(signal: AbortSignal, hasModel: () => boolean) {
    const call = request;
    if (!call) return;
    function active() {
      signal.throwIfAborted();
      if (request !== call) throw Error("cancelled");
    }
    async function send(path: string, method: Parameters<BankRequest>[1], body?: unknown, beforePost?: () => void) {
      active();
      const value = await call!(path, method, body, signal, beforePost);
      active();
      if (object(value) && value.success === false) throw Error("provider_rejected");
      return value;
    }
    async function submit(f: Flight) {
      const item = current(f);
      if (!item || !hasModel()) return;
      const { sourceMemoryId, version, normalizedDigest, layer } = f;
      const ack = await send(bankPath(f.bank) + "/memories", "POST", { async: true, operation_id: f.operationId,
        items: [{ document_id: f.document, content: item.title + "：" + item.content,
          metadata: { sourceMemoryId, version, normalizedDigest, layer }, tags: [layer] }] }, () => {
        // Remote verification may have awaited the network. Recheck SQLite, then persist synchronously
        // at dispatch, not before the probe: a refused probe must not create a phantom writer.
        active();
        if (!current(f) || !hasModel()) throw Error("cancelled");
        if (!queue.flights.some(v => v.operationId === f.operationId)) saveFlight(f);
      });
      if (!object(ack) || ack.operation_id !== f.operationId) throw Error("provider_rejected");
      saveFlight({ ...f, phase: "accepted" });
    }
    async function deleteDocument(doc: Doc) {
      const path = bankPath(doc.bank) + "/documents/" + doc.document;
      await send(path, "DELETE");
      // Only a document GET 404 (undefined), after the writer settled, proves absence.
      if (await send(path, "GET") !== undefined) throw Error("provider_rejected");
    }
    async function settle(flight: Flight) {
      let f = flight;
      const path = bankPath(f.bank), operations = path + "/operations/";
      if (!terminal(f.phase)) {
        const state = await send(operations + f.operationId, "GET");
        if (state === undefined || (object(state) && state.operation_id === f.operationId && state.status === "not_found")) {
          // A lost POST can still arrive. Only a live item may retry, with the SAME idempotency key.
          if (f.phase === "sending") await submit(f);
          return false;
        }
        if (!object(state) || state.operation_id !== f.operationId ||
          (state.operation_type !== "batch_retain" && state.operation_type !== "retain")) throw Error("provider_rejected");
        if (!terminal(state.status)) {
          if (f.phase === "sending") saveFlight({ ...f, phase: "accepted" });
          return false;
        }
        const children = state.child_operations ?? [];
        // A batch can fail or be cancelled before the first child is scheduled.
        if (!Array.isArray(children) || (state.operation_type === "batch_retain" &&
          state.status === "completed" && !children.length)) throw Error("provider_rejected");
        const ids: string[] = [];
        let failed = state.status !== "completed";
        for (const child of children as unknown[]) {
          if (!object(child) || !uuid(child.operation_id) || child.operation_id === f.operationId || ids.includes(child.operation_id))
            throw Error("provider_rejected");
          if (!terminal(child.status)) return false;
          ids.push(child.operation_id);
          failed ||= child.status !== "completed";
        }
        // 1.3.0 deletes only ONE operation row. Persist every payload-bearing child before deleting any.
        f = saveFlight({ ...f, children: ids, phase: failed ? "failed" : "completed" });
      }
      if (f.phase === "completed" && current(f)) {
        const result = await send(path + "/documents/" + f.document, "GET");
        const item = current(f);
        if (item && result === undefined) return false;
        if (item && (!object(result) || result.id !== f.document || result.bank_id !== f.bank ||
          result.original_text !== item.title + "：" + item.content)) throw Error("provider_rejected");
      }
      for (const id of [...f.children ?? [], f.operationId]) {
        const result = await send(operations + id + "/delete", "DELETE");
        if (result !== undefined && (!object(result) || result.success !== true || result.operation_id !== id))
          throw Error("provider_rejected");
      }
      const flights = queue.flights.filter(v => v.operationId !== f.operationId);
      const doc = queue.retain.find(d => d.document === f.document);
      if (doc && f.phase === "completed" && current(f)) {
        commit({ ...queue, flights, synced: [...queue.synced, doc], retain: queue.retain.filter(d => d !== doc) });
      } else {
        await deleteDocument(f);
        commit({ ...queue, flights, remove: queue.remove.filter(d => d.document !== f.document) });
        if (f.phase === "failed" && current(f)) throw Error("provider_rejected");
      }
      return true;
    }
    const blocked = new Set<string>();
    let failure: unknown;
    while (pending()) {
      active();
      const bank = [...queue.drop, ...queue.remove.map(d => d.bank), ...queue.flights.map(d => d.bank),
        ...queue.retain.map(d => d.bank)].find(b => !blocked.has(b));
      if (!bank) break;
      try {
        const flight = queue.flights.find(f => f.bank === bank);
        if (flight) {
          if (!await settle(flight)) blocked.add(bank);
          continue;
        }
        if (queue.drop.includes(bank)) {
          await send(bankPath(bank), "DELETE");
          commit({ ...queue, drop: queue.drop.filter(b => b !== bank) });
          continue;
        }
        const del = queue.remove.find(d => d.bank === bank);
        if (del) {
          await deleteDocument(del);
          commit({ ...queue, remove: queue.remove.filter(d => d.document !== del.document) });
          continue;
        }
        const doc = queue.retain.find(d => d.bank === bank);
        if (!doc || !hasModel()) { blocked.add(bank); continue; }
        if (queue.banks[bank] !== signature) {
          await send(bankPath(bank), "PUT", { retain_mission: "只保留已核验的原始事实，不推断个人信息。",
            reflect_mission: "只根据本库已核验的事实回答，不跨库推断。" });
          if (!queue.drop.includes(bank)) commit({ ...queue, banks: { ...queue.banks, [bank]: signature } });
          continue;
        }
        if (!current(doc)) { reconcile(); continue; }
        await submit({ ...doc, operationId: randomUUID(), phase: "sending" });
      } catch (error) { active(); blocked.add(bank); failure ??= error; }
    }
    if (failure) throw failure;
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
        const seen = new Set<string>();
        // Retained facts can repeat one document. Filter stale or foreign rows before counting distinct hits.
        for (const row of result.results as unknown[]) {
          if (!object(row)) continue;
          const meta = object(row.metadata) ? row.metadata : null;
          const doc = queue.synced.find(d => d.bank === namespace &&
            (typeof row.document_id === "string" ? d.document === row.document_id :
              meta && d.sourceMemoryId === meta.sourceMemoryId && d.version === meta.version &&
              d.normalizedDigest === meta.normalizedDigest));
          if (!doc || (meta && Object.entries({ sourceMemoryId: doc.sourceMemoryId, version: doc.version,
            normalizedDigest: doc.normalizedDigest, layer: doc.layer }).some(([k, v]) => k in meta && meta[k] !== v))) continue;
          if (seen.has(doc.document)) continue;
          seen.add(doc.document);
          hits.push({ sourceMemoryId: doc.sourceMemoryId, version: doc.version, normalizedDigest: doc.normalizedDigest });
          if (hits.length >= limit) break;
        }
        return hits;
      } catch { return []; }
    },
  };
  return { adapter, reconcile, connect, drain, pending, synced: () => queue.synced.length };
}
