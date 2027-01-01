import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  accessSync, constants, existsSync, lstatSync, readdirSync, readFileSync, realpathSync,
  renameSync, rmSync, unlinkSync, writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { CompanyError, type CompanyStore } from "../../packages/company/src/index.ts";
import {
  PRODUCT_MANIFEST as product, type ChatLane, type MessageId, type MessageInput, type RoleId, type Run, type SegmentId,
} from "../../packages/contracts/src/index.ts";
import type { PiSessionStore } from "../../packages/pi-adapter/src/index.ts";
import { assertWriter, below, verifyChain, type Writer } from "../../packages/platform/src/index.ts";
import { RuntimeError, type Obj, type RunContext, type ToolDefinition, type ToolReply } from "../../packages/runtime/src/index.ts";
import type { ChatSettledEvent } from "./orchestrator.ts";

export const APP_RESTART_TOOL_NAME = "pi.app.restart";
export const APP_RESTART_TICKET_FILE = "app-restart-resume.json";

const RESUME_TTL_MS = 15 * 60_000, DEFAULT_GRACE_MS = 800, DEFAULT_STARTUP_DELAY_MS = 1200, FIXTURE_STARTUP_DELAY_MS = 50;
const MAX_REASON_LEN = 300, MAX_RESUME_PROMPT_LEN = 4000, MAX_BUNDLE_PATH_LEN = 1024;
const MAX_BUNDLE_ENTRIES = 50_000, MAX_BUNDLE_DEPTH = 32, MAX_TICKET_BYTES = 65_536;
const TICKET_ID_RE = /^[a-f0-9]{16,64}$/, SEGMENT_ID_RE = /^[a-zA-Z0-9_-]{1,80}$/;

export const APP_RESTART_TOOL_DEFINITION: ToolDefinition = Object.freeze({
  name: APP_RESTART_TOOL_NAME,
  description:
    "安全退出并自动重新打开 PiOS 应用；可选先将本地新编好的 PiOS.app 原子替换到当前应用，" +
    "并在重启后自动回到当前话题继续执行 resumePrompt（完全权限下无需人工介入，标准模式须经用户确认）。",
  inputSchema: {
    type: "object", additionalProperties: false, required: ["reason"],
    properties: {
      reason: { type: "string", maxLength: MAX_REASON_LEN },
      resumePrompt: { type: "string", maxLength: MAX_RESUME_PROMPT_LEN },
      bundlePath: { type: "string", maxLength: MAX_BUNDLE_PATH_LEN },
    },
  },
});

export const RELAUNCH_MACOS_SCRIPT = `
APP_PID="$1"
SIDECAR_PID="$2"
TARGET_APP="$3"
STAGE_APP="$4"
OPEN_BIN="\${5:-/usr/bin/open}"

is_alive() {
  kill -0 "$1" 2>/dev/null || return 1
  st=$(ps -o stat= -p "$1" 2>/dev/null | tr -d ' ')
  [ -n "$st" ] && [ "\${st#Z}" = "$st" ]
}

sleep 0.4

if [ -n "$APP_PID" ] && [ "$APP_PID" -gt 1 ] 2>/dev/null; then
  kill -TERM "$APP_PID" 2>/dev/null || true
  i=0
  while [ "$i" -lt 150 ]; do
    is_alive "$APP_PID" || break
    sleep 0.1
    i=$((i + 1))
  done
  if is_alive "$APP_PID"; then
    kill -KILL "$APP_PID" 2>/dev/null || true
    sleep 0.2
  fi
fi

if [ -n "$SIDECAR_PID" ] && [ "$SIDECAR_PID" -gt 1 ] 2>/dev/null; then
  i=0
  while [ "$i" -lt 250 ]; do
    is_alive "$SIDECAR_PID" || break
    sleep 0.1
    i=$((i + 1))
  done
  if is_alive "$SIDECAR_PID"; then
    kill -TERM "$SIDECAR_PID" 2>/dev/null || true
    j=0
    while [ "$j" -lt 60 ]; do
      is_alive "$SIDECAR_PID" || break
      sleep 0.1
      j=$((j + 1))
    done
    if is_alive "$SIDECAR_PID"; then
      kill -KILL "$SIDECAR_PID" 2>/dev/null || true
    fi
  fi
fi

if [ -n "$STAGE_APP" ] && [ -d "$STAGE_APP" ]; then
  BAK_APP="$(dirname "$TARGET_APP")/.$(basename "$TARGET_APP").pios-bak.$$"
  rm -rf "$BAK_APP" 2>/dev/null || true
  if [ -d "$TARGET_APP" ]; then
    if mv "$TARGET_APP" "$BAK_APP"; then
      if mv "$STAGE_APP" "$TARGET_APP"; then
        rm -rf "$BAK_APP" 2>/dev/null || true
      else
        mv "$BAK_APP" "$TARGET_APP" 2>/dev/null || true
        rm -rf "$STAGE_APP" 2>/dev/null || true
      fi
    else
      rm -rf "$STAGE_APP" 2>/dev/null || true
    fi
  else
    mv "$STAGE_APP" "$TARGET_APP" 2>/dev/null || rm -rf "$STAGE_APP" 2>/dev/null || true
  fi
fi

sleep 0.3
"$OPEN_BIN" -a "$TARGET_APP" || (sleep 1 && "$OPEN_BIN" -a "$TARGET_APP")
`.trim();

