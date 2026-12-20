export type MarkdownListItem = {
  readonly text: string;
  readonly children: readonly string[];
  readonly childOrdered: boolean;
};

export type MarkdownAlign = "left" | "center" | "right";

export type MarkdownBlock =
  | { readonly kind: "heading"; readonly level: 1 | 2 | 3 | 4; readonly text: string }
  | { readonly kind: "code"; readonly lang: string; readonly code: string }
  | { readonly kind: "hr" }
  | { readonly kind: "quote"; readonly lines: readonly string[] }
  | {
      readonly kind: "table";
      readonly headers: readonly string[];
      readonly aligns: readonly MarkdownAlign[];
      readonly rows: readonly (readonly string[])[];
    }
  | {
      readonly kind: "list";
      readonly ordered: boolean;
      readonly start?: number;
      readonly items: readonly MarkdownListItem[];
    }
  | { readonly kind: "paragraph"; readonly lines: readonly string[] };

export function safeHttpUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!/^https?:\/\//i.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.href : null;
  } catch {
    return null;
  }
}

function splitTableRow(line: string): readonly string[] {
  return line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map(cell => cell.trim());
}

function parseTableDivider(line: string): readonly MarkdownAlign[] | null {
  const cells = splitTableRow(line);
  if (cells.length === 0) return null;
  const aligns: MarkdownAlign[] = [];
  for (const cell of cells) {
    if (!/^:?-{3,}:?$/.test(cell)) return null;
    if (cell.startsWith(":") && cell.endsWith(":")) aligns.push("center");
    else if (cell.endsWith(":")) aligns.push("right");
    else aligns.push("left");
  }
  return aligns;
}

const LIST_ITEM_RE = /^(\s*)(?:([-*•])|(\d+)\.)\s+(.*)$/;

function measureIndent(spaces: string): number {
  return spaces.replace(/\t/g, "  ").length;
}

function hasFollowingOrderedItem(
  lines: readonly string[],
  fromIdx: number,
  baseIndent: number,
): boolean {
  let j = fromIdx;
  while (j < lines.length) {
    const line = lines[j]!;
    if (!line.trim()) {
      const next = lines[j + 1];
      if (!next || !next.trim()) return false;
      const nm = LIST_ITEM_RE.exec(next);
      if (!nm) return false;
      const nIndent = measureIndent(nm[1]!);
      if (Boolean(nm[3]) && nIndent <= baseIndent) return true;
      if (nIndent >= baseIndent + 1 || !nm[3]) {
        j += 1;
        continue;
      }
      return false;
    }
    const m = LIST_ITEM_RE.exec(line);
    if (!m) return false;
    const indent = measureIndent(m[1]!);
    const isOrdered = Boolean(m[3]);
    if (isOrdered && indent <= baseIndent) return true;
    if (!isOrdered || indent >= baseIndent + 1) {
      j += 1;
      continue;
    }
    return false;
  }
  return false;
}

