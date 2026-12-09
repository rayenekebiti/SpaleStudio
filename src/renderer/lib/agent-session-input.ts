import type { TerminalSession } from '../../shared/types';
import type { Terminal } from '@xterm/xterm';
import { createTerminalExecutionIntent, type TerminalExecutionIntent } from './resource-client';
import {terminalInsertHeld} from './automation-terminal-insert-owner';

export function terminalComposerHasDraft(term: Pick<Terminal, 'buffer'> | undefined): boolean {
  return terminalComposerText(term) !== '';
}

export function terminalComposerText(term: Pick<Terminal, 'buffer'> | undefined): string {
  return terminalComposerAt(term)?.text ?? '';
}

/** The CLI's input line the cursor stands on: its text up to the cursor's row (a placeholder reads as empty), the
 *  buffer row it starts on and the column its text starts at. Null when the cursor is not on an input line: in a
 *  menu, a question, a search or the output. */
export interface TerminalComposer { text: string; row: number; column: number }
export function terminalComposerAt(term: Pick<Terminal, 'buffer'> | undefined): TerminalComposer | null {
  if (!term) return null;
  const buffer = term.buffer.active;
  const row = buffer.baseY + buffer.cursorY;
  let start = row;
  while (start > buffer.baseY && row - start < 8 && buffer.getLine(start)?.isWrapped) start--;
  const first = buffer.getLine(start)?.translateToString(true) ?? '';
  const marker = first.match(/^[ \t│┃]*[>❯›][ \t]?/) ?? first.match(/^[ \t]*┃[ \t]*/);
  if (!marker) return null;
  let markerLength = marker[0].length;
  if (first[markerLength - 1] === '\u203a' && /^[\u2800-\u28ff]$/u.test(first[markerLength] ?? '')
    && buffer.getLine(start)?.getCell?.(markerLength + 1)?.isDim()) markerLength++;
  const at = { row: start, column: markerLength };
  let content = first.slice(markerLength);
  for (let line = start + 1; line <= row; line++) content += '\n' + (buffer.getLine(line)?.translateToString(true) ?? '');
  content = content.replace(/[ \t]*[│┃][ \t]*$/, '').trim();
  if (!content) return { text: '', ...at };
  const atStart = start === row && buffer.cursorX <= markerLength;
  const placeholder = /^(?:Ask Codex to do anything|Ask anything(?:\.\.\.)?|Try ["“].+["”]|Implement \{feature\}|Find and fix a bug in @filename|Write tests for @filename|Improve documentation in @filename|Summarize recent commits|Explain this codebase)$/;
  const placeholderText = content.replace(/[\s\u2800-\u28ff]+$/u, '');
  return { text: atStart && placeholder.test(placeholderText) ? '' : content, ...at };
}

export class GuiInputRequests {
  private pending = new Map<string, { archiveId: string; digest: string; requestId: string; persisted: boolean }>();
  async request(sessionId: string, archiveId: string, text: string): Promise<string> {
    const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    const digest = Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
    const key = 'spale.gui-send.' + archiveId;
    let previous = this.pending.get(sessionId);
    {
      try {
        const raw = sessionStorage.getItem(key);
        const saved = raw && raw.length < 1024 ? JSON.parse(raw) : null;
        if (!raw && previous?.persisted) previous = undefined;
        if (saved?.archiveId === archiveId && typeof saved.digest === 'string'
          && /^[a-f0-9]{64}$/.test(saved.digest) && typeof saved.requestId === 'string'
          && /^[a-f0-9-]{36}$/.test(saved.requestId)) previous = { ...saved, persisted: true };
      } catch { }
    }
    if (previous?.archiveId === archiveId && previous.digest === digest) {
      this.pending.set(sessionId, previous); return previous.requestId;
    }
    const next = { archiveId, digest, requestId: crypto.randomUUID(), persisted: true };
    this.pending.set(sessionId, next);
    try { sessionStorage.setItem(key, JSON.stringify(next)); } catch { next.persisted = false; }
    return next.requestId;
  }
  complete(sessionId: string, requestId: string): void {
    const previous = this.pending.get(sessionId);
    if (previous?.requestId !== requestId) return;
    this.forget(sessionId, previous.archiveId);
  }
  forget(sessionId: string, archiveId?: string): void {
    const id = this.pending.get(sessionId)?.archiveId ?? archiveId;
    this.pending.delete(sessionId);
    if (id) { try { sessionStorage.removeItem('spale.gui-send.' + id); } catch { } }
  }
}
const requests = new GuiInputRequests();
const sending = new Set<string>();
export const forgetAgentGuiRequest = (sessionId: string, archiveId?: string): void => { requests.forget(sessionId, archiveId); terminalDrafts.delete(sessionId); };

