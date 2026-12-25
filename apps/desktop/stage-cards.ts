import { randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CompanyError, type CompanyStore } from "../../packages/company/src/index.ts";
import type {
  StageCard, StageCardCommand, StageCardPayload, StageChartMetricItem, StageComparisonCell, StageInteractiveControl,
  StageInteractiveOutput, StagePrototypeSpec,
} from "../../packages/contracts/src/index.ts";
import { entry, verifyChain } from "../../packages/platform/src/hard-guard/index.ts";
import type { RunContext, ToolDefinition } from "../../packages/runtime/src/index.ts";

export const STAGE_PRESENT_TOOL_NAME = "pi.stage.present";
export const STAGE_CARD_ID = /^[a-zA-Z0-9._-]{1,64}$/;
const fieldId = /^[a-zA-Z_][a-zA-Z0-9_]{0,31}$/;
const kinds = ["comparison", "chart", "interactive", "prototype"] as const;
const tones = ["neutral", "good", "warn", "bad", "accent"] as const;
const maxBytes = 160 * 1024, persistentLimit = 40, temporaryLimit = 8;
const maxStoredBytes = persistentLimit * (maxBytes + 4096) + 2;

export const STAGE_PRESENT_TOOL_DEFINITION: ToolDefinition = Object.freeze({
  name: STAGE_PRESENT_TOOL_NAME,
  description: "向老板右侧工作台展示方案对比、图表、交互测算或纯离线原型。用同一个 cardId 更新本话题或项目中你自己的卡片。",
  inputSchema: {
    type: "object", required: ["title", "kind", "spec"], additionalProperties: false,
    properties: {
      cardId: { type: "string", pattern: STAGE_CARD_ID.source }, title: { type: "string", minLength: 1, maxLength: 80 },
      subtitle: { type: "string", maxLength: 160 }, kind: { type: "string", enum: kinds }, focus: { type: "boolean", default: true },
      spec: { type: "object", description: "comparison: columns[{key,label,align?,emphasis?}], rows[{id,label,group?,cells:{列键: 文本或{text,note?,tone?,sortValue?}}}], recommendedColumn?, verdict?。chart: chartType(bar/line/donut/metric), categories[], series[{id,label,unit?,tone?,values:[数字或null]}], metrics[{label,value,delta?,tone?,note?}], unit?, orientation?, note?。interactive: summary?, controls[{kind:toggle/segment/slider/number/checklist,id,label,description?,defaultValue?,options?,min?,max?,step?,unit?,items?}], outputs[{id,label,formula?,unit?,precision?,tone?,staticValue?,note?}], submitLabel?。prototype: html, css?, js?, viewport?(auto/mobile/desktop), summary?；仅离线，不允许外链、网络或访问宿主。" },
    },
  },
});

type Data = Readonly<Record<string, unknown>>;
class InvalidCard extends Error {}
function need(ok: unknown, reason: string): asserts ok { if (!ok) throw new InvalidCard(reason); }
const reservedKey = (s: string) => ["proto", "prototype", "constructor"].includes(s.normalize("NFKC").replace(/[-_]/g, "").toLowerCase());
function obj(value: unknown, fields?: string): Data {
  need(value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype, "卡片结构必须是普通对象。");
  const keys = fields?.split(" ");
  need(Object.keys(value).every(key => !reservedKey(key) && (!keys || keys.includes(key))), "卡片含有未允许的字段。");
  return value as Data;
}
function str(v: unknown, max: number, empty = false): string {
  need(typeof v === "string" && v.length <= max && !v.includes("\0"), `卡片文字不得超过 ${max} 字且不能包含空字符。`);
  const text = v.trim();
  need(empty || text.length, "卡片文字不能为空。");
  return text;
}
function textField<K extends string>(d: Data, key: K, limit: number): Partial<Record<K, string>> {
  return d[key] === undefined ? {} : { [key]: str(d[key], limit, true) } as Record<K, string>;
}
function pick<T extends string>(v: unknown, values: readonly T[]): T {
  const found = values.find(item => item === v);
  need(found !== undefined, "卡片有不支持的类型或选项。");
  return found;
}
function optionalPick<K extends string, V extends string>(d: Data, key: K, values: readonly V[]): Partial<Record<K, V>> {
  return d[key] === undefined ? {} : { [key]: pick(d[key], values) } as Record<K, V>;
}
function bool(v: unknown): boolean { need(typeof v === "boolean", "开关值必须为布尔值。"); return v; }
function num(v: unknown): number { need(typeof v === "number" && Number.isFinite(v), "卡片数值必须为有限数字。"); return v; }
function list<T>(v: unknown, min: number, max: number, parse: (x: unknown) => T): T[] {
  need(Array.isArray(v) && v.length >= min && v.length <= max, `卡片列表数量须在 ${min}–${max} 之间。`);
  return Array.from(v, parse);
}
function key(v: unknown, pattern = fieldId): string {
  need(typeof v === "string" && pattern.test(v) && !reservedKey(v), "卡片标识格式不正确。");
  return v;
}
function unique<T>(items: T[], id: (x: T) => string): T[] {
  need(new Set(items.map(id)).size === items.length, "同一张卡片内的标识不能重复。");
  return items;
}

