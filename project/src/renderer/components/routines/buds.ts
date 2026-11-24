import { create } from 'zustand';
import type { Routine } from './cadence';


export type BudId = 'snooze' | 'digby' | 'postie' | 'bricky' | 'scoot' | 'specs' | 'checkers' | 'cappy' | 'miumiu';

export interface Bud {
  id: BudId;
  name: string;
  role: string;
  tone: string;
  line: string;
  brief: string;
  tries: readonly [string, string, string];
}

export const CREW: readonly Bud[] = [
  { id: 'snooze', name: 'Snooze', role: 'Night watch', tone: '#6C7BE0', line: 'Reads what changed overnight and flags what needs a look.', brief: 'Read the diff since yesterday and list anything that needs a second look.', tries: ["Read yesterday's diff", 'Sum up new issues', 'Check the nightly build'] },
  { id: 'digby', name: 'Digby', role: 'Log digger', tone: '#B6E36A', line: 'Digs through the logs until the cause turns up.', brief: "Go through last night's logs and pull out every error that repeats.", tries: ['Find errors that repeat', "Trace last night's crash", 'List the slowest requests'] },
  { id: 'postie', name: 'Postie', role: 'Messenger', tone: '#FFB26B', line: 'Sends you what changed, so you never have to ask.', brief: 'Tell me what changed on the board since this morning.', tries: ['Send me a morning summary', 'Tell me what changed on the board', 'Collect the open questions'] },
  { id: 'bricky', name: 'Bricky', role: 'Builder', tone: '#74BDF2', line: 'Builds one solid piece at a time.', brief: 'Take the next task from the board and build it.', tries: ['Take the next task', 'Add the missing tests', 'Fix the small bugs'] },
  { id: 'scoot', name: 'Scoot', role: 'Explorer', tone: '#6FD7A3', line: 'Checks new releases and reports what changed.', brief: 'Check what shipped this week in the tools we depend on.', tries: ['Check new releases we use', 'Look up breaking changes', 'Compare two libraries'] },
  { id: 'specs', name: 'Specs', role: 'Reviewer', tone: '#FFD35C', line: 'Reads every line until the mistakes show.', brief: "Review today's commits and flag anything risky.", tries: ["Review today's commits", 'Flag risky changes', 'Look for leaked secrets'] },
  { id: 'checkers', name: 'Checkers', role: 'Verifier', tone: '#5CD0CF', line: 'Runs the checks and tells you what broke.', brief: 'Run the checks on main and tell me what broke.', tries: ['Run the checks on main', 'Try a clean build', "Confirm yesterday's fix"] },
  { id: 'cappy', name: 'Cappy', role: 'Coordinator', tone: '#E8503A', line: 'Keeps the whole crew on one plan.', brief: 'Keep the plan current and say who is waiting on whom.', tries: ['Update the plan', 'See who is blocked', 'Split a big task'] },
  { id: 'miumiu', name: 'Miumiu', role: 'Memory keeper', tone: '#FFB8D2', line: 'Remembers what was decided, so nobody has to ask twice.', brief: 'Write up what changed today and add it to the project notes.', tries: ['Write up what changed today', 'Update the project notes', 'Collect the open decisions'] },
];

const BY_ID = new Map<string, Bud>(CREW.map((bud) => [bud.id, bud]));

export function budById(id: BudId): Bud {
  return BY_ID.get(id) ?? CREW[0];
}

const NAME_HINTS: ReadonlyArray<readonly [RegExp, BudId]> = [
  [/\b(memory|memories|decisions?|wiki|remember)\b/i, 'miumiu'],
  [/\b(logs?|crash|crashes|errors?|trace|traces|sentry)\b/i, 'digby'],
  [/\b(reviews?|audit|audits|security|secrets?|lint|commits?)\b/i, 'specs'],
  [/\b(checks?|tests?|verify|verifies|ci|qa|smoke)\b/i, 'checkers'],
  [/\b(news|notes?|summary|summaries|digest|report|reports|standup|inbox|mail)\b/i, 'postie'],
  [/\b(watch|watcher|scout|deps?|dependency|dependencies|releases?|research|radar)\b/i, 'scoot'],
  [/\b(plan|plans|planning|board|swarm|coordinator|triage|roadmap)\b/i, 'cappy'],
  [/\b(build|builder|fix|fixes|implement|tasks?|ship|refactor)\b/i, 'bricky'],
  [/\b(morning|night|nightly|sweep|daily|sleep|evening)\b/i, 'snooze'],
];

