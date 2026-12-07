import { withoutHandoff } from '../components/terminal/tile-handoff-format';

export interface ReportedMessage { id: string; role: 'user' | 'assistant'; text: string; at: number }

const NONE: readonly ReportedMessage[] = [];
const logs = new Map<string, readonly ReportedMessage[]>();
const listeners = new Set<() => void>();
const KEEP = 240;
const MAX_LOGS = 256;
const ECHO_MS = 45_000;
let serial = 0;

const keyOf = (terminalId: string, archive: string) => `${terminalId}\u0000${archive}`;
const emit = () => { for (const listener of [...listeners]) listener(); };
const same = (a: string, b: string) => a.replace(/\s+/g, ' ').trim() === b.replace(/\s+/g, ' ').trim();

function add(key: string, role: ReportedMessage['role'], text: string, at: number): boolean {
  const said = (role === 'user' ? withoutHandoff(text) : text).trim();
  if (!said) return false;
  const log = logs.get(key) ?? NONE;
  const last = log[log.length - 1];
  if (last && last.role === role && same(last.text, said) && (role === 'assistant' || at - last.at < ECHO_MS)) return false;
  const next = [...log, { id: `rep-${++serial}`, role, text: said, at }];
  logs.delete(key);
  logs.set(key, next.length > KEEP ? next.slice(-KEEP) : next);
  while (logs.size > MAX_LOGS) logs.delete(logs.keys().next().value!);
  emit();
  return true;
}

export function observeTileReport(agentId: unknown, event: Record<string, unknown> | null | undefined, now = Date.now()): boolean {
  if (!event) return false;
  const terminalId = String(agentId ?? '').split('.')[0];
  const archive = typeof event.spale_archive_id === 'string' ? event.spale_archive_id : '';
  if (!terminalId || !archive) return false;
  if (typeof event.parent_session_id === 'string' && event.parent_session_id) return false;
  const name = String(event.hook_event_name ?? '');
  if (name === 'UserPromptSubmit' && typeof event.prompt === 'string') return add(keyOf(terminalId, archive), 'user', event.prompt, now);
  if (name === 'Stop' && typeof event.last_assistant_message === 'string') return add(keyOf(terminalId, archive), 'assistant', event.last_assistant_message, now);
  return false;
}

export function noteSaid(terminalId: string, archive: string | null | undefined, text: string, now = Date.now()): void {
  if (terminalId && archive) add(keyOf(terminalId, archive), 'user', text, now);
}

export function reportedMessages(terminalId: string, archive: string | null | undefined): readonly ReportedMessage[] {
  return archive ? logs.get(keyOf(terminalId, archive)) ?? NONE : NONE;
}

export function subscribeTileReports(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
