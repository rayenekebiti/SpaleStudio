import { create } from 'zustand';
import type { AgentLaunch, TerminalRuntimeSnapshot } from '../../shared/types';
import { programCli } from './terminal-remote';

// What an agent was started with on its command line, of the things a chat face shows: the Codex profile it
// runs on, a model or effort named for that one run, and whether it was started where its saved settings are
// not. For an agent on this computer the native side reads it from the agent's own process (`launch_of` in
// terminal_runtime.rs), with the moment that process started; for one started over ssh it is read from the
// command that was typed there, or given to the ssh itself, by the same rules (`command_agent` there).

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
  const started = typeof launch.started === 'number' && Number.isSafeInteger(launch.started) && launch.started > 0 ? launch.started : undefined;
  const elsewhere = launch.elsewhere === true;
  if (!profile && !model && !effort && !started && !elsewhere) return undefined;
  return { ...(profile ? { profile } : {}), ...(model ? { model } : {}), ...(effort ? { effort } : {}), ...(elsewhere ? { elsewhere } : {}), ...(started ? { started } : {}) };
}

const same = (a: AgentLaunch | undefined, b: AgentLaunch | undefined): boolean =>
  (a?.profile ?? '') === (b?.profile ?? '') && (a?.model ?? '') === (b?.model ?? '') && (a?.effort ?? '') === (b?.effort ?? '')
  && !!a?.elsewhere === !!b?.elsewhere && (a?.started ?? 0) === (b?.started ?? 0);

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

/**
 * A command line as a shell splits it: its commands, split at `;`, `&&`, `||`, `|`, `&` (not the one of a
 * redirection such as `2>&1`) and line ends, each as its words. Quotes group and are not part of a word, a `#`
 * that starts a word starts a comment, and nothing else is special: a backslash stays, for Windows paths. Null
 * when a quote is left open. `shell_commands` in terminal_runtime.rs splits the same way.
 */
function commandsOf(line: string): string[][] | null {
  const chars = [...line];
  if (chars.length > 8192) return null;
  const commands: string[][] = [];
  let words: string[] = [];
  let word = '';
  let quote = '';
  let started = false;
  const endWord = () => { if (word || started) words.push(word); word = ''; started = false; };
  for (let at = 0; at < chars.length; at++) {
    const ch = chars[at];
    if (quote) { if (ch === quote) quote = ''; else word += ch; continue; }
    const joined = ch === '&' && (chars[at - 1] === '>' || chars[at - 1] === '<' || chars[at + 1] === '>');
    if (ch === '"' || ch === "'") { quote = ch; started = true; }
    else if ((ch === ';' || ch === '|' || ch === '&' || ch === '\n') && !joined) { endWord(); if (words.length) commands.push(words); words = []; }
    else if (/\s/.test(ch)) endWord();
    else if (ch === '#' && !word && !started) { while (at + 1 < chars.length && chars[at + 1] !== '\n') at++; }
    else word += ch;
  }
  if (quote) return null;
  endWord();
  if (words.length) commands.push(words);
  return commands;
}

/** The CLIs a package runner starts (`npx @openai/codex`), by the package names they are installed as. */
const PACKAGES: Record<string, string> = {
  '@anthropic-ai/claude-code': 'claude', '@openai/codex': 'codex', 'opencode-ai': 'opencode',
  '@google/gemini-cli': 'gemini', '@qwen-code/qwen-code': 'qwen-coder', cline: 'cline', '@cline/cli': 'cline',
  '@github/copilot': 'copilot', '@vibe-kit/grok-cli': 'grok-build',
};
/** The variables that move where a CLI keeps its saved settings: started with one set, it keeps them where a visit does not look. */
const SETTINGS_HOMES = new Set(['HOME', 'USERPROFILE', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'OPENCODE_CONFIG_DIR', 'XDG_CONFIG_HOME']);
const settingsHome = (name: string): boolean => SETTINGS_HOMES.has(name.toUpperCase());

/** The name a word runs as a program: its last path part, in lower case, without a Windows program's extension. */
const programOf = (word: string): string => (word.startsWith('$') || word.includes('=') ? ''
  : (word.split(/[\\/]/).pop() ?? '').toLowerCase().replace(/\.(?:exe|cmd|bat|ps1)$/, ''));
/** The variable a word sets, when it is an assignment (`NAME=value`). */
const assigned = (word: string): string | null => /^([A-Za-z_][A-Za-z0-9_]*)=/.exec(word)?.[1] ?? null;

