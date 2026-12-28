import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import type { DepartmentView, ModelPick } from "@pios/contracts";
import type { ChannelOption } from "../api/catalog.ts";
import { parseMarkdownBlocks, safeHttpUrl } from "../api/markdown-parse.ts";
import { openExternalUrl } from "../api/native-bridge.ts";
import { copyTextWithFallback } from "../api/skill-bundle-helpers.ts";
import { findCreatedDepartmentForTeamPlan, parseTeamPlanBlock } from "../api/team-plan-card.ts";
import type { TeamProvisionDraft } from "../api/team-templates.ts";
import { dedupeVoiceOverMessage, IconSwapSlot } from "./ActionIconButton.tsx";
import { AlertTriangleIcon, CheckMiniIcon, CopyMiniIcon } from "./Icons.tsx";
import { TeamPlanInlineCard } from "./TeamPlanInlineCard.tsx";

const EMPTY_MODEL_PICK: ModelPick = { provider: "", model: "", thinking: null, fast: false };

interface MarkdownTextProps {
  readonly text: string;
  readonly onOpenTeamPlan?: ((draft: TeamProvisionDraft) => void) | undefined;
  readonly teamPlanChannels?: readonly ChannelOption[] | undefined;
  readonly teamPlanFallbackModel?: ModelPick | undefined;
  readonly teamPlanDepartments?: readonly DepartmentView[] | undefined;
  readonly onOpenCreatedDepartment?: ((department: DepartmentView) => void) | undefined;
}

