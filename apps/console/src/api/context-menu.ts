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

export interface MessageContextMenuRequest {
  readonly text: string;
  readonly selectedText?: string | undefined;
  readonly linkHref?: string | null | undefined;
  readonly onQuote?: (() => void) | undefined;
}

const NON_TEXT_INPUT_TYPES = new Set([
  "checkbox", "radio", "button", "submit", "reset", "range", "color", "file", "image", "hidden",
]);

const NATIVE_MEDIA_TAGS = new Set(["IMG", "VIDEO", "AUDIO"]);

interface TargetNodeLike {
  readonly tagName?: string;
  readonly type?: string;
  readonly href?: string;
  readonly isContentEditable?: boolean;
  readonly parentElement?: TargetNodeLike | null;
  readonly getAttribute?: (name: string) => string | null;
  readonly closest?: (selector: string) => unknown;
  readonly contains?: (other: unknown) => boolean;
}

interface SelectionRangeLike {
  readonly commonAncestorContainer?: TargetNodeLike | null;
}

interface SelectionLike {
  readonly isCollapsed?: boolean;
  readonly rangeCount?: number;
  toString(): string;
  getRangeAt?(index: number): SelectionRangeLike;
}

interface FocusableLike {
  focus?(opts?: { readonly preventScroll?: boolean }): void;
}

interface TextAreaLike extends FocusableLike {
  value: string;
  readOnly: boolean;
  style: {
    position: string;
    top: string;
    left: string;
    opacity: string;
    pointerEvents: string;
  };
  select(): void;
  setSelectionRange?(start: number, end: number): void;
}

interface BrowserGlobalsLike {
  readonly localStorage?: {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
  };
  readonly navigator?: {
    readonly clipboard?: { writeText?: (text: string) => Promise<void> };
  };
  readonly window?: {
    readonly location?: { readonly protocol?: string };
    getSelection?: () => SelectionLike | null;
  };
  readonly document?: {
    readonly activeElement?: FocusableLike | null;
    readonly body?: {
      appendChild(node: unknown): void;
      removeChild(node: unknown): void;
    };
    createElement?(tag: string): TextAreaLike;
    execCommand?(cmd: string): boolean;
  };
}

function browserGlobals(): BrowserGlobalsLike {
  return globalThis as unknown as BrowserGlobalsLike;
}

function isEditableOrMediaElement(node: TargetNodeLike | null | undefined): boolean {
  let cur: TargetNodeLike | null | undefined = node;
  let depth = 0;
  while (cur && depth < 16) {
    depth += 1;
    const tag = typeof cur.tagName === "string" ? cur.tagName.toUpperCase() : "";
    if (tag === "TEXTAREA" || NATIVE_MEDIA_TAGS.has(tag)) return true;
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
      const matched = cur.closest("textarea, input, [contenteditable='true'], [contenteditable=''], img, video, audio");
      if (matched && matched !== cur) {
        return isEditableOrMediaElement(matched as TargetNodeLike);
      }
    }
    cur = cur.parentElement;
  }
  return false;
}

/**
 * Strictly allow native OS menus ONLY for editable text controls and media elements
 * (input, textarea, contenteditable, img, video, audio). Plain text selections are handled
 * by our custom desktop menu so WKWebView never leaks Reload/Inspect/Look Up items.
 */
export function shouldAllowNativeContextMenu(target: EventTarget | null): boolean {
  return isEditableOrMediaElement(target as TargetNodeLike | null);
}

export function findAnchorHref(target: EventTarget | null): string | null {
  let cur = target as TargetNodeLike | null | undefined;
  let depth = 0;
  while (cur && depth < 16) {
    depth += 1;
    const tag = typeof cur.tagName === "string" ? cur.tagName.toUpperCase() : "";
    if (tag === "A") {
      const href = (typeof cur.href === "string" && cur.href.trim())
        ? cur.href.trim()
        : (cur.getAttribute?.("href")?.trim() ?? "");
      return href || null;
    }
    if (typeof cur.closest === "function" && depth === 1) {
      const found = cur.closest("a[href]") as TargetNodeLike | null;
      if (found) {
        const href = (typeof found.href === "string" && found.href.trim())
          ? found.href.trim()
          : (found.getAttribute?.("href")?.trim() ?? "");
        return href || null;
      }
    }
    cur = cur.parentElement;
  }
  return null;
}

