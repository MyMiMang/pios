import type { ArtifactId, ArtifactSummary, ImportedFileSummary, SegmentSummary } from "@pios/contracts";
import { formatFileSize } from "../api/tools-admin-format.ts";
import type { ChatItem, FileDetail } from "../api/types.ts";
import { selectVisibleSidebarTopics } from "./ChatTopicPicker.tsx";

export interface SidebarSearchHits {
  readonly matchedTopics: readonly SegmentSummary[];
  readonly currentChatHits: number;
  readonly matchedArtifacts: readonly ArtifactSummary[];
  readonly matchedImports: readonly ImportedFileSummary[];
}

export function computeSidebarSearchHits(params: {
  readonly queryText: string;
  readonly segments: readonly SegmentSummary[];
  readonly chat: readonly ChatItem[];
  readonly artifacts: readonly ArtifactSummary[];
  readonly importedFiles: readonly ImportedFileSummary[];
  readonly fileDetails: Readonly<Record<string, FileDetail>>;
}): SidebarSearchHits {
  const q = params.queryText.trim().toLowerCase();
  if (!q) {
    return { matchedTopics: [], currentChatHits: 0, matchedArtifacts: [], matchedImports: [] };
  }
  const matchedTopics = selectVisibleSidebarTopics(params.segments, q).visible;
  const currentChatHits = params.chat.filter(
    item => item.role !== "divider" && item.text.toLowerCase().includes(q),
  ).length;
  const matchedArtifacts = params.artifacts.filter(art => {
    if (art.title.toLowerCase().includes(q)) return true;
    const proj = params.fileDetails[art.id]?.projectTitle;
    return Boolean(proj && proj.toLowerCase().includes(q));
  });
  const matchedImports = params.importedFiles.filter(imp => imp.name.toLowerCase().includes(q));
  return { matchedTopics, currentChatHits, matchedArtifacts, matchedImports };
}

interface OrcaSidebarSearchResultsProps {
  readonly queryText: string;
  readonly hits: SidebarSearchHits;
  readonly matchedDeptCount: number;
  readonly activeSegmentTitle: string | null;
  readonly onSelectMain: () => void;
  readonly onOpenFiles: () => void;
  readonly onOpenArtifactSplit?: ((artifactId: ArtifactId) => void) | undefined;
  readonly onOpenImportSplit?: ((importId: string) => void) | undefined;
}

export function OrcaSidebarSearchResults({
  queryText,
  hits,
  matchedDeptCount,
  activeSegmentTitle,
  onSelectMain,
  onOpenFiles,
  onOpenArtifactSplit,
  onOpenImportSplit,
}: OrcaSidebarSearchResultsProps) {
  if (!queryText.trim()) return null;

  const { matchedTopics, currentChatHits, matchedArtifacts, matchedImports } = hits;
  const totalHits = matchedTopics.length + currentChatHits + matchedDeptCount
    + matchedArtifacts.length + matchedImports.length;

  if (totalHits === 0) {
    return (
      <div className="orca-side-search-empty" data-sidebar-search-empty="true">
        没有找到匹配的话题、成员或文件
      </div>
    );
  }

  return (
    <div className="orca-side-search-results" data-sidebar-search-results="true">
      {currentChatHits > 0 && (
        <div className="orca-side-search-group" data-sidebar-search-group="chat">
          <div className="orca-side-search-group-title">当前对话命中</div>
          <button
            type="button"
            className="orca-side-row"
            data-sidebar-search-chat-hit="true"
            onClick={onSelectMain}
          >
            <span className="orca-side-row-text">
              <span className="orca-side-row-title">{activeSegmentTitle || "当前话题"}</span>
              <span className="orca-side-row-sub">命中 {currentChatHits} 条已加载消息</span>
            </span>
          </button>
        </div>
      )}

      {matchedArtifacts.length > 0 && (
        <div className="orca-side-search-group" data-sidebar-search-group="artifacts">
          <div className="orca-side-search-group-title">成品文件（{matchedArtifacts.length}）</div>
          {matchedArtifacts.slice(0, 8).map(art => (
            <button
              key={art.id}
              type="button"
              className="orca-side-row"
              data-sidebar-search-artifact={art.id}
              onClick={() => (onOpenArtifactSplit ? onOpenArtifactSplit(art.id) : onOpenFiles())}
            >
              <span className="orca-side-row-text">
                <span className="orca-side-row-title">{art.title}</span>
                <span className="orca-side-row-sub">第 {art.version} 版 · {formatFileSize(art.sizeBytes)}</span>
              </span>
            </button>
          ))}
        </div>
      )}

      {matchedImports.length > 0 && (
        <div className="orca-side-search-group" data-sidebar-search-group="imports">
          <div className="orca-side-search-group-title">参考文件（{matchedImports.length}）</div>
          {matchedImports.slice(0, 8).map(imp => (
            <button
              key={imp.id}
              type="button"
              className="orca-side-row"
              data-sidebar-search-import={imp.id}
              onClick={() => (onOpenImportSplit ? onOpenImportSplit(imp.id) : onOpenFiles())}
            >
              <span className="orca-side-row-text">
                <span className="orca-side-row-title">{imp.name}</span>
                <span className="orca-side-row-sub">{formatFileSize(imp.sizeBytes)}</span>
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
