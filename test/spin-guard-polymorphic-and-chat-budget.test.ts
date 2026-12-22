import assert from "node:assert/strict";
import { test } from "node:test";
import { isReadOnlyBashCommand, RuntimeError } from "@pios/runtime";
import type { ActiveAttempt } from "../apps/desktop/gateway.ts";
import { createSupervisor, WATCHDOG } from "../apps/desktop/supervisor.ts";
import { createBridgeState, enforceReadOnlySpin, recordReadOnlyTools } from "../packages/pi-adapter/src/stream-bridge.ts";
import { createSpinGuard, isReadOnlyToolCall, SPIN_LIMITS } from "../packages/runtime/src/spin-guard.ts";
import { chat, harness } from "./company-support.ts";

test("isReadOnlyBashCommand: 精确区分只读巡检命令与写/执行命令", () => {
  const readOnlyCases = [
    "cd qa; sed -n '1,80p' a.md; head -30 b.md; grep -nE 'foo|bar' c.md; git -C \"$R\" status -sb",
    "grep -nE '^>' file.md",
    "grep -nE \"^>\" file.md",
    "grep -nE '\\$\\(|`' file.md",
    "cat a.md | head -n 40 | wc -l",
    "find . -maxdepth 3 \\( -name '*.ts' -o -name '*.md' \\) -type f 2>/dev/null | sort",
    "git --no-pager -C /tmp/repo log --oneline -20 2>&1",
    "git --git-dir=/tmp/.git diff --stat",
    "git branch -a",
    "git branch --show-current",
    "git branch --list 'feat/*'",
    "git tag -l 'v*'",
    "git tag --list",
    "git remote -v",
    "git remote show origin",
    "python3 --version",
    "python -V",
    "node -v",
    "npm --version",
    "cargo --version",
    "rustc -V",
    "command -v rg",
    "set -euo pipefail; ls -la",
    "R=/tmp/repo; if [ -d \"$R\" ]; then git -C \"$R\" status -sb; fi",
    "for f in a.md b.md; do sed -n '1,20p' \"$f\"; done",
    "(cd qa && tail -n 50 report.md)",
    "wc -l < notes.md",
    "env",
    "printenv PATH",
  ];
  for (const cmd of readOnlyCases) {
    assert.equal(isReadOnlyBashCommand(cmd), true, `expected read-only: ${cmd}`);
  }

  const mutatingOrUnsafeCases = [
    "",
    "   ",
    "# only a comment",
    "cat > a.txt",
    "cat >| a.txt",
    "echo hi >> log",
    "ls foo 2> err.log",
    "cat <<'PY'\nprint(1)\nPY",
    "sed -i 's/a/b/' f",
    "sed -ni 's/a/b/' f",
    "sed --in-place 's/a/b/' f",
    "sed 's/a/b/' f",
    "python3 validate.py",
    "python3 -c 'print(1)'",
    "node script.js",
    "npm test",
    "npm run build",
    "cargo test",
    "rustc main.rs",
    "mkdir -p d",
    "cp a b",
    "mv a b",
    "rm -f a",
    "touch a",
    "chmod +x a",
    "cat a.md | tee b.md",
    "curl https://example.com",
    "wget https://example.com",
    "awk '{print $1}' a.txt",
    "git commit -m x",
    "git add .",
    "git branch -d feat",
    "git branch -D feat",
    "git branch new-feat",
    "git tag v1.0",
    "git tag -a v1.0 -m rel",
    "git remote add origin https://example.com/r.git",
    "git remote set-url origin https://example.com/r.git",
    "git remote remove origin",
    "find . -delete",
    "find . -name '*.tmp' -exec rm {} +",
    "find . -ok rm {} \\;",
    "find . -fprint out.txt",
    "echo $(rm -rf x)",
    "echo \"$(touch x)\"",
    "echo `touch x`",
    "echo \"`touch x`\"",
    "command rm -rf x",
    "set -- a b",
    "env rm -rf x",
    "sort -o out.txt in.txt",
    "fd -x rm {}",
    "while read line; do echo \"$line\"; done",
    "for f in *.md; do rm \"$f\"; done",
    "if rm -rf x; then echo ok; fi",
    "ls() { echo hi; }",
    "ls -la &",
  ];
  for (const cmd of mutatingOrUnsafeCases) {
    assert.equal(isReadOnlyBashCommand(cmd), false, `expected non-read-only: ${cmd}`);
  }

  assert.equal(isReadOnlyToolCall("department__view", {}), true);
  assert.equal(isReadOnlyToolCall("pi.bash", { command: "sed -n '1,80p' a.md" }), true);
  assert.equal(isReadOnlyToolCall("pi.bash", { cmd: "npm test" }), false);
  assert.equal(isReadOnlyToolCall("pi.edit", { path: "a.ts" }), false);
});

