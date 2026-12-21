import type { ChatTarget, ChatTargetView, MessageId, SegmentId } from "../../contracts/src/index.ts";
import { all, input, one, type Ledger } from "./ledger.ts";
import { company, messageRow, role } from "./records.ts";
import { getDepartmentViews } from "./views.ts";
import { getMessageResult } from "./outputs.ts";
import { key, shape } from "./validate.ts";

export function chatTargets(l: Ledger): ChatTargetView[] {
  const org = company(l), executive = role(l, org.executiveRoleId);
  return [
    { kind: "front", title: "派司前台", departmentId: null, profileRev: executive.rev },
    { kind: "brain", title: "总控大脑", departmentId: null, profileRev: executive.rev },
    ...getDepartmentViews(l).filter(d => d.lifecycle === "active").flatMap(d => [d.head, ...d.specialists]
      .filter(r => r.status === "active").map(r => ({ kind: "role" as const, roleId: r.id,
        title: r.profile.title, departmentId: d.id, profileRev: r.rev }))),
  ];
}

export function chatHistory(l: Ledger, target: ChatTarget, segmentId?: SegmentId, limit = 30, before?: MessageId) {
  shape(target, ["kind", "roleId"]);
  input(target.kind === "front" || target.kind === "brain" || target.kind === "role");
  input(target.kind === "role" || !("roleId" in target));
  input(target.kind === "role" || segmentId !== undefined);
  input(Number.isSafeInteger(limit) && limit > 0 && limit <= 100);
  const segment = segmentId === undefined ? null : key(segmentId);
  const roleId = target.kind === "role" ? key(target.roleId) : company(l).executiveRoleId;
  const lane = target.kind === "brain" ? "brain" : "front";
  if (target.kind === "role") input(roleId !== company(l).executiveRoleId);
  const from = `FROM inbox_messages m JOIN role_versions v ON v.id=m.executive_role_version_id
    LEFT JOIN chat_lanes c ON c.message_id=m.id WHERE (? IS NULL OR m.segment_id=?) AND m.ephemeral=0 AND v.role_id=?
    AND COALESCE(c.lane,'front')=?`;
  const scope = [segment, segment, roleId, lane] as const;
  const anchor = before === undefined ? null : Number(one(l, `SELECT m.rowid ${from} AND m.id=?`, ...scope, key(before)).rowid);
  return all(l, `SELECT m.*,c.lane ${from} AND (? IS NULL OR m.rowid<?) ORDER BY m.rowid DESC LIMIT ?`,
    ...scope, anchor, anchor, limit).reverse().map(row => {
    const message = messageRow(row);
    return { message, result: getMessageResult(l, message.id) };
  });
}
