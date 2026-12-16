import assert from "node:assert/strict";
import { posix } from "node:path";
import ts from "typescript";
import { PRODUCT_MANIFEST as product, assertProductManifest } from "../packages/contracts/src/index.ts";
import { files, json, read } from "./files.mjs";

const entries = [...files()];
for (const file of ["README.md", "AGENTS.md", "docs/ARCHITECTURE.md", "docs/HANDOFF.md",
  "docs/MODULES.md", "docs/THIRD_PARTY_AND_PROVENANCE.md"])
  assert(read(file).trim(), "Required project document: " + file);
for (const { name, text } of entries) {
  const lines = (text.endsWith("\n") ? text.slice(0, -1) : text).split("\n");
  assert(lines.length <= 600, name + ": " + lines.length + " lines");
  assert(!lines.some(line => /[ \t]$/.test(line)), "Trailing whitespace: " + name);
  assert(!/\.(log|sqlite|pyc|tsbuildinfo)$/.test(name), "Unexpected output: " + name);
}
console.log("✓ source size and hygiene:", entries.length, "files");

const internal = ["@pios/contracts", "@pios/platform"];
function checkDependency(file, specifier) {
  if (/^node:(sqlite|crypto|path|util|events|assert|buffer|timers|stream|async_hooks)(\/|$)/.test(specifier)) return;
  if (internal.includes(specifier)) return;
  const resolved = posix.normalize(posix.join(posix.dirname(file), specifier));
  assert(specifier.startsWith(".") && !specifier.includes("\\") &&
    /^packages\/(company|contracts|platform)\/src\/[^%?#:]+$/.test(resolved), file + ": disallowed import " + specifier);
}
for (const { name, text } of entries) {
  if (!/\.[cm]?[tj]sx?$/.test(name)) continue;
  const ast = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true);
  const company = name.startsWith("packages/company/");
  function visit(node) {
    assert(node.kind !== ts.SyntaxKind.AnyKeyword, name + ": explicit any");
    if ((name.startsWith("packages/") || /^apps\/desktop\/[^/]+\.ts$/.test(name)) &&
        (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
      const spec = node.moduleSpecifier.text;
      assert(spec.startsWith("node:") || spec.startsWith("."), name + ": undeclared runtime dependency");
      if (spec.startsWith(".")) {
        const resolved = posix.normalize(posix.join(posix.dirname(name), spec));
        const allowed = name.split("/")[1];
        const deps = { contracts: [], company: ["contracts", "platform"], platform: ["contracts"],
          runtime: ["contracts"], desktop: ["company", "contracts", "platform", "runtime"] };
        assert((allowed === "desktop" && /^apps\/desktop\/[\w-]+\.ts$/.test(resolved)) ||
          [allowed, ...(deps[allowed] ?? [])].some(key => resolved.startsWith("packages/" + key + "/src/")),
          name + ": dependency outside layer " + spec);
      }
    }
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
const company = json("packages/company/package.json");
for (const key of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"])
  for (const dep of Object.keys(company[key] ?? {})) assert(internal.includes(dep), "Company dependency: " + dep);
assert.equal(json("tsconfig.base.json").compilerOptions.strict, true);
console.log("✓ strict TypeScript and company import boundary");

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
assert.equal(conf.identifier, product.bundleId);
assert.equal(conf.productName, product.productName);
assert.equal(conf.version, product.buildId);
assert.equal(conf.app.windows[0].title, product.productName);
assert.equal(conf.bundle.createUpdaterArtifacts, false);
assert(!conf.plugins?.updater && !conf.build.devUrl && !/tauri-plugin-updater/i.test(cargo));
assert.equal(conf.build.frontendDist, "../../console/dist");
assert(read("apps/console/index.html").includes("<title>" + product.productName + "</title>"));
assert.deepEqual([...cargo.matchAll(/^name\s*=\s*"([^"]+)"/gm)].map(match => match[1]), [product.desktopBin, product.desktopBin]);
assert.equal(cargo.match(/^version\s*=\s*"([^"]+)"/m)?.[1], product.buildId);
for (const key of ["packages/company", "packages/platform", "packages/runtime", "packages/contracts", "apps/desktop", "apps/console"]) {
  const pkg = json(key + "/package.json");
  assert(pkg.private && pkg.name === "@" + product.productId + "/" + posix.basename(key), key);
}
console.log("✓ manifest, workspaces, build identity and updater disabled");
