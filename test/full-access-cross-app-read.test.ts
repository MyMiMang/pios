import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { mcpArgumentDenial } from "../apps/desktop/mcp-bridge-tools.ts";
import { createPiWorkspaceTools, type PiWorkspaceToolName } from "../packages/pi-adapter/src/pi-tools.ts";
import { legacy } from "./fixtures/legacy.ts";
import { obj } from "./runtime-support.ts";
import { fixture } from "./support.ts";

const marker = "cross-app-public-fixture";
const secretMarker = "synthetic-credential-fixture";
const protectedPath = { message: "protected_path", code: "denied" };
const editArgs = (path: string, oldText = secretMarker) => ({ path, edits: [{ oldText, newText: "changed" }] });
const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

function setup(t: TestContext) {
  const base = realpathSync.native(fixture(t).testBase);
  const home = join(base, "fixture-home");
  const support = join(home, "Library", "Application Support");
  const writerRoot = join(support, "PiOS"), external = join(support, legacy.payload.name);
  const root = join(writerRoot, "workspace", "bound"), tmp = join(writerRoot, "pi-tmp", "fixture");
  for (const dir of [root, writerRoot, tmp, external]) mkdirSync(dir, { recursive: true });
  const tools = new Map(createPiWorkspaceTools().map(tool => [tool.name, tool]));
  async function invoke(name: PiWorkspaceToolName, args: Record<string, unknown>, fullAccess = true) {
    const tool = tools.get(name);
    assert(tool);
    return tool.execute(root, args, new AbortController().signal, tmp, { fullAccess, writerRoot });
  }
  async function text(name: PiWorkspaceToolName, args: Record<string, unknown>, fullAccess = true) {
    const result = obj(await invoke(name, args, fullAccess));
    assert(typeof result.text === "string");
    return result.text;
  }
  const bash = (command: string) => text("pi.bash", { command, timeout: 5 });
  return { root, writerRoot, tmp, home, external, invoke, text, bash };
}

function put(path: string, content = `${marker}\n`) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
  return path;
}

function lines(text: string) {
  return text.trim().split(/\r?\n/);
}

test("full access lists, searches and reads synthetic cross-app documents but hides credentials", async t => {
  const { external, home, root, writerRoot, text, bash } = setup(t);
  put(join(root, "bound-note.md"));
  const appFiles = ["workspace/README.md", "settings.json", "agy-acp/sessions/brain/session-note.md"];
  const docFiles = [".claude/CLAUDE.md", ".pi/agent/AGENTS.md", ".agents/skills/demo/SKILL.md"];
  const config = JSON.stringify({ label: marker });
  for (const relative of appFiles) put(join(external, relative), relative === "settings.json" ? `${config}\n` : undefined);
  for (const relative of docFiles) put(join(home, relative));
  const hiddenAppFiles = ["auth.json", "credentials.json", "tokens.json", "models.json", "master.key", "credentials.enc",
    "agy-acp/sessions/antigravity-oauth-token", "workspace/.env.local"];
  for (const relative of hiddenAppFiles) put(join(external, relative), secretMarker);
  for (const relative of [".claude/.credentials.json", ".pi/agent/auth.json", ".agents/tokens.json"]) {
    put(join(home, relative), secretMarker);
  }

  assert(lines(await text("pi.ls", { path: external })).includes("workspace/"));
  assert(lines(await text("pi.ls", { path: external })).includes("agy-acp/"));
  assert(lines(await text("pi.ls", { path: root })).includes("bound-note.md"));
  assert.equal((await text("pi.read", { path: "bound-note.md" })).trim(), marker);
  for (const [base, paths] of [[external, appFiles], [home, docFiles]] as const) {
    const found = lines(await text("pi.find", { path: base, pattern: "**/*" }));
    const searched = await text("pi.grep", { path: base, pattern: marker });
    for (const relative of paths) {
      const path = join(base, relative);
      assert(found.includes(relative), `find missed ${relative}`);
      const content = relative === "settings.json" ? config : marker;
      assert(searched.includes(`${relative}:1: ${content}`), `grep missed ${relative}`);
      assert.equal((await text("pi.read", { path })).trim(), content);
      assert(lines(await text("pi.ls", { path: dirname(path) })).includes(relative.split("/").at(-1)!));
    }
    assert(!found.some(path => /(?:^|\/)(?:\.?credentials\.json|auth\.json|tokens\.json|models\.json|\.env\.local)$/.test(path)));
    assert.equal(await text("pi.grep", { path: base, pattern: secretMarker }), "No matches found.");
    if (process.platform !== "win32") {
      const path = join(base, paths.at(-1)!);
      assert.equal((await bash(`cat ${quote(path)}`)).trim(), marker);
      assert.match(await bash(`ls -la ${quote(dirname(path))}`), new RegExp(`${path.split("/").at(-1)!}$`, "m"));
    }
  }
  for (const relative of hiddenAppFiles) {
    const path = join(external, relative);
    assert(!lines(await text("pi.ls", { path: dirname(path) })).includes(relative.split("/").at(-1)!));
  }
  for (const [dir, hidden] of [
    [join(home, ".claude"), ".credentials.json"], [join(home, ".pi", "agent"), "auth.json"],
    [join(home, ".agents"), "tokens.json"]] as const) {
    assert(!lines(await text("pi.ls", { path: dir })).includes(hidden));
  }
  for (const name of ["workspace", "pi-tmp"]) {
    const publicFile = put(join(writerRoot, name, "visible-note.md"));
    assert.equal((await text("pi.read", { path: publicFile })).trim(), marker);
    assert(lines(await text("pi.ls", { path: dirname(publicFile) })).includes("visible-note.md"));
  }
});

