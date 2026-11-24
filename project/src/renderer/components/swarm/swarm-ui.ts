import type { SwarmAgentStatus, SwarmMessageType, SwarmTaskStatus } from '../../lib/swarm/types';
import { freshTokens, speedLabel, speedTitle, sumUsage, swarmSpeed, usageSides, type UsageParts } from '../../lib/swarm/usage';
import { AGENT_CLI_BY_ID } from '../../../shared/agent-clis';
import { WORKING_TEXT, activityTextForDisplay, isCliChatter, isGlyphNoise, plainInk } from '../../lib/swarm/activity-text';
export { plainInk };
import { normalizePath } from '../../lib/swarm/scope';
import type { ProviderState } from '../../lib/resource-provider';
import { IDLE_FINISH_TEXT } from '../../lib/swarm/lifecycle';


export interface AgentLiveness {
  sessionId?: string;
  status: SwarmAgentStatus;
  activityText?: string;
  scheduling?: 'queued' | 'admitted' | 'parked';
  resourceReason?: string;
  providerState?: ProviderState | null;
  providerReason?: string;
  startedAt?: number;
  finishedAt?: number;
}

export function isAgentLive(a: AgentLiveness): boolean {
  return !!a.sessionId && a.status !== 'done' && a.status !== 'error';
}

export type ShownAgentStatus = SwarmAgentStatus | ProviderState | 'queued' | 'parked';
export function shownAgentStatus(a: AgentLiveness): ShownAgentStatus {
  if (isAgentLive(a) && a.providerState) return a.providerState;
  if (a.status === 'running' && isAgentLive(a)) return 'running';
  if (a.scheduling === 'queued') return 'queued';
  if (a.scheduling === 'parked') return 'parked';
  if (a.status === 'standby' || a.status === 'spawning') return a.status;
  if (isAgentLive(a)) return a.status;
  return a.status === 'error' ? 'error' : 'done';
}

export function tileStatusLabel(a: AgentLiveness & { status: SwarmAgentStatus }, savedHistory: boolean): string {
  if (a.status === 'error') return 'Could not resume';
  const shown = shownAgentStatus(a);
  if (shown === 'queued') return 'Waiting for resources';
  if (savedHistory && shown !== 'parked') return 'Saved history';
  return String(shown).replaceAll('-', ' ');
}

export type AgentWorkKind = 'working' | 'waiting-task' | 'waiting-resume' | 'halted';

export interface AgentWorkState {
  kind: AgentWorkKind;
  label?: string;
  text: string;
}

export function agentWorkState(a: AgentLiveness, taskTitle?: string): AgentWorkState {
  if (isAgentLive(a) && a.providerState) return { kind: 'waiting-task', label: a.providerState === 'rate-limited' ? 'RATE LIMITED' : 'AWAITING INPUT', text: a.providerReason || (a.providerState === 'rate-limited' ? 'Provider limit reached; resume when available' : 'Open the terminal to continue') };
  if(a.scheduling==='queued') return {kind:'waiting-task',label:'QUEUED',text:a.resourceReason || 'Starts when resources are available'};
  if(a.scheduling==='parked') return isAgentLive(a)
    ? {kind:'waiting-task',label:'WAITING',text:a.resourceReason || 'CLI open, waiting for admitted work'}
    : {kind:'waiting-task',label:'ON DISK',text:'Checkpoint saved; starts with the next handoff'};
  const text = activityTextForDisplay(a.activityText);
  const title = taskTitle?.trim();
  if (a.status === 'spawning') return { kind: 'working', text: text || 'starting...' };
  if (!isAgentLive(a)) {
    if (a.status === 'error') return { kind: 'halted', label: 'HALTED', text: text || '' };
    if (a.status === 'standby') return { kind: 'waiting-task', label: 'STANDBY', text: 'Starts with its first task' };
    if (title) return { kind: 'waiting-resume', label: 'WAITING TO RESUME', text: title };
    return { kind: 'waiting-task', label: 'WAITING FOR THE NEXT TASK', text: text && text !== IDLE_FINISH_TEXT ? text : '' };
  }
  return { kind: 'working', text: title || text || (a.status === 'running' ? 'working…' : 'idle') };
}

export function agentWorkLine(a: AgentLiveness, taskTitle?: string): string {
  const s = agentWorkState(a, taskTitle);
  if (s.kind === 'waiting-resume') return `Waiting to resume: ${s.text}`;
  if (s.kind === 'waiting-task') return s.text || IDLE_FINISH_TEXT;
  if (s.kind === 'halted') return s.text || 'Halted';
  return s.text;
}

