import { lstatSync, realpathSync, type Stats } from "node:fs";
import { isAbsolute, parse, relative, resolve, sep } from "node:path";
import { PRODUCT_MANIFEST as product } from "../../../contracts/src/index.ts";
import signatures from "./signatures.json" with { type: "json" };

function fold(value: string) { return value.normalize("NFKC").toLowerCase(); }
export const controlConflictWarning = product.productName + " 操控本机键鼠时，请勿同时使用 " + signatures[0] + " 操控同一台电脑。";
const foreignNames = new Set(signatures.map(fold));
const sensitive = new Set([
  ".git", ".credentials", ".pki", "keyrings", ".vault-token", "known_hosts",
  ".bashrc", ".bash_profile", ".profile", ".zshrc", ".zprofile", "launchagents", "launchdaemons",
  ".ssh", ".gnupg", ".aws", ".azure", ".kube", ".docker", ".npmrc", ".netrc",
  ".git-credentials", ".config", ".password-store", "keychains", "credentials", "auth.json",
  ".codex", ".claude", ".gemini", ".pi", ".env", ".secrets", "login data", "cookies",
]);
const ownNames = new Set([
  product.productId, product.desktopBin, product.bundleId, product.dbFileName, product.lockFile,
  product.vmName, product.wslName, product.productName + ".app", product.productName + "-data",
].map(fold));

export function assertCleanSyntax(raw: string, windows = process.platform === "win32") {
  if (!raw || raw.includes("\0") || (!windows && raw.includes("\\"))) throw new Error("Invalid path");
  let path = raw;
  if (windows) {
    if (/^[\\/]{2}/.test(path)) throw new Error("Network or device path denied");
    path = path.replace(/^[a-z]:[\\/]/i, "");
  }
  for (const part of path.split(/[\\/]/)) {
    if (!part) continue;
    const key = fold(part);
    if (key === ".." || key === "." || /[\\/\u0000-\u001f\u007f\p{Cf}]/u.test(key) ||
      (windows && (/[. ]$|[:*?"<>|~]/.test(key) || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/.test(key))))
      throw new Error("Unsafe path component");
  }
}

/** Return true when a path segment matches the separate legacy product's reserved namespace. */
export function isForeignProductName(part: string): boolean {
  const name = fold(part).trimEnd().replace(/[. ]+$/, "");
  const base = name.replace(/\.(?:app|exe|plist)$/, "");
  return foreignNames.has(name) || foreignNames.has(base) || /^\.?pia[-.]/.test(name) ||
    /^\.?pi-assistant(?:$|[-.])/.test(name) || /^com\.piassistant\./.test(name);
}

/** Reject foreign namespaces lexically, without examining the other product's files. */
export function assertNamesAllowed(raw: string, internal = false) {
  for (const part of raw.split(/[\\/]/)) {
    const name = fold(part).trimEnd().replace(/[. ]+$/, "");
    const base = name.replace(/\.(?:app|exe|plist)$/, "");
    if (foreignNames.has(name) || foreignNames.has(base) || /^\.?pia[-.]/.test(name) ||
        /^\.?pi-assistant(?:$|[-.])/.test(name) || /^com\.piassistant\./.test(name) ||
        /^(?:credentials?|secrets?|application_default_credentials|logins)\.(?:json|ya?ml|toml)$/.test(name) ||
        sensitive.has(name) || /^\.env\.|\.(?:pem|pfx|p12|key)$|^id_(?:rsa|ed25519|ecdsa)/.test(name))
      throw new Error("Protected path");
    if (!internal && (ownNames.has(name) || ownNames.has(base) || name.startsWith(product.dbFileName + "-") ||
        name.startsWith(product.desktopPrefix) || name.startsWith(product.sandboxPrefix)))
      throw new Error("Product path denied");
  }
}

export function below(base: string, target: string) {
  const rel = relative(base, target);
  return !!rel && !isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep);
}
export function entry(path: string): Stats | undefined {
  const st = lstatSync(path, { throwIfNoEntry: false });
  if (st?.isSymbolicLink() || (st?.isFile() && st.nlink !== 1)) throw new Error("Link denied");
  return st;
}

export function verifyChain(path: string) {
  const root = parse(path).root;
  if (!root) throw new Error("Absolute path required");
  let current = root;
  for (const part of path.slice(root.length).split(sep)) {
    if (!part) continue;
    current = resolve(current, part);
    const st = entry(current);
    if (!st) break;
    if (!st.isDirectory() && !(current === path && st.isFile())) throw new Error("Invalid path type");
    if (relative(current, realpathSync.native(current)) !== "") throw new Error("Noncanonical path");
  }
}

export type GuardContext = Readonly<{
  workspace: string; protectedRoots: readonly string[];
  /** Only the fixture harness may supply this boundary. */
  testBase?: string;
}>;
export function guardPath(raw: string, context: GuardContext): string {
  const { workspace, testBase } = context;
  assertCleanSyntax(raw);
  assertCleanSyntax(workspace);
  if (!isAbsolute(workspace) || resolve(workspace) === parse(workspace).root)
    throw new Error("Dedicated absolute workspace required");
  const path = resolve(workspace, raw);
  if (!below(workspace, path)) throw new Error("Outside workspace");
  const system = process.platform === "win32"
    ? /^[a-z]:[\\/](windows|program files(?: \(x86\))?|programdata)([\\/]|$)/i
    : /^\/(system|applications|etc|usr|bin|sbin|boot|dev|proc|sys|private\/etc)(\/|$)/i;
  if (system.test(fold(path))) throw new Error("Protected system location");
  if (testBase && !below(testBase, workspace)) throw new Error("Outside fixture");
  assertNamesAllowed(testBase ? relative(testBase, path) : path);
  for (const root of context.protectedRoots) {
    const parent = fold(resolve(root)), child = fold(path);
    if (parent === child || below(parent, child) || below(child, parent)) throw new Error("Protected root");
  }
  verifyChain(path);
  if (!entry(workspace)?.isDirectory()) throw new Error("Workspace unavailable");
  return path;
}
