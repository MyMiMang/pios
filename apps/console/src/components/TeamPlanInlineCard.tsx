import type { ModelPick } from "@pios/contracts";
import type { ChannelOption } from "../api/catalog.ts";
import {
  buildProvisionDraftFromTeamPlan, formatTeamPlanEffortLabel, type ParsedTeamPlan,
} from "../api/team-plan-card.ts";
import type { TeamProvisionDraft } from "../api/team-templates.ts";

interface TeamPlanInlineCardProps {
  readonly plan: ParsedTeamPlan;
  readonly channels: readonly ChannelOption[];
  readonly fallbackModel: ModelPick;
  readonly onOpen: (draft: TeamProvisionDraft) => void;
}

function summarizeLines(raw: string): string {
  return raw
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
    .join("；");
}

export function TeamPlanInlineCard({
  plan,
  channels,
  fallbackModel,
  onOpen,
}: TeamPlanInlineCardProps) {
  const headResp = summarizeLines(plan.head.responsibilities);
  const memberCountLabel = plan.members.length > 0
    ? `组长 + ${plan.members.length} 位成员`
    : "仅组长";

  const handleOpen = () => {
    onOpen(buildProvisionDraftFromTeamPlan(plan, channels, fallbackModel));
  };

  return (
    <section
      className="team-plan-card"
      data-team-plan-card={plan.name}
      aria-label={`常设小组规划建议：${plan.name}`}
    >
      <div className="team-plan-head">
        <div className="team-plan-title-wrap">
          <span className="tag tag-accent">常设小组规划建议</span>
          <strong className="team-plan-name">{plan.name}</strong>
        </div>
        <span className="tag">{memberCountLabel}</span>
      </div>

      <p className="team-plan-charter">{plan.charter}</p>

      {plan.workspaceDir && (
        <div className="team-plan-workspace" data-team-plan-workspace="true">
          <span className="team-plan-ws-label">专属目录</span>
          <code className="team-plan-ws-path">{plan.workspaceDir}</code>
        </div>
      )}

      <div className="team-plan-roster">
        <div className="team-plan-role">
          <div className="team-plan-role-top">
            <span className="tag tag-ok">组长</span>
            <strong>{plan.head.title}</strong>
          </div>
          {headResp && <div className="team-plan-role-resp">{headResp}</div>}
        </div>

        {plan.members.map((member, idx) => {
          const resp = summarizeLines(member.responsibilities);
          return (
            <div key={`${member.title}-${idx}`} className="team-plan-role">
              <div className="team-plan-role-top">
                <span className="tag">成员</span>
                <strong>{member.title}</strong>
                <span className="team-plan-effort">{formatTeamPlanEffortLabel(member.effort)}</span>
              </div>
              {resp && <div className="team-plan-role-resp">{resp}</div>}
            </div>
          );
        })}
      </div>

      <div className="team-plan-foot">
        <span className="team-plan-hint">
          点开后只需确认每位成员的模型与思考强度即可创建（其余配置与常用工具已自动配齐）。
        </span>
        <button
          type="button"
          className="btn btn-sm btn-primary"
          data-open-team-plan="true"
          onClick={handleOpen}
        >
          打开预配卡并创建小组
        </button>
      </div>
    </section>
  );
}