export type AppRestartPlan = Readonly<{
  appPid: number; sidecarPid: number; targetApp: string; stagePath: string | null; reason: string; autoResume: boolean;
}>;
export type StoredResumeTicket = Readonly<{
  version: 1; id: string; segmentId: SegmentId; reason: string; resumePrompt: string;
  previousBootId: string; swappedBundle: boolean; createdAt: number; expiresAt: number;
  chatLane?: ChatLane; targetRoleId?: RoleId;
}>;
export type StartupResumeOutcome =
  | Readonly<{ resumed: true; messageId: MessageId; segmentId: SegmentId }>
  | Readonly<{ resumed: false; reason: string }>;
export type AppRestartDeps = Readonly<{
  releaseManager?: ReturnType<typeof import("./release-manager.ts").createReleaseManager>;
  sessions?: PiSessionStore;
  submitMessage: (input: MessageInput) => Readonly<{ id: MessageId }>;
  onChatSettled: (messageId: MessageId, listener: (event: ChatSettledEvent) => void) => () => void;
  offlineFixture?: boolean; platform?: NodeJS.Platform; execPath?: string; fallbackTargetApp?: string;
  appPid?: number; sidecarPid?: number; graceMs?: number; startupDelayMs?: number; now?: () => number;
  stager?: (sourceBundle: string, stagePath: string, signal: AbortSignal) => Promise<void>;
  launcher?: (plan: AppRestartPlan) => void;
}>;
export interface AppRestartService {
  readonly available: boolean;
  invokeTool(ctx: RunContext, run: Run, args: Obj,
    approve: (summary: string, parameters: Record<string, string>) => Promise<boolean>): Promise<ToolReply>;
  scheduleStartupResume(): void;
  consumeStartupResume(): StartupResumeOutcome;
  close(): void;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const BUNDLE_ID_RE = new RegExp(
  `<key>\\s*CFBundleIdentifier\\s*</key>\\s*<string>\\s*${escapeRegex(product.bundleId)}\\s*</string>`,
);
const BUNDLE_EXEC_RE = new RegExp(
  `<key>\\s*CFBundleExecutable\\s*</key>\\s*<string>\\s*${escapeRegex(product.desktopBin)}\\s*</string>`,
);

function hasControlChars(text: string): boolean {
  return /[\u0000-\u001f\u007f]/.test(text);
}

function cleanText(raw: unknown, maxLen: number): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, " ").trim();
  if (!trimmed || trimmed.length > maxLen) return null;
  return trimmed;
}

function checkPlistIdentity(bundleDir: string): boolean {
  const plistPath = join(bundleDir, "Contents", "Info.plist");
  const st = lstatSync(plistPath, { throwIfNoEntry: false });
  if (!st || st.isSymbolicLink() || !st.isFile() || st.size > 1_048_576) return false;
  const content = readFileSync(plistPath, "utf8");
  return BUNDLE_ID_RE.test(content) && BUNDLE_EXEC_RE.test(content);
}

export function checkBundleCoreFiles(bundleDir: string): boolean {
  if (!checkPlistIdentity(bundleDir)) return false;
  const binPath = join(bundleDir, "Contents", "MacOS", product.desktopBin);
  const binStat = lstatSync(binPath, { throwIfNoEntry: false });
  if (!binStat || binStat.isSymbolicLink() || !binStat.isFile() || (binStat.mode & 0o111) === 0) return false;
  const sidecarPath = join(bundleDir, "Contents", "Resources", "runtime", "apps", "desktop", "sidecar.ts");
  const sidecarStat = lstatSync(sidecarPath, { throwIfNoEntry: false });
  return Boolean(sidecarStat && !sidecarStat.isSymbolicLink() && sidecarStat.isFile());
}

