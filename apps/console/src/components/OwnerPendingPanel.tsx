import { useState, type RefObject } from "react";
import type {
  ApprovalId, ApprovalTrustSnapshot, ConsoleSnapshot, IncidentId, MissionId, ModelPick, RoleId,
  RunId, TaskId,
} from "@pios/contracts";
import type { ChannelOption } from "../api/catalog.ts";
import type { RespondHeadDecisionInput } from "../api/host-head-decisions.ts";
import type { ApprovalGrantClearFilter } from "../api/pi-extras-types.ts";
import {
  formatApprovalActionHint,
  formatChatApprovalParamsForOwner,
  formatPendingChatActionLabel,
  OWNER_PENDING_ACTION_HINTS,
  OWNER_PENDING_EMPTY_DESC,
  OWNER_PENDING_EMPTY_TITLE,
  type OwnerPendingSummary,
} from "../api/pending-inbox-format.ts";
import type { ApprovalDisplay } from "../api/types.ts";
import { isImeEvent } from "../utils/ime.ts";
import { ApprovalTrustStrip } from "./ApprovalTrustStrip.tsx";
import { UnresolvedEffectCard } from "./ChatCards.tsx";
import { HeadDecisionCard } from "./HeadDecisionCard.tsx";
import { OwnerEscalationCardList } from "./OwnerEscalationCard.tsx";
import { StageEmptyState, StagePanel } from "./StagePanel.tsx";

export interface OwnerPendingPanelProps {
  readonly panelRef?: RefObject<HTMLElement | null> | undefined;
  readonly focusSeq: number;
  readonly summary: OwnerPendingSummary;
  readonly snapshot: ConsoleSnapshot;
  readonly channels: readonly ChannelOption[];
  readonly escalationBusyId?: string | null | undefined;
  readonly chatApprovalBusyId: string | null;
  readonly headDecisionBusyId?: string | null | undefined;
  readonly approvalTrust?: ApprovalTrustSnapshot | undefined;
  readonly trustGrantBusy?: boolean | undefined;
  readonly onClearApprovalGrants?: ((filter?: ApprovalGrantClearFilter) => Promise<boolean> | void) | undefined;
  readonly onBackToScene: () => void;
  readonly onCloseInspector?: (() => void) | undefined;
  readonly onOpenTakeover: (roleId: RoleId) => void;
  readonly onRespondChatApproval: (
    id: string,
    decision: "approved" | "denied",
    scope?: "once" | "session",
  ) => Promise<boolean>;
  readonly onRespondApproval: (
    id: ApprovalId,
    approve: boolean,
    answer?: string,
    trustScope?: "once" | "mission",
  ) => void;
  readonly onRespondHeadDecision?: ((input: RespondHeadDecisionInput) => Promise<boolean>) | undefined;
  readonly onConfirmEffects: (missionId: MissionId, runId: RunId, expectedEpoch: number, note: string) => void;
  readonly onOwnerRetryTask: (
    taskId: TaskId,
    opts?: { readonly incidentId?: IncidentId; readonly selection?: ModelPick; readonly note?: string },
  ) => Promise<boolean>;
  readonly onOwnerResolveIncident: (incidentId: IncidentId, note?: string) => Promise<boolean>;
}