function comparison(v: unknown): Extract<StageCardPayload, { kind: "comparison" }> {
  const d = obj(v, "columns rows recommendedColumn verdict");
  const columns = unique(list(d.columns, 1, 8, value => {
    const col = obj(value, "key label align emphasis");
    return { key: key(col.key, STAGE_CARD_ID), label: str(col.label, 80), ...optionalPick(col, "align", ["left", "center", "right"] as const),
      ...(col.emphasis === undefined ? {} : { emphasis: bool(col.emphasis) }) };
  }), col => col.key);
  const keys = columns.map(col => col.key), recommended = optionalPick(d, "recommendedColumn", keys);
  const rows = unique(list(d.rows, 1, 60, value => {
    const row = obj(value, "id label group cells"), cells = obj(row.cells);
    need(Object.keys(cells).every(k => keys.includes(k)), "对比单元格必须对应已声明的列。");
    function cell(value: unknown): StageComparisonCell | string {
      if (typeof value === "string") return str(value, 500, true);
      const c = obj(value, "text note tone sortValue");
      return { text: str(c.text, 500, true), ...textField(c, "note", 300), ...optionalPick(c, "tone", tones),
        ...(c.sortValue === undefined ? {} : { sortValue: num(c.sortValue) }) };
    }
    return { id: key(row.id, STAGE_CARD_ID), label: str(row.label, 100), ...textField(row, "group", 80),
      cells: Object.fromEntries(Object.entries(cells).map(([k, value]) => [k, cell(value)])) };
  }), row => row.id);
  return { kind: "comparison", spec: { columns, rows, ...recommended, ...textField(d, "verdict", 600) } };
}

function metric(v: unknown): StageChartMetricItem {
  const d = obj(v, "label value delta tone note");
  return { label: str(d.label, 100), value: str(d.value, 100), ...textField(d, "delta", 80), ...textField(d, "note", 300),
    ...optionalPick(d, "tone", tones) };
}
function chart(v: unknown): Extract<StageCardPayload, { kind: "chart" }> {
  const d = obj(v, "chartType categories series metrics unit orientation note");
  const chartType = pick(d.chartType, ["bar", "line", "donut", "metric"] as const);
  const base = { chartType, ...textField(d, "unit", 32), ...textField(d, "note", 300),
    ...optionalPick(d, "orientation", ["vertical", "horizontal"] as const) };
  if (chartType === "metric") {
    need(d.categories === undefined && d.series === undefined, "指标图只接受 metrics，不接受分类或序列。");
    return { kind: "chart", spec: { ...base, metrics: list(d.metrics, 1, 12, metric) } };
  }
  const categories = list(d.categories, 1, 24, value => str(value, 100));
  const series = unique(list(d.series, 1, 6, value => {
    const s = obj(value, "id label unit tone values"), n = categories.length;
    return { id: key(s.id, STAGE_CARD_ID), label: str(s.label, 100), ...textField(s, "unit", 32), ...optionalPick(s, "tone", tones),
      values: list(s.values, n, n, point => point === null ? null : num(point)) };
  }), s => s.id);
  const metrics = d.metrics === undefined ? {} : { metrics: list(d.metrics, 0, 4, metric) };
  return { kind: "chart", spec: { ...base, categories, series, ...metrics } };
}

