import { create } from 'zustand';
import type { ChatPermissionMode } from '../../../shared/chat-types';
import type { BudId } from '../../components/routines/buds';
import { chatCapable, chatDefaultConfig, useChatStore } from '../../stores/chat-store';
import { addOutgoingTransform, contextStampOf, withContext } from '../chat-outgoing';
import { openSpaleChat } from '../open-spale-chat';
import { useToastStore } from '../../stores/toast-store';
import {
  ROUTINES_MAX, afterRun, dueRoutines, nextRun, parseWhen, routineName, routineNamed, routinesIn, runText, whenFromCadence, whenWords,
  type BotRoutine, type When,
} from './routine-model';
import { answerTo, deliveryRef } from '../group-chat-model';
import { ASK_DEPTH_MAX, HELPERS_MAX, answerText, askText, asksIn, helperResultText, helperText, helpersIn, mayAsk, withoutDirectives, type Asked, type Helper } from './team-model';
import { allowOnce, neverAuto, reviewModel, reviewPrompt, starterOf, verdictOf, type AskedAction, type AutoNote } from './approval-model';
import { visibleText } from '../chat-outgoing';
import {
  EVERYONE, GROUPS_MAX, botContext, cleanAbout, cleanGroupName, cleanJob, cleanName, contextStamp, firstDayNote, firstWords, groupMembers, groupNameFrom, groupProblem, mustTell, notesIn, remember, uniqueName,
  type Bot, type BudGroup, type Teammate,
} from './bot-model';


const STORAGE_KEY = 'spale.bots.v1';

interface Saved {
  bots: Record<string, Bot>; order: string[];
  hidden: Record<string, true>;
  groups: Record<string, BudGroup>; groupOrder: string[];
}
export type BotSheet = { mode: 'edit'; id: string } | null;
export interface BotsState extends Saved {
  sheet: BotSheet;
  openSheet: (sheet: BotSheet) => void;
  room: string | null;
  helpers: Helper[];
  autoNotes: Record<string, AutoNote[]>;
}

const MODES: readonly ChatPermissionMode[] = ['ask', 'acceptEdits', 'fullAccess', 'readOnly'];
const text = (value: unknown, limit: number): string => (typeof value === 'string' ? value.slice(0, limit) : '');

function readBot(raw: unknown): Bot | null {
  const b = (raw ?? {}) as Record<string, unknown>;
  if (typeof b.id !== 'string' || !b.id || typeof b.name !== 'string' || !cleanName(b.name)) return null;
  return {
    id: b.id, name: cleanName(b.name), bud: (typeof b.bud === 'string' ? b.bud : 'cappy') as BudId,
    job: cleanJob(text(b.job, 8000)), about: cleanAbout(text(b.about, 400)),
    threadId: text(b.threadId, 200), provider: text(b.provider, 64), cwd: text(b.cwd, 1024),
    mode: MODES.includes(b.mode as ChatPermissionMode) ? b.mode as ChatPermissionMode : 'ask',
    createdAt: Number(b.createdAt) || 0,
    notes: Array.isArray(b.notes) ? b.notes.filter((n): n is { id: string; text: string; at: number } => !!n && typeof n.id === 'string' && typeof n.text === 'string').map((n) => ({ id: n.id, text: n.text.slice(0, 400), at: Number(n.at) || 0 })) : [],
    routines: Array.isArray(b.routines) ? b.routines.map(readRoutine).filter((r): r is BotRoutine => !!r).slice(0, ROUTINES_MAX) : [],
    auto: b.auto === true, reviewThreadId: text(b.reviewThreadId, 200),
    told: text(b.told, 32), toldAt: Number(b.toldAt) || 0, heardSeq: Number(b.heardSeq) || 0,
  };
}

const whole = (value: unknown, least: number, most: number): number | null => (typeof value === 'number' && Number.isInteger(value) && value >= least && value <= most ? value : null);
function readWhen(raw: unknown): When | null {
  const w = (raw ?? {}) as Record<string, unknown>;
  if (w.kind === 'every') { const minutes = whole(w.minutes, 5, 100_000); return minutes === null ? null : { kind: 'every', minutes }; }
  if (w.kind === 'once') return typeof w.atMs === 'number' && Number.isFinite(w.atMs) ? { kind: 'once', atMs: w.atMs } : null;
  const at = whole(w.at, 0, 1439);
  if (at === null) return null;
  if (w.kind === 'monthly') { const day = whole(w.day, 1, 31); return day === null ? null : { kind: 'monthly', day, at }; }
  if (w.kind !== 'daily') return null;
  const days = Array.isArray(w.days) ? [...new Set(w.days.filter((d): d is number => whole(d, 0, 6) !== null))].sort() : undefined;
  return days?.length ? { kind: 'daily', at, days } : { kind: 'daily', at };
}
function readRoutine(raw: unknown): BotRoutine | null {
  const r = (raw ?? {}) as Record<string, unknown>;
  const when = readWhen(r.when);
  const instruction = text(r.instruction, 1200).trim();
  if (!when || typeof r.id !== 'string' || !instruction) return null;
  return {
    id: r.id, name: text(r.name, 80) || routineName(instruction), instruction, when, enabled: r.enabled !== false,
    createdAt: Number(r.createdAt) || 0, nextAt: typeof r.nextAt === 'number' ? r.nextAt : null, lastAt: typeof r.lastAt === 'number' ? r.lastAt : null,
  };
}