export interface AgentGuiInputPorts {
  current(): TerminalSession | undefined;
  heldReason?(): string | undefined;
  admit?(intent: TerminalExecutionIntent, canContinue?: () => boolean): Promise<string>;
  release?(intent: TerminalExecutionIntent): Promise<void>;
  archiveId(): string | undefined;
  provider(): string | undefined;
  parserReady(): boolean;
  parsed(): Promise<void>;
  parsedSequence(): number | undefined;
  screen(): string | null;
  awaitingPrompt(screen: string, provider: string | undefined): boolean;
  list(): Promise<TerminalSession[]>;
  hasChildren(pid: number): Promise<boolean | null>;
  write(sessionId: string, archiveId: string, text: string, requestId: string, parsedSeq: number, operatorPrefix?: string, lease?: string): Promise<unknown>;
}

export async function sendAgentGuiInput(sessionId: string, text: string, ports: AgentGuiInputPorts,
  ledger: GuiInputRequests = requests, operatorPrefix?: string): Promise<void> {
  if (!text.trim()) return;
  if(terminalInsertHeld(sessionId))throw Error('A reviewed paste is finishing. Your message draft was kept.');
  if (sending.has(sessionId)) throw new Error('This send is still awaiting confirmation. Your draft was kept.');
  sending.add(sessionId);
  let intent: TerminalExecutionIntent | undefined;
  try {
    const original = ports.current();
    const originalPid = original?.pid;
    const originalProcess = original?.runtimeProcessId;
    const archiveId = ports.archiveId();
    const provider = ports.provider();
    const same = () => {
      const now = ports.current();
      return !!now?.isActive && now.id === sessionId && now.pid === originalPid
        && now.runtimeProcessId === originalProcess
        && ports.archiveId() === archiveId && ports.provider() === provider;
    };
    if (!original?.isActive || !archiveId || !ports.parserReady()) throw new Error('This agent is not ready. Open its terminal to continue.');
    if (!same()) throw new Error('The agent session changed. Your message is held in this terminal.');
    const ready = () => { const reason = ports.heldReason?.(); if (reason) throw new Error(reason); };
    ready();
    const requestId = await ledger.request(sessionId, archiveId, text);
    intent = createTerminalExecutionIntent('gui', text, operatorPrefix, requestId);
    const native = (await ports.list()).find(s => s.id === sessionId);
    if (!same() || !native?.isActive || native.archiveId !== archiveId
      || (originalPid !== undefined && originalPid > 0 && native.pid !== originalPid)) throw new Error('This CLI session has ended or changed. Your draft was kept.');
    if (native.type !== 'agent' && (!native.pid || await ports.hasChildren(native.pid) !== true)) {
      throw new Error('The CLI is no longer running in this terminal. Your draft was kept.');
    }
    ready();
    const lease = await ports.admit?.(intent, () => same() && !ports.heldReason?.());
    if (ports.admit && !lease) throw new Error('The message execution lease could not be confirmed. Your draft was kept.');
    ready();
    for (let attempt = 0; ; attempt++) {
      await ports.parsed();
      const screen = ports.screen();
      if (!same() || !ports.parserReady() || screen === null) throw new Error('The terminal is changing. Your draft was kept.');
      if (ports.awaitingPrompt(screen, provider)) throw new Error('The agent is waiting for a choice or permission. Answer that request or open its terminal first.');
      const parsedSeq = ports.parsedSequence();
      if (!Number.isSafeInteger(parsedSeq) || !parsedSeq || parsedSeq < 1) throw new Error('The current terminal output has not been confirmed. Open its terminal before sending.');
      ready();
      let acknowledgement: unknown;
      try {
        if(terminalInsertHeld(sessionId))throw Error('A reviewed paste is finishing. Your message draft was kept.');
        acknowledgement = await ports.write(sessionId, archiveId, text, requestId, parsedSeq, operatorPrefix, lease);
      } catch (error) {
        const message = String((error as Error)?.message ?? error);
        const stale = message.startsWith('GUI_WITNESS_STALE:')
          || message === 'The terminal changed before delivery. Review its latest output and retry; your draft was kept.';
        if (!stale) throw error;
        if (attempt >= 4) throw new Error('The terminal is still updating. Your message was kept; retry when its prompt is ready.');
        await new Promise<void>(resolve => setTimeout(resolve, 40));
        continue;
      }
      if (!acknowledgement || typeof acknowledgement !== 'object' || !('ok' in acknowledgement) || acknowledgement.ok !== true) {
        throw new Error('The send could not be confirmed. Your draft was kept; check the terminal before retrying.');
      }
      break;
    }
    ledger.complete(sessionId, requestId);
  } finally {
    if (intent && ports.admit) await ports.release?.(intent).catch(error => console.warn('[resources] message lease cleanup failed:', error));
    sending.delete(sessionId);
  }
}

