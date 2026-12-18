import { randomBytes } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  createSyntheticSourceInfo, parseFrontmatter, type PromptTemplate,
} from "@earendil-works/pi-coding-agent";
import type {
  PromptTemplateInput, PromptTemplateRemoveResult, PromptTemplateView,
} from "../../contracts/src/index.ts";
import { below, verifyChain, type Writer } from "../../platform/src/index.ts";
import { RuntimeError } from "../../runtime/src/index.ts";

const NAME_RE = /^[a-z][a-z0-9-]{0,47}$/;
const MAX_CONTENT_BYTES = 32_768;
const MAX_TEMPLATES = 128;

export interface PiPromptsStore {
  readonly promptsDir: string;
  list(): readonly PromptTemplateView[];
  put(input: PromptTemplateInput): PromptTemplateView;
  remove(name: string): PromptTemplateRemoveResult;
  promptTemplates(): PromptTemplate[];
  expandPrompt(input: string): string;
}

function validName(value: unknown): value is string {
  return typeof value === "string" && NAME_RE.test(value) && !value.endsWith("-") && !value.includes("--");
}

function parseCommandArgs(argsString: string): string[] {
  const args: string[] = [];
  let current = "";
  let hasToken = false;
  let inQuote: string | null = null;
  let quoteStart = 0;
  for (let i = 0; i < argsString.length; i++) {
    const ch = argsString[i]!;
    if (inQuote) {
      if (ch === "\\" && argsString[i + 1] === inQuote) {
        current += inQuote;
        i++;
      } else if (ch === inQuote) {
        inQuote = null;
      } else {
        current += ch;
      }
    } else if ((ch === "\"" || ch === "'") && !hasToken) {
      inQuote = ch;
      quoteStart = i;
      hasToken = true;
    } else if (/\s/.test(ch)) {
      if (hasToken) {
        args.push(current);
        current = "";
        hasToken = false;
      }
    } else {
      current += ch;
      hasToken = true;
    }
    if (inQuote && i === argsString.length - 1) {
      inQuote = null;
      current = argsString[quoteStart]!;
      i = quoteStart;
    }
  }
  if (hasToken) args.push(current);
  return args;
}

function substituteArgs(content: string, args: readonly string[]): string {
  const allArgs = args.join(" ");
  return content.replace(
    /\$\{(\d+|ARGUMENTS|@):-([^}]*)\}|\$\{@:(\d+)(?::(\d+))?\}|\$(ARGUMENTS|@|\d+)/g,
    (_m, defaultTarget?: string, defaultValue?: string, sliceStart?: string, sliceLen?: string, simple?: string) => {
      if (defaultTarget) {
        const value = defaultTarget === "@" || defaultTarget === "ARGUMENTS"
          ? allArgs : args[Number.parseInt(defaultTarget, 10) - 1];
        return value ? value : (defaultValue ?? "");
      }
      if (sliceStart) {
        const start = Math.max(0, Number.parseInt(sliceStart, 10) - 1);
        if (sliceLen) return args.slice(start, start + Number.parseInt(sliceLen, 10)).join(" ");
        return args.slice(start).join(" ");
      }
      if (simple === "ARGUMENTS" || simple === "@") return allArgs;
      return args[Number.parseInt(simple ?? "0", 10) - 1] ?? "";
    },
  );
}

function cleanLine(raw: unknown, maxLen: number): string {
  if (typeof raw !== "string") return "";
  return raw.replace(/[\p{Cc}\p{Cf}\u202a-\u202e\u2066-\u2069]/gu, " ").replace(/\s+/g, " ").trim().slice(0, maxLen);
}

/**
 * Isolated prompt templates store under `<writer.root>/pi-prompts/<name>.md`.
 * Uses Pi SDK frontmatter/source-info primitives and never scans ~/.pi or project parents.
 */
