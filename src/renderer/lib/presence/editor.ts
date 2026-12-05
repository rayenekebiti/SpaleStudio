import type { DrawnPresence, PresenceAnchor, PresenceFidelity } from './types';
import type { PresenceTier } from './decay';
import { tierAt } from './decay';
import { diffRange, locateEdit } from './cursor';
import { normPath } from './ingest';

export interface EditorMarker {
  key: string;
  label: string;
  accent: string;
  pos: number | null;
  span: { from: number; to: number } | null;
  fidelity: PresenceFidelity;
  at: number;
  tier: PresenceTier;
  focused?: boolean;
  location?: { line: number; column?: number };
}

export function markerKey(mark: Pick<DrawnPresence, 'agentId' | 'path'>): string {
  return mark.agentId ?? `anon:${normPath(mark.path)}`;
}

function clamp(n: number, len: number): number {
  return n < 0 ? 0 : n > len ? len : n;
}

export function markerAnchor(
  mark: Pick<DrawnPresence, 'anchor' | 'edit' | 'source' | 'kind'>,
  text: string,
  prevText?: string,
): PresenceAnchor | null {
  if (mark.anchor) {
    return { from: clamp(mark.anchor.from, text.length), to: clamp(mark.anchor.to, text.length) };
  }
  if (mark.edit) {
    const found = locateEdit(text, mark.edit);
    if (found) return { from: clamp(found.from, text.length), to: clamp(found.to, text.length) };
  }
  if (mark.kind !== 'read' && prevText !== undefined && prevText !== text) {
    const span = diffRange(prevText, text);
    if (span) return { from: clamp(span.from, text.length), to: clamp(span.to, text.length) };
  }
  return null;
}

export function editorMarkers(
  marks: readonly DrawnPresence[],
  text: string,
  prevText?: string,
  focusedKey?: string | null,
  now: number = Date.now(),
): EditorMarker[] {
  const out: EditorMarker[] = [];
  for (const m of marks) {
    if (m.kind === 'folder' || m.kind === 'gone') continue;
    const anchor = markerAnchor(m, text, prevText);
    const key = markerKey(m);
    out.push({
      key,
      label: m.label,
      accent: m.accent,
      pos: anchor ? anchor.to : null,
      span: anchor && anchor.to > anchor.from ? { from: anchor.from, to: anchor.to } : null,
      fidelity: m.fidelity,
      at: m.at,
      tier: tierAt(m.at, now),
      focused: !!focusedKey && key === focusedKey,
    });
  }
  out.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return out;
}

export interface RevealSpan {
  key: string;
  from: number;
  to: number;
  at: number;
  follow: boolean;
}

export const REVEAL_FRESH_MS = 10_000;

export function revealFor(
  marks: readonly EditorMarker[],
  docLength: number,
  seen: ReadonlyMap<string, number>,
  now: number = Date.now(),
  freshMs: number = REVEAL_FRESH_MS,
): RevealSpan | null {
  let pick: RevealSpan | null = null;
  for (const m of marks) {
    if (!m.span || now - m.at >= freshMs || now < m.at - freshMs) continue;
    if (seen.get(m.key) === m.at) continue;
    const from = clamp(m.span.from, docLength);
    const to = clamp(m.span.to, docLength);
    if (to <= from) continue;
    const next: RevealSpan = { key: m.key, from, to, at: m.at, follow: !!m.focused };
    if (!pick || (next.follow && !pick.follow) || (next.follow === pick.follow && next.at > pick.at)) pick = next;
  }
  return pick;
}

export function sameMarkers(a: readonly EditorMarker[], b: readonly EditorMarker[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (
      x.key !== y.key || x.pos !== y.pos || x.at !== y.at
      || x.label !== y.label || x.accent !== y.accent || x.fidelity !== y.fidelity
      || x.tier !== y.tier || !!x.focused !== !!y.focused
      || x.span?.from !== y.span?.from || x.span?.to !== y.span?.to
      || x.location?.line !== y.location?.line || x.location?.column !== y.location?.column
    ) return false;
  }
  return true;
}