function seedDatabase(db: DatabaseSync, path: string) {
  db.exec(`PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0;
    CREATE TABLE notes (body TEXT); INSERT INTO notes VALUES ('checkpoint-fixture');
    PRAGMA wal_checkpoint(TRUNCATE);`);
  db.prepare("INSERT INTO notes VALUES (?)").run(marker);
  assert(existsSync(`${path}-wal`));
  assert(existsSync(`${path}-shm`));
}

const sqliteOptions = { skip: process.platform === "win32" || !existsSync("/usr/bin/sqlite3") };

test("full access inspects and copies a live external SQLite database without writing to it", sqliteOptions, async t => {
  const { external, tmp, bash, text } = setup(t);
  const path = join(external, "data.db");
  using db = new DatabaseSync(path);
  seedDatabase(db, path);
  const dbArg = quote(path), readOnlyUri = quote(`file:${path}?mode=ro`);
  const query = quote("SELECT body FROM notes ORDER BY rowid;");
  const original = readFileSync(path), wal = readFileSync(`${path}-wal`);

  assert(lines(await text("pi.ls", { path: external })).includes("data.db"));
  assert(lines(await text("pi.find", { path: external, pattern: "data.db" })).includes("data.db"));
  assert.match(await text("pi.read", { path }), /SQLite format 3/);
  const commands = [`sqlite3 -readonly ${dbArg} ${query}`, `sqlite3 ${readOnlyUri} ${query} 2>/dev/null`,
    `sqlite3 ${quote(`file://${path}?mode=ro`)} ${query}`,
    `cd ${quote(external)} && sqlite3 -readonly data.db ${query} 2>&1`];
  for (const command of commands) {
    assert.deepEqual(lines(await bash(command)), ["checkpoint-fixture", marker], command);
  }
  for (const command of [`sqlite3 -readonly ${dbArg} .tables`, `sqlite3 ${readOnlyUri} .tables`]) {
    assert.deepEqual(lines(await bash(command)), ["notes"], command);
  }
  const markdown = await bash(`sqlite3 -readonly -markdown ${dbArg} ${query}`);
  assert.deepEqual(lines(markdown).filter(line => !/^\|[\s|-]+\|$/.test(line)).map(line => line.split("|")[1]?.trim()),
    ["body", "checkpoint-fixture", marker]);
  const columns = await bash(`sqlite3 -readonly ${dbArg} ".headers on" ".mode column" ".timeout 1000" ${query}`);
  assert.deepEqual(lines(columns).map(line => line.trim()).filter(line => !/^-+$/.test(line)),
    ["body", "checkpoint-fixture", marker]);
  assert.match(await bash(`ls -l ${dbArg}`), /data\.db/);
  assert.match(await bash(`stat ${dbArg}`), /data\.db/);
  assert.match(await bash(`file ${dbArg}`), /SQLite/i);

  const copy = join(tmp, "ordinary-copy.sqlite");
  await bash(`cp ${dbArg} ${quote(copy)}`);
  assert.deepEqual(readFileSync(copy), original);
  // A byte-for-byte copy omits the live WAL, so only the checkpoint is present.
  const copyUri = quote(`file:${copy}?mode=ro&immutable=1`);
  assert.deepEqual(lines(await bash(`sqlite3 ${copyUri} ${query}`)), ["checkpoint-fixture"]);
  assert.deepEqual(readFileSync(path), original);
  assert.deepEqual(readFileSync(`${path}-wal`), wal);
});

