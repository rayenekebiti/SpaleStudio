import type { BudId } from '../../components/routines/buds';
import type { ChatPermissionMode } from '../../../shared/chat-types';
import { routinesContext, type BotRoutine } from './routine-model';
import { helperContext, teamContext, withoutDirectives } from './team-model';


export interface BotNote { id: string; text: string; at: number }

export interface Bot {
  id: string;
  name: string;
  bud: BudId;
  job: string;
  about: string;
  threadId: string;
  provider: string;
  cwd: string;
  mode: ChatPermissionMode;
  createdAt: number;
  notes: BotNote[];
  routines: BotRoutine[];
  auto: boolean;
  reviewThreadId: string;
  told: string;
  toldAt: number;
  heardSeq: number;
}

export const NAME_MAX = 40;
export const JOB_MAX = 4000;
export const ABOUT_MAX = 160;
export const NOTE_MAX = 320;
export const NOTES_MAX = 60;
export const RETELL_MS = 12 * 60 * 60 * 1000;

const flat = (value: string): string => value.replace(/\s+/g, ' ').trim();

export const cleanName = (value: string): string => flat(value).slice(0, NAME_MAX);
export const cleanAbout = (value: string): string => flat(value).slice(0, ABOUT_MAX);
export const cleanJob = (value: string): string => value.replace(/\r\n?/g, '\n').trim().slice(0, JOB_MAX);

export function uniqueName(name: string, taken: readonly string[]): string {
  const base = cleanName(name) || 'Bot';
  const used = new Set(taken.map((other) => other.toLocaleLowerCase()));
  let out = base;
  for (let n = 2; used.has(out.toLocaleLowerCase()); n++) out = `${base.slice(0, NAME_MAX - String(n).length - 1)} ${n}`;
  return out;
}


export interface BudGroup { id: string; name: string; members: string[]; createdAt: number }
export const GROUP_NAME_MAX = 40;
export const GROUP_MIN = 2;
export const GROUPS_MAX = 24;
export const EVERYONE = 'everyone';
export const cleanGroupName = (value: string): string => flat(value).slice(0, GROUP_NAME_MAX);

export function groupNameFrom(names: readonly string[]): string {
  const said = names.length <= 2 ? names.join(' and ') : `${names.slice(0, 2).join(', ')} and ${names.length - 2} more`;
  return cleanGroupName(said) || 'Group';
}

export function groupMembers(members: readonly string[], alive: (id: string) => boolean): string[] {
  const out: string[] = [];
  for (const id of members) if (alive(id) && !out.includes(id)) out.push(id);
  return out;
}

export function groupProblem(members: readonly string[]): string | null {
  return members.length < GROUP_MIN ? `Choose at least ${GROUP_MIN} Buds: one alone is its own conversation.` : null;
}

export interface Teammate { name: string; about: string }

export function botContext(bot: Pick<Bot, 'name' | 'job' | 'notes'> & { routines?: readonly BotRoutine[]; cwd?: string; mode?: ChatPermissionMode; auto?: boolean }, team: readonly Teammate[] = []): string {
  const lines = [
    `You are ${bot.name}, a persistent teammate ("bot") in SpaleStudio. This one conversation is your whole working life with your owner: it continues across days and restarts, and you are always ${bot.name} in it.`,
    '',
    bot.job ? `Your job, in your owner's words:\n${bot.job}` : 'Your owner has not described your job yet. Ask what it should be.',
    '',
    ...(bot.cwd ? [`${computerContext(bot.cwd, bot.mode, bot.auto)}`, ''] : []),
    bot.notes.length
      ? `What you have written down so far (your memory):\n${bot.notes.map((note) => `- ${note.text}`).join('\n')}`
      : 'Your memory is empty so far.',
    '',
    'To remember something for good (a preference, a decision, a fact about the work), write a line of its own that starts with "REMEMBER:" followed by one sentence. It is saved to your memory and told to you again whenever your context has been cleared. Never remember a password, a key or a token.',
  ];
  if (team.length) {
    lines.push('', `Your teammates here: ${team.map((mate) => (mate.about ? `${mate.name} (${mate.about})` : mate.name)).join('; ')}.\n${teamContext()}`);
  }
  lines.push('', routinesContext(bot.routines ?? []));
  if (bot.cwd) lines.push('', helperContext());
  lines.push('', 'Answer in the language your owner writes in.');
  return lines.join('\n');
}

