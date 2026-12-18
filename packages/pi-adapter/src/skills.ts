import { existsSync, lstatSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  createSyntheticSourceInfo, formatSkillsForPrompt, loadSkillsFromDir, parseFrontmatter, parseSkillBlock,
  stripFrontmatter, type ResourceDiagnostic, type Skill, type SkillFrontmatter,
} from "@earendil-works/pi-coding-agent";
import type {
  PiSkillCatalog, PiSkillDiagnostic, PiSkillView, SkillBundleImportInput, SkillDirectoryImportResult,
  SkillFileContent, SkillFilesResult, SkillImportInput, SkillImportResult, SkillRemoveResult,
  SkillSummary, SkillVersion, SkillZipImportInput,
} from "../../contracts/src/index.ts";
import { below, verifyChain, type Writer } from "../../platform/src/index.ts";
import { RuntimeError } from "../../runtime/src/index.ts";
import {
  decodeBundleFiles, listSkillDirFiles, MAX_SKILL_READ_BYTES, readSkillDirFile, removeSkillDir, writeSkillDirAtomic,
} from "./skills-bundle.ts";
import { MAX_SKILL_ZIP_BYTES, unpackSkillZip } from "./skills-zip.ts";

const MAX_READ_BYTES = MAX_SKILL_READ_BYTES;
const MAX_IMPORT_BYTES = 32_768;
const MAX_DESC_LEN = 1024;
const CONTROL = /[\p{Cc}\p{Cf}\u202a-\u202e\u2066-\u2069]/gu;

export interface SkillRegistryPort {
  list(): readonly SkillSummary[];
  head(id: string): SkillVersion | null;
  publish(id: string, body: string, expectedVersion: number): SkillVersion;
}

export type PiSkillDocument = Readonly<{
  name: string;
  description: string;
  source: "registry" | "directory";
  version: number | null;
  ref: string | null;
  body: string;
  files: readonly string[];
  baseDir: string;
  path?: string;
}>;

export interface PiSkillsAdapter {
  catalog(): PiSkillCatalog;
  promptSkills(): Skill[];
  promptSection(): string;
  expandSlashSkill(input: string): string;
  readSkill(name: string, relPath?: string): PiSkillDocument;
  listFiles(name: string): SkillFilesResult;
  readFile(name: string, relPath: string): SkillFileContent;
  importMarkdown(input: SkillImportInput): SkillImportResult;
  importBundle(input: SkillBundleImportInput): SkillDirectoryImportResult;
  importZip(input: SkillZipImportInput): SkillDirectoryImportResult;
  removeSkill(name: string): SkillRemoveResult;
}

type ResolvedSkill = Readonly<{
  view: PiSkillView;
  promptSkill: Skill | null;
  dirPath: string | null;
  readRaw: () => string;
}>;

function validName(value: unknown, maxLen = 64): value is string {
  return typeof value === "string" && value.length >= 1 && value.length <= maxLen &&
    /^[a-z][a-z0-9-]*$/.test(value) && !value.endsWith("-") && !value.includes("--");
}

function cleanDescription(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.replace(CONTROL, "").replace(/\s+/g, " ").trim();
}

function hasYamlFrontmatter(text: string): boolean {
  return /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/.test(text);
}