export function createPiPromptsStore(writer: Pick<Writer, "root">): PiPromptsStore {
  const promptsDir = join(writer.root, "pi-prompts");

  function loadAll(): PromptTemplate[] {
    if (!existsSync(promptsDir)) return [];
    verifyChain(promptsDir);
    const dirStat = lstatSync(promptsDir);
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) return [];

    const templates: PromptTemplate[] = [];
    for (const item of readdirSync(promptsDir, { withFileTypes: true })) {
      if (!item.name.endsWith(".md") || item.name.startsWith(".")) continue;
      const name = item.name.slice(0, -3);
      if (!validName(name)) continue;
      const filePath = join(promptsDir, item.name);
      if (!below(promptsDir, filePath)) continue;
      try {
        verifyChain(filePath);
        const st = lstatSync(filePath);
        if (st.isSymbolicLink() || !st.isFile() || st.size === 0 || st.size > MAX_CONTENT_BYTES) continue;
        const raw = readFileSync(filePath, "utf8");
        const { frontmatter, body } = parseFrontmatter<{ description?: unknown; "argument-hint"?: unknown }>(raw);
        let description = cleanLine(frontmatter.description, 240);
        if (!description) {
          const firstLine = body.split(/\r?\n/).find(l => l.trim());
          description = firstLine ? cleanLine(firstLine, 80) : name;
        }
        const argumentHint = cleanLine(frontmatter["argument-hint"], 120) || undefined;
        templates.push({
          name,
          description,
          ...(argumentHint ? { argumentHint } : {}),
          content: body.trim(),
          sourceInfo: createSyntheticSourceInfo(filePath, { source: "pios-prompts", scope: "user", baseDir: promptsDir }),
          filePath,
        });
      } catch {
        /* ignore unreadable or symlinked entries */
      }
      if (templates.length >= MAX_TEMPLATES) break;
    }
    return templates.sort((a, b) => a.name.localeCompare(b.name));
  }

  function toView(t: PromptTemplate): PromptTemplateView {
    return Object.freeze({
      name: t.name,
      description: t.description,
      ...(t.argumentHint ? { argumentHint: t.argumentHint } : {}),
      content: t.content,
      filePath: t.filePath,
    });
  }

  function list(): readonly PromptTemplateView[] {
    return Object.freeze(loadAll().map(toView));
  }

  function put(input: PromptTemplateInput): PromptTemplateView {
    if (!input || typeof input !== "object" || !validName(input.name) || typeof input.content !== "string") {
      throw new RuntimeError("invalid_prompt_template", "bad_request");
    }
    const body = input.content.trim();
    if (!body || Buffer.byteLength(body, "utf8") > MAX_CONTENT_BYTES) {
      throw new RuntimeError("invalid_prompt_template", "bad_request");
    }
    const description = cleanLine(input.description, 240);
    const argumentHint = cleanLine(input.argumentHint, 120);
    const lines: string[] = [];
    if (description || argumentHint) {
      lines.push("---");
      if (description) lines.push(`description: ${JSON.stringify(description)}`);
      if (argumentHint) lines.push(`argument-hint: ${JSON.stringify(argumentHint)}`);
      lines.push("---", "");
    }
    lines.push(body);
    const serialized = lines.join("\n") + "\n";
    if (Buffer.byteLength(serialized, "utf8") > MAX_CONTENT_BYTES) {
      throw new RuntimeError("invalid_prompt_template", "bad_request");
    }

    mkdirSync(promptsDir, { recursive: true, mode: 0o700 });
    verifyChain(promptsDir);
    const dest = join(promptsDir, `${input.name}.md`);
    if (!below(promptsDir, dest)) throw new RuntimeError("invalid_prompt_template", "denied");
    if (!existsSync(dest) && loadAll().length >= MAX_TEMPLATES) {
      throw new RuntimeError("prompt_template_limit", "conflict");
    }
    const tmp = join(promptsDir, `.${input.name}-${randomBytes(6).toString("hex")}.tmp`);
    verifyChain(tmp);
    writeFileSync(tmp, serialized, { mode: 0o600 });
    try {
      renameSync(tmp, dest);
    } catch (error) {
      try { unlinkSync(tmp); } catch { /* ignore */ }
      throw error;
    }
    const saved = loadAll().find(t => t.name === input.name);
    if (!saved) throw new RuntimeError("invalid_prompt_template", "integrity_error");
    return toView(saved);
  }

  function remove(name: string): PromptTemplateRemoveResult {
    if (!validName(name)) throw new RuntimeError("invalid_prompt_template", "bad_request");
    if (!existsSync(promptsDir)) throw new RuntimeError("prompt_not_found", "not_found");
    verifyChain(promptsDir);
    const target = join(promptsDir, `${name}.md`);
    if (!below(promptsDir, target) || !existsSync(target)) throw new RuntimeError("prompt_not_found", "not_found");
    verifyChain(target);
    const st = lstatSync(target);
    if (st.isSymbolicLink() || !st.isFile()) throw new RuntimeError("invalid_prompt_template", "denied");
    unlinkSync(target);
    return Object.freeze({ name, removed: true });
  }

  function expandPrompt(input: string): string {
    if (typeof input !== "string" || !input.startsWith("/") || input.startsWith("/skill:")) return input;
    const match = /^\/([a-z][a-z0-9-]{0,47})(?:\s+([\s\S]*))?$/.exec(input);
    if (!match) return input;
    const name = match[1]!;
    const argsString = match[2] ?? "";
    const template = loadAll().find(t => t.name === name);
    if (!template) return input;
    return substituteArgs(template.content, parseCommandArgs(argsString));
  }

  return Object.freeze({
    promptsDir, list, put, remove, promptTemplates: loadAll, expandPrompt,
  });
}
