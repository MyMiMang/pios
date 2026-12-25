import type { ArtifactId, ImportedFileRef } from "@pios/contracts";
import type { WorkbenchTab } from "./workbench-tab-state.ts";

export type StaticStageTabId = "scene" | "files" | "browser" | "desktop" | "config" | "pending";

export interface StageMediaItem {
  readonly ref: ImportedFileRef;
  readonly url?: string | null | undefined;
}

export type StageMediaOpenRequest =
  | { readonly kind: "image"; readonly activeRef: ImportedFileRef; readonly items: readonly StageMediaItem[]; readonly groupKey?: string | undefined }
  | { readonly kind: "video"; readonly ref: ImportedFileRef; readonly url?: string | null | undefined };

export type DynamicStageTab =
  | { readonly id: `doc:artifact:${ArtifactId}`; readonly kind: "artifact"; readonly artifactId: ArtifactId; readonly title: string; readonly closable: true }
  | { readonly id: `doc:import:${string}`; readonly kind: "import"; readonly importId: string; readonly title: string; readonly closable: true }
  | { readonly id: `media:video:${string}`; readonly kind: "video"; readonly ref: ImportedFileRef; readonly url?: string | null | undefined; readonly title: string; readonly closable: true }
  | { readonly id: `media:gallery:${string}`; readonly kind: "gallery"; readonly groupKey: string; readonly items: readonly StageMediaItem[]; readonly activeIndex: number; readonly title: string; readonly closable: true }
  | { readonly id: `card:${string}`; readonly kind: "custom"; readonly cardId: string; readonly title: string; readonly closable: true };

export type StageTabId = StaticStageTabId | DynamicStageTab["id"];

export interface StageState {
  readonly activeId: StageTabId;
  readonly dynamicTabs: readonly DynamicStageTab[];
  readonly widthPx: number;
  readonly expanded: boolean;
}

export const DEFAULT_STAGE_WIDTH = 420;
export const MIN_STAGE_WIDTH = 340;
export const MAX_STAGE_WIDTH = 820;
export const MAX_DYNAMIC_STAGE_TABS = 8;
export const STAGE_SIDEBAR_RESERVED_PX = 258;
export const STAGE_CENTER_MIN_WIDE_PX = 380;
export const STAGE_CENTER_MIN_COMPACT_PX = 300;
export const STAGE_COMPACT_DESKTOP_BREAKPOINT = 1080;
export const STAGE_WIDTH_STORAGE_KEY = "pios-stage-width";

const WIDE_WORKBENCH_TAB_KINDS: ReadonlySet<WorkbenchTab["kind"]> = new Set([
  "automation", "growth", "files",
]);

export function isWideWorkbenchTab(kind: WorkbenchTab["kind"]): boolean {
  return WIDE_WORKBENCH_TAB_KINDS.has(kind);
}

export function resolveStageMaxWidth(viewportWidth?: number, sidebarOpen = true): number {
  const vp = viewportWidth ?? (typeof window !== "undefined" ? window.innerWidth : 1440);
  const reserved = (sidebarOpen ? STAGE_SIDEBAR_RESERVED_PX : 0)
    + (vp <= STAGE_COMPACT_DESKTOP_BREAKPOINT ? STAGE_CENTER_MIN_COMPACT_PX : STAGE_CENTER_MIN_WIDE_PX);
  const spaceCap = Math.max(MIN_STAGE_WIDTH, vp - reserved);
  return Math.max(MIN_STAGE_WIDTH, Math.min(MAX_STAGE_WIDTH, Math.floor(vp * 0.62), spaceCap));
}

export function clampStageWidth(px: number, viewportWidth?: number, sidebarOpen = true): number {
  const safePx = Number.isFinite(px) ? Math.round(px) : DEFAULT_STAGE_WIDTH;
  const upper = resolveStageMaxWidth(viewportWidth, sidebarOpen);
  return Math.max(MIN_STAGE_WIDTH, Math.min(upper, safePx));
}

export function resolveExpandedStageWidth(viewportWidth?: number, sidebarOpen = true): number {
  const vp = viewportWidth ?? (typeof window !== "undefined" ? window.innerWidth : 1440);
  return clampStageWidth(Math.floor(vp * 0.56), vp, sidebarOpen);
}

export function resolveEffectiveStageWidth(
  state: Pick<StageState, "widthPx" | "expanded">,
  viewportWidth?: number,
  sidebarOpen = true,
): number {
  return state.expanded
    ? resolveExpandedStageWidth(viewportWidth, sidebarOpen)
    : clampStageWidth(state.widthPx, viewportWidth, sidebarOpen);
}

export function readSavedStageWidth(viewportWidth?: number, sidebarOpen = true): number {
  try {
    if (typeof localStorage === "undefined") return clampStageWidth(DEFAULT_STAGE_WIDTH, viewportWidth, sidebarOpen);
    const parsed = Number(localStorage.getItem(STAGE_WIDTH_STORAGE_KEY));
    return Number.isFinite(parsed) && parsed > 0
      ? clampStageWidth(parsed, viewportWidth, sidebarOpen)
      : clampStageWidth(DEFAULT_STAGE_WIDTH, viewportWidth, sidebarOpen);
  } catch {
    return clampStageWidth(DEFAULT_STAGE_WIDTH, viewportWidth, sidebarOpen);
  }
}

export function writeSavedStageWidth(px: number): void {
  try {
    if (typeof localStorage !== "undefined") localStorage.setItem(STAGE_WIDTH_STORAGE_KEY, String(Math.round(px)));
  } catch {
    // Ignore storage quota or private-mode restrictions.
  }
}