export function agentClock(a: AgentLiveness, now: number): string | null {
  if (!isAgentLive(a)) return a.finishedAt ? `done ${elapsed(a.finishedAt, now)} ago` : null;
  return a.startedAt ? elapsed(a.startedAt, now) : null;
}

export function statusColor(status: ShownAgentStatus): string {
  switch (status) {
    case 'spawning':
    case 'rate-limited':
    case 'awaiting-input':
    case 'queued': return 'var(--warning)';
    case 'running': return 'var(--success)';
    case 'done': return 'var(--info)';
    case 'error': return 'var(--danger)';
    default: return 'var(--text-quaternary)';
  }
}

export function elapsed(from: number, to: number): string {
  const seconds = Math.floor(Math.max(0, to - from) / 1000);
  const minutes = Math.floor(seconds / 60);
  if (minutes >= 60) return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
  return minutes > 0 ? `${minutes}m ${String(seconds % 60).padStart(2, '0')}s` : `${seconds}s`;
}

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const AGE_UNITS: ReadonlyArray<{ upTo: number; size: number; word: string }> = [
  { upTo: HOUR, size: MINUTE, word: 'm' },
  { upTo: 2 * DAY, size: HOUR, word: 'h' },
  { upTo: 14 * DAY, size: DAY, word: 'd' },
  { upTo: 90 * DAY, size: 7 * DAY, word: 'w' },
  { upTo: 730 * DAY, size: 30 * DAY, word: 'mo' },
  { upTo: Infinity, size: 365 * DAY, word: 'y' },
];

export function ago(ts: number, now: number = Date.now()): string {
  const age = (now - ts) / 1000;
  if (!Number.isFinite(age) || age < MINUTE) return 'just now';
  const unit = AGE_UNITS.find((u) => age < u.upTo) ?? AGE_UNITS[AGE_UNITS.length - 1];
  return `${Math.floor(age / unit.size)}${unit.word} ago`;
}

export function clock(ts: number): string {
  return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
}

export function dayOf(ts: number): string {
  return new Date(ts).toLocaleDateString([], { month: 'short', day: 'numeric' });
}

export function relativeCwd(cwd: string | undefined, root: string | undefined): string | null {
  if (!cwd || !root) return null;
  const folders = (path: string) => normalizePath(path).split('/').filter(Boolean);
  const inside = folders(cwd);
  const base = folders(root);
  const within = base.every((name, i) => name.toLowerCase() === inside[i]?.toLowerCase());
  if (within) return inside.slice(base.length).join('/') || '.';
  return inside[inside.length - 1] ?? cwd;
}

export function shortName(p: string): string {
  return p.split(/[\\/]/).filter(Boolean).pop() ?? '';
}

export const MESSAGE_META: Record<SwarmMessageType, { label: string; tone: string }> = {
  resource_yield: { label: 'CHECKPOINT', tone: 'var(--text-secondary)' },
  message: { label: 'MSG', tone: 'var(--accent)' },
  escalation: { label: 'ESC', tone: 'var(--danger)' },
  worker_done: { label: 'DONE', tone: 'var(--success)' },
  swarm_complete: { label: 'COMPLETE', tone: 'var(--success)' },
  status: { label: 'INFO', tone: 'var(--warning)' },
};

export const TASK_META: Record<SwarmTaskStatus, { label: string; tone: string }> = {
  open: { label: 'Open', tone: 'var(--text-quaternary)' },
  assigned: { label: 'Assigned', tone: 'var(--accent)' },
  planning: { label: 'Planning', tone: 'var(--info)' },
  building: { label: 'Building', tone: 'var(--success)' },
  review: { label: 'Review', tone: 'var(--warning)' },
  done: { label: 'Done', tone: 'var(--success)' },
  blocked: { label: 'Blocked', tone: 'var(--danger)' },
  cancelled: { label: 'Cancelled', tone: 'var(--text-quaternary)' },
};

export function truncate(s: string, n: number): string {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t;
}

const LIFECYCLE_WORDS = new Set(['closed', 'close', 'done', 'complete', 'completed', 'finished', 'stopped', 'stop', 'halted', 'halt', 'ended', 'idle', 'waiting', 'ready', 'working', 'starting', 'standby']);

