import assert from "node:assert/strict";
import type { DatabaseSync } from "node:sqlite";
import type { TestContext } from "node:test";
import { CompanyError, openCompany, type CompanyFixtureStore } from "@pios/company";
import type {
  ApprovalCard, ArtifactInput, DepartmentAssignment, DepartmentId, ErrorCode, Mission, MissionInput, ModelPick,
  RoleProfile, Run, RunInput, Task, TaskInput,
} from "@pios/contracts";
import type { Fixture } from "@pios/platform";
import { v2Statements } from "../packages/company/src/schema-v2.ts";
import { fixture } from "./support.ts";

export const v2TaskScope = first(v2Statements.filter(sql => sql.startsWith("CREATE TRIGGER task_scope ")));

export const v2Seals = v2Statements.filter(sql => /^CREATE TRIGGER sealed_(missions|tasks) /.test(sql));
export const v12Replaces = (name: unknown) => name === "sealed_missions" || name === "sealed_tasks";

export function omitSixteenth(db: DatabaseSync) {
  if (!db.prepare("SELECT version FROM schema_migrations WHERE version=16").get()) return;
  db.exec(`DROP TABLE origin_link; DROP TABLE origin; DROP TABLE progress; DROP TABLE effect_receipt;
    DROP TABLE release_attempt; DROP TABLE watch_state; DROP TABLE defect; DROP TABLE qa_receipt;
    DELETE FROM schema_migrations WHERE version=16`);
}

/** Restore the published v14 shape only in isolated historical fixture databases. */
export function omitFifteenth(db: DatabaseSync) {
  omitSixteenth(db);
  if (!db.prepare("SELECT version FROM schema_migrations WHERE version=15").get()) return;
  db.exec(`CREATE TEMP TABLE chat_routes_v15 AS SELECT singleton,rev,front_json,brain_json FROM main.chat_routes;
    DROP TABLE main.chat_routes;
    CREATE TABLE chat_routes (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1), rev INTEGER NOT NULL CHECK(rev>0),
    front_json TEXT, brain_json TEXT
  ) STRICT;
    INSERT INTO main.chat_routes SELECT * FROM temp.chat_routes_v15;
    DROP TABLE temp.chat_routes_v15;
    DELETE FROM schema_migrations WHERE version=15`);
}

/** Restore the pre-v14 shape only in isolated historical fixture databases. */
export function omitFourteenth(db: DatabaseSync) {
  omitFifteenth(db);
  db.exec("DROP TABLE proactive_deliveries; DROP TABLE proactive_policy; DROP TABLE proactive_items; DELETE FROM schema_migrations WHERE version=14");
}

/** Restore the pre-v13 shape only in isolated historical fixture databases. */
export function omitThirteenth(db: DatabaseSync) {
  omitFourteenth(db);
  db.exec("DROP INDEX events_department_archive; DROP TABLE department_purges; DELETE FROM schema_migrations WHERE version=13");
}

/** Restore the pre-v12 seals only in isolated historical fixture databases. */
export function omitTwelfth(db: DatabaseSync) {
  omitThirteenth(db);
  db.exec(`DROP TRIGGER sealed_missions; DROP TRIGGER sealed_tasks; ${v2Seals.join(";\n")};
    DELETE FROM schema_migrations WHERE version=12`);
}

/** Only for existing v2/v3 downgrade fixtures. Restore the released trigger replaced by v10. */
export function omitFifth(db: DatabaseSync) {
  omitTwelfth(db);
  db.exec(`DROP TRIGGER task_scope; ${v2TaskScope}; DROP TABLE department_memories; DELETE FROM schema_migrations WHERE version>=10;` +
    "DROP TABLE diagnoses; DROP TABLE chat_lanes; DROP TABLE chat_routes; DELETE FROM schema_migrations WHERE version=9;" +
    "DROP TABLE incidents; DROP TABLE run_heartbeats; DROP TABLE task_reassignments; DELETE FROM schema_migrations WHERE version=8;" +
    "DROP TABLE full_access_state; DELETE FROM schema_migrations WHERE version=7;" +
    "ALTER TABLE inbox_messages DROP COLUMN imported_files_json; DELETE FROM schema_migrations WHERE version=6;" +
    "DROP TABLE evolution_events; DROP TABLE evolution_proposals; DROP TABLE memory_tombstones;" +
    "DROP TABLE memory_entries; DROP TABLE version_heads; DROP TABLE version_history;" +
    "DELETE FROM schema_migrations WHERE version=5");
}