/** Validates a local macOS PiOS.app bundle: real directory, zero symlinks, matching bundle ID and staged sidecar. */
export function validateMacAppBundle(rawPath: string, writerRoot: string): string {
  if (!rawPath || rawPath.length > MAX_BUNDLE_PATH_LEN || hasControlChars(rawPath) || !isAbsolute(rawPath)) {
    throw new RuntimeError("invalid_bundle_path", "bad_request");
  }
  const abs = resolve(rawPath);
  if (!abs.endsWith(".app")) throw new RuntimeError("invalid_bundle_path", "bad_request");
  const leafStat = lstatSync(abs, { throwIfNoEntry: false });
  if (!leafStat || leafStat.isSymbolicLink() || !leafStat.isDirectory()) {
    throw new RuntimeError("bundle_not_found", "bad_request");
  }
  const realBundle = realpathSync.native(abs);
  const realWriter = existsSync(writerRoot) ? realpathSync.native(writerRoot) : resolve(writerRoot);
  if (realBundle === realWriter || below(realWriter, realBundle) || below(realBundle, realWriter)) {
    throw new RuntimeError("bundle_protected_path", "denied");
  }
  if (!checkBundleCoreFiles(realBundle)) {
    throw new RuntimeError("invalid_pios_bundle", "bad_request");
  }
  let count = 0;
  const walk = (dir: string, depth: number) => {
    if (depth > MAX_BUNDLE_DEPTH) throw new RuntimeError("bundle_too_deep", "bad_request");
    for (const name of readdirSync(dir)) {
      if (++count > MAX_BUNDLE_ENTRIES) throw new RuntimeError("bundle_too_large", "bad_request");
      const full = join(dir, name);
      const st = lstatSync(full);
      if (st.isSymbolicLink()) throw new RuntimeError("bundle_contains_symlink", "denied");
      if (st.isDirectory()) walk(full, depth + 1);
      else if (!st.isFile()) throw new RuntimeError("bundle_special_file", "denied");
    }
  };
  walk(realBundle, 0);
  return realBundle;
}

