import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import { repo } from "./support.ts";

interface Finding {
  readonly file: string;
  readonly line: number;
  readonly rule: string;
}
interface Scanner {
  scanText(text: string, file?: string, options?: { allowFixtures?: boolean }): readonly Finding[];
  scanWorkspace(root: string): readonly Finding[];
  scanStaged(root: string): readonly Finding[];
}
const script = join(repo, "scripts", "check-secrets.mjs");
const { scanText, scanWorkspace, scanStaged } = (await import(pathToFileURL(script).href)) as Scanner;
const payload = "aB3_".repeat(9);
const key = "sk-" + payload;
const home = (user: string) => ["", "Users", user, "work"].join("/");
const profile = (user: string, separator = "\\") => ["C:", "Users", user, "Desktop"].join(separator);

function fixture(t: TestContext) {
  const temp = join(repo, ".local", "tmp");
  mkdirSync(temp, { recursive: true, mode: 0o700 });
  const root = mkdtempSync(join(temp, "secrets-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function env(root: string): NodeJS.ProcessEnv {
  return {
    HOME: root, PATH: process.env.PATH ?? "/usr/bin:/bin", SystemRoot: process.env.SystemRoot,
    GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(root, ".empty-config"), GIT_TERMINAL_PROMPT: "0",
    PIOS_OFFLINE: "1", NODE_DISABLE_COMPILE_CACHE: "1",
  };
}

function cli(root: string, ...args: string[]) {
  return spawnSync(process.execPath, [script, "--root", root, ...args], {
    cwd: repo, env: env(root), encoding: "utf8", timeout: 5000, windowsHide: true,
  });
}

function init(root: string) {
  const git = (...args: string[]) => execFileSync("git", args, {
    cwd: root, env: env(root), stdio: "pipe", windowsHide: true, timeout: 3000,
  });
  git("init", "--quiet");
  return git;
}

test("provider-specific prefixes and private key headers: positive examples are constructed, never real", () => {
  const examples: [string, string][] = [
    ["openai-key", key], ["openai-key", "sk-proj-" + payload], ["openai-key", "sk-ant-" + payload],
    ["aws-access-key", "AKIA" + "A1".repeat(8)], ["google-key", "AIza" + "B".repeat(35)],
    ["stripe-live-key", "sk_live_" + "1a".repeat(14)],
  ];
  for (const prefix of ["ghp_", "gho_", "ghu_", "ghs_", "ghr_", "github_pat_"])
    examples.push(["github-token", prefix + payload]);
  for (const letter of "baprs") examples.push(["slack-token", `xox${letter}-` + "123-abc-".repeat(4)]);
  for (const variant of ["", "RSA ", "EC ", "OPENSSH ", "ENCRYPTED "])
    examples.push(["pem-private-key", "-----BEGIN " + variant + "PRIVATE KEY-----"]);
  for (const [rule, example] of examples) {
    const result = scanText(`ok\r\n${example}\n`, "a.txt");
    assert.deepEqual(result, [{ file: "a.txt", line: 2, rule }]);
    assert(!JSON.stringify(result).includes(example));
  }
});

test("literal bearer and high-risk quoted/unquoted token assignments, not variable references", () => {
  for (const text of [`Authorization: Bearer ${payload}`, `bearer ${payload}`, `api_key: '${payload}'`,
    `{"access_token":"${payload}"}`, `TOKEN=${payload}`, `const sessionToken = "${payload}";`]) {
    assert(scanText(text).some(hit => hit.rule.startsWith("bearer-") || hit.rule.startsWith("token-")));
  }
  assert.deepEqual(scanText('token = process.env.SERVICE_TOKEN; apiKey: "${KEY}"; Bearer <token>'), []);
});

test("personal directories include unescaped and source-escaped Windows paths; placeholders are exact", () => {
  for (const path of [["", "home", "realperson", "work"].join("/"), home("realperson"), home("alice.private"), home("张三"), profile("realperson"),
    profile("First Last", "\\\\"), profile("realperson", "/"), home("realperson").slice(0, -5)]) {
    assert.deepEqual(scanText(path, "README.md"), [{ file: "README.md", line: 1, rule: "personal-path" }]);
  }
  for (const user of ["demo", "test", "test_user", "alice", "bob", "boss", "example", "user", "username",
    "runner", "placeholder", "your-user", "<username>", "你", "你的名字"]) {
    assert.deepEqual(scanText([home(user), profile(user), profile(user, "\\\\")].join("\n")), []);
  }
  assert.deepEqual(scanText("$HOME/work\n<REPO_ROOT>\n~/work"), []);
  assert.equal(scanText(`${home("alice")} ${home("realperson")}`).length, 1);
});

test("only exact reviewed fixture lines pass; no directory, test or script is exempt", () => {
  for (const file of ["test/fixtures/failover-cli.mjs", "test/console-live-overhaul-frontend.test.ts",
    "test/qa-live-fixes.test.ts"]) {
    const text = readFileSync(join(repo, file), "utf8");
    const raw = scanText(text, file, { allowFixtures: false });
    assert(raw.length > 0);
    assert.deepEqual(scanText(text, file), []);
    assert(scanText(text, "other.ts").length > 0);
    const sample = text.split("\n")[(raw[0]?.line ?? 0) - 1];
    assert(sample && scanText(`${sample} ${key}`, file).some(hit => hit.rule === "openai-key"));
  }
  for (const file of ["test/fixtures/new.mjs", "scripts/check-secrets.mjs", "test/check-secrets.test.ts"]) {
    assert.equal(scanText(key, file).length, 1);
  }
});

test("handoff path is a real violation until redacted by lane C; never exempt the file", () => {
  const file = "docs/SUPERVISOR_HANDOFF.md";
  assert.equal(scanText(home("realperson"), file)[0]?.rule, "personal-path");
  assert.deepEqual(scanText("<REDACTED_USER_PATH> $HOME", file), []);
});

test("CLI scans plain directories; diagnostics contain only relative file, line and rule", t => {
  const root = fixture(t);
  mkdirSync(join(root, "docs"));
  const file = join(root, "docs", "example.md");
  writeFileSync(file, "ok\n" + key + "\n" + home("realperson"));
  const bad = cli(root);
  assert.equal(bad.status, 1);
  assert.equal(bad.stdout, "");
  assert(![root, key, "realperson"].some(part => bad.stderr.includes(part)));
  assert.equal(bad.stderr.trim(), "docs/example.md:2 [openai-key]\ndocs/example.md:3 [personal-path]");
  writeFileSync(file, home("alice"));
  assert.deepEqual(scanWorkspace(root), []);
  assert.equal(cli(root).status, 0);
  assert.equal(cli(root, "--staged").status, 2);
  const missing = cli(join(root, "missing"));
  assert.equal(missing.status, 2);
  assert(!missing.stderr.includes(root));
});

test("CLI also masks a credential-shaped filename", t => {
  const root = fixture(t);
  writeFileSync(join(root, `${key}.txt`), "ok");
  const bad = cli(root);
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /sensitive-filename/);
  assert(!bad.stderr.includes(key));
});

test("--staged reads index blobs in an unborn repo, not the edited worktree or unstaged files", t => {
  const root = fixture(t);
  const git = init(root);
  const path = join(root, "space file.txt");
  writeFileSync(path, key);
  git("add", "--", "space file.txt");
  writeFileSync(path, "clean");
  assert.deepEqual(scanWorkspace(root), []);
  assert.deepEqual(scanStaged(root), [{ file: "space file.txt", line: 1, rule: "openai-key" }]);
  const bad = cli(root, "--staged");
  assert.equal(bad.status, 1);
  assert(!bad.stderr.includes(key));
  git("add", "--", "space file.txt");
  writeFileSync(path, key);
  writeFileSync(join(root, "untracked.txt"), key);
  assert.equal(scanWorkspace(root).length, 2);
  assert.equal(cli(root, "--staged").status, 0);
});

test("staged deletions and unchanged blobs are ignored; a staged rename is rescanned", t => {
  const root = fixture(t);
  const git = init(root);
  for (const name of ["unchanged", "delete", "rename"]) writeFileSync(join(root, name), key);
  git("add", ".");
  git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "fixture");
  git("rm", "-q", "delete");
  assert.deepEqual(scanStaged(root), []);
  git("mv", "rename", "renamed");
  assert.deepEqual(scanStaged(root), [{ file: "renamed", line: 1, rule: "openai-key" }]);
});
