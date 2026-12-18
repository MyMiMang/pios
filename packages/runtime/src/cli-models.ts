import type { CliChannelKind, ModelDefinition } from "../../contracts/src/index.ts";
import { channelDefinition } from "./catalog.ts";
import { discoveredId, inferImageInput, modelMetadata } from "./discovery.ts";
import { ensure, isObj, type Obj } from "./guard.ts";

const objects = (data: unknown) => Array.isArray(data) ? data.filter(isObj) : [];
const order = ["low", "medium", "high", "xhigh", "max"];

function definition(kind: CliChannelKind, id: string, row: Obj, family?: ModelDefinition["family"]): ModelDefinition {
  const platform = process.platform;
  ensure(platform === "darwin" || platform === "linux" || platform === "win32", "unsupported_platform", "unsupported_platform");
  const details = modelMetadata(row);
  // Explicit capability denial wins over all advertised effort menus, including stale aliases.
  const advertised = row.supportsEffort === false ? [] : details.exactThinkingLevels ?? [];
  const levels = family ? order.filter(level => Object.hasOwn(family.variants, level))
    : advertised.filter(s => kind === "codex" || (s !== "ultra" && s !== "persistent"));
  const inferredImage = inferImageInput(id);
  const supportsImageInput = details.supportsImageInput !== undefined
    ? details.supportsImageInput
    : (kind === "antigravity" || kind === "claude-code")
      ? inferredImage !== false
      : inferredImage === true;
  return { id, platform, ...(family ? { family } : {}), capabilities: {
    supportsTools: row.supportsTools !== false, supportsStreaming: true, supportsAbort: true,
    nativeExecution: true, requiresIsolatedHome: true, history: "unknown", exactThinkingLevels: levels,
    supportsFast: kind === "codex" && details.supportsFast === true, supportsImageInput,
  } };
}

function catalog(kind: CliChannelKind, candidates: Iterable<ModelDefinition>) {
  const models = [...candidates].sort((a, b) => a.id === b.id ? 0 : a.id < b.id ? -1 : 1);
  ensure(models.length <= 1024, "catalog_too_large", "probe_failed");
  return channelDefinition({ id: kind, kind, models }).models;
}

export function cliModels(kind: "codex" | "claude-code" | "opencode", rows: readonly unknown[]) {
  const selected = new Map<string, ModelDefinition>();
  for (const row of rows) {
    const item = typeof row === "string" ? { id: row } : row;
    if (!isObj(item) || item.hidden === true) continue;
    const id = discoveredId(item.id ?? item.value ?? item.modelId ?? item.model);
    if (!id || selected.has(id)) continue;
    const levels = item.exactThinkingLevels ?? item.supportedEffortLevels ?? item.supported_effort_levels;
    selected.set(id, definition(kind, id, { ...item, exactThinkingLevels: levels }));
  }
  return catalog(kind, selected.values());
}

/** Resolve actual TSV members only. A lone name suffix is not evidence of a family. */
export function googleModels(tsv: string) {
  const entries = new Set<string>();
  const groups = new Map<string, { variants: Map<string, string>; labelled: boolean }>();
  for (const line of tsv.split(/\r?\n/)) {
    const [raw, ...labels] = line.trim().split("\t");
    const id = discoveredId(raw);
    if (!id || /^(?:id|model|model_id|modelid)$/i.test(id)) continue;
    entries.add(id);
    const match = /^(.+?)[-_:](low|medium|high|xhigh|max)$/i.exec(id);
    if (!match || !discoveredId(match[1])) continue;
    const base = match[1]!, level = match[2]!.toLowerCase();
    const family = groups.get(base) ?? { variants: new Map<string, string>(), labelled: false };
    const seen = family.variants.get(level);
    ensure(!seen || seen === id, "ambiguous_variant", "probe_failed");
    family.variants.set(level, id);
    family.labelled ||= labels.some(label => new RegExp("(?:^|[ (])" + level + "\\)?$", "i").test(label.trim()));
    groups.set(base, family);
  }
  const models: ModelDefinition[] = [];
  const consumed = new Set<string>();
  for (const [id, group] of groups) {
    if (group.variants.size < 2 && !entries.has(id) && !group.labelled) continue;
    const variants = Object.fromEntries(group.variants);
    models.push(definition("antigravity", id, {}, { base: entries.has(id) ? id : null, variants }));
    consumed.add(id);
    for (const value of group.variants.values()) consumed.add(value);
  }
  for (const id of entries) if (!consumed.has(id)) models.push(definition("antigravity", id, {}));
  return catalog("antigravity", models);
}

function options(group?: Obj): Obj[] {
  return objects(group?.options).flatMap(o => o.value !== undefined ? [o] : objects(o.options));
}
export function openCodeModels(created: Obj) {
  const config = objects(created.configOptions);
  const picker = config.find(o => o.category === "model" || o.id === "model");
  const effort = config.find(o => o.category === "thought_level" || o.id === "effort" || o.id === "thought_level");
  const selected = isObj(created.models) ? created.models : {};
  const active = picker?.currentValue ?? selected.currentModelId;
  const choices = options(picker);
  const rows = choices.length ? choices : objects(selected.availableModels);
  return cliModels("opencode", rows.map(item => {
    const id = item.value ?? item.modelId ?? item.id;
    const match = item.thoughtLevels ?? item.exactThinkingLevels;
    // ACP thought_level describes the current model. Never attribute a sibling's menu to another model.
    const levels = match ?? (id === active || rows.length === 1 ? options(effort).map(o => o.value) : []);
    return { ...item, id, exactThinkingLevels: levels };
  }));
}
