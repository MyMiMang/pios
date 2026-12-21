export interface ContextMenuPoint {
  readonly x: number;
  readonly y: number;
}

export type DesktopContextMenuItem =
  | { readonly kind: "separator"; readonly id: string }
  | {
    readonly kind?: "item";
    readonly id: string;
    readonly label: string;
    readonly hint?: string | undefined;
    readonly danger?: boolean | undefined;
    readonly disabled?: boolean | undefined;
    readonly onSelect: () => void;
  };

export interface ContextMenuState {
  readonly x: number;
  readonly y: number;
  readonly items: readonly DesktopContextMenuItem[];
}

const NON_TEXT_INPUT_TYPES = new Set([
  "checkbox", "radio", "button", "submit", "reset", "range", "color", "file", "image", "hidden",
]);

interface TargetNodeLike {
  readonly tagName?: string;
  readonly type?: string;
  readonly isContentEditable?: boolean;
  readonly parentElement?: TargetNodeLike | null;
  readonly getAttribute?: (name: string) => string | null;
  readonly closest?: (selector: string) => unknown;
}

function isEditableElement(node: TargetNodeLike | null | undefined): boolean {
  let cur: TargetNodeLike | null | undefined = node;
  let depth = 0;
  while (cur && depth < 16) {
    depth += 1;
    const tag = typeof cur.tagName === "string" ? cur.tagName.toUpperCase() : "";
    if (tag === "TEXTAREA") return true;
    if (tag === "INPUT") {
      const inputType = typeof cur.type === "string" && cur.type.trim()
        ? cur.type.trim().toLowerCase()
        : (cur.getAttribute?.("type")?.trim().toLowerCase() ?? "text");
      return !NON_TEXT_INPUT_TYPES.has(inputType);
    }
    if (cur.isContentEditable === true) return true;
    const ce = cur.getAttribute?.("contenteditable");
    if (ce !== null && ce !== undefined) {
      const lower = ce.trim().toLowerCase();
      if (lower === "" || lower === "true" || lower === "plaintext-only") return true;
      if (lower === "false") return false;
    }
    if (typeof cur.closest === "function" && depth === 1) {
      const editableAncestor = cur.closest("textarea, input, [contenteditable='true'], [contenteditable='']");
      if (editableAncestor && editableAncestor !== cur) {
        return isEditableElement(editableAncestor as TargetNodeLike);
      }
    }
    cur = cur.parentElement;
  }
  return false;
}

/**
 * Keep native macOS copy/paste/cut/select-all menus strictly for text inputs, textareas,
 * contenteditable regions, and explicit non-empty text selections; suppress WebView browser
 * menus ("Reload", "Back", "Inspect Element") everywhere else.
 */
export function shouldAllowNativeContextMenu(
  target: EventTarget | null,
  selectedText: string,
): boolean {
  if (isEditableElement(target as TargetNodeLike | null)) return true;
  if (selectedText.trim().length > 0) return true;
  return false;
}

export function clampContextMenuPosition(
  x: number,
  y: number,
  menuW: number,
  menuH: number,
  viewW: number,
  viewH: number,
  margin = 8,
): { readonly left: number; readonly top: number } {
  const safeW = Math.max(0, menuW);
  const safeH = Math.max(0, menuH);
  const maxLeft = Math.max(margin, viewW - safeW - margin);
  const maxTop = Math.max(margin, viewH - safeH - margin);
  const rawLeft = x + safeW + margin > viewW ? x - safeW : x;
  const rawTop = y + safeH + margin > viewH ? y - safeH : y;
  return {
    left: Math.round(Math.max(margin, Math.min(maxLeft, rawLeft))),
    top: Math.round(Math.max(margin, Math.min(maxTop, rawTop))),
  };
}

export const HIDDEN_ARCHIVED_DEPTS_KEY = "pios-hidden-archived-depts";

interface BrowserGlobalsLike {
  readonly localStorage?: {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
  };
  readonly navigator?: {
    readonly clipboard?: { writeText?: (text: string) => Promise<void> };
  };
  readonly window?: {
    getSelection?: () => { toString(): string } | null;
  };
  readonly document?: {
    readonly body?: {
      appendChild(node: unknown): void;
      removeChild(node: unknown): void;
    };
    createElement?(tag: string): {
      value: string;
      style: { position: string; opacity: string; pointerEvents: string };
      select(): void;
    };
    execCommand?(cmd: string): boolean;
  };
}

function browserGlobals(): BrowserGlobalsLike {
  return globalThis as unknown as BrowserGlobalsLike;
}

export function readHiddenArchivedDepts(): Set<string> {
  try {
    const store = browserGlobals().localStorage;
    if (!store) return new Set();
    const raw = store.getItem(HIDDEN_ARCHIVED_DEPTS_KEY);
    if (!raw) return new Set();
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((item): item is string => typeof item === "string" && item.trim().length > 0));
  } catch {
    return new Set();
  }
}

export function writeHiddenArchivedDepts(ids: ReadonlySet<string>): void {
  try {
    browserGlobals().localStorage?.setItem(HIDDEN_ARCHIVED_DEPTS_KEY, JSON.stringify([...ids]));
  } catch {
    // Ignore storage quota or privacy-mode failures.
  }
}

export async function copyPlainText(text: string): Promise<boolean> {
  if (!text) return false;
  const g = browserGlobals();
  try {
    if (g.navigator?.clipboard?.writeText) {
      await g.navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to execCommand fallback below.
  }
  try {
    const doc = g.document;
    if (!doc?.createElement || !doc.body || !doc.execCommand) return false;
    const area = doc.createElement("textarea");
    area.value = text;
    area.style.position = "fixed";
    area.style.opacity = "0";
    area.style.pointerEvents = "none";
    doc.body.appendChild(area);
    area.select();
    const ok = doc.execCommand("copy");
    doc.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}

export function getSelectedText(): string {
  return browserGlobals().window?.getSelection?.()?.toString() ?? "";
}

export interface QuotedMessageDraft {
  readonly author: string;
  readonly excerpt: string;
  readonly fullText: string;
}

export function buildQuotedDraft(author: string, text: string): QuotedMessageDraft {
  const cleanAuthor = author.trim() || "消息";
  const normalizedLines = text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map(line => line.trimEnd())
    .filter((line, idx, arr) => line.trim().length > 0 || (idx > 0 && arr[idx - 1]!.trim().length > 0));
  const compact = normalizedLines.join("\n").trim();
  const fullText = compact.length > 600 ? `${compact.slice(0, 599)}…` : compact;
  const singleLine = compact.replace(/\s+/g, " ").trim();
  const excerpt = singleLine.length > 140 ? `${singleLine.slice(0, 139)}…` : singleLine;
  return { author: cleanAuthor, excerpt, fullText };
}

export function composeQuotedPrompt(quote: QuotedMessageDraft | null, body: string): string {
  if (!quote || !quote.fullText.trim()) return body;
  const quotedLines = quote.fullText
    .split("\n")
    .map(line => (line.trim().length > 0 ? `> ${line}` : ">"))
    .join("\n");
  const prefix = `> 引用 · ${quote.author}：\n${quotedLines}`;
  const cleanBody = body.trim();
  return cleanBody ? `${prefix}\n\n${cleanBody}` : prefix;
}
