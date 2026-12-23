import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CliChannelKind } from "@pios/contracts";
import { parseAntigravityQuota, parseCodexQuota } from "@pios/runtime";
import { ok } from "./runtime-support.ts";
import { add, finished, installed, samples } from "./runtime-cli-fixtures.ts";

const profilePath = (root: string, kind: CliChannelKind, ref: string) =>
  join(root, kind === "antigravity" ? "agy-acp" : "profiles", ref);

test("parseAntigravityQuota 解析真实双组四桶格式、保留额度精度，并过滤脏数据与空壳", () => {
  const realSample = JSON.stringify({
    status: "SUCCESS",
    command: {
      name: "usage",
      data: {
        groups: [
          {
            name: "Gemini Models",
            buckets: [
              { id: "gemini-weekly", name: "Weekly Limit Remaining", window: "weekly", remaining_fraction: 0.9124775528907776, reset_time: "2026-12-24T17:53:51Z" },
              { id: "gemini-5h", name: "Five Hour Limit Remaining", window: "5h", remaining_fraction: 0.9321492314338684, reset_time: "2026-12-18T07:08:29Z" },
            ],
          },
          {
            name: "Claude and GPT models",
            buckets: [
              { id: "3p-weekly", name: "Weekly Limit Remaining", window: "weekly", remaining_fraction: 0.5, reset_time: "2026-12-24T06:33:55Z" },
              { id: "3p-5h", name: "Five Hour Limit Remaining", window: "5h", remaining_fraction: 1 },
            ],
          },
        ],
      },
    },
  });
  const parsed = parseAntigravityQuota(realSample, "Google AI Ultra", 1700000000000);
  assert.deepEqual(parsed, {
    tier: "Google AI Ultra",
    fetchedAt: 1700000000000,
    groups: [
      {
        name: "Gemini Models",
        buckets: [
          { id: "gemini-weekly", window: "weekly", label: "Weekly Limit Remaining", remainingPercent: 0.9124775528907776 * 100, resetAt: "2026-12-24T17:53:51.000Z" },
          { id: "gemini-5h", window: "5h", label: "Five Hour Limit Remaining", remainingPercent: 0.9321492314338684 * 100, resetAt: "2026-12-18T07:08:29.000Z" },
        ],
      },
      {
        name: "Claude and GPT models",
        buckets: [
          { id: "3p-weekly", window: "weekly", label: "Weekly Limit Remaining", remainingPercent: 50, resetAt: "2026-12-24T06:33:55.000Z" },
          { id: "3p-5h", window: "5h", label: "Five Hour Limit Remaining", remainingPercent: 100, resetAt: null },
        ],
      },
    ],
  });

  // Invalid / non-SUCCESS / empty buckets must return null.
  assert.equal(parseAntigravityQuota("not-json"), null);
  assert.equal(parseAntigravityQuota(JSON.stringify({ status: "ERROR", command: { data: { groups: [] } } })), null);
  assert.equal(parseAntigravityQuota(JSON.stringify({ status: "SUCCESS", command: { data: { groups: [{ name: "Empty", buckets: [] }] } } })), null);

  // Sanitization, clamping, caps (max 8 groups / 8 buckets), and credential/URL filtering.
  const noisy = JSON.stringify({
    status: "SUCCESS",
    command: {
      data: {
        groups: [
          { name: "https://evil.invalid", buckets: [{ id: "bad-url", remaining_fraction: 0.5 }] },
          { name: "sk-leaked-group", buckets: [{ id: "bad-secret", remaining_fraction: 0.5 }] },
          {
            name: "  Clean\u202e\u0000 Group  ",
            buckets: [
              { id: "low-clamp", name: "Low", window: "daily", remaining_fraction: -0.25, reset_time: "bad-date" },
              { id: "high-clamp", name: "High", window: "custom", remaining_fraction: 1.8, reset_time: "2026-12-24T00:00:00+08:00" },
              { id: "eyJhbGciOi", name: "Secret ID", remaining_fraction: 0.5 },
              { id: "nan-val", name: "Bad Num", remaining_fraction: "0.5" },
              ...Array.from({ length: 10 }, (_, i) => ({ id: "extra-" + i, name: "Extra " + i, remaining_fraction: 0.4 })),
            ],
          },
          ...Array.from({ length: 10 }, (_, i) => ({ name: "G" + i, buckets: [{ id: "b" + i, remaining_fraction: 0.2 }] })),
        ],
      },
    },
  });
  const cleaned = parseAntigravityQuota(noisy, "sk-bad-tier", 1700000000001)!;
  assert.equal(cleaned.tier, null);
  assert.equal(cleaned.groups.length, 8);
  assert.equal(cleaned.groups[0]!.name, "Clean Group");
  assert.equal(cleaned.groups[0]!.buckets.length, 8);
  assert.deepEqual(cleaned.groups[0]!.buckets[0], {
    id: "low-clamp", window: "daily", label: "Low", remainingPercent: 0, resetAt: null,
  });
  assert.deepEqual(cleaned.groups[0]!.buckets[1], {
    id: "high-clamp", window: "other", label: "High", remainingPercent: 100, resetAt: "2026-12-23T16:00:00.000Z",
  });
});

