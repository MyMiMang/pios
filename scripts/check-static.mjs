import assert from "node:assert/strict";
import { posix } from "node:path";
import ts from "typescript";
import { PRODUCT_MANIFEST as product, assertProductManifest } from "../packages/contracts/src/index.ts";
import { scanWorkspace } from "./check-secrets.mjs";
import { scanCssMotionViolations } from "./css-motion-guard.mjs";
import { files, json, read, root as repoRoot } from "./files.mjs";

const lockfiles = new Set(["package-lock.json", "apps/desktop/src-tauri/Cargo.lock"]);
const entries = [...files()];
for (const file of ["README.md", "LICENSE", "NOTICE", "AGENTS.md", "docs/ARCHITECTURE.md", "docs/DESIGN_LANGUAGE.md",
  "docs/HANDOFF.md", "docs/MODULES.md", "docs/THIRD_PARTY_AND_PROVENANCE.md"])
  assert(read(file).trim(), "Required project document: " + file);
for (const { name, text } of entries) {
  const lines = (text.endsWith("\n") ? text.slice(0, -1) : text).split("\n");
  if (!lockfiles.has(name)) assert(lines.length <= 600, name + ": " + lines.length + " lines");
  assert(!lines.some(line => /[ \t]$/.test(line)), "Trailing whitespace: " + name);
  assert(!/\.(log|sqlite|pyc|tsbuildinfo)$/.test(name), "Unexpected output: " + name);
}
console.log("✓ source size and hygiene:", entries.length, "files");

const cssEntries = entries.filter(({ name }) => /^apps\/console\/src\/.*\.css$/.test(name));
const cssViolations = cssEntries.flatMap(({ name, text }) => scanCssMotionViolations(text, name));
assert.equal(
  cssViolations.length,
  0,
  "CSS layout-reflow motion forbidden:\n"
    + cssViolations.map(v => `  ${v.file}:${v.line} [${v.context}] forbidden property "${v.property}" (${v.snippet})`).join("\n"),
);
console.log("✓ CSS zero-reflow motion guard:", cssEntries.length, "files");