function readGroup(raw: unknown, bots: Readonly<Record<string, Bot>>): BudGroup | null {
  const g = (raw ?? {}) as Record<string, unknown>;
  if (typeof g.id !== 'string' || !g.id || g.id === EVERYONE || !Array.isArray(g.members)) return null;
  const members = groupMembers(g.members.filter((id): id is string => typeof id === 'string'), (id) => id in bots);
  if (groupProblem(members)) return null;
  return { id: g.id, name: cleanGroupName(text(g.name, 200)) || groupNameFrom(members.map((id) => bots[id].name)), members, createdAt: Number(g.createdAt) || 0 };
}

const NOTHING: Saved = { bots: {}, order: [], hidden: {}, groups: {}, groupOrder: [] };
function load(): Saved {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    const saved = raw ? JSON.parse(raw) as { bots?: Record<string, unknown>; order?: unknown; hidden?: unknown; groups?: unknown; groupOrder?: unknown } : null;
    if (!saved?.bots) return { ...NOTHING };
    const bots: Record<string, Bot> = {};
    for (const value of Object.values(saved.bots)) { const bot = readBot(value); if (bot) bots[bot.id] = bot; }
    const order = (Array.isArray(saved.order) ? saved.order.filter((id): id is string => typeof id === 'string' && id in bots) : []);
    for (const id of Object.keys(bots)) if (!order.includes(id)) order.push(id);
    const hidden: Record<string, true> = {};
    if (saved.hidden && typeof saved.hidden === 'object') for (const id of Object.keys(saved.hidden as object).slice(0, 200)) hidden[id] = true;
    const groups: Record<string, BudGroup> = {};
    if (saved.groups && typeof saved.groups === 'object') for (const value of Object.values(saved.groups as object).slice(0, GROUPS_MAX)) { const group = readGroup(value, bots); if (group) groups[group.id] = group; }
    const groupOrder = (Array.isArray(saved.groupOrder) ? saved.groupOrder.filter((id): id is string => typeof id === 'string' && id in groups) : []);
    for (const id of Object.keys(groups)) if (!groupOrder.includes(id)) groupOrder.push(id);
    return { bots, order, hidden, groups, groupOrder };
  } catch {
    return { ...NOTHING };
  }
}

export const useBots = create<BotsState>()((set) => ({
  ...(typeof window === 'undefined' ? { ...NOTHING } : load()),
  sheet: null,
  openSheet: (sheet) => set({ sheet }),
  room: null,
  helpers: [],
  autoNotes: {},
}));

function save(): void {
  try {
    const { bots, order, hidden, groups, groupOrder } = useBots.getState();
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ bots, order, hidden, groups, groupOrder }));
  } catch { }
}
function put(bot: Bot): void {
  const state = useBots.getState();
  useBots.setState({ bots: { ...state.bots, [bot.id]: bot }, order: state.order.includes(bot.id) ? state.order : [...state.order, bot.id] });
  save();
}

let serial = 0;
const newId = (prefix: string): string => `${prefix}-${Date.now().toString(36)}${(++serial).toString(36)}${Math.floor(Math.random() * 46656).toString(36)}`;


export const botList = (): Bot[] => { const { bots, order } = useBots.getState(); return order.map((id) => bots[id]).filter(Boolean); };
export const botOfThread = (threadId: string | null | undefined): Bot | undefined =>
  (threadId ? Object.values(useBots.getState().bots).find((bot) => bot.threadId === threadId) : undefined);
export const botThreadIds = (bots: Readonly<Record<string, Bot>>, hidden: Readonly<Record<string, true>> = useBots.getState().hidden): ReadonlySet<string> =>
  new Set([...Object.values(bots).flatMap((bot) => [bot.threadId, bot.reviewThreadId]).filter(Boolean), ...Object.keys(hidden)]);
function hide(threadId: string, on: boolean): void {
  const hidden = { ...useBots.getState().hidden };
  if (on) hidden[threadId] = true; else delete hidden[threadId];
  useBots.setState({ hidden });
  save();
}
const teamOf = (bot: Bot): Teammate[] => botList().filter((other) => other.id !== bot.id).map((other) => ({ name: other.name, about: other.about }));


export interface BotDraft { name: string; bud: BudId; job: string; about: string; provider: string; cwd: string; mode: ChatPermissionMode; auto?: boolean }

