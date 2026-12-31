import type { ChatApprovalCard } from "@pios/contracts";

interface ChatApprovalInlineProps {
  readonly approvals: readonly ChatApprovalCard[];
  readonly busyId: string | null;
  readonly ownerLabel?: string | ((card: ChatApprovalCard) => string) | undefined;
  readonly onRespond: (
    id: string,
    decision: "approved" | "denied",
    scope?: "once" | "session",
  ) => Promise<boolean>;
}

export function formatChatApprovalActionLabel(tool: string): string {
  const normalized = tool.trim().replace(/__/g, ".");
  if (normalized === "pi.write") return "写入工作区文件";
  if (normalized === "pi.edit") return "修改工作区文件";
  if (normalized === "pi.patch") return "批量修改工作区文件";
  if (normalized === "pi.bash") return "执行终端命令";
  if (normalized === "pi.terminal") return "操作常驻终端";
  if (normalized.startsWith("pi.browser.")) return "操作内置浏览器";
  if (normalized.startsWith("pi.desktop.")) return "操作助理电脑";
  if (normalized.startsWith("pi.host.")) return "操作本机桌面";
  if (normalized === "pi.mail.send") return "对外发送工作邮件";
  if (normalized === "pi.peer.ask") return "向互联电脑发送跨机协作请求";
  if (normalized === "pi.app.restart") return "重启并续跑 PiOS 应用";
  if (normalized === "pi.app.manage" || normalized === "pi.app_manage") return "管理 PiOS 配置";
  if (normalized === "pi.memory_remember" || normalized === "pi.memory.remember") return "记录长期规矩或偏好";
  if (normalized === "pi.memory_forget" || normalized === "pi.memory.forget") return "清理过时记忆";
  if (normalized === "pi.memory_reflect" || normalized === "pi.memory.reflect") return "综合反思记忆";
  if (normalized === "pi.org.manage" || normalized === "pi.org_manage") return "管理小组与成员";
  if (normalized === "pi.routine.manage" || normalized === "pi.routine_manage") return "管理定时任务";
  if (normalized === "pi.stage.present" || normalized === "pi.stage_present") return "推送工作台视图";
  if (normalized === "pi.mcp.call" || normalized.startsWith("pi.mcp.") || normalized.startsWith("mcp.")) {
    return "调用已登记的外部扩展";
  }
  return "执行辅助操作";
}

function formatParamValue(raw: string): string {
  const clean = raw.replace(/\s+/g, " ").trim();
  return clean.length > 140 ? `${clean.slice(0, 140)}…` : clean;
}

export function ChatApprovalInline({
  approvals,
  busyId,
  ownerLabel,
  onRespond,
}: ChatApprovalInlineProps) {
  const pending = approvals.filter(a => a.state === "pending");
  if (pending.length === 0) return null;

  return (
    <div className="chat-approval-stack" data-chat-approvals="true">
      {pending.map(card => {
        const isBusy = busyId === card.id;
        const paramEntries = Object.entries(card.parameters).filter(([, v]) => Boolean(v?.trim()));
        const who = typeof ownerLabel === "function" ? ownerLabel(card) : (ownerLabel || "派司");
        return (
          <div key={card.id} className="confirm-inline chat-approval-card" data-chat-approval-id={card.id}>
            <div className="ci-who">
              {who}请求你确认 · {formatChatApprovalActionLabel(card.tool)}
            </div>
            <div className="ci-what">{card.summary}</div>
            {paramEntries.length > 0 && (
              <dl className="chat-approval-params">
                {paramEntries.slice(0, 5).map(([key, val]) => (
                  <div key={key} className="chat-approval-param-row">
                    <dt>{key}</dt>
                    <dd>{formatParamValue(val)}</dd>
                  </div>
                ))}
              </dl>
            )}
            <div className="ci-actions">
              <button
                type="button"
                className="btn btn-sm btn-primary"
                data-chat-approval-allow={card.id}
                disabled={isBusy}
                onClick={() => void onRespond(card.id, "approved")}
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
                  onClick={() => void onRespond(card.id, "approved", "session")}
                >
                  本会话同类放行
                </button>
              )}
              <button
                type="button"
                className="btn btn-sm"
                data-chat-approval-deny={card.id}
                disabled={isBusy}
                onClick={() => void onRespond(card.id, "denied")}
              >
                拒绝
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}
