import type { Mission, MissionId, RunId, StandingMessage, WorkRoute, WorkRouted } from "../../contracts/src/index.ts";
import { executiveChat } from "./access.ts";
import { receive } from "./inbox.ts";
import { emit, find, input, requireThat, str, type Ledger } from "./ledger.ts";
import { department, message, mission } from "./records.ts";
import { dispatchRun, queueRun } from "./runs.ts";
import { createMission } from "./tasks.ts";
import { key, list, shape } from "./validate.ts";

/** A permanent receipt, its project, and the validated binding are prepared before dispatch. */
export function routeStanding(l: Ledger, route: Extract<WorkRoute, { kind: "standing" }>, data: StandingMessage,
  bindWorkspace?: (root: Mission) => void, sourceRunId?: RunId): WorkRouted {
  shape(route, ["kind", "departmentId", "mission"]);
  shape(data, ["clientId", "content", "segmentId", "attachments", "importedFiles"]);
  const { departmentId, mission: plan } = route;
  shape(plan, ["title", "goal", "hardConstraints", "acceptance", "assignments"]);
  const [assignment] = list(plan.assignments ?? [], 1, 1);
  shape(assignment, ["department", "task"]);
  shape(assignment.department, ["reuse"]);
  input("reuse" in assignment.department && assignment.department.reuse === key(departmentId));
  // Reuse the actual inbound message (including attachments) for tool calls; never create a hidden duplicate.
  const received = sourceRunId ? { message: message(l, executiveChat(l, sourceRunId)), created: false }
    : receive(l, data, { standing: plan });
  const existing = find(l, "SELECT id FROM missions WHERE source_message_id=?", received.message.id);
  if (existing) {
    const existingId = str<MissionId>(existing, "id");
    requireThat(find(l, "SELECT 1 FROM tasks WHERE mission_id=? AND department_id=? AND depth=1", existingId, departmentId),
      "This message was already routed to another department");
    return { route: "standing", message: received.message, mission: mission(l, existingId) };
  }
  requireThat(sourceRunId || received.created, "Missing routed mission", "integrity_error");
  const dept = department(l, departmentId);
  requireThat(dept.kind === "standing" && dept.lifecycle === "active", "Requires an active standing department");
  const runId = sourceRunId ?? dispatchRun(l, queueRun(l, { kind: "chat", messageId: received.message.id }).id).id;
  const root = createMission(l, runId, received.message.id, plan, !sourceRunId);
  bindWorkspace?.(root);
  emit(l, "mission", root.id, root.rev, "mission.workspace_ready", "项目已可调度", root.id);
  return { route: "standing", message: received.message, mission: root };
}
