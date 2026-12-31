import { useEffect, useMemo, useState, type Dispatch, type RefObject, type SetStateAction } from "react";
import type { ArtifactId, ArtifactSummary, DepartmentView, ImportedFileSummary } from "@pios/contracts";
import { hasNativeShell, pickNativeDirectory } from "../api/native-bridge.ts";
import {
  applyMentionSelection, buildMentionCandidates, detectMentionQuery, filterMentionCandidates,
  type MentionCandidate,
} from "../components/ChatMentionMenu.tsx";

export function useComposerMentions(params: {
  readonly text: string;
  readonly caretPos: number;
  readonly slashActive: boolean;
  readonly importedFiles: readonly ImportedFileSummary[];
  readonly artifacts: readonly ArtifactSummary[];
  readonly departments: readonly DepartmentView[];
  readonly inputRef: RefObject<HTMLTextAreaElement | null>;
  readonly setText: Dispatch<SetStateAction<string>>;
  readonly setCaretPos: Dispatch<SetStateAction<number>>;
  readonly setSelectedImportIds: Dispatch<SetStateAction<readonly string[]>>;
  readonly setSelectedArtifactIds: Dispatch<SetStateAction<readonly ArtifactId[]>>;
  readonly onShowToast: (msg: string) => void;
}) {
  const [dismissed, setDismissed] = useState(false);
  const [activeIdx, setActiveIdx] = useState(0);

  const allItems = useMemo(
    () => buildMentionCandidates({
      importedFiles: params.importedFiles,
      artifacts: params.artifacts,
      departments: params.departments,
    }),
    [params.importedFiles, params.artifacts, params.departments],
  );
  const range = useMemo(
    () => (params.slashActive || dismissed ? null : detectMentionQuery(params.text, params.caretPos)),
    [params.slashActive, dismissed, params.text, params.caretPos],
  );
  const items = useMemo(
    () => (range ? filterMentionCandidates(allItems, range.query) : []),
    [allItems, range],
  );
  const safeIdx = items.length > 0 ? Math.min(activeIdx, items.length - 1) : 0;

  useEffect(() => { setActiveIdx(0); }, [range?.query]);

  const applyInsert = (target: { readonly start: number; readonly end: number }, insertText: string) => {
    const { nextText, nextCaret } = applyMentionSelection(params.text, target, insertText);
    params.setText(nextText);
    params.setCaretPos(nextCaret);
    setDismissed(true);
    requestAnimationFrame(() => {
      const el = params.inputRef.current;
      if (el) { el.focus(); el.setSelectionRange(nextCaret, nextCaret); }
    });
  };

  const selectItem = (item: MentionCandidate) => {
    if (!range) return;
    const activeRange = range;
    if (item.kind === "folder") {
      setDismissed(true);
      if (!hasNativeShell()) {
        params.onShowToast("网页或演示模式暂不支持系统选目录，请直接输入路径或在桌面应用中使用");
        return;
      }
      void pickNativeDirectory().then(dir => { if (dir) applyInsert(activeRange, `${dir} `); });
      return;
    }
    if (item.importId) {
      const id = item.importId;
      params.setSelectedImportIds(prev => (prev.includes(id) ? prev : [...prev, id]));
    }
    if (item.artifactId) {
      const id = item.artifactId;
      params.setSelectedArtifactIds(prev => (prev.includes(id) ? prev : [...prev, id]));
    }
    applyInsert(activeRange, item.insertText);
  };

  const handleKeyDown = (key: string): boolean => {
    if (!range || items.length === 0) return false;
    if (key === "ArrowDown") { setActiveIdx(i => (i + 1) % items.length); return true; }
    if (key === "ArrowUp") { setActiveIdx(i => (i - 1 + items.length) % items.length); return true; }
    if (key === "Enter" || key === "Tab") {
      const picked = items[safeIdx];
      if (picked) selectItem(picked);
      return true;
    }
    if (key === "Escape") { setDismissed(true); return true; }
    return false;
  };

  return {
    range,
    items,
    safeIdx,
    setActiveIdx,
    dismiss: () => setDismissed(true),
    reopen: () => setDismissed(false),
    selectItem,
    handleKeyDown,
  };
}
