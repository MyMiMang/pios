import data from "./product.json" with { type: "json" };
import ports from "./hard-guard/ports.json" with { type: "json" };

export const PRODUCT_MANIFEST = Object.freeze({ ...data, forbiddenLegacyPorts: Object.freeze([...ports]) });
export type ProductManifest = typeof PRODUCT_MANIFEST;

export function assertProductManifest(value: unknown): asserts value is ProductManifest {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid manifest");
  const fields = value as Record<string, unknown>;
  for (const [name, expected] of Object.entries(PRODUCT_MANIFEST)) {
    if (!Object.hasOwn(fields, name) || JSON.stringify(fields[name]) !== JSON.stringify(expected))
      throw new Error(`Invalid product field: ${name}`);
  }
  if (Object.keys(fields).length !== Object.keys(PRODUCT_MANIFEST).length) throw new Error("Unknown product fields");
}

export function validPort(port: number): boolean {
  return Number.isInteger(port) && port > 0 && port <= 65535 && !PRODUCT_MANIFEST.forbiddenLegacyPorts.includes(port);
}