// Pre-right-click selection memory: WKWebView often clears or re-selects a word on right-click
// before the `contextmenu` event fires, so capture non-collapsed selections on capture `mousedown`.
interface SelectionSnapshot {
  readonly text: string;
  readonly ancestor: TargetNodeLike | null;
  readonly capturedAt: number;
}

let savedRightClickSelection: SelectionSnapshot | null = null;

function readLiveSelection(): SelectionSnapshot | null {
  const sel = browserGlobals().window?.getSelection?.();
  if (!sel || sel.isCollapsed) return null;
  const text = sel.toString().trim();
  if (!text) return null;
  let ancestor: TargetNodeLike | null = null;
  try {
    if (typeof sel.rangeCount === "number" && sel.rangeCount > 0 && typeof sel.getRangeAt === "function") {
      ancestor = sel.getRangeAt(0)?.commonAncestorContainer ?? null;
    }
  } catch {
    ancestor = null;
  }
  return { text, ancestor, capturedAt: Date.now() };
}

function isAncestorWithin(ancestor: TargetNodeLike | null, container: TargetNodeLike | null): boolean {
  if (!container) return true;
  if (!ancestor) return true;
  if (ancestor === container) return true;
  if (typeof container.contains === "function") {
    try {
      if (container.contains(ancestor)) return true;
    } catch {
      // Fall through to parentElement walk for non-DOM test nodes.
    }
  }
  let cur: TargetNodeLike | null | undefined = ancestor;
  let depth = 0;
  while (cur && depth < 32) {
    depth += 1;
    if (cur === container) return true;
    cur = cur.parentElement;
  }
  return false;
}

export function rememberSelectionBeforeRightClick(e: { readonly button?: number }): void {
  if (e.button !== 2) return;
  savedRightClickSelection = readLiveSelection();
}

export function clearSelectionBeforeRightClick(): void {
  savedRightClickSelection = null;
}

export function getSelectionBeforeRightClick(within?: EventTarget | null): string {
  const container = (within ?? null) as TargetNodeLike | null;
  if (savedRightClickSelection && Date.now() - savedRightClickSelection.capturedAt < 5000) {
    if (isAncestorWithin(savedRightClickSelection.ancestor, container)) {
      return savedRightClickSelection.text;
    }
    return "";
  }
  const live = readLiveSelection();
  if (live && isAncestorWithin(live.ancestor, container)) {
    return live.text;
  }
  return "";
}

export function buildMessageContextMenuItems(params: {
  readonly text: string;
  readonly selectedText?: string | undefined;
  readonly linkHref?: string | null | undefined;
  readonly onCopySelection: (sel: string) => void;
  readonly onCopyFull: (full: string) => void;
  readonly onQuote?: (() => void) | undefined;
  readonly onCopyLink: (href: string) => void;
}): readonly DesktopContextMenuItem[] {
  const sel = params.selectedText?.trim() ?? "";
  const href = params.linkHref?.trim() ?? "";
  const items: DesktopContextMenuItem[] = [];
  if (sel) {
    items.push(
      { id: "msg-copy-sel", label: "复制选中的文字", onSelect: () => params.onCopySelection(sel) },
      { id: "msg-copy", label: "复制全文", onSelect: () => params.onCopyFull(params.text) },
    );
  } else {
    items.push({ id: "msg-copy", label: "复制", onSelect: () => params.onCopyFull(params.text) });
  }
  if (params.onQuote) {
    items.push({ id: "msg-quote", label: "引用回复", onSelect: params.onQuote });
  }
  if (href) {
    items.push({ id: "msg-copy-link", label: "复制链接", onSelect: () => params.onCopyLink(href) });
  }
  return items;
}