async function newThread(draft: Pick<BotDraft, 'provider' | 'cwd' | 'mode'>, title: string): Promise<string> {
  const chat = useChatStore.getState();
  const providers = chat.providers.length ? chat.providers : await chat.loadProviders();
  const provider = providers.find((p) => p.provider === draft.provider && chatCapable(p)) ?? providers.find(chatCapable);
  if (!provider) throw new Error('No installed agent can chat yet. Install one (Claude Code, Codex, …) and try again.');
  const config = chatDefaultConfig(providers, draft.cwd, provider.provider);
  const mode = provider.modes.includes(draft.mode) ? draft.mode : config.mode;
  return (await useChatStore.getState().create({ ...config, provider: provider.provider, cwd: draft.cwd, mode }, title)).id;
}

export async function createBot(draft: BotDraft): Promise<Bot> {
  const name = uniqueName(draft.name, botList().map((bot) => bot.name));
  const threadId = await newThread(draft, name);
  const thread = useChatStore.getState().threads[threadId];
  const bot: Bot = {
    id: newId('bot'), name, bud: draft.bud, job: cleanJob(draft.job), about: cleanAbout(draft.about), threadId,
    provider: thread?.provider ?? draft.provider, cwd: thread?.cwd ?? draft.cwd, mode: thread?.mode ?? draft.mode,
    createdAt: Date.now(), notes: [], routines: [], auto: draft.auto === true && (thread?.mode ?? draft.mode) === 'ask', reviewThreadId: '', told: '', toldAt: 0, heardSeq: 0,
  };
  put(bot);
  return bot;
}

export async function updateBot(id: string, patch: Partial<Pick<BotDraft, 'name' | 'bud' | 'job' | 'about' | 'mode' | 'auto'>>): Promise<void> {
  const bot = useBots.getState().bots[id];
  if (!bot) return;
  const next: Bot = { ...bot };
  if (patch.name !== undefined) next.name = uniqueName(patch.name, botList().filter((other) => other.id !== id).map((other) => other.name));
  if (patch.bud !== undefined) next.bud = patch.bud;
  if (patch.job !== undefined) next.job = cleanJob(patch.job);
  if (patch.about !== undefined) next.about = cleanAbout(patch.about);
  if (patch.mode !== undefined) next.mode = patch.mode;
  if (patch.auto !== undefined || patch.mode !== undefined) next.auto = (patch.auto ?? bot.auto) && next.mode === 'ask';
  put(next);
  const chat = useChatStore.getState();
  const thread = chat.threads[bot.threadId];
  if (!thread) return;
  if (next.name !== bot.name) await chat.rename(bot.threadId, next.name);
  if (next.mode !== thread.mode && thread.status === 'idle') await chat.configure(bot.threadId, { mode: next.mode });
}

export function addNote(id: string, note: string): void {
  const bot = useBots.getState().bots[id];
  if (bot) put({ ...bot, notes: remember(bot.notes, [note], Date.now(), () => newId('n')) });
}
export function forgetNote(id: string, noteId: string): void {
  const bot = useBots.getState().bots[id];
  if (bot) put({ ...bot, notes: bot.notes.filter((note) => note.id !== noteId) });
}

export async function removeBot(id: string): Promise<boolean> {
  const state = useBots.getState();
  const bot = state.bots[id];
  if (!bot) return true;
  if (bot.threadId && useChatStore.getState().threads[bot.threadId] && !(await useChatStore.getState().remove(bot.threadId))) return false;
  const now = useBots.getState();
  const bots = { ...now.bots }; delete bots[id];
  const groups: Record<string, BudGroup> = {};
  for (const group of Object.values(now.groups)) {
    const members = group.members.filter((member) => member !== id);
    if (!groupProblem(members)) groups[group.id] = members.length === group.members.length ? group : { ...group, members };
  }
  const order = now.order.filter((other) => other !== id);
  const room = now.room === EVERYONE ? (order.length > 1 ? EVERYONE : null) : now.room && groups[now.room] ? now.room : null;
  useBots.setState({ bots, order, groups, groupOrder: now.groupOrder.filter((other) => other in groups), room, sheet: null });
  save();
  return true;
}


export const groupList = (): BudGroup[] => { const { groups, groupOrder } = useBots.getState(); return groupOrder.map((id) => groups[id]).filter(Boolean); };

export const liveRoom = (state: Pick<BotsState, 'room' | 'order' | 'groups'>): string | null =>
  (state.room === EVERYONE ? (state.order.length > 1 ? EVERYONE : null) : state.room && state.groups[state.room] ? state.room : null);

export function roomBots(room: string, state: Pick<BotsState, 'bots' | 'order' | 'groups'> = useBots.getState()): Bot[] {
  const ids = room === EVERYONE ? state.order : state.groups[room]?.members ?? [];
  return ids.map((id) => state.bots[id]).filter(Boolean);
}