/**
 * Past the options of a program that runs another (`sudo -u bob`), to where that other one is named. `long` and
 * `short` are the options that take a value; one of `stop` or `stopLong` means nothing is run at all.
 */
function pastOptions(words: string[], at: number, long: readonly string[] = [], short = '', stop = '', stopLong: readonly string[] = []): number | null {
  while (at < words.length) {
    const word = words[at];
    if (word === '--') return at + 1;
    if (!word.startsWith('-')) break;
    at++;
    if (word.startsWith('--')) {
      const split = word.indexOf('=');
      const name = word.slice(2, split < 0 ? undefined : split);
      if (stopLong.includes(name)) return null;
      if (split < 0 && long.includes(name)) at++;
      continue;
    }
    const flags = [...word.slice(1)];
    for (let index = 0; index < flags.length; index++) {
      if (stop.includes(flags[index])) return null;
      if (short.includes(flags[index])) { if (index === flags.length - 1) at++; break; }
    }
  }
  return at;
}
/** Past a package runner's own options: where its package is named, and whether `-p`/`--package` named it already. */
function pastRunner(words: string[], at: number, long: readonly string[], short: string): { at: number; packaged: boolean } | null {
  let packaged = false;
  while (at < words.length) {
    const word = words[at];
    if (word === '--') { at++; break; }
    if (!word.startsWith('-')) break;
    at++;
    if (word.startsWith('--')) {
      const split = word.indexOf('=');
      const name = word.slice(2, split < 0 ? undefined : split);
      if (long.includes(name)) { if (name === 'package') packaged = true; if (split < 0) at++; }
      continue;
    }
    const flags = [...word.slice(1)];
    for (let index = 0; index < flags.length; index++) {
      if (short.includes(flags[index])) { if (flags[index] === 'p') packaged = true; if (index === flags.length - 1) at++; break; }
    }
  }
  return at < words.length ? { at, packaged } : null;
}
/** The CLI a runner's package is: by its package name without an `@version`, or by its program's name when not scoped. */
function packageCli(word: string): string | null {
  const from = word.startsWith('@') ? 1 : 0;
  const version = word.indexOf('@', from);
  const name = (version < 0 ? word : word.slice(0, version)).toLowerCase();
  if (Object.prototype.hasOwnProperty.call(PACKAGES, name)) return PACKAGES[name];
  return /[\\/]/.test(name) ? null : programCli(programOf(name));
}

/** The agent one command starts, the place of its program among the words, and whether it was started where its saved settings are not. */
function agentIn(words: string[]): { cli: string; at: number; elsewhere: boolean } | null {
  let at = 0;
  let elsewhere = false;
  while (at < words.length) {
    const word = words[at];
    const name = assigned(word);
    if (name) { if (settingsHome(name)) elsewhere = true; at++; continue; }
    const program = programOf(word);
    const cli = programCli(program);
    if (cli) return { cli, at, elsewhere };
    let next: number | null;
    let runner: { long: readonly string[]; short: string } | null = null;
    switch (program) {
      case 'env': next = pastOptions(words, at + 1, ['unset', 'chdir', 'split-string'], 'uCS'); break;
      case 'sudo':
        elsewhere = true;
        next = pastOptions(words, at + 1, ['user', 'group', 'prompt', 'chdir', 'close-from', 'role', 'type', 'command-timeout', 'other-user', 'login-class', 'host'],
          'ugpCDrtTU', 'elvVKh', ['help', 'list', 'edit', 'validate', 'version', 'remove-timestamp']);
        break;
      case 'command': next = pastOptions(words, at + 1, [], '', 'vV'); break;
      case 'exec': next = pastOptions(words, at + 1, [], 'a'); break;
      case 'nohup': case 'winpty': next = pastOptions(words, at + 1); break;
      case 'time': next = pastOptions(words, at + 1, ['format', 'output'], 'fo'); break;
      case 'nice': next = pastOptions(words, at + 1, ['adjustment'], 'n'); break;
      case 'npx': next = at; runner = { long: ['package', 'call', 'workspace'], short: 'pcw' }; break;
      case 'bunx': next = at; runner = { long: ['package'], short: 'p' }; break;
      case 'pnpm': case 'yarn': {
        const sub = pastOptions(words, at + 1, ['dir', 'filter', 'cwd'], 'CF');
        const command = sub === null ? undefined : words[sub];
        if (sub === null || command === undefined) return null;
        if (program === 'pnpm' && command === 'exec') { next = pastOptions(words, sub + 1, ['resume-from', 'filter', 'dir'], 'CF'); break; }
        if (command !== 'dlx') return null;
        next = sub;
        runner = program === 'pnpm' ? { long: ['package', 'allow-build'], short: '' } : { long: ['package'], short: 'p' };
        break;
      }
      default: return null;
    }
    if (next === null) return null;
    if (runner) {
      const run = pastRunner(words, next + 1, runner.long, runner.short);
      if (!run) return null;
      if (!run.packaged) { const found = packageCli(words[run.at]); return found ? { cli: found, at: run.at, elsewhere } : null; }
      next = run.at;
    }
    at = next;
  }
  return null;
}
/** A command that sets, for the commands after it, a variable that moves where saved settings are: `export`, cmd's `set`, PowerShell's `$env:`, or assignments alone. */
function setsSettingsHome(words: string[]): boolean {
  const first = (words[0] ?? '').toLowerCase();
  const names = (from: string[]) => from.map(assigned).filter((name): name is string => !!name);
  if (!first) return false;
  if (words.every(word => assigned(word))) return names(words).some(settingsHome);
  if (first === 'export' || first === 'set') return names(words.slice(1)).some(settingsHome);
  return first.startsWith('$env:') && settingsHome(first.slice(5).split('=')[0]);
}

