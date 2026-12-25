import { useCallback, useEffect, useRef, useState } from "react";
import type { SegmentId, StageCard, StageCardFrame, StageCardSandboxView } from "@pios/contracts";
import type { ConsoleTransport } from "../api/types.ts";

const SANDBOX_REFRESH_BUFFER_MS = 30_000;

export interface StageCardPushEvent {
  readonly card: StageCard;
  readonly seq: number;
}

export interface StageCardsState {
  readonly cards: readonly StageCard[];
  readonly hydrated: boolean;
  readonly lastPushed: StageCardPushEvent | null;
  readonly refreshCards: () => Promise<readonly StageCard[]>;
  readonly handleStageCardFrame: (frame: StageCardFrame) => void;
  readonly removeCard: (cardId: string) => Promise<boolean>;
  readonly loadSandboxUrl: (cardId: string, theme: "dark" | "light", forceRefresh?: boolean) => Promise<StageCardSandboxView | null>;
}

export function useStageCards(
  transport: ConsoleTransport | null,
  initialized: boolean,
  segmentId: SegmentId | null,
): StageCardsState {
  const [cards, setCards] = useState<readonly StageCard[]>([]);
  const [hydrated, setHydrated] = useState(false);
  const [lastPushed, setLastPushed] = useState<StageCardPushEvent | null>(null);
  const cardsRef = useRef<readonly StageCard[]>([]);
  cardsRef.current = cards;
  const reqSeqRef = useRef(0);
  const pushSeqRef = useRef(0);
  const sandboxCacheRef = useRef<Map<string, StageCardSandboxView>>(new Map());
  const inFlightSandboxRef = useRef<Map<string, Promise<StageCardSandboxView | null>>>(new Map());

  const clearCardSandboxCache = useCallback((cardId: string) => {
    const prefix = `${cardId}:`;
    for (const key of sandboxCacheRef.current.keys()) {
      if (key.startsWith(prefix)) sandboxCacheRef.current.delete(key);
    }
    for (const key of inFlightSandboxRef.current.keys()) {
      if (key.startsWith(prefix)) inFlightSandboxRef.current.delete(key);
    }
  }, []);

  const refreshCards = useCallback(async (): Promise<readonly StageCard[]> => {
    const api = transport?.stageCards;
    if (!api || !initialized) {
      setCards([]);
      setHydrated(false);
      return [];
    }
    const seq = ++reqSeqRef.current;
    try {
      const next = await api.list(segmentId ? { segmentId } : undefined);
      if (seq !== reqSeqRef.current) return cardsRef.current;
      setCards(next);
      setHydrated(true);
      return next;
    } catch {
      if (seq === reqSeqRef.current) setHydrated(true);
      return cardsRef.current;
    }
  }, [transport, initialized, segmentId]);

  useEffect(() => {
    sandboxCacheRef.current.clear();
    inFlightSandboxRef.current.clear();
    if (!transport?.stageCards || !initialized) {
      setCards([]);
      setHydrated(false);
      return;
    }
    void refreshCards();
  }, [transport, initialized, segmentId, refreshCards]);

  const handleStageCardFrame = useCallback((frame: StageCardFrame) => {
    const incoming = frame.card;
    clearCardSandboxCache(incoming.id);
    setCards(prev => [incoming, ...prev.filter(c => c.id !== incoming.id)]);
    setHydrated(true);
    pushSeqRef.current += 1;
    setLastPushed({ card: incoming, seq: pushSeqRef.current });
  }, [clearCardSandboxCache]);

  const removeCard = useCallback(async (cardId: string): Promise<boolean> => {
    const api = transport?.stageCards;
    if (!api) return false;
    try {
      const res = await api.remove(cardId);
      clearCardSandboxCache(cardId);
      setCards(prev => prev.filter(c => c.id !== cardId));
      return res.removed;
    } catch {
      return false;
    }
  }, [transport, clearCardSandboxCache]);

  const loadSandboxUrl = useCallback(async (
    cardId: string,
    theme: "dark" | "light",
    forceRefresh = false,
  ): Promise<StageCardSandboxView | null> => {
    const api = transport?.stageCards;
    if (!api) return null;
    const card = cardsRef.current.find(c => c.id === cardId);
    const rev = card?.revision ?? 0;
    const key = `${cardId}:${rev}:${theme}`;
    if (forceRefresh) {
      sandboxCacheRef.current.delete(key);
      inFlightSandboxRef.current.delete(key);
    } else {
      const cached = sandboxCacheRef.current.get(key);
      if (cached && cached.expiresAt - Date.now() > SANDBOX_REFRESH_BUFFER_MS) {
        return cached;
      }
      const pending = inFlightSandboxRef.current.get(key);
      if (pending) return pending;
    }
    const task = api.sandbox(cardId, theme)
      .then(view => {
        sandboxCacheRef.current.set(`${cardId}:${view.revision}:${theme}`, view);
        return view;
      })
      .catch(() => null)
      .finally(() => {
        if (inFlightSandboxRef.current.get(key) === task) inFlightSandboxRef.current.delete(key);
      });
    inFlightSandboxRef.current.set(key, task);
    return task;
  }, [transport]);

  return {
    cards,
    hydrated,
    lastPushed,
    refreshCards,
    handleStageCardFrame,
    removeCard,
    loadSandboxUrl,
  };
}
