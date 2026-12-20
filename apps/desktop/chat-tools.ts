import { createHash } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { CompanyError, type CompanyStore } from "../../packages/company/src/index.ts";
import {
  PRODUCT_MANIFEST as product, type CompanyKind, type ImportedFileRef, type RoleId, type RuleBook, type Run, type RunId,
} from "../../packages/contracts/src/index.ts";
import { learningPolicy } from "../../packages/learning/src/index.ts";
import { ImportError } from "../../packages/platform/src/index.ts";
import {
  createPiWorkspaceTools, type PiWorkspaceConfig, type PiWorkspaceToolSpec,
} from "../../packages/pi-adapter/src/index.ts";
import { RuntimeError, type Obj, type RunContext, type ToolDefinition, type ToolReply } from "../../packages/runtime/src/index.ts";
import {
  challenge, checkFocus, desktopInputSchema, inputSchema, parseDesktopInput, parseInput, ToolError,
  type BrowserFrame, type BrowserPort, type DesktopHandle, type ToolEngines, type ToolKit,
} from "../../packages/tools/src/index.ts";
import { APP_RESTART_TOOL_DEFINITION, APP_RESTART_TOOL_NAME, type AppRestartService } from "./app-restart.ts";
import type { ChatApprovals } from "./chat-approvals.ts";
import type { AssistantVaultService } from "./assistant-vault.ts";
import { createSpecialistHostAppTool, hostAppDefinition, hostErrorGuide, hostPermissionsGuide, invokeHostApp } from "./host-app-tools.ts";
import type { createLearning } from "./learning.ts";
import type { HostTool } from "./tool-definitions.ts";
import { createSpecialistVaultTools, invokeVaultTool, VAULT_TOOL_DEFINITIONS, VAULT_TOOL_NAMES } from "./vault-tools.ts";

type LearningService = ReturnType<typeof createLearning>;

export interface ChatToolsService {
  readonly specialistHostTools: readonly HostTool[];
  chatDefinitionsFor(policy: Readonly<{ builtinBrowser: boolean; assistantDesktop: boolean; hostControl: boolean }>,
    options?: Readonly<{ hasAttachments?: boolean }>): readonly ToolDefinition[];
  hasChatTool(name: string): boolean;
  invokeChatTool(ctx: RunContext, run: Run, name: string, args: Obj, fixedProxy: string | null): Promise<ToolReply>;
  reconcilePolicy(policy: Readonly<{ builtinBrowser: boolean; assistantDesktop: boolean }>): Promise<void>;
  finishRun(runId: RunId): Promise<void>;
  close(): Promise<void>;
}

const VALID_RULE_KINDS = new Set<CompanyKind>(["rule", "preference", "verified"]);
const SENSITIVE_ERR_RE = /(?:\/(?:Users|home|var|etc|private)\/|[A-Za-z]:\\|Bearer\s|sk-[\w-]{8,}|AIza[\w-]{16,}|ya29\.|eyJ[\w-]+\.|-----BEGIN|password|secret|token=)/i;
const PROTECTED_BROWSER_LABEL_RE = /pass(word|code)|secret|token|verification code|credential|密码|验证码|密钥|口令|凭据|助记词/i;

function safeErrorText(error: unknown): string {
  const raw = error instanceof Error ? error.message.replace(/[\r\n\p{Cc}]+/gu, " ").trim() : "";
  if (!raw) return "tool_failed";
  if (SENSITIVE_ERR_RE.test(raw)) {
    return error instanceof RuntimeError || error instanceof ToolError ? error.code : "tool_failed";
  }
  return raw.slice(0, 240);
}

function cleanBrowserText(text: string): string {
  const value = text.normalize("NFKC").replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, " ").trim();
  if (PROTECTED_BROWSER_LABEL_RE.test(value) || /[\w.+-]+@[\w.-]+|\b\d{6,}\b|[a-z0-9_-]{28,}|https?:\/\//i.test(value)) {
    return "（已隐藏）";
  }
  return value.slice(0, 160);
}

function sanitizeBrowserUrl(raw: string): string {
  try {
    const parsed = new URL(raw);
    const safePath = parsed.pathname.split("/").map(seg =>
      seg.length >= 28 && /^[a-zA-Z0-9_-]+$/.test(seg) ? "[redacted]" : seg,
    ).join("/");
    return parsed.origin + (safePath || "/");
  } catch {
    return "";
  }
}