export interface StudioTerminalDraft {
  archiveId?: string;
  text: string;
  cursor: number;
  status: string;
  sending: boolean;
}
const draftListeners = new WeakMap<StudioTerminalDraft, Set<() => void>>();
export function subscribeStudioTerminalDraft(draft: StudioTerminalDraft, listener: () => void): () => void {
  let listeners = draftListeners.get(draft);
  if (!listeners) { listeners = new Set(); draftListeners.set(draft, listeners); }
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
function notifyStudioTerminalDraft(draft: StudioTerminalDraft): void {
  for (const listener of draftListeners.get(draft) ?? []) listener();
}
const terminalDrafts = new Map<string, StudioTerminalDraft>();
export function studioTerminalDraft(sessionId: string): StudioTerminalDraft {
  let draft = terminalDrafts.get(sessionId);
  if (!draft) { draft = { text: '', cursor: 0, status: '', sending: false }; terminalDrafts.set(sessionId, draft); }
  return draft;
}
const DRAFT_EDIT_KEYS = new Set([
  '\x7f', '\b', '\x1b[3~', '\x15', '\x0b', '\x01', '\x05',
  '\x1b[D', '\x1b[C', '\x1b[H', '\x1b[F', '\x1b[1~', '\x1b[4~', '\x1bOH', '\x1bOF',
]);

const DRAFT_IMAGE = /(?:"[^"\r\n]+\.(?:png|jpe?g|gif|webp|bmp|avif)"|(?:[A-Za-z]:[\\/]|\\\\|\/)[^\s"'\r\n]*\.(?:png|jpe?g|gif|webp|bmp|avif))/gi;

export function draftDisplay(text: string, cursor: number): { text: string; cursor: number } {
  DRAFT_IMAGE.lastIndex = 0;
  let out = '';
  let last = 0;
  let shown = 0;
  let mapped: number | null = null;
  for (const m of text.matchAll(DRAFT_IMAGE)) {
    const at = m.index ?? 0;
    const label = `[Image #${++shown}]`;
    if (mapped === null && cursor <= at) mapped = out.length + (cursor - last);
    out += text.slice(last, at) + label;
    if (mapped === null && cursor <= at + m[0].length) mapped = out.length;
    last = at + m[0].length;
  }
  out += text.slice(last);
  if (mapped === null) mapped = out.length - (text.length - cursor);
  return { text: out, cursor: Math.max(0, Math.min(out.length, mapped)) };
}

export function editStudioTerminalDraft(draft: StudioTerminalDraft, data: string): 'submit' | 'handled' | 'raw' {
  if (draft.sending && data === '\x03') return 'raw';
  if (!draft.text && DRAFT_EDIT_KEYS.has(data)) return 'raw';
  if (draft.sending) { draft.status = 'Sending. Your current message is awaiting confirmation.'; return 'handled'; }
  if (data === '\r') return draft.text.trim() ? 'submit' : 'raw';
  if (data === '\x03') { draft.text = ''; draft.cursor = 0; draft.status = ''; return 'raw'; }
  const points = Array.from(draft.text);
  const before = Array.from(draft.text.slice(0, draft.cursor)).length;
  let at = before;
  if (data === '\x1b[D') at = Math.max(0, before - 1);
  else if (data === '\x1b[C') at = Math.min(points.length, before + 1);
  else if (['\x01', '\x1b[H', '\x1b[1~', '\x1bOH'].includes(data)) at = 0;
  else if (['\x05', '\x1b[F', '\x1b[4~', '\x1bOF'].includes(data)) at = points.length;
  else if (data === '\x7f' || data === '\b') { if (before) { points.splice(before - 1, 1); at--; } }
  else if (data === '\x1b[3~') points.splice(before, 1);
  else if (data === '\x15') { points.splice(0, before); at = 0; }
  else if (data === '\x0b') points.splice(before);
  else {
    const value = data.startsWith('\x1b[200~') && data.endsWith('\x1b[201~') ? data.slice(6, -6).replace(/\r\n?/g, '\n') : data;
    if (/[\x00-\x08\x0b-\x1f\x7f-\x9f]/.test(value)) {
      if (/^\x1b\[[AB]$/.test(data)) { draft.status = 'Use the terminal draft to edit your next message.'; return 'handled'; }
      return 'raw';
    }
    const next = points.slice(0, before).join('') + value + points.slice(before).join('');
    if (new TextEncoder().encode(next).length > 15 * 1024) { draft.status = 'Message held: the terminal draft limit is 15 KB.'; return 'handled'; }
    points.splice(before, 0, ...Array.from(value)); at += Array.from(value).length;
  }
  draft.text = points.join(''); draft.cursor = points.slice(0, at).join('').length; draft.status = '';
  return 'handled';
}

export async function sendStudioTerminalInput(sessionId: string, label: string, draft: StudioTerminalDraft,
  ports: AgentGuiInputPorts, ledger?: GuiInputRequests): Promise<void> {
  if (!draft.text.trim() || draft.sending) return;
  const archive = ports.archiveId();
  if (draft.archiveId && archive !== draft.archiveId) {
    draft.status = 'The agent session changed. Your message is held in this terminal.'; return;
  }
  if (archive) draft.archiveId = archive;
  const body = draft.text;
  const operatorPrefix = body.startsWith('/') ? undefined : '[Operator -> ' + label.replace(/[\r\n\x00-\x1f]/g, ' ') + ']: ';
  const wire = (operatorPrefix ?? '') + body;
  draft.sending = true; draft.status = 'Sending...';
  try {
    notifyStudioTerminalDraft(draft);
    await sendAgentGuiInput(sessionId, wire, ports, ledger, operatorPrefix);
    draft.text = ''; draft.cursor = 0; draft.status = 'Sent as Operator.';
  } catch (error) {
    draft.status = 'Held: ' + String((error as Error)?.message ?? error) + ' Press Enter to retry this message.';
  } finally { draft.sending = false; notifyStudioTerminalDraft(draft); }
}
