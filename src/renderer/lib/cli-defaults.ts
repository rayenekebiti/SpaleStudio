import { useEffect, useSyncExternalStore } from 'react';
import type { CliDefaults } from '../../shared/types';
import { sshReach } from '../stores/ssh-computers-store';
import { useSettingsStore } from '../stores/settings-store';

// What a model or effort control shows before the agent itself has said what it answered with: the model and
// the effort saved in the CLI's own settings. The order every chat face follows, as T3 Code's pickers do
// (chosen, then reported, then the default): what was chosen here, what the agent last reported, what the CLI
// has saved, and only then the level its model list marks as the default.

/**
 * Where an agent keeps its settings, when that is not simply this computer's own: the account scope it was
 * started in (an agent on an account of its own has a settings folder of its own), the saved computer it runs
 * on, or a computer that is not saved here, reached the way the ssh typed in a terminal reached it. For that
 * last one `address` names the computer (two tiles on it share what was read) and `terminal` is a session whose
 * own ssh is connected to it; a saved computer has a `terminal` too when the asker's own ssh is on it. `profile` is the Codex profile the agent was started on (`codex -p work`): its
 * own saved model and effort are laid over the ones every Codex there shares.
 */
export interface CliPlace { scope?: string; computer?: string; address?: string; terminal?: string; profile?: string }

/** The name a computer that is not saved is known by: what its ssh was given, as `user@host:port`. */
export const sshAddress = (remote: { host?: string | null; user?: string | null; port?: number | null } | undefined): string =>
  (remote?.host ? `${remote.user ?? ''}@${remote.host}:${remote.port ?? 0}` : '');

const FRESH_MS = 4_000;
/** Another computer is asked over ssh, which is a visit each time. */
const REMOTE_FRESH_MS = 20_000;
const REMOTE_RETRY_MS = 60_000;
const WATCH_MS = 4_000;
const KEEP = 128;
const READS = new Set(['claude', 'codex', 'opencode']);
const ACCOUNTS = new Set(['claude', 'codex']);

/** `changed` is when what was saved was last seen to differ from the read before it; 0 until that happens. */
interface Known { at: number; text: string; value: CliDefaults; changed: number }
const known = new Map<string, Known>();
const asking = new Set<string>();
const failed = new Map<string, number>();
const listeners = new Set<() => void>();
let version = 0;

const scopeOf = (cli: string, place?: CliPlace): string => (ACCOUNTS.has(cli) ? place?.scope?.trim() ?? '' : '');
/** The other computer a place is on: a saved one by its id, one that is not saved by its address. */
const thereOf = (place?: CliPlace): string => (place?.computer ? place.computer : place?.address ? `ssh:${place.address}` : '');
const profileOf = (cli: string, place?: CliPlace): string => (cli === 'codex' ? place?.profile?.trim() ?? '' : '');
const keyOf = (cli: string, cwd: string, place?: CliPlace): string => (thereOf(place)
  ? `${cli}\u0000@${thereOf(place)}\u0000${profileOf(cli, place)}`
  : `${cli}\u0000${cwd.trim().toLowerCase()}\u0000${scopeOf(cli, place)}\u0000${profileOf(cli, place)}`);
