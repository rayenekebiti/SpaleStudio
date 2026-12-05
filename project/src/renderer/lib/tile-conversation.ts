import { observeTileReport } from './tile-reports';


type Entry = { archive: string; nativeId: string; reported: boolean; opens: boolean };

const entries = new Map<string, Entry>();
const listeners = new Set<() => void>();
let watching = false;
const MAX_ENTRIES = 512;

const keyOf = (terminalId: string, cli: string) => `${terminalId}\u0000${cli}`;
function emit(): void { for (const listener of [...listeners]) listener(); }

export function reportedConversationId(value: unknown): string | null {
  if (typeof value !== 'string' || !value || value.length > 128 || value.includes(':')) return null;
  return /^[A-Za-z0-9._-]+$/.test(value) ? value : null;
}

function remember(key: string, entry: Entry): void {
  entries.delete(key);
  entries.set(key, entry);
  while (entries.size > MAX_ENTRIES) entries.delete(entries.keys().next().value!);
  emit();
}

export function observeTileConversationHook(agentId: unknown, event: Record<string, unknown> | null | undefined): boolean {
  if (!event) return false;
  const terminalId = String(agentId ?? '').split('.')[0];
  const archive = typeof event.spale_archive_id === 'string' ? event.spale_archive_id : '';
  const cli = typeof event.cli === 'string' ? event.cli : typeof event.agent === 'string' ? event.agent : '';
  const nativeId = reportedConversationId(event.session_id);
  if (!terminalId || !archive || !cli || !nativeId) return false;
  if (typeof event.parent_session_id === 'string' && event.parent_session_id) return false;
  const name = String(event.hook_event_name ?? '');
  const opens = name === 'SessionStart' || name === 'UserPromptSubmit';
  if (!opens && name !== 'Stop') return false;
  const key = keyOf(terminalId, cli);
  const current = entries.get(key);
  if (current?.archive === archive && current.reported) {
    if (current.nativeId === nativeId) { if (opens) current.opens = true; return false; }
    if (!opens && current.opens) return false;
  }
  remember(key, { archive, nativeId, reported: true, opens: opens || (current?.archive === archive && current.opens) });
  return true;
}

export function seedTileConversation(terminalId: string, archive: string, cli: string, nativeId: unknown): void {
  const id = reportedConversationId(nativeId);
  if (!terminalId || !archive || !cli || !id) return;
  const key = keyOf(terminalId, cli);
  if (entries.get(key)?.archive === archive) return;
  remember(key, { archive, nativeId: id, reported: false, opens: false });
}

export const settingPrompt = (event: Record<string, unknown>): boolean => /^\/(?:model|effort)(?:\s|$)/.test(String(event.prompt ?? '').trim());

type Turn = { archive: string; running: boolean; at: number; ended?: number };
const turns = new Map<string, Turn>();
export const TURN_QUIET_MS = 15 * 60_000;
const TURN_ENDS = new Set(['Stop', 'StopFailure', 'SessionEnd', 'Interrupt']);

export function observeTileTurnHook(agentId: unknown, event: Record<string, unknown> | null | undefined, now = Date.now()): boolean {
  if (!event) return false;
  const terminalId = String(agentId ?? '').split('.')[0];
  const archive = typeof event.spale_archive_id === 'string' ? event.spale_archive_id : '';
  const cli = typeof event.cli === 'string' ? event.cli : typeof event.agent === 'string' ? event.agent : '';
  if (!terminalId || !archive || !cli) return false;
  if (typeof event.parent_session_id === 'string' && event.parent_session_id) return false;
  const key = keyOf(terminalId, cli);
  const conversation = entries.get(key);
  const nativeId = reportedConversationId(event.session_id);
  if (conversation?.archive === archive && nativeId && conversation.nativeId !== nativeId) return false;
  const name = String(event.hook_event_name ?? '');
  const running = name === 'UserPromptSubmit' ? (settingPrompt(event) ? null : true) : TURN_ENDS.has(name) ? false : null;
  const current = turns.get(key);
  if (running === null || (current?.archive === archive && current.running === running)) {
    if (current?.archive === archive && current.running) current.at = now;
    else if (current?.archive === archive && running === false) current.ended = now;
    return false;
  }
  turns.delete(key);
  turns.set(key, { archive, running, at: now, ...(running ? {} : { ended: now }) });
  while (turns.size > MAX_ENTRIES) turns.delete(turns.keys().next().value!);
  emit();
  return true;
}

export function tileTurnRunning(terminalId: string, archive: string | null | undefined, cli: string, now = Date.now()): boolean {
  if (!archive) return false;
  const turn = turns.get(keyOf(terminalId, cli));
  return !!turn && turn.archive === archive && turn.running && now - turn.at < TURN_QUIET_MS;
}

export function tileTurnEndedAt(terminalId: string, archive: string | null | undefined, cli: string): number {
  if (!archive) return 0;
  const turn = turns.get(keyOf(terminalId, cli));
  return turn && turn.archive === archive && !turn.running ? turn.ended ?? 0 : 0;
}

export function tileConversation(terminalId: string, archive: string | null | undefined, cli: string): string | null {
  if (!archive) return null;
  const entry = entries.get(keyOf(terminalId, cli));
  return entry?.archive === archive ? entry.nativeId : null;
}

export function subscribeTileConversations(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function watchTileConversations(): void {
  if (watching) return;
  watching = !!window.spalestudio?.onClaudeHookEvent?.(({ agentId, event }) => {
    observeTileConversationHook(agentId, event);
    observeTileTurnHook(agentId, event);
    observeTileReport(agentId, event);
  });
}