const INLINE_PATTERN = /(`[^`\n]+`|\[[^\]\n]+\]\([^)\n]+\)|\*\*[^*\n]+?\*\*|~~[^~\n]+?~~|\*(?!\s)[^*\n]+?(?<!\s)\*)/;

function renderInline(text: string, depth = 0): ReactNode {
  if (!text || depth > 4) return text;
  const nodes: ReactNode[] = [];
  let rest = text;
  let seq = 0;

  while (rest.length > 0) {
    const match = INLINE_PATTERN.exec(rest);
    if (!match || match.index === undefined) {
      nodes.push(rest);
      break;
    }
    if (match.index > 0) nodes.push(rest.slice(0, match.index));
    const token = match[0];
    const key = `in-${depth}-${seq++}`;

    if (token.startsWith("`") && token.endsWith("`")) {
      nodes.push(<code key={key} className="md-inline-code">{token.slice(1, -1)}</code>);
    } else if (token.startsWith("[")) {
      const linkMatch = /^\[([^\]\n]+)\]\(([^)\n]+)\)$/.exec(token);
      const href = linkMatch ? safeHttpUrl(linkMatch[2]!) : null;
      if (linkMatch && href) {
        nodes.push(
          <a
            key={key}
            className="md-link"
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            onClick={e => {
              e.preventDefault();
              void openExternalUrl(href);
            }}
          >
            {renderInline(linkMatch[1]!, depth + 1)}
          </a>,
        );
      } else {
        nodes.push(token);
      }
    } else if (token.startsWith("**") && token.endsWith("**")) {
      nodes.push(<strong key={key}>{renderInline(token.slice(2, -2), depth + 1)}</strong>);
    } else if (token.startsWith("~~") && token.endsWith("~~")) {
      nodes.push(<del key={key}>{renderInline(token.slice(2, -2), depth + 1)}</del>);
    } else if (token.startsWith("*") && token.endsWith("*")) {
      nodes.push(<em key={key}>{renderInline(token.slice(1, -1), depth + 1)}</em>);
    } else {
      nodes.push(token);
    }
    rest = rest.slice(match.index + token.length);
  }

  return nodes.length === 1 ? nodes[0] : nodes;
}

function CodeFence({ lang, code }: { readonly lang: string; readonly code: string }) {
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  const [liveStatus, setLiveStatus] = useState("");
  const timerRef = useRef<number | null>(null);

  useEffect(() => () => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
  }, []);

  const handleCopy = () => {
    void copyTextWithFallback(code).then(ok => {
      setCopyState(ok ? "copied" : "failed");
      setLiveStatus(dedupeVoiceOverMessage(ok ? "已复制代码" : "复制失败"));
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => {
        setCopyState("idle");
        setLiveStatus("");
        timerRef.current = null;
      }, ok ? 1800 : 2400);
    });
  };

  const label = copyState === "copied" ? "已复制代码" : copyState === "failed" ? "复制失败，请手动选中" : "复制代码";

  return (
    <div className="md-code-block">
      <div className="md-code-head">
        <span className="md-code-lang">{lang || "text"}</span>
        <button
          type="button"
          className={`md-copy-btn${copyState === "copied" ? " is-copied" : copyState === "failed" ? " is-failed" : ""}`}
          aria-label={label}
          title={label}
          onClick={handleCopy}
        >
          <IconSwapSlot
            icon={<CopyMiniIcon />}
            activeIcon={copyState === "failed" ? <AlertTriangleIcon /> : <CheckMiniIcon />}
            active={copyState !== "idle"}
          />
        </button>
        <span className="sr-only" role="status">{liveStatus}</span>
      </div>
      <pre className="md-code-pre scroller"><code>{code}</code></pre>
    </div>
  );
}

function renderLinesWithBreaks(lines: readonly string[]): ReactNode {
  return lines.map((line, idx) => (
    <Fragment key={idx}>
      {idx > 0 && <br />}
      {renderInline(line)}
    </Fragment>
  ));
}

export function MarkdownText({
  text,
  onOpenTeamPlan,
  teamPlanChannels,
  teamPlanFallbackModel,
  teamPlanDepartments,
  onOpenCreatedDepartment,
}: MarkdownTextProps) {
  const blocks = parseMarkdownBlocks(text);
  if (blocks.length === 0) return null;

  return (
    <div className="md-root">
      {blocks.map((block, idx) => {
        const key = `b-${idx}`;
        switch (block.kind) {
          case "heading": {
            const cls = `md-h md-h${block.level}`;
            if (block.level === 1) return <h3 key={key} className={cls}>{renderInline(block.text)}</h3>;
            if (block.level === 2) return <h4 key={key} className={cls}>{renderInline(block.text)}</h4>;
            if (block.level === 3) return <h5 key={key} className={cls}>{renderInline(block.text)}</h5>;
            return <h6 key={key} className={cls}>{renderInline(block.text)}</h6>;
          }
          case "code": {
            if (block.lang.trim().toLowerCase() === "pios-team-plan") {
              const parsedPlan = parseTeamPlanBlock(block.code);
              if (parsedPlan) {
                const existingDepartment = findCreatedDepartmentForTeamPlan(parsedPlan, teamPlanDepartments);
                if (existingDepartment || onOpenTeamPlan) {
                  return (
                    <TeamPlanInlineCard
                      key={key}
                      plan={parsedPlan}
                      channels={teamPlanChannels ?? []}
                      fallbackModel={teamPlanFallbackModel ?? EMPTY_MODEL_PICK}
                      onOpen={onOpenTeamPlan}
                      existingDepartment={existingDepartment}
                      onOpenDepartment={onOpenCreatedDepartment}
                    />
                  );
                }
              }
            }
            return <CodeFence key={key} lang={block.lang} code={block.code} />;
          }
          case "hr":
            return <hr key={key} className="md-hr" />;
          case "quote":
            return <blockquote key={key} className="md-quote">{renderLinesWithBreaks(block.lines)}</blockquote>;
          case "table":
            return (
              <div key={key} className="md-table-wrap scroller" tabIndex={0} role="region" aria-label="表格内容">
                <table className="md-table">
                  <thead>
                    <tr>
                      {block.headers.map((h, ci) => (
                        <th key={ci} scope="col" style={{ textAlign: block.aligns[ci] }}>{renderInline(h)}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {block.rows.map((row, ri) => (
                      <tr key={ri}>
                        {row.map((cell, ci) => (
                          <td key={ci} style={{ textAlign: block.aligns[ci] }}>{renderInline(cell)}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          case "list": {
            const listContent = block.items.map((item, li) => {
              const SubTag = item.childOrdered ? "ol" : "ul";
              return (
                <li key={li}>
                  {renderInline(item.text)}
                  {item.children.length > 0 && (
                    <SubTag className={item.childOrdered ? "md-ol" : "md-ul"}>
                      {item.children.map((sub, si) => <li key={si}>{renderInline(sub)}</li>)}
                    </SubTag>
                  )}
                </li>
              );
            });
            return block.ordered ? (
              <ol
                key={key}
                start={block.start && block.start > 1 ? block.start : undefined}
                className="md-ol"
              >
                {listContent}
              </ol>
            ) : (
              <ul key={key} className="md-ul">{listContent}</ul>
            );
          }
          case "paragraph":
            return <p key={key} className="md-p">{renderLinesWithBreaks(block.lines)}</p>;
        }
      })}
    </div>
  );
}
