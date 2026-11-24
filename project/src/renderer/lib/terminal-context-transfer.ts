import { terminalInstances, useTerminalStore } from '../stores/terminal-store';
import { summaryTextFromResult } from './swarm-chat-summary';
import {retainHeldTerminalInput} from './automation-terminal-insert-owner';
import { writeTerminal } from './terminal-input';

const BRACKET_START = '\x1b[200~';
const BRACKET_END = '\x1b[201~';

const MAX_BUFFER_CHARS = 20000;

function sessionName(id: string): string {
  return useTerminalStore.getState().sessions.find((s) => s.id === id)?.name || 'terminal';
}

export async function gatherUserInputs(sourceId: string): Promise<string> {
  let rows: Array<{ command?: string }> = [];
  try {
    const historyKey = useTerminalStore.getState().sessions.find(session => session.id === sourceId)?.historyKey || sourceId;
    rows = (await window.spalestudio.getHistoryForTerminal(historyKey)) ?? [];
  } catch {
    rows = [];
  }
  const inputs = rows.map((e) => (e.command ?? '').trim()).filter(Boolean);
  const deduped: string[] = [];
  for (const cmd of inputs) {
    if (deduped[deduped.length - 1] !== cmd) deduped.push(cmd);
  }
  return deduped.join('\n');
}

export function gatherBufferText(sourceId: string): string {
  const term = terminalInstances.get(sourceId);
  if (!term) return '';
  const buf = term.buffer.active;
  const lines: string[] = [];
  for (let i = 0; i < buf.length; i++) {
    lines.push(buf.getLine(i)?.translateToString(true) ?? '');
  }
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  const text = lines.join('\n');
  return text.length > MAX_BUFFER_CHARS ? text.slice(text.length - MAX_BUFFER_CHARS) : text;
}

export function pasteIntoTarget(targetId: string, text: string, isCurrent: () => boolean = () => true): void {
  if (!isCurrent()) return;
  if(retainHeldTerminalInput(targetId,text))return;
  const target = useTerminalStore.getState().sessions.find((s) => s.id === targetId);
  const bracketsProperly = !!target?.cliId;

  let body = text
    .replace(/[\x00-\x08\x0B-\x1F\x7F-\x9F]/g, '');
  if (!bracketsProperly) body = body.replace(/\r?\n/g, ' ');
  body = body.replace(/\s+$/, '');
  if (!body) return;
  useTerminalStore.getState().setActive(targetId);
  const term = terminalInstances.get(targetId);
  if (term) {
    term.write('\x1b[?2004h', () => {
      if (!isCurrent() || terminalInstances.get(targetId) !== term) return;
      term.paste(body);
      term.focus();
    });
    return;
  }
  if (isCurrent()) writeTerminal(targetId, BRACKET_START + body.replace(/\r?\n/g, '\r') + BRACKET_END);
}

export type ContextTransferResult = { ok: boolean; reason?: 'no-inputs' | 'same' };

export async function transferContext(sourceId: string, targetId: string): Promise<ContextTransferResult> {
  if (sourceId === targetId) return { ok: false, reason: 'same' };
  const inputs = await gatherUserInputs(sourceId);
  if (!inputs) return { ok: false, reason: 'no-inputs' };
  pasteIntoTarget(targetId, inputs);
  return { ok: true };
}

export type SummaryTransferResult = { ok: boolean; mode?: 'summary' | 'handoff'; reason?: 'same' | 'error'; detail?: string };

function failureDetail(result: unknown): string | undefined {
  const reason = result && typeof result === 'object' ? (result as { reason?: unknown }).reason : undefined;
  if (typeof reason !== 'string') return undefined;
  const line = reason.replace(/\s+/g, ' ').trim();
  return line ? (line.length > 140 ? line.slice(0, 139) + '…' : line) : undefined;
}

export async function transferSummary(sourceId: string, targetId: string): Promise<SummaryTransferResult> {
  if (sourceId === targetId) return { ok: false, reason: 'same' };
  const text = gatherBufferText(sourceId);
  if (!text.trim()) return { ok: false, reason: 'error', detail: 'That terminal shows no output yet.' };
  try {
    const result = await window.spalestudio.summarizeTerminalContext({
      text,
      sourceLabel: sessionName(sourceId),
    });
    const summary = summaryTextFromResult(result);
    if (!summary) return { ok: false, reason: 'error', detail: failureDetail(result) };
    pasteIntoTarget(targetId, summary);
    return { ok: true, mode: 'summary' };
  } catch (error) {
    return { ok: false, reason: 'error', detail: error instanceof Error ? error.message : undefined };
  }
}
