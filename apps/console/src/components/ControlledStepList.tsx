import { Fragment, useState, type ReactNode } from "react";
import {
  DEFAULT_STEP_PREVIEW_LIMIT,
  formatStepCollapseLabel,
  formatStepExpandLabel,
  sliceDisclosureItems,
} from "../api/step-disclosure.ts";

export interface BoundedStepItemsProps<T> {
  readonly items: readonly T[];
  readonly getItemKey: (item: T, index: number) => string;
  readonly renderItem: (item: T, index: number) => ReactNode;
  readonly itemUnit?: string | undefined;
  readonly initialLimit?: number | undefined;
  readonly listClassName?: string | undefined;
  readonly footerClassName?: string | undefined;
  readonly leadingContent?: ReactNode;
  readonly showAll?: boolean | undefined;
  readonly defaultShowAll?: boolean | undefined;
  readonly onToggleShowAll?: (() => void) | undefined;
}

export function BoundedStepItems<T>({
  items,
  getItemKey,
  renderItem,
  itemUnit = "步",
  initialLimit = DEFAULT_STEP_PREVIEW_LIMIT,
  listClassName,
  footerClassName,
  leadingContent,
  showAll: controlledShowAll,
  defaultShowAll = false,
  onToggleShowAll,
}: BoundedStepItemsProps<T>) {
  const [internalShowAll, setInternalShowAll] = useState(defaultShowAll);
  const effectiveShowAll = controlledShowAll ?? internalShowAll;
  const slice = sliceDisclosureItems(items, effectiveShowAll, initialLimit);

  const handleToggle = () => {
    if (onToggleShowAll) {
      onToggleShowAll();
      return;
    }
    setInternalShowAll(prev => !prev);
  };

  return (
    <>
      <div
        className={listClassName ? `csl-list scroller ${listClassName}` : "csl-list scroller"}
        data-step-list-viewport="true"
        data-step-list-total={slice.totalCount}
        data-step-list-visible={slice.visibleCount}
        data-step-list-show-all={slice.isExpandedAll ? "true" : "false"}
      >
        {leadingContent}
        {slice.visible.map((item, idx) => (
          <Fragment key={getItemKey(item, idx)}>
            {renderItem(item, idx)}
          </Fragment>
        ))}
      </div>
      {(slice.isTruncated || slice.isExpandedAll) && (
        <div
          className={footerClassName ? `csl-footer ${footerClassName}` : "csl-footer"}
          data-step-list-footer="true"
        >
          <span className="csl-footer-hint tabular">
            当前显示 {slice.visibleCount} / {slice.totalCount} {itemUnit}
          </span>
          <button
            type="button"
            className="csl-toggle-all-btn"
            data-step-list-toggle-all={slice.isTruncated ? "expand" : "collapse"}
            onClick={handleToggle}
          >
            {slice.isTruncated
              ? formatStepExpandLabel(slice.hiddenCount, slice.totalCount, itemUnit)
              : formatStepCollapseLabel(slice.initialLimit, itemUnit)}
          </button>
        </div>
      )}
    </>
  );
}

export interface ControlledStepListProps<T> {
  readonly items: readonly T[];
  readonly getItemKey: (item: T, index: number) => string;
  readonly renderItem: (item: T, index: number) => ReactNode;
  readonly summary: ReactNode;
  readonly meta?: ReactNode;
  readonly leading?: ReactNode;
  readonly itemUnit?: string | undefined;
  readonly initialLimit?: number | undefined;
  readonly variant?: "surface" | "flat" | undefined;
  readonly tone?: "default" | "running" | "error" | undefined;
  readonly className?: string | undefined;
  readonly triggerClassName?: string | undefined;
  readonly listClassName?: string | undefined;
  readonly footerClassName?: string | undefined;
  readonly dataAttributes?: Readonly<Record<string, string | number | undefined>> | undefined;
  /**
   * 仅限离线单元测试检验展开态渲染时显式传入；
   * 生产入口严禁传 `true`，所有工具与步骤列表默认必须严格折叠。
   */
  readonly defaultExpanded?: boolean | undefined;
  /** 仅限离线单元测试检验“展开全部”状态时显式传入；默认 false。 */
  readonly defaultShowAll?: boolean | undefined;
  readonly onExpandedChange?: ((expanded: boolean) => void) | undefined;
}

export function ControlledStepList<T>({
  items,
  getItemKey,
  renderItem,
  summary,
  meta,
  leading,
  itemUnit = "步",
  initialLimit = DEFAULT_STEP_PREVIEW_LIMIT,
  variant = "flat",
  tone = "default",
  className,
  triggerClassName,
  listClassName,
  footerClassName,
  dataAttributes,
  defaultExpanded = false,
  defaultShowAll = false,
  onExpandedChange,
}: ControlledStepListProps<T>) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [showAll, setShowAll] = useState(defaultShowAll);

  if (items.length === 0) return null;

  const slice = sliceDisclosureItems(items, showAll, initialLimit);
  const wrapClasses = [
    "csl-wrap",
    variant === "surface" ? "is-surface" : "is-flat",
    tone === "running" ? "is-running" : (tone === "error" ? "is-error" : ""),
    className ?? "",
  ].filter(Boolean).join(" ");

  const triggerClasses = [
    "csl-trigger",
    triggerClassName ?? "",
  ].filter(Boolean).join(" ");

  const toggleExpanded = () => {
    setExpanded(prev => {
      const next = !prev;
      if (!next) setShowAll(false);
      onExpandedChange?.(next);
      return next;
    });
  };

  return (
    <div
      className={wrapClasses}
      data-controlled-step-list="true"
      data-step-list-expanded={expanded ? "true" : "false"}
      data-step-list-total={slice.totalCount}
      data-step-list-visible={expanded ? slice.visibleCount : 0}
      data-step-list-show-all={expanded && slice.isExpandedAll ? "true" : "false"}
      {...dataAttributes}
    >
      <button
        type="button"
        className={triggerClasses}
        data-step-list-trigger="true"
        aria-expanded={expanded}
        onClick={toggleExpanded}
      >
        <span className="csl-trigger-left">
          {leading}
          <span className="csl-summary-text">{summary}</span>
        </span>
        <span className="csl-trigger-meta">
          {meta && <span className="csl-meta-label tabular">{meta}</span>}
          <span className={`tt-chevron${expanded ? " is-open" : ""}`} aria-hidden="true">▸</span>
        </span>
      </button>

      {expanded && (
        <div className="fold-panel-enter">
          <BoundedStepItems
            items={items}
            getItemKey={getItemKey}
            renderItem={renderItem}
            itemUnit={itemUnit}
            initialLimit={initialLimit}
            listClassName={listClassName}
            footerClassName={footerClassName}
            showAll={showAll}
            onToggleShowAll={() => setShowAll(v => !v)}
          />
        </div>
      )}
    </div>
  );
}