function sanitizeBrowserFrame(frame: BrowserFrame) {
  const refs = new Set<string>(), duplicates = new Set<string>();
  for (const e of frame.elements) {
    if (refs.has(e.ref)) duplicates.add(e.ref);
    refs.add(e.ref);
  }
  const elements = frame.elements.slice(0, 80).flatMap(e => {
    if (e.sensitive || PROTECTED_BROWSER_LABEL_RE.test((e.role + " " + e.label).normalize("NFKC")) ||
      !/^[\w-]{1,40}$/.test(e.ref) || !/^[a-z-]{1,32}$/i.test(e.role) || duplicates.has(e.ref)) return [];
    return [{ ref: e.ref, role: e.role, label: cleanBrowserText(e.label) }];
  });
  return { url: sanitizeBrowserUrl(frame.url), title: cleanBrowserText(frame.title), elements };
}

function schema(properties: Obj, required = Object.keys(properties)): Obj {
  return { type: "object", properties, required, additionalProperties: false };
}

function summarizeArgs(tool: string, args: Obj): { summary: string; parameters: Record<string, string> } {
  const params: Record<string, string> = {};
  for (const [k, v] of Object.entries(args)) {
    if (k === "content" || k === "newText" || k === "text") {
      params[k] = typeof v === "string" ? `(${v.length} 字符)` : "...";
    } else if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
      params[k] = String(v).slice(0, 160);
    }
  }
  const target = params.path ?? params.command ?? params.url ?? params.kind ?? "";
  return { summary: target ? `执行 ${tool}: ${target}` : `执行 ${tool}`, parameters: params };
}

function asText(value: unknown, field: string, maxLen = 4096): string {
  if (typeof value !== "string" || !value.trim() || value.length > maxLen) {
    throw new RuntimeError("invalid_" + field, "bad_request");
  }
  return value.trim();
}

