import type { Diagnosis, RunId } from "../../contracts/src/index.ts";
import { all, change, decode, id, input, json, now, one, optional, type Ledger, type Row } from "./ledger.ts";
import { run } from "./records.ts";
import { key } from "./validate.ts";

function view(row: Row): Diagnosis {
  const record = decode<Diagnosis>(row, "record_json");
  const review = optional<"reviewed" | "dismissed">(row, "review");
  return record.proposal && review ? { ...record, proposal: { ...record.proposal, status: review } } : record;
}

export function recordDiagnosis(l: Ledger, runId: RunId, signal: Diagnosis["signal"], cause: string) {
  const r = run(l, runId);
  const category = ["integrity_error", "domain.integrity_error", "unexpected_host_failure"].includes(cause) ? "design" :
    signal !== "failure" || r.consecutiveFailures > 1 ? "experience" : "operation";
  const summary = category === "design" ? "执行不变量异常；需人工核对是否为 PiOS 程序缺陷。" : category === "experience"
    ? "出现卡点、流程退回或重复失败；建议记录背景和可选检查，不新增硬规则。" : "单次执行失败；先核对输入及运行环境，不自动重试。";
  const proposal = category === "design" ? { title: "审查执行异常与状态转换",
    suggestion: "用离线隔离样本复核状态转换，明确用户可见的失败提示和清理路径，再人工评估修复。", status: "pending" as const } : null;
  const record: Diagnosis = { id: id<"diagnosis">(), runId, roleId: r.roleId, createdAt: now(l), signal, category, summary, proposal };
  l.db.prepare("INSERT INTO diagnoses VALUES(?,?,?,?,NULL) ON CONFLICT(run_id,signal) DO NOTHING")
    .run(record.id, runId, signal, json(record));
}
export function listDiagnoses(l: Ledger, limit = 60) {
  input(Number.isSafeInteger(limit) && limit >= 1 && limit <= 200);
  return all(l, "SELECT * FROM diagnoses ORDER BY rowid DESC LIMIT ?", limit).map(view);
}
export function reviewDiagnosis(l: Ledger, recordId: string, status: "reviewed" | "dismissed") {
  input(status === "reviewed" || status === "dismissed");
  const row = one(l, "SELECT * FROM diagnoses WHERE id=?", key(recordId));
  input(view(row).proposal !== null);
  change(l, "UPDATE diagnoses SET review=? WHERE id=?", status, recordId);
  return view(one(l, "SELECT * FROM diagnoses WHERE id=?", recordId));
}
