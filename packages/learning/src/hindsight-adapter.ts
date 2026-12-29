import { createHash, randomUUID } from "node:crypto";
import { PRODUCT_MANIFEST as product, normalizeMemoryText, type DepartmentMemoryView, type MemoryView, type RecallHit } from "../../contracts/src/index.ts";
import { departmentSemanticNamespace, semanticNamespace, type SemanticAdapter, type SemanticCandidate,
  type SemanticObservation, type SemanticReflection } from "./semantic.ts";

export type BankRequest = (path: string, method: "GET" | "PUT" | "POST" | "DELETE", body: unknown,
  signal: AbortSignal, beforePost?: () => void) => Promise<unknown>;
type IndexEntry = MemoryView | DepartmentMemoryView;
type Doc = Omit<RecallHit, "layer"> & { layer: SemanticObservation["layer"]; bank: string; document: string };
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
  /^(company|private|published|department)-[a-f0-9]{64}$/.test(s.slice(product.productId.length + 1));
const departmentBank = (bank: string) => bank.startsWith(product.productId + "-department-");
export const departmentDocumentVersion = (entry: DepartmentMemoryView): Doc["version"] => `dept-${entry.updatedAt}` as Doc["version"];

function describe(instance: string, item: IndexEntry): Doc {
  const { scope, content, id } = item;
  const bank = scope.layer === "department" ? departmentSemanticNamespace(instance, scope.companyId, scope.departmentId) :
    semanticNamespace(instance, { companyId: scope.companyId, query: "", limit: 1, layers: [scope.layer],
      scope: scope.layer === "private" ? { departmentId: scope.departmentId, missionId: scope.missionId } : null }, scope.layer);
  const version = "version" in item ? item.version : departmentDocumentVersion(item);
  const normalizedDigest = sha(normalizeMemoryText(content));
  return { sourceMemoryId: id, version, layer: scope.layer, normalizedDigest, bank,
    document: sha(JSON.stringify([bank, id, version, normalizedDigest, "rev" in item ? item.rev : item.title])) };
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
export function hindsightIndex(instance: string, signature: string, storage: Storage, entries: () => readonly IndexEntry[],
  changed: () => void, activeDepartments?: () => ReadonlySet<string>) {
  let queue = restore(storage.read());
  let request: BankRequest | undefined;
  const pending = () => queue.drop.length + new Set([...queue.retain, ...queue.remove, ...queue.flights].map(d => d.document)).size;
  type Rows = readonly Readonly<Record<string, unknown>>[];
  type Page = { controller: AbortController; ready: Promise<Rows>; expires: number; readers: number };
  const pages = new Map<string, Page>();
  let generation = 0;
  function invalidate() {
    generation++;
    for (const page of pages.values()) page.controller.abort();
    pages.clear();
  }
  function commit(next: Queue) {
    invalidate();
    storage.write(next);
    queue = next;
    changed();
  }
  function reconcile(rebuild = false) {
    const live = entries().map(item => describe(instance, item));
    const keep = new Set(live.map(d => d.document));
    const known = [...queue.synced, ...queue.retain];
    const active = activeDepartments?.();
    const archived = new Set(active ? [...Object.keys(queue.banks), ...known.map(d => d.bank),
      ...queue.flights.map(d => d.bank), ...queue.remove.map(d => d.bank)].filter(b => departmentBank(b) && !active.has(b)) : []);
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
    const banks = Object.fromEntries(Object.entries(queue.banks).filter(([b]) => !archived.has(b)));
    const next = { ...queue, banks, synced, remove: remove.filter(d => !archived.has(d.bank)),
      drop: [...new Set([...queue.drop, ...archived])], retain: live.filter(d => !done.has(d.document)) };
    if (JSON.stringify(next) !== JSON.stringify(queue)) commit(next);
  }
  function connect(client?: BankRequest) { invalidate(); request = client; }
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
      if (method === "DELETE") invalidate();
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
  const currentBank = (bank: string) => validBank(bank) && queue.banks[bank] === signature && !queue.drop.includes(bank);
  const cleanBank = (bank: string) => currentBank(bank) && queue.synced.some(d => d.bank === bank) &&
    ![queue.remove, queue.retain, queue.flights].some(list => list.some(d => d.bank === bank));
  const recallBody = (query: string, limit: number) => ({ query, types: ["world", "experience", "observation"],
    prefer_observations: true, budget: "low", max_tokens: Math.min(4096, limit * 160) });

  function relevant(row: unknown): row is Record<string, unknown> {
    if (!object(row)) return false;
    const scores = row.scores;
    return !object(scores) || typeof scores.final !== "number" || !(scores.final < 0.15) ||
      (typeof scores.text === "number" && scores.text >= 0.2) ||
      (typeof scores.semantic === "number" && scores.semantic >= 0.2);
  }
  // Share transport, not deadlines. A cancelled reader cannot interrupt a still-live sibling.
  async function recallRows(bank: string, query: string, limit: number, signal: AbortSignal): Promise<Rows> {
    const call = request, key = bank + "\0" + normalizeMemoryText(query);
    if (!call || signal.aborted || !currentBank(bank)) return [];
    let page = pages.get(key);
    if (!page || page.expires <= Date.now()) {
      pages.delete(key);
      if (pages.size >= 16) {
        const oldest = pages.keys().next().value!;
        pages.get(oldest)!.controller.abort();
        pages.delete(oldest);
      }
      const controller = new AbortController();
      const fresh: Page = { controller, ready: Promise.resolve([]), readers: 0, expires: Infinity };
      pages.set(key, fresh);
      fresh.ready = (async (): Promise<Rows> => {
        try {
          const result = await call(bankPath(bank) + "/memories/recall", "POST",
            recallBody(query, Math.max(limit, 12)), controller.signal);
          if (controller.signal.aborted || !object(result) || result.success === false || !Array.isArray(result.results)) return [];
          const rows = (result.results as unknown[]).filter(relevant).map(row => Object.freeze({
            type: row.type, document_id: row.document_id, text: row.type === "observation" ? row.text : undefined,
            metadata: object(row.metadata) ? Object.freeze({ ...row.metadata }) : null,
          }));
          fresh.expires = Date.now() + 3000;
          const timer = setTimeout(() => { if (pages.get(key) === fresh) pages.delete(key); }, 3000);
          timer.unref();
          controller.signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
          return Object.freeze(rows);
        } catch { return []; }
        finally { if (fresh.expires === Infinity && pages.get(key) === fresh) pages.delete(key); }
      })();
      page = fresh;
    }
    const selected = page;
    selected.readers++;
    const ended = Promise.withResolvers<Rows>();
    const cancel = () => ended.resolve([]);
    const stop = AbortSignal.any([signal, selected.controller.signal]);
    stop.addEventListener("abort", cancel, { once: true });
    try {
      const rows = stop.aborted ? [] : await Promise.race([selected.ready, ended.promise]);
      return stop.aborted ? [] : rows;
    } finally {
      stop.removeEventListener("abort", cancel);
      if (--selected.readers === 0 && selected.expires === Infinity && pages.get(key) === selected) {
        pages.delete(key);
        selected.controller.abort();
      }
    }
  }

  async function derived(bank: string, route: string, body: unknown, signal: AbortSignal,
    hasModel = () => true): Promise<{ value: unknown; docs: readonly Doc[] } | null> {
    const call = request, docs = queue.synced.filter(d => d.bank === bank);
    const live = () => !signal.aborted && call === request && hasModel() && cleanBank(bank) &&
      docs.length === queue.synced.filter(d => d.bank === bank).length && docs.every(d => queue.synced.includes(d));
    if (!call || !live()) return null;
    try {
      const value = await call(bankPath(bank) + route, "POST", body, signal, () => {
        if (!live()) throw Error("cancelled");
      });
      return live() && !(object(value) && value.success === false) ? { value, docs } : null;
    } catch { return null; }
  }
  const consolidated = new Map<string, number>();
  async function consolidate(signal: AbortSignal, hasModel: () => boolean) {
    const banks = Object.keys(queue.banks).filter(bank => cleanBank(bank) && Date.now() - (consolidated.get(bank) ?? 0) >= 300_000);
    let count = 0;
    for (const bank of [...consolidated.keys()]) if (!Object.hasOwn(queue.banks, bank)) consolidated.delete(bank);
    const worker = async () => {
      while (banks.length && !signal.aborted && hasModel()) {
        const bank = banks.shift()!;
        if (!cleanBank(bank) || Date.now() - (consolidated.get(bank) ?? 0) < 300_000) continue;
        consolidated.set(bank, Date.now());
        if (await derived(bank, "/consolidate", undefined, signal, hasModel)) count++;
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, banks.length) }, worker));
    return count;
  }
  const adapter = {
    async recall({ namespace, query, limit, signal }) {
      const epoch = generation;
      try {
        const rows = await recallRows(namespace, query, limit, signal);
        if (signal.aborted || generation !== epoch || !currentBank(namespace)) return [];
        const hits: SemanticCandidate[] = [];
        const seen = new Set<string>();
        // Retained facts can repeat one document. Filter stale or foreign rows before counting distinct hits.
        for (const row of rows) {
          if (row.type === "observation") continue;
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
    async recallObservations({ namespaces, query, limit, signal }) {
      const max = Math.min(3, limit);
      if (!(max > 0)) return [];
      const byDepartment = new Map(entries().flatMap(item => item.scope.layer === "department" ?
        [[departmentSemanticNamespace(instance, item.scope.companyId, item.scope.departmentId), item.scope.departmentId] as const] : []));
      const epoch = generation;
      const notesByBank = await Promise.all([...new Set(namespaces)].slice(0, 4).map(async bank => {
        if (!cleanBank(bank)) return [];
        const rows = await recallRows(bank, query, limit, signal);
        if (signal.aborted || epoch !== generation || !cleanBank(bank)) return [];
        const layer = queue.synced.find(d => d.bank === bank)!.layer, departmentId = byDepartment.get(bank);
        if (layer === "department" && !departmentId) return [];
        const notes: SemanticObservation[] = [];
        for (const row of rows) {
          if (row.type !== "observation" || typeof row.text !== "string" ||
              !row.text.trim() || row.text.length > 260) continue;
          notes.push({ layer, text: row.text.trim(), ...(departmentId ? { departmentId } : {}) });
          if (notes.length === max) break;
        }
        return notes;
      }));
      return signal.aborted || epoch !== generation ? [] : notesByBank.flat().slice(0, max);
    },
    async reflect({ namespaces, query, budget, maxTokens, signal }): Promise<SemanticReflection | null> {
      const pages = await Promise.all([...new Set(namespaces)].slice(0, 3).map(async bank => {
        const result = await derived(bank, "/reflect", { query, budget: budget ?? "low",
          max_tokens: Math.min(2048, maxTokens ?? 1024), include: { facts: {} } }, signal);
        if (!result || !object(result.value) || typeof result.value.text !== "string" ||
            !result.value.text.trim() || result.value.text.length > 4096) return null;
        const basedOn = result.value.based_on;
        const facts = Array.isArray(basedOn) ? basedOn.length : object(basedOn) ? Object.values(basedOn)
          .reduce<number>((total, items) => total + (Array.isArray(items) ? items.length : 0), 0) : 0;
        return { text: result.value.text.trim(), basedOnCount: Math.min(facts || result.docs.length, result.docs.length) };
      }));
      return pages.find(page => page !== null) ?? null;
    },
  } satisfies SemanticAdapter;
  return { adapter, reconcile, connect, drain, consolidate, pending, synced: () => queue.synced.length };
}