export function createChatTools(
  writerRoot: string,
  store: CompanyStore,
  workspaceConfig: PiWorkspaceConfig,
  approvals: ChatApprovals,
  learning: LearningService,
  engines: ToolEngines,
  imports?: ToolKit["imports"],
  channelKind?: (provider: string) => string | undefined,
  resolveSpecialistRoot?: (ctx: RunContext) => string,
  vault?: AssistantVaultService,
  appRestart?: AppRestartService,
): ChatToolsService {
  const wsTools = createPiWorkspaceTools();
  const wsMap = new Map<string, PiWorkspaceToolSpec>(wsTools.map(t => [t.name, t]));
  const browsers = new Map<RunId, { port: BrowserPort; revision: string | null; dir: string }>();
  const desktops = new Map<RunId, DesktopHandle>();

  const extraChatDefs: ToolDefinition[] = [
    {
      name: "pi.memory_remember",
      description: "将用户长期偏好、约定或规则写入公司规矩（立即生效，可在「成长」页查看和撤销）。",
      inputSchema: schema({
        title: { type: "string" },
        content: { type: "string" },
        kind: { type: "string", enum: ["rule", "preference", "verified"] },
      }, ["title", "content"]),
    },
    {
      name: "pi.memory_recall",
      description: "按关键词检索已记录的公司规矩与长期记忆。",
      inputSchema: schema({ query: { type: "string" }, limit: { type: "integer", minimum: 1, maximum: 20 } }, ["query"]),
    },
    ...(imports ? [{
      name: "pi.attachment.read",
      description: "只读分段读取当前对话话题中用户上传的文本附件完整内容（支持大文档按字符偏移分页读取，无需绑定工作目录）。",
      inputSchema: schema({
        id: { type: "string" },
        offsetChars: { type: "integer", minimum: 0 },
        maxChars: { type: "integer", minimum: 1, maximum: 24_000 },
      }, ["id"]),
    }] : []),
    {
      name: "pi.browser.open",
      description: "在独立内置浏览器中打开指定网页（受内置浏览器开关与确认门禁约束）。",
      inputSchema: schema({ url: { type: "string" } }),
    },
    {
      name: "pi.browser.snapshot",
      description: "只读获取当前聊天内置浏览器页面的安全摘要与可交互元素。",
      inputSchema: schema({}),
    },
    {
      name: "pi.browser.act",
      description: "在已打开的聊天内置浏览器中点击或输入（受确认门禁与防验证码/密码框守卫约束）。",
      inputSchema: schema({
        kind: { type: "string", enum: ["click", "type"] },
        ref: { type: "string" },
        text: { type: "string" },
      }, ["kind", "ref"]),
    },
    {
      name: "pi.desktop.screen",
      description: "查看独立助理电脑屏幕状态（受助理电脑开关约束，停机时可经确认按需启动）。",
      inputSchema: schema({}),
    },
    {
      name: "pi.desktop.input",
      description: "向独立助理电脑发送点击、输入、快捷键或滚动动作（受确认门禁与安全窗口守卫约束）。",
      inputSchema: schema(desktopInputSchema, ["kind"]),
    },
    {
      name: "pi.host.screen",
      description: "只读获取本机当前前台窗口摘要（受本机操控开关与隐私窗口守卫约束）。",
      inputSchema: schema({}),
    },
    {
      name: "pi.host.input",
      description: "向本机前台窗口发送单次受控键鼠动作（受本机操控开关、确认门禁与安全底线约束）。",
      inputSchema: schema(inputSchema, ["kind"]),
    },
    hostAppDefinition,
  ];

  const allChatDefinitions: readonly ToolDefinition[] = Object.freeze([
    ...wsTools.map(t => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })),
    ...extraChatDefs,
    ...(vault ? VAULT_TOOL_DEFINITIONS : []),
    ...(appRestart?.available ? [APP_RESTART_TOOL_DEFINITION] : []),
  ]);
  const chatToolNames = new Set(allChatDefinitions.map(d => d.name));

  function chatDefinitionsFor(policy: Readonly<{ builtinBrowser: boolean; assistantDesktop: boolean; hostControl: boolean }>,
    options?: Readonly<{ hasAttachments?: boolean }>): readonly ToolDefinition[] {
    const browser = policy.builtinBrowser && (engines.browser?.available?.() ?? true);
    const desktop = policy.assistantDesktop && (engines.desktop?.available?.() ?? true);
    const host = policy.hostControl && (engines.host?.available?.() ?? true);
    const hasMailbox = vault?.hasMailbox() ?? false;
    return Object.freeze(allChatDefinitions.filter(d => {
      if (d.name === "pi.attachment.read" && options?.hasAttachments === false) return false;
      if (d.name.startsWith("pi.mail.") && !hasMailbox) return false;
      if (d.name.startsWith("pi.browser.")) return browser;
      if (d.name.startsWith("pi.desktop.")) return desktop;
      if (d.name === hostAppDefinition.name) return host && process.platform === "darwin";
      if (d.name.startsWith("pi.host.")) return host;
      return true;
    }));
  }

  // Specialists use pi.* in their bound project/worktree root; fullAccess unlocks non-protected host dirs & git/ssh.
  const specialistHostTools: readonly HostTool[] = Object.freeze([
    ...wsTools.map(spec => ({
      name: spec.name,
      description: spec.description,
      inputSchema: spec.inputSchema,
      authorization: spec.sideEffect
        ? (args: Readonly<Record<string, unknown>>) => ({ kind: "tool" as const, action: summarizeArgs(spec.name, args) })
        : "read" as const,
      execute(ctx: RunContext, args: Readonly<Record<string, unknown>>) {
        const tmp = join(writerRoot, "pi-tmp", ctx.execSessionId);
        return spec.execute(resolveSpecialistRoot?.(ctx) ?? ctx.workspaceRoot, args, ctx.abortSignal, tmp,
          { fullAccess: store.fullAccessState().enabled, writerRoot });
      },
    })),
    ...(process.platform === "darwin" ? [createSpecialistHostAppTool(() => store.toolsPolicy().hostControl)] : []),
    ...(vault ? createSpecialistVaultTools(vault) : []),
  ]);

  async function requireApproval(run: Run, tool: string, args: Obj, signal: AbortSignal): Promise<boolean> {
    const { summary, parameters } = summarizeArgs(tool, args);
    const res = await approvals.gate({ run, tool, summary, parameters, signal });
    return res.approved;
  }

  const readOnlyDirectChat = new Set(["pi.read", "pi.grep", "pi.find", "pi.ls", "pi.memory_recall", "pi.attachment.read"]);

  async function invokeChatTool(ctx: RunContext, run: Run, name: string, args: Obj, fixedProxy: string | null): Promise<ToolReply> {
    if (ctx.target.kind !== "chat") {
      throw new CompanyError("denied", "Chat direct tool requires chat run");
    }
    if (ctx.role.kind !== "executive" && !readOnlyDirectChat.has(name)) {
      throw new CompanyError("denied", "Direct role chat only permits read-only tools");
    }

    const wsSpec = wsMap.get(name);
    if (wsSpec) {
      if (wsSpec.sideEffect) {
        const ok = await requireApproval(run, name, args, ctx.abortSignal);
        if (!ok) return { value: { denied: true, reason: "owner_denied" } };
      }
      const boundRoot = workspaceConfig.resolvedDir();
      const tmp = join(writerRoot, "pi-tmp", ctx.execSessionId);
      try {
        const value = await wsSpec.execute(boundRoot, args, ctx.abortSignal, tmp,
          ctx.role.kind === "executive" ? { fullAccess: store.fullAccessState().enabled, writerRoot } : undefined);
        return { value };
      } catch (error) {
        if (ctx.abortSignal.aborted) throw error;
        if (error instanceof RuntimeError || error instanceof ToolError) {
          return { value: { ok: false, denied: true, code: error.code, reason: error.message, error: safeErrorText(error) } };
        }
        return { value: { ok: false, error: safeErrorText(error) } };
      }
    }

    if (name === "pi.memory_remember") {
      const title = asText(args.title, "title", 120);
      const content = asText(args.content, "content", 4000);
      const rawKind = args.kind === undefined ? "preference" : String(args.kind);
      if (!VALID_RULE_KINDS.has(rawKind as CompanyKind)) throw new RuntimeError("invalid_kind", "bad_request");
      if (!learningPolicy.publishable(title, content, [])) {
        return { value: { denied: true, reason: "contains_sensitive_or_unpublishable_content" } };
      }
      const book = await learning.execute({ kind: "rule.list" }, () => {}, ctx.abortSignal) as RuleBook;
      const updated = await learning.execute({
        kind: "rule.put",
        expectedRulesEpoch: book.rulesEpoch,
        companyKind: rawKind as CompanyKind,
        title,
        content,
      }, () => {}, ctx.abortSignal) as RuleBook;
      const created = updated.rules.find(r => r.title === title && r.content === content);
      return { value: { saved: true, ruleId: created?.id ?? null, rulesEpoch: updated.rulesEpoch } };
    }

    if (name === "pi.memory_recall") {
      const query = asText(args.query, "query", 400);
      const limit = typeof args.limit === "number" && Number.isSafeInteger(args.limit) ? Math.min(Math.max(args.limit, 1), 20) : 8;
      const results = await learning.search({ kind: "memory.search", query, limit }, ctx.abortSignal);
      return { value: { results } };
    }

    if (name === "pi.attachment.read") {
      if (run.target.kind !== "chat" || !imports) {
        return { value: { ok: false, denied: true, reason: "imports_unavailable" } };
      }
      const rawId = typeof args.id === "string" ? args.id.trim() : "";
      if (!/^[a-f0-9]{32}$/.test(rawId)) {
        return { value: { ok: false, denied: true, reason: "invalid_attachment_id" } };
      }
      const rawOffset = args.offsetChars === undefined ? 0 : args.offsetChars;
      const tightPage = channelKind?.(run.modelSnapshot.provider) === "antigravity";
      const rawMax = args.maxChars === undefined ? (tightPage ? 5_500 : 12_000) : args.maxChars;
      if (typeof rawOffset !== "number" || !Number.isSafeInteger(rawOffset) || rawOffset < 0) {
        return { value: { ok: false, denied: true, reason: "invalid_offset_chars" } };
      }
      if (typeof rawMax !== "number" || !Number.isSafeInteger(rawMax) || rawMax < 1) {
        return { value: { ok: false, denied: true, reason: "invalid_max_chars" } };
      }
      const maxChars = Math.min(rawMax, tightPage ? 8_000 : 24_000);
      try {
        const currentMsg = store.getMessage(run.target.messageId);
        const scopedRefs = new Map<string, ImportedFileRef>();
        if (currentMsg.ephemeral) {
          for (const ref of currentMsg.importedFiles ?? []) scopedRefs.set(ref.id, ref);
        } else {
          const currentRoleId = store.getRoleVersion(currentMsg.executiveRoleVersionId).roleId;
          const roleCache = new Map<string, RoleId>([[currentMsg.executiveRoleVersionId, currentRoleId]]);
          for (const m of store.listSegmentMessages(currentMsg.segmentId, 100)) {
            if (!m.importedFiles?.length) continue;
            if (m.id !== currentMsg.id) {
              if (m.ephemeral) continue;
              let ownerRoleId = roleCache.get(m.executiveRoleVersionId);
              if (!ownerRoleId) {
                ownerRoleId = store.getRoleVersion(m.executiveRoleVersionId).roleId;
                roleCache.set(m.executiveRoleVersionId, ownerRoleId);
              }
              if (ownerRoleId !== currentRoleId) continue;
            }
            for (const ref of m.importedFiles) scopedRefs.set(ref.id, ref);
          }
          for (const ref of currentMsg.importedFiles ?? []) scopedRefs.set(ref.id, ref);
        }
        const ref = scopedRefs.get(rawId);
        if (!ref) {
          return { value: { ok: false, denied: true, reason: "attachment_not_in_conversation" } };
        }
        const checked = imports.reference(ref, 0);
        if (!checked.file.isText) {
          return { value: { ok: false, denied: true, reason: "binary_attachment" } };
        }
        const raw = imports.readRaw(ref);
        const fullText = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(raw.bytes);
        let start = Math.min(Math.max(0, rawOffset), fullText.length);
        if (start > 0 && start < fullText.length) {
          const ch = fullText.charCodeAt(start);
          if (ch >= 0xdc00 && ch <= 0xdfff) start += 1;
        }
        // Count the JSON envelope as well as text; some CLI clients truncate successful tool results.
        const maxChunkJsonBytes = tightPage ? 7_500 : 26_000;
        const page = (end: number) => ({ id: ref.id, name: ref.name, mediaType: ref.mediaType, sizeBytes: ref.sizeBytes,
          totalChars: fullText.length, offsetChars: start, returnedChars: end - start, hasMore: end < fullText.length,
          nextOffsetChars: end < fullText.length ? end : null, content: fullText.slice(start, end) });
        let end = Math.min(fullText.length, start + maxChars);
        for (;;) {
          if (end > start && end < fullText.length && /[\ud800-\udbff]/u.test(fullText.charAt(end - 1)))
            end += end === start + 1 ? 1 : -1;
          const value = page(end), bytes = Buffer.byteLength(JSON.stringify(value), "utf8");
          if (bytes <= maxChunkJsonBytes) return { value };
          if (end <= start + 2) throw new RuntimeError("attachment_page_too_large", "bad_request");
          end = Math.min(end - 1, start + Math.max(1, Math.floor((end - start) * maxChunkJsonBytes / bytes * 0.94)));
        };
      } catch (error) {
        if (ctx.abortSignal.aborted) throw error;
        if (error instanceof RuntimeError || error instanceof ToolError || error instanceof ImportError || error instanceof CompanyError) {
          return { value: { ok: false, denied: true, code: error.code, reason: error.message, error: safeErrorText(error) } };
        }
        return { value: { ok: false, error: safeErrorText(error) } };
      }
    }

    if (name === "pi.browser.open" || name === "pi.browser.snapshot" || name === "pi.browser.act") {
      if (!store.toolsPolicy().builtinBrowser) return { value: { ok: false, denied: true, reason: "browser_disabled" } };
      if (!engines.browser) return { value: { ok: false, denied: true, reason: "browser_unavailable" } };
      let createdHere = false;
      try {
        if (name === "pi.browser.open") {
          const url = asText(args.url, "url", 2048);
          if (!(await requireApproval(run, name, args, ctx.abortSignal))) return { value: { ok: false, denied: true, reason: "owner_denied" } };
          let rec = browsers.get(run.id);
          if (!rec) {
            const dir = join(dirname(ctx.workspaceRoot), "browser");
            rmSync(dir, { recursive: true, force: true });
            mkdirSync(dir, { recursive: true, mode: 0o700 });
            const offline = process.env[product.envPrefix + "OFFLINE"] === "1";
            const port = engines.browser.launch({ dataDir: dir, signal: ctx.abortSignal, fixedProxy, offline });
            rec = { port, revision: null, dir };
            browsers.set(run.id, rec);
            createdHere = true;
          }
          const frame = await rec.port.perform({ kind: "open", url }, null, ctx.abortSignal);
          rec.revision = frame.revision;
          const blocked = challenge(frame);
          if (blocked) return { value: { blocked: true, reason: blocked, title: cleanBrowserText(frame.title) } };
          return { value: sanitizeBrowserFrame(frame) };
        }
        const rec = browsers.get(run.id);
        if (!rec) return { value: { ok: false, denied: true, reason: "no_browser_open" } };
        if (name === "pi.browser.snapshot") {
          const frame = await rec.port.perform({ kind: "snapshot" }, rec.revision, ctx.abortSignal);
          rec.revision = frame.revision;
          const blocked = challenge(frame);
          if (blocked) return { value: { blocked: true, reason: blocked, title: cleanBrowserText(frame.title) } };
          return { value: sanitizeBrowserFrame(frame) };
        }
        if (!(await requireApproval(run, name, args, ctx.abortSignal))) return { value: { ok: false, denied: true, reason: "owner_denied" } };
        const kind = args.kind === "click" || args.kind === "type" ? args.kind : null;
        if (!kind) throw new RuntimeError("invalid_browser_action", "bad_request");
        const ref = asText(args.ref, "ref", 128);
        const action = kind === "click"
          ? { kind: "click" as const, ref }
          : { kind: "type" as const, ref, text: asText(args.text, "text", 2048) };
        const frame = await rec.port.perform(action, rec.revision, ctx.abortSignal);
        rec.revision = frame.revision;
        const blocked = challenge(frame);
        if (blocked) return { value: { blocked: true, reason: blocked, title: cleanBrowserText(frame.title) } };
        return { value: sanitizeBrowserFrame(frame) };
      } catch (error) {
        if (createdHere) {
          const b = browsers.get(run.id);
          if (b) {
            browsers.delete(run.id);
            await b.port.close().catch(() => {});
            rmSync(b.dir, { recursive: true, force: true });
          }
        }
        if (ctx.abortSignal.aborted) throw error;
        if (error instanceof RuntimeError || error instanceof ToolError) {
          return { value: { ok: false, denied: true, code: error.code, reason: error.message, error: safeErrorText(error) } };
        }
        return { value: { ok: false, error: safeErrorText(error) } };
      }
    }

    if (name === "pi.desktop.screen" || name === "pi.desktop.input") {
      if (!store.toolsPolicy().assistantDesktop) return { value: { ok: false, denied: true, reason: "desktop_disabled" } };
      if (!engines.desktop) return { value: { ok: false, denied: true, reason: "desktop_unavailable" } };
      let handle = desktops.get(run.id);
      let approvedThisCall = false;
      try {
        const parsedAction = name === "pi.desktop.input" ? parseDesktopInput(args) : null;
        if (!handle) {
          if (!(await requireApproval(run, name, args, ctx.abortSignal))) return { value: { ok: false, denied: true, reason: "owner_denied" } };
          approvedThisCall = true;
          const identity = Object.freeze({
            name: product.desktopPrefix + createHash("sha256").update(JSON.stringify([store.instanceId, ctx.execSessionId])).digest("hex").slice(0, 32),
            vmName: product.vmName, wslName: product.wslName,
          });
          handle = engines.desktop.create(identity, ctx.abortSignal);
          desktops.set(run.id, handle);
          try { await handle.ready(ctx.abortSignal); } catch (error) {
            desktops.delete(run.id);
            await handle.close().catch(() => {});
            throw error;
          }
        }
        const driver = handle.driver;
        if (driver.refresh) await driver.refresh(ctx.abortSignal, false);
        const focus = driver.inspect();
        if (name === "pi.desktop.screen") {
          checkFocus(focus);
          const screen = await driver.screen(focus.generation, ctx.abortSignal);
          return {
            value: {
              ...(focus.application ? { application: focus.application } : {}),
              ...(focus.title ? { title: focus.title } : {}),
              display: screen.display,
              elements: screen.elements,
            },
          };
        }
        const action = parsedAction!;
        checkFocus(focus, action);
        if (!approvedThisCall && !(await requireApproval(run, name, args, ctx.abortSignal))) {
          return { value: { ok: false, denied: true, reason: "owner_denied" } };
        }
        if (driver.refresh) await driver.refresh(ctx.abortSignal, true);
        const rechecked = driver.inspect();
        checkFocus(rechecked, action);
        if (rechecked.generation !== focus.generation) return { value: { ok: false, denied: true, reason: "focus_changed" } };
        return { value: await driver.input(action, rechecked.generation, ctx.abortSignal) };
      } catch (error) {
        if (ctx.abortSignal.aborted) throw error;
        if (error instanceof RuntimeError || error instanceof ToolError) {
          return { value: { ok: false, denied: true, code: error.code, reason: error.message, error: safeErrorText(error) } };
        }
        return { value: { ok: false, error: safeErrorText(error) } };
      }
    }

    if (name === hostAppDefinition.name) return invokeHostApp(args, ctx.abortSignal, () => store.toolsPolicy().hostControl,
      () => requireApproval(run, name, args, ctx.abortSignal));

    if (name === "pi.host.screen" || name === "pi.host.input") {
      if (!store.toolsPolicy().hostControl) return { value: { ok: false, denied: true, reason: "host_disabled" } };
      const driver = engines.host;
      if (!driver || driver.available?.() === false)
        return { value: { ok: false, denied: true, reason: "host_unavailable", permissionsGuide: hostPermissionsGuide } };
      let release: (() => void) | undefined;
      try {
        release = driver.reserve?.();
        if (driver.refresh) await driver.refresh(ctx.abortSignal, false);
        const focus = driver.inspect();
        if (name === "pi.host.screen") {
          checkFocus(focus);
          const screen = await driver.screen(focus.generation, ctx.abortSignal);
          return { value: { application: focus.application, title: focus.title, display: screen.display, elements: screen.elements } };
        }
        const action = parseInput(args, { allowScroll: true, allowClipboard: true });
        checkFocus(focus, action);
        if (!(await requireApproval(run, name, args, ctx.abortSignal))) return { value: { ok: false, denied: true, reason: "owner_denied" } };
        if (driver.refresh) await driver.refresh(ctx.abortSignal, true);
        const rechecked = driver.inspect();
        checkFocus(rechecked, action);
        if (rechecked.generation !== focus.generation) return { value: { ok: false, denied: true, reason: "focus_changed" } };
        return { value: await driver.input(action, rechecked.generation, ctx.abortSignal) };
      } catch (error) {
        if (ctx.abortSignal.aborted) throw error;
        const guide = error instanceof Error ? hostErrorGuide(error.message) : {};
        if (error instanceof RuntimeError || error instanceof ToolError) {
          return { value: { ok: false, denied: true, code: error.code, reason: error.message, error: safeErrorText(error), ...guide } };
        }
        return { value: { ok: false, error: safeErrorText(error), ...guide } };
      } finally {
        release?.();
      }
    }

    if (vault && VAULT_TOOL_NAMES.has(name)) {
      return invokeVaultTool(vault, name, args, ctx.abortSignal, async (summary, parameters) => {
        const res = await approvals.gate({ run, tool: name, summary, parameters, signal: ctx.abortSignal, forceConfirm: true });
        return res.approved;
      });
    }
    if (appRestart && name === APP_RESTART_TOOL_NAME) {
      return appRestart.invokeTool(ctx, run, args, async (summary, parameters) => {
        const res = await approvals.gate({ run, tool: name, summary, parameters, signal: ctx.abortSignal });
        return res.approved;
      });
    }

    throw new CompanyError("denied", "Unknown chat tool");
  }

  async function reconcilePolicy(policy: Readonly<{ builtinBrowser: boolean; assistantDesktop: boolean }>) {
    const tasks: Promise<unknown>[] = [];
    if (!policy.builtinBrowser && browsers.size) {
      for (const [id, b] of browsers) {
        browsers.delete(id);
        tasks.push(b.port.close().catch(() => {}).finally(() => rmSync(b.dir, { recursive: true, force: true })));
      }
    }
    if (!policy.assistantDesktop && desktops.size) {
      for (const [id, d] of desktops) {
        desktops.delete(id);
        tasks.push(d.close().catch(() => {}));
      }
    }
    if (tasks.length) await Promise.allSettled(tasks);
  }

  async function finishRun(runId: RunId) {
    const b = browsers.get(runId);
    if (b) {
      browsers.delete(runId);
      await b.port.close().catch(() => {});
      rmSync(b.dir, { recursive: true, force: true });
    }
    const d = desktops.get(runId);
    if (d) {
      desktops.delete(runId);
      await d.close().catch(() => {});
    }
  }

  async function close() {
    approvals.clearAll();
    const ids = new Set<RunId>([...browsers.keys(), ...desktops.keys()]);
    await Promise.allSettled([...ids].map(id => finishRun(id)));
  }

  return Object.freeze({
    chatDefinitionsFor, specialistHostTools, hasChatTool: (name: string) => chatToolNames.has(name),
    invokeChatTool, reconcilePolicy, finishRun, close,
  });
}
