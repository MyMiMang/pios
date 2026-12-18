import type {
  PiSkillCatalog, PiSkillDiagnostic, PiSkillView, SkillImportInput, SkillSummary,
} from "@pios/contracts";
import { ConsoleApiError } from "./ipc-errors.ts";
import { isValidSkillId } from "./tools-admin-format.ts";

export const MAX_SKILL_IMPORT_BYTES = 32_768;
const MAX_SKILL_DESC_LEN = 1024;
const CONTROL_CHARS_RE = /[\p{Cc}\p{Cf}\u202a-\u202e\u2066-\u2069]/gu;
const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n([\s\S]*))?$/;

export interface SkillFrontmatterPreview {
  readonly hasFrontmatter: boolean;
  readonly name: string | null;
  readonly description: string | null;
  readonly disableModelInvocation: boolean;
  readonly body: string;
}

export interface UnifiedSkillItem {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly source: "registry" | "directory";
  readonly disableModelInvocation: boolean;
  readonly version: number | null;
  readonly totalVersions: number | null;
  readonly location: string | null;
  readonly summary: SkillSummary | null;
}

export function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

function cleanDescription(raw: string): string {
  return raw.replace(CONTROL_CHARS_RE, "").replace(/\s+/g, " ").trim();
}

function unquoteYamlScalar(raw: string): string {
  const s = raw.trim();
  if (s.startsWith("\"") && s.endsWith("\"") && s.length >= 2) {
    try {
      const parsed: unknown = JSON.parse(s);
      if (typeof parsed === "string") return parsed;
    } catch {
      return s.slice(1, -1);
    }
  }
  if (s.startsWith("'") && s.endsWith("'") && s.length >= 2) {
    return s.slice(1, -1).replace(/''/g, "'");
  }
  return s;
}

export function parseSkillFrontmatterPreview(source: string): SkillFrontmatterPreview {
  const trimmed = source.trim();
  const match = FRONTMATTER_RE.exec(trimmed);
  if (!match) {
    return {
      hasFrontmatter: false,
      name: null,
      description: null,
      disableModelInvocation: false,
      body: trimmed,
    };
  }
  const fmLines = (match[1] ?? "").split(/\r?\n/);
  const body = (match[2] ?? "").trim();
  let name: string | null = null;
  let description: string | null = null;
  let disableModelInvocation = false;

  for (let i = 0; i < fmLines.length; i += 1) {
    const line = fmLines[i]!;
    const kv = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (!kv) continue;
    const key = kv[1]!.trim();
    const rest = kv[2]!.trim();
    if (key === "name") {
      const val = unquoteYamlScalar(rest).trim();
      name = val || null;
    } else if (key === "description") {
      if (rest === ">" || rest === "|" || rest === ">-" || rest === "|-") {
        const parts: string[] = [];
        while (i + 1 < fmLines.length && /^\s+\S/.test(fmLines[i + 1]!)) {
          i += 1;
          parts.push(fmLines[i]!.trim());
        }
        const joined = cleanDescription(parts.join(" "));
        description = joined || null;
      } else {
        const val = cleanDescription(unquoteYamlScalar(rest));
        description = val || null;
      }
    } else if (key === "disable-model-invocation") {
      disableModelInvocation = rest.toLowerCase() === "true";
    }
  }

  return { hasFrontmatter: true, name, description, disableModelInvocation, body };
}

