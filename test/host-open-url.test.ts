import assert from "node:assert/strict";
import { classifyHostRisk } from "../apps/desktop/host-risk-policy.ts";
import { test } from "node:test";
import { validateSafeUrl } from "../apps/desktop/host-native-backend.ts";
import { computeHostNativeActionDigest, normalizeHostNativeAction } from "../packages/platform/src/host-native-client.ts";

test("open_url 严格校验 HTTP(S) authority、凭据和 UTF-8 字节上限", () => {
  const kind = "open_url";
  const max = "https://a/" + "中".repeat(226) + "aaaa";
  for (const url of [max, "http://localhost:8080/", "HTTPS://example.com/path@foo?a=@b"])
    assert.deepEqual(validateSafeUrl({ kind, url }), { kind, url: new URL(url).href });
  for (const url of ["", max + "b", "file:///tmp/a", "http:example.org", "https:///example.com", "https://@a",
    "https://user:pw@a", "https://a\\b", "https://a/a b", "http://a/\u0080", "https://a\n", "http://a:99999"])
    assert.throws(() => normalizeHostNativeAction({ kind, url }), url);
  for (const path of ["password", "密码", "%E5%AF%86%E7%A0%81", "%70assword", "password/../safe", "%ZZ"]) {
    const action = { kind, url: `https://example.org/${path}` } as const;
    assert.throws(() => validateSafeUrl(action), /sensitive_window/);
    assert.equal(classifyHostRisk({ action, context: { frontmostApp: "Chrome" } }).tier, "hard_block");
  }
});

test("open_url 中文搜索规范化与 Rust 摘要固定向量一致", () => {
  const href = "https://www.google.com/search?q=%E5%88%98%E9%9D%92%E4%BA%91";
  for (const url of ["https://www.google.com/search?q=刘青云", href]) {
    const action = { kind: "open_url", url } as const;
    assert.deepEqual(validateSafeUrl(action), { kind: action.kind, url: href });
    assert.equal(computeHostNativeActionDigest(action, "gen-7"), "9714b25f5b84ec466b61caa9d86d07902fb3e8759546001f6c67d00ec0c70c2b");
  }
});
