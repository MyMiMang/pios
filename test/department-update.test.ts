import assert from "node:assert/strict";
import { test } from "node:test";
import { isToolsAdminCommandName, type DepartmentId } from "@pios/contracts";
import { commandClient } from "@pios/platform";
import { startHost } from "../apps/desktop/host.ts";
import { profile } from "./company-support.ts";
import { api, chatReply, model, ok, selection, server } from "./runtime-support.ts";
import { fixture } from "./support.ts";

const cleanProfile = (title: string, toolCaps?: readonly string[]) =>
  ({ ...profile(title, selection({ model: "chat" })), skillRefs: [], toolCaps: toolCaps ?? [] });

test("department.update: 老板改名更新职责、推进版本与快照持久化，并拦截过期/归档/非法输入与越权工具", async t => {
  assert.equal(isToolsAdminCommandName("department.update"), true);
  assert.equal(isToolsAdminCommandName("department__update"), true);
  assert.equal(isToolsAdminCommandName("ＤＥＰＡＲＴＭＥＮＴ.update"), true);

  const mock = await server(t, (_body, res) => chatReply(res, "ok"));
  const f = fixture(t);
  const host = await startHost(f, {});
  const call = commandClient(host.bootstrap);
  let deptId!: DepartmentId;
  let updatedName = "";
  let updatedCharter = "";
  let expectedFinalRev = 0;
  let expectedFinalOrgRev = 0;

  try {
    ok(await call({ kind: "channel.put", expectedRevision: 0, channel: api(mock.url, "openai-compatible", [model("chat")]) }));
    ok(await call({ kind: "account.put", expectedRevision: 1, account: { channel: "loop", id: "a", auth: "api_key", proxyId: null }, secret: "local" }));
    const company = ok(await call({
      kind: "company.initialize",
      setup: { executive: cleanProfile("派司"), allowedModels: [{ provider: "loop", model: "chat" }] },
    }));

    const dept = ok(await call({
      kind: "department.create",
      name: "初始研发组",
      charter: "负责原型开发",
      head: cleanProfile("研发组长"),
    }));
    deptId = dept.id;
    assert.equal(dept.rev, 1);

    const beforeSnap = ok(await call({ kind: "console.snapshot" }));
    assert.equal(beforeSnap.company.orgRev, company.orgRev + 1);
    const beforeCursor = beforeSnap.cursor;

    // Owner-only tool guard: cannot grant department.update to a hired role
    const deniedCap = await call({
      kind: "role.hire",
      departmentId: dept.id,
      expectedDepartmentRev: dept.rev,
      profile: cleanProfile("越权专员", ["department.update"]),
    });
    assert.deepEqual(deniedCap, { ok: false, code: "denied" });

    // Validation failures -> bad_request (without mutating rev / org_rev)
    assert.deepEqual(await call({
      kind: "department.update", departmentId: dept.id, expectedRev: dept.rev, name: "", charter: "有效职责",
    }), { ok: false, code: "bad_request" });
    assert.deepEqual(await call({
      kind: "department.update", departmentId: dept.id, expectedRev: dept.rev, name: "   ", charter: "有效职责",
    }), { ok: false, code: "bad_request" });
    assert.deepEqual(await call({
      kind: "department.update", departmentId: dept.id, expectedRev: dept.rev, name: "甲".repeat(121), charter: "有效职责",
    }), { ok: false, code: "bad_request" });
    assert.deepEqual(await call({
      kind: "department.update", departmentId: dept.id, expectedRev: dept.rev, name: "有效名称", charter: "   ",
    }), { ok: false, code: "bad_request" });

    // Unknown department -> not_found
    assert.deepEqual(await call({
      kind: "department.update", departmentId: "missing-dept" as DepartmentId, expectedRev: 1, name: "新组", charter: "新职责",
    }), { ok: false, code: "not_found" });

    // Happy path: rename & update charter -> rev + 1, org_rev + 1, emits department.updated
    const updated = ok(await call({
      kind: "department.update",
      departmentId: dept.id,
      expectedRev: dept.rev,
      name: "核心产品组",
      charter: "负责核心产品研发、交付与持续优化",
    }));
    assert.equal(updated.id, dept.id);
    assert.equal(updated.name, "核心产品组");
    assert.equal(updated.charter, "负责核心产品研发、交付与持续优化");
    assert.equal(updated.rev, 2);
    assert.equal(updated.lifecycle, "active");
    assert.equal(updated.head.id, dept.head.id);

    const afterSnap = ok(await call({ kind: "console.snapshot" }));
    assert.equal(afterSnap.company.orgRev, beforeSnap.company.orgRev + 1);
    assert(afterSnap.snapshotSeq > beforeCursor);
    assert.equal(afterSnap.departments[0]?.name, "核心产品组");
    assert.equal(afterSnap.departments[0]?.charter, "负责核心产品研发、交付与持续优化");
    assert.equal(afterSnap.departments[0]?.rev, 2);

    const views = ok(await call({ kind: "department.view" }));
    assert.deepEqual(views, [updated]);

    const page = ok(await call({ kind: "events.after", cursor: beforeCursor }));
    const ev = page.events.find(e => e.kind === "department.updated");
    assert(ev);
    assert.equal(ev.entityType, "department");
    assert.equal(ev.entityId, dept.id);
    assert.equal(ev.entityRev, 2);
    assert.equal(ev.payload.name, "核心产品组");
    assert.equal(ev.payload.author, company.ownerPrincipal);

    // Stale expectedRev -> conflict
    assert.deepEqual(await call({
      kind: "department.update", departmentId: dept.id, expectedRev: 1, name: "过期改名", charter: "过期职责",
    }), { ok: false, code: "conflict" });

    // Boundary 120-char name succeeds
    updatedName = "组".repeat(120);
    updatedCharter = "最终职责描述";
    const maxLen = ok(await call({
      kind: "department.update",
      departmentId: dept.id,
      expectedRev: updated.rev,
      name: updatedName,
      charter: updatedCharter,
    }));
    assert.equal(maxLen.rev, 3);
    assert.equal(maxLen.name, updatedName);
    assert.equal(maxLen.charter, updatedCharter);
    expectedFinalRev = maxLen.rev;
    expectedFinalOrgRev = ok(await call({ kind: "console.snapshot" })).company.orgRev;
  } finally {
    await host.close();
  }

  // Persistence across host restart + archived department rejection
  const restarted = await startHost(f, {});
  const call2 = commandClient(restarted.bootstrap);
  try {
    const snap = ok(await call2({ kind: "console.snapshot" }));
    assert.equal(snap.company.orgRev, expectedFinalOrgRev);
    assert.equal(snap.departments[0]?.id, deptId);
    assert.equal(snap.departments[0]?.name, updatedName);
    assert.equal(snap.departments[0]?.charter, updatedCharter);
    assert.equal(snap.departments[0]?.rev, expectedFinalRev);

    const archived = ok(await call2({ kind: "department.archive", departmentId: deptId, expectedRev: expectedFinalRev }));
    assert.equal(archived.lifecycle, "archived");

    assert.deepEqual(await call2({
      kind: "department.update",
      departmentId: deptId,
      expectedRev: archived.rev,
      name: "归档后改名",
      charter: "不可修改",
    }), { ok: false, code: "conflict" });
  } finally {
    await restarted.close();
  }
});