test("spin-guard Rule A: 40 次滑窗内非连续 5 次同参数同结果轮询触发 tool_spin，结果变化则不误杀", () => {
  assert.equal(SPIN_LIMITS.pollWindow, 40);
  assert.equal(SPIN_LIMITS.pollRepeats, 5);

  const pollPayload = { status: "completed", mission: "m-1", tasks: [{ id: "t-1", state: "passed" }] };
  const guard = createSpinGuard();
  let readSeq = 0;

  for (let round = 1; round <= 4; round++) {
    const pollSig = guard.before("department.view", {});
    guard.after(pollSig, { value: pollPayload });
    // Interleave 6 distinct pi.read calls between each poll (gap = 7, matching real-world incident)
    for (let i = 0; i < 6; i++) {
      readSeq++;
      const sig = guard.before("pi.read", { path: `doc-${readSeq}.md` });
      guard.after(sig, { value: { content: `Unique fresh document line number ${readSeq} with distinct payload alpha-${readSeq}` } });
    }
  }

  // 5th identical poll within last 40 calls -> throws tool_spin
  assert.throws(
    () => {
      const pollSig = guard.before("department.view", {});
      guard.after(pollSig, { value: pollPayload });
    },
    (err: unknown) => err instanceof RuntimeError && err.reason === "tool_spin" && err.code === "conflict",
  );

  // If payload CHANGES on the 5th poll, it must NOT trip
  const progressing = createSpinGuard();
  let seq2 = 0;
  for (let round = 1; round <= 4; round++) {
    progressing.after(progressing.before("department.view", {}), { value: pollPayload });
    for (let i = 0; i < 6; i++) {
      seq2++;
      progressing.after(progressing.before("pi.read", { path: `file-${seq2}.md` }), {
        value: { content: `Completely distinct fresh line ${seq2} from another file segment beta-${seq2}` },
      });
    }
  }
  progressing.after(progressing.before("department.view", {}), {
    value: { ...pollPayload, revision: 2 },
  });
});

