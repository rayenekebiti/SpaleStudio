import type { TerminalRemote } from '../../shared/types';

export interface RemoteSeen {
  folder?: string;
  host?: string;
  user?: string;
}

const NAME = '[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}';
const WIN_PATH = '(?:[A-Za-z]:\\\\|\\\\\\\\)[^<>|"*?\\r\\n]{0,255}';
const POSIX_PATH = '(?:~|/)[^\\r\\n]{0,255}?';

const PROMPTS: Array<{ re: RegExp; user?: number; host?: number; folder: number }> = [
  { re: new RegExp(`^(?:([^\\s@]{1,80})@(${NAME}) )?(${WIN_PATH})>$`), user: 1, host: 2, folder: 3 },
  { re: new RegExp(`^(?:\\([^()]{1,40}\\) )?PS (${WIN_PATH}|${POSIX_PATH})>$`), folder: 1 },
  { re: new RegExp(`^(?:\\([^()]{1,40}\\) ?)?(${NAME})@(${NAME}):\\s?(${POSIX_PATH})\\s?[$#%]$`), user: 1, host: 2, folder: 3 },
  { re: new RegExp(`^\\[(${NAME})@(${NAME}) ([^\\]\\r\\n]{1,255})\\][$#%]$`), user: 1, host: 2, folder: 3 },
];

export function remoteFromPrompt(line: string): RemoteSeen | null {
  const text = line.replace(/\s+$/, '');
  if (!text || text.length > 400) return null;
  for (const prompt of PROMPTS) {
    const m = prompt.re.exec(text);
    if (m) return seenIn(m, prompt);
  }
  return null;
}

function seenIn(m: RegExpExecArray, { user, host, folder }: (typeof PROMPTS)[number]): RemoteSeen | null {
  const seen: RemoteSeen = { folder: m[folder].trim() };
  if (user && m[user]) seen.user = m[user];
  if (host && m[host]) seen.host = m[host];
  return seen.folder ? seen : null;
}

const COMMAND_PROMPTS = PROMPTS.map(({ re }) => new RegExp(re.source.replace(/\$$/, '') + '\\s*(\\S.*)$'));

/** What the prompt a command was typed at shows of where it is (`me@lab-pc:~$ codex`), as `remoteFromPrompt` reads a bare one. */
export function remoteFromCommandLine(line: string): RemoteSeen | null {
  const text = line.replace(/\s+$/, '');
  if (!text || text.length > 600) return null;
  for (let index = 0; index < PROMPTS.length; index++) {
    const m = COMMAND_PROMPTS[index].exec(text);
    if (m) return seenIn(m, PROMPTS[index]);
  }
  return null;
}

export function remoteCommand(line: string): string | null {
  const text = line.replace(/\s+$/, '');
  if (!text || text.length > 600) return null;
  for (const re of COMMAND_PROMPTS) {
    const m = re.exec(text);
    if (m) return m[m.length - 1].trim() || null;
  }
  return null;
}

const AGENT_PROGRAMS: Record<string, string> = {
  claude: 'claude', codex: 'codex', opencode: 'opencode', kimi: 'kimi', grok: 'grok-build', agy: 'antigravity',
  gemini: 'gemini', aider: 'aider', cline: 'cline', qwen: 'qwen-coder', 'qwen-coder': 'qwen-coder',
  'cursor-agent': 'cursor', droid: 'droid', copilot: 'copilot',
};
const AGENT_CLIS = new Set(Object.values(AGENT_PROGRAMS));

/** The agent a program name (`codex`, already without its path and extension) starts. */
export const programCli = (name: string): string | null =>
  (Object.prototype.hasOwnProperty.call(AGENT_PROGRAMS, name) ? AGENT_PROGRAMS[name] : null);

/** One of the agents a command typed over ssh can start, by its id. */
export const isAgentCli = (cli: unknown): cli is string => typeof cli === 'string' && AGENT_CLIS.has(cli);

export function cliFromCommand(command: string): string | null {
  const first = command.trim().split(/\s+/)[0]?.replace(/^["']|["']$/g, '') ?? '';
  return programCli(first.split(/[\\/]/).pop()!.toLowerCase().replace(/\.(exe|cmd|bat|ps1)$/, ''));
}

// What stands before the place a line was begun at and is still not a shell's prompt: a REPL's (`>>>`, `...:`,
// `In [1]:`, `irb(main):001:0>`, `mysql>`, `postgres=#`), a continuation line, an agent's own input line (`>`,
// `›`), a debugger's.
const NOT_A_SHELL = /^(?:>{1,3}|\.{3}:?|›|In \[\d*\]:|irb\([^)]*\)[\d:]*[>*]|\((?:Pdb|gdb|lldb)\)|[\w.:-]+(?:[=-][#>]|>))$/i;

/**
 * Whether the text before the place the person began typing a line is a shell's prompt that none of the known
 * patterns reads (`❯`, `➜  dir git:(main)`, fish's `me@box ~/dir>`, a bare `$`). Not when it is empty (a line
 * begun at the start of a row answers a program, not a shell), a program's question (it ends in `:` or `?`), or
 * a REPL's, a debugger's or an agent's own input line.
 */
export function shellPrompt(prompt: string): boolean {
  const text = prompt.trim();
  return !!text && text.length <= 400 && !NOT_A_SHELL.test(text) && !/[:?]$/.test(text);
}

export function remoteFromTitle(title: string): RemoteSeen | null {
  const m = new RegExp(`^(${NAME})@(${NAME}):\\s?((?:~|/)[^\\r\\n]{0,255})$`).exec(title.trim());
  return m ? { user: m[1], host: m[2], folder: m[3].trim() } : null;
}

export function isAddress(host: string): boolean {
  return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || (host.includes(':') && /^[0-9a-f:.%\w]+$/i.test(host));
}

export interface RemoteView {
  device: string;
  address: string;
  folder: string;
  port: number | null;
}

export function remoteView(remote: TerminalRemote, seen: RemoteSeen = {}): RemoteView {
  const typed = remote.host ?? '';
  const typedIsAddress = !!typed && isAddress(typed);
  const name = typedIsAddress && seen.host ? seen.host : typed || seen.host || '';
  const user = remote.user || seen.user || '';
  const address = remote.address || (typedIsAddress ? typed : '');
  return {
    device: name ? (user ? `${user}@${name}` : name) : user,
    address: address && address.toLowerCase() !== name.toLowerCase() ? address : '',
    folder: seen.folder ?? '',
    port: remote.port && remote.port !== 22 ? remote.port : null,
  };
}

export function remoteFolderLeaf(folder: string, user?: string): string {
  const text = folder.trim().replace(/[\\/]+$/, '');
  if (!text) return folder.trim();
  const home = /^[A-Za-z]:\\Users\\([^\\]+)$/i.exec(text) ?? /^\/(?:home|Users)\/([^/]+)$/.exec(text);
  if (text === '~' || text === '/root' || (home && (!user || home[1].toLowerCase() === user.toLowerCase()))) return '~';
  const leaf = text.split(/[\\/]/).pop() ?? '';
  return leaf || text;
}

export function remoteSummary(view: RemoteView, localFolder: string): string {
  const lines = [`SSH${view.device ? `: ${view.device}` : ''}`];
  if (view.address || view.port) lines.push(`Address: ${[view.address, view.port ? `port ${view.port}` : ''].filter(Boolean).join(', ')}`);
  if (view.folder) lines.push(`Folder there: ${view.folder}`);
  if (localFolder) lines.push(`Opened from: ${localFolder}`);
  return lines.join('\n');
}