export function budFromName(name: string): BudId {
  const hint = NAME_HINTS.find(([words]) => words.test(name));
  if (hint) return hint[1];
  let sum = 0;
  for (const c of name.trim().toLowerCase()) sum = (sum * 31 + c.charCodeAt(0)) % 8191;
  return CREW[sum % 8].id;
}

export function freeName(base: string, taken: readonly string[]): string {
  const used = new Set(taken.map(nameKey));
  if (!used.has(nameKey(base))) return base;
  for (let n = 2; ; n += 1) {
    const next = `${base} ${n}`;
    if (!used.has(nameKey(next))) return next;
  }
}

export function nameKey(name: string): string {
  return name.trim().toLowerCase();
}


export type BudPermission = 'ask' | 'full';
export type BudTell = 'problems' | 'never';

export interface BudChoice {
  bud?: BudId;
  model?: string;
  effort?: string;
  permissions?: BudPermission;
  tell?: BudTell;
}

const STORAGE_KEY = 'spale.routine-buds';
const STORAGE_VERSION = 1;

const OPTION_VALUE = /^[A-Za-z0-9._:/+-]{1,96}$/;

export function readChoice(value: unknown): BudChoice {
  const raw = (value ?? {}) as Record<string, unknown>;
  const choice: BudChoice = {};
  if (typeof raw.bud === 'string' && BY_ID.has(raw.bud)) choice.bud = raw.bud as BudId;
  if (typeof raw.model === 'string' && OPTION_VALUE.test(raw.model)) choice.model = raw.model;
  if (typeof raw.effort === 'string' && OPTION_VALUE.test(raw.effort)) choice.effort = raw.effort;
  if (raw.permissions === 'ask' || raw.permissions === 'full') choice.permissions = raw.permissions;
  if (raw.tell === 'problems' || raw.tell === 'never') choice.tell = raw.tell;
  return choice;
}

function readChoices(): Record<string, BudChoice> {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as { version?: number; choices?: Record<string, unknown> };
    if (parsed.version !== STORAGE_VERSION || !parsed.choices) return {};
    return Object.fromEntries(Object.entries(parsed.choices).map(([id, value]) => [id, readChoice(value)]));
  } catch {
    return {};
  }
}

export const useBudChoices = create<Record<string, BudChoice>>(() => readChoices());

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('storage', (e) => {
    if (e.key === STORAGE_KEY) useBudChoices.setState(readChoices(), true);
  });
}

function save(choices: Record<string, BudChoice>): void {
  useBudChoices.setState(choices, true);
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ version: STORAGE_VERSION, choices }));
  } catch { }
}

export function setBudChoice(id: string, choice: BudChoice): void {
  save({ ...useBudChoices.getState(), [id]: readChoice(choice) });
}

export function forgetBudChoice(id: string): void {
  const { [id]: _gone, ...rest } = useBudChoices.getState();
  save(rest);
}

export function budChoiceOf(id: string): BudChoice {
  return useBudChoices.getState()[id] ?? {};
}

export function budIdOf(routine: Pick<Routine, 'id' | 'name'>, choices: Readonly<Record<string, BudChoice>>): BudId {
  return choices[routine.id]?.bud ?? budFromName(routine.name);
}

export function nextBud(inUse: readonly BudId[]): BudId {
  return CREW.find((bud) => !inUse.includes(bud.id))?.id ?? CREW[0].id;
}

export function settingsWords(choice: BudChoice, modelName?: string | null): string | null {
  const parts: string[] = [];
  if (choice.model) parts.push(`Model ${modelName ?? choice.model}`);
  if (choice.effort) parts.push(`${choice.effort} effort`);
  if (choice.permissions === 'ask') parts.push('asks before acting');
  if (choice.permissions === 'full') parts.push('acts without asking');
  if (choice.tell === 'problems') parts.push('tells you only about problems');
  if (choice.tell === 'never') parts.push('sends no notifications');
  return parts.length > 0 ? parts.join(', ') : null;
}