export function compactCount(n: number): string {
  if (!Number.isFinite(n) || n < 0) return '0';
  if (n < 1000) return String(Math.round(n));
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`;
  return `${(n / 1_000_000).toFixed(1)}M`;
}

export { freshTokens, speedLabel, speedTitle, sumUsage, swarmSpeed, usageSides, type UsageParts };

const count = (n: unknown): number => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : 0);

export function usageLine(u: UsageParts | undefined): string | null {
  const fresh = freshTokens(u);
  if (!u || fresh <= 0) return null;
  return `${compactCount(fresh)} tok · ${compactCount(count(u.output))} out`;
}

export function cachedNote(u: UsageParts | undefined): string | null {
  const read = count(u?.cacheRead);
  return read > 0 ? `+${compactCount(read)} cached` : null;
}

export function usageTitle(u: UsageParts | undefined, whose: 'agent' | 'swarm' = 'agent'): string {
  const fresh = freshTokens(u);
  const out = count(u?.output);
  const read = count(u?.cacheRead);
  const lines = [`${compactCount(fresh)} new tokens: ${compactCount(out)} generated, ${compactCount(fresh - out)} new input and cache writes`];
  if (read > 0) lines.push(`Not counted: ${compactCount(read)} re-read from cache (the context each call carries again), ${compactCount(fresh + read)} processed in all`);
  lines.push(whose === 'swarm' ? "Since this swarm was made, from each CLI's own session log" : "From the CLI's own session log");
  return lines.join('\n');
}

export function swarmUsageTitle(agents: ReadonlyArray<{ agentType: string; usage?: UsageParts }>, speed: number | null): string {
  const all = sumUsage(agents.map((a) => a.usage));
  const sides = usageSides(all);
  const lines = [
    `${compactCount(sides.input)} in: ${compactCount(count(all.input))} new input, ${compactCount(count(all.cacheWrite))} written to the cache`,
    `${compactCount(sides.output)} out: generated, thinking included`,
  ];
  if (all.cacheRead > 0) lines.push(`Not counted: ${compactCount(all.cacheRead)} re-read from cache (the context each call carries again), ${compactCount(all.fresh + all.cacheRead)} processed in all`);
  const byCli = new Map<string, UsageParts[]>();
  for (const a of agents) if (a.usage && freshTokens(a.usage) > 0) byCli.set(a.agentType, [...(byCli.get(a.agentType) ?? []), a.usage]);
  if (byCli.size > 1) lines.push([...byCli].map(([cli, list]) => {
    const one = usageSides(sumUsage(list));
    return `${AGENT_CLI_BY_ID[cli]?.name ?? cli}: ${compactCount(one.input)} in, ${compactCount(one.output)} out`;
  }).join(' · '));
  if (speed !== null) lines.push(`${speed} tok/s: generation speed, the median across these agents`);
  lines.push("Since this swarm was made, from each CLI's own session log");
  return lines.join('\n');
}

export function speaks(said: string | undefined, state: string): boolean {
  if (said && isGlyphNoise(said)) return false;
  const t = (said ?? '').trim().replace(/[.…!]+$/, '').toLowerCase();
  if (!t) return false;
  if (t === state) return false;
  return !LIFECYCLE_WORDS.has(t);
}

export function isWholeSentence(line: string | undefined): boolean {
  const t = (line ?? '').replace(/\s+/g, ' ').trim();
  if (!t || isCliChatter(t) || isGlyphNoise(t)) return false;
  if (/\.\.\.$/.test(t)) return false;
  if (/[,;:(\[{\-–—/\\]$/.test(t)) return false;
  if (/[.!?…]["')\]]*$/.test(t)) return true;
  if (/^[a-z]/.test(t)) return false;
  return t.split(' ').length >= 5;
}

export function cardActivityCaption(text: string, state: string, fromTerminal = false): string {
  if (!speaks(text, state)) return '';
  const caption = fromTerminal && !isWholeSentence(text) ? WORKING_TEXT : text;
  return speaks(caption, state) ? caption : '';
}

export interface BubbleText { headline: string; sentence: string }

export function bubbleText(content: string, max = { headline: 80, sentence: 160 }): BubbleText | null {
  const raw = content.replace(/\r\n?/g, '\n').trim();
  if (!raw) return null;
  const lead = /^\s*(?:\*\*|__)([^*\n]+?)(?:\*\*|__)\s*[:.—-]?\s*/.exec(raw);
  let headline: string;
  let rest: string;
  if (lead) { headline = lead[1].trim(); rest = raw.slice(lead[0].length); }
  else {
    const lines = plainInk(raw).split('\n').map((l) => l.trim()).filter((l) => l && !isCliChatter(l));
    if (lines.length === 0) return null;
    headline = lines[0]; rest = lines.slice(1).join(' ');
  }
  headline = truncate(plainInk(headline), max.headline);
  if (headline.length < 3) return null;
  const body = plainInk(rest).split('\n').map((l) => l.trim()).filter((l) => l && !isCliChatter(l)).join(' ');
  const first = /^.*?[.!?…]["')\]]*(?=\s|$)/.exec(body)?.[0] ?? body;
  const sentence = isWholeSentence(first) ? truncate(first, max.sentence) : '';
  return { headline, sentence };
}