test("full access rejects writes and deletions of the external SQLite database before execution", sqliteOptions, async t => {
  const { external, tmp, invoke } = setup(t);
  const path = join(external, "data.db");
  using db = new DatabaseSync(path);
  seedDatabase(db, path);
  const contents = [path, `${path}-wal`, `${path}-shm`].map(file => ({ file, bytes: readFileSync(file) }));
  const unchanged = () => {
    for (const { file, bytes } of contents) assert.deepEqual(readFileSync(file), bytes, file);
  };
  for (const { file } of contents) {
    await assert.rejects(invoke("pi.write", { path: file, content: "changed" }), protectedPath);
    await assert.rejects(invoke("pi.edit", editArgs(file, "SQLite")), protectedPath);
    unchanged();
  }

  const update = quote("UPDATE notes SET body = 'changed';");
  const drop = quote("DROP TABLE notes;");
  const ordinary = quote(put(join(tmp, "ordinary.txt"), "ordinary source"));
  const dbArg = quote(path), cd = `cd ${quote(external)} &&`;
  const commands = [
    `sqlite3 ${dbArg} ${update}`, `sqlite3 ${dbArg} ${drop}`,
    `sqlite3 ${dbArg} ${quote("INSERT INTO notes VALUES ('extra');")}`,
    `sqlite3 ${dbArg} ${quote("DELETE FROM notes;")}`,
    `sqlite3 ${quote(`file:${path}?mode=rw`)} ${update}`, `sqlite3 -readonly ${dbArg} ${update}`,
    `sqlite3 ${quote(`file:${path}?mode=ro`)} ${drop}`,
    `rm -f ${dbArg}`, `cp ${ordinary} ${dbArg}`, `printf changed > ${dbArg}`,
    `printf changed >> ${dbArg}`, `printf changed 2> ${dbArg}`,
    `${cd} sqlite3 data.db ${update}`, `${cd} sqlite3 ./data.db ${drop}`,
    `${cd} rm -f data.db`, `${cd} cp ${ordinary} ./data.db`, `${cd} printf changed > ./data.db`,
    `${cd} printf changed 2> data.db`, `${cd} rm -f data.db-wal data.db-shm`,
  ];
  const output = join(tmp, "out.txt"), backup = join(tmp, "backup.db"), extension = join(tmp, "absent.so");
  const readOnly = `sqlite3 -readonly ${dbArg}`;
  commands.push(`${readOnly} ".shell id"`,
    `${readOnly} ${quote(`.output "${output}"`)} "SELECT body FROM notes;"`,
    `${readOnly} ${quote(`.backup "${backup}"`)}`, `${readOnly} ${quote(`.load "${extension}"`)}`);
  for (const command of commands) {
    await assert.rejects(invoke("pi.bash", { command, timeout: 5 }), protectedPath, command);
    unchanged();
  }
  assert(!existsSync(output));
  assert(!existsSync(backup));
  assert.deepEqual(db.prepare("SELECT body FROM notes ORDER BY rowid").all().map(row => row.body), ["checkpoint-fixture", marker]);
});

test("full access still denies reading and changing synthetic credentials and PiOS core data", async t => {
  const { external, home, root, writerRoot, invoke } = setup(t);
  const credentials = [
    ...["auth.json", "credentials.json", "tokens.json", "credentials.enc", "antigravity-oauth-token", "mcp-auth.json",
      "models-store.json", "models.json", "Login Data", "Cookies", "master.key", "download-link.key",
      "agy-acp/sessions/antigravity-oauth-token"].map(path => join(external, path)),
    ...[".claude/.credentials.json", ".pi/agent/auth.json", ".agents/tokens.json", ".codex/auth.json",
      ".gemini/oauth_creds.json", ".ssh/id_ed25519", ".ssh/known_hosts", ".aws/credentials", ".gnupg/keyring.gpg",
      ".kube/config", ".docker/config.json", ".password-store/local.gpg", "Library/Keychains/example.keychain"].map(path => join(home, path)),
    ...[".env", ".env.local", ".npmrc", ".netrc", ".git-credentials", ".vault-token",
      "application_default_credentials.json", "identity.pem", "identity.pfx", "identity.p12", "identity.key"].map(path => join(root, path)),
  ];
  const core = ["pios-company.sqlite", "pios-company.sqlite-wal", "pios-company.sqlite-shm", "writer.lock",
    "runtime-v1.json", "managed/program", "agy-acp/sessions/note.md", ".secrets/runtime.wrap", "runtime-secrets.enc",
    "profiles/account.json", "voice-config.json", "pi-mcp.json"].map(path => join(writerRoot, path));
  for (const path of [...credentials, ...core]) {
    put(path, secretMarker);
    await assert.rejects(invoke("pi.read", { path }), protectedPath, path);
    await assert.rejects(invoke("pi.write", { path, content: "changed" }), protectedPath, path);
    await assert.rejects(invoke("pi.edit", editArgs(path)), protectedPath, path);
    if (process.platform !== "win32") {
      for (const command of [`cat ${quote(path)}`, `printf changed > ${quote(path)}`]) {
        await assert.rejects(invoke("pi.bash", { command, timeout: 5 }), protectedPath, command);
      }
    }
    assert.equal(readFileSync(path, "utf8"), secretMarker);
  }
  for (const name of ["pi.ls", "pi.find", "pi.grep"] as const) {
    await assert.rejects(invoke(name, { path: writerRoot, pattern: "*" }), protectedPath);
  }
  if (process.platform !== "win32") {
    const cd = `cd ${quote(external)} &&`;
    for (const command of [`${cd} cat auth.json`, `${cd} printf changed > models-store.json`]) {
      await assert.rejects(invoke("pi.bash", { command, timeout: 5 }), protectedPath);
    }
  }
});

