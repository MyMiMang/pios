import type { UtcMillis } from "./organization.ts";

export type AssistantVaultKind = "mailbox" | "credential";

export type AssistantVaultEntryView = Readonly<{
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
  hasSecret: boolean;
  createdAt: UtcMillis;
  updatedAt: UtcMillis;
  lastTestedAt: UtcMillis | null;
  lastTestOk: boolean | null;
  lastError: string | null;
}>;

export type AssistantVaultEntryInput = Readonly<{
  id?: string;
  label: string;
  kind: AssistantVaultKind;
  email?: string | null;
  service?: string | null;
  username?: string | null;
  endpoint?: string | null;
  imapHost?: string | null;
  imapPort?: number | null;
  imapTls?: boolean;
  smtpHost?: string | null;
  smtpPort?: number | null;
  smtpTls?: boolean;
  proxyId?: string | null;
  notes?: string | null;
  secret?: string;
  clearSecret?: boolean;
}>;

export type AssistantVaultCommand = Readonly<
  | { kind: "vault.list" }
  | { kind: "vault.put"; entry: AssistantVaultEntryInput }
  | { kind: "vault.remove"; id: string }
  | { kind: "vault.test"; id: string }
>;

export type AssistantVaultReplies = {
  "vault.list": readonly AssistantVaultEntryView[];
  "vault.put": AssistantVaultEntryView;
  "vault.remove": Readonly<{ id: string; removed: true }>;
  "vault.test": AssistantVaultEntryView;
};

export function isVaultCommandName(name: string): boolean {
  const normalized = name.normalize("NFKC").replaceAll("__", ".").toLowerCase();
  return /^vault(?:\.|$)/.test(normalized);
}
