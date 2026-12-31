import { createHash } from "node:crypto";
import { PRODUCT_MANIFEST } from "../../contracts/src/index.ts";
import type { ToolDefinition } from "./protocol.ts";

export function canonicalToolsHash(tools: readonly ToolDefinition[]): string {
  const catalog = tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema }))
    .sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  const serialized = JSON.stringify(catalog, (_, value: unknown) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return value;
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, Reflect.get(value, key)]));
  });
  return createHash("sha256").update(serialized).digest("hex");
}

type State = "NEW" | "NEGOTIATED" | "LISTED" | "ACTIVE" | "INVALIDATED" | "DRAINED";
export class BridgeLease {
  private state: State = "NEW";
  private reason?: string;
  private sawInitialize = false;
  private sawInitialized = false;
  private sawToolsList = false;
  private readonly expected: string;
  private readonly waiting = new Set<() => void>();
  constructor(tools: readonly ToolDefinition[]) { this.expected = canonicalToolsHash(tools); }
  snapshot() {
    const { state, reason, sawInitialize, sawInitialized, sawToolsList } = this;
    return { state, reason, sawInitialize, sawInitialized, sawToolsList };
  }
  negotiate() {
    if (this.state !== "NEW") return;
    this.sawInitialize = true;
    this.state = "NEGOTIATED";
  }
  notifyInitialized() {
    if (!this.sawInitialize || this.isInvalidated()) return;
    this.sawInitialized = true;
    this.advance();
  }
  listed(tools: readonly ToolDefinition[]) {
    if (!this.sawInitialize || this.isInvalidated()) return;
    if (canonicalToolsHash(tools) !== this.expected) return this.invalidate("catalog_changed");
    this.sawToolsList = true;
    this.advance();
  }
  private advance() {
    if (this.state === "NEGOTIATED" && this.sawInitialized && this.sawToolsList) {
      this.state = "LISTED";
      this.wake();
    }
  }
  activate() { if (this.isListed()) this.state = "ACTIVE"; }
  invalidate(reason: string) {
    if (this.isInvalidated()) return;
    this.reason = reason;
    this.state = "INVALIDATED";
    this.wake();
  }
  drain() { this.state = "DRAINED"; this.wake(); }
  isListed() { return this.state === "LISTED" || this.state === "ACTIVE"; }
  isInvalidated() { return this.state === "INVALIDATED" || this.state === "DRAINED"; }
  private wake() { for (const done of this.waiting) done(); }
  async waitForListed(timeoutMs: number, signal: AbortSignal): Promise<boolean> {
    if (this.isListed() || this.isInvalidated() || signal.aborted) return this.isListed();
    return new Promise(resolve => {
      const done = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", done);
        this.waiting.delete(done);
        resolve(this.isListed());
      };
      const timer = setTimeout(done, timeoutMs);
      this.waiting.add(done);
      signal.addEventListener("abort", done, { once: true });
    });
  }
}

const p = PRODUCT_MANIFEST.productId;
const prefixes = [`mcp__${p}__`, `mcp_${p}_`, `${p}__`, `${p}:`, `${p}/`];
const missing = /\bunknown[ _-]+(?:mcp[ _-]+)?tool\b|\bno such tool\b|\btool\b[\s\S]{0,120}?(?:not[ _-]found|unavailable|not registered)\b|\bunregistered (?:mcp )?tool\b|未注册|工具不存在|找不到工具/i;
export function detectUnknownToolSignal(value: unknown, allowed: ReadonlySet<string>): boolean {
  if (!allowed.size) return false;
  const text = typeof value === "string" ? value : JSON.stringify(value);
  if (!text || !missing.test(text)) return false;
  const names = new Set([...allowed].map(name => name.replaceAll(".", "__")));
  for (const match of text.matchAll(/[A-Za-z0-9_.-]+(?:[:/][A-Za-z0-9_.-]+)?/g)) {
    const token = match[0].replace(/\.$/, "");
    const prefix = prefixes.find(candidate => token.startsWith(candidate));
    const name = prefix ? token.slice(prefix.length) : token;
    if (names.has(name.replaceAll(".", "__"))) return true;
  }
  return false;
}

const banners = ["unknown tool", "unknown mcp", "no such tool", "unregistered tool", "unregistered mcp",
  "tool not found", "tool unavailable", "tool not registered", "error: unknown", "error: no such", "failed to call",
  `mcp_${p}_`, `mcp__${p}__`, "未注册", "工具不存在", "找不到工具"];
export function possibleToolBanner(text: string): boolean {
  const start = text.trimStart().toLowerCase();
  if (!start) return false;
  if ("tool".startsWith(start)) return false;
  const normalized = start.replace(/^(unknown|tool)[_-]+/, "$1 ");
  return banners.some(marker => marker.startsWith(normalized) || normalized.startsWith(marker));
}
