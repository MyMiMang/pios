import { randomBytes } from "node:crypto";
import type { RunId } from "../../contracts/src/index.ts";
import type { SelectedFile } from "../../platform/src/index.ts";
import { approval, digest, guard, integer, numberSchema, safe, spec, string, textSchema,
  type Attempt, type Fields, type Specification } from "./core.ts";

const maxRead = 65_536;
function preview(bytes: Buffer, truncated: boolean) {
  // Streaming decode discards only a partially read final scalar, never returns a broken surrogate.
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const content = safe(() => decoder.decode(bytes, { stream: truncated }), "not_utf8");
  return { content, returnedBytes: Buffer.byteLength(content), truncated };
}

function difference(before: string, after: string) {
  const old = before.split("\n"), next = after.split("\n");
  let start = 0, end = 0;
  while (start < old.length && start < next.length && old[start] === next[start]) start++;
  while (end < old.length - start && end < next.length - start && old.at(-1 - end) === next.at(-1 - end)) end++;
  // A single contiguous replacement hunk, preserving empty lines and final newline semantics.
  return { changed: before !== after, firstLine: start + 1, removed: old.slice(start, old.length - end),
    added: next.slice(start, next.length - end) };
}

type Selection = { runId: RunId; file: SelectedFile; check(): void };
export function workspaceTools() {
  const grants = new Map<string, Selection>();
  /** Host/file-picker only. IPC, skills and models have no path-to-grant operation. */
  function select(a: Attempt, file: SelectedFile) {
    a.check();
    guard(file.mode === "export" || file.mode === "import", "invalid_selection");
    const selected = Object.freeze({ ...file });
    const gate = a.paths.selected(selected);
    const handle = randomBytes(24).toString("hex");
    grants.set(handle, { runId: a.target.runId, file: selected, check: gate.check });
    return handle;
  }
  function revoke(runId: RunId) {
    for (const [key, grant] of grants) if (grant.runId === runId) grants.delete(key);
  }
  function target(a: Attempt, args: Fields, mode: SelectedFile["mode"]) {
    guard((args.path === undefined) !== (args.selection === undefined), "one_destination", "bad_request");
    if (args.path !== undefined) {
      const name = string(args.path);
      return { name, file: a.paths.file(name), validate: a.check, take: a.check };
    }
    const handle = string(args.selection, 48);
    const grant = grants.get(handle);
    guard(grant && grant.runId === a.target.runId && grant.file.mode === mode, "wrong_selection");
    const validate = () => {
      a.check();
      guard(grants.get(handle) === grant, "selection_spent");
      safe(grant.check);
    };
    validate();
    const take = () => { validate(); grants.delete(handle); };
    return { name: grant.file.name, file: a.paths.selected(grant.file), validate, take };
  }
  const location = { path: textSchema, selection: textSchema };
  const tools: Specification[] = [
    spec("workspace.list", "列出尝试工作区的相对目录；省略路径表示工作区顶层。", { path: textSchema }, [], (a, args) => ({
      authorization: "read",
      dispatch: () => safe(() => a.paths.list(args.path === undefined ? undefined : string(args.path))),
    })),
    spec("workspace.read", "按相对路径读取 UTF-8 草稿（最多 65536 字节）；导入只能用本人选定的一次性引用。",
      { ...location, limit: numberSchema }, [], (a, args) => {
        const limit = args.limit === undefined ? maxRead : integer(args.limit, 1, maxRead);
        const t = target(a, args, "import");
        return {
          authorization: t.file.external ? approval("tool", "导入已选择的文件：" + t.name.slice(-120)) : "read",
          validate: t.validate,
          dispatch() {
            t.take();
            const data = safe(() => t.file.read(limit));
            return { ...preview(data.bytes, data.truncated), size: data.size, hash: data.truncated ? null : digest(data.bytes) };
          },
        };
      }),
    spec("workspace.diff", "比较当前工作区文件和拟写正文，返回连续变更区，绝不写入。",
      { path: textSchema, content: textSchema }, ["path", "content"], (a, args) => ({
        authorization: "read",
        dispatch() {
          const data = safe(() => a.paths.file(string(args.path)).read(maxRead));
          const desired = string(args.content, maxRead, true);
          guard(!data.truncated && Buffer.byteLength(desired) <= maxRead, "diff_requires_complete_text", "bad_request");
          return { hash: digest(data.bytes), ...difference(preview(data.bytes, false).content, desired) };
        },
      })),
    spec("workspace.write", "申请写入相对路径草稿或本人选定的导出引用，替换前保存原件。可指定 expectedHash。",
      { ...location, content: textSchema, expectedHash: textSchema }, ["content"], (a, args) => {
        const t = target(a, args, "export");
        const bytes = Buffer.from(string(args.content, 1_048_576, true));
        const plan = safe(() => t.file.plan(bytes));
        if (args.expectedHash !== undefined)
          guard(!t.file.external && args.expectedHash === plan.oldHash, "stale_file", "conflict");
        const verb = t.file.external ? "导出" : "写入工作区";
        const summary = verb + "：" + t.name.slice(-120) + "（" + bytes.length + " 字节，" +
          (plan.oldHash ? "另存原件后替换" : "新建") + "，摘要 " + plan.hash.slice(0, 12) + "）";
        return {
          authorization: approval("tool", summary, { base: plan.oldHash ?? "new", content: plan.hash }),
          validate() { t.validate(); safe(plan.validate, "file_changed"); },
          dispatch() { t.take(); return safe(plan.commit, "write_failed"); },
        };
      }),
  ];
  return { tools, select, revoke };
}