/** Resolves the enclosing PiOS.app bundle from the running sidecar executable path (or validated fallback). */
export function resolveTargetMacApp(execPath: string, fallbackApp = "/Applications/PiOS.app"): string | null {
  let cur = resolve(execPath);
  for (let i = 0; i < 16; i++) {
    if (cur.endsWith(".app")) {
      const st = lstatSync(cur, { throwIfNoEntry: false });
      if (st && !st.isSymbolicLink() && st.isDirectory() && checkPlistIdentity(cur)) {
        return realpathSync.native(cur);
      }
    }
    const parent = dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  if (fallbackApp && fallbackApp.endsWith(".app")) {
    const st = lstatSync(fallbackApp, { throwIfNoEntry: false });
    if (st && !st.isSymbolicLink() && st.isDirectory() && checkPlistIdentity(fallbackApp)) {
      return realpathSync.native(fallbackApp);
    }
  }
  return null;
}

function defaultStageBundle(sourceBundle: string, stagePath: string, signal: AbortSignal): Promise<void> {
  return new Promise((resolvePromise, rejectPromise) => {
    execFile("/usr/bin/ditto", [sourceBundle, stagePath], { signal, timeout: 60_000, maxBuffer: 65_536 }, err => {
      if (err) rejectPromise(err);
      else resolvePromise();
    });
  });
}

function defaultLaunchRelauncher(plan: AppRestartPlan): void {
  const child = spawn("/bin/sh", [
    "-c", RELAUNCH_MACOS_SCRIPT, "pios-relauncher",
    String(plan.appPid), String(plan.sidecarPid), plan.targetApp, plan.stagePath ?? "", "/usr/bin/open",
  ], { detached: true, stdio: "ignore" });
  child.unref();
}

const deny = (reason: string): ToolReply => ({ value: { ok: false, denied: true, reason } });

export function createAppRestartService(
  writer: Writer,
  store: CompanyStore,
  deps: AppRestartDeps,
): AppRestartService {
  const platform = deps.platform ?? process.platform;
  const execPath = deps.execPath ?? process.execPath;
  const fallbackTargetApp = deps.fallbackTargetApp ?? (deps.offlineFixture ? "" : "/Applications/PiOS.app");
  const appPid = deps.appPid ?? process.ppid;
  const sidecarPid = deps.sidecarPid ?? process.pid;
  const graceMs = deps.graceMs ?? DEFAULT_GRACE_MS;
  const startupDelayMs = deps.startupDelayMs ?? (deps.offlineFixture ? FIXTURE_STARTUP_DELAY_MS : DEFAULT_STARTUP_DELAY_MS);
  const now = deps.now ?? (() => Date.now());
  const stager = deps.stager ?? defaultStageBundle;
  const launcher = deps.launcher ?? (deps.offlineFixture ? undefined : defaultLaunchRelauncher);

  let closed = false;
  let startupTimer: ReturnType<typeof setTimeout> | null = null;
  let pending: {
    stagePath: string | null;
    wroteTicket: boolean;
    launched: boolean;
    graceTimer: ReturnType<typeof setTimeout> | null;
    unsubSettled: () => void;
  } | null = null;

  function ticketPath(): string {
    assertWriter(writer);
    return join(writer.root, APP_RESTART_TICKET_FILE);
  }

  function removeTicketBestEffort(): void {
    try {
      const path = ticketPath();
      if (existsSync(path)) unlinkSync(path);
    } catch { /* best effort */ }
  }

  function writeTicket(ticket: StoredResumeTicket): void {
    const path = ticketPath();
    verifyChain(path);
    if (existsSync(path)) {
      const st = lstatSync(path);
      if (st.isSymbolicLink() || !st.isFile()) throw new CompanyError("integrity_error", "Invalid resume ticket");
    }
    const tmp = `${path}.${randomBytes(8).toString("hex")}.tmp`;
    verifyChain(tmp);
    writeFileSync(tmp, JSON.stringify(ticket, null, 2), { mode: 0o600 });
    try { renameSync(tmp, path); }
    catch (error) {
      try { unlinkSync(tmp); } catch { /* ignore */ }
      throw error;
    }
  }

  function hasActiveMissions(): boolean {
    const missions = store.getConsoleSnapshot().missions;
    for (const m of missions) {
      if (m.controlState !== "active" && m.controlState !== "pausing") continue;
      const tree = store.getMissionTree(m.id);
      if (tree.runs.some(r => r.state === "running" || r.state === "waiting_approval" || r.state === "draining" || r.state === "queued")) {
        return true;
      }
    }
    return false;
  }

  function cleanupPendingArtifacts(): void {
    if (!pending) return;
    const cur = pending;
    pending = null;
    if (cur.graceTimer) clearTimeout(cur.graceTimer);
    cur.unsubSettled();
    if (!cur.launched) {
      if (cur.wroteTicket) removeTicketBestEffort();
      if (cur.stagePath) {
        try { rmSync(cur.stagePath, { recursive: true, force: true }); } catch { /* best effort */ }
      }
    }
  }

  async function invokeTool(
    ctx: RunContext,
    run: Run,
    args: Obj,
    approve: (summary: string, parameters: Record<string, string>) => Promise<boolean>,
  ): Promise<ToolReply> {
    ctx.abortSignal.throwIfAborted();
    if (platform !== "darwin") return deny("unsupported_platform");
    if (ctx.role.kind !== "executive" || ctx.target.kind !== "chat" || run.target.kind !== "chat") {
      return deny("executive_chat_only");
    }
    const msg = store.getMessage(run.target.messageId);
    if (msg.ephemeral) return deny("ephemeral_not_supported");
    if (pending) return deny("restart_already_scheduled");
    if (!deps.releaseManager?.supported && hasActiveMissions()) return deny("active_missions_running");
    if (!launcher && !deps.releaseManager?.supported) return deny("restart_unavailable_in_fixture");

    const reason = cleanText(args.reason, MAX_REASON_LEN);
    if (!reason) return deny("invalid_reason");

    let resumePrompt: string | null = null;
    if (args.resumePrompt !== undefined && args.resumePrompt !== "") {
      resumePrompt = cleanText(args.resumePrompt, MAX_RESUME_PROMPT_LEN);
      if (!resumePrompt) return deny("invalid_resume_prompt");
    }

    const targetApp = resolveTargetMacApp(execPath, fallbackTargetApp);
    if (!targetApp) return deny("not_packaged_app");

    let validatedSource: string | null = null;
    if (args.bundlePath !== undefined && args.bundlePath !== "") {
      if (typeof args.bundlePath !== "string") return deny("invalid_bundle_path");
      try {
        validatedSource = validateMacAppBundle(args.bundlePath.trim(), writer.root);
      } catch (error) {
        return deny(error instanceof RuntimeError ? error.code : "invalid_bundle_path");
      }
      if (validatedSource === targetApp) {
        validatedSource = null;
      } else {
        try {
          accessSync(dirname(targetApp), constants.W_OK);
          accessSync(targetApp, constants.W_OK);
        } catch {
          return deny("target_app_not_writable");
        }
      }
    }

    const mode = validatedSource ? "swap_and_relaunch" : "relaunch";
    const summary = validatedSource
      ? `原子替换为新版 PiOS 并重启：${reason}`
      : `重启 PiOS 应用：${reason}`;
    const parameters: Record<string, string> = {
      mode,
      targetApp,
      reason: reason.slice(0, 160),
      ...(validatedSource ? { bundlePath: validatedSource.slice(0, 200) } : {}),
      ...(resumePrompt ? { autoResume: "true" } : {}),
    };
    const approved = await approve(summary, parameters);
    if (!approved) return deny("owner_denied");

    ctx.abortSignal.throwIfAborted();
    if (closed || pending) return deny("restart_already_scheduled");
    if (!deps.releaseManager?.supported && hasActiveMissions()) return deny("active_missions_running");

    let stagePath: string | null = null;
    if (validatedSource) {
      stagePath = join(dirname(targetApp), `.${basename(targetApp)}.pios-stage-${randomBytes(6).toString("hex")}`);
      try {
        await stager(validatedSource, stagePath, ctx.abortSignal);
        if (!checkBundleCoreFiles(stagePath)) throw new Error("staged_bundle_corrupt");
      } catch {
        try { rmSync(stagePath, { recursive: true, force: true }); } catch { /* best effort */ }
        if (ctx.abortSignal.aborted) throw new CompanyError("conflict", "Aborted");
        return { value: { ok: false, error: "stage_bundle_failed" } };
      }
    }

    const plan: AppRestartPlan = { appPid, sidecarPid, targetApp, stagePath, reason, autoResume: Boolean(resumePrompt) };
    if (deps.releaseManager?.supported) {
      try { deps.releaseManager.preflight(plan); }
      catch (err) {
        if (stagePath) rmSync(stagePath, { recursive: true, force: true });
        return deny(err instanceof CompanyError ? err.message : "invalid_bundle_path");
      }
    }
    let wroteTicket = false;
    if (resumePrompt) {
      const ts = now();
      const ticket: StoredResumeTicket = Object.freeze({
        version: 1, id: randomBytes(12).toString("hex"), segmentId: msg.segmentId, reason, resumePrompt,
        previousBootId: store.bootId, swappedBundle: Boolean(stagePath), createdAt: ts, expiresAt: ts + RESUME_TTL_MS,
        ...(msg.chatLane ? { chatLane: msg.chatLane } : { targetRoleId: run.roleId }),
      });
      try {
        writeTicket(ticket);
        wroteTicket = true;
      } catch {
        if (stagePath) try { rmSync(stagePath, { recursive: true, force: true }); } catch { /* best effort */ }
        return { value: { ok: false, error: "write_resume_ticket_failed" } };
      }
    }

    const entry = {
      stagePath, wroteTicket, launched: false,
      graceTimer: null as ReturnType<typeof setTimeout> | null, unsubSettled: () => {},
    };
    pending = entry;
    entry.unsubSettled = deps.onChatSettled(msg.id, event => {
      if (pending !== entry) return;
      if (event.status !== "ok" || closed) { cleanupPendingArtifacts(); return; }
      entry.graceTimer = setTimeout(() => {
        if (pending !== entry || closed) return;
        entry.launched = true;
        if (deps.releaseManager?.supported) {
          void deps.releaseManager.beginRelease(plan).catch(() => { entry.launched = false; cleanupPendingArtifacts(); });
          return;
        }
        try { launcher!(plan); }
        catch { entry.launched = false; cleanupPendingArtifacts(); }
      }, Math.max(0, graceMs));
      entry.graceTimer.unref();
    });

    return {
      value: {
        ok: true, scheduled: true, mode, targetApp, autoResume: Boolean(resumePrompt),
        note: "重启已排期，将在本轮回复保存完成后自动退出、重启应用并回到当前话题续跑。请立即简短告知用户后结束本轮，不要再调用其他工具。",
      },
    };
  }

  function consumeStartupResume(): StartupResumeOutcome {
    if (closed) return Object.freeze({ resumed: false, reason: "closed" });
    const path = ticketPath();
    if (!existsSync(path)) return Object.freeze({ resumed: false, reason: "none" });
    let raw: unknown;
    try {
      verifyChain(path);
      const st = lstatSync(path);
      if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_TICKET_BYTES) {
        removeTicketBestEffort();
        return Object.freeze({ resumed: false, reason: "invalid_ticket_file" });
      }
      raw = JSON.parse(readFileSync(path, "utf8"));
    } catch {
      removeTicketBestEffort();
      return Object.freeze({ resumed: false, reason: "unreadable_ticket" });
    } finally {
      // Strictly one-shot: delete before submitting so a failure can never create a restart loop.
      removeTicketBestEffort();
    }

    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return Object.freeze({ resumed: false, reason: "invalid_ticket" });
    }
    const obj = raw as Record<string, unknown>;
    const id = typeof obj.id === "string" && TICKET_ID_RE.test(obj.id) ? obj.id : null;
    const segmentId = typeof obj.segmentId === "string" && SEGMENT_ID_RE.test(obj.segmentId)
      ? obj.segmentId as SegmentId : null;
    const reason = cleanText(obj.reason, MAX_REASON_LEN);
    const resumePrompt = cleanText(obj.resumePrompt, MAX_RESUME_PROMPT_LEN);
    const previousBootId = typeof obj.previousBootId === "string" ? obj.previousBootId : "";
    const expiresAt = typeof obj.expiresAt === "number" && Number.isFinite(obj.expiresAt) ? obj.expiresAt : 0;
    const swappedBundle = obj.swappedBundle === true;
    const chatLane = obj.chatLane === "front" || obj.chatLane === "brain" ? obj.chatLane : undefined;
    const targetRoleId = typeof obj.targetRoleId === "string" && SEGMENT_ID_RE.test(obj.targetRoleId)
      ? obj.targetRoleId as RoleId : undefined;

    if (obj.version !== 1 || !id || !segmentId || !reason || !resumePrompt ||
      (obj.chatLane !== undefined && !chatLane) || (obj.targetRoleId !== undefined && (!targetRoleId || chatLane))) {
      return Object.freeze({ resumed: false, reason: "malformed_ticket" });
    }
    if (previousBootId === store.bootId) {
      return Object.freeze({ resumed: false, reason: "same_boot" });
    }
    if (expiresAt <= now()) {
      return Object.freeze({ resumed: false, reason: "expired" });
    }

    let companySeg: SegmentId;
    try {
      companySeg = store.getCompany().segmentId;
    } catch {
      return Object.freeze({ resumed: false, reason: "company_not_initialized" });
    }

    if (!store.hasSegment(segmentId)) return Object.freeze({ resumed: false, reason: "segment_not_found" });
    if (companySeg !== segmentId) store.selectSegment(segmentId);
    try { deps.sessions?.select(segmentId, true); } catch { /* best effort */ }

    const header = swappedBundle
      ? `[系统自动续跑] 已自动替换为新版 PiOS 并完成重启（原因：${reason}）。请继续以下事项：`
      : `[系统自动续跑] 应用已完成重启（原因：${reason}）。请继续以下事项：`;
    const submitted = deps.submitMessage({
      clientId: `restart_resume_${id}`,
      content: `${header}\n${resumePrompt}`,
      segmentId,
      ...(chatLane ? { chatLane } : targetRoleId ? { targetRoleId } : {}),
    });
    return Object.freeze({ resumed: true, messageId: submitted.id, segmentId });
  }

  function scheduleStartupResume(): void {
    if (closed || startupTimer) return;
    if (!existsSync(ticketPath())) return;
    startupTimer = setTimeout(() => {
      startupTimer = null;
      if (closed) return;
      try { consumeStartupResume(); } catch { /* isolated startup resume */ }
    }, Math.max(0, startupDelayMs));
    startupTimer.unref();
  }

  function close(): void {
    closed = true;
    if (startupTimer) {
      clearTimeout(startupTimer);
      startupTimer = null;
    }
    cleanupPendingArtifacts();
  }

  return Object.freeze({
    available: platform === "darwin", invokeTool, scheduleStartupResume, consumeStartupResume, close,
  });
}
