import type { PresenceAnchor, ToolEdit } from './types';

export function editNeedle(edit: ToolEdit): string | null {
  if (edit.tool === 'Write') return null;
  if (edit.tool === 'MultiEdit') {
    for (let i = edit.inserted.length - 1; i >= 0; i--) {
      if (edit.inserted[i]) return edit.inserted[i];
    }
    return null;
  }
  return edit.inserted || null;
}

export function locateEdit(text: string, edit: ToolEdit): PresenceAnchor | null {
  if (edit.tool === 'Write') {
    return { from: text.length, to: text.length };
  }
  const needle = editNeedle(edit);
  if (!needle) return null;
  const at = text.indexOf(needle);
  if (at < 0 || text.indexOf(needle, at + 1) >= 0) return null;
  return { from: at, to: at + needle.length };
}

export function diffRange(before: string, after: string): PresenceAnchor | null {
  if (before === after) return null;
  const max = Math.min(before.length, after.length);
  let prefix = 0;
  while (prefix < max && before.charCodeAt(prefix) === after.charCodeAt(prefix)) prefix++;
  let suffix = 0;
  const room = max - prefix;
  while (
    suffix < room
    && before.charCodeAt(before.length - 1 - suffix) === after.charCodeAt(after.length - 1 - suffix)
  ) suffix++;
  return { from: prefix, to: after.length - suffix };
}

export function minimalReplace(
  before: string,
  after: string,
): { from: number; to: number; insert: string } | null {
  const span = diffRange(before, after);
  if (!span) return null;
  const to = before.length - (after.length - span.to);
  return { from: span.from, to, insert: after.slice(span.from, span.to) };
}

export function lineAt(text: string, offset: number): number {
  const stop = Math.max(0, Math.min(offset, text.length));
  let line = 1;
  for (let i = 0; i < stop; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}
