import { registerHooks } from "node:module";
import { json } from "./files.mjs";

// The isolated gate may live below a different checkout's installed workspace links.
// Resolve only our six private package entries to this test tree; never redirect a third-party import.
const entries = new Map();
for (const name of ["company", "contracts", "platform", "runtime", "tools", "learning", "pi-adapter"]) {
  const folder = "packages/" + name + "/";
  const pkg = json(folder + "package.json");
  if (!pkg.private || pkg.name !== "@pios/" + name || pkg.exports !== "./src/index.ts")
    throw Error("Invalid workspace contract: " + name);
  entries.set(pkg.name, new URL("../" + folder + pkg.exports, import.meta.url).href);
}
registerHooks({
  resolve(specifier, context, nextResolve) {
    const local = entries.get(specifier);
    return nextResolve(local ?? specifier, context);
  },
});
