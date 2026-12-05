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
  for (const { re, user, host, folder } of PROMPTS) {
    const m = re.exec(text);
    if (!m) continue;
    const seen: RemoteSeen = { folder: m[folder].trim() };
    if (user && m[user]) seen.user = m[user];
    if (host && m[host]) seen.host = m[host];
    return seen.folder ? seen : null;
  }
  return null;
}

const COMMAND_PROMPTS = PROMPTS.map(({ re }) => new RegExp(re.source.replace(/\$$/, '') + '\\s*(\\S.*)$'));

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

export function cliFromCommand(command: string): string | null {
  const first = command.trim().split(/\s+/)[0]?.replace(/^["']|["']$/g, '') ?? '';
  const name = first.split(/[\\/]/).pop()!.toLowerCase().replace(/\.(exe|cmd|bat|ps1)$/, '');
  return AGENT_PROGRAMS[name] ?? null;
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