export function createGroup(name: string, members: readonly string[]): BudGroup | string {
  const state = useBots.getState();
  const ids = groupMembers(members, (id) => id in state.bots);
  const problem = groupProblem(ids);
  if (problem) return problem;
  if (state.groupOrder.length >= GROUPS_MAX) return `There are already ${GROUPS_MAX} groups. Delete one first.`;
  const group: BudGroup = { id: newId('grp'), name: cleanGroupName(name) || groupNameFrom(ids.map((id) => state.bots[id].name)), members: ids, createdAt: Date.now() };
  useBots.setState({ groups: { ...state.groups, [group.id]: group }, groupOrder: [...state.groupOrder, group.id] });
  save();
  return group;
}

export function updateGroup(id: string, patch: { name?: string; members?: readonly string[] }): string | null {
  const state = useBots.getState();
  const group = state.groups[id];
  if (!group) return 'That group is gone.';
  const members = patch.members ? groupMembers(patch.members, (member) => member in state.bots) : group.members;
  const problem = groupProblem(members);
  if (problem) return problem;
  const name = patch.name === undefined ? group.name : cleanGroupName(patch.name) || groupNameFrom(members.map((member) => state.bots[member].name));
  useBots.setState({ groups: { ...state.groups, [id]: { ...group, name, members } } });
  save();
  return null;
}

export function removeGroup(id: string): void {
  const state = useBots.getState();
  if (!state.groups[id]) return;
  const groups = { ...state.groups }; delete groups[id];
  useBots.setState({ groups, groupOrder: state.groupOrder.filter((other) => other !== id), room: state.room === id ? null : state.room });
  save();
}

async function conversationOf(id: string): Promise<string | null> {
  const bot = useBots.getState().bots[id];
  if (!bot) return null;
  const chat = useChatStore.getState();
  if (chat.threads[bot.threadId]) return bot.threadId;
  if (!chat.listLoaded) return null;
  const threadId = await newThread(bot, bot.name);
  const now = useBots.getState().bots[id];
  if (!now) return null;
  put({ ...now, threadId, told: '', toldAt: 0, heardSeq: 0 });
  return threadId;
}

export async function openBot(id: string): Promise<void> {
  const bot = useBots.getState().bots[id];
  if (!bot) return;
  useBots.setState({ room: null });
  openSpaleChat((await conversationOf(id)) ?? bot.threadId);
}

export function openBudsRoom(room: string = EVERYONE): void {
  if (!liveRoom({ ...useBots.getState(), room })) return;
  useBots.setState({ room });
  openSpaleChat();
}

export async function sayToBot(id: string, message: string): Promise<void> {
  const threadId = await conversationOf(id);
  if (!threadId) throw new Error('This Bud has no conversation yet. Open it once, then send again.');
  await listening(threadId);
  if (!(await useChatStore.getState().send(threadId, message))) throw new Error(useChatStore.getState().errors[threadId] || 'Its conversation did not take the message.');
}

export async function startBot(id: string): Promise<boolean> {
  try {
    const threadId = await conversationOf(id);
    const bot = useBots.getState().bots[id];
    if (!threadId || !bot) return false;
    await listening(threadId);
    beginning.set(threadId, firstDayNote(bot));
    try { return await useChatStore.getState().send(threadId, firstWords(bot)); } finally { beginning.delete(threadId); }
  } catch {
    return false;
  }
}
const beginning = new Map<string, string>();


const toast = (kind: 'success' | 'warning' | 'error' | 'info', message: string): void => { try { useToastStore.getState().addToast(kind, message); } catch { } };

export function addRoutine(id: string, whenText: string | When, instruction: string): string | null {
  const bot = useBots.getState().bots[id];
  if (!bot) return 'That Bud is gone.';
  const what = instruction.replace(/\s+/g, ' ').trim().slice(0, 1200);
  if (what.length < 3) return 'Say what the routine should do.';
  const now = Date.now();
  const when = typeof whenText === 'string' ? parseWhen(whenText, now) : whenText;
  if (typeof when === 'string') return when;
  if (when.kind === 'once' && when.atMs <= now) return 'That time has already passed.';
  if (bot.routines.length >= ROUTINES_MAX) return `${bot.name} already has ${ROUTINES_MAX} routines. Delete one first.`;
  if (bot.routines.some((routine) => routine.instruction.toLowerCase() === what.toLowerCase() && JSON.stringify(routine.when) === JSON.stringify(when))) return null;
  const routine: BotRoutine = { id: newId('r'), name: routineName(what), instruction: what, when, enabled: true, createdAt: now, nextAt: nextRun(when, now), lastAt: null };
  put({ ...bot, routines: [...bot.routines, routine] });
  return null;
}
export function adoptRoutine(id: string, old: { prompt: string; cadence: Parameters<typeof whenFromCadence>[0] }): string | null {
  const when = whenFromCadence(old.cadence);
  return when ? addRoutine(id, when, old.prompt) : 'That schedule cannot be read.';
}
export function removeRoutine(id: string, routineId: string): void {
  const bot = useBots.getState().bots[id];
  if (bot) put({ ...bot, routines: bot.routines.filter((routine) => routine.id !== routineId) });
}
export function toggleRoutine(id: string, routineId: string): void {
  const bot = useBots.getState().bots[id];
  if (!bot) return;
  put({ ...bot, routines: bot.routines.map((routine) => (routine.id !== routineId ? routine
    : routine.enabled ? { ...routine, enabled: false } : { ...routine, enabled: true, nextAt: nextRun(routine.when, Date.now()) })).filter((routine) => routine.enabled || routine.when.kind !== 'once' || routine.nextAt !== null) });
}

