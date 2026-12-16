import type { RunInput } from "../../contracts/src/index.ts";
import { consumeApproval, createApproval, expireDue, respondApproval } from "./approvals.ts";
import { exportArtifact, reviseDeliverable, submitArtifact, verifyArtifact } from "./artifacts.ts";
import { cancelMission, confirmEffects, markRunDrained, pauseMission, resumeMission } from "./control.ts";
import { submitMessage, turnPage } from "./inbox.ts";
import { read, requireThat, write, type Ledger } from "./ledger.ts";
import {
  archiveDepartment, configureExecutive, initializeCompany, publishRoleVersion, retireRole, setAllowedModels,
} from "./organization.ts";
import { message, role, run, version } from "./records.ts";
import { completeMission, reviewTask } from "./reviews.ts";
import { dispatchRun, failRun, finishRun, queueRun, saveCheckpoint } from "./runs.ts";
import { addDependency, assignDepartment, openMission, staffAndAssign } from "./tasks.ts";
import { getConsoleSnapshot, getDepartmentViews, getEventsAfter, getMissionTree, listArtifacts } from "./views.ts";

function startRun(l: Ledger, request: RunInput) {
  return dispatchRun(l, queueRun(l, request).id);
}

/** Local host surface, not a remote method dispatcher. Identity and owner-only commands stay at the host. */
export function services(l: Ledger) {
  function bind<A extends unknown[], R>(op: (ledger: Ledger, ...args: A) => R, mode: "query" | "command" | "file") {
    return (...args: A): R => {
      requireThat(l.db.isOpen && !l.db.isTransaction, "Store closed or reentrant");
      expireDue(l);
      const work = () => op(l, ...args);
      if (mode === "file") return work(); // owns rollback for the file AND the SQLite commit
      return mode === "query" ? read(l, work) : write(l, work);
    };
  }
  const command = <A extends unknown[], R>(op: (l: Ledger, ...args: A) => R) => bind(op, "command");
  const query = <A extends unknown[], R>(op: (l: Ledger, ...args: A) => R) => bind(op, "query");
  return {
    initializeCompany: command(initializeCompany), configureExecutive: command(configureExecutive),
    setAllowedModels: command(setAllowedModels), submitMessage: command(submitMessage), turnPage: command(turnPage),
    openMission: command(openMission), assignDepartment: command(assignDepartment), staffAndAssign: command(staffAndAssign),
    addDependency: command(addDependency), publishRoleVersion: command(publishRoleVersion), retireRole: command(retireRole),
    archiveDepartment: command(archiveDepartment), reviewTask: command(reviewTask), completeMission: command(completeMission),
    queueRun: command(queueRun), dispatchRun: command(dispatchRun), startRun: command(startRun),
    finishRun: command(finishRun), failRun: command(failRun), saveCheckpoint: command(saveCheckpoint),
    pauseMission: command(pauseMission), markRunDrained: command(markRunDrained), confirmEffects: command(confirmEffects),
    resumeMission: command(resumeMission), cancelMission: command(cancelMission),
    createApproval: command(createApproval), respondApproval: command(respondApproval), consumeApproval: command(consumeApproval),
    submitArtifact: bind(submitArtifact, "file"), reviseDeliverable: bind(reviseDeliverable, "file"),
    verifyArtifact: command(verifyArtifact), exportArtifact: query(exportArtifact), listArtifacts: query(listArtifacts),
    getRole: query(role), getRoleVersion: query(version), getMessage: query(message), getRun: query(run),
    getConsoleSnapshot: query(getConsoleSnapshot), getDepartmentViews: query(getDepartmentViews),
    getMissionTree: query(getMissionTree), getEventsAfter: query(getEventsAfter),
  };
}
