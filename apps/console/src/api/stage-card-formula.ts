import type { StageCard, StageComparisonCell } from "@pios/contracts";

export type InteractiveControlValues = Readonly<Record<string, boolean | string | number | readonly string[]>>;

export interface ComputedInteractiveOutput {
  readonly id: string;
  readonly label: string;
  readonly formatted: string;
}

const RESERVED_IDENT = new Set(["__proto__", "prototype", "constructor"]);
const ALLOWED_FUNCS = new Set(["min", "max", "round", "floor", "ceil", "abs"]);
const NUMBER_RE = /^(?:\d+(?:\.\d*)?|\.\d+)$/;
const IDENT_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

export function evaluateStageFormula(formula: string, vars: Readonly<Record<string, number>>): number | null {
  if (typeof formula !== "string" || formula.length === 0 || formula.length > 240 || formula.includes("\0")) return null;
  const tokens = formula.match(/(?:\d+(?:\.\d*)?|\.\d+)|[a-zA-Z_][a-zA-Z0-9_]*|[^\s]/g);
  if (!tokens || tokens.length === 0) return null;
  let pos = 0;
  let failed = false;

  const peek = () => tokens[pos];
  const accept = (tok: string) => (peek() === tok ? (++pos, true) : false);

  function parsePrimary(): number {
    if (failed) return 0;
    if (accept("(")) {
      const val = parseAddSub();
      if (!accept(")")) failed = true;
      return val;
    }
    const tok = tokens![pos++];
    if (!tok) { failed = true; return 0; }
    if (NUMBER_RE.test(tok)) {
      const n = Number(tok);
      if (!Number.isFinite(n)) failed = true;
      return n;
    }
    if (!IDENT_RE.test(tok) || RESERVED_IDENT.has(tok)) { failed = true; return 0; }
    if (accept("(")) {
      if (!ALLOWED_FUNCS.has(tok)) { failed = true; return 0; }
      const args = [parseAddSub()];
      while (accept(",")) {
        if (tok !== "min" && tok !== "max") { failed = true; return 0; }
        args.push(parseAddSub());
      }
      if (!accept(")") || failed) { failed = true; return 0; }
      if (tok === "min") return Math.min(...args);
      if (tok === "max") return Math.max(...args);
      const x = args[0]!;
      if (tok === "round") return Math.round(x);
      if (tok === "floor") return Math.floor(x);
      if (tok === "ceil") return Math.ceil(x);
      return Math.abs(x);
    }
    if (!Object.prototype.hasOwnProperty.call(vars, tok)) { failed = true; return 0; }
    const v = vars[tok];
    if (typeof v !== "number" || !Number.isFinite(v)) { failed = true; return 0; }
    return v;
  }

  function parseUnary(): number {
    if (accept("+")) return parseUnary();
    if (accept("-")) return -parseUnary();
    return parsePrimary();
  }

  function parseMulDiv(): number {
    let left = parseUnary();
    while (!failed) {
      if (accept("*")) left *= parseUnary();
      else if (accept("/")) {
        const right = parseUnary();
        if (right === 0) { failed = true; return 0; }
        left /= right;
      } else if (accept("%")) {
        const right = parseUnary();
        if (right === 0) { failed = true; return 0; }
        left %= right;
      } else break;
    }
    return left;
  }

  function parseAddSub(): number {
    let left = parseMulDiv();
    while (!failed) {
      if (accept("+")) left += parseMulDiv();
      else if (accept("-")) left -= parseMulDiv();
      else break;
    }
    return left;
  }

  const out = parseAddSub();
  if (failed || pos !== tokens.length || !Number.isFinite(out)) return null;
  return Object.is(out, -0) ? 0 : out;
}

function escapeMdCell(text: string): string {
  return text.replaceAll("|", "\\|").replace(/\r?\n/g, " ").trim();
}

function cellToText(cell: StageComparisonCell | string | undefined): string {
  if (!cell) return "—";
  if (typeof cell === "string") return cell || "—";
  return cell.note ? `${cell.text}（${cell.note}）` : (cell.text || "—");
}

export function comparisonToMarkdown(card: Extract<StageCard, { kind: "comparison" }>): string {
  const { columns, rows, recommendedColumn, verdict } = card.spec;
  const header = ["对比项", ...columns.map(c => (c.key === recommendedColumn ? `${c.label}（推荐）` : c.label))];
  const align = [":---", ...columns.map(c => (c.align === "right" ? "---:" : c.align === "center" ? ":---:" : ":---"))];
  const lines = [
    `| ${header.map(escapeMdCell).join(" | ")} |`,
    `| ${align.join(" | ")} |`,
    ...rows.map(r => {
      const label = r.group ? `${r.group} · ${r.label}` : r.label;
      const vals = columns.map(c => escapeMdCell(cellToText(r.cells[c.key])));
      return `| ${escapeMdCell(label)} | ${vals.join(" | ")} |`;
    }),
  ];
  if (verdict) lines.push("", `> 结论：${verdict}`);
  return lines.join("\n");
}