function control(v: unknown): StageInteractiveControl {
  const kind = pick(obj(v).kind, ["toggle", "segment", "slider", "number", "checklist"] as const);
  const fields = { toggle: "defaultValue", segment: "options defaultValue", slider: "min max step unit defaultValue",
    number: "min max step unit defaultValue", checklist: "items" };
  const d = obj(v, "kind id label description " + fields[kind]);
  const base = { id: key(d.id), label: str(d.label, 100), ...textField(d, "description", 300) };
  if (kind === "toggle") return { ...base, kind, defaultValue: bool(d.defaultValue) };
  if (kind === "segment") {
    const options = unique(list(d.options, 2, 6, v => {
      const x = obj(v, "value label");
      return { value: str(x.value, 64), label: str(x.label, 100) };
    }), item => item.value);
    return { ...base, kind, options, defaultValue: pick(d.defaultValue, options.map(o => o.value)) };
  }
  if (kind === "checklist") return { ...base, kind, items: unique(list(d.items, 1, 20, v => {
    const x = obj(v, "id label note checked");
    return { id: key(x.id), label: str(x.label, 100), ...textField(x, "note", 300),
      ...(x.checked === undefined ? {} : { checked: bool(x.checked) }) };
  }), item => item.id) };
  const defaultValue = num(d.defaultValue), min = d.min === undefined ? undefined : num(d.min),
    max = d.max === undefined ? undefined : num(d.max), step = d.step === undefined ? undefined : num(d.step);
  need((min === undefined || defaultValue >= min) && (max === undefined || defaultValue <= max) &&
    (min === undefined || max === undefined || min <= max) && (step === undefined || step > 0), "数值控件的范围、步长或默认值不正确。");
  const numeric = { ...base, defaultValue, ...textField(d, "unit", 32), ...(step === undefined ? {} : { step }) };
  if (kind === "slider") {
    need(min !== undefined && max !== undefined && min < max, "滑条的最小值必须小于最大值。");
    return { ...numeric, kind, min, max };
  }
  return { ...numeric, kind, ...(min === undefined ? {} : { min }), ...(max === undefined ? {} : { max }) };
}

// Validate a small arithmetic grammar, not JavaScript. Property access, unknown names and calls are not expressions.
function formula(v: unknown, ids: ReadonlySet<string>): string {
  const source = str(v, 240);
  const reason = "计算公式只能使用控件标识、数字、四则运算和 min/max/round/floor/ceil/abs。";
  const tokens = source.match(/(?:\d+(?:\.\d*)?|\.\d+)|[a-zA-Z_][a-zA-Z0-9_]*|[^\s]/g) ?? [];
  const functions = new Set(["min", "max", "round", "floor", "ceil", "abs"]);
  let i = 0;
  const peek = () => tokens[i];
  const accept = (token: string) => peek() === token && (++i > 0);
  function atom(): void {
    if (accept("+") || accept("-")) return atom();
    if (accept("(")) { expression(); need(accept(")"), reason); return; }
    const token = tokens[i++];
    need(token, reason);
    if (/^\d|^\.\d/.test(token)) return;
    if (!accept("(")) { need(ids.has(token), reason); return; }
    need(functions.has(token), reason);
    expression();
    while (accept(",")) { need(token === "min" || token === "max", reason); expression(); }
    need(accept(")"), reason);
  }
  function expression(): void {
    atom();
    while (["+", "-", "*", "/", "%"].some(accept)) atom();
  }
  expression();
  need(i === tokens.length, reason);
  return source;
}
function interactive(v: unknown): Extract<StageCardPayload, { kind: "interactive" }> {
  const d = obj(v, "summary controls outputs submitLabel");
  const controls = unique(list(d.controls, 1, 16, control), c => c.id);
  const ids = new Set(controls.map(c => c.id));
  const outputs = d.outputs === undefined ? {} : { outputs: unique(list(d.outputs, 0, 8, (value): StageInteractiveOutput => {
    const x = obj(value, "id label formula unit precision tone staticValue note");
    const precision = x.precision === undefined ? undefined : num(x.precision);
    need(precision === undefined || (Number.isInteger(precision) && precision >= 0 && precision <= 10), "输出精度应为 0–10 的整数。");
    return { id: key(x.id), label: str(x.label, 100), ...textField(x, "unit", 32), ...textField(x, "staticValue", 120),
      ...textField(x, "note", 300), ...optionalPick(x, "tone", tones), ...(precision === undefined ? {} : { precision }),
      ...(x.formula === undefined ? {} : { formula: formula(x.formula, ids) }) };
  }), x => x.id) };
  return { kind: "interactive", spec: { controls, ...outputs, ...textField(d, "summary", 600), ...textField(d, "submitLabel", 48) } };
}