const RETRY_MS = 5 * 60_000;
const notBefore = new Map<string, number>();
const running = new Set<string>();

async function run(botId: string, routineId: string, byHand: boolean): Promise<boolean> {
  const key = `${botId}:${routineId}`;
  if (running.has(key)) return false;
  running.add(key);
  try {
    const threadId = await conversationOf(botId);
    const bot = useBots.getState().bots[botId];
    const routine = bot?.routines.find((candidate) => candidate.id === routineId);
    if (threadId) await listening(threadId);
    const chat = useChatStore.getState();
    const thread = threadId ? chat.threads[threadId] : undefined;
    if (!bot || !routine || !threadId || !thread) return false;
    if (thread.status !== 'idle' || thread.pendingApprovals > 0 || chat.busy[threadId]) return false;
    const sent = await chat.send(threadId, runText(routine));
    const now = Date.now();
    if (!sent) {
      notBefore.set(key, now + RETRY_MS);
      toast('warning', `${bot.name} could not start "${routine.name}": ${useChatStore.getState().errors[threadId] || 'its conversation did not take the message'}. It is tried again in a few minutes.`);
      return false;
    }
    notBefore.delete(key);
    const after = useBots.getState().bots[botId];
    if (after) put({ ...after, routines: after.routines.map((candidate) => (candidate.id !== routineId ? candidate : byHand ? { ...candidate, lastAt: now } : afterRun(candidate, now))).filter((candidate) => candidate.when.kind !== 'once' || candidate.nextAt !== null) });
    return true;
  } finally {
    running.delete(key);
  }
}
export const runRoutineNow = (id: string, routineId: string): Promise<boolean> => run(id, routineId, true);

async function listening(threadId: string): Promise<void> {
  const chat = useChatStore.getState();
  if (chat.threads[threadId] && !chat.items[threadId]) await chat.open(threadId);
}


interface Mail { id: string; kind: 'ask' | 'answer'; from: string; to: string; text: string; ref: string; depth: number; tries: number; notBefore: number }
const mail: Mail[] = [];
const answering = new Map<string, { from: string; ref: string; depth: number; at: number }>();
const asked: Asked[] = [];
const carrying = new Set<string>();
const ANSWER_WAIT_MS = 30 * 60_000;

export function budBusyWithTeam(id: string): boolean {
  if (mail.some((letter) => letter.to === id || letter.from === id)) return true;
  for (const waiting of answering.values()) if (waiting.from === id) return true;
  return false;
}

function carryMail(now: number): void {
  const taken = new Set<string>();
  for (const letter of [...mail]) {
    if (taken.has(letter.to) || carrying.has(letter.to) || letter.notBefore > now) continue;
    if (letter.kind === 'ask' && answering.has(letter.to)) continue;
    const to = useBots.getState().bots[letter.to];
    if (!to) { mail.splice(mail.indexOf(letter), 1); continue; }
    taken.add(letter.to);
    carrying.add(letter.to);
    void (async () => {
      try {
        const threadId = await conversationOf(letter.to);
        if (threadId) await listening(threadId);
        const chat = useChatStore.getState();
        const thread = threadId ? chat.threads[threadId] : undefined;
        if (!threadId || !thread || thread.status !== 'idle' || thread.pendingApprovals > 0 || chat.busy[threadId]) return;
        if (await chat.send(threadId, letter.text)) {
          mail.splice(mail.indexOf(letter), 1);
          if (letter.kind === 'ask') answering.set(letter.to, { from: letter.from, ref: letter.ref, depth: letter.depth, at: Date.now() });
        } else if (++letter.tries >= 3) {
          mail.splice(mail.indexOf(letter), 1);
          toast('warning', `A message for ${to.name} could not be delivered: ${useChatStore.getState().errors[threadId] || 'its conversation did not take it'}.`);
        } else {
          letter.notBefore = Date.now() + RETRY_MS;
        }
      } finally {
        carrying.delete(letter.to);
      }
    })();
  }
}