export function formatInteractiveSubmission(
  card: Extract<StageCard, { kind: "interactive" }>,
  values: InteractiveControlValues,
  outputs: readonly ComputedInteractiveOutput[],
): string {
  const parts: string[] = [`我已调整「${card.title}」的参数配置：`];
  for (const ctrl of card.spec.controls) {
    const raw = values[ctrl.id];
    if (ctrl.kind === "toggle") {
      parts.push(`- ${ctrl.label}：${raw ? "开启" : "关闭"}`);
    } else if (ctrl.kind === "segment") {
      const matched = ctrl.options.find(o => o.value === raw);
      parts.push(`- ${ctrl.label}：${matched?.label ?? String(raw ?? "")}`);
    } else if (ctrl.kind === "slider" || ctrl.kind === "number") {
      const unit = ctrl.unit ? ` ${ctrl.unit}` : "";
      parts.push(`- ${ctrl.label}：${String(raw ?? ctrl.defaultValue)}${unit}`);
    } else {
      const checked = new Set(Array.isArray(raw) ? raw : []);
      const labels = ctrl.items.filter(item => checked.has(item.id)).map(item => item.label);
      const summary = labels.length > 0 ? `${labels.length}/${ctrl.items.length}（${labels.join("、")}）` : `0/${ctrl.items.length}`;
      parts.push(`- ${ctrl.label}：${summary}`);
    }
  }
  if (outputs.length > 0) {
    parts.push("当前实时测算：" + outputs.map(o => `${o.label} ${o.formatted}`).join("；"));
  }
  return parts.join("\n");
}

const DEMO_SANDBOX_TOKENS = `:root{color-scheme:dark;--font-sans:-apple-system,BlinkMacSystemFont,"SF Pro Text","PingFang SC",system-ui,sans-serif;--font-mono:ui-monospace,Menlo,monospace;--bg-canvas:#111113;--bg-surface:#1C1C20;--bg-soft:#232328;--bg-hover:rgba(255,255,255,.055);--bg-active:rgba(255,255,255,.095);--border-hairline:rgba(255,255,255,.07);--border-default:rgba(255,255,255,.115);--border-strong:rgba(255,255,255,.19);--text-primary:#ECECEF;--text-secondary:#8E8E93;--text-tertiary:#5E5E66;--accent:#E5A030;--accent-soft:rgba(229,160,48,.12);--ok:#2DD481;--ok-soft:rgba(45,212,129,.11);--warn:#E5A030;--danger:#E5534B;--send-bg:#F2F2F5;--send-fg:#111113;--r-sm:7px;--r-md:10px;--r-pill:999px}:root[data-theme="light"]{color-scheme:light;--bg-canvas:#FBFBF9;--bg-surface:#FFFFFF;--bg-soft:#EFEFEB;--bg-hover:rgba(0,0,0,.045);--bg-active:rgba(0,0,0,.08);--border-hairline:rgba(0,0,0,.08);--border-default:rgba(0,0,0,.13);--border-strong:rgba(0,0,0,.21);--text-primary:#18181B;--text-secondary:#5F5F68;--text-tertiary:#8F8F98;--accent:#B47008;--accent-soft:rgba(217,138,18,.11);--ok:#138A52;--ok-soft:rgba(20,152,90,.10);--warn:#B47008;--danger:#C93A34;--send-bg:#18181B;--send-fg:#FBFBF9}*,*::before,*::after{box-sizing:border-box}html,body{margin:0;padding:0;background:var(--bg-canvas);color:var(--text-primary);font:13.5px/1.55 var(--font-sans)}body,#pios-stage-root{display:flow-root;min-width:0}button,input,textarea{font:inherit;color:inherit}`;

const DEMO_BOOTSTRAP = String.raw`function(p){"use strict";var r=document.getElementById("pios-stage-root"),o=window.parent,l=0,t;window.addEventListener("message",function(e){if(e.source===o&&e.data&&e.data.type==="pios:stage:theme"&&(e.data.theme==="dark"||e.data.theme==="light"))document.documentElement.dataset.theme=e.data.theme});Object.defineProperty(window,"piosStage",{value:Object.freeze({sendToChat:function(text,label){if(typeof text!=="string"||!text.trim())return false;o.postMessage({type:"pios:stage:action",cardId:p.cardId,label:typeof label==="string"&&label.trim()?label.trim():"发送到聊天",text:text.trim().slice(0,2000)},"*");return true}})});function q(){if(t)return;t=setTimeout(function(){t=0;var h=Math.min(1800,Math.max(240,Math.ceil(Math.max(document.body.scrollHeight,document.body.getBoundingClientRect().height))));if(h!==l){l=h;o.postMessage({type:"pios:stage:height",cardId:p.cardId,height:h},"*")}},60)}if(typeof ResizeObserver==="function"){var ro=new ResizeObserver(q);ro.observe(r);ro.observe(document.body)}var tpl=document.createElement("template");tpl.innerHTML=p.html;r.append(tpl.content);if(p.js){var s=document.createElement("script");s.textContent='"use strict";try{\n'+p.js+'\n}catch{}';document.body.append(s)}q()}`;

export function buildDemoPrototypeDoc(card: Extract<StageCard, { kind: "prototype" }>, theme: "dark" | "light"): string {
  const payload = JSON.stringify({ cardId: card.id, html: card.spec.html, js: card.spec.js ?? "" }).replaceAll("<", "\\u003c");
  const css = (card.spec.css ?? "").replace(/<\/style/gi, tag => "<\\" + tag.slice(1));
  return `<!doctype html><html lang="zh-CN" data-theme="${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>演示原型</title><style>${DEMO_SANDBOX_TOKENS}</style><style>${css}</style></head><body><div id="pios-stage-root"></div><script>(${DEMO_BOOTSTRAP})(${payload});</script></body></html>`;
}