function offline(spec: StagePrototypeSpec) {
  const source = [spec.html, spec.css ?? "", spec.js ?? ""].join("\n");
  const checked = source.normalize("NFKC").replace(/&#(?:x([\da-f]+)|(\d+));?/gi, (_m, hex?: string, dec?: string) => {
    const n = hex ? parseInt(hex, 16) : Number(dec);
    return n > 0 && n < 128 ? String.fromCharCode(n) : " ";
  }).replace(/&(colon|tab|newline|sol|bsol);/gi, (_m, name: string) =>
    ({ colon: ":", tab: "\t", newline: "\n", sol: "/", bsol: "\\" })[name.toLowerCase()] ?? " ");
  const reason = "原型必须为纯离线 HTML/CSS/JS：请去掉外链、网络请求、导航或访问宿主和浏览器存储的代码。";
  need(!/<\s*(?:iframe|object|embed|applet|base|form|portal|fencedframe)\b|<\s*meta\b[^>]*\bhttp-equiv\s*=/i.test(checked), reason);
  need(!/(?:javascript|vbscript)\s*:|data\s*:\s*text\/html|@\s*import\b/i.test(checked), reason);
  for (const match of checked.matchAll(/\b(?:src|href|action|poster|formaction|ping|background|xlink:href)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))|\burl\s*\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))/gi)) {
    const url = match.slice(1).find(s => s !== undefined)?.trim() ?? "";
    // Fragment links and inline images only; no relative loads from the ticket server either.
    need(!url || /^#[a-z0-9_.:-]*$/i.test(url) || /^data:image\/(?:png|jpeg|gif|webp|avif);base64,[a-z\d+/=\s]+$/i.test(url), reason);
  }
  need(!/\b(?:srcset|imagesrcset)\s*=|\b(?:fetch|XMLHttpRequest|WebSocket|EventSource|sendBeacon|importScripts|__TAURI__|__TAURI_INTERNALS__|localStorage|sessionStorage|indexedDB)\b/i.test(checked) &&
    !/\b(?:window\s*\.\s*open|document\s*\.\s*(?:cookie|domain)|(?:parent|top)\s*\.\s*location)\b/i.test(checked), reason);
}
function prototype(v: unknown): Extract<StageCardPayload, { kind: "prototype" }> {
  const d = obj(v, "html css js viewport summary");
  function source(v: unknown, max: number, required: boolean): string {
    need(typeof v === "string" && v.length <= max && Buffer.byteLength(v) <= max && !v.includes("\0") && (!required || v.trim()),
      `原型源码须为有效文本且不超过 ${max / 1024} KiB。`);
    return v;
  }
  const spec: StagePrototypeSpec = { html: source(d.html, 96 * 1024, true),
    ...(d.css === undefined ? {} : { css: source(d.css, 32 * 1024, false) }),
    ...(d.js === undefined ? {} : { js: source(d.js, 32 * 1024, false) }),
    viewport: pick(d.viewport ?? "auto", ["auto", "mobile", "desktop"]), ...textField(d, "summary", 500) };
  offline(spec);
  return { kind: "prototype", spec };
}

