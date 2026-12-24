import { normalizeMemoryText } from "../../contracts/src/learning.ts";

type Text = { title: string; content: string };
type Entry = Text & { updatedAt: number };
const segmenter = new Intl.Segmenter("zh", { granularity: "word" });
const stop = new Set(["的", "了", "请", "再", "要", "会", "把", "和", "与", "及", "都", "中", "里", "以后", "今后",
  "the", "a", "an", "of", "and", "or", "to", "in", "on", "for", "is", "it", "please", "then"]);
const negative = /不要(?:再)?|不再|严禁|禁止|不得|避免|停止|取消|不允许|不可|不保留|不使用|\b(?:do not|don't|must not|never|avoid|stop|disable|forbid|no longer)\b/iu;
const sentences = /[\n。！？；!?;]+|\.(?=\s|$)/u;

function wording(value: string) {
  return value.normalize("NFKC").toLowerCase()
    .replace(/核验|核查|检查|校核|校验|复核/gu, "核对")
    .replace(/撰写|编写|书写/gu, "写")
    .replace(/优先使用|优先采用|优先选用/gu, "优先用")
    .replace(/采用|使用|选用/gu, "用")
    .replace(/数据来源|资料来源|信息来源|出处|引源/gu, "来源")
    .replace(/\b(?:verify|validate|review)\b/gu, "check")
    .replace(/\b(?:retain|preserve)\b/gu, "keep")
    .replace(/\b(?:cite|citations?|references?)\b/gu, "source");
}

function profile(value: string) {
  const source = wording(value), text = normalizeMemoryText(source);
  const words = new Set([...segmenter.segment(source)].flatMap(part => {
    const term = normalizeMemoryText(part.segment);
    return part.isWordLike && term && !stop.has(term) ? [term] : [];
  }));
  const chars = [...text], grams = new Set(chars.slice(1).map((ch, i) => chars[i]! + ch));
  return { text, words, grams };
}

type Profile = ReturnType<typeof profile>;
function common(a: ReadonlySet<string>, b: ReadonlySet<string>) {
  if (a.size > b.size) return common(b, a);
  let count = 0;
  for (const token of a) if (b.has(token)) count++;
  return count;
}
const dice = (shared: number, a: number, b: number) => a + b ? 2 * shared / (a + b) : 0;
const cover = (shared: number, a: number, b: number) => shared / (Math.min(a, b) || 1);
const includes = (a: string, b: string) => b.length > 0 && a.includes(b);

function signals(a: Profile, b: Profile) {
  if (!a.text || !b.text) return { similarity: 0, coverage: 0 };
  if (a.text === b.text) return { similarity: 1, coverage: 1 };
  const terms = common(a.words, b.words), grams = common(a.grams, b.grams);
  const literal = Math.min(a.text.length, b.text.length) >= 4 && (includes(a.text, b.text) || includes(b.text, a.text));
  const coverage = literal ? 1 : 0.75 * cover(grams, a.grams.size, b.grams.size) +
    0.25 * cover(terms, a.words.size, b.words.size);
  const words = a.words.size + b.words.size;
  const similarity = 0.36 * dice(terms, a.words.size, b.words.size) + 0.12 * terms / (words - terms || 1) +
    0.4 * dice(grams, a.grams.size, b.grams.size) + 0.12 * coverage;
  return { similarity, coverage };
}

export function memorySimilarity(a: string, b: string): number {
  return signals(profile(a), profile(b)).similarity;
}

function clauses(content: string) {
  return content.split(sentences).map(line => line.trim()).filter(Boolean);
}

function polarTopics(content: string) {
  return content.normalize("NFKC").split(/[\n。！？；，,!?;]+|\.(?=\s|$)/u).flatMap(clause => {
    const marker = negative.exec(clause);
    if (!marker) return [{ negated: false, topic: profile(clause) }];
    // Match the action under the negation, not surrounding sentences or introductory words.
    const action = clause.slice(marker.index).replace(negative, match => match === "不保留" || match === "不使用" ? match.slice(1) : "");
    return [{ negated: true, topic: profile(action.trim()) }];
  });
}

function polarity(a: ReturnType<typeof polarTopics>, b: ReturnType<typeof polarTopics>) {
  let best = 0;
  for (const left of a) for (const right of b) {
    if (left.negated === right.negated || Math.min(left.topic.text.length, right.topic.text.length) < 4) continue;
    const { similarity, coverage } = signals(left.topic, right.topic);
    const ratio = Math.min(left.topic.text.length, right.topic.text.length) / Math.max(left.topic.text.length, right.topic.text.length);
    best = Math.max(best, similarity, coverage * ratio);
  }
  return best;
}

export function hasPolarityConflict(aText: string, bText: string): boolean {
  return (negative.test(aText.normalize("NFKC")) || negative.test(bText.normalize("NFKC"))) &&
    polarity(polarTopics(aText), polarTopics(bText)) >= 0.5;
}

function describe(text: Text) {
  return { body: profile(text.content), title: profile(text.title), topics: polarTopics(text.content) };
}
type Description = ReturnType<typeof describe>;

function rank(a: Description, b: Description, threshold: number) {
  const { similarity, coverage } = signals(a.body, b.body);
  const content = Math.max(similarity, polarity(a.topics, b.topics));
  const title = signals(a.title, b.title).similarity;
  if (coverage < 0.85 && content < threshold && (title < 0.8 || content < 0.45)) return 0;
  return Math.max(content, coverage * 0.9, title * 0.25 + content * 0.75);
}

function best<T extends Entry>(from: Description, candidates: readonly { entry: T; value: Description }[], threshold: number) {
  let match: T | null = null, score = 0;
  for (const { entry, value } of candidates) {
    const next = rank(from, value, threshold);
    if (next > score || (next > 0 && next === score && entry.updatedAt > match!.updatedAt)) {
      match = entry;
      score = next;
    }
  }
  return match;
}

export function findMergeCandidate<T extends Entry>(incoming: Text, existing: readonly T[], threshold = 0.62): T | null {
  return best(describe(incoming), existing.map(entry => ({ entry, value: describe(entry) })), threshold);
}

/** Revocation is stronger than normal matching, but does not prohibit a genuinely new rule. */
export function sameMemorySource(incoming: string, withdrawn: string) {
  const a = profile(incoming), b = profile(withdrawn);
  if (a.text.length < 4 || b.text.length < 4 || hasPolarityConflict(incoming, withdrawn)) return false;
  return includes(a.text, b.text) || includes(b.text, a.text) || signals(a, b).similarity >= 0.85;
}

/** Newest first. Profile each candidate only once during a housekeeping pass. */
export function* consolidationPairs<T extends Entry>(newest: readonly T[],
  eligible: (entry: T) => boolean, compatible: (a: T, b: T) => boolean = () => true) {
  const candidates = newest.map(entry => ({ entry, value: describe(entry) }));
  for (let i = 0; i + 1 < candidates.length; i++) {
    const incoming = candidates[i]!;
    if (!eligible(incoming.entry)) continue;
    const prior = best(incoming.value, candidates.slice(i + 1)
      .filter(({ entry }) => eligible(entry) && compatible(incoming.entry, entry)), 0.62);
    if (prior) yield { incoming: incoming.entry, prior };
  }
}

export function mergeMemoryContent(existing: Text, incoming: Text): Text & { action: "unchanged" | "replace" | "merge" } {
  const old = normalizeMemoryText(existing.content), next = normalizeMemoryText(incoming.content);
  if (old === next) return { title: existing.title, content: existing.content, action: "unchanged" };
  const title = (normalizeMemoryText(incoming.title).length > normalizeMemoryText(existing.title).length
    ? incoming.title : existing.title).slice(0, 120).replace(/[\uD800-\uDBFF]$/u, "");
  const reversal = hasPolarityConflict(existing.content, incoming.content);
  const oldText = normalizeMemoryText(wording(existing.content)), newText = normalizeMemoryText(wording(incoming.content));
  const oldLines = clauses(existing.content), newLines = clauses(incoming.content);
  const covers = (a: string, b: readonly string[]) => b.length > 0 && b.every(line => includes(a, normalizeMemoryText(wording(line))));
  if (!reversal && (includes(oldText, newText) || covers(oldText, newLines)))
    return { title: existing.title, content: existing.content, action: "unchanged" };
  if (reversal || includes(newText, oldText) || covers(newText, oldLines))
    return { title, content: incoming.content.slice(0, 1600).replace(/[\uD800-\uDBFF]$/u, "").trimEnd(), action: "replace" };

  const lines: string[] = [];
  const unique = new Map<string, string>();
  for (const line of [...newLines, ...oldLines]) {
    const key = normalizeMemoryText(wording(line));
    if (key && !unique.has(key)) unique.set(key, line);
  }
  let remaining = 1600;
  for (const [key, line] of unique) {
    if ([...unique.keys()].some(other => other !== key && includes(other, key))) continue;
    if (line.length > remaining && lines.length) continue;
    lines.push(line.slice(0, remaining).replace(/[\uD800-\uDBFF]$/u, "").trimEnd());
    remaining -= Math.min(remaining, line.length) + 1;
    if (remaining <= 0) break;
  }
  const content = lines.join("\n");
  if (normalizeMemoryText(content) === old) return { title: existing.title, content: existing.content, action: "unchanged" };
  return { title, content, action: normalizeMemoryText(content) === next ? "replace" : "merge" };
}