test("parseCodexQuota 解析 primary/secondary 与 rateLimitsByLimitId，清洗非法输入", () => {
  const rpc = {
    rateLimits: {
      limitId: "codex", limitName: "Codex", planType: "plus",
      primary: { usedPercent: 25, windowDurationMins: 300, resetsAt: 1798134831 },
      secondary: { usedPercent: 40, windowDurationMins: 10080, resetsAt: 1798653231000 },
    },
  };
  assert.deepEqual(parseCodexQuota(rpc, 1700000000002), {
    tier: "plus",
    fetchedAt: 1700000000002,
    groups: [{
      name: "Codex",
      buckets: [
        { id: "codex-primary", window: "5h", label: "Five Hour Limit Remaining", remainingPercent: 75, resetAt: "2026-12-24T17:53:51.000Z" },
        { id: "codex-secondary", window: "weekly", label: "Weekly Limit Remaining", remainingPercent: 60, resetAt: "2026-12-30T17:53:51.000Z" },
      ],
    }],
  });

  const multi = parseCodexQuota({
    rateLimitsByLimitId: {
      daily_pool: {
        limitId: "daily_pool", limitName: "Daily Pool", planType: "pro",
        primary: { usedPercent: 120, windowDurationMins: 1440, resetsAt: -5 },
        secondary: { usedPercent: -10, windowDurationMins: 60, resetsAt: "2026-12-25T00:00:00Z" },
      },
    },
  }, 1700000000003)!;
  assert.equal(multi.tier, "pro");
  assert.deepEqual(multi.groups[0]!.buckets, [
    { id: "daily_pool-primary", window: "daily", label: "Daily Limit Remaining", remainingPercent: 0, resetAt: null },
    { id: "daily_pool-secondary", window: "other", label: "Secondary Limit Remaining", remainingPercent: 100, resetAt: "2026-12-25T00:00:00.000Z" },
  ]);

  assert.equal(parseCodexQuota(null), null);
  assert.equal(parseCodexQuota({}), null);
  assert.equal(parseCodexQuota({ rateLimits: { planType: "sk-secret", primary: { usedPercent: "bad" } } }), null);
});

for (const kind of ["antigravity", "codex"] as const) {
  test(kind + "：登录与检测采集实时剩余额度，不写设置不抬版本，失败优雅降级且退出清零", async t => {
    const { f, call, close } = await samples(t);
    const key = kind + ":one";
    try {
      await installed(call, kind);
      const { profile, target } = await add(call, kind);
      assert.equal(ok(await call({ kind: "cli.status" }))[kind].accounts[key]!.quota, null);

      ok(await call({ kind: "cli.login.start", ...target }));
      const afterLogin = await finished(call, kind, "login");
      const signed = afterLogin[kind].accounts[key]!;
      assert.equal(signed.loggedIn, true);
      assert(signed.quota && signed.quota.groups.length >= 1);
      if (kind === "antigravity") {
        assert.equal(signed.quota.tier, "Google AI Ultra");
        assert.equal(signed.quota.groups.length, 2);
        assert.deepEqual(signed.quota.groups[0]!.buckets.map(b => [b.id, b.remainingPercent]),
          [["gemini-weekly", 0.9124775528907776 * 100], ["gemini-5h", 0.9321492314338684 * 100]]);
        assert.deepEqual(signed.quota.groups[1]!.buckets.map(b => [b.id, b.remainingPercent, b.resetAt === null]),
          [["3p-weekly", 50, false], ["3p-5h", 100, true]]);
      } else {
        assert.equal(signed.quota.tier, "plus");
        assert.deepEqual(signed.quota.groups[0]!.buckets.map(b => [b.window, b.remainingPercent]),
          [["5h", 75], ["weekly", 60]]);
      }

      // syncChannel: false refreshes quota without bumping revision.
      const before = ok(await call({ kind: "runtime.view" }));
      const peek = ok(await call({ kind: "cli.probe", ...target, syncChannel: false }));
      assert.equal(peek.runtimeView.revision, before.revision);
      assert(peek.status[kind].accounts[key]!.quota);

      // Neither runtime-v1.json nor stream.after persists live quota details or credentials.
      const disk = readFileSync(join(f.root, "runtime-v1.json"), "utf8");
      const stream = JSON.stringify(ok(await call({ kind: "stream.after", cursor: 0 })));
      for (const blob of [disk, stream]) {
        assert(!/Google AI Ultra|gemini-weekly|remainingPercent|3p-weekly|simulated-credential/.test(blob));
      }

      // Graceful degradation when quota command / RPC is unsupported: probe still succeeds with quota: null.
      const dir = profilePath(f.root, kind, profile.profileRef);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      writeFileSync(join(dir, kind === "antigravity" ? "usage-fail" : "no-quota"), "");
      const degraded = ok(await call({ kind: "cli.probe", ...target, syncChannel: false }));
      assert.equal(degraded.status[kind].accounts[key]!.loggedIn, true);
      assert.equal(degraded.status[kind].accounts[key]!.error, null);
      assert.equal(degraded.status[kind].accounts[key]!.quota, null);

      // Logout clears quota to null.
      const afterLogout = ok(await call({ kind: "cli.logout", ...target }));
      assert.equal(afterLogout[kind].accounts[key]!.loggedIn, false);
      assert.equal(afterLogout[kind].accounts[key]!.quota, null);
    } finally { await close(); }
  });
}
