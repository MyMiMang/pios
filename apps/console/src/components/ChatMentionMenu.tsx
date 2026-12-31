import { useEffect, useRef } from "react";
import type {
  ArtifactId, ArtifactSummary, DepartmentView, ImportedFileSummary, RoleId, RoleView,
} from "@pios/contracts";
import { RoleAvatar } from "./RoleAvatar.tsx";

export interface MentionQueryRange { readonly start: number; readonly end: number; readonly query: string }
export type MentionCandidateKind = "import" | "artifact" | "role" | "folder";
export interface MentionCandidate {
  readonly id: string; readonly kind: MentionCandidateKind; readonly label: string;
  readonly subtitle: string; readonly insertText: string;
  readonly importId?: string | undefined; readonly artifactId?: ArtifactId | undefined;
  readonly roleAvatar?: Readonly<{ roleId: RoleId; roleKind: RoleView["kind"]; departmentId: string; indexInDept: number }> | undefined;
}
export const MENTION_FOLDER_ITEM: MentionCandidate = {
  id: "mention:folder", kind: "folder", label: "选择本地文件夹…", subtitle: "选择目录并将路径插入当前输入", insertText: "",
};

export function detectMentionQuery(text: string, caret: number): MentionQueryRange | null {
  const pos = Math.max(0, Math.min(caret, text.length));
  const before = text.slice(0, pos);
  const match = /(?:^|\s)(@[^\s@]*)$/.exec(before);
  if (!match) return null;
  const token = match[1]!;
  return { start: pos - token.length, end: pos, query: token.slice(1) };
}

export function buildMentionCandidates(input: {
  readonly importedFiles: readonly ImportedFileSummary[];
  readonly artifacts: readonly ArtifactSummary[];
  readonly departments: readonly DepartmentView[];
}): readonly MentionCandidate[] {
  const items: MentionCandidate[] = [];
  for (const imp of input.importedFiles) {
    items.push({
      id: `import:${imp.id}`,
      kind: "import",
      label: imp.name,
      subtitle: "已导入参考资料 · 选中自动附带",
      insertText: `@${imp.name} `,
      importId: imp.id,
    });
  }
  for (const art of input.artifacts.slice(0, 12)) {
    items.push({
      id: `artifact:${art.id}`,
      kind: "artifact",
      label: art.title,
      subtitle: `项目成品 v${art.version} · 选中自动附带`,
      insertText: `@${art.title} `,
      artifactId: art.id,
    });
  }
  for (const dept of input.departments) {
    if (dept.lifecycle === "archived") continue;
    const members: readonly RoleView[] = [dept.head, ...dept.specialists.filter(s => s.status === "active")];
    members.forEach((role, idx) => {
      items.push({
        id: `role:${role.id}`,
        kind: "role",
        label: role.profile.title,
        subtitle: role.kind === "head" ? `${dept.name} · 组长` : `${dept.name} · 专员`,
        insertText: `@${role.profile.title} `,
        roleAvatar: { roleId: role.id, roleKind: role.kind, departmentId: dept.id, indexInDept: idx },
      });
    });
  }
  return items;
}

export function filterMentionCandidates(
  items: readonly MentionCandidate[],
  rawQuery: string,
): readonly MentionCandidate[] {
  const q = rawQuery.trim().toLowerCase();
  const matched = q
    ? items.filter(i => `${i.label} ${i.subtitle}`.toLowerCase().includes(q)).slice(0, 12)
    : items.slice(0, 12);
  return [...matched, MENTION_FOLDER_ITEM];
}

export function applyMentionSelection(
  text: string,
  range: Pick<MentionQueryRange, "start" | "end">,
  insertText: string,
): { readonly nextText: string; readonly nextCaret: number } {
  const before = text.slice(0, range.start);
  const after = text.slice(range.end);
  const insert = after.startsWith(" ") && insertText.endsWith(" ")
    ? insertText.slice(0, -1)
    : insertText;
  return { nextText: `${before}${insert}${after}`, nextCaret: before.length + insert.length };
}

interface ChatMentionMenuProps {
  readonly items: readonly MentionCandidate[]; readonly activeIndex: number;
  readonly onHoverIndex: (idx: number) => void; readonly onSelect: (item: MentionCandidate) => void;
}
const KIND_TAG: Readonly<Record<MentionCandidateKind, { readonly text: string; readonly cls: string }>> = {
  import: { text: "资料", cls: "tag tag-ok" }, artifact: { text: "成品", cls: "tag tag-accent" },
  role: { text: "成员", cls: "tag" }, folder: { text: "目录", cls: "tag" },
};

export function ChatMentionMenu({ items, activeIndex, onHoverIndex, onSelect }: ChatMentionMenuProps) {
  const activeRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => { activeRef.current?.scrollIntoView({ block: "nearest" }); }, [activeIndex, items.length]);
  if (items.length === 0) return null;

  return (
    <div className="slash-menu-pop scroller" role="listbox" aria-label="@ 快捷引用候选" data-mention-menu="true">
      <div className="slash-menu-head">
        <span>@ 引用资料、成品或小组成员</span>
        <span className="field-help">↑↓ 选择 · Enter / Tab 插入 · Esc 关闭</span>
      </div>
      {items.map((item, idx) => {
        const active = idx === activeIndex;
        const badge = KIND_TAG[item.kind];
        return (
          <button
            key={item.id}
            ref={active ? activeRef : null}
            type="button"
            role="option"
            aria-selected={active}
            className={`slash-menu-item${active ? " is-active" : ""}`}
            data-mention-option={item.id}
            onMouseEnter={() => onHoverIndex(idx)}
            onMouseDown={e => { e.preventDefault(); onSelect(item); }}
          >
            <div className="mention-item-row">
              {item.roleAvatar ? (
                <RoleAvatar
                  roleId={item.roleAvatar.roleId}
                  roleKind={item.roleAvatar.roleKind}
                  departmentId={item.roleAvatar.departmentId}
                  indexInDept={item.roleAvatar.indexInDept}
                  size="xs"
                />
              ) : (
                <span className={badge.cls}>{badge.text}</span>
              )}
              <span className="mention-item-meta">
                <span className="mention-item-label">{item.label}</span>
                <span className="mention-item-sub">{item.subtitle}</span>
              </span>
            </div>
          </button>
        );
      })}
    </div>
  );
}
