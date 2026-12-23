/**
 * Pure disclosure windowing helper shared by ToolTraceBlock and all sibling
 * step/history lists so expanded views never flood chat or detail layouts.
 */

export const DEFAULT_STEP_PREVIEW_LIMIT = 8;

export interface StepDisclosureSlice<T> {
  readonly visible: readonly T[];
  readonly totalCount: number;
  readonly visibleCount: number;
  readonly hiddenCount: number;
  readonly initialLimit: number;
  readonly isTruncated: boolean;
  readonly isExpandedAll: boolean;
}

export function normalizeStepLimit(limit: number | undefined): number {
  if (typeof limit !== "number" || !Number.isFinite(limit)) {
    return DEFAULT_STEP_PREVIEW_LIMIT;
  }
  const rounded = Math.floor(limit);
  return rounded >= 1 ? rounded : DEFAULT_STEP_PREVIEW_LIMIT;
}

export function sliceDisclosureItems<T>(
  items: readonly T[],
  showAll: boolean,
  initialLimit = DEFAULT_STEP_PREVIEW_LIMIT,
): StepDisclosureSlice<T> {
  const limit = normalizeStepLimit(initialLimit);
  const totalCount = items.length;
  if (totalCount <= limit) {
    return {
      visible: items,
      totalCount,
      visibleCount: totalCount,
      hiddenCount: 0,
      initialLimit: limit,
      isTruncated: false,
      isExpandedAll: false,
    };
  }
  if (showAll) {
    return {
      visible: items,
      totalCount,
      visibleCount: totalCount,
      hiddenCount: 0,
      initialLimit: limit,
      isTruncated: false,
      isExpandedAll: true,
    };
  }
  const visible = items.slice(0, limit);
  return {
    visible,
    totalCount,
    visibleCount: visible.length,
    hiddenCount: totalCount - visible.length,
    initialLimit: limit,
    isTruncated: true,
    isExpandedAll: false,
  };
}

export function formatStepExpandLabel(
  hiddenCount: number,
  totalCount: number,
  unit = "步",
): string {
  return `展开其余 ${hiddenCount} ${unit}（共 ${totalCount} ${unit}）`;
}

export function formatStepCollapseLabel(
  initialLimit: number,
  unit = "步",
): string {
  return `收起至前 ${initialLimit} ${unit}`;
}