const internal = ["@pios/contracts", "@pios/platform"];
// Tool logic has no database/config loader. Keep OS launch and transport imports at their adapter edges.
const toolBuiltins = new Map([
  ["node:child_process", "sandbox-runner.ts"], ["node:fs", "sandbox-runner.ts"],
  ["node:http", "mcp-client.ts"],
]);
function checkDependency(file, specifier) {
  if (/^node:(sqlite|crypto|path|util|events|assert|buffer|timers|stream|async_hooks)(\/|$)/.test(specifier)) return;
  if (internal.includes(specifier)) return;
  const resolved = posix.normalize(posix.join(posix.dirname(file), specifier));
  assert(specifier.startsWith(".") && !specifier.includes("\\") &&
    /^packages\/(company|contracts|platform)\/src\/[^%?#:]+$/.test(resolved), file + ": disallowed import " + specifier);
}
const macosHostApiPattern = /\b(?:CGSessionCopyCurrentDictionary|IsSecureEventInputEnabled|CGEventSourceSecondsSinceLastEventType|AXUIElement|NSWorkspace|NSRunningApplication|ApplicationServices|CoreGraphics|osascript|System Events)\b/;
for (const { name, text } of entries) {
  if (!/\.[cm]?[tj]sx?$/.test(name)) continue;
  const ast = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true);
  const company = name.startsWith("packages/company/");
  const tools = name.startsWith("packages/tools/");
  if (tools) assert(!macosHostApiPattern.test(text), name + ": macOS-specific host API forbidden in tools");
  const learning = name.startsWith("packages/learning/");
  const piAdapter = name.startsWith("packages/pi-adapter/");
  const allowedPiSdk = /^@earendil-works\/pi-(?:coding-agent|ai)(?:\/[a-z0-9._/-]+)?$/;
  function visit(node) {
    assert(node.kind !== ts.SyntaxKind.AnyKeyword, name + ": explicit any");
    if ((name.startsWith("packages/") || /^apps\/desktop\/[^/]+\.ts$/.test(name)) &&
        (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
      const spec = node.moduleSpecifier.text;
      assert(spec.startsWith("node:") || spec.startsWith(".") || (piAdapter && allowedPiSdk.test(spec)),
        name + ": undeclared runtime dependency");
      if (learning && spec.startsWith("node:"))
        assert(spec === "node:crypto", name + ": platform adapter required for " + spec);
      if (tools && spec.startsWith("node:")) {
        assert(spec === "node:crypto" || spec === "node:path" || toolBuiltins.get(spec) === posix.basename(name),
          name + ": platform adapter required for " + spec);
      }
      if (spec.startsWith(".")) {
        assert(!/[\\%?#:]/.test(spec), name + ": ambiguous module path " + spec);
        const resolved = posix.normalize(posix.join(posix.dirname(name), spec));
        const allowed = name.split("/")[1];
        const deps = { contracts: [], company: ["contracts", "platform"], platform: ["contracts"],
          runtime: ["contracts"], tools: ["contracts", "platform"], learning: ["contracts", "platform"],
          "pi-adapter": ["contracts", "platform", "runtime"],
          desktop: ["company", "contracts", "platform", "runtime", "tools", "learning", "pi-adapter"] };
        assert((allowed === "desktop" && /^apps\/desktop\/[\w-]+\.ts$/.test(resolved)) ||
          [allowed, ...(deps[allowed] ?? [])].some(key => resolved.startsWith("packages/" + key + "/src/")),
          name + ": dependency outside layer " + spec);
      }
    }
    if ((company || learning) && ((ts.isIdentifier(node) && ["getBuiltinModule", "eval", "require"].includes(node.text)) ||
        (ts.isStringLiteral(node) && node.text === "getBuiltinModule") ||
        ((ts.isNewExpression(node) || ts.isCallExpression(node)) && node.expression.getText(ast) === "Function")))
      throw Error(name + ": implicit loader forbidden");
    if ((tools || learning) && (ts.isImportEqualsDeclaration(node) || ts.isImportTypeNode(node) ||
      (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        node.expression.getText(ast) === "require")))) throw Error(name + ": " + (tools ? "tools" : "learning") + " require explicit static ES imports");
    if (company) {
      if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier)
        checkDependency(name, node.moduleSpecifier.text);
      if (ts.isImportTypeNode(node)) checkDependency(name, node.argument.literal.text);
      if (ts.isImportEqualsDeclaration(node)) throw Error(name + ": use static ES imports");
      if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
          node.expression.getText(ast) === "require")) {
        assert(node.arguments.length && ts.isStringLiteral(node.arguments[0]), "Dynamic import: " + name);
        checkDependency(name, node.arguments[0].text);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(ast);
}
for (const layer of ["company", "tools", "learning"]) {
  const pkg = json("packages/" + layer + "/package.json");
  for (const key of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"])
    for (const dep of Object.keys(pkg[key] ?? {})) assert(internal.includes(dep), layer + " dependency: " + dep);
}
assert.equal(json("tsconfig.base.json").compilerOptions.strict, true);
console.log("✓ strict TypeScript and company/tools/learning import boundaries");

const secretFindings = scanWorkspace(repoRoot);
assert.equal(
  secretFindings.length,
  0,
  "Secrets or personal-path findings:\n"
    + secretFindings.map(hit => `  ${hit.file}:${hit.line} [${hit.rule}]`).join("\n"),
);
console.log("✓ secrets audit: 0 findings");

const conf = json("apps/desktop/src-tauri/tauri.conf.json");
const cargo = read("apps/desktop/src-tauri/Cargo.toml");
const root = json("package.json");
assertProductManifest(product);
assert.deepEqual(root.workspaces, ["packages/*", "apps/*"]);
assert.equal(root.version, product.buildId);
assert.equal(root.name, product.productId);
assert.equal(product.envPrefix, product.productId.toUpperCase() + "_");
assert.equal(product.host, "127.0.0.1");
assert.equal(product.updater, false);
assert.equal(product.sandboxPrefix, product.productId + "-sbx-");
assert.equal(product.desktopPrefix, product.productId + "-desk-");
assert.equal(product.vmName, product.productId + "-vm");
assert.equal(product.wslName, product.productName + "-Desktop");
const lock = json("package-lock.json").packages;
for (const dir of ["packages/tools", "packages/learning", "packages/pi-adapter", "apps/desktop"]) {
  const pkg = json(dir + "/package.json");
  assert.deepEqual(pkg.dependencies, lock[dir].dependencies, "Workspace lock drift: " + dir);
  assert.deepEqual(lock["node_modules/" + pkg.name], { resolved: dir, link: true });
}
assert.equal(conf.identifier, product.bundleId);
assert.equal(conf.productName, product.productName);
assert.equal(conf.version, product.buildId);
assert.equal(conf.app.windows[0].title, product.productName);
assert.equal(conf.bundle.createUpdaterArtifacts, false);
assert(!conf.plugins?.updater && !conf.build.devUrl && !/tauri-plugin-updater/i.test(cargo));
assert.equal(conf.build.frontendDist, "../../console/dist");
assert(read("apps/console/index.html").includes("<title>" + product.productName + "</title>"));
assert.deepEqual([...cargo.matchAll(/^name\s*=\s*"([^"]+)"/gm)].map(match => match[1]), [product.desktopBin, product.desktopBin, "pios_watchdog"]);
assert.equal(cargo.match(/^version\s*=\s*"([^"]+)"/m)?.[1], product.buildId);
for (const key of ["packages/company", "packages/platform", "packages/runtime", "packages/tools", "packages/learning", "packages/pi-adapter", "packages/contracts", "apps/desktop", "apps/console"]) {
  const pkg = json(key + "/package.json");
  assert(pkg.private && pkg.name === "@" + product.productId + "/" + posix.basename(key), key);
}
console.log("✓ manifest, workspaces, build identity and updater disabled");
