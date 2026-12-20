import type { ChatApprovalCard } from "@pios/contracts";

interface ChatApprovalInlineProps {
  readonly approvals: readonly ChatApprovalCard[];
  readonly busyId: string | null;
  readonly onRespond: (id: string, decision: "approved" | "denied") => Promise<boolean>;
}

function formatActionLabel(tool: string): string {
  if (tool === "pi.write") return "写入工作区文件";
  if (tool === "pi.edit") return "修改工作区文件";
  if (tool === "pi.bash") return "执行终端命令";
  if (tool.startsWith("pi.browser.")) return "操作内置浏览器";
  if (tool.startsWith("pi.desktop.")) return "操作助理电脑";
  if (tool.startsWith("pi.host.")) return "操作本机桌面";
  if (tool === "pi.mail.send") return "对外发送工作邮件";
  if (tool === "pi.app.restart") return "重启并续跑 PiOS 应用";
  if (tool === "pi.memory.remember") return "记录长期规矩或偏好";
  if (tool.startsWith("mcp__") || tool.startsWith("mcp.")) return "调用已登记的外部扩展";
  return "执行辅助操作";
}

function formatParamValue(raw: string): string {
  const clean = raw.replace(/\s+/g, " ").trim();
  return clean.length > 140 ? `${clean.slice(0, 140)}…` : clean;
}

export function ChatApprovalInline({
  approvals,
  busyId,
  onRespond,
}: ChatApprovalInlineProps) {
  const pending = approvals.filter(a => a.state === "pending");
  if (pending.length === 0) return null;

  return (
    <div className="chat-approval-stack" data-chat-approvals="true">
      {pending.map(card => {
        const isBusy = busyId === card.id;
        const paramEntries = Object.entries(card.parameters).filter(([, v]) => Boolean(v?.trim()));
        return (
          <div key={card.id} className="confirm-inline chat-approval-card" data-chat-approval-id={card.id}>
            <div className="ci-who">
              派司请求你确认 · {formatActionLabel(card.tool)}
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