function isBlockStarter(lines: readonly string[], idx: number): boolean {
  const line = lines[idx] ?? "";
  const trimmed = line.trim();
  if (!trimmed) return true;
  if (/^```/.test(trimmed) || /^#{1,4}\s+/.test(trimmed)) return true;
  if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(trimmed) || /^>\s?/.test(trimmed)) return true;
  if (LIST_ITEM_RE.test(line)) return true;
  return trimmed.includes("|") && idx + 1 < lines.length && parseTableDivider(lines[idx + 1]!) !== null;
}

export function parseMarkdownBlocks(source: string): readonly MarkdownBlock[] {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const blocks: MarkdownBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const raw = lines[i]!;
    const trimmed = raw.trim();

    if (!trimmed) { i += 1; continue; }

    const fenceMatch = /^```([^\s`]*)/.exec(trimmed);
    if (fenceMatch) {
      const lang = fenceMatch[1] ?? "";
      const body: string[] = [];
      i += 1;
      while (i < lines.length && !/^```/.test(lines[i]!.trim())) {
        body.push(lines[i]!);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push({ kind: "code", lang, code: body.join("\n") });
      continue;
    }

    const headMatch = /^(#{1,4})\s+(.+)$/.exec(trimmed);
    if (headMatch) {
      blocks.push({
        kind: "heading",
        level: headMatch[1]!.length as 1 | 2 | 3 | 4,
        text: headMatch[2]!.trim(),
      });
      i += 1;
      continue;
    }

    if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push({ kind: "hr" });
      i += 1;
      continue;
    }

    if (/^>\s?/.test(trimmed)) {
      const qLines: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i]!.trim())) {
        qLines.push(lines[i]!.trim().replace(/^>\s?/, ""));
        i += 1;
      }
      blocks.push({ kind: "quote", lines: qLines });
      continue;
    }

    if (trimmed.includes("|") && i + 1 < lines.length) {
      const aligns = parseTableDivider(lines[i + 1]!);
      if (aligns) {
        const headers = splitTableRow(raw);
        if (headers.length === aligns.length) {
          const rows: (readonly string[])[] = [];
          i += 2;
          while (i < lines.length && lines[i]!.trim().includes("|") && lines[i]!.trim() !== "") {
            const cells = splitTableRow(lines[i]!);
            rows.push(headers.map((_, col) => cells[col] ?? ""));
            i += 1;
          }
          blocks.push({ kind: "table", headers, aligns, rows });
          continue;
        }
      }
    }

    const listMatch = LIST_ITEM_RE.exec(raw);
    if (listMatch) {
      const baseIndent = measureIndent(listMatch[1]!);
      const ordered = Boolean(listMatch[3]);
      const parsedStart = listMatch[3] ? Number.parseInt(listMatch[3], 10) : 1;
      const start = ordered && Number.isFinite(parsedStart) && parsedStart >= 1 ? parsedStart : 1;
      const items: { text: string; children: string[]; childOrdered: boolean }[] = [];
      let afterBlank = false;
      while (i < lines.length) {
        const curLine = lines[i]!;
        if (!curLine.trim()) {
          const nextLine = lines[i + 1];
          if (!nextLine || !nextLine.trim()) break;
          const nextM = LIST_ITEM_RE.exec(nextLine);
          if (!nextM) break;
          const nextIndent = measureIndent(nextM[1]!);
          const nextOrdered = Boolean(nextM[3]);
          const continues = nextIndent >= baseIndent + 1
            || (nextOrdered === ordered && nextIndent <= baseIndent)
            || (ordered && !nextOrdered && nextIndent <= baseIndent && hasFollowingOrderedItem(lines, i + 1, baseIndent));
          if (!continues) break;
          afterBlank = true;
          i += 1;
          continue;
        }
        const m = LIST_ITEM_RE.exec(curLine);
        if (!m) break;
        const indent = measureIndent(m[1]!);
        const curOrdered = Boolean(m[3]);
        const itemText = m[4] ?? "";
        const isIndentedChild = indent >= baseIndent + 1 && items.length > 0;
        const isZeroIndentOrderedChild = ordered
          && !curOrdered
          && indent <= baseIndent
          && items.length > 0
          && (!afterBlank || hasFollowingOrderedItem(lines, i + 1, baseIndent));
        if (isIndentedChild || isZeroIndentOrderedChild) {
          const parent = items[items.length - 1]!;
          if (parent.children.length === 0) parent.childOrdered = curOrdered;
          parent.children.push(itemText);
        } else if (curOrdered === ordered) {
          items.push({ text: itemText, children: [], childOrdered: false });
        } else {
          break;
        }
        afterBlank = false;
        i += 1;
      }
      blocks.push(ordered ? { kind: "list", ordered, start, items } : { kind: "list", ordered, items });
      continue;
    }

    const pLines: string[] = [raw];
    i += 1;
    while (i < lines.length && !isBlockStarter(lines, i)) {
      pLines.push(lines[i]!);
      i += 1;
    }
    blocks.push({ kind: "paragraph", lines: pLines });
  }

  return blocks;
}
