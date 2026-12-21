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

export function chatHistory(l: Ledger, target: ChatTarget, segmentId: SegmentId, limit = 30, before?: MessageId) {
  shape(target, ["kind", "roleId"]);
  input(target.kind === "front" || target.kind === "brain" || target.kind === "role");
  input(target.kind === "role" || !("roleId" in target));
  input(Number.isSafeInteger(limit) && limit > 0 && limit <= 50);
  const roleId = target.kind === "role" ? key(target.roleId) : company(l).executiveRoleId;
  const lane = target.kind === "brain" ? "brain" : "front";
  if (target.kind === "role") input(roleId !== company(l).executiveRoleId);
  const anchor = before === undefined ? null : Number(one(l, "SELECT rowid FROM inbox_messages WHERE id=? AND segment_id=?", key(before), key(segmentId)).rowid);
  return all(l, `SELECT m.*,c.lane FROM inbox_messages m JOIN role_versions v ON v.id=m.executive_role_version_id
    LEFT JOIN chat_lanes c ON c.message_id=m.id WHERE m.segment_id=? AND m.ephemeral=0 AND v.role_id=?
    AND COALESCE(c.lane,'front')=? AND (? IS NULL OR m.rowid<?) ORDER BY m.rowid DESC LIMIT ?`,
  key(segmentId), roleId, lane, anchor, anchor, limit).reverse().map(row => {
    const message = messageRow(row);
    return { message, result: getMessageResult(l, message.id) };
  });
}
