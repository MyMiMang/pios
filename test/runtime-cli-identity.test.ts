import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CliChannelKind } from "@pios/contracts";
import { commandClient } from "@pios/platform";
import { accountIdentity } from "@pios/runtime";
import { startHost } from "../apps/desktop/host.ts";
import { ok } from "./runtime-support.ts";
import { add, finished, installed, samples } from "./runtime-cli-fixtures.ts";

const profilePath = (root: string, kind: CliChannelKind, ref: string) =>
  join(root, kind === "antigravity" ? "agy-acp" : "profiles", ref);

test("accountIdentity 清洗合法登录标识，拒绝凭据前缀、空白、路径、URL 与控制/双向字符", () => {
  assert.equal(accountIdentity("juljaklimov93331@gmail.com"), "juljaklimov93331@gmail.com");
  assert.equal(accountIdentity("  agy-user@example.invalid  "), "agy-user@example.invalid");
  assert.equal(accountIdentity("a".repeat(160)), "a".repeat(160));

  for (const invalid of [
    null, undefined, 42, {}, [], "", "   ", "a".repeat(161),
    "user name@example.com", "user\t@example.com", "user\n@example.com",
    "user\u0000@example.com", "user\u200b@example.com", "\u202euser@example.com", "\u2066user@example.com",
    "https://example.com", "http://127.0.0.1", "org/user", "org\\user",
    "sk-secret-123", "SK-upper", "ya29.oauth-token", "eyJhbGciOiJIUzI1NiJ9",
    "ghp_token", "gho_token", "ghu_token", "ghs_token", "ghr_token",
    "xoxb-token", "xoxa-token", "xoxp-token", "xoxr-token", "xoxs-token",
    "Bearer", "bearer",
  ]) {
    assert.equal(accountIdentity(invalid), null, "should reject: " + JSON.stringify(invalid));
  }
});

const expectedIdentity: Readonly<Record<CliChannelKind, string | null>> = {
  antigravity: "agy-user@example.invalid",
  codex: "private@example.invalid",
  "claude-code": "private@example.invalid",
  opencode: null, muse: null,
};

for (const kind of ["antigravity", "codex", "claude-code", "opencode", "muse"] as const) {
  test(kind + "：登录后提取并持久化真实登录身份，syncChannel=false 不抬版本，退出彻底清空且重启不复活", async t => {
    const { f, call, mirrors, close } = await samples(t);
    const expected = expectedIdentity[kind];
    const key = kind + ":one";
    let target!: { channel: string; accountId: string };
    try {
      await installed(call, kind);
      const added = await add(call, kind);
      target = added.target;
      assert.equal(added.profile.identity, null);
      assert.equal(ok(await call({ kind: "cli.status" }))[kind].accounts[key]!.identity, null);

      ok(await call({ kind: "cli.login.start", ...target }));
      const afterLogin = await finished(call, kind, "login");
      assert.equal(afterLogin[kind].accounts[key]!.loggedIn, true);
      assert.equal(afterLogin[kind].accounts[key]!.identity, expected);

      const view = ok(await call({ kind: "runtime.view" }));
      assert.equal(view.accounts[0]!.identity, expected);

      // Stream frames must never contain account email addresses.
      const stream = ok(await call({ kind: "stream.after", cursor: 0 }));
      assert(!/example\.invalid/.test(JSON.stringify(stream)));

      // syncChannel: false must not bump settings revision.
      const peek = ok(await call({ kind: "cli.probe", ...target, syncChannel: false }));
      assert.equal(peek.runtimeView.revision, view.revision);
      assert.equal(peek.status[kind].accounts[key]!.identity, expected);
      assert.equal(peek.runtimeView.accounts[0]!.identity, expected);
    } finally { await close(); }

    // Restart #1: persisted identity survives restart in both runtime.view and cli.status.
    const restarted = await startHost(f, {}, undefined, { mirrors });
    try {
      const next = commandClient(restarted.bootstrap);
      const view = ok(await next({ kind: "runtime.view" }));
      assert.equal(view.accounts[0]!.identity, expected);
      const status = ok(await next({ kind: "cli.status" }));
      assert.equal(status[kind].accounts[key]!.identity, expected);

      // Logout clears persisted and in-memory identity immediately.
      const afterLogout = ok(await next({ kind: "cli.logout", ...target }));
      assert.equal(afterLogout[kind].accounts[key]!.loggedIn, false);
      assert.equal(afterLogout[kind].accounts[key]!.identity, null);
      const cleared = ok(await next({ kind: "runtime.view" }));
      assert.equal(cleared.accounts[0]!.identity, null);
      if (expected !== null) assert.equal(cleared.revision, view.revision + 1);
    } finally { await restarted.close(); }

    // Restart #2: cleared identity stays null and never resurrects.
    const afterClear = await startHost(f, {}, undefined, { mirrors });
    try {
      const next = commandClient(afterClear.bootstrap);
      assert.equal(ok(await next({ kind: "runtime.view" })).accounts[0]!.identity, null);
      assert.equal(ok(await next({ kind: "cli.status" }))[kind].accounts[key]!.identity, null);
    } finally { await afterClear.close(); }
  });
}

test("CLI 输出异常凭据样身份时被清洗为 null，不进入视图、事件流或持久化快照", async t => {
  const { f, call, close } = await samples(t);
  try {
    await installed(call, "antigravity");
    const { profile, target } = await add(call, "antigravity");
    const dir = profilePath(f.root, "antigravity", profile.profileRef);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(join(dir, "bad-identity"), "");

    ok(await call({ kind: "cli.login.start", ...target }));
    const final = await finished(call, "antigravity", "login");
    const signed = final.antigravity.accounts["antigravity:one"]!;
    assert.equal(signed.loggedIn, true);
    assert.equal(signed.identity, null);

    const view = ok(await call({ kind: "runtime.view" }));
    assert.equal(view.accounts[0]!.identity, null);
    const stream = ok(await call({ kind: "stream.after", cursor: 0 }));
    const disk = readFileSync(join(f.root, "runtime-v1.json"), "utf8");
    for (const item of [JSON.stringify(final), JSON.stringify(view), JSON.stringify(stream), disk]) {
      assert(!item.includes("sk-leaked-secret"));
    }
  } finally { await close(); }
});