function heedAsks(bot: Bot, replies: readonly string[]): void {
  const team = botList().filter((other) => other.id !== bot.id);
  const now = Date.now();
  const depth = (answering.get(bot.id)?.depth ?? 0) + 1;
  for (const ask of replies.flatMap((reply) => asksIn(reply, team.map((mate) => mate.name)))) {
    const to = team.find((mate) => mate.name === ask.to);
    if (!to) continue;
    if (depth > ASK_DEPTH_MAX) { toast('warning', `${bot.name} wanted to ask ${to.name} something while answering a question that was already ${ASK_DEPTH_MAX} questions deep. It was not carried on.`); continue; }
    if (!mayAsk(asked, bot.id, to.id, now)) { toast('warning', `${bot.name} has asked ${to.name} several times in a few minutes, so this question was not carried: "${ask.question.slice(0, 80)}"`); continue; }
    asked.push({ from: bot.id, to: to.id, at: now });
    if (asked.length > 200) asked.splice(0, asked.length - 200);
    const ref = deliveryRef();
    mail.push({ id: newId('m'), kind: 'ask', from: bot.id, to: to.id, text: askText(bot.name, ask.question, ref), ref, depth, tries: 0, notBefore: 0 });
  }
}

function collectAnswers(now: number): void {
  const chat = useChatStore.getState();
  for (const [botId, waiting] of [...answering]) {
    const bot = useBots.getState().bots[botId];
    const thread = bot ? chat.threads[bot.threadId] : undefined;
    const items = bot ? chat.items[bot.threadId] : undefined;
    if (!bot || !thread) { answering.delete(botId); continue; }
    const over = now - waiting.at >= ANSWER_WAIT_MS;
    if (!over && (thread.status !== 'idle' || thread.pendingApprovals > 0 || !items)) continue;
    const answer = answerTo((items ?? []).map((item) => ({ role: item.kind === 'user' ? 'user' : item.kind === 'assistant' && !item.streaming ? 'assistant' : 'tool', text: item.text })), waiting.ref);
    if (!over && !answer.heard) continue;
    answering.delete(botId);
    if (!useBots.getState().bots[waiting.from]) continue;
    mail.push({ id: newId('m'), kind: 'answer', from: botId, to: waiting.from, text: answerText(bot.name, withoutDirectives(answer.text)), ref: waiting.ref, depth: waiting.depth, tries: 0, notBefore: 0 });
  }
}


const HELPER_WAIT_MS = 20 * 60_000;
const setHelpers = (change: (helpers: Helper[]) => Helper[]): void => useBots.setState({ helpers: change(useBots.getState().helpers).slice(-24) });

function heedHelpers(bot: Bot, replies: readonly string[]): void {
  for (const task of replies.flatMap(helpersIn)) {
    if (useBots.getState().helpers.filter((helper) => helper.botId === bot.id && helper.state === 'running').length >= HELPERS_MAX) {
      toast('warning', `${bot.name} already has ${HELPERS_MAX} helpers at work, so this one was not started: "${task.slice(0, 80)}"`);
      continue;
    }
    const helper: Helper = { id: newId('h'), botId: bot.id, threadId: '', task, ref: deliveryRef(), state: 'running', at: Date.now() };
    setHelpers((helpers) => [...helpers, helper]);
    void (async () => {
      try {
        const threadId = await newThread({ provider: bot.provider, cwd: bot.cwd, mode: 'readOnly' }, `${bot.name}: helper`);
        hide(threadId, true);
        setHelpers((helpers) => helpers.map((other) => (other.id === helper.id ? { ...other, threadId } : other)));
        await listening(threadId);
        if (!(await useChatStore.getState().send(threadId, helperText(bot.name, task, helper.ref)))) throw new Error(useChatStore.getState().errors[threadId] || 'its conversation did not start');
      } catch (error) {
        endHelper(helper.id, 'failed', `(The helper could not start: ${error instanceof Error ? error.message : String(error)})`);
      }
    })();
  }
}

function endHelper(id: string, state: 'done' | 'failed', result: string): void {
  const helper = useBots.getState().helpers.find((other) => other.id === id);
  if (!helper || helper.state !== 'running') return;
  setHelpers((helpers) => helpers.map((other) => (other.id === id ? { ...other, state } : other)));
  if (useBots.getState().bots[helper.botId]) mail.push({ id: newId('m'), kind: 'answer', from: helper.botId, to: helper.botId, text: helperResultText(helper.task, result), ref: helper.ref, depth: 0, tries: 0, notBefore: 0 });
  if (helper.threadId) {
    void useChatStore.getState().remove(helper.threadId).then(() => hide(helper.threadId, false), () => { });
  }
}

function collectHelpers(now: number): void {
  const chat = useChatStore.getState();
  for (const helper of useBots.getState().helpers) {
    if (helper.state !== 'running' || !helper.threadId) continue;
    const thread = chat.threads[helper.threadId];
    const items = chat.items[helper.threadId];
    if (!thread) { endHelper(helper.id, 'failed', '(The helper\'s conversation was closed before it finished.)'); continue; }
    if (now - helper.at >= HELPER_WAIT_MS) { endHelper(helper.id, 'failed', '(The helper did not finish in time.)'); continue; }
    if (thread.status === 'error') { endHelper(helper.id, 'failed', `(The helper ran into a problem: ${thread.lastError || 'its turn failed'})`); continue; }
    if (thread.status !== 'idle' || !items) continue;
    const answer = answerTo(items.map((item) => ({ role: item.kind === 'user' ? 'user' : item.kind === 'assistant' && !item.streaming ? 'assistant' : 'tool', text: item.text })), helper.ref);
    if (answer.heard && answer.text.trim()) endHelper(helper.id, 'done', answer.text);
  }
}