test("spin-guard Rule B: 多态只读 bash 重复翻看触发 tool_spin；读 25 个新文件不误杀；写/测试调用清零连击", () => {
  assert.equal(SPIN_LIMITS.redundantReadStreak, 18);
  assert.equal(SPIN_LIMITS.noveltyWindow, 8);
  assert.equal(SPIN_LIMITS.noveltyMinLines, 20);
  assert.equal(SPIN_LIMITS.redundantLineRatio, 0.8);
  assert.equal(SPIN_LIMITS.minLineChars, 24);
  assert.equal(SPIN_LIMITS.maxSeenLines, 10_000);

  const sharedLines = Array.from({ length: 12 }, (_, i) =>
    `Line ${String(i + 1).padStart(2, "0")}: specification verification checklist item #${i + 1} already reviewed earlier`,
  );
  const polymorphicCmds = [
    (k: number) => `cd qa; sed -n '${k},${k + 20}p' report.md`,
    (k: number) => `head -n ${20 + k} qa/report.md`,
    (k: number) => `cat qa/report.md | sed -n '1,${10 + (k % 5)}p'`,
    (k: number) => `grep -nE 'specification|checklist' qa/report.md | head -n ${10 + (k % 4)}`,
  ];

  // 1) 18 consecutive polymorphic read-only bash calls returning >= 80% already-seen lines -> tool_spin
  const spin = createSpinGuard();
  for (let step = 1; step <= 17; step++) {
    const cmd = polymorphicCmds[step % polymorphicCmds.length]!(step);
    const sig = spin.before("pi.bash", { command: cmd });
    const excerpt = sharedLines.slice(step % 3, (step % 3) + 8).join("\n");
    spin.after(sig, { value: { exitCode: 0, stdout: excerpt } });
  }
  assert.throws(
    () => {
      const sig = spin.before("pi.bash", { command: "sed -n '2,10p' qa/report.md" });
      spin.after(sig, { value: { exitCode: 0, stdout: sharedLines.slice(1, 9).join("\n") } });
    },
    (err: unknown) => err instanceof RuntimeError && err.reason === "tool_spin" && err.code === "conflict",
  );

  // 2) Reading 25 distinct brand-new files via pi.bash (dup < 20%) does NOT trip
  const freshReader = createSpinGuard();
  for (let fileIdx = 1; fileIdx <= 25; fileIdx++) {
    const sig = freshReader.before("pi.bash", { command: `sed -n '1,40p' docs/section-${fileIdx}.md` });
    const uniqueBody = Array.from({ length: 10 }, (_, lineIdx) =>
      `File ${fileIdx} unique paragraph ${lineIdx}: brand new factual findings token-${fileIdx}-${lineIdx}`,
    ).join("\n");
    freshReader.after(sig, { value: { exitCode: 0, stdout: uniqueBody } });
  }

  // 3) Single file containing internally repeated lines on FIRST read does NOT count as duplicate
  const repetitiveFirstRead = createSpinGuard();
  for (let fileIdx = 1; fileIdx <= 20; fileIdx++) {
    const sig = repetitiveFirstRead.before("pi.bash", { command: `cat table-${fileIdx}.txt` });
    const repeatedInsideFile = Array.from({ length: 10 }, () =>
      `Table ${fileIdx} identical separator row ---------------------------------${fileIdx}`,
    ).join("\n");
    repetitiveFirstRead.after(sig, { value: { exitCode: 0, stdout: repeatedInsideFile } });
  }

  // 4) Intervening mutating tool (pi.edit OR mutating pi.bash like npm test) resets the read streak cleanly
  const resetByEdit = createSpinGuard();
  for (let step = 1; step <= 16; step++) {
    const sig = resetByEdit.before("pi.bash", { command: `sed -n '${step},${step + 8}p' qa/report.md` });
    resetByEdit.after(sig, { value: { exitCode: 0, stdout: sharedLines.slice(0, 8).join("\n") } });
  }
  resetByEdit.after(resetByEdit.before("pi.edit", { path: "qa/report.md", old: "a", next: "b" }), { value: { ok: true } });
  for (let step = 1; step <= 10; step++) {
    const sig = resetByEdit.before("pi.bash", { command: `head -n ${10 + step} qa/report.md` });
    resetByEdit.after(sig, { value: { exitCode: 0, stdout: sharedLines.slice(0, 8).join("\n") } });
  }

  const resetByTest = createSpinGuard();
  for (let step = 1; step <= 16; step++) {
    const sig = resetByTest.before("pi.bash", { command: `sed -n '${step},${step + 8}p' qa/report.md` });
    resetByTest.after(sig, { value: { exitCode: 0, stdout: sharedLines.slice(0, 8).join("\n") } });
  }
  resetByTest.after(resetByTest.before("pi.bash", { command: "npm test" }), { value: { exitCode: 0, stdout: "ok 1" } });
  for (let step = 1; step <= 10; step++) {
    const sig = resetByTest.before("pi.bash", { command: `tail -n ${10 + step} qa/report.md` });
    resetByTest.after(sig, { value: { exitCode: 0, stdout: sharedLines.slice(0, 8).join("\n") } });
  }
});