function safeLocation(raw: string): string {
  return raw.replace(/[\r\n"<>]/g, "");
}

function toDiagnostic(d: ResourceDiagnostic): PiSkillDiagnostic {
  return Object.freeze({
    type: d.type === "collision" ? "collision" : "warning",
    message: d.message,
    path: d.path ?? "",
  });
}

function deriveDescription(content: string): string {
  for (const line of content.split(/\r?\n/)) {
    const cleaned = cleanDescription(line.replace(/^#+\s*/, ""));
    if (cleaned) return cleaned.slice(0, 160);
  }
  return "";
}

function yamlQuote(value: string): string {
  return JSON.stringify(value);
}

export function createPiSkillsAdapter(writer: Pick<Writer, "root">, registry: SkillRegistryPort): PiSkillsAdapter {
  const skillsDir = join(writer.root, "pi-skills");

  function loadDirectorySkills(): { entries: ResolvedSkill[]; diagnostics: PiSkillDiagnostic[] } {
    if (!existsSync(skillsDir)) return { entries: [], diagnostics: [] };
    try {
      verifyChain(skillsDir);
      const stat = lstatSync(skillsDir);
      if (stat.isSymbolicLink() || !stat.isDirectory()) return { entries: [], diagnostics: [] };
    } catch {
      return {
        entries: [],
        diagnostics: [Object.freeze({ type: "warning", message: "Isolated pi-skills directory failed path verification", path: skillsDir })],
      };
    }
    const loaded = loadSkillsFromDir({ dir: skillsDir, source: "pios" });
    const diagnostics: PiSkillDiagnostic[] = loaded.diagnostics.map(toDiagnostic);
    const entries: ResolvedSkill[] = [];
    for (const skill of loaded.skills) {
      if (!validName(skill.name) || !below(skillsDir, skill.filePath)) {
        diagnostics.push(Object.freeze({ type: "warning", message: "Skipped skill outside isolated directory or invalid name", path: skill.filePath }));
        continue;
      }
      try {
        verifyChain(skill.filePath);
        const stat = lstatSync(skill.filePath);
        if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_READ_BYTES) {
          diagnostics.push(Object.freeze({ type: "warning", message: "Skipped non-regular or oversized SKILL.md", path: skill.filePath }));
          continue;
        }
      } catch {
        diagnostics.push(Object.freeze({ type: "warning", message: "Skipped skill failing chain verification", path: skill.filePath }));
        continue;
      }
      const filePath = skill.filePath;
      const view: PiSkillView = Object.freeze({
        name: skill.name,
        description: cleanDescription(skill.description),
        source: "directory",
        disableModelInvocation: skill.disableModelInvocation,
        version: null,
        ref: null,
        location: safeLocation(filePath),
      });
      entries.push(Object.freeze({
        view,
        promptSkill: skill,
        dirPath: dirname(filePath),
        readRaw: () => {
          verifyChain(filePath);
          if (!below(skillsDir, filePath)) throw new RuntimeError("invalid_skill", "denied");
          const stat = lstatSync(filePath);
          if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_READ_BYTES) {
            throw new RuntimeError("skill_too_large", "bad_request");
          }
          return readFileSync(filePath, "utf8");
        },
      }));
    }
    return { entries, diagnostics };
  }

  function loadRegistrySkills(): ResolvedSkill[] {
    const entries: ResolvedSkill[] = [];
    for (const item of registry.list()) {
      const explicit = hasYamlFrontmatter(item.body);
      const parsed = explicit ? parseFrontmatter<SkillFrontmatter>(item.body) : { frontmatter: {} as SkillFrontmatter, body: item.body };
      const fmName = typeof parsed.frontmatter.name === "string" ? parsed.frontmatter.name.trim() : "";
      const name = explicit && validName(fmName, 32) ? fmName : item.id;
      const description = explicit ? cleanDescription(parsed.frontmatter.description) : "";
      const disableModelInvocation = explicit && parsed.frontmatter["disable-model-invocation"] === true;
      const location = safeLocation("pios-registry:" + item.ref);
      // Only skills with explicit YAML frontmatter description enter <available_skills> XML.
      // Legacy plain-text versioned skills keep their existing skillVersions/pinnedSkills behavior.
      const promptSkill: Skill | null = explicit && description ? {
        name,
        description,
        filePath: location,
        baseDir: dirname(skillsDir),
        sourceInfo: createSyntheticSourceInfo(location, { source: "pios-registry", scope: "user" }),
        disableModelInvocation,
      } : null;
      const view: PiSkillView = Object.freeze({
        name,
        description,
        source: "registry",
        disableModelInvocation,
        version: item.version,
        ref: item.ref,
        location,
      });
      const body = item.body;
      entries.push(Object.freeze({
        view,
        promptSkill,
        dirPath: null,
        readRaw: () => body,
      }));
    }
    return entries;
  }

  function collect(): { byName: Map<string, ResolvedSkill>; diagnostics: PiSkillDiagnostic[] } {
    const dir = loadDirectorySkills();
    const reg = loadRegistrySkills();
    const byName = new Map<string, ResolvedSkill>();
    const diagnostics: PiSkillDiagnostic[] = [...dir.diagnostics];
    for (const entry of reg) byName.set(entry.view.name, entry);
    for (const entry of dir.entries) {
      if (byName.has(entry.view.name)) {
        diagnostics.push(Object.freeze({
          type: "collision",
          message: `Skill "${entry.view.name}" shadowed by versioned registry entry`,
          path: entry.view.location,
        }));
        continue;
      }
      byName.set(entry.view.name, entry);
    }
    return { byName, diagnostics };
  }

  function catalog(): PiSkillCatalog {
    const { byName, diagnostics } = collect();
    const skills = [...byName.values()]
      .map(e => e.view)
      .sort((a, b) => a.name.localeCompare(b.name));
    return Object.freeze({
      skills: Object.freeze(skills),
      diagnostics: Object.freeze(diagnostics),
      skillsDir,
    });
  }

  function promptSkills(): Skill[] {
    const { byName } = collect();
    return [...byName.values()]
      .map(e => e.promptSkill)
      .filter((s): s is Skill => s !== null)
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  function promptSection(): string {
    const list = promptSkills();
    if (!list.length) return "";
    const formatted = formatSkillsForPrompt(list, "indirect");
    return formatted ? formatted.trimStart() : "";
  }

  function readSkill(name: string, relPath?: string): PiSkillDocument {
    if (!validName(name)) throw new RuntimeError("invalid_skill", "bad_request");
    const { byName } = collect();
    const entry = byName.get(name);
    if (!entry) throw new RuntimeError("skill_not_found", "not_found");
    const files = entry.dirPath ? listSkillDirFiles(entry.dirPath) : [];
    const baseDir = entry.dirPath ? `pi-skills/${entry.view.name}` : entry.view.location;
    if (relPath !== undefined) {
      if (!entry.dirPath) throw new RuntimeError("skill_file_not_found", "not_found");
      const sub = readSkillDirFile(entry.dirPath, relPath);
      return Object.freeze({
        name: entry.view.name,
        description: entry.view.description,
        source: entry.view.source,
        version: entry.view.version,
        ref: entry.view.ref,
        path: sub.path,
        body: sub.content,
        files: Object.freeze(files),
        baseDir,
      });
    }
    const raw = entry.readRaw();
    const body = stripFrontmatter(raw).trim();
    if (Buffer.byteLength(body, "utf8") > MAX_READ_BYTES) {
      throw new RuntimeError("skill_too_large", "bad_request");
    }
    return Object.freeze({
      name: entry.view.name,
      description: entry.view.description,
      source: entry.view.source,
      version: entry.view.version,
      ref: entry.view.ref,
      body,
      files: Object.freeze(files),
      baseDir,
    });
  }

  function listFiles(name: string): SkillFilesResult {
    if (!validName(name)) throw new RuntimeError("invalid_skill", "bad_request");
    const { byName } = collect();
    const entry = byName.get(name);
    if (!entry) throw new RuntimeError("skill_not_found", "not_found");
    const files = entry.dirPath ? listSkillDirFiles(entry.dirPath) : [];
    return Object.freeze({ name: entry.view.name, source: entry.view.source, files: Object.freeze(files) });
  }

  function readFile(name: string, relPath: string): SkillFileContent {
    if (!validName(name)) throw new RuntimeError("invalid_skill", "bad_request");
    const { byName } = collect();
    const entry = byName.get(name);
    if (!entry || !entry.dirPath) throw new RuntimeError("skill_file_not_found", "not_found");
    const sub = readSkillDirFile(entry.dirPath, relPath);
    return Object.freeze({ name: entry.view.name, path: sub.path, content: sub.content, sizeBytes: sub.sizeBytes });
  }

  function expandSlashSkill(input: string): string {
    if (typeof input !== "string" || !input.startsWith("/skill:")) return input;
    const match = /^\/skill:([a-z][a-z0-9-]{0,63})(?:\s+([\s\S]*))?$/.exec(input);
    if (!match) return input;
    const skillName = match[1]!;
    if (!validName(skillName)) return input;
    const rest = match[2]?.trim() ?? "";
    const { byName } = collect();
    const entry = byName.get(skillName);
    if (!entry) return input;
    let body: string;
    try {
      const raw = entry.readRaw();
      body = stripFrontmatter(raw).trim();
    } catch {
      return input;
    }
    if (!body || Buffer.byteLength(body, "utf8") > MAX_READ_BYTES) return input;
    const block = `<skill name="${entry.view.name}" location="${entry.view.location}">\n${body}\n</skill>`;
    const expanded = rest ? `${block}\n\n${rest}` : block;
    // Guarantee round-trip compatibility with Pi SDK's official parseSkillBlock().
    return parseSkillBlock(expanded) ? expanded : input;
  }

  function normalizeSkillMarkdown(rawInput: string, suppliedId: string | undefined, maxNameLen: number) {
    const raw = rawInput.trim();
    if (!raw || Buffer.byteLength(raw, "utf8") > MAX_READ_BYTES) throw new RuntimeError("invalid_skill", "bad_request");
    const explicit = hasYamlFrontmatter(raw);
    const parsed = explicit ? parseFrontmatter<SkillFrontmatter>(raw) : { frontmatter: {} as SkillFrontmatter, body: raw };
    const fmName = typeof parsed.frontmatter.name === "string" ? parsed.frontmatter.name.trim() : "";
    if (suppliedId !== undefined && !validName(suppliedId, maxNameLen)) throw new RuntimeError("invalid_skill", "bad_request");
    if (fmName && !validName(fmName, maxNameLen)) throw new RuntimeError("invalid_skill", "bad_request");
    const id = suppliedId ?? fmName;
    if (!id || !validName(id, maxNameLen)) throw new RuntimeError("invalid_skill", "bad_request");
    if (suppliedId && fmName && suppliedId !== fmName) throw new RuntimeError("invalid_skill", "bad_request");

    let description = cleanDescription(parsed.frontmatter.description);
    let normalized = raw;
    if (!explicit) {
      if (!suppliedId) throw new RuntimeError("invalid_skill", "bad_request");
      description = deriveDescription(raw);
      if (!description) throw new RuntimeError("invalid_skill", "bad_request");
      normalized = `---\nname: ${id}\ndescription: ${yamlQuote(description)}\n---\n\n${raw}`;
    } else {
      if (!description || description.length > MAX_DESC_LEN) throw new RuntimeError("invalid_skill", "bad_request");
      if (!fmName) {
        const restBody = stripFrontmatter(raw).trim();
        const disabled = parsed.frontmatter["disable-model-invocation"] === true;
        normalized = [
          "---", `name: ${id}`, `description: ${yamlQuote(description)}`,
          ...(disabled ? ["disable-model-invocation: true"] : []), "---", "", restBody,
        ].join("\n");
      }
    }
    return { id, description, normalized };
  }

  function importMarkdown(input: SkillImportInput): SkillImportResult {
    if (!input || typeof input.content !== "string") throw new RuntimeError("invalid_skill", "bad_request");
    if (Buffer.byteLength(input.content.trim(), "utf8") > MAX_IMPORT_BYTES) {
      throw new RuntimeError("invalid_skill", "bad_request");
    }
    const suppliedId = input.id !== undefined ? input.id.trim() : undefined;
    const { id, description, normalized } = normalizeSkillMarkdown(input.content, suppliedId, 32);
    if (Buffer.byteLength(normalized, "utf8") > MAX_IMPORT_BYTES) {
      throw new RuntimeError("invalid_skill", "bad_request");
    }
    let expectedVersion: number;
    if (input.expectedVersion !== undefined) {
      if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 0 || input.expectedVersion > 4096) {
        throw new RuntimeError("invalid_skill", "bad_request");
      }
      expectedVersion = input.expectedVersion;
    } else {
      expectedVersion = registry.head(id)?.version ?? 0;
    }
    const skill = registry.publish(id, normalized, expectedVersion);
    return Object.freeze({ skill, name: id, description });
  }

  function importBundle(input: SkillBundleImportInput): SkillDirectoryImportResult {
    if (!input || typeof input !== "object") throw new RuntimeError("invalid_skill", "bad_request");
    const decoded = decodeBundleFiles(input.files);
    const skillIndex = decoded.findIndex(f => f.path === "SKILL.md");
    if (skillIndex < 0) throw new RuntimeError("missing_skill_md", "bad_request");
    let rawSkillMd: string;
    try {
      rawSkillMd = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(decoded[skillIndex]!.bytes);
    } catch {
      throw new RuntimeError("invalid_skill", "bad_request");
    }
    const suppliedId = input.id !== undefined ? input.id.trim() : undefined;
    const { id, description, normalized } = normalizeSkillMarkdown(rawSkillMd, suppliedId, 64);
    const finalFiles = decoded.map((f, idx) => idx === skillIndex
      ? Object.freeze({ path: "SKILL.md", bytes: Buffer.from(normalized, "utf8") })
      : f);
    const { targetDir, companionFiles } = writeSkillDirAtomic(skillsDir, id, finalFiles, input.overwrite === true);
    return Object.freeze({
      name: id,
      description,
      files: Object.freeze(companionFiles),
      location: safeLocation(join(targetDir, "SKILL.md")),
    });
  }

  function importZip(input: SkillZipImportInput): SkillDirectoryImportResult {
    if (!input || typeof input.dataBase64 !== "string" || !input.dataBase64.trim()) {
      throw new RuntimeError("invalid_skill", "bad_request");
    }
    const cleanB64 = input.dataBase64.replace(/\s+/g, "");
    const rawZip = Buffer.from(cleanB64, "base64");
    if (!rawZip.length || rawZip.length > MAX_SKILL_ZIP_BYTES || rawZip.toString("base64") !== cleanB64) {
      throw new RuntimeError("unsafe_archive", "unsafe_archive");
    }
    const unpacked = unpackSkillZip(rawZip);
    const skillFile = unpacked.files.find(f => f.path === "SKILL.md");
    if (!skillFile) throw new RuntimeError("missing_skill_md", "bad_request");
    let fallbackId = input.id?.trim();
    if (!fallbackId) {
      const rawText = skillFile.bytes.toString("utf8").trim();
      const parsed = hasYamlFrontmatter(rawText) ? parseFrontmatter<SkillFrontmatter>(rawText) : { frontmatter: {} as SkillFrontmatter };
      const fmName = typeof parsed.frontmatter.name === "string" ? parsed.frontmatter.name.trim() : "";
      if (!fmName && unpacked.topDirName && validName(unpacked.topDirName, 64)) {
        fallbackId = unpacked.topDirName;
      }
    }
    return importBundle({
      ...(fallbackId ? { id: fallbackId } : {}),
      ...(input.overwrite !== undefined ? { overwrite: input.overwrite } : {}),
      files: unpacked.files.map(f => ({ path: f.path, content: f.bytes.toString("base64"), encoding: "base64" as const })),
    });
  }

  function removeSkill(name: string): SkillRemoveResult {
    if (!validName(name)) throw new RuntimeError("invalid_skill", "bad_request");
    removeSkillDir(skillsDir, name);
    return Object.freeze({ name, removed: true });
  }

  return Object.freeze({
    catalog, promptSkills, promptSection, expandSlashSkill, readSkill, listFiles, readFile,
    importMarkdown, importBundle, importZip, removeSkill,
  });
}
