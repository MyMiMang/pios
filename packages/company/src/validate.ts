import { isPermissionsCommandName, type ApprovalAction, type Company, type ModelPick, type ModelRef, type RoleProfile } from "../../contracts/src/index.ts";
import { denyUnless, input } from "./ledger.ts";

export function text(value: unknown, max = 4096): string {
  input(typeof value === "string" && value.trim() && value.length <= max && !value.includes("\0"), "Invalid text");
  return value;
}
export function key(value: unknown): string {
  input(typeof value === "string" && /^[\p{L}\p{N}][\p{L}\p{N}._:/@+-]{0,159}$/u.test(value), "Invalid reference");
  return value;
}
export function list<T>(values: readonly T[], min = 0, max = 256) {
  input(Array.isArray(values) && values.length >= min && values.length <= max, "Invalid list");
  return Array.from(values);
}
export function strings(values: readonly string[], min = 0, validate: (value: string) => string = text) {
  const clean = list(values, min).map(value => validate(value));
  input(new Set(clean).size === clean.length, "Duplicate value");
  return clean;
}
export function shape(obj: unknown, allowed: readonly string[]) {
  input(obj && typeof obj === "object" && !Array.isArray(obj) && Object.getPrototypeOf(obj) === Object.prototype &&
    Object.keys(obj).every(k => allowed.includes(k)), "Malformed or unexpected field");
}
export function modelPool(refs: readonly ModelRef[]): ModelRef[] {
  const distinct = new Set<string>();
  return list(refs, 1).map(ref => {
    shape(ref, ["provider", "model", "thinking", "fast"]);
    const pair = { provider: text(ref.provider, 120), model: text(ref.model, 240) };
    const signature = JSON.stringify(pair);
    input(!distinct.has(signature), "Duplicate model");
    distinct.add(signature);
    return pair;
  });
}
export function allowed(pool: readonly ModelRef[], pick: ModelPick) {
  denyUnless(pool.some(ref => ref.provider === pick.provider && ref.model === pick.model), "Model not allowed");
}
export function model(pool: readonly ModelRef[], pick: ModelPick): ModelPick {
  shape(pick, ["provider", "model", "thinking", "fast"]);
  input(typeof pick.fast === "boolean");
  const value = { provider: text(pick.provider, 120), model: text(pick.model, 240),
    thinking: pick.thinking === null ? null : text(pick.thinking, 80), fast: pick.fast };
  allowed(pool, value);
  return value;
}
export function profile(company: Company, source: RoleProfile): RoleProfile {
  shape(source, ["title", "responsibilities", "persona", "modelRoute", "skillRefs", "toolCaps", "workspaceTemplate", "hireReason"]);
  const template = key(source.workspaceTemplate);
  input(!/[/:]/.test(template), "Template must be an identifier");
  const toolCaps = strings(source.toolCaps, 0, key);
  denyUnless(!toolCaps.some(isPermissionsCommandName), "Owner-only tool");
  return {
    title: text(source.title, 120), responsibilities: strings(source.responsibilities, 1),
    persona: text(source.persona, 16_384), modelRoute: model(company.allowedModels, source.modelRoute),
    skillRefs: strings(source.skillRefs, 0, key), toolCaps,
    workspaceTemplate: template, hireReason: text(source.hireReason),
  };
}
export function record(value: Readonly<Record<string, string>>) {
  input(value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype);
  const keys = Object.keys(value).sort();
  input(keys.length <= 64);
  return Object.fromEntries(keys.map(k => [key(k), text(value[k])]));
}
export function action(value: ApprovalAction): ApprovalAction {
  shape(value, ["summary", "parameters"]);
  return { summary: text(value.summary, 500), parameters: record(value.parameters) };
}