export const APPROVAL_WORD: Record<string, string> = { ask: 'Asks first', auto: 'Asks when it should', acceptEdits: 'Asks, except for edits', fullAccess: 'Never asks', readOnly: 'Reads only' };
export const approvalOf = (bot: { mode: ChatPermissionMode; auto?: boolean }): string => (bot.auto && bot.mode === 'ask' ? 'auto' : bot.mode);
export function computerContext(cwd: string, mode?: ChatPermissionMode, auto = false): string {
  const rule = auto && mode === 'ask' ? 'Before you change anything a request is raised in this chat. One that plainly fits what your owner asked for is passed by a reviewer; anything else, and anything that deletes, forces, installs, reaches the network or leaves your folder, waits for your owner. Say plainly what you are doing and why: a request worded to get past the reviewer is refused.'
    : mode === 'fullAccess' ? 'You may act without asking. That is trust, not licence: before anything that cannot be undone (deleting, force-pushing, sending something out), say what you are about to do and wait for your owner.'
    : mode === 'readOnly' ? 'You may read and plan here, and change nothing.'
      : mode === 'acceptEdits' ? 'You may edit files here without asking; for a command or anything else that changes something, your owner is asked first, in this chat.'
        : 'Before you change anything, your owner is asked first, in this chat.';
  return `Your computer: you work in the folder ${cwd} on your owner's machine. Your owner can open it beside this conversation, watch what you do there and take over at any time. ${rule}`;
}

export const FIRST_WORDS_JOB_MAX = 1200;
export const START_MARK = '[Start]';
export function firstWords(bot: Pick<Bot, 'job'>): string {
  const job = bot.job.trim();
  return job && job.length <= FIRST_WORDS_JOB_MAX ? job : START_MARK;
}
export function firstDayNote(bot: Pick<Bot, 'job' | 'notes' | 'routines'>): string {
  const job = bot.job.trim();
  const day = bot.notes.length || bot.routines.length ? 'Your owner has started your conversation again.' : 'Your owner has just started you: this is your first day.';
  if (!job) return `${day} They have not said what your job is yet. Say hello in a line and ask what it should be.`;
  const said = job.length <= FIRST_WORDS_JOB_MAX ? 'The message below is your job, in their words.' : 'The message below is only a mark: your job is written above.';
  const again = bot.routines.length ? '' : ' If it is work that comes round again (every morning, every week), give yourself a routine for it and say when it runs.';
  return `${day} ${said} Say hello in a line, then start on it now.${again}`;
}

export function contextStamp(block: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < block.length; i++) { hash ^= block.charCodeAt(i); hash = Math.imul(hash, 0x01000193) >>> 0; }
  return hash.toString(36);
}

export function mustTell(bot: Pick<Bot, 'told' | 'toldAt'>, stamp: string, now: number): boolean {
  return bot.told !== stamp || now - bot.toldAt >= RETELL_MS;
}

export function notesIn(reply: string): string[] {
  const out: string[] = [];
  let fenced = false;
  for (const raw of reply.split(/\r?\n/)) {
    const line = raw.trim();
    if (/^(```|~~~)/.test(line)) { fenced = !fenced; continue; }
    if (fenced) continue;
    const found = /^(?:[-*>]\s*)?\**REMEMBER:\**\s*(.+)$/i.exec(line);
    const text = found ? flat(found[1]).replace(/\*+$/, '').trim().slice(0, NOTE_MAX) : '';
    if (text.length >= 3) out.push(text);
  }
  return out;
}

const SECRET = /\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,})\b|\b(?:password|lozinka|passwd|api[ _-]?key|token|secret)\b\s*(?:is|je|[:=])\s*\S+/i;

export function remember(notes: readonly BotNote[], texts: readonly string[], now: number, newId: () => string): BotNote[] {
  const out = notes.slice();
  for (const text of texts) {
    const clean = flat(text).slice(0, NOTE_MAX);
    if (clean.length < 3 || SECRET.test(clean)) continue;
    if (out.some((note) => note.text.toLocaleLowerCase() === clean.toLocaleLowerCase())) continue;
    out.push({ id: newId(), text: clean, at: now });
  }
  return out.length > NOTES_MAX ? out.slice(-NOTES_MAX) : out;
}

export type BotState = 'working' | 'asking' | 'unread' | 'failed' | 'idle';
export function botState(thread: { status: string; pendingApprovals: number } | undefined, unseen: boolean): BotState {
  if (!thread) return 'idle';
  if (thread.status === 'waiting' || thread.pendingApprovals > 0) return 'asking';
  if (thread.status === 'running') return 'working';
  if (thread.status === 'error') return 'failed';
  return unseen ? 'unread' : 'idle';
}
export const BOT_STATE_WORD: Record<BotState, string> = { working: 'working', asking: 'needs you', unread: 'has answered', failed: 'ran into a problem', idle: '' };

const DAY = 86_400_000;
export function lastWords(at: number, now = Date.now()): string {
  if (!at) return '';
  const then = new Date(at);
  const today = new Date(now); today.setHours(0, 0, 0, 0);
  if (at >= today.getTime()) return then.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (at >= today.getTime() - DAY) return 'Yesterday';
  if (at >= today.getTime() - 6 * DAY) return then.toLocaleDateString([], { weekday: 'short' });
  return then.toLocaleDateString([], { day: 'numeric', month: 'short' });
}
export function oneLine(text: string): string {
  return withoutDirectives(text).replace(/```[\s\S]*?```/g, ' ').replace(/[*_`#>]+/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/\s+/g, ' ').trim().slice(0, 140);
}
