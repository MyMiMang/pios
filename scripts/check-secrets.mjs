import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, readdirSync, readlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

// Names are stable diagnostics. Never return a match, source line, or its context.
const rules = [
  ["openai-key", /(?<![A-Za-z0-9])sk-[A-Za-z0-9_-]{20,}/],
  ["github-token", /(?:gh[pousr]_|github_pat_)[A-Za-z0-9_]{16,}/],
  ["aws-access-key", /(?:AKIA|ASIA)[0-9A-Z]{16}/],
  ["google-key", /AIza[0-9A-Za-z_-]{35}/],
  ["slack-token", /xox[baprs]-[A-Za-z0-9-]{10,}/],
  ["stripe-live-key", /sk_live_[A-Za-z0-9]{16,}/],
  ["pem-private-key", /-----BEGIN (?:[A-Z0-9-]+ )*PRIVATE KEY-----/],
  ["bearer-literal", /\bBearer[ \t]+[A-Za-z0-9._~+/-]{16,}/i],
  ["token-literal", /\b(?:[\w-]{0,64}(?:token|secret|api[_-]?key)|password|passwd)["'`]?\s*[:=]\s*["'`][A-Za-z0-9._~+/=-]{16,}/i],
  ["token-assignment", /\b(?:[\w-]{0,64}(?:token|secret|api[_-]?key)|password|passwd)\s*[:=]\s*[A-Za-z0-9_~+/-]{16,}(?:[.=][A-Za-z0-9._~+/=-]*)?(?=$|[\s&,;"'`])/i],
];

const placeholders = new Set([
  "kasm-user", "demo", "test", "test_user", "alice", "bob", "boss", "example", "user", "username", "runner",
  "placeholder", "your-user", "your-username", "<user>", "<username>", "<your_username>", "shared", "public",
  "你", "用户名", "你的名字", "你的用户名", "…", "...",
]);
const homePattern = /(?:\/home\/|\/Users\/|[a-z]:\\+Users\\+)([^\\/\r\n"'`:|,;]+?)(?=[\\/"'`,;]|$)/gi;

// Only exact, reviewed synthetic lines in their original files. A change anywhere
// on a line revokes its exception. Never exempt a directory, test or scanner file.
// Fingerprint: SHA-256 of trimmed UTF-8 line, base64url.
const fixtures = new Map([
  ["test/learning-promotion.test.ts", ["5iBxqU25RJfqRfoR2SbF83pLNj8mQQiRsT7uV2uIf2I"]],
  ["test/audit-batch1-hardening.test.ts", [ // 267, 273 at 50f8343
    "6-XM6uRk7XGj5sY-cbDhtbDMebSudRCIBfIQXp-DTd8",
    "r-N94z5Rz-G0UJnGt6kmqjgOBGWhiXBGb8rh2dVm9YM",
  ]],
  ["test/console-live-overhaul-frontend.test.ts", [ // 170, 172 at 50f8343
    "62_AKwBWuq-E22scjt-RbddFPTR3TdrK4RLBiOqfICo",
    "dvGI_nzxuSR373TekbLLQ86tys9ort-f96q-hxxwtjo",
  ]],
  ["test/console-self-heal-status.test.ts", [ // 282, 286 at 50f8343
    "rLdUY0O1Dmhy51xo_N41KDOBcdMY-viyHDz8bfEBSkU",
    "JgueNpg3epDbZOWm2xkozQ8npCjScN9k1jX93H1JOi8",
  ]],
  ["test/console-takeover-workspace-and-motion.test.ts", [ // 203, 204, 207, 212 at 50f8343
    "JarBe2ctpgyGQPS-vAJ14-2lbrM6-y6D0t4kN2QWtdU",
    "ykiL-ptghXVJqvmRJql5C8CVuCNaP-hiVEtLay1pGGA",
    "kC5DDrGavLOYZu8Z5yIB0yCMToOUsY5IlIb7Z31Z7jo",
    "PHM4u9Pk2JIrjWh6BzssV7G5GAmfxqWaemr4qj1RR2s",
  ]],
  ["test/context-memory-mcp-parity.test.ts", [ // 88, 366, 371 at 50f8343
    "Er4SCeib6_JY5DFo0u6el2vIi1jw_Pg-k5_5vt6eT8w",
    "7xNR4WGxjn1Ijp93sik2UCPdSPCJ5XYIksvUSuf4nuc",
    "Zr8D19DtIkSogUd2M380YoyQ8F5GZbXnNzvWeZrWaoM",
  ]],
  ["test/fixtures/failover-cli.mjs", [ // 12 at 50f8343
    "Cxgzhz3mtBLF_Gim9SvPjPgYf-GgP5KWBSwPlPtN174",
  ]],
  ["test/phase3-collab-routines-voice-channels.test.ts", [ // 273, 338, 365, 366 at 50f8343
    "pGDfWcDSINUFAyjLJgQmVhBL4ABP484In16TDrY4vT8",
    "GK2nw2wmhtmGP5J3QUCbgjoeCuDPVpC3R7xHwCfyweI",
    "pd0-raCYo_-btwsdduvAFsbOwjtGnE5JhK6yBs8MCOI",
    "gs33oORgqD8C8N5QmumjXcoocIvTC-9phTC4wa_OFoc",
  ]],
  ["test/phase3-memory-browser-mcp.test.ts", [ // 39, 119, 169, 230 at 50f8343
    "524sWLsghnNslZ7EaKvAXFVJUwILAmTu-votvqnx5UE",
    "YS-xvowqQqh_qQh_odMf5vjGXPcynJ2WPcDBgDI970k",
    "wEUbA4F6gTPvSlFxDF8TI0KbBZ1R9fIgYh7KGAkK62U",
    "voZcW_wz2uo8wz4pyz2uq10gqppqqVzepMvWd2Gtq-U",
  ]],
  ["test/pios-live-overhaul-backend.test.ts", [ // 353 at 50f8343
    "gaqYUEKQt6qW4DokON6pdy-zrWLsAUr8Sv_kAy_Czjc",
  ]],
  ["test/product.test.ts", [ // 98 at 50f8343
    "5BBBLHDKbhUrUnEkyFM8Lg5EvH_7xjmV-AENps0mI1o",
  ]],
  ["test/qa-live-fixes.test.ts", [ // 132, 136 at 50f8343
    "LvfcYlXSYSytMsD5MOTK_DKMV-_bbno8wLmoGKjzyiQ",
    "G9tEnM1lnzCrL2tgjTuQ_MeVDZxdQyJUtGjSeWPxPWE",
  ]],
  ["test/role-activity-traces-and-heartbeat.test.ts", [ // 91 at 50f8343
    "458OT0A3B-FxCCse3BF7dqUjf3Eo75YGrc5Ysd5EWmg",
  ]],
  ["test/runtime-account-failover.test.ts", [ // 22 at 50f8343
    "Cxgzhz3mtBLF_Gim9SvPjPgYf-GgP5KWBSwPlPtN174",
  ]],
  ["test/runtime-discovery.test.ts", [ // 280 at 50f8343
    "uBjBj0Aojs2VtQIiFUEJog43t_I7STt9Y75eN2Zi4pU",
  ]],
  ["test/runtime-upstream-reconnect.test.ts", [ // 14 at 50f8343
    "_4MkWgargzU8Kk8HzBVz4-E-Dv5BgyEWzs2wOP1REyE",
  ]],
  ["test/step2-4-architecture-and-fixes.test.ts", [ // 92, 93 at 50f8343
    "Hnh-6PACdW5pM12EI64GMiAg56YnFwE8glpR1OGFtAU",
    "cOc6s0qaLEVuhfXVpEZ450PrNmpJZi9yPZDN_vlWuRU",
  ]],
  ["test/step2-workspace-hub-fullaccess-vault.test.ts", [ // 389 at 50f8343
    "_yjcNbDxu5bUe1r5fFq6Y3oaSONFRGW2TyoNes83mwM",
  ]],
  ["test/takeover-stage-a-coordination-tools.test.ts", [ // 251, 252, 256, 257, 263, 270 at 50f8343
    "qimj4POTpBOCFwSwPuFkh_ZeNNRPOPtAR3A-njhVH9Y",
    "-kFaQh7S-OTNLLdvTeMJqFrkPuyyXOFMIGP5iW1t7So",
    "N9W-7HMwPn83GlT1Hv4F0RfXlGBzBjZSzLA6Rn2NqXw",
    "nsyfrJI50gQQ13q1_ZKpGb_j-2yv3ykjRN8LYV4DX-k",
    "ujUVCLjHhSVdrKOUoXedcvu9u_XKEy77dm6me1Yjt6M",
    "qNDAbn86Lc37P4zf15MLKbE522OqIAIO6rMPTYkqNgM",
  ]],
  ["test/tools-admin-and-imports.test.ts", [ // 200, 221 at 50f8343
    "RWKp2Ouf_EZzo5Gp3gpjM4nMFOozj1_axySEIYuGtFk",
    "89MV_CMyzz7TvFycKptxVZ45KKHZiuZar-ddkBDWQZc",
  ]],
  ["test/tools-extensions.test.ts", [ // 64, 166, 216 at 50f8343
    "w-VIEOn6su6FbBDAhNaV5GXaaGFXbfnBF0zjj8ZFPkE",
    "3RZvk-gKbZl2jtH2ofufbAlscuhrSfY_o2EvtY8sgFI",
    "eVgaRm9kvv3vIoVroo7LviBbDTMJqGNw3Q7aTcLw7-o",
  ]],
  ["test/unified-quota-and-failover.test.ts", [ // 180, 183, 208, 239 at 50f8343
    "NWRC42BcxtA4e6SOUtWF0cem4J4ciCV_51FBiX8JWa0",
    "3GdovQtWiFmrtn2P_5l1imfTlBc4fiMNb38Pkik3TPE",
    "wRDUugxW1JqJMrelMM47yMXMSaezyie_0_sn1lkyeCk",
    "O7gVrRKbLmuvzcrQeHCCWDY8egGDhDTUpp3x8DF6an8",
  ]],
]);

function permittedFixture(line, file) {
  const known = fixtures.get(file.replace(/\\/g, "/"));
  return known?.includes(createHash("sha256").update(line.trim()).digest("base64url")) ?? false;
}

function privatePath(line) {
  for (const [, user] of line.matchAll(homePattern)) {
    if (!placeholders.has(user.trim().toLowerCase())) return true;
  }
  return false;
}

function diagnosticName(file) {
  if (privatePath(file) || rules.some(([, pattern]) => pattern.test(file))) return "<REDACTED_FILE>";
  return file.replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029]/g, "?");
}

/** One finding per rule per line. Pass a repo-relative path for fixture matching. */
export function scanText(text, filePath = "<input>", { allowFixtures = true } = {}) {
  const findings = [];
  const file = diagnosticName(filePath);
  for (const [index, line] of text.split(/\r\n?|\n/).entries()) {
    if (allowFixtures && permittedFixture(line, filePath)) continue;
    if (privatePath(line)) findings.push({ file, line: index + 1, rule: "personal-path" });
    for (const [rule, pattern] of rules) {
      if (pattern.test(line)) findings.push({ file, line: index + 1, rule });
    }
  }
  return findings;
}

function git(root, ...args) {
  return execFileSync("git", args, {
    cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
    maxBuffer: 64 * 1024 * 1024, env: { ...process.env, GIT_NO_LAZY_FETCH: "1", GIT_NO_REPLACE_OBJECTS: "1" },
  });
}

function* plainFiles(root, prefix = "") {
  for (const item of readdirSync(join(root, prefix), { withFileTypes: true })) {
    const file = prefix + item.name;
    if (item.name === ".git" || item.name === "node_modules" || file === ".local") continue;
    if (item.isDirectory()) yield* plainFiles(root, file + "/");
    else yield file;
  }
}

function gitFiles(root) {
  const tracked = git(root, "ls-files", "--cached", "-z").split("\0").filter(Boolean);
  // Worktrees may use untracked dependency links (a node_modules/ ignore does not match symlinks).
  const untracked = git(root, "ls-files", "--others", "--exclude-standard", "-z")
    .split("\0").filter(file => file && !/(^|\/)node_modules$/.test(file));
  return new Set([...tracked, ...untracked]);
}

function worktreeText(root, file) {
  let path = root;
  const parts = file.split("/");
  for (const [index, part] of parts.entries()) {
    path = join(path, part);
    const entry = lstatSync(path, { throwIfNoEntry: false });
    if (!entry) return null; // A tracked deletion has no worktree content.
    if (index < parts.length - 1) {
      if (!entry.isDirectory()) throw Error("Unexpected source directory");
    } else if (entry.isSymbolicLink()) {
      return readlinkSync(path);
    } else if (!entry.isFile()) throw Error("Unexpected source file");
  }
  return readFileSync(path, "utf8");
}

function inspect(text, file, options) {
  const findings = scanText(text, file, options);
  if (diagnosticName(file) === "<REDACTED_FILE>") {
    findings.push({ file: "<REDACTED_FILE>", line: 1, rule: "sensitive-filename" });
  }
  return findings;
}

/** Tracked + nonignored untracked files. Tracked files win even inside ignored directories. */
export function scanWorkspace(rootDir = process.cwd(), options = {}) {
  const root = resolve(rootDir);
  const files = existsSync(join(root, ".git")) ? gitFiles(root) : plainFiles(root);
  const findings = [];
  for (const file of files) {
    const text = worktreeText(root, file);
    if (text !== null) findings.push(...inspect(text, file, options));
  }
  return findings;
}

/** Never substitute worktree bytes for index bytes (partial staging, renames, deletions). */
export function scanStaged(rootDir = process.cwd(), options = {}) {
  const root = resolve(rootDir);
  if (!existsSync(join(root, ".git"))) throw Error("Expected a repository root");
  const changed = new Set(git(root, "diff", "--cached", "--no-ext-diff", "--no-renames", "--name-only",
    "--diff-filter=ACMT", "-z", "--").split("\0").filter(Boolean));
  const findings = [];
  for (const record of git(root, "ls-files", "--stage", "-z").split("\0")) {
    if (!record) continue;
    const tab = record.indexOf("\t");
    const file = record.slice(tab + 1);
    const [mode, oid, stage] = record.slice(0, tab).split(" ");
    if (stage !== "0") throw Error("Unmerged index");
    if (!changed.delete(file)) continue;
    if (mode === "160000") throw Error("Submodule not audited");
    findings.push(...inspect(git(root, "cat-file", "blob", oid), file, options));
  }
  if (changed.size) throw Error("Incomplete index scan");
  return findings;
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({ options: { staged: { type: "boolean" }, root: { type: "string" } } });
    const findings = (values.staged ? scanStaged : scanWorkspace)(values.root);
    for (const { file, line, rule } of findings) console.error(`${file}:${line} [${rule}]`);
    if (findings.length) process.exitCode = 1;
    else console.log("✓ secrets audit: 0 findings");
  } catch {
    // An OS/Git error may contain source bytes, the absolute checkout path or CLI arguments.
    console.error("Secrets audit incomplete. Check --root <dir>, --staged and file access.");
    process.exitCode = 2;
  }
}
