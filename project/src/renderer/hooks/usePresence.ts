import { useEffect, useRef, useState } from 'react';

export function usePresence(open: boolean, exitMs: number): { mounted: boolean; leaving: boolean } {
  const [mounted, setMounted] = useState(open);
  const [leaving, setLeaving] = useState(false);
  const timer = useRef<number | null>(null);

  useEffect(() => {
    if (open) {
      if (timer.current !== null) { window.clearTimeout(timer.current); timer.current = null; }
      setMounted(true);
      setLeaving(false);
      return undefined;
    }
    let wait = exitMs;
    try { if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) wait = 0; } catch { }
    if (wait === 0) { setMounted(false); setLeaving(false); return undefined; }
    setLeaving(true);
    timer.current = window.setTimeout(() => {
      timer.current = null;
      setMounted(false);
      setLeaving(false);
    }, wait);
    return () => {
      if (timer.current !== null) { window.clearTimeout(timer.current); timer.current = null; }
    };
  }, [open, exitMs]);

  return { mounted, leaving };
}