interface Review { botId: string; requestId: string; optionId: string; action: AskedAction; asked: string; ref: string; sentAt: number }
const reviewed = new Set<string>();
const reviews: Review[] = [];
const REVIEW_WAIT_MS = 90_000;

function note(botId: string, entry: Omit<AutoNote, 'at'>): void {
  const all = useBots.getState().autoNotes;
  useBots.setState({ autoNotes: { ...all, [botId]: [...(all[botId] ?? []), { ...entry, at: Date.now() }].slice(-8) } });
}

function lookAtRequests(): void {
  const chat = useChatStore.getState();
  for (const bot of Object.values(useBots.getState().bots)) {
    if (!bot.auto || bot.mode !== 'ask') continue;
    const items = chat.items[bot.threadId];
    if (!items) continue;
    for (const item of items) {
      const approval = item.kind === 'approval' ? item.approval : undefined;
      if (!approval || approval.decision || reviewed.has(approval.requestId)) continue;
      reviewed.add(approval.requestId);
      if (reviewed.size > 600) reviewed.delete(reviewed.values().next().value!);
      const action: AskedAction = { kind: approval.kind, summary: approval.summary, detail: approval.detail };
      let asked = '';
      for (let i = items.length - 1; i >= 0; i--) if (items[i].kind === 'user') { asked = visibleText(items[i].text); break; }
      const why = neverAuto(action, starterOf(asked), bot.cwd);
      if (why) { note(bot.id, { summary: approval.summary, verdict: 'left', why }); continue; }
      const option = allowOnce(approval.options);
      if (!option) { note(bot.id, { summary: approval.summary, verdict: 'left', why: 'there is no plain "allow once" to press' }); continue; }
      reviews.push({ botId: bot.id, requestId: approval.requestId, optionId: option.id, action, asked, ref: deliveryRef(), sentAt: 0 });
    }
  }
}

async function reviewThread(bot: Bot): Promise<string> {
  const chat = useChatStore.getState();
  if (bot.reviewThreadId && chat.threads[bot.reviewThreadId]) return bot.reviewThreadId;
  const threadId = await newThread({ provider: bot.provider, cwd: bot.cwd, mode: 'readOnly' }, `${bot.name}: approvals`);
  const now = useBots.getState().bots[bot.id];
  if (now) put({ ...now, reviewThreadId: threadId });
  const model = reviewModel(useChatStore.getState().providers.find((provider) => provider.provider === bot.provider)?.models ?? []);
  if (model) await useChatStore.getState().configure(threadId, { model }).catch(() => { });
  return threadId;
}

function runReviews(now: number): void {
  const busy = new Set<string>();
  for (const review of [...reviews]) {
    const bot = useBots.getState().bots[review.botId];
    const done = (verdict: 'allowed' | 'left', why: string) => { reviews.splice(reviews.indexOf(review), 1); if (bot) note(bot.id, { summary: review.action.summary, verdict, why }); };
    if (!bot || !bot.auto) { reviews.splice(reviews.indexOf(review), 1); continue; }
    if (busy.has(bot.id)) continue;
    busy.add(bot.id);
    const chat = useChatStore.getState();
    const waiting = chat.items[bot.threadId]?.some((item) => item.approval?.requestId === review.requestId && !item.approval.decision);
    if (!waiting) { reviews.splice(reviews.indexOf(review), 1); continue; }
    if (!review.sentAt) {
      review.sentAt = now;
      void (async () => {
        try {
          const threadId = await reviewThread(bot);
          await listening(threadId);
          if (!(await useChatStore.getState().send(threadId, reviewPrompt({ name: bot.name, job: bot.job, asked: review.asked, action: review.action, ref: review.ref })))) throw new Error('the review did not start');
        } catch {
          done('left', 'the review could not be run');
        }
      })();
      continue;
    }
    if (now - review.sentAt >= REVIEW_WAIT_MS) { done('left', 'the review took too long'); continue; }
    const thread = chat.threads[bot.reviewThreadId];
    const items = chat.items[bot.reviewThreadId];
    if (!thread || !items || thread.status !== 'idle') continue;
    const answer = answerTo(items.map((item) => ({ role: item.kind === 'user' ? 'user' : item.kind === 'assistant' && !item.streaming ? 'assistant' : 'tool', text: item.text })), review.ref);
    if (!answer.heard || !answer.text.trim()) continue;
    if (verdictOf(answer.text) !== 'allow') { done('left', 'the review said to ask you'); continue; }
    reviews.splice(reviews.indexOf(review), 1);
    void chat.approve(bot.threadId, review.requestId, review.optionId).then(
      () => note(bot.id, { summary: review.action.summary, verdict: 'allowed', why: 'it fits what you asked for' }),
      () => note(bot.id, { summary: review.action.summary, verdict: 'left', why: 'it could not be answered for you' }),
    );
  }
}