function draft(value: unknown) {
  const d = obj(value, "cardId title subtitle kind spec focus");
  need(Buffer.byteLength(JSON.stringify(d)) <= maxBytes, "卡片总载荷不能超过 160 KiB。");
  const kind = pick(d.kind, kinds);
  const payload = { comparison, chart, interactive, prototype }[kind](d.spec);
  return { id: d.cardId === undefined ? `card-${randomUUID()}` : key(d.cardId, STAGE_CARD_ID),
    title: str(d.title, 80), ...textField(d, "subtitle", 160), focus: d.focus === undefined ? true : bool(d.focus), payload };
}

function stamp(v: unknown, min = 0): number {
  const n = num(v);
  need(Number.isSafeInteger(n) && n >= min, "卡片版本或时间无效。");
  return n;
}
function stored(v: unknown): StageCard {
  const d = obj(v, "id title subtitle kind spec focus segmentId missionId messageId roleId roleTitle revision createdAt updatedAt");
  const { id, title, subtitle, focus, payload } = draft({ cardId: d.id, title: d.title, subtitle: d.subtitle,
    kind: d.kind, spec: d.spec, focus: d.focus });
  need(d.id === id, "卡片缺少标识。");
  const ref = <T extends string>(value: unknown) => value === null ? null : key(value, STAGE_CARD_ID) as T;
  return { ...payload, id, title, ...(subtitle === undefined ? {} : { subtitle }), focus,
    segmentId: ref<NonNullable<StageCard["segmentId"]>>(d.segmentId), missionId: ref<NonNullable<StageCard["missionId"]>>(d.missionId),
    messageId: ref<NonNullable<StageCard["messageId"]>>(d.messageId), roleId: key(d.roleId, STAGE_CARD_ID) as StageCard["roleId"],
    roleTitle: str(d.roleTitle, 160), revision: stamp(d.revision, 1), createdAt: stamp(d.createdAt), updatedAt: stamp(d.updatedAt) };
}

