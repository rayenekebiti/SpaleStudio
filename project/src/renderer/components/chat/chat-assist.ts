import type { ChatItem } from '../../../shared/chat-types';

// detectComposerTrigger, stepPromptHistory and formatElapsed are adapted from
// T3 Code (apps/web/src/composer-logic.ts, components/chat/composerPromptHistory.ts,
// components/chat/AgentElapsed.tsx), Copyright (c) 2026 T3 Tools Inc., MIT licence.
// See THIRD-PARTY-NOTICES.md.

export interface ComposerTrigger { kind: 'slash' | 'path'; query: string; start: number; end: number }

const isSpace = (char: string | undefined) => char === ' ' || char === '\n' || char === '\t' || char === '\r';

export function detectComposerTrigger(text: string, cursor: number): ComposerTrigger | null {
  const end = Math.max(0, Math.min(cursor, text.length));
  if (end < text.length && !isSpace(text[end])) return null;
  let start = end;
  while (start > 0 && !isSpace(text[start - 1])) start -= 1;
  const word = text.slice(start, end);
  if (word.startsWith('/')) {
    if (start !== 0 || word.includes('/', 1)) return null;
    return { kind: 'slash', query: word.slice(1), start, end };
  }
  if (word.startsWith('@')) return { kind: 'path', query: word.slice(1), start, end };
  return null;
}

export function replaceTrigger(text: string, trigger: ComposerTrigger, value: string): { text: string; cursor: number } {
  const head = text.slice(0, trigger.start) + value;
  return { text: head + text.slice(trigger.end), cursor: head.length };
}

export function mentionPath(path: string, root: string): string {
  const plain = (value: string) => value.replace(/\\/g, '/').replace(/\/+$/, '');
  const full = plain(path), base = plain(root);
  const relative = base && full.toLowerCase().startsWith(`${base.toLowerCase()}/`) ? full.slice(base.length + 1) : full;
  return /\s/.test(relative) ? `@"${relative}" ` : `@${relative} `;
}

export interface PromptPosition { index: number; recalled: string }

export function promptHistory(items: readonly ChatItem[] | undefined): string[] {
  const entries: string[] = [];
  for (const item of items ?? []) {
    if (item.kind !== 'user') continue;
    const prompt = item.text.trim();
    if (prompt && entries[entries.length - 1] !== prompt) entries.push(prompt);
  }
  return entries;
}

export function stepPromptHistory(direction: 'back' | 'forward', entries: readonly string[], position: PromptPosition | null, current: string): { position: PromptPosition | null; prompt: string } | null {
  const active = position && position.recalled === current && entries[position.index] === current ? position.index : -1;
  if (direction === 'back') {
    if (active < 0 && current.length > 0) return null;
    const index = active < 0 ? entries.length - 1 : active - 1;
    const prompt = entries[index];
    return prompt === undefined ? null : { position: { index, recalled: prompt }, prompt };
  }
  if (active < 0) return null;
  const prompt = entries[active + 1];
  return prompt === undefined ? { position: null, prompt: '' } : { position: { index: active + 1, recalled: prompt }, prompt };
}

export function formatElapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(seconds / 60);
  if (minutes === 0) return `${seconds}s`;
  const hours = Math.floor(minutes / 60);
  if (hours === 0) return `${minutes}m ${String(seconds % 60).padStart(2, '0')}s`;
  return `${hours}h ${String(minutes % 60).padStart(2, '0')}m`;
}

export function formatMessageTime(at: number, now = Date.now()): string {
  const when = new Date(at), today = new Date(now);
  const clock = when.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  if (when.toDateString() === today.toDateString()) return clock;
  const year = when.getFullYear() === today.getFullYear() ? {} : { year: 'numeric' as const };
  return `${when.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...year })}, ${clock}`;
}

export function planIsReady(items: readonly ChatItem[] | undefined): boolean {
  for (let index = (items?.length ?? 0) - 1; index >= 0; index -= 1) {
    const item = items![index];
    if (item.kind === 'user') return false;
    if (item.kind === 'assistant' && item.text.trim() && !item.streaming) return true;
  }
  return false;
}

export function answerAttachmentIds(items: readonly ChatItem[]): Set<string> {
  const ids = new Set<string>();
  for (const item of items) if (item.kind === 'assistant') for (const attachment of item.attachments ?? []) ids.add(attachment.id);
  return ids;
}

export interface ComposerRow { id: string; title: string; detail?: string }

export function matchCommands(rows: readonly ComposerRow[], query: string): ComposerRow[] {
  const wanted = query.toLowerCase();
  return rows.filter(row => row.id.startsWith(wanted) || row.detail?.toLowerCase().includes(wanted));
}
