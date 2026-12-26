export type ReceiptTone = "ok" | "warn" | "muted";

export interface ReceiptGitPushFact {
  readonly badge: string;
  readonly detail: string | null;
  readonly tone: ReceiptTone;
  readonly shortCommit: string | null;
}

export interface ReceiptBundleFact {
  readonly label: string;
  readonly path: string | null;
  readonly tone: ReceiptTone;
}

export interface ReceiptOwnerActionFact {
  readonly label: string;
  readonly detail: string | null;
  readonly tone: ReceiptTone;
}

export interface ParsedCompletionReceipt {
  readonly title: string | null;
  readonly whatDone: string;
  readonly gitPush: ReceiptGitPushFact;
  readonly bundle: ReceiptBundleFact;
  readonly ownerAction: ReceiptOwnerActionFact;
  readonly rawText: string;
}

function clipCompact(raw: string, maxLen: number): string {
  const clean = raw.replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1)}…`;
}

function extractLabeledLine(lines: readonly string[], prefixes: readonly string[]): string | null {
  for (const rawLine of lines) {
    const line = rawLine.trim().replace(/^[-*•]\s*/, "");
    for (const prefix of prefixes) {
      const idx = line.indexOf(prefix);
      if (idx === 0) {
        const rest = line.slice(prefix.length).replace(/^[:：\s]+/, "").trim();
        if (rest) return rest;
      }
    }
  }
  return null;
}

function extractMissingItems(lines: readonly string[]): readonly string[] {
  const result: string[] = [];
  let inMissing = false;
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (/^(?:还差什么|缺失项)[:：]?/.test(trimmed)) {
      const inline = trimmed.replace(/^(?:还差什么|缺失项)[:：]\s*/, "").trim();
      if (inline && !/^(?:无|无缺失项|没有|无缺项)$/.test(inline)) {
        result.push(inline);
      }
      inMissing = true;
      continue;
    }
    if (inMissing) {
      if (/^[-*•]\s+/.test(trimmed)) {
        result.push(trimmed.replace(/^[-*•]\s+/, "").trim());
      } else if (/^[\u4e00-\u9fffA-Za-z0-9]+[:：]/.test(trimmed)) {
        inMissing = false;
      }
    }
  }
  return result;
}

function parseTitle(lines: readonly string[], fallbackTitle?: string): string | null {
  for (const rawLine of lines) {
    const m = rawLine.trim().match(/^【项目结项回执】(.+?)(?:（(?:小组直接交付|总控验收交付)）)?$/);
    if (m?.[1]?.trim()) return m[1].trim();
  }
  const fb = fallbackTitle?.trim();
  return fb ? fb : null;
}

function parseWhatDone(lines: readonly string[], fallbackTitle?: string): string {
  const labeled = extractLabeledLine(lines, ["结论", "做了什么", "交付内容", "完成情况"]);
  if (labeled) return clipCompact(labeled, 150);

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    if (/^【项目结项回执】/.test(trimmed)) continue;
    if (/^(?:代码与推送|离线包|还差什么|是否需要你操作)[:：]/.test(trimmed)) continue;
    if (/^[-*•]\s+/.test(trimmed)) continue;
    return clipCompact(trimmed, 150);
  }
  return fallbackTitle?.trim() ? `「${fallbackTitle.trim()}」已完成结项交付` : "已完成结项交付";
}

function parseGitPush(text: string, lines: readonly string[]): ReceiptGitPushFact {
  const line = extractLabeledLine(lines, ["代码与推送", "代码提交", "推没推 main", "代码推送", "Git 状态"]) ?? text;
  const cleanLine = line.replace(/`/g, "");
  const shortMatch = cleanLine.match(/短号\s*([0-9a-f]{6,12})/i)
    ?? cleanLine.match(/(?:提交|commit)[:：\s]*([0-9a-f]{7,40})/i)
    ?? cleanLine.match(/\bmain\s*[·:：]\s*([0-9a-f]{7,12})\b/i)
    ?? cleanLine.match(/^([0-9a-f]{7,40})\b/i);
  const rawCommit = shortMatch?.[1] ?? null;
  const shortCommit = rawCommit ? (rawCommit.length > 12 ? rawCommit.slice(0, 7) : rawCommit) : null;

  const extraParts: string[] = [];
  const aheadMatch = cleanLine.match(/本地领先\s*(\d+)\s*个提交/);
  if (aheadMatch?.[1]) extraParts.push(`领先 ${aheadMatch[1]} 提交`);
  const behindMatch = cleanLine.match(/本地落后\s*(\d+)\s*个提交/);
  if (behindMatch?.[1]) extraParts.push(`落后 ${behindMatch[1]} 提交`);
  const dirtyMatch = cleanLine.match(/还有\s*(\d+)\s*个文件未提交/);
  if (dirtyMatch?.[1]) extraParts.push(`${dirtyMatch[1]} 文件未提交`);
  const detail = extraParts.length > 0 ? extraParts.join(" · ") : null;

  if (/非代码仓库|不涉及推送/.test(cleanLine)) {
    return { badge: "非代码仓", detail: null, tone: "muted", shortCommit: null };
  }
  if (/未能确认|未能核对/.test(cleanLine)) {
    return {
      badge: shortCommit ? `待确认 · ${shortCommit}` : "未确认推送",
      detail,
      tone: "warn",
      shortCommit,
    };
  }
  if (/尚未.*推送|未推(?:送)?(?:至|到)?\s*(?:origin\/)?main/.test(cleanLine)) {
    return {
      badge: shortCommit ? `未推 main · ${shortCommit}` : "未推 main",
      detail,
      tone: "warn",
      shortCommit,
    };
  }
  if (/已推(?:送)?(?:至|到)?\s*(?:origin\/)?main/i.test(cleanLine)) {
    return {
      badge: shortCommit ? `已推 main · ${shortCommit}` : "已推 main",
      detail,
      tone: "ok",
      shortCommit,
    };
  }
  if (shortCommit) {
    return { badge: `提交 ${shortCommit}`, detail, tone: "muted", shortCommit };
  }
  return { badge: "未涉及代码推送", detail: null, tone: "muted", shortCommit: null };
}