test("stream-bridge: recordReadOnlyTools 识别只读 pi.bash 并在写/测试 bash 时清零", () => {
  const state = createBridgeState();
  for (let i = 1; i <= 32; i++) {
    recordReadOnlyTools(state, [{ id: `ro-${i}`, name: "pi__bash", args: { command: `sed -n '${i},${i + 20}p' a.md` } }]);
    assert.equal(state.reminderPending, i === 32);
  }
  assert.equal(state.readOnlySteps, 32);
  assert.equal(state.reminderPending, true);

  // Mutating / test bash resets the streak immediately
  recordReadOnlyTools(state, [{ id: "test-1", name: "pi__bash", args: { command: "npm test" } }]);
  assert.equal(state.readOnlySteps, 0);
  assert.equal(state.reminderPending, false);
  assert.equal(state.reminderCount, 0);

  // Redirection bash also resets
  for (let i = 1; i <= 5; i++) {
    recordReadOnlyTools(state, [{ id: `ro2-${i}`, name: "bash", args: { cmd: `head -${i * 10} b.md` } }]);
  }
  assert.equal(state.readOnlySteps, 5);
  recordReadOnlyTools(state, [{ id: "write-1", name: "bash", args: { command: "cat > a.txt" } }]);
  assert.equal(state.readOnlySteps, 0);

  // Continued read-only pi.bash after reminder trips read_only_spin at step 64.
  for (let i = 1; i <= 32; i++) {
    recordReadOnlyTools(state, [{ id: `spin-${i}`, name: "pi.bash", args: { command: `cat file-${i}.md` } }]);
  }
  assert.equal(state.reminderPending, true);
  state.reminderPending = false;
  state.reminderCount = 1;
  for (let i = 33; i <= 63; i++) {
    recordReadOnlyTools(state, [{ id: `spin-${i}`, name: "pi.bash", args: { command: `grep -n foo file-${i}.md` } }]);
  }
  enforceReadOnlySpin(state);
  recordReadOnlyTools(state, [{ id: "spin-64", name: "pi.bash", args: { command: "grep -n foo file-64.md" } }]);
  assert.equal(state.readOnlySteps, 64);
  assert.throws(
    () => enforceReadOnlySpin(state),
    (err: unknown) => err instanceof RuntimeError && err.reason === "read_only_spin" && err.code === "conflict",
  );
});

test("supervisor: 独立直聊执行满 90 分钟活跃时间触发 run_budget_exceeded，休眠 30 分钟跳变不误杀", t => {
  const chatBudgetMinutes = 90; // Standalone chat and project tasks share the watchdog's default active budget.
  assert.equal(WATCHDOG.taskMaxRunMs, chatBudgetMinutes * 60_000);
  const h = harness(t);
  const sup = createSupervisor(h.store, () => {}, () => {});
  const active = new Map<string, ActiveAttempt>();

  // 1) 30-min sleep jump on a standalone direct chat run does NOT falsely trigger run_budget_exceeded
  const sleepChat = chat(h.store, "chat-sleep-jump");
  assert.equal(sleepChat.target.kind, "chat");
  assert.equal(sleepChat.missionId, null);
  const liveSleep: ActiveAttempt = {
    run: sleepChat, controller: new AbortController(), pending: new Set(), ended: Promise.resolve(),
  };
  active.set(sleepChat.execSessionId, liveSleep);
  sup.heartbeat(sleepChat, "thinking");
  h.tick(60_000);
  sup.heartbeat(sleepChat, "tool");
  sup.sweep(h.clock(), active, () => {});
  h.tick(30 * 60_000);
  sup.heartbeat(sleepChat, "thinking");
  sup.sweep(h.clock(), active, () => {});
  assert.equal(h.store.getRun(sleepChat.id).state, "running");
  assert.equal(liveSleep.controller.signal.aborted, false);
  sup.settle(sleepChat);
  h.store.finishRun(sleepChat.id);

  // 2) Standalone direct chat aborts at its exact active execution budget.
  const longChat = chat(h.store, "chat-active-budget");
  assert.equal(longChat.target.kind, "chat");
  assert.equal(longChat.missionId, null);
  const liveLong: ActiveAttempt = {
    run: longChat, controller: new AbortController(), pending: new Set(), ended: Promise.resolve(),
  };
  active.set(longChat.execSessionId, liveLong);
  sup.heartbeat(longChat, "thinking");

  // One minute short of the limit (in ticks smaller than stallMs) is still allowed.
  for (let min = 1; min < chatBudgetMinutes; min++) {
    h.tick(60_000);
    sup.heartbeat(longChat, min % 2 === 0 ? "thinking" : "tool");
    sup.sweep(h.clock(), active, () => {});
  }
  assert.equal(h.store.getRun(longChat.id).state, "running");
  assert.equal(liveLong.controller.signal.aborted, false);

  // The 90th active minute aborts & fails with run_budget_exceeded.
  h.tick(60_000);
  sup.heartbeat(longChat, "thinking");
  sup.sweep(h.clock(), active, () => {});
  assert.equal(liveLong.controller.signal.aborted, true);
  assert.equal(h.store.getRun(longChat.id).state, "failed");
  assert.equal(h.store.getRun(longChat.id).failureKey, "run_budget_exceeded");
  assert.equal(h.store.listDiagnoses().find(d => d.runId === longChat.id)?.signal, "blocker");
  assert.equal(h.store.listIncidents().some(i => i.runId === longChat.id && i.kind === "run_failed"), false);
});
