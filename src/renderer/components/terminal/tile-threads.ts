import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ProviderHistoryEntry } from '../../../shared/agent-history-types';
import { useThreadMarks } from '../../lib/chat-thread-marks';
import { threadPillOf, type ThreadPillKind, type ThreadRow } from '../chat/chat-threads-model';


const PAGE = 30;
export const tileThreadKey = (provider: string, id: string): string => `native:${provider}:${id}`;

export interface TileThreads {
  rows: ThreadRow[];
  loading: boolean;
  error: string;
  more: boolean;
  loadMore: () => void;
  retry: () => void;
}

export function useTileThreads({ provider, cwd, liveId, live, open }: {
  provider: string;
  cwd: string;
  liveId: string | null;
  live: ThreadPillKind | null;
  open: boolean;
}): TileThreads {
  const pinned = useThreadMarks(state => state.pinned);
  const [entries, setEntries] = useState<ProviderHistoryEntry[]>([]);
  const [page, setPage] = useState<{ more: boolean; nextOffset: number | null }>({ more: false, nextOffset: null });
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState('');
  const serial = useRef(0);

  useEffect(() => {
    serial.current++;
    setEntries([]); setPage({ more: false, nextOffset: null }); setLoaded(false); setError('');
  }, [provider, cwd]);

  const read = useCallback(async (offset: number) => {
    const run = ++serial.current;
    setError('');
    try {
      const result = await window.spalestudio.providerHistoryList({ provider, ...(cwd ? { cwd } : {}), offset, limit: PAGE });
      if (run !== serial.current) return;
      const fresh = (result.entries ?? []).slice(0, PAGE);
      setEntries(previous => {
        if (!offset) return fresh;
        const known = new Set(previous.map(entry => entry.id));
        return [...previous, ...fresh.filter(entry => !known.has(entry.id))];
      });
      setPage({ more: !!result.more && result.nextOffset != null, nextOffset: result.nextOffset ?? null });
    } catch (failure) {
      if (run === serial.current) setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      if (run === serial.current) setLoaded(true);
    }
  }, [provider, cwd]);

  useEffect(() => { if (open) void read(0); }, [open, read, liveId]);

  const unwritten = useRef<{ id: string; at: number } | null>(null);
  const rows = useMemo<ThreadRow[]>(() => {
    const list: ThreadRow[] = entries.map(entry => ({
      id: entry.id, title: entry.title || 'Untitled conversation', provider: entry.provider || provider, cwd: entry.cwd || cwd,
      updatedAt: entry.updatedAt, pill: entry.id === liveId && live ? threadPillOf(live) : null,
      pinned: tileThreadKey(provider, entry.id) in pinned, unread: false,
    }));
    if (liveId && loaded && !error && !entries.some(entry => entry.id === liveId)) {
      if (unwritten.current?.id !== liveId) unwritten.current = { id: liveId, at: Date.now() };
      list.unshift({
        id: liveId, title: 'This conversation', provider, cwd, updatedAt: unwritten.current.at,
        pill: live ? threadPillOf(live) : null, pinned: tileThreadKey(provider, liveId) in pinned, unread: false,
      });
    }
    return list;
  }, [entries, provider, cwd, liveId, live, pinned, loaded, error]);

  const loadMore = useCallback(() => { if (page.more && page.nextOffset != null) void read(page.nextOffset); }, [page, read]);
  const retry = useCallback(() => { void read(0); }, [read]);
  return { rows, loading: open && !loaded, error, more: page.more, loadMore, retry };
}