export function tickRoutines(now = Date.now()): void {
  collectHelpers(now);
  lookAtRequests();
  runReviews(now);
  collectAnswers(now);
  carryMail(now);
  for (const bot of Object.values(useBots.getState().bots)) {
    if (carrying.has(bot.id) || answering.has(bot.id) || mail.some((letter) => letter.to === bot.id)) continue;
    const due = dueRoutines(bot.routines, now).filter((routine) => (notBefore.get(`${bot.id}:${routine.id}`) ?? 0) <= now);
    if (due.length) void run(bot.id, due.sort((a, b) => (a.nextAt ?? 0) - (b.nextAt ?? 0))[0].id, false);
  }
}

function heedRoutines(bot: Bot, replies: readonly string[]): Bot {
  let routines = bot.routines;
  const now = Date.now();
  for (const reply of replies) {
    const { asks, stops } = routinesIn(reply);
    for (const words of stops) {
      const gone = routineNamed(routines, words);
      if (!gone) { toast('warning', `${bot.name} asked to stop a routine called "${words}", and it has none by that name.`); continue; }
      routines = routines.filter((routine) => routine.id !== gone.id);
      toast('info', `${bot.name} stopped its routine: ${gone.name}`);
    }
    for (const ask of asks) {
      const when = parseWhen(ask.when, now);
      if (typeof when === 'string') { toast('warning', `${bot.name} asked for a routine that could not be scheduled. ${when}`); continue; }
      if (routines.length >= ROUTINES_MAX) { toast('warning', `${bot.name} already has ${ROUTINES_MAX} routines, so "${routineName(ask.instruction)}" was not added.`); continue; }
      if (routines.some((routine) => routine.instruction.toLowerCase() === ask.instruction.toLowerCase() && JSON.stringify(routine.when) === JSON.stringify(when))) continue;
      routines = [...routines, { id: newId('r'), name: routineName(ask.instruction), instruction: ask.instruction, when, enabled: true, createdAt: now, nextAt: nextRun(when, now), lastAt: null }];
      toast('success', `${bot.name} scheduled a routine, ${whenWords(when)}: ${routineName(ask.instruction)}`);
    }
  }
  return routines === bot.routines ? bot : { ...bot, routines };
}


let wired = false;
export function wireBots(): void {
  if (wired) return;
  wired = true;
  addOutgoingTransform((threadId, message) => {
    const bot = botOfThread(threadId);
    if (!bot) return message;
    const block = botContext(bot, teamOf(bot));
    const stamp = contextStamp(block);
    const begin = beginning.get(threadId);
    if (begin) return withContext(message, `${block}\n\n${begin}`, stamp);
    return mustTell(bot, stamp, Date.now()) ? withContext(message, block, stamp) : message;
  });
  useChatStore.subscribe((chat, before) => {
    if (chat.selectedId !== before.selectedId && chat.selectedId && useBots.getState().room) useBots.setState({ room: null });
    if (chat.items === before.items && chat.threads === before.threads) return;
    for (const bot of Object.values(useBots.getState().bots)) {
      const items = chat.items[bot.threadId];
      if (!items || items === before.items[bot.threadId] && chat.threads[bot.threadId] === before.threads[bot.threadId]) continue;
      let next = bot;
      for (let i = items.length - 1; i >= 0; i--) {
        const item = items[i];
        if (item.kind !== 'user') continue;
        const stamp = contextStampOf(item.text);
        if (!stamp) continue;
        if (stamp !== bot.told || item.createdAt > bot.toldAt) next = { ...next, told: stamp, toldAt: Math.max(bot.toldAt, item.createdAt || Date.now()) };
        break;
      }
      const fresh = items.filter((item) => item.kind === 'assistant' && !item.streaming && item.seq > bot.heardSeq);
      if (fresh.length) {
        const notes = remember(next.notes, fresh.flatMap((item) => notesIn(item.text)), Date.now(), () => newId('n'));
        next = heedRoutines({ ...next, notes, heardSeq: Math.max(...fresh.map((item) => item.seq)) }, fresh.map((item) => item.text));
        heedAsks(next, fresh.map((item) => item.text));
        heedHelpers(next, fresh.map((item) => item.text));
      }
      if (next !== bot) put(next);
    }
    if (chat.threads !== before.threads || chat.items !== before.items || mail.length) tickRoutines();
  });
  try { window.spalestudio?.onResourceUpdate?.(() => tickRoutines()); } catch { }
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') tickRoutines(); });
  window.setInterval(() => tickRoutines(), 20_000);
  window.setTimeout(() => tickRoutines(), 3_000);
}
