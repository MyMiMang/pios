import { createContext, useContext, useEffect, useMemo, type ReactNode } from "react";
import type {
  ImportBatchNormalizeReply, ImportedFileChunk, ImportedFileRef, ImportedFileSummary, TextPreview,
} from "@pios/contracts";
import type { StageMediaOpenRequest } from "../api/stage-tabs.ts";

export type { StageMediaOpenRequest };

export interface ChatMediaTransport {
  readonly readImportChunk?: (
    id: string,
    offsetBytes?: number,
    maxBytes?: number,
  ) => Promise<ImportedFileChunk | null>;
  readonly readImport?: (id: string) => Promise<(ImportedFileSummary & TextPreview) | null>;
}

export interface ChatMediaContextValue {
  readonly mediaTransport: ChatMediaTransport | null;
  readonly normalizeImportBatch?: (
    items: readonly ImportedFileRef[],
  ) => Promise<ImportBatchNormalizeReply | null>;
  readonly onPreviewImport?: (id: string) => void;
  readonly onOpenMediaInStage?: (req: StageMediaOpenRequest) => void;
}

const DEFAULT_MEDIA_CONTEXT: ChatMediaContextValue = { mediaTransport: null };

export const ChatMediaContext = createContext<ChatMediaContextValue>(DEFAULT_MEDIA_CONTEXT);

export function useChatMedia(): ChatMediaContextValue {
  return useContext(ChatMediaContext);
}

interface ChatMediaProviderProps {
  readonly isDemo: boolean;
  readonly cacheScopeKey?: string | undefined;
  readonly readImportChunk?: ChatMediaTransport["readImportChunk"] | undefined;
  readonly readImport?: ChatMediaTransport["readImport"] | undefined;
  readonly normalizeImportBatch?: ChatMediaContextValue["normalizeImportBatch"] | undefined;
  readonly onPreviewImport?: ChatMediaContextValue["onPreviewImport"] | undefined;
  readonly onOpenMediaInStage?: ChatMediaContextValue["onOpenMediaInStage"] | undefined;
  readonly children: ReactNode;
}

export function ChatMediaProvider({
  isDemo,
  cacheScopeKey,
  readImportChunk,
  readImport,
  normalizeImportBatch,
  onPreviewImport,
  onOpenMediaInStage,
  children,
}: ChatMediaProviderProps) {
  const mediaTransport = useMemo<ChatMediaTransport | null>(() => {
    if (!readImportChunk && !readImport) return null;
    return {
      ...(readImportChunk ? { readImportChunk } : {}),
      ...(readImport ? { readImport } : {}),
    };
  }, [readImportChunk, readImport]);

  useEffect(() => () => {
    void import("../api/attachment-media.ts")
      .then(mod => mod.clearImportedMediaCache())
      .catch(() => {});
  }, [isDemo, cacheScopeKey]);

  const value = useMemo<ChatMediaContextValue>(() => ({
    mediaTransport,
    ...(normalizeImportBatch ? { normalizeImportBatch } : {}),
    ...(onPreviewImport ? { onPreviewImport } : {}),
    ...(onOpenMediaInStage ? { onOpenMediaInStage } : {}),
  }), [mediaTransport, normalizeImportBatch, onPreviewImport, onOpenMediaInStage]);

  return (
    <ChatMediaContext.Provider value={value}>
      {children}
    </ChatMediaContext.Provider>
  );
}
