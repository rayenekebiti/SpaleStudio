import type { HistoryMessage } from '../components/terminal/tile-chat-items';
import { mergeEntries, recallList, sentEntries, type RecallEntry } from './terminal-recall-list';
import { READS_HISTORY } from '../components/terminal/tile-handoff';
import { seedTileConversation, tileConversation, watchTileConversations } from './tile-conversation';
import { reportedMessages } from './tile-reports';
import { useSshLaunchStore } from './ssh-launch';
import { useTerminalRemoteStore } from '../stores/terminal-remote-store';

export { recallDown, recalledText, recallUp } from './terminal-recall-list';

// The Up and Down arrows in an agent's terminal walk what was sent in THAT terminal, the way Bash or PowerShell walk
// their history. Claude Code keeps one history for every session started in the same folder, so its own arrows
// brought back what had been written to the other agents there. The list is this terminal's: read from its agent's
// own conversation, and kept here as well, because a resumed conversation starts a new file that no longer holds
// what was sent before it.

const TAIL_BYTES = 4 * 1024 * 1024;
const FIRST_PAGES = 64;
const LATER_PAGES = 16;
const STORE = 'spale.terminal-recall.v1:';

function stored(key: string): RecallEntry[] {
  try {
    const raw = window.localStorage.getItem(STORE + key);
    const value = raw ? JSON.parse(raw) as unknown : [];
    return Array.isArray(value)
      ? value.filter((e): e is RecallEntry => !!e && typeof e.id === 'string' && typeof e.text === 'string')
      : [];
  } catch { return []; }
}
function store(key: string, entries: readonly RecallEntry[]): void {
  try { window.localStorage.setItem(STORE + key, JSON.stringify(entries)); } catch { }
}

export interface RecallSource {
  /** The terminal's own history key: the same across restarts of the app and resumes of its agent. */
  key: string;
  sessionId: string;
  archive: string | null | undefined;
  provider: string;
  cwd?: string;
}

interface Reading { nativeId: string; cursor?: string; read: Promise<void> | null }
const readings = new Map<string, Reading>();

async function conversationOf(source: RecallSource): Promise<string | null> {
  watchTileConversations();
  const known = tileConversation(source.sessionId, source.archive, source.provider);
  if (known || !source.archive) return known;
  const result = await window.spalestudio.agentSessionHistory?.('get', { id: source.archive }).catch(() => null);
  const entry = result?.entry;
  if (entry?.id !== source.archive || entry.provider !== source.provider || !entry.nativeSessionId) return null;
  seedTileConversation(source.sessionId, source.archive, source.provider, entry.nativeSessionId);
  return tileConversation(source.sessionId, source.archive, source.provider) ?? entry.nativeSessionId;
}

async function readTranscript(source: RecallSource, nativeId: string): Promise<HistoryMessage[]> {
  let reading = readings.get(source.key);
  if (!reading || reading.nativeId !== nativeId) {
    reading = { nativeId, read: null };
    readings.set(source.key, reading);
  }
  const target = reading;
  const fresh: HistoryMessage[] = [];
  while (target.read) await target.read;
  target.read = (async () => {
    let next = target.cursor;
    for (let page = 0; page < (next ? LATER_PAGES : FIRST_PAGES); page++) {
      const result = await window.spalestudio.providerHistoryRead({ provider: source.provider, id: nativeId, ...(next ? { cursor: next } : { tail: TAIL_BYTES }) });
      fresh.push(...((result.messages ?? []) as HistoryMessage[]));
      if (result.nextCursor) next = result.nextCursor;
      if (!result.more) break;
    }
    target.cursor = next;
  })();
  try { await target.read; } finally { target.read = null; }
  return fresh;
}

/** This terminal's list, newest last: what was kept for it, with whatever its agent's conversation holds that is
 *  new. Nothing that could not be read is guessed: the kept list stands on its own. */
export async function loadRecall(source: RecallSource): Promise<string[]> {
  let entries = stored(source.key);
  const remote = !!useTerminalRemoteStore.getState().byId[source.sessionId] || !!useSshLaunchStore.getState().cliBySession[source.sessionId];
  let messages: HistoryMessage[] | null = null;
  if (!remote && READS_HISTORY.has(source.provider)) {
    try {
      const nativeId = await conversationOf(source);
      if (nativeId) messages = await readTranscript(source, nativeId);
    } catch { messages = null; }
  }
  if (!messages) messages = reportedMessages(source.sessionId, source.archive).map(m => ({ id: m.id, role: m.role, text: m.text }));
  const merged = mergeEntries(entries, sentEntries(messages, source.cwd));
  if (merged.length !== entries.length || merged.some((entry, at) => entry.id !== entries[at]?.id)) store(source.key, merged);
  entries = merged;
  return recallList(entries);
}
