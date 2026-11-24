interface Stall {
  at: string;
  ms: number;
  attribution: string[];
  lastInput: { type: string; target: string; agoMs: number } | null;
}

interface LongTaskAttribution {
  containerType?: string;
  containerName?: string;
  containerSrc?: string;
}

const KEEP = 40;
const stalls: Stall[] = [];
let lastInput: { type: string; target: string; at: number } | null = null;

function describe(el: EventTarget | null): string {
  if (!(el instanceof Element)) return String(el?.constructor?.name ?? 'none');
  const cls = typeof el.className === 'string' && el.className ? `.${el.className.trim().split(/\s+/).slice(0, 2).join('.')}` : '';
  return `${el.tagName.toLowerCase()}${cls}`;
}

export function installStallLog(): void {
  if (typeof PerformanceObserver === 'undefined') return;

  for (const type of ['mousemove', 'mousedown', 'keydown', 'wheel'] as const) {
    document.addEventListener(type, (e) => { lastInput = { type, target: describe(e.target), at: performance.now() }; }, { capture: true, passive: true });
  }

  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        const attribution = ((entry as PerformanceEntry & { attribution?: LongTaskAttribution[] }).attribution ?? [])
          .map((a) => [a.containerType, a.containerName, a.containerSrc].filter(Boolean).join(' '))
          .filter(Boolean);
        const stall: Stall = {
          at: new Date(performance.timeOrigin + entry.startTime).toISOString(),
          ms: Math.round(entry.duration),
          attribution,
          lastInput: lastInput ? { type: lastInput.type, target: lastInput.target, agoMs: Math.round(entry.startTime - lastInput.at) } : null,
        };
        stalls.push(stall);
        if (stalls.length > KEEP) stalls.shift();
        if (stall.ms >= 200) console.warn(`[stall] ${stall.ms} ms`, stall.lastInput ? `after ${stall.lastInput.type} on ${stall.lastInput.target} ${stall.lastInput.agoMs} ms earlier` : 'with no input before it', attribution.join(', '));
      }
    }).observe({ entryTypes: ['longtask'] });
  } catch {
    return;
  }

  let last = performance.now();
  const tick = () => {
    const now = performance.now();
    if (now - last >= 250 && !document.hidden) {
      const stall: Stall = {
        at: new Date(performance.timeOrigin + last).toISOString(),
        ms: Math.round(now - last),
        attribution: ['frame gap: no frame painted'],
        lastInput: lastInput ? { type: lastInput.type, target: lastInput.target, agoMs: Math.round(last - lastInput.at) } : null,
      };
      stalls.push(stall);
      if (stalls.length > KEEP) stalls.shift();
      console.warn(`[stall] ${stall.ms} ms without a frame`, stall.lastInput ? `after ${stall.lastInput.type} on ${stall.lastInput.target} ${stall.lastInput.agoMs} ms earlier` : 'with no input before it');
    }
    last = now;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);

  (window as unknown as { spaleStalls: () => Stall[] }).spaleStalls = () => stalls.slice();
}
