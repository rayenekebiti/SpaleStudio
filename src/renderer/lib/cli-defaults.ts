import { useEffect, useSyncExternalStore } from 'react';
import type { CliDefaults } from '../../shared/types';

// What a model or effort control shows before the agent itself has said what it answered with: the model and
// the effort saved in the CLI's own settings. The order every chat face follows, as T3 Code's pickers do
// (chosen, then reported, then the default): what was chosen here, what the agent last reported, what the CLI
// has saved, and only then the level its model list marks as the default.

const FRESH_MS = 4_000;
const WATCH_MS = 4_000;
const KEEP = 64;
const READS = new Set(['claude', 'codex', 'opencode']);

const known = new Map<string, { at: number; text: string; value: CliDefaults }>();
const asking = new Set<string>();
const listeners = new Set<() => void>();
let version = 0;

const keyOf = (cli: string, cwd: string): string => `${cli}\u0000${cwd.trim().toLowerCase()}`;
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
  const value: CliDefaults = { cli, cwd, model: word(answer.model), effort: word(answer.effort), efforts };
  const text = JSON.stringify([value.model, value.effort, efforts]);
  const before = known.get(key);
  known.delete(key);
  known.set(key, { at: Date.now(), text, value: before?.text === text ? before.value : value });
  while (known.size > KEEP) known.delete(known.keys().next().value!);
  if (before?.text === text) return;
  version += 1;
  for (const listener of [...listeners]) listener();
}

export function askCliDefaults(cli: string, cwd: string): void {
  const bridge = window.spalestudio?.cliDefaults;
  if (!READS.has(cli) || typeof bridge !== 'function') return;
  const key = keyOf(cli, cwd);
  const have = known.get(key);
  if (asking.has(key) || (have && Date.now() - have.at < FRESH_MS)) return;
  asking.add(key);
  bridge(cli, cwd).then(answer => take(key, cli, cwd, answer), () => { }).finally(() => { asking.delete(key); });
}

export const cliDefaults = (cli: string, cwd: string): CliDefaults | null => known.get(keyOf(cli, cwd))?.value ?? null;

/**
 * The saved defaults of `cli` for a folder, read again each time a face that shows them appears. `watch` keeps
 * reading while the face is on screen, for a CLI whose own picker changes them (OpenCode).
 */
export function useCliDefaults(cli: string, cwd: string, watch = false): CliDefaults | null {
  useEffect(() => {
    if (!cli) return undefined;
    askCliDefaults(cli, cwd);
    const again = () => { if (document.visibilityState !== 'hidden') askCliDefaults(cli, cwd); };
    window.addEventListener('focus', again);
    const timer = watch ? window.setInterval(again, WATCH_MS) : 0;
    return () => { window.removeEventListener('focus', again); if (timer) window.clearInterval(timer); };
  }, [cli, cwd, watch]);
  useSyncExternalStore(subscribe, readVersion, readVersion);
  return cli ? cliDefaults(cli, cwd) : null;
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