type Says = 'profile' | 'model' | 'effort' | 'config';
const OPTIONS: Record<string, ReadonlyArray<readonly [string, Says]>> = {
  codex: [['-p', 'profile'], ['--profile', 'profile'], ['-m', 'model'], ['--model', 'model'], ['-c', 'config'], ['--config', 'config']],
  claude: [['--model', 'model'], ['--effort', 'effort']],
};

/**
 * What the words of one command, its program first, name for the run it starts. Codex: `-p`/`--profile`,
 * `-m`/`--model`, and `-c`/`--config` with `model=` or `model_reasoning_effort=`. Claude Code: `--model` and
 * `--effort`. The last one of each wins, and nothing after a lone `--` is an option.
 */
function launchIn(cli: string, all: string[]): AgentLaunch {
  const options = Object.prototype.hasOwnProperty.call(OPTIONS, cli) ? OPTIONS[cli] : [];
  const unquoted = (text: string) => text.trim().replace(/^["'\\]+|["'\\]+$/g, '').trim();
  const found: AgentLaunch = {};
  for (let at = 1; at < all.length; at++) {
    const word = all[at];
    if (word === '--') break;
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
  return found;
}

export interface CommandAgent { cli: string; launch?: AgentLaunch }

/**
 * What a command line given to a shell starts, when that is an agent: the CLI, and what its command line named
 * for its run. The agent is the last command of the line that starts one. Words in front of its program that
 * only run it are read past: assignments (`A=b`), `env`, `sudo`, `command`, `exec`, `nohup`, `time`, `nice` and
 * `winpty` with their options, and the package runners `npx`, `bunx`, `pnpm dlx`/`exec` and `yarn dlx`. An agent
 * started through `sudo`, or with a variable set that moves its settings, is `elsewhere`: its saved defaults are
 * not where a visit reads them. `command_agent` in terminal_runtime.rs reads the same way; both are held to
 * scripts/agent-command-cases.json.
 */
export function agentOfCommand(command: string): CommandAgent | null {
  const commands = commandsOf(command);
  if (!commands) return null;
  let found: CommandAgent | null = null;
  let moved = false;
  for (const words of commands) {
    const agent = agentIn(words);
    if (agent) {
      const launch = clean({ ...launchIn(agent.cli, words.slice(agent.at)), ...(agent.elsewhere || moved ? { elsewhere: true } : {}) });
      found = { cli: agent.cli, ...(launch ? { launch } : {}) };
    }
    if (setsSettingsHome(words)) moved = true;
  }
  return found;
}

/** What a command line names for the run of the `cli` it starts. */
export function launchOfCommand(cli: string, command: string): AgentLaunch | undefined {
  const found = agentOfCommand(command);
  return found?.cli === cli ? found.launch : undefined;
}

/** An agent was started in this terminal on another computer, with what its command line named. */
export function keepRemoteLaunch(id: string, launch: AgentLaunch | null | undefined): void {
  const kept = clean(launch);
  const had = useAgentLaunchStore.getState().there[id];
  if (same(had, kept)) return;
  useAgentLaunchStore.setState((state) => {
    const there = { ...state.there };
    if (kept) there[id] = kept; else delete there[id];
    return { there };
  });
}

/** An agent was started in this terminal on another computer with `command`. */
export function noteRemoteLaunch(id: string, cli: string, command: string): void {
  keepRemoteLaunch(id, launchOfCommand(cli, command));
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