function extractBundlePath(line: string): string | null {
  const cleanLine = line.replace(/`/g, "");
  const prefixed = cleanLine.match(/(?:找到本次离线包|只找到旧包|安装包路径|离线包路径)[:：]\s*([^\s（()）"'，。；;]+)/);
  if (prefixed?.[1]) return prefixed[1].trim();
  const absPath = cleanLine.match(/((?:\/|~\/)[^\s（()）"'，。；;]+\.(?:dmg|app|pkg|zip|tar\.gz|exe|AppImage))/i);
  if (absPath?.[1]) return absPath[1].trim();
  const appPath = cleanLine.match(/(\/Applications\/[^\s（()）"'，。；;]+)/);
  if (appPath?.[1]) return appPath[1].trim();
  return null;
}

function basenameOfPath(filePath: string): string {
  const normalized = filePath.replace(/\/+$/, "");
  const idx = normalized.lastIndexOf("/");
  return idx >= 0 ? normalized.slice(idx + 1) : normalized;
}

function parseBundle(text: string, lines: readonly string[]): ReceiptBundleFact {
  const line = extractLabeledLine(lines, ["离线安装包", "离线包", "包在哪", "安装包"]) ?? text;
  if (/不涉及离线打包|不涉及打包|无需打包/.test(line)) {
    return { label: "不涉及打包", path: null, tone: "muted" };
  }
  const path = extractBundlePath(line);
  const base = path ? basenameOfPath(path) : null;

  if (/只找到旧包|仅见旧包/.test(line)) {
    return { label: base ? `仅见旧包 · ${base}` : "仅见旧包", path, tone: "warn" };
  }
  if (/没有找到.*离线包|未找到.*离线包|缺少离线包/.test(line)) {
    return { label: "未找到离线包", path: null, tone: "warn" };
  }
  if (/找到本次离线包|新离线包已就绪|已换装/.test(line)) {
    return { label: base ? `${base} 已就绪` : "新包已就绪", path, tone: "ok" };
  }
  if (path) {
    return { label: base ?? path, path, tone: "ok" };
  }
  return { label: "不涉及打包", path: null, tone: "muted" };
}

function parseOwnerAction(
  lines: readonly string[],
  missingItems: readonly string[],
  bundle: ReceiptBundleFact,
): ReceiptOwnerActionFact {
  const line = extractLabeledLine(lines, ["是否需要你操作", "要不要动手", "需要你操作"]);
  if (line) {
    if (/请确认|补齐.*缺项|需要你(?:亲自)?(?:操作|处理|确认|拍板)|需老板/.test(line)) {
      return { label: "需确认补项", detail: clipCompact(line, 90), tone: "warn" };
    }
    if (/如需补推|如需.*请告知/.test(line)) {
      return { label: "无需操作", detail: "如需补推或补包可随时告知", tone: "muted" };
    }
    if (/无需你操作|无需操作|不用(?:你)?操作/.test(line)) {
      return {
        label: "无需操作",
        detail: bundle.tone === "ok" && bundle.path ? "新包已就绪，可按需换装" : null,
        tone: "ok",
      };
    }
    return { label: clipCompact(line, 40), detail: null, tone: "muted" };
  }
  if (missingItems.length > 0) {
    return {
      label: `有 ${missingItems.length} 项待补`,
      detail: clipCompact(missingItems[0]!, 80),
      tone: "warn",
    };
  }
  return { label: "无需操作", detail: null, tone: "ok" };
}

export function parseCompletionReceipt(
  rawText: string,
  fallbackTitle?: string,
): ParsedCompletionReceipt {
  const normalized = rawText.trim();
  const lines = normalized.split(/\r?\n/);
  const missingItems = extractMissingItems(lines);
  const title = parseTitle(lines, fallbackTitle);
  const whatDone = parseWhatDone(lines, title ?? fallbackTitle);
  const gitPush = parseGitPush(normalized, lines);
  const bundle = parseBundle(normalized, lines);
  const ownerAction = parseOwnerAction(lines, missingItems, bundle);
  return { title, whatDone, gitPush, bundle, ownerAction, rawText: normalized };
}
