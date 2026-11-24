import { useEffect, useState } from 'react';
import { onSessionData } from '../../lib/swarm/terminal-feed';
import { createTerminalPreview } from '../../lib/swarm/activity-text';

const TAIL_DELAY_MS = 400;

export function useTerminalTail(sessionId: string | undefined, lines: number, enabled = true): string[] {
  const [tail, setTail] = useState<string[]>([]);
  useEffect(() => {
    setTail([]);
    if (!enabled || !sessionId) return undefined;
    const preview = createTerminalPreview(lines);
    let timer: ReturnType<typeof setTimeout> | null = null;
    const off = onSessionData(sessionId, (data) => {
      preview.push(data);
      timer ??= setTimeout(() => { timer = null; setTail(preview.read()); }, TAIL_DELAY_MS);
    });
    return () => { off(); if (timer) clearTimeout(timer); };
  }, [sessionId, enabled, lines]);
  return tail;
}
