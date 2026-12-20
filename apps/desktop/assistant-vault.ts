import { randomBytes } from "node:crypto";
import { existsSync, lstatSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CompanyError } from "../../packages/company/src/index.ts";
import { validPort, type AssistantVaultEntryInput, type AssistantVaultEntryView, type AssistantVaultKind } from "../../packages/contracts/src/index.ts";
import { assertWriter, createSecretBox, verifyChain, type Writer } from "../../packages/platform/src/index.ts";
import { RuntimeError } from "../../packages/runtime/src/index.ts";
import {
  assertSafeEmailAddress, assertSafeMailHost, listImapInbox, readImapMessage, sendSmtpMail, testImapConnection,
  type MailMessageDetail, type MailMessageSummary, type MailServerConfig, type OutboundMailInput,
} from "./assistant-mail.ts";

const MAX_ENTRIES = 64;
const ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{1,63}$/;

type StoredVaultEntry = {
  id: string;
  label: string;
  kind: AssistantVaultKind;
  email: string | null;
  service: string | null;
  username: string | null;
  endpoint: string | null;
  imapHost: string | null;
  imapPort: number | null;
  imapTls: boolean;
  smtpHost: string | null;
  smtpPort: number | null;
  smtpTls: boolean;
  proxyId: string | null;
  notes: string | null;
  createdAt: number;
  updatedAt: number;
  lastTestedAt: number | null;
  lastTestOk: boolean | null;
  lastError: string | null;
};

export type AgentVaultSummary = Readonly<{
  id: string;
  label: string;
  kind: AssistantVaultKind;
  email: string | null;
  service: string | null;
  username: string | null;
  notes: string | null;
  hasSecret: boolean;
  canReceiveMail: boolean;
  canSendMail: boolean;
}>;

function cleanOptionalText(raw: unknown, maxLen: number): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "string") throw new CompanyError("bad_request", "Invalid vault text field");
  const trimmed = raw.replace(/[\u0000-\u001f\u007f]/g, " ").trim();
  if (!trimmed) return null;
  if (trimmed.length > maxLen) throw new CompanyError("bad_request", "Vault text field too long");
  return trimmed;
}

function cleanOptionalPort(raw: unknown, fallback: number | null): number | null {
  if (raw === undefined || raw === null) return fallback;
  if (typeof raw !== "number" || !Number.isSafeInteger(raw) || raw < 1 || raw > 65535 || !validPort(raw)) {
    throw new CompanyError("bad_request", "Invalid mail server port");
  }
  return raw;
}

function safeErrorCode(error: unknown): string {
  if (error instanceof RuntimeError || error instanceof CompanyError) return error.code;
  return "unavailable";
}

