import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

interface CssMotionViolation {
  readonly file: string;
  readonly line: number;
  readonly context: string;
  readonly property: string;
  readonly snippet: string;
}

interface CssMotionGuardModule {
  readonly FORBIDDEN_LAYOUT_MOTION_PROPS: ReadonlySet<string>;
  readonly scanCssMotionViolations: (cssText: string, file?: string) => readonly CssMotionViolation[];
}

const guardModuleUrl = new URL("../scripts/css-motion-guard.mjs", import.meta.url).href;
const { FORBIDDEN_LAYOUT_MOTION_PROPS, scanCssMotionViolations } =
  (await import(guardModuleUrl)) as CssMotionGuardModule;

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const stylesDir = join(repoRoot, "apps/console/src/styles");

const REQUIRED_BLOCKED_PROPS = [
  "width",
  "height",
  "max-height",
  "min-height",
  "max-width",
  "min-width",
  "top",
  "left",
  "right",
  "bottom",
  "margin",
  "padding",
  "font-size",
] as const;

test("1. blocks every forbidden layout-reflow property and `all` inside transition declarations", () => {
  for (const prop of REQUIRED_BLOCKED_PROPS) {
    assert.equal(FORBIDDEN_LAYOUT_MOTION_PROPS.has(prop), true, `missing forbidden prop: ${prop}`);
    const css = `.box { transition: ${prop} 180ms cubic-bezier(0.22, 1, 0.36, 1); }`;
    const violations = scanCssMotionViolations(css, `test-${prop}.css`);
    assert.equal(violations.length, 1, `expected violation for transition: ${prop}`);
    assert.equal(violations[0]?.property, prop);
    assert.equal(violations[0]?.context, "transition");
    assert.equal(violations[0]?.line, 1);
  }

  const allViolations = scanCssMotionViolations(
    ".card {\n  transition: all var(--dur-fast) var(--ease-apple);\n}",
    "test-all.css",
  );
  assert.equal(allViolations.length, 1);
  assert.equal(allViolations[0]?.property, "all");
  assert.equal(allViolations[0]?.line, 2);

  // Mixed comma list with safe + forbidden property must catch only the forbidden one
  const mixed = scanCssMotionViolations(
    ".panel { transition: opacity 150ms ease, max-height 240ms var(--ease-apple), transform 200ms cubic-bezier(0.22, 1, 0.36, 1); }",
    "test-mixed.css",
  );
  assert.equal(mixed.length, 1);
  assert.equal(mixed[0]?.property, "max-height");
});

test("2. blocks forbidden properties and `all` inside transition-property declarations", () => {
  const css = [
    ".a { transition-property: opacity, width, padding-left; }",
    ".b { transition-property: all !important; }",
  ].join("\n");
  const violations = scanCssMotionViolations(css, "test-prop.css");
  assert.deepEqual(
    violations.map(v => ({ line: v.line, property: v.property, context: v.context })),
    [
      { line: 1, property: "width", context: "transition-property" },
      { line: 1, property: "padding-left", context: "transition-property" },
      { line: 2, property: "all", context: "transition-property" },
    ],
  );
});

test("3. blocks forbidden layout-reflow properties inside @keyframes and prefixed keyframes", () => {
  const css = `
@keyframes bad-expand {
  from {
    max-height: 0;
    margin-top: 0;
    top: -4px;
    opacity: 0;
  }
  to {
    max-height: 300px;
    padding: 12px;
    font-size: 14px;
    opacity: 1;
  }
}

@-webkit-keyframes bad-width {
  0% { width: 0%; left: 0; }
  100% { width: 100%; right: 0; bottom: 0; }
}
`;
  const violations = scanCssMotionViolations(css, "test-kf.css");
  const props = violations.map(v => v.property);
  for (const expected of ["max-height", "margin-top", "top", "padding", "font-size", "width", "left", "right", "bottom"]) {
    assert.ok(props.includes(expected), `expected @keyframes violation for ${expected}, got ${props.join(", ")}`);
  }
  assert.ok(violations.every(v => v.context.startsWith("@keyframes ")));
  assert.equal(violations.find(v => v.property === "max-height")?.line, 4);
  assert.equal(violations.find(v => v.property === "font-size")?.line, 12);
});

test("4. allows GPU-safe and paint-only properties and ignores commented-out declarations", () => {
  const safeCss = `
/* transition: width 200ms ease, all 120ms;
   @keyframes ignored { from { height: 0; } to { height: 100px; } } */
.apple-btn {
  transition:
    opacity var(--dur-fast) var(--ease-apple),
    transform var(--dur-instant) cubic-bezier(0.22, 1, 0.36, 1),
    color 140ms ease,
    background-color 140ms ease,
    background 140ms ease,
    border-color 140ms ease,
    box-shadow 180ms ease;
}
.apple-panel {
  transition-property: opacity, transform, color, background-color, border-color, box-shadow;
}
@keyframes apple-reveal {
  from { opacity: 0; transform: translateY(-4px) scale(0.98); }
  to { opacity: 1; transform: translateY(0) scale(1); }
}
@keyframes apple-spin {
  to { transform: rotate(360deg); }
}
`;
  const violations = scanCssMotionViolations(safeCss, "safe.css");
  assert.deepEqual(violations, []);
});

test("5. every real CSS stylesheet under apps/console/src/styles passes the zero-reflow guard", () => {
  const cssFiles = readdirSync(stylesDir).filter(f => f.endsWith(".css")).sort();
  assert.ok(cssFiles.length > 0, "expected console stylesheets");
  for (const file of cssFiles) {
    const content = readFileSync(join(stylesDir, file), "utf8");
    const violations = scanCssMotionViolations(content, file);
    assert.deepEqual(violations, [], `unexpected layout-reflow motion in ${file}`);
  }
});
