import { create } from 'zustand';
import type { AgentLaunch, TerminalRuntimeSnapshot } from '../../shared/types';

// What an agent was started with on its command line, of the things a chat face shows: the Codex profile it
// runs on, and a model or effort named for that one run. For an agent on this computer the native side reads it
// from the agent's own process (`launch_of` in terminal_runtime.rs); for one started over ssh it is read from
// the command that was typed there, by the same rules.

interface AgentLaunchState {
  /** By terminal: what the agent running in it on this computer was started with. */
  here: Record<string, AgentLaunch>;
  /** By terminal: what the agent started in it on another computer was started with. */
  there: Record<string, AgentLaunch>;
}
export const useAgentLaunchStore = create<AgentLaunchState>(() => ({ here: {}, there: {} }));

const PROFILE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const NAME = /^[A-Za-z0-9][A-Za-z0-9._:/@[\]+-]{0,127}$/;

function clean(launch: AgentLaunch | null | undefined): AgentLaunch | undefined {
  if (!launch || typeof launch !== 'object') return undefined;
  const one = (value: unknown, shape: RegExp) => (typeof value === 'string' && shape.test(value) ? value : undefined);
  const [profile, model, effort] = [one(launch.profile, PROFILE), one(launch.model, NAME), one(launch.effort, NAME)];
  if (!profile && !model && !effort) return undefined;
  return { ...(profile ? { profile } : {}), ...(model ? { model } : {}), ...(effort ? { effort } : {}) };
}

const same = (a: AgentLaunch | undefined, b: AgentLaunch | undefined): boolean =>
  (a?.profile ?? '') === (b?.profile ?? '') && (a?.model ?? '') === (b?.model ?? '') && (a?.effort ?? '') === (b?.effort ?? '');

/** Takes what the native side read from the command line of each terminal's agent. */
export function observeAgentLaunches(snapshots: TerminalRuntimeSnapshot[], live: Iterable<string>): void {
  const before = useAgentLaunchStore.getState().here;
  let next: Record<string, AgentLaunch> | null = null;
  const edit = () => (next ??= { ...before });
  for (const snapshot of snapshots) {
    // A terminal whose processes could not be told just now keeps what was last known of it.
    if (snapshot.state === 'unknown') continue;
    const launch = snapshot.state === 'agent' ? clean(snapshot.launch) : undefined;
    const had = (next ?? before)[snapshot.id];
    if (!launch) { if (had) delete edit()[snapshot.id]; } else if (!same(had, launch)) edit()[snapshot.id] = launch;
  }
  const alive = new Set(live);
  for (const id of Object.keys(next ?? before)) if (!alive.has(id)) delete edit()[id];
  if (next) useAgentLaunchStore.setState({ here: next });
}

type Says = 'profile' | 'model' | 'effort' | 'config';
const OPTIONS: Record<string, ReadonlyArray<readonly [string, Says]>> = {
  codex: [['-p', 'profile'], ['--profile', 'profile'], ['-m', 'model'], ['--model', 'model'], ['-c', 'config'], ['--config', 'config']],
  claude: [['--model', 'model'], ['--effort', 'effort']],
};
const ENDS_COMMAND = new Set(['--', '&&', '||', ';', '|', '&']);

/** The words of a typed command as a shell splits them: quotes group, and are not part of a word. */
function words(command: string): string[] | null {
  if (command.length > 8192) return null;
  const found: string[] = [];
  let word = '';
  let quote = '';
  let started = false;
  for (const ch of command) {
    if (quote) { if (ch === quote) quote = ''; else word += ch; }
    else if (ch === '"' || ch === "'") { quote = ch; started = true; }
    else if (/\s/.test(ch)) { if (word || started) found.push(word); word = ''; started = false; }
    else word += ch;
  }
  if (quote) return null;
  if (word || started) found.push(word);
  return found;
}

/**
 * What a command line names for the run it starts. Codex: `-p`/`--profile`, `-m`/`--model`, and `-c`/`--config`
 * with `model=` or `model_reasoning_effort=`. Claude Code: `--model` and `--effort`. The last one of each wins.
 */
export function launchOfCommand(cli: string, command: string): AgentLaunch | undefined {
  const options = Object.prototype.hasOwnProperty.call(OPTIONS, cli) ? OPTIONS[cli] : undefined;
  const all = options ? words(command) : null;
  if (!options || !all) return undefined;
  const unquoted = (text: string) => text.trim().replace(/^["'\\]+|["'\\]+$/g, '').trim();
  const found: AgentLaunch = {};
  for (let at = 1; at < all.length; at++) {
    const word = all[at];
    if (ENDS_COMMAND.has(word)) break;
    let says: Says | undefined;
    let value: string | undefined;
    for (const [name, kind] of options) {
      if (word === name) { says = kind; value = all[++at]; break; }
      if (!word.startsWith(name)) continue;
      const rest = word.slice(name.length);
      if (name.startsWith('--')) {
        if (!rest.startsWith('=')) continue;
        says = kind; value = rest.slice(1);
      } else { says = kind; value = rest.startsWith('=') ? rest.slice(1) : rest; }
      break;
    }
    if (!says) continue;
    if (value === undefined) break;
    if (says === 'config') {
      const split = value.indexOf('=');
      const key = split > 0 ? unquoted(value.slice(0, split)) : '';
      if (key === 'model') found.model = unquoted(value.slice(split + 1));
      else if (key === 'model_reasoning_effort') found.effort = unquoted(value.slice(split + 1));
    } else found[says] = unquoted(value);
  }
  return clean(found);
}

/** An agent was started in this terminal on another computer with `command`. */
export function noteRemoteLaunch(id: string, cli: string, command: string): void {
  const launch = launchOfCommand(cli, command);
  const had = useAgentLaunchStore.getState().there[id];
  if (same(had, launch)) return;
  useAgentLaunchStore.setState((state) => {
    const there = { ...state.there };
    if (launch) there[id] = launch; else delete there[id];
    return { there };
  });
}

export function forgetRemoteLaunch(id: string): void {
  if (!(id in useAgentLaunchStore.getState().there)) return;
  useAgentLaunchStore.setState((state) => {
    const there = { ...state.there };
    delete there[id];
    return { there };
  });
}

/** What the agent in a terminal was started with: on another computer when `away`, else on this one. */
export const useAgentLaunch = (id: string, away: boolean): AgentLaunch | undefined =>
  useAgentLaunchStore((state) => (away ? state.there[id] : state.here[id]));
