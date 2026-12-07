import { useSyncExternalStore } from 'react';
import { injectedOnly, modelInUse, modelLabel, type HistoryMessage } from './tile-chat-items';
import { parseHandoff, withHandoff, type HandoffRecord } from './tile-handoff-format';

/** The CLIs whose own saved conversation a tile reads; the rest show what the hooks report. */
export const READS_HISTORY = new Set(['claude', 'codex', 'opencode']);

/**
 * A tile whose CLI was switched keeps the conversation: `earlier` is what was said before, shown above the new
 * CLI's conversation, and it goes to the new CLI with the first message sent to it (`sent` then turns true).
 * `splitAfter` is set when the tile kept its terminal (ssh): the id of the last reported message before the switch.
 */
export interface TileHandoff { from: string; to: string; earlier: HistoryMessage[]; sent: boolean; splitAfter?: string }

const KEEP_MESSAGES = 600;
const KEEP_TILES = 32;
const MAX_PAGES = 400;
const handoffs = new Map<string, TileHandoff>();
const listeners = new Set<() => void>();
const emit = () => { for (const listener of [...listeners]) listener(); };
let segment = 0;

const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const tileHandoff = (sessionId: string): TileHandoff | undefined => handoffs.get(sessionId);
export function useTileHandoff(sessionId: string): TileHandoff | undefined {
  return useSyncExternalStore(subscribe, () => handoffs.get(sessionId), () => handoffs.get(sessionId));
}

function keep(messages: HistoryMessage[]): HistoryMessage[] {
  return messages.length > KEEP_MESSAGES ? [messages[0], ...messages.slice(-(KEEP_MESSAGES - 1))] : messages;
}

export function startTileHandoff(sessionId: string, handoff: Omit<TileHandoff, 'sent'>, replaces?: string): void {
  if (replaces && replaces !== sessionId) handoffs.delete(replaces);
  handoffs.delete(sessionId);
  handoffs.set(sessionId, { ...handoff, earlier: keep(handoff.earlier), sent: false });
  while (handoffs.size > KEEP_TILES) handoffs.delete(handoffs.keys().next().value!);
  emit();
}

export function markTileHandoffSent(sessionId: string): void {
  const handoff = handoffs.get(sessionId);
  if (!handoff || handoff.sent) return;
  handoffs.set(sessionId, { ...handoff, sent: true });
  emit();
}

/**
 * What to send for `text`: the first message after a switch also carries the earlier conversation. Commands
 * (`/model …`, `!ls`) go alone and leave the handoff for the next message.
 */
export function tileHandoffWire(sessionId: string, text: string): string {
  const handoff = handoffs.get(sessionId);
  if (!handoff || handoff.sent || /^[/!]/.test(text.trim())) return text;
  const records: HandoffRecord[] = [];
  for (const message of handoff.earlier) {
    if (message.role !== 'user' && message.role !== 'assistant') continue;
    if (message.role === 'user' && (injectedOnly(message.text) || /^\/(?:model|effort)\s+\S/.test(message.text.trim()))) continue;
    records.push({ role: message.role, text: message.text });
  }
  return withHandoff(text, handoff.from, records);
}

/**
 * The whole conversation of a tile as one list, to hand to the next CLI: what an earlier switch carried in, then
 * `current`, the conversation of the CLI running now. A first message that carried an earlier handoff (after a
 * restart the tile only has that) is opened up into what it carried.
 */
export function tileTranscript(sessionId: string, current: readonly HistoryMessage[]): HistoryMessage[] {
  const before = handoffs.get(sessionId)?.earlier;
  const split = handoffs.get(sessionId)?.splitAfter;
  const cut = split ? current.findIndex(message => message.id === split) : -1;
  const now = cut >= 0 ? current.slice(cut + 1) : current;
  const mark = `s${++segment}.${Date.now().toString(36)}:`;
  const out: HistoryMessage[] = [...(before ?? [])];
  now.forEach((message, index) => {
    const parsed = message.role === 'user' ? parseHandoff(message.text) : null;
    if (parsed && !before) {
      parsed.earlier.forEach((record, at) => out.push({ id: `${mark}${index}.${at}`, role: record.role, text: record.text }));
    }
    out.push({
      ...message, id: `${mark}${message.id}`, ...(message.callId ? { callId: `${mark}${message.callId}` } : {}),
      ...(parsed ? { text: parsed.message } : {}),
    });
  });
  return keep(out);
}

/** The label of the agent a tile runs, with its model when the conversation names one. */
export function agentWithModel(name: string, messages: readonly HistoryMessage[]): string {
  const model = modelInUse(messages)?.model;
  return model ? `${name} · ${modelLabel(model)}` : name;
}

/** The conversation of the CLI running in a tile, read from its saved session, or `reported` when it has none. */
export async function readTileConversation(provider: string, nativeId: string | null, reported: readonly HistoryMessage[]): Promise<HistoryMessage[]> {
  if (!nativeId || !READS_HISTORY.has(provider)) return [...reported];
  try {
    const seen = new Set<string>();
    const read: HistoryMessage[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < MAX_PAGES; page++) {
      const result = await window.spalestudio.providerHistoryRead({ provider, id: nativeId, ...(cursor ? { cursor } : {}) });
      for (const message of result.messages ?? []) {
        if (seen.has(message.id)) continue;
        seen.add(message.id);
        read.push(message);
      }
      if (!result.more || !result.nextCursor || result.nextCursor === cursor) break;
      cursor = result.nextCursor;
    }
    return read.length ? keep(read) : [...reported];
  } catch {
    return [...reported];
  }
}
