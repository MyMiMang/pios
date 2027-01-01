import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
export const root = fileURLToPath(new URL("../", import.meta.url));
const outputs = new Set([
  ".git", ".local", "apps/console/dist", "apps/desktop/src-tauri/target",
  "apps/desktop/src-tauri/gen/schemas", "apps/desktop/src-tauri/runtime/console-dist",
]);
const runtime = "apps/desktop/src-tauri/runtime/";
export function* files(relative = "") {
  for (const item of readdirSync(join(root, relative), { withFileTypes: true })) {
    const name = relative + item.name;
    if (item.name === "node_modules") continue;
    if (item.isSymbolicLink()) throw Error("Link in source tree: " + name);
    if (outputs.has(name)) continue;
    if (item.isDirectory()) { yield* files(name + "/"); continue; }
    if (/^apps\/desktop\/src-tauri\/icons\/icon\.(png|ico|icns)$/.test(name)) continue;
    if (!item.isFile()) throw Error("Special file in source: " + name);
    if (name.startsWith(runtime) && /^(node(?:\.exe)?|libnode\.\d+\.dylib)$/.test(name.slice(runtime.length))) continue;
    const source = name.startsWith(runtime) ? name.slice(runtime.length) : name;
    if (source !== name && source !== "README.md" && source !== "package.json" && source !== "release-manifest.json") {
      if (!/^(packages\/(platform|contracts|company|runtime|tools|learning|pi-adapter)\/src\/|packages\/platform\/assets\/[\w.-]+$|apps\/desktop\/[\w-]+\.ts$)/.test(source) ||
          read(name) !== read(source)) throw Error("Unexpected or stale runtime source: " + name);
      continue;
    }
    yield { name, text: read(name) };
  }
}
export const read = name => readFileSync(join(root, name), "utf8");
export const json = name => JSON.parse(read(name));