export function deriveSkillDescription(content: string): string {
  for (const line of content.split(/\r?\n/)) {
    const cleaned = cleanDescription(line.replace(/^#+\s*/, ""));
    if (cleaned) return cleaned.slice(0, 160);
  }
  return "";
}

export async function readLocalSkillMarkdownFile(
  file: File,
): Promise<{ readonly ok: true; readonly text: string; readonly fileName: string } | { readonly ok: false; readonly error: string }> {
  if (file.size > MAX_SKILL_IMPORT_BYTES) {
    return { ok: false, error: "技能文件不能超过 32 KB，请精简后再导入。" };
  }
  const lower = file.name.toLowerCase();
  const allowedExt = lower.endsWith(".md") || lower.endsWith(".markdown") || lower.endsWith(".txt");
  const allowedMime = !file.type || file.type.startsWith("text/");
  if (!allowedExt && !allowedMime) {
    return { ok: false, error: "仅支持选择 .md、.markdown 或 .txt 格式的纯文本技能文件。" };
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.byteLength > MAX_SKILL_IMPORT_BYTES) {
    return { ok: false, error: "技能文件不能超过 32 KB，请精简后再导入。" };
  }
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    if (!text.trim()) {
      return { ok: false, error: "所选文件内容为空，请先写入技能正文后再导入。" };
    }
    return { ok: true, text, fileName: file.name };
  } catch {
    return { ok: false, error: "文件不是有效的 UTF-8 文本，请用纯文本 Markdown 格式保存后再试。" };
  }
}

export function mergeSkillCatalogEntries(
  skills: readonly SkillSummary[],
  catalog: PiSkillCatalog | null,
): readonly UnifiedSkillItem[] {
  const byRef = new Map<string, SkillSummary>();
  const byId = new Map<string, SkillSummary>();
  for (const sk of skills) {
    byRef.set(sk.ref, sk);
    byId.set(sk.id, sk);
  }
  const consumedIds = new Set<string>();
  const seenNames = new Set<string>();
  const merged: UnifiedSkillItem[] = [];

  for (const view of catalog?.skills ?? []) {
    if (view.source === "registry") {
      const summary = (view.ref ? byRef.get(view.ref) : undefined) ?? byId.get(view.name) ?? null;
      if (summary) consumedIds.add(summary.id);
      seenNames.add(view.name);
      const fm = summary ? parseSkillFrontmatterPreview(summary.body) : null;
      merged.push({
        key: summary ? `reg:${summary.id}` : `cat:${view.name}`,
        name: view.name,
        description: view.description || fm?.description || summary?.preview || "",
        source: "registry",
        disableModelInvocation: view.disableModelInvocation,
        version: summary?.version ?? view.version,
        totalVersions: summary?.totalVersions ?? (view.version ?? null),
        location: null,
        summary,
      });
    } else if (!seenNames.has(view.name)) {
      const shadowed = byId.get(view.name);
      if (shadowed) continue;
      seenNames.add(view.name);
      merged.push({
        key: `dir:${view.name}`,
        name: view.name,
        description: view.description,
        source: "directory",
        disableModelInvocation: view.disableModelInvocation,
        version: null,
        totalVersions: null,
        location: view.location,
        summary: null,
      });
    }
  }

  for (const sk of skills) {
    if (consumedIds.has(sk.id)) continue;
    const fm = parseSkillFrontmatterPreview(sk.body);
    const displayName = fm.hasFrontmatter && fm.name && isValidSkillId(fm.name) ? fm.name : sk.id;
    if (seenNames.has(displayName)) continue;
    seenNames.add(displayName);
    merged.push({
      key: `reg:${sk.id}`,
      name: displayName,
      description: fm.description || sk.preview,
      source: "registry",
      disableModelInvocation: fm.disableModelInvocation,
      version: sk.version,
      totalVersions: sk.totalVersions,
      location: null,
      summary: sk,
    });
  }

  return merged.sort((a, b) => a.name.localeCompare(b.name));
}

export function buildDemoSkillCatalog(skills: readonly SkillSummary[]): PiSkillCatalog {
  const skillsDir = "~/.pios-demo/pi-skills";
  const entries: PiSkillView[] = [];
  const diagnostics: PiSkillDiagnostic[] = [];
  const names = new Set<string>();

  for (const sk of skills) {
    const fm = parseSkillFrontmatterPreview(sk.body);
    const name = fm.hasFrontmatter && fm.name && isValidSkillId(fm.name) ? fm.name : sk.id;
    names.add(name);
    entries.push({
      name,
      description: fm.description || deriveSkillDescription(fm.body || sk.body),
      source: "registry",
      disableModelInvocation: fm.disableModelInvocation,
      version: sk.version,
      ref: sk.ref,
      location: `pios-registry:${sk.ref}`,
    });
  }

  const demoDirSkill: PiSkillView = {
    name: "meeting-notes",
    description: "将零散会议记录整理成结论、待办责任人与时间节点三段式纪要。",
    source: "directory",
    disableModelInvocation: false,
    version: null,
    ref: null,
    location: `${skillsDir}/meeting-notes/SKILL.md`,
  };
  if (names.has(demoDirSkill.name)) {
    diagnostics.push({
      type: "collision",
      message: `Skill "${demoDirSkill.name}" shadowed by versioned registry entry`,
      path: demoDirSkill.location,
    });
  } else {
    entries.push(demoDirSkill);
  }

  return {
    skills: entries.sort((a, b) => a.name.localeCompare(b.name)),
    diagnostics,
    skillsDir,
  };
}

export function normalizeDemoSkillImport(
  input: SkillImportInput,
  existingSkills: readonly SkillSummary[],
): {
  readonly id: string;
  readonly description: string;
  readonly normalized: string;
  readonly expectedVersion: number;
  readonly existing: SkillSummary | undefined;
} {
  const raw = typeof input.content === "string" ? input.content.trim() : "";
  if (!raw || utf8ByteLength(raw) > MAX_SKILL_IMPORT_BYTES) {
    throw new ConsoleApiError("bad_request", "tools_skills");
  }
  const fm = parseSkillFrontmatterPreview(raw);
  const suppliedId = input.id !== undefined ? input.id.trim() : undefined;
  if (suppliedId !== undefined && !isValidSkillId(suppliedId)) {
    throw new ConsoleApiError("bad_request", "tools_skills");
  }
  if (fm.name && !isValidSkillId(fm.name)) {
    throw new ConsoleApiError("bad_request", "tools_skills");
  }
  const id = suppliedId ?? fm.name ?? "";
  if (!id || !isValidSkillId(id)) throw new ConsoleApiError("bad_request", "tools_skills");
  if (suppliedId && fm.name && suppliedId !== fm.name) {
    throw new ConsoleApiError("bad_request", "tools_skills");
  }

  let description = fm.description ?? "";
  let normalized = raw;
  if (!fm.hasFrontmatter) {
    if (!suppliedId) throw new ConsoleApiError("bad_request", "tools_skills");
    description = deriveSkillDescription(raw);
    if (!description) throw new ConsoleApiError("bad_request", "tools_skills");
    normalized = `---\nname: ${id}\ndescription: ${JSON.stringify(description)}\n---\n\n${raw}`;
  } else {
    if (!description || description.length > MAX_SKILL_DESC_LEN) {
      throw new ConsoleApiError("bad_request", "tools_skills");
    }
    if (!fm.name) {
      normalized = [
        "---",
        `name: ${id}`,
        `description: ${JSON.stringify(description)}`,
        ...(fm.disableModelInvocation ? ["disable-model-invocation: true"] : []),
        "---",
        "",
        fm.body,
      ].join("\n");
    }
  }
  if (utf8ByteLength(normalized) > MAX_SKILL_IMPORT_BYTES) {
    throw new ConsoleApiError("bad_request", "tools_skills");
  }
  const existing = existingSkills.find(s => s.id === id);
  const currentVersion = existing?.version ?? 0;
  const expectedVersion = input.expectedVersion !== undefined ? input.expectedVersion : currentVersion;
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0 || expectedVersion > 4096) {
    throw new ConsoleApiError("bad_request", "tools_skills");
  }
  if (expectedVersion !== currentVersion) {
    throw new ConsoleApiError("conflict", "tools_skills");
  }
  return { id, description, normalized, expectedVersion, existing };
}
