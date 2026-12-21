import type { ChatTarget, ChatTargetView } from "@pios/contracts";

interface ChatTargetBarProps {
  readonly targets: readonly ChatTargetView[];
  readonly active: ChatTarget;
  readonly onSelect: (target: ChatTarget) => void;
}

function targetKey(t: ChatTarget): string {
  return t.kind === "role" ? `role:${t.roleId}` : t.kind;
}

export function ChatTargetBar({ targets, active, onSelect }: ChatTargetBarProps) {
  if (targets.length === 0) return null;
  const activeKey = targetKey(active);
  return (
    <div className="chat-target-bar" role="tablist" aria-label="选择直聊对象">
      <span className="field-help" style={{ marginRight: 4, whiteSpace: "nowrap" }}>对话对象</span>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
        {targets.map(item => {
          const key = targetKey(item);
          const selected = key === activeKey;
          const nextTarget: ChatTarget = item.kind === "role"
            ? { kind: "role", roleId: item.roleId }
            : { kind: item.kind };
          return (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={selected}
              data-chat-target={key}
              className={`btn btn-sm ${selected ? "btn-primary" : "btn-ghost"}`}
              style={{ height: 26, padding: "0 10px", fontSize: 12 }}
              onClick={() => onSelect(nextTarget)}
            >
              {item.title}
            </button>
          );
        })}
      </div>
    </div>
  );
}