export function createInitialStageState(initialWidth?: number): StageState {
  const widthPx = initialWidth !== undefined ? clampStageWidth(initialWidth) : readSavedStageWidth();
  return { activeId: "scene", dynamicTabs: [], widthPx, expanded: false };
}

export function selectStageTab(state: StageState, id: StageTabId): StageState {
  return state.activeId === id ? state : { ...state, activeId: id };
}

export function openOrFocusStageTab(state: StageState, tab: DynamicStageTab): StageState {
  if (state.dynamicTabs.some(item => item.id === tab.id)) {
    return { ...state, activeId: tab.id, dynamicTabs: state.dynamicTabs.map(item => (item.id === tab.id ? tab : item)) };
  }
  let nextTabs = [...state.dynamicTabs, tab];
  if (nextTabs.length > MAX_DYNAMIC_STAGE_TABS) {
    const dropIdx = nextTabs.findIndex(item => item.id !== state.activeId && item.id !== tab.id);
    if (dropIdx >= 0) nextTabs.splice(dropIdx, 1);
    else nextTabs = nextTabs.slice(-MAX_DYNAMIC_STAGE_TABS);
  }
  return { ...state, activeId: tab.id, dynamicTabs: nextTabs };
}

export function closeStageTab(state: StageState, id: StageTabId): StageState {
  const idx = state.dynamicTabs.findIndex(item => item.id === id);
  if (idx < 0) return state;
  const nextTabs = state.dynamicTabs.filter(item => item.id !== id);
  if (state.activeId !== id) return { ...state, dynamicTabs: nextTabs };
  const fallback = nextTabs[idx - 1] ?? nextTabs[idx] ?? null;
  return { ...state, activeId: fallback ? fallback.id : "scene", dynamicTabs: nextTabs };
}

export function updateGalleryStageIndex(state: StageState, id: StageTabId, nextIndex: number): StageState {
  let changed = false;
  const nextTabs = state.dynamicTabs.map(tab => {
    if (tab.id !== id || tab.kind !== "gallery" || tab.items.length === 0) return tab;
    const total = tab.items.length;
    const normalized = ((nextIndex % total) + total) % total;
    if (normalized === tab.activeIndex) return tab;
    changed = true;
    const activeItem = tab.items[normalized];
    return { ...tab, activeIndex: normalized, title: activeItem ? activeItem.ref.name : tab.title };
  });
  return changed ? { ...state, dynamicTabs: nextTabs } : state;
}

export function makeArtifactStageTab(artifactId: ArtifactId, title?: string): DynamicStageTab {
  return { id: `doc:artifact:${artifactId}`, kind: "artifact", artifactId, title: title?.trim() || "交付成品", closable: true };
}

export function makeImportStageTab(importId: string, title?: string): DynamicStageTab {
  return { id: `doc:import:${importId}`, kind: "import", importId, title: title?.trim() || "参考资料", closable: true };
}

export function makeVideoStageTab(ref: ImportedFileRef, url?: string | null): DynamicStageTab {
  return {
    id: `media:video:${ref.id}`, kind: "video", ref,
    ...(url !== undefined ? { url } : {}), title: ref.name || "视频播放", closable: true,
  };
}

export function makeGalleryStageTab(
  req: Extract<StageMediaOpenRequest, { readonly kind: "image" }>,
): DynamicStageTab {
  const items = req.items.length > 0 ? req.items : [{ ref: req.activeRef }];
  const foundIdx = items.findIndex(item => item.ref.id === req.activeRef.id);
  const activeIndex = foundIdx >= 0 ? foundIdx : 0;
  const groupKey = req.groupKey?.trim() || items.map(item => item.ref.id).slice(0, 6).join(",") || req.activeRef.id;
  return {
    id: `media:gallery:${groupKey}`, kind: "gallery", groupKey, items, activeIndex,
    title: items.length > 1 ? `图片画板 (${items.length})` : (req.activeRef.name || "图片画板"),
    closable: true,
  };
}

export function makeCustomStageTab(cardId: string, title?: string): DynamicStageTab {
  return { id: `card:${cardId}`, kind: "custom", cardId, title: title?.trim() || "工作台视图", closable: true };
}

export function syncCustomStageTabTitles(
  state: StageState,
  cards: readonly { readonly id: string; readonly title: string }[],
): StageState {
  if (state.dynamicTabs.length === 0 || cards.length === 0) return state;
  const titles = new Map(cards.map(c => [c.id, c.title]));
  let changed = false;
  const nextTabs = state.dynamicTabs.map(tab => {
    if (tab.kind !== "custom") return tab;
    const nextTitle = titles.get(tab.cardId);
    if (!nextTitle || nextTitle === tab.title) return tab;
    changed = true;
    return { ...tab, title: nextTitle };
  });
  return changed ? { ...state, dynamicTabs: nextTabs } : state;
}

export function pruneCustomStageTabs(state: StageState, validIds: ReadonlySet<string>): StageState {
  if (!state.dynamicTabs.some(t => t.kind === "custom" && !validIds.has(t.cardId))) return state;
  const nextTabs = state.dynamicTabs.filter(t => t.kind !== "custom" || validIds.has(t.cardId));
  const activeRemoved = state.dynamicTabs.some(t => t.id === state.activeId && t.kind === "custom" && !validIds.has(t.cardId));
  return {
    ...state,
    dynamicTabs: nextTabs,
    activeId: activeRemoved ? (nextTabs[nextTabs.length - 1]?.id ?? "scene") : state.activeId,
  };
}