const subscribe = (listener: () => void): (() => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const readVersion = (): number => version;
const WORD = /^[A-Za-z0-9._:/@[\]+-]{1,128}$/;
const word = (value: unknown): string | null => (typeof value === 'string' && WORD.test(value) ? value : null);

function take(key: string, cli: string, cwd: string, answer: CliDefaults | null | undefined): void {
  if (!answer || typeof answer !== 'object') return;
  const efforts: Record<string, string> = {};
  for (const [model, effort] of Object.entries(answer.efforts ?? {})) {
    const level = word(effort);
    if (WORD.test(model) && level) efforts[model] = level;
  }
  const value: CliDefaults = { cli, cwd, model: word(answer.model), picked: word(answer.picked), effort: word(answer.effort), efforts };
  const text = JSON.stringify([value.model, value.picked, value.effort, efforts]);
  const before = known.get(key);
  const same = before?.text === text;
  known.delete(key);
  known.set(key, { at: Date.now(), text, value: same ? before.value : value, changed: same ? before.changed : before ? Date.now() : 0 });
  while (known.size > KEEP) known.delete(known.keys().next().value!);
  if (same) return;
  version += 1;
  for (const listener of [...listeners]) listener();
}

/** Reads the saved defaults again unless they were read a moment ago; `now` reads them whatever their age. */
export function askCliDefaults(cli: string, cwd: string, place?: CliPlace, now = false): void {
  if (!READS.has(cli)) return;
  const key = keyOf(cli, cwd, place);
  if (asking.has(key)) return;
  const have = known.get(key);
  const there = thereOf(place);
  if (!now && have && Date.now() - have.at < (there ? REMOTE_FRESH_MS : FRESH_MS)) return;
  // A computer that did not answer is not asked again at every glance.
  if (!now && Date.now() - (failed.get(key) ?? -Infinity) < REMOTE_RETRY_MS) return;
  let answer: Promise<CliDefaults> | undefined;
  const profile = profileOf(cli, place);
  if (place?.computer) {
    const reach = sshReach(place.computer);
    answer = reach ? window.spalestudio?.sshCliDefaults?.(reach, cli, profile, place.terminal ?? '') : undefined;
  } else if (there) {
    answer = place?.terminal
      ? window.spalestudio?.terminalSshCliDefaults?.(place.terminal, cli, useSettingsStore.getState().settings.sshKeyFile ?? '', profile)
      : undefined;
  } else {
    answer = window.spalestudio?.cliDefaults?.(cli, cwd, scopeOf(cli, place), profile);
  }
  if (!answer) return;
  asking.add(key);
  answer.then(
    value => { failed.delete(key); take(key, cli, cwd, value); },
    () => { if (there) failed.set(key, Date.now()); },
  ).finally(() => { asking.delete(key); });
}

export const cliDefaults = (cli: string, cwd: string, place?: CliPlace): CliDefaults | null => known.get(keyOf(cli, cwd, place))?.value ?? null;

/** When what the CLI has saved was last seen to change while it was being read here; 0 when it never was. */
export const cliDefaultsChanged = (cli: string, cwd: string, place?: CliPlace): number => known.get(keyOf(cli, cwd, place))?.changed ?? 0;

/**
 * The saved defaults of `cli` for a folder, read again each time a face that shows them appears. `watch` keeps
 * reading while the face is on screen, for a CLI whose own picker changes them (OpenCode); another computer is
 * not watched, only asked again when there is a reason to.
 */
export function useCliDefaults(cli: string, cwd: string, watch = false, place?: CliPlace): CliDefaults | null {
  const scope = place?.scope ?? '';
  const computer = place?.computer ?? '';
  const address = place?.address ?? '';
  const terminal = place?.terminal ?? '';
  const profile = place?.profile ?? '';
  useEffect(() => {
    if (!cli) return undefined;
    const where: CliPlace = { scope, computer, address, terminal, profile };
    askCliDefaults(cli, cwd, where);
    const again = () => { if (document.visibilityState !== 'hidden') askCliDefaults(cli, cwd, where); };
    window.addEventListener('focus', again);
    const timer = watch && !computer && !address ? window.setInterval(again, WATCH_MS) : 0;
    return () => { window.removeEventListener('focus', again); if (timer) window.clearInterval(timer); };
  }, [cli, cwd, watch, scope, computer, address, terminal, profile]);
  useSyncExternalStore(subscribe, readVersion, readVersion);
  return cli ? cliDefaults(cli, cwd, { scope, computer, address, profile }) : null;
}

const bare = (id: string): string => id.trim().toLowerCase().replace(/\[1m\]$/, '');

/** Two names for one model: the same id, or a Claude alias and the full id of its family ("fable", "claude-fable-5-2"). */
export function sameModel(a: string, b: string): boolean {
  const x = bare(a), y = bare(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const family = (alias: string, id: string) => !alias.startsWith('claude-') && id.startsWith(`claude-${alias}-`);
  return family(x, y) || family(y, x);
}

/** The effort the CLI has saved for `model`: for that model when it keeps one for each, else its one saved level. */
export function savedEffort(defaults: CliDefaults | null, model: string): string {
  if (!defaults) return '';
  if (model) {
    const exact = defaults.efforts[model];
    if (exact) return exact;
    for (const [id, effort] of Object.entries(defaults.efforts)) if (sameModel(id, model)) return effort;
  }
  return defaults.effort ?? '';
}