type StageMeta = Readonly<{ runId: RunContext["runId"]; attempt: number }>;
export function createStageCards(writerRoot: string, store: CompanyStore, onCard: (card: StageCard, meta: StageMeta) => void,
  onRemoved: (cardId: string) => void) {
  const dir = join(writerRoot, "run"), file = join(dir, "stage-cards.json");
  let persistent: Map<string, StageCard> | undefined;
  const temporary = new Map<string, StageCard>();

  function load(): Map<string, StageCard> {
    if (persistent) return persistent;
    verifyChain(file);
    const st = entry(file);
    if (!st) return persistent = new Map();
    if (!st.isFile() || st.size > maxStoredBytes || st.nlink !== 1) throw new Error("Invalid stage storage");
    const fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const stat = fstatSync(fd);
      if (stat.dev !== st.dev || stat.ino !== st.ino || stat.size > maxStoredBytes) throw new Error("Stage storage changed");
      const data: unknown = JSON.parse(readFileSync(fd, "utf8"));
      const cards = unique(list(data, 0, persistentLimit, stored), c => c.id);
      return persistent = new Map(cards.map(card => [card.id, card]));
    } finally { closeSync(fd); }
  }
  function save(cards: Map<string, StageCard>): void {
    const json = JSON.stringify([...cards.values()]);
    if (Buffer.byteLength(json) > maxStoredBytes) throw new Error("Stage storage exceeds capacity");
    verifyChain(file);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    verifyChain(dir);
    const temp = join(dir, `.stage-cards-${randomUUID()}.tmp`);
    const fd = openSync(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o600);
    try {
      try { writeFileSync(fd, json); } finally { closeSync(fd); }
      verifyChain(file);
      renameSync(temp, file);
    } catch (error) {
      try { unlinkSync(temp); } catch { /* preserve original error */ }
      throw error;
    }
    persistent = cards;
  }
  function recent(cards: Iterable<StageCard>) {
    return [...cards].reverse().sort((a, b) => b.updatedAt - a.updatedAt);
  }
  function present(ctx: RunContext, value: unknown) {
    try {
      const { id, title, focus, subtitle, payload } = draft(value);
      ctx.abortSignal.throwIfAborted();
      const run = store.getRun(ctx.runId);
      need(run.state === "running" && run.execSessionId === ctx.execSessionId && run.attempt === ctx.attempt &&
        run.roleId === ctx.roleId && run.roleVersionId === ctx.roleVersionId && run.missionId === ctx.missionId,
      "卡片只能从当前有效轮次推送。");
      const role = store.getRoleVersion(run.roleVersionId);
      const message = run.target.kind === "chat" ? store.getMessage(run.target.messageId) :
        run.missionId ? store.getMessage(store.getMission(run.missionId).sourceMessageId) : null;
      const ephemeral = message?.ephemeral === true, saved = load(), rows = ephemeral ? temporary : saved;
      const old = rows.get(id);
      need(!(ephemeral ? saved.has(id) : temporary.has(id)) && (!old || (old.roleId === run.roleId &&
        old.segmentId === (message?.segmentId ?? null) && old.missionId === run.missionId &&
        (!ephemeral || old.messageId === message?.id))), "该卡片标识已在其他范围使用，请换一个 cardId。");
      const now = Date.now();
      const card: StageCard = { ...payload, id, title, ...(subtitle === undefined ? {} : { subtitle }), focus,
        segmentId: message?.segmentId ?? null, messageId: message?.id ?? null, missionId: run.missionId,
        roleId: role.roleId, roleTitle: role.title, revision: (old?.revision ?? 0) + 1,
        createdAt: old?.createdAt ?? now, updatedAt: Math.max(old?.updatedAt ?? 0, now), ...(ephemeral ? { ephemeral: true } : {}) };
      const next = new Map(rows);
      next.delete(id); next.set(id, card);
      const evicted = recent(next.values()).slice(ephemeral ? temporaryLimit : persistentLimit);
      for (const item of evicted) next.delete(item.id);
      if (ephemeral) {
        temporary.clear();
        for (const item of next) temporary.set(...item);
      } else save(next);
      if (old) onRemoved(id);
      for (const item of evicted) onRemoved(item.id);
      onCard(card, { runId: run.id, attempt: run.attempt });
      return { ok: true as const, cardId: id, revision: card.revision, kind: card.kind, title: card.title, updatedAt: card.updatedAt };
    } catch (error) {
      return error instanceof InvalidCard
        ? { ok: false as const, code: "bad_request" as const, reason: error.message }
        : { ok: false as const, code: "unavailable" as const, reason: "暂时无法保存工作台卡片。" };
    }
  }
  function listCards(filter: Omit<Extract<StageCardCommand, { kind: "stage.cards.list" }>, "kind"> = {}) {
    const limit = filter.limit ?? persistentLimit;
    if (!Number.isSafeInteger(limit) || limit < 1) throw new CompanyError("bad_request", "Invalid stage card limit");
    return recent(load().values()).filter(c => (filter.segmentId === undefined || c.segmentId === filter.segmentId) &&
      (filter.missionId === undefined || c.missionId === filter.missionId)).slice(0, Math.min(limit, persistentLimit));
  }
  function get(cardId: string): StageCard {
    const card = temporary.get(cardId) ?? load().get(cardId);
    if (!card) throw new CompanyError("not_found", "Stage card not found");
    return card;
  }
  function remove(cardId: string) {
    let removed = temporary.delete(cardId);
    if (!removed && load().has(cardId)) { const next = new Map(load()); next.delete(cardId); save(next); removed = true; }
    if (removed) onRemoved(cardId);
    return { removed, cardId };
  }
  return Object.freeze({ present, list: listCards, get, remove });
}
export type StageCardsService = ReturnType<typeof createStageCards>;