function PendingApprovalItemCard({
  approval,
  missionTrustable,
  onRespond,
}: {
  readonly approval: ApprovalDisplay;
  readonly missionTrustable?: ApprovalTrustSnapshot["missionTrustable"] | undefined;
  readonly onRespond: (
    id: ApprovalId,
    approve: boolean,
    answer?: string,
    trustScope?: "once" | "mission",
  ) => void;
}) {
  const [answerText, setAnswerText] = useState("");
  const isQuestion = approval.kind === "question";
  const trustMeta = approval.kind === "tool" ? missionTrustable?.[approval.id] : undefined;

  return (
    <article className="owner-pending-card" data-pending-approval-id={approval.id}>
      <div className="owner-pending-item-who">
        <span>{approval.who}</span>
        <span className="owner-pending-item-tag">{isQuestion ? "等你回复" : "等你授权"}</span>
      </div>
      <div className="owner-pending-item-what">{approval.what}</div>
      <div className="owner-pending-item-action">需要你做：{formatApprovalActionHint(approval)}</div>
      {isQuestion ? (
        <div className="owner-pending-form">
          <input
            type="text"
            className="text-input"
            value={answerText}
            onChange={e => setAnswerText(e.target.value)}
            onKeyDown={e => {
              if (e.key === "Enter" && !isImeEvent(e) && answerText.trim()) {
                e.preventDefault();
                onRespond(approval.id, true, answerText);
              }
            }}
            placeholder="输入简短回复…"
            aria-label={`回复 ${approval.who}`}
          />
          <div className="owner-pending-actions">
            <button
              type="button"
              className="btn btn-sm btn-primary"
              data-pending-approval-yes={approval.id}
              disabled={!answerText.trim()}
              onClick={() => onRespond(approval.id, true, answerText)}
            >
              {approval.yesText}
            </button>
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              data-pending-approval-no={approval.id}
              onClick={() => onRespond(approval.id, false)}
            >
              {approval.noText}
            </button>
          </div>
        </div>
      ) : (
        <div className="owner-pending-actions">
          <button
            type="button"
            className="btn btn-sm btn-primary"
            data-pending-approval-yes={approval.id}
            onClick={() => onRespond(approval.id, true)}
          >
            {approval.yesText}
          </button>
          {trustMeta && (
            <button
              type="button"
              className="btn btn-sm btn-soft"
              data-pending-approval-mission={approval.id}
              title={`本项目内自动放行「${trustMeta.label}」（高危与外发操作仍会拦截）`}
              onClick={() => onRespond(approval.id, true, undefined, "mission")}
            >
              本项目同类放行
            </button>
          )}
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            data-pending-approval-no={approval.id}
            onClick={() => onRespond(approval.id, false)}
          >
            {approval.noText}
          </button>
        </div>
      )}
    </article>
  );
}

const NOOP_HEAD_DECISION = async () => false;

