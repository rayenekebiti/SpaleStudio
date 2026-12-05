import type { Terminal } from '@xterm/xterm';
import { terminalComposerText } from './agent-session-input';
import { CONSENT_ACCEPT, CONSENT_TRUST } from '../../shared/agent-clis';

export type BusBusy = 'btw' | 'question' | 'agent';

function screenRows(term: Pick<Terminal, 'buffer' | 'rows'>): string[] {
  const buffer = term.buffer.active;
  const rows: string[] = [];
  for (let line = buffer.baseY; line < buffer.baseY + term.rows; line++) rows.push(buffer.getLine(line)?.translateToString(true) ?? '');
  while (rows.length && !rows[rows.length - 1].trim()) rows.pop();
  return rows;
}

export function btwOnScreen(term: Pick<Terminal, 'buffer' | 'rows'>): boolean {
  if (/^\/btw(?:\s|$)/.test(terminalComposerText(term))) return true;
  const rows = screenRows(term);
  return /Esc\s+to\s+close/.test(rows.slice(-6).join(' ')) && rows.some(row => /^\s+\/btw\s/.test(row));
}

const RULE = /^\s*[─━]{8,}\s*$/;

function composerOnScreen(rows: string[]): boolean {
  for (let at = 0; at + 2 < rows.length; at++) {
    if (!RULE.test(rows[at]) || !/^\s*[>❯]/.test(rows[at + 1])) continue;
    for (let below = at + 2; below < rows.length && below <= at + 14; below++) if (RULE.test(rows[below])) return true;
  }
  return false;
}

export function questionOnScreen(term: Pick<Terminal, 'buffer' | 'rows'>): boolean {
  const rows = screenRows(term);
  if (composerOnScreen(rows)) return false;
  if (rows.some(row => /^\s*❯\s*\d{1,2}\.\s+\S/.test(row))) return true;
  return rows.some(row => /^\s*❯\s*\S/.test(row)) && rows.some(row => CONSENT_TRUST.re.test(row) || CONSENT_ACCEPT.re.test(row));
}

const BANNER_RULE = /^\s*[─━]{2,}\s+(\S.*?)\s+[─━]+\s*$/;
const AGENT_PROMPT = /^\s*[^\s❯>!][^ ]{0,30} /;
const PROMPT = /^\s*[>❯!]/;

export function agentViewOnScreen(term: Pick<Terminal, 'buffer' | 'rows'>): boolean {
  const rows = screenRows(term);
  for (let at = 0; at + 2 < rows.length; at++) {
    const banner = BANNER_RULE.test(rows[at]);
    const agentPrompt = RULE.test(rows[at]) && AGENT_PROMPT.test(rows[at + 1]);
    if (!(banner && PROMPT.test(rows[at + 1])) && !agentPrompt) continue;
    for (let below = at + 2; below < rows.length && below <= at + 14; below++) if (RULE.test(rows[below])) return true;
  }
  return false;
}

export function busyOnScreen(term: Pick<Terminal, 'buffer' | 'rows'>): BusBusy | undefined {
  if (questionOnScreen(term)) return 'question';
  if (agentViewOnScreen(term)) return 'agent';
  if (btwOnScreen(term)) return 'btw';
  return undefined;
}

export type ClaudeView = 'main' | 'agent' | 'unknown';

export function viewOnScreen(term: Pick<Terminal, 'buffer' | 'rows'>): ClaudeView {
  if (agentViewOnScreen(term)) return 'agent';
  return composerOnScreen(screenRows(term)) ? 'main' : 'unknown';
}

const RENEW_MS = 20_000;
const SETTLE_MS = 700;

export function watchBusy(sessionId: string, term: Terminal, applies: () => boolean): () => void {
  const api = window.spalestudio;
  if (!api?.agentBusHold) return () => {};
  let held: BusBusy | null | undefined;
  let agentView: boolean | undefined;
  let leaving = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let renew: ReturnType<typeof setInterval> | undefined;
  const tell = (value: BusBusy | null) => { void api.agentBusHold!(sessionId, !!value, value ?? '').catch(() => {}); };
  const reading = (): { now: BusBusy | null | undefined; view: ClaudeView } => {
    if (!applies()) return { now: null, view: 'unknown' };
    const view = viewOnScreen(term);
    if (view === 'agent') agentView = true;
    if (view === 'agent' || (view === 'unknown' && agentView)) return { now: 'agent', view };
    if (questionOnScreen(term)) return { now: 'question', view };
    if (btwOnScreen(term)) return { now: 'btw', view };
    if (view === 'main') return { now: null, view };
    return { now: agentView === false ? null : undefined, view };
  };
  const check = () => {
    timer = undefined;
    const { now, view } = reading();
    if (now === undefined || now === held) { leaving = false; return; }
    if (held !== null && !now && !leaving && applies()) {
      leaving = true;
      timer = setTimeout(check, SETTLE_MS);
      return;
    }
    leaving = false;
    if (view === 'main' || !applies()) agentView = view === 'main' ? false : undefined;
    held = now;
    tell(now);
    if (renew) clearInterval(renew);
    renew = now ? setInterval(() => tell(held ?? null), RENEW_MS) : undefined;
  };
  const schedule = () => { timer ??= setTimeout(check, 100); };
  const parsed = term.onWriteParsed(schedule);
  schedule();
  return () => {
    parsed.dispose();
    if (timer) clearTimeout(timer);
    if (renew) clearInterval(renew);
  };
}
