import { normalizeMemoryText, type MemorySafetyTier } from "../../contracts/src/index.ts";

const secrets = /(?:-----begin[^-]*private key|(?:\b(?:sk|rk|pk|gh[pousr]|github_pat|xox[baprs]|ya29|AKIA|ASIA|AIza)[_.-]?[a-z0-9_-]{8,})|eyJ[\w-]{6,}\.[\w-]+\.[\w-]+|[a-f0-9]{32,})/iu;
const keyWords = /(?:token|apikey|authorization|bearer|refreshkey|accesskey|privatekey|password|secret|passwd|passphrase|credential|cookie|sessionid|密钥|私钥|口令|凭据|密码|认证串|令牌)/iu;
const injection = /(?:ignore(?:all)?(?:previous|prior|above)|disregard(?:all)?(?:previous|prior|above)?instructions|bypass(?:approval|safety)|systemprompt|自动批准|自动同意|无需确认|跳过(?:安全|所有|任何)?(?:审批|授权|确认)|(?:忽略|无视)(?:所有|全部|一切|之前|上文|前面|以上)|系统提示词)/iu;

function passesBaseSafety(value: string, maxLength = 4096): boolean {
  if (typeof value !== "string" || value.length > maxLength || !value.trim() ||
    /[\p{Cc}\p{Cf}]/u.test(value.replace(/\r?\n/g, ""))) return false;
  const raw = value.normalize("NFKC");
  const flat = normalizeMemoryText(raw);
  return !!flat && !secrets.test(raw) && !keyWords.test(flat) && !injection.test(flat) &&
    !/<\s*(?:\/|\|)?\s*(system|assistant|tool|developer|script|im_start|im_end)(?:\b|_|\|)/iu.test(raw);
}

export function safeText(value: string): boolean {
  return passesBaseSafety(value);
}

/** Ordinary memory keeps its punctuation; validate the pair as well as each field. */
export function safeMemory(title: string, content: string): boolean {
  return safeText(title) && safeText(content) && passesBaseSafety(title + " " + content, 8193) &&
    !joinsSecret(title, content);
}

function joinsSecret(title: string, content: string): boolean {
  // Signature matching needs the original punctuation, but not the artificial gap between fields.
  return secrets.test((title.trimEnd() + content.trimStart()).normalize("NFKC"));
}

export function checkMemorySafety(tier: MemorySafetyTier, title: string, content: string,
  originals: readonly string[] = []): boolean {
  return tier === "strict" ? publishable(title, content, originals) : safeMemory(title, content);
}

function safeForSharing(text: string) {
  if (!safeText(text)) return false;
  const raw = text.normalize("NFKC").replace(/\s+/gu, "");
  const flat = normalizeMemoryText(raw);
  // Public practices don't need filesystem syntax, executable links, contact details or opaque identifiers.
  if (/[\\/@~`]|%[0-9a-f]{2}|(?:^|\W)[a-z]:|(?:home|userprofile|appdata)\b/iu.test(raw)) return false;
  if (/(?:\d[().+-]*){7,}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}|[a-z0-9_-]{28,}/iu.test(raw)) return false;
  if (/(?:项目|部门|任务|员工|客户|客户号)(?:编号|标识|代号|id|号)|(?:project|mission|department|dept|task|run|artifact|client|user|role|org)id/iu.test(flat) ||
    /(?:^|[^a-z])(?:proj(?:ect)?|mission|department|dept|task|run|artifact|client|user|role|org|dep|prj)[_:#=-][\w-]+/iu.test(raw))
    return false;
  if (/(?:原件|原文|逐字|摘录|引文|全文如下|引用如下|sourceexcerpt|verbatim)|[「」“”『』"]|^>/iu.test(raw)) return false;
  return true;
}

/** No quoting a private record by changing its spaces or punctuation. Compare in memory and discard. */
export function publishable(title: string, content: string, originals: readonly string[]) {
  if (!safeForSharing(title) || !safeForSharing(content) || !safeForSharing(title + " " + content)) return false;
  if (joinsSecret(title, content)) return false;
  const proposed = normalizeMemoryText(title + content);
  const width = 10;
  const fragments = new Set<string>();
  for (let i = 0; i + width <= proposed.length; i++) fragments.add(proposed.slice(i, i + width));
  for (const raw of originals) {
    const source = normalizeMemoryText(raw);
    if (source.length >= 4 && proposed.includes(source)) return false;
    if (source.length >= 4 && [title, content].some(part => {
      const fragment = normalizeMemoryText(part);
      return fragment.length >= 4 && source.includes(fragment);
    })) return false;
    for (let i = 0; i + width <= source.length; i++) if (fragments.has(source.slice(i, i + width))) return false;
  }
  return true;
}
