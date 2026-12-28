import type { KeyboardEvent as ReactKeyboardEvent, ReactNode, RefObject } from "react";

export type StagePanelDataAttrs = Readonly<Record<`data-${string}`, string | number | boolean | undefined>>;

export interface StagePanelProps {
  readonly panelId: string;
  readonly title: string;
  readonly subtitle?: string | undefined;
  readonly meta?: ReactNode | undefined;
  readonly badge?: ReactNode | undefined;
  readonly actions?: ReactNode | undefined;
  readonly toolbar?: ReactNode | undefined;
  readonly footer?: ReactNode | undefined;
  readonly titleInTab?: boolean | undefined;
  readonly padding?: "default" | "flush" | undefined;
  readonly className?: string | undefined;
  readonly bodyClassName?: string | undefined;
  readonly panelRef?: RefObject<HTMLElement | null> | undefined;
  readonly tabIndex?: number | undefined;
  readonly onKeyDown?: ((e: ReactKeyboardEvent<HTMLElement>) => void) | undefined;
  readonly ariaLabel?: string | undefined;
  readonly dataAttrs?: StagePanelDataAttrs | undefined;
  readonly children: ReactNode;
}

export function StagePanel({
  panelId,
  title,
  subtitle,
  meta,
  badge,
  actions,
  toolbar,
  footer,
  titleInTab = false,
  padding = "default",
  className,
  bodyClassName,
  panelRef,
  tabIndex,
  onKeyDown,
  ariaLabel,
  dataAttrs,
  children,
}: StagePanelProps) {
  const isFlush = padding === "flush";
  const headEmpty = Boolean(titleInTab && !badge && !subtitle && !meta && !actions);
  const classes = [
    "stage-panel",
    "stage-panel-enter",
    isFlush ? "is-flush" : "",
    titleInTab ? "is-title-in-tab" : "",
    headEmpty ? "is-head-empty" : "",
    className ?? "",
  ].filter(Boolean).join(" ");

  const bodyClasses = [
    "stage-panel-body",
    "scroller",
    isFlush ? "is-flush" : "",
    bodyClassName ?? "",
  ].filter(Boolean).join(" ");

  return (
    <section
      ref={panelRef}
      tabIndex={tabIndex}
      onKeyDown={onKeyDown}
      role="tabpanel"
      aria-label={ariaLabel ?? title}
      data-stage-panel={panelId}
      className={classes}
      {...dataAttrs}
    >
      <header className="stage-panel-head">
        <div className="stage-panel-head-main">
          <div className="stage-panel-title-row">
            <h2 className="stage-panel-title" title={title}>{title}</h2>
            {badge && <div className="stage-panel-badge">{badge}</div>}
          </div>
          {subtitle && <p className="stage-panel-subtitle">{subtitle}</p>}
          {meta && <div className="stage-panel-meta tabular">{meta}</div>}
        </div>
        {actions && <div className="stage-panel-actions">{actions}</div>}
      </header>

      {toolbar && <div className="stage-panel-toolbar">{toolbar}</div>}

      <div className={bodyClasses}>{children}</div>

      {footer && <footer className="stage-panel-footer">{footer}</footer>}
    </section>
  );
}

export interface StageEmptyStateProps {
  readonly icon?: ReactNode | undefined;
  readonly title: string;
  readonly description?: string | undefined;
  readonly action?: ReactNode | undefined;
  readonly dataAttr?: `data-${string}` | undefined;
  readonly role?: "status" | undefined;
}

export function StageEmptyState({
  icon,
  title,
  description,
  action,
  dataAttr,
  role,
}: StageEmptyStateProps) {
  const extraAttrs: StagePanelDataAttrs | undefined = dataAttr ? { [dataAttr]: "true" } : undefined;
  return (
    <div className="stage-empty" role={role} {...extraAttrs}>
      {icon && <div className="stage-empty-icon" aria-hidden="true">{icon}</div>}
      <div className="stage-empty-title">{title}</div>
      {description && <p className="stage-empty-desc">{description}</p>}
      {action && <div className="stage-empty-action">{action}</div>}
    </div>
  );
}
