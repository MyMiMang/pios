import type { MessageInput, MissionId, WorkRoute, WorkRouted } from "../../contracts/src/index.ts";
import { receive } from "./inbox.ts";
import { find, input, requireThat, str, type Ledger } from "./ledger.ts";
import { department, mission } from "./records.ts";
import { dispatchRun, queueRun } from "./runs.ts";
import { createMission } from "./tasks.ts";
import { key, list, shape } from "./validate.ts";

/** Owner-command path only: no model tool, no new roles, and the same transactional delegation. */
export function routeStanding(l: Ledger, route: Extract<WorkRoute, { kind: "standing" }>, data: Pick<MessageInput, "clientId" | "content" | "segmentId">): WorkRouted {
  shape(route, ["kind", "departmentId", "mission"]);
  shape(data, ["clientId", "content", "segmentId"]);
  const { departmentId, mission: plan } = route;
  shape(plan, ["title", "goal", "hardConstraints", "acceptance", "assignments"]);
  const [assignment] = list(plan.assignments ?? [], 1, 1);
  shape(assignment, ["department", "task"]);
  shape(assignment.department, ["reuse"]);
  input("reuse" in assignment.department && assignment.department.reuse === key(departmentId));
  const received = receive(l, data, { standing: plan });
  if (!received.created) {
    const row = find(l, "SELECT id FROM missions WHERE source_message_id=?", received.message.id);
    requireThat(row, "Missing routed mission", "integrity_error");
    return { route: "standing", message: received.message, mission: mission(l, str<MissionId>(row, "id")) };
  }
  const dept = department(l, departmentId);
  requireThat(dept.kind === "standing" && dept.lifecycle === "active", "Requires an active standing department");
  const run = queueRun(l, { kind: "chat", messageId: received.message.id });
  dispatchRun(l, run.id);
  return { route: "standing", message: received.message, mission: createMission(l, run.id, received.message.id, plan) };
}
