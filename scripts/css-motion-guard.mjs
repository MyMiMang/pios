/**
 * Zero-reflow CSS motion guard shared by scripts/check-static.mjs and negative tests.
 * Blocks layout-thrashing properties inside transition / transition-property / @keyframes.
 */

export const FORBIDDEN_LAYOUT_MOTION_PROPS = new Set([
  "width",
  "height",
  "max-height",
  "min-height",
  "max-width",
  "min-width",
  "inline-size",
  "block-size",
  "max-inline-size",
  "min-inline-size",
  "max-block-size",
  "min-block-size",
  "top",
  "left",
  "right",
  "bottom",
  "inset",
  "inset-inline",
  "inset-inline-start",
  "inset-inline-end",
  "inset-block",
  "inset-block-start",
  "inset-block-end",
  "margin",
  "margin-top",
  "margin-right",
  "margin-bottom",
  "margin-left",
  "margin-inline",
  "margin-inline-start",
  "margin-inline-end",
  "margin-block",
  "margin-block-start",
  "margin-block-end",
  "padding",
  "padding-top",
  "padding-right",
  "padding-bottom",
  "padding-left",
  "padding-inline",
  "padding-inline-start",
  "padding-inline-end",
  "padding-block",
  "padding-block-start",
  "padding-block-end",
  "font-size",
  "border-width",
]);

const TRANSITION_KEYWORDS = new Set([
  "none",
  "ease",
  "ease-in",
  "ease-out",
  "ease-in-out",
  "linear",
  "step-start",
  "step-end",
  "normal",
  "allow-discrete",
  "inherit",
  "initial",
  "unset",
  "revert",
  "revert-layer",
]);

function stripCssCommentsPreserveLines(cssText) {
  return cssText.replace(/\/\*[\s\S]*?\*\//g, match => match.replace(/[^\n]/g, " "));
}

function lineNumberAt(text, index) {
  let line = 1;
  for (let i = 0; i < index; i += 1) {
    if (text.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

function splitTopLevelCommas(value) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i];
    if (ch === "(") depth += 1;
    else if (ch === ")" && depth > 0) depth -= 1;
    else if (ch === "," && depth === 0) {
      parts.push(value.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(value.slice(start));
  return parts;
}

function tokenizeTopLevelSpaces(segment) {
  const tokens = [];
  let depth = 0;
  let current = "";
  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i];
    if (ch === "(") {
      depth += 1;
      current += ch;
    } else if (ch === ")") {
      if (depth > 0) depth -= 1;
      current += ch;
    } else if (/\s/.test(ch) && depth === 0) {
      if (current) {
        tokens.push(current);
        current = "";
      }
    } else {
      current += ch;
    }
  }
  if (current) tokens.push(current);
  return tokens;
}

function isTimingOrDurationToken(token) {
  if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:ms|s)$/i.test(token)) return true;
  if (/^(?:cubic-bezier|steps|linear|var)\(/i.test(token)) return true;
  if (token === "!important") return true;
  return false;
}

function extractTransitionProperty(segment) {
  const tokens = tokenizeTopLevelSpaces(segment.trim());
  for (const raw of tokens) {
    const token = raw.toLowerCase();
    if (!token || isTimingOrDurationToken(token)) continue;
    if (TRANSITION_KEYWORDS.has(token)) continue;
    if (token.startsWith("--")) continue;
    if (/^[a-z-]+$/.test(token)) return token;
  }
  return null;
}

function findMatchingBrace(text, openBraceIndex) {
  let depth = 0;
  for (let i = openBraceIndex; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

export function scanCssMotionViolations(cssText, file = "<inline>") {
  const clean = stripCssCommentsPreserveLines(cssText);
  const violations = [];

  // 1. Scan transition & transition-property declarations
  const declRe = /(?:^|[{;])\s*(transition|transition-property)\s*:\s*([^;{}]+)(?=[;}]|$)/gim;
  let match;
  while ((match = declRe.exec(clean)) !== null) {
    const propName = match[1].toLowerCase();
    const rawValue = match[2];
    const line = lineNumberAt(clean, match.index + match[0].indexOf(match[1]));
    for (const seg of splitTopLevelCommas(rawValue)) {
      const targetProp = propName === "transition-property"
        ? seg.replace(/!important/gi, "").trim().toLowerCase()
        : extractTransitionProperty(seg);
      if (!targetProp) continue;
      if (targetProp === "all" || FORBIDDEN_LAYOUT_MOTION_PROPS.has(targetProp)) {
        violations.push({
          file,
          line,
          context: propName,
          property: targetProp,
          snippet: `${propName}: ${rawValue.trim().replace(/\s+/g, " ")}`,
        });
      }
    }
  }

  // 2. Scan @keyframes blocks
  const kfRe = /@(?:-[a-z]+-)?keyframes\s+([^\s{]+)\s*\{/gi;
  while ((match = kfRe.exec(clean)) !== null) {
    const kfName = match[1];
    const openIdx = match.index + match[0].length - 1;
    const closeIdx = findMatchingBrace(clean, openIdx);
    if (closeIdx < 0) continue;
    const body = clean.slice(openIdx + 1, closeIdx);
    const bodyOffset = openIdx + 1;

    // Inside @keyframes, each step has a `{ prop: val; ... }` block
    let i = 0;
    while (i < body.length) {
      const stepOpen = body.indexOf("{", i);
      if (stepOpen < 0) break;
      const stepClose = findMatchingBrace(body, stepOpen);
      if (stepClose < 0) break;
      const stepDecls = body.slice(stepOpen + 1, stepClose);
      const stepOffset = bodyOffset + stepOpen + 1;
      const propRe = /(?:^|;)\s*([a-z-]+)\s*:/gi;
      let pm;
      while ((pm = propRe.exec(stepDecls)) !== null) {
        const animatedProp = pm[1].toLowerCase();
        if (animatedProp.startsWith("--")) continue;
        if (FORBIDDEN_LAYOUT_MOTION_PROPS.has(animatedProp)) {
          const line = lineNumberAt(clean, stepOffset + pm.index + pm[0].indexOf(pm[1]));
          violations.push({
            file,
            line,
            context: `@keyframes ${kfName}`,
            property: animatedProp,
            snippet: `@keyframes ${kfName} { ${animatedProp}: ... }`,
          });
        }
      }
      i = stepClose + 1;
    }
  }

  return violations;
}
