import { EARLIER_ID, tileChatItems, type HistoryMessage } from '../components/terminal/tile-chat-items';

// The list the arrows of an agent's terminal walk; see terminal-recall.ts.

const SHORTENED = '[Preview shortened; full content remains in the CLI history.]';
const KEEP = 100;
const KEEP_CHARS = 128 * 1024;

export interface RecallEntry { id: string; text: string }

/** What the person sent, as the chat shows it, oldest first. Never what a hand-off carried in from another agent,
 *  never a message the reader had to shorten: that one could not be sent again whole. */
export function sentEntries(messages: readonly HistoryMessage[], cwd?: string): RecallEntry[] {
  const out: RecallEntry[] = [];
  for (const item of tileChatItems(messages, cwd)) {
    if (item.kind !== 'user' || item.id.startsWith(EARLIER_ID)) continue;
    const text = (item.text ?? '').trim();
    if (!text || text.endsWith(SHORTENED)) continue;
    out.push({ id: item.id, text });
  }
  return out;
}

/** What was kept, then what is new, in the order it was sent; the newest within the limits. */
export function mergeEntries(kept: readonly RecallEntry[], fresh: readonly RecallEntry[]): RecallEntry[] {
  const seen = new Set(kept.map(entry => entry.id));
  const merged = [...kept];
  for (const entry of fresh) if (!seen.has(entry.id)) { seen.add(entry.id); merged.push(entry); }
  let from = merged.length;
  let chars = 0;
  while (from > 0 && merged.length - from < KEEP && chars + merged[from - 1].text.length <= KEEP_CHARS) {
    chars += merged[from - 1].text.length;
    from--;
  }
  return merged.slice(from);
}

/** The list the arrows walk, newest last. The same message sent twice in a row is one step, as in PowerShell. */
export function recallList(entries: readonly RecallEntry[]): string[] {
  const out: string[] = [];
  for (const entry of entries) if (out[out.length - 1] !== entry.text) out.push(entry.text);
  return out;
}

/** Where the arrows stand: -1 is the person's own draft, 0 the newest message, list length - 1 the oldest. Up stops
 *  at the oldest and Down at the draft, as a shell's history does. */
export function recallUp(at: number, length: number): number { return Math.min(at + 1, length - 1); }
export function recallDown(at: number): number { return Math.max(at - 1, -1); }
export function recalledText(list: readonly string[], at: number): string | null {
  return at < 0 || at >= list.length ? null : list[list.length - 1 - at];
}