export function buildGlobalContextMenuItems(params: {
  readonly selectedText?: string | undefined;
  readonly linkHref?: string | null | undefined;
  readonly onCopySelection: (sel: string) => void;
  readonly onCopyLink: (href: string) => void;
}): readonly DesktopContextMenuItem[] {
  const sel = params.selectedText?.trim() ?? "";
  const href = params.linkHref?.trim() ?? "";
  const items: DesktopContextMenuItem[] = [];
  if (sel) {
    items.push({ id: "global-copy-sel", label: "复制选中的文字", onSelect: () => params.onCopySelection(sel) });
  }
  if (href) {
    items.push({ id: "global-copy-link", label: "复制链接", onSelect: () => params.onCopyLink(href) });
  }
  return items;
}

export function buildTopicContextMenuItems(params: {
  readonly isActive: boolean;
  readonly canDelete: boolean;
  readonly onSwitch: () => void;
  readonly onRename: () => void;
  readonly onDelete: () => void;
}): readonly DesktopContextMenuItem[] {
  const items: DesktopContextMenuItem[] = [];
  if (!params.isActive) {
    items.push({ id: "topic-switch", label: "切换到此话题", onSelect: params.onSwitch });
  }
  items.push(
    { id: "topic-rename", label: "重命名话题", onSelect: params.onRename },
    {
      id: "topic-delete",
      label: "删除话题",
      danger: true,
      disabled: !params.canDelete,
      onSelect: params.onDelete,
    },
  );
  return items;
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

function copyViaExecCommand(text: string): boolean {
  const doc = browserGlobals().document;
  if (!doc?.createElement || !doc.body || !doc.execCommand) return false;
  const previousFocus = doc.activeElement ?? null;
  let area: TextAreaLike | null = null;
  try {
    area = doc.createElement("textarea");
    area.readOnly = true;
    area.value = text;
    area.style.position = "fixed";
    area.style.top = "0";
    area.style.left = "0";
    area.style.opacity = "0";
    area.style.pointerEvents = "none";
    doc.body.appendChild(area);
    area.focus?.({ preventScroll: true });
    area.select();
    area.setSelectionRange?.(0, text.length);
    return Boolean(doc.execCommand("copy"));
  } catch {
    return false;
  } finally {
    if (area) {
      try { doc.body.removeChild(area); } catch { /* ignore */ }
    }
    try { previousFocus?.focus?.({ preventScroll: true }); } catch { /* ignore */ }
  }
}

export async function copyPlainText(text: string): Promise<boolean> {
  if (!text) return false;
  const g = browserGlobals();
  const isHttps = g.window?.location?.protocol === "https:";
  if (!isHttps) {
    // Preserve synchronous user gesture on tauri:// and http://127.0.0.1 in WKWebView.
    if (copyViaExecCommand(text)) return true;
    try {
      if (g.navigator?.clipboard?.writeText) {
        await g.navigator.clipboard.writeText(text);
        return true;
      }
    } catch {
      return false;
    }
    return false;
  }
  try {
    if (g.navigator?.clipboard?.writeText) {
      await g.navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to execCommand fallback below.
  }
  return copyViaExecCommand(text);
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function formatClockHMS(d: Date): string {
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

export function formatMessageClock(ts: number, now?: number): string {
  if (!Number.isFinite(ts) || ts <= 0) return "";
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "";
  const ref = new Date(now ?? Date.now());
  const hms = formatClockHMS(d);
  const todayStart = new Date(ref.getFullYear(), ref.getMonth(), ref.getDate()).getTime();
  const msgDayStart = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const dayDiff = Math.round((todayStart - msgDayStart) / 86_400_000);
  if (dayDiff === 0) return hms;
  if (dayDiff === 1) return `昨天 ${hms}`;
  if (d.getFullYear() === ref.getFullYear()) {
    return `${d.getMonth() + 1}月${d.getDate()}日 ${hms}`;
  }
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 ${hms}`;
}

export function formatMessageFullTime(ts: number): string {
  if (!Number.isFinite(ts) || ts <= 0) return "";
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 ${formatClockHMS(d)}`;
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