export function createAssistantVaultService(writer: Writer) {
  const secrets = createSecretBox(writer, "assistant-vault");

  function filePath(): string {
    assertWriter(writer);
    return join(writer.root, "assistant-vault.json");
  }

  function loadAll(): StoredVaultEntry[] {
    const path = filePath();
    if (!existsSync(path)) return [];
    verifyChain(path);
    const st = lstatSync(path);
    if (st.isSymbolicLink() || !st.isFile() || st.size > 524_288) {
      throw new CompanyError("integrity_error", "Invalid assistant vault metadata");
    }
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    return Array.isArray(parsed) ? (parsed as StoredVaultEntry[]) : [];
  }

  function saveAll(items: readonly StoredVaultEntry[]): void {
    const path = filePath();
    verifyChain(path);
    if (existsSync(path)) {
      const st = lstatSync(path);
      if (st.isSymbolicLink() || !st.isFile()) throw new CompanyError("integrity_error", "Invalid assistant vault path");
    }
    const tmp = `${path}.${randomBytes(8).toString("hex")}.tmp`;
    verifyChain(tmp);
    writeFileSync(tmp, JSON.stringify(items, null, 2), { mode: 0o600 });
    try { renameSync(tmp, path); }
    catch (error) {
      try { unlinkSync(tmp); } catch { /* ignore */ }
      throw error;
    }
  }

  function toView(item: StoredVaultEntry, secretKeys: ReadonlySet<string>): AssistantVaultEntryView {
    return Object.freeze({
      id: item.id, label: item.label, kind: item.kind, email: item.email, service: item.service,
      username: item.username, endpoint: item.endpoint, imapHost: item.imapHost, imapPort: item.imapPort,
      imapTls: item.imapTls, smtpHost: item.smtpHost, smtpPort: item.smtpPort, smtpTls: item.smtpTls,
      proxyId: item.proxyId, notes: item.notes, hasSecret: secretKeys.has(item.id),
      createdAt: item.createdAt, updatedAt: item.updatedAt,
      lastTestedAt: item.lastTestedAt, lastTestOk: item.lastTestOk, lastError: item.lastError,
    });
  }

  async function list(signal?: AbortSignal): Promise<readonly AssistantVaultEntryView[]> {
    const items = loadAll();
    const keys = await secrets.keys(signal);
    return Object.freeze(items.map(item => toView(item, keys)));
  }

  async function put(input: AssistantVaultEntryInput, signal?: AbortSignal): Promise<AssistantVaultEntryView> {
    const label = cleanOptionalText(input.label, 120);
    if (!label) throw new CompanyError("bad_request", "Vault label is required");
    if (input.kind !== "mailbox" && input.kind !== "credential") {
      throw new CompanyError("bad_request", "Invalid vault entry kind");
    }
    const items = loadAll();
    let id = input.id !== undefined ? input.id.trim() : "";
    if (id) {
      if (!ID_RE.test(id)) throw new CompanyError("bad_request", "Invalid vault entry id");
    } else {
      id = "vault_" + randomBytes(8).toString("hex");
    }
    const idx = items.findIndex(item => item.id === id);
    if (idx < 0 && items.length >= MAX_ENTRIES) throw new CompanyError("conflict", "Assistant vault limit reached");
    const existing = idx >= 0 ? items[idx]! : null;

    let email: string | null = null;
    let imapHost: string | null = null;
    let imapPort: number | null = null;
    let imapTls = true;
    let smtpHost: string | null = null;
    let smtpPort: number | null = null;
    let smtpTls = true;
    let service: string | null = null;
    let endpoint: string | null = null;
    const username = cleanOptionalText(input.username, 160);
    const notes = cleanOptionalText(input.notes, 400);
    const proxyId = cleanOptionalText(input.proxyId, 64);

    if (input.kind === "mailbox") {
      const rawEmail = cleanOptionalText(input.email, 254);
      if (!rawEmail) throw new CompanyError("bad_request", "Mailbox email address is required");
      try { email = assertSafeEmailAddress(rawEmail); }
      catch { throw new CompanyError("bad_request", "Invalid email address"); }
      imapHost = cleanOptionalText(input.imapHost, 253);
      imapPort = cleanOptionalPort(input.imapPort, imapHost ? 993 : null);
      imapTls = input.imapTls ?? true;
      smtpHost = cleanOptionalText(input.smtpHost, 253);
      smtpPort = cleanOptionalPort(input.smtpPort, smtpHost ? 465 : null);
      smtpTls = input.smtpTls ?? true;
      if (!imapHost && !smtpHost) throw new CompanyError("bad_request", "Provide at least an IMAP or SMTP host");
      try {
        if (imapHost && imapPort) assertSafeMailHost(imapHost, imapPort, imapTls);
        if (smtpHost && smtpPort) assertSafeMailHost(smtpHost, smtpPort, smtpTls, !smtpTls);
      } catch {
        throw new CompanyError("bad_request", "Invalid mail server host or port");
      }
    } else {
      service = cleanOptionalText(input.service, 120);
      if (!service) throw new CompanyError("bad_request", "Service name is required");
      endpoint = cleanOptionalText(input.endpoint, 512);
    }

    if (input.clearSecret) {
      await secrets.remove(id, signal);
    } else if (typeof input.secret === "string" && input.secret.trim()) {
      if (input.secret.length > 4096) throw new CompanyError("bad_request", "Secret too long");
      await secrets.set(id, input.secret.trim(), signal);
    }

    const now = Date.now();
    const record: StoredVaultEntry = {
      id, label, kind: input.kind, email, service,
      username: username ?? (input.kind === "mailbox" ? email : null),
      endpoint, imapHost, imapPort, imapTls, smtpHost, smtpPort, smtpTls, proxyId, notes,
      createdAt: existing?.createdAt ?? now, updatedAt: now,
      lastTestedAt: existing?.lastTestedAt ?? null,
      lastTestOk: existing?.lastTestOk ?? null,
      lastError: existing?.lastError ?? null,
    };
    const next = [...items];
    if (idx >= 0) next[idx] = record;
    else next.push(record);
    saveAll(next);
    const keys = await secrets.keys(signal);
    return toView(record, keys);
  }

  async function remove(id: string, signal?: AbortSignal): Promise<Readonly<{ id: string; removed: true }>> {
    const items = loadAll();
    const next = items.filter(item => item.id !== id);
    if (next.length === items.length) throw new CompanyError("not_found", "Vault entry not found");
    saveAll(next);
    await secrets.remove(id, signal);
    return Object.freeze({ id, removed: true });
  }

  function resolveMailbox(mailboxId?: string): StoredVaultEntry {
    const mailboxes = loadAll().filter(item => item.kind === "mailbox");
    if (!mailboxes.length) throw new CompanyError("not_found", "No assistant mailbox configured");
    if (!mailboxId) return mailboxes[0]!;
    const match = mailboxes.find(item => item.id === mailboxId || item.email === mailboxId || item.label === mailboxId);
    if (!match) throw new CompanyError("not_found", "Assistant mailbox not found");
    return match;
  }

  async function requireSecret(id: string, signal?: AbortSignal): Promise<string> {
    const value = await secrets.get(id, signal);
    if (!value) throw new CompanyError("conflict", "Vault secret not configured");
    return value;
  }

  function mailConfigOf(entry: StoredVaultEntry, kind: "imap" | "smtp"): MailServerConfig {
    const host = kind === "imap" ? entry.imapHost : entry.smtpHost;
    const port = kind === "imap" ? entry.imapPort : entry.smtpPort;
    const useTls = kind === "imap" ? entry.imapTls : entry.smtpTls;
    if (!host || !port || !entry.email) throw new CompanyError("bad_request", `${kind.toUpperCase()} not configured`);
    return { host, port, tls: useTls, username: entry.username ?? entry.email, email: entry.email };
  }

  async function test(id: string, signal?: AbortSignal): Promise<AssistantVaultEntryView> {
    const items = loadAll();
    const idx = items.findIndex(item => item.id === id);
    if (idx < 0) throw new CompanyError("not_found", "Vault entry not found");
    const entry = items[idx]!;
    const now = Date.now();
    let ok = false;
    let errText: string | null = null;
    try {
      const secret = await requireSecret(entry.id, signal);
      if (entry.kind === "mailbox" && entry.imapHost) {
        await testImapConnection(mailConfigOf(entry, "imap"), secret, signal);
        ok = true;
      } else {
        ok = Boolean(secret);
      }
    } catch (error) {
      ok = false;
      errText = safeErrorCode(error);
    }
    const updated: StoredVaultEntry = { ...entry, lastTestedAt: now, lastTestOk: ok, lastError: errText };
    const next = [...items];
    next[idx] = updated;
    saveAll(next);
    const keys = await secrets.keys(signal);
    return toView(updated, keys);
  }

  async function listSummariesForAgent(signal?: AbortSignal): Promise<readonly AgentVaultSummary[]> {
    const items = loadAll();
    const keys = await secrets.keys(signal);
    return Object.freeze(items.map(item => Object.freeze({
      id: item.id, label: item.label, kind: item.kind, email: item.email,
      service: item.service, username: item.username, notes: item.notes,
      hasSecret: keys.has(item.id),
      canReceiveMail: item.kind === "mailbox" && Boolean(item.imapHost && keys.has(item.id)),
      canSendMail: item.kind === "mailbox" && Boolean(item.smtpHost && keys.has(item.id)),
    })));
  }

  async function listMail(
    mailboxId: string | undefined,
    options: Readonly<{ folder?: string; limit?: number; unreadOnly?: boolean }>,
    signal?: AbortSignal,
  ): Promise<Readonly<{ mailboxId: string; email: string; messages: readonly MailMessageSummary[] }>> {
    const entry = resolveMailbox(mailboxId);
    const secret = await requireSecret(entry.id, signal);
    const messages = await listImapInbox(mailConfigOf(entry, "imap"), secret, options, signal);
    return Object.freeze({ mailboxId: entry.id, email: entry.email!, messages });
  }

  async function readMail(
    mailboxId: string | undefined,
    uid: number,
    folder?: string,
    signal?: AbortSignal,
  ): Promise<MailMessageDetail & Readonly<{ mailboxId: string }>> {
    const entry = resolveMailbox(mailboxId);
    const secret = await requireSecret(entry.id, signal);
    const detail = await readImapMessage(mailConfigOf(entry, "imap"), secret, uid, folder, signal);
    return Object.freeze({ ...detail, mailboxId: entry.id });
  }

  async function sendMail(
    mailboxId: string | undefined,
    mail: OutboundMailInput,
    signal?: AbortSignal,
  ): Promise<Readonly<{ mailboxId: string; from: string; to: string; subject: string; accepted: true }>> {
    const entry = resolveMailbox(mailboxId);
    const secret = await requireSecret(entry.id, signal);
    const sent = await sendSmtpMail(mailConfigOf(entry, "smtp"), secret, mail, signal);
    return Object.freeze({ mailboxId: entry.id, from: entry.email!, to: sent.to, subject: sent.subject, accepted: true });
  }

  function hasMailbox(): boolean {
    try { return loadAll().some(item => item.kind === "mailbox"); }
    catch { return false; }
  }

  function mailboxSummariesSync(): readonly Readonly<{ id: string; label: string; email: string }>[] {
    try {
      return Object.freeze(loadAll()
        .filter(item => item.kind === "mailbox" && item.email)
        .map(item => Object.freeze({ id: item.id, label: item.label, email: item.email! })));
    } catch {
      return Object.freeze([]);
    }
  }

  return Object.freeze({
    list, put, remove, test, hasMailbox, mailboxSummariesSync,
    listSummariesForAgent, listMail, readMail, sendMail,
  });
}

export type AssistantVaultService = ReturnType<typeof createAssistantVaultService>;