const CHECK_CIRCLE_ICON = (
  <svg width="20" height="20" viewBox="0 0 20 20" fill="none">
    <circle cx="10" cy="10" r="8" stroke="currentColor" strokeWidth="1.4" />
    <path d="M6.7 10.2l2.1 2.1 4.5-4.6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export function OwnerPendingPanel({
  panelRef,
  focusSeq,
  summary,
  snapshot,
  channels,
  escalationBusyId = null,
  chatApprovalBusyId,
  headDecisionBusyId = null,
  approvalTrust,
  trustGrantBusy = false,
  onClearApprovalGrants,
  onBackToScene,
  onCloseInspector,
  onOpenTakeover,
  onRespondChatApproval,
  onRespondApproval,
  onRespondHeadDecision,
  onConfirmEffects,
  onOwnerRetryTask,
  onOwnerResolveIncident,
}: OwnerPendingPanelProps) {
  const pulseClass = focusSeq > 0 ? (focusSeq % 2 === 1 ? " is-pulse-a" : " is-pulse-b") : "";
  const activeGrants = approvalTrust?.grants ?? [];
  const pendingApprovalsList = summary.pendingApprovals ?? [];
  const decideCount = (summary.pendingHeadDecisions?.length ?? 0)
    + (summary.ownerEscalatedIncidents?.length ?? 0)
    + pendingApprovalsList.filter(a => a.kind === "question").length;
  const allowCount = (summary.pendingChatApprovals?.length ?? 0)
    + pendingApprovalsList.filter(a => a.kind !== "question").length;
  const handsOnCount = (summary.awaitingTakeoverItems?.length ?? 0) + (summary.unresolvedEffects?.length ?? 0);

  const actions = (
    <>
      <button
        type="button"
        className="owner-pending-link-btn"
        data-pending-back-scene="true"
        onClick={onBackToScene}
      >
        返回现场
      </button>
      <button
        type="button"
        className="owner-pending-link-btn"
        data-pending-close="true"
        onClick={() => onCloseInspector?.()}
      >
        收起
      </button>
    </>
  );

  return (
    <StagePanel
      panelId="pending"
      title="待你确认"
      badge={summary.totalPending > 0 ? (
        <span className="orca-side-badge tabular" data-owner-pending-count={summary.totalPending}>
          {summary.totalPending} 项
        </span>
      ) : undefined}
      actions={actions}
      panelRef={panelRef}
      tabIndex={-1}
      className={`owner-pending-panel${pulseClass}`}
      dataAttrs={{
        "data-owner-pending-panel": "true",
        "data-pending-focus-seq": focusSeq,
      }}
    >
      {onClearApprovalGrants && (
        <ApprovalTrustStrip
          grants={activeGrants}
          busy={trustGrantBusy}
          onClear={onClearApprovalGrants}
          className="is-pending-top"
        />
      )}
      {summary.totalPending === 0 ? (
        <StageEmptyState
          icon={CHECK_CIRCLE_ICON}
          title={OWNER_PENDING_EMPTY_TITLE}
          description={OWNER_PENDING_EMPTY_DESC}
          dataAttr="data-owner-pending-empty"
        />
      ) : (
        <div className="owner-pending-list" data-owner-pending-list="true">
          <div className="pending-triage-bar" data-pending-triage-bar="true" aria-label="待办分类概览">
            <span className={`pending-triage-chip${decideCount > 0 ? " is-active" : ""}`} data-triage-bucket="decide">
              <span>请你拍板</span>
              <span className="pending-triage-count tabular">{decideCount}</span>
            </span>
            <span className={`pending-triage-chip${allowCount > 0 ? " is-active" : ""}`} data-triage-bucket="allow">
              <span>请你放行</span>
              <span className="pending-triage-count tabular">{allowCount}</span>
            </span>
            <span className={`pending-triage-chip${handsOnCount > 0 ? " is-active" : ""}`} data-triage-bucket="hands-on">
              <span>请你动手</span>
              <span className="pending-triage-count tabular">{handsOnCount}</span>
            </span>
          </div>
          {summary.pendingHeadDecisions.length > 0 && (
            <div className="owner-pending-group" data-pending-group="head-decision">
              <div className="owner-pending-group-head">
                <span className="owner-pending-group-title">组长方案与方向待你拍板</span>
                <span className="owner-pending-group-count tabular">{summary.pendingHeadDecisions.length} 项</span>
              </div>
              <p className="owner-pending-hint">{OWNER_PENDING_ACTION_HINTS.headDecision}</p>
              {summary.pendingHeadDecisions.map(decision => (
                <HeadDecisionCard
                  key={decision.id}
                  decision={decision}
                  variant="panel"
                  busy={headDecisionBusyId === decision.id}
                  onRespond={onRespondHeadDecision ?? NOOP_HEAD_DECISION}
                />
              ))}
            </div>
          )}

          {summary.ownerEscalatedIncidents.length > 0 && (
            <div className="owner-pending-group" data-pending-group="escalation">
              <div className="owner-pending-group-head">
                <span className="owner-pending-group-title">异常升级等你拍板</span>
                <span className="owner-pending-group-count tabular">{summary.ownerEscalatedIncidents.length} 项</span>
              </div>
              <p className="owner-pending-hint">{OWNER_PENDING_ACTION_HINTS.escalation}</p>
              <OwnerEscalationCardList
                incidents={summary.ownerEscalatedIncidents}
                snapshot={snapshot}
                unresolvedEffects={summary.unresolvedEffects}
                channels={channels}
                busyId={escalationBusyId}
                popoverPlacement="below-right"
                onRetryTask={onOwnerRetryTask}
                onResolveIncident={onOwnerResolveIncident}
              />
            </div>
          )}

          {summary.awaitingTakeoverItems.length > 0 && (
            <div className="owner-pending-group" data-pending-group="takeover">
              <div className="owner-pending-group-head">
                <span className="owner-pending-group-title">网页需要你亲自登录或验证</span>
                <span className="owner-pending-group-count tabular">{summary.awaitingTakeoverItems.length} 项</span>
              </div>
              {summary.awaitingTakeoverItems.map(item => (
                <article
                  key={item.roleId}
                  className="owner-pending-card is-warn"
                  data-pending-takeover-item={item.roleId}
                >
                  <div className="owner-pending-item-who">
                    <span>{item.displayName}</span>
                    <span className="owner-pending-item-tag is-warn">等待接管</span>
                  </div>
                  <div className="owner-pending-item-what">
                    {item.displayName}打开的网页正等待你亲自登录或完成验证。
                  </div>
                  {(item.taskSummary || item.browserUrl) && (
                    <dl className="owner-pending-params">
                      {item.taskSummary && (
                        <div className="owner-pending-param-row">
                          <dt>正在处理</dt>
                          <dd>{item.taskSummary}</dd>
                        </div>
                      )}
                      {item.browserUrl && (
                        <div className="owner-pending-param-row">
                          <dt>网页地址</dt>
                          <dd>{item.browserUrl}</dd>
                        </div>
                      )}
                    </dl>
                  )}
                  <div className="owner-pending-item-action">需要你做：{OWNER_PENDING_ACTION_HINTS.takeover}</div>
                  <div className="owner-pending-actions">
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      data-pending-open-takeover={item.roleId}
                      onClick={() => onOpenTakeover(item.roleId)}
                    >
                      前往接管网页
                    </button>
                  </div>
                </article>
              ))}
            </div>
          )}

          {summary.pendingChatApprovals.length > 0 && (
            <div className="owner-pending-group" data-pending-group="chat-approval">
              <div className="owner-pending-group-head">
                <span className="owner-pending-group-title">对话里的即时操作确认</span>
                <span className="owner-pending-group-count tabular">{summary.pendingChatApprovals.length} 项</span>
              </div>
              {summary.pendingChatApprovals.map(card => {
                const isBusy = chatApprovalBusyId === card.id;
                const params = formatChatApprovalParamsForOwner(card.parameters);
                return (
                  <article
                    key={card.id}
                    className="owner-pending-card"
                    data-pending-chat-approval={card.id}
                  >
                    <div className="owner-pending-item-who">
                      <span>派司请求你确认 · {formatPendingChatActionLabel(card.tool)}</span>
                    </div>
                    <div className="owner-pending-item-what">{card.summary}</div>
                    <div className="owner-pending-item-action">需要你做：{OWNER_PENDING_ACTION_HINTS.chatApproval}</div>
                    {params.length > 0 && (
                      <dl className="owner-pending-params">
                        {params.map(entry => (
                          <div key={entry.id} className="owner-pending-param-row">
                            <dt>{entry.label}</dt>
                            <dd>{entry.value}</dd>
                          </div>
                        ))}
                      </dl>
                    )}
                    <div className="owner-pending-actions">
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        data-pending-chat-allow={card.id}
                        disabled={isBusy}
                        onClick={() => void onRespondChatApproval(card.id, "approved")}
                      >
                        {isBusy ? "处理中…" : "允许这一次"}
                      </button>
                      {card.trustCategory && (
                        <button
                          type="button"
                          className="btn btn-sm btn-soft"
                          data-chat-approval-allow-session={card.id}
                          disabled={isBusy}
                          title={`本次会话内自动放行「${card.trustLabel ?? "同类安全操作"}」（高危与外发操作仍会拦截）`}
                          onClick={() => void onRespondChatApproval(card.id, "approved", "session")}
                        >
                          本会话同类放行
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn btn-sm"
                        data-pending-chat-deny={card.id}
                        disabled={isBusy}
                        onClick={() => void onRespondChatApproval(card.id, "denied")}
                      >
                        拒绝
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}

          {summary.pendingApprovals.length > 0 && (
            <div className="owner-pending-group" data-pending-group="approval">
              <div className="owner-pending-group-head">
                <span className="owner-pending-group-title">任务授权与提问</span>
                <span className="owner-pending-group-count tabular">{summary.pendingApprovals.length} 项</span>
              </div>
              {summary.pendingApprovals.map(approval => (
                <PendingApprovalItemCard
                  key={approval.id}
                  approval={approval}
                  missionTrustable={approvalTrust?.missionTrustable}
                  onRespond={onRespondApproval}
                />
              ))}
            </div>
          )}

          {summary.unresolvedEffects.length > 0 && (
            <div className="owner-pending-group" data-pending-group="effect">
              <div className="owner-pending-group-head">
                <span className="owner-pending-group-title">外部操作结果待核实</span>
                <span className="owner-pending-group-count tabular">{summary.unresolvedEffects.length} 项</span>
              </div>
              <p className="owner-pending-hint">{OWNER_PENDING_ACTION_HINTS.unresolvedEffect}</p>
              {summary.unresolvedEffects.map(item => (
                <UnresolvedEffectCard
                  key={item.runId}
                  item={item}
                  onConfirm={onConfirmEffects}
                />
              ))}
            </div>
          )}
        </div>
      )}
    </StagePanel>
  );
}
