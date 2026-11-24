import type { MemoryDistillStatus } from '../../../shared/types';

export const AREA_RAW = 'Raw';
export const AREA_WIKI = 'Wiki';
export const AREA_OUTPUT = 'Output';

export const MEMORY_AREAS = [AREA_RAW, AREA_WIKI, AREA_OUTPUT] as const;
export type MemoryArea = (typeof MEMORY_AREAS)[number];

export const AREA_BLURB: Record<MemoryArea, string> = {
  [AREA_RAW]: 'Drop anything here — notes, ideas, links',
  [AREA_WIKI]: 'What Claude has distilled — the reference shelf',
  [AREA_OUTPUT]: 'What Claude made',
};

export function areaOf(name: string | undefined): MemoryArea | null {
  const want = (name ?? '').trim().toLowerCase();
  return MEMORY_AREAS.find((a) => a.toLowerCase() === want) ?? null;
}

export function orderSections<T extends { name: string }>(sections: readonly T[]): T[] {
  const rank = (s: T): number => {
    const a = areaOf(s.name);
    return a === null ? MEMORY_AREAS.length : MEMORY_AREAS.indexOf(a);
  };
  return sections
    .map((s, i) => ({ s, i, r: rank(s) }))
    .sort((x, y) => (x.r - y.r) || (x.i - y.i))
    .map((x) => x.s);
}

export function areaSectionId(
  sections: readonly { id: string; name: string }[] | undefined,
  area: MemoryArea,
): string | null {
  return sections?.find((s) => areaOf(s.name) === area)?.id ?? null;
}


const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

export function clockOf(ms: number): string {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '';
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export const DISTILLING_LINE = 'Distilling raw notes into the wiki…';

export function distillLine(status: MemoryDistillStatus | null, hub: string): string {
  if (!status || !status.ok) return '';
  const here = hub.toLowerCase();
  if (status.running && (status.runningHub ?? '').toLowerCase() === here) {
    return DISTILLING_LINE;
  }
  if (!status.cli) {
    return 'Nothing is distilled here: the Claude Code CLI is not on this computer';
  }
  const row = status.hubs.find((h) => h.hub.toLowerCase() === here);
  if (!row) return '';

  const read = row.lastRead;
  const made = row.lastMade;
  if (row.lastRun && typeof read === 'number' && typeof made === 'number') {
    const at = clockOf(row.lastRun);
    const when = at ? ` · ${at}` : '';
    if (read === 0) return `Nothing new to distill${when}`;
    if (made === 0) return `Read ${plural(read, 'raw note', 'raw notes')}, nothing new for the wiki${when}`;
    return `Distilled ${plural(read, 'raw note', 'raw notes')} into ${plural(made, 'wiki entry', 'wiki entries')}${when}`;
  }
  if (row.pending > 0) {
    return `${plural(row.pending, 'raw note', 'raw notes')} waiting to be distilled`;
  }
  return 'Nothing waiting to be distilled';
}