test("MCP literal paths preserve the standard dot-directory gate and shared credential protection", t => {
  const { home, writerRoot, external } = setup(t);
  const fullAccess = { fullAccess: true, writerRoot };
  const doc = join(home, ".pi", "agent", "AGENTS.md");
  assert.equal(mcpArgumentDenial({ paths: [doc] }), "protected_path");
  assert.equal(mcpArgumentDenial({ paths: [doc] }, fullAccess), undefined);
  for (const path of [join(home, ".codex", "auth.json"), join(external, "credentials.enc"),
    join(external, "models.json"), join(writerRoot, "profiles", "account.json")]) {
    assert.equal(mcpArgumentDenial({ path }, fullAccess), "protected_path");
  }
});

test("standard structured tools stay isolated and ordinary code paths are not classified as credentials", async t => {
  const { external, home, root, invoke, text } = setup(t);
  const paths = ["fixtures/auth.json", "fixtures/models.json", "src/credentials/loader.ts"];
  for (const path of paths) put(join(root, path));
  const database = new DatabaseSync(join(root, "fixtures", "data.db"));
  try { database.exec("CREATE TABLE test_data (value TEXT);"); } finally { database.close(); }
  const appNote = put(join(external, "app.md"));
  const appDoc = put(join(home, ".claude", "CLAUDE.md"));
  const workspaceDoc = put(join(root, ".claude", "CLAUDE.md"));
  const workspaceEnv = put(join(root, ".env"), secretMarker);
  const nestedForeign = join(root, legacy.payload.name);
  const nestedAppNote = put(join(nestedForeign, "notes.md"));
  for (const path of [appNote, appDoc]) {
    for (const [name, args] of [["pi.read", { path }], ["pi.write", { path, content: "changed" }],
      ["pi.edit", editArgs(path, marker)], ["pi.grep", { path, pattern: marker }]] as const) {
      const denied = name === "pi.edit" ? /Could not edit file: .*\. Error code: denied\./ : /outside_workspace/;
      await assert.rejects(invoke(name, args, false), denied);
    }
    assert.equal(readFileSync(path, "utf8"), `${marker}\n`);
  }
  for (const path of [workspaceDoc, workspaceEnv, nestedAppNote]) {
    await assert.rejects(invoke("pi.read", { path }, false), protectedPath);
  }
  for (const path of [external, join(home, ".claude"), join(root, ".claude"), nestedForeign]) {
    for (const name of ["pi.ls", "pi.find", "pi.grep"] as const) {
      await assert.rejects(invoke(name, { path, pattern: "*" }, false), /Path not found|outside_workspace|protected_path/);
    }
  }
  for (const fullAccess of [false, true]) {
    const found = lines(await text("pi.find", { path: root, pattern: "**/*" }, fullAccess));
    assert(found.includes("fixtures/data.db"));
    const searched = await text("pi.grep", { path: root, pattern: marker }, fullAccess);
    for (const path of paths) {
      assert(found.includes(path));
      assert(searched.includes(`${path}:1: ${marker}`));
      assert.equal((await text("pi.read", { path }, fullAccess)).trim(), marker);
    }
    if (!fullAccess) {
      assert(!found.includes(".claude/CLAUDE.md"));
      assert(!found.includes(`${legacy.payload.name}/notes.md`));
      assert(!found.includes(".env"));
    }
  }
});