export type Store = CompanyFixtureStore;
export const base = { provider: "mock-api", model: "plain", thinking: null, fast: false } satisfies ModelPick;
export const engineer = { provider: "mock-cli", model: "code", thinking: "high", fast: true } satisfies ModelPick;
export const designer = { provider: "mock-team", model: "image", thinking: "medium", fast: false } satisfies ModelPick;
export const pool = [base, engineer, designer].map(({ provider, model }) => ({ provider, model }));
export function profile(title: string, modelRoute: ModelPick = base): RoleProfile {
  return { title, persona: "只按事实报告", responsibilities: ["核对要求"], modelRoute, hireReason: "项目需要",
    skillRefs: ["checks.v1"], toolCaps: ["file.read"], workspaceTemplate: "private" };
}
export function harness(t: TestContext, initialize = true) {
  let store: Store;
  t.after(() => store?.close());
  const f = fixture(t);
  let instant = 1_800_000_000_000;
  const clock = () => instant;
  store = openCompany(f, { clock });
  if (initialize) store.initializeCompany({ executive: profile("总经理"), allowedModels: pool });
  return {
    f, clock, tick(ms: number) { instant += ms; },
    get store() { return store; },
    reopen() { store.close(); store = openCompany(f, { clock }); return store; },
  };
}
export function first<T>(list: readonly T[]) {
  assert(list[0], "missing record");
  return list[0];
}
export function rejects(code: ErrorCode, work: () => unknown) {
  assert.throws(work, (err: unknown) => {
    assert(err instanceof CompanyError, String(err));
    assert.equal(err.code, code, err.message);
    return true;
  });
}
export function chat(s: Pick<Store, "submitMessage" | "startRun">, clientId: string) {
  const msg = s.submitMessage({ clientId, content: "安排 " + clientId });
  return s.startRun({ kind: "chat", messageId: msg.id });
}
export function instruction(title: string, criteriaIds: readonly string[] = ["facts"]): TaskInput {
  return { title, instructions: "核实数据并提交", criteriaIds };
}
export function formation(name = "材料部", kind: "project" | "standing" = "standing"): DepartmentAssignment {
  return { department: { name, charter: "交付资料", kind, head: profile("材料主管", engineer) }, task: instruction("统筹") };
}
export function brief(title: string, assignments: readonly DepartmentAssignment[] = [formation()]): MissionInput {
  return { title, goal: "交付一份材料", hardConstraints: ["先不要外发", "不得覆盖原件"],
    acceptance: [{ id: "facts", requirement: "逐项有据", check: "独立核对" }], assignments };
}
export function start(s: Pick<Store, "startRun">, root: Mission, target?: Task): Run {
  return s.startRun(target ? taskRequest(root, target) : {
    kind: "mission", missionId: root.id, expectedEpoch: root.epoch, expectedRev: root.rev,
  });
}
export function taskRequest(root: Mission, t: Task): RunInput {
  return { kind: "task", taskId: t.id, expectedEpoch: root.epoch, expectedRev: t.rev };
}
export function project(s: Store, title: string, reuse?: DepartmentId) {
  const assignments = reuse ? [{ department: { reuse }, task: instruction("统筹") }] : [formation()];
  const root = s.openMission(chat(s, title).id, brief(title, assignments));
  const parent = first(s.getMissionTree(root.id).tasks);
  const head = start(s, root, parent);
  return { root, parent, head };
}
export function worker(s: Store, p: ReturnType<typeof project>, reuse?: Task["ownerRoleId"]) {
  const task = instruction("核对");
  const child = first(s.staffAndAssign(p.head.id, [reuse ? { roleId: reuse, task } : { hire: profile("编辑", designer), task }]));
  return { child, employee: start(s, p.root, child) };
}
export const action = { summary: "查看指定屏幕", parameters: { device: "isolated", scope: "this-window" } };
export function binding(card: ApprovalCard) {
  return { id: card.id, targetRev: card.targetRev, expectedEpoch: card.missionEpoch, actionDigest: card.actionDigest };
}
export function file(content: string | Uint8Array): ArtifactInput {
  return { title: "核对结果", kind: "deliverable", mediaType: "text/plain", content };
}
export function deliver(s: Store, p: ReturnType<typeof project>, w: ReturnType<typeof worker>, content: string) {
  const result = s.submitArtifact(w.employee.id, file(content));
  s.verifyArtifact(result.id, { level: "checked" });
  s.finishRun(w.employee.id, result.id);
  s.reviewTask(p.head.id, w.child.id, w.child.rev, "pass", "已核对");
  s.finishRun(p.head.id, result.id);
  const gm = start(s, p.root);
  s.reviewTask(gm.id, p.parent.id, p.parent.rev, "pass", "符合要求");
  const done = s.completeMission(gm.id, result.id);
  assert.equal(done.controlState, "completed");
  return result;
}

/** Invoked only in a throwaway child. Leave the SQLite handles open for the abrupt exit test. */
export function prepareInterruptedStore(f: Fixture) {
  const s = openCompany(f);
  s.initializeCompany({ executive: profile("总经理"), allowedModels: pool });
  const a = project(s, "A");
  const wa = worker(s, a);
  const b = project(s, "B", a.parent.departmentId);
  const wb = worker(s, b, wa.employee.roleId);
  const card = s.createApproval({ runId: wa.employee.id, action, kind: "computer", expiresAt: Date.now() + 60_000 });
  s.respondApproval({ ...binding(card), decision: "approve" });
  s.consumeApproval(card.id, wa.employee.id, card.kind, action);
  // This unredeemed request is cancelled; it is not itself an unknown effect.
  s.createApproval({ runId: wa.employee.id, action: { ...action, summary: "另一待批操作" }, kind: "computer",
    expiresAt: Date.now() + 60_000 });
  s.pauseMission(a.root.id, 1);
  s.markRunDrained(a.head.id);
  deliver(s, b, wb, "跨进程保留的 B");
  assert.equal(s.getMissionTree(a.root.id).root.controlState, "pausing");
  // An unrelated, uncommitted mutation must disappear on recovery.
  s.db.exec("BEGIN IMMEDIATE; UPDATE company SET org_rev=50000");
}
