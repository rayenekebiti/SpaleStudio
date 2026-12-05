import { DANGEROUS_PATTERNS } from './constants';

export interface DangerousAction {
  id: string;
  label: string;
}

export const DANGEROUS_ACTIONS: readonly DangerousAction[] = [
  { id: 'delete-workspace', label: 'Delete workspace' },
  { id: 'run-shell', label: 'Run a shell command' },
  { id: 'install-package', label: 'Install a package' },
  { id: 'modify-files', label: 'Modify files' },
  { id: 'send-message', label: 'Send a message' },
] as const;

const DANGEROUS_ACTION_IDS: ReadonlySet<string> = new Set(
  DANGEROUS_ACTIONS.map((a) => a.id),
);

export function requiresConfirmation(intent: string): boolean {
  return DANGEROUS_ACTION_IDS.has(intent);
}


const HARD_BLOCKLIST: { pattern: RegExp; reason: string }[] = [
  { pattern: /\brm\s+(-[a-z]*r[a-z]*f|-[a-z]*f[a-z]*r)\s+\/(?:\s|$|\*)/i, reason: 'Recursive deletion of the root filesystem' },
  { pattern: /\brm\s+-rf\s+(~|\$HOME)\b/i, reason: 'Recursive deletion of the home directory' },
  { pattern: /\bmkfs\.[a-z0-9]+\b/i, reason: 'Creating a filesystem will erase the device' },
  { pattern: /\bformat\s+[a-z]:/i, reason: 'Formatting a drive will erase all data' },
  { pattern: /\bdd\b[^|]*\bof=\/dev\/(sd|nvme|hd|disk|vd)/i, reason: 'dd writing directly to a disk device' },
  { pattern: />\s*\/dev\/(sd|nvme|hd|disk|vd)[a-z0-9]*/i, reason: 'Writing directly to a disk device' },
  { pattern: /:\s*\(\s*\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/, reason: 'Fork bomb will crash the system' },
  { pattern: /\bcurl\b[^|]*\|\s*(sudo\s+)?(sh|bash|zsh)\b/i, reason: 'Piping a downloaded script straight into a shell' },
  { pattern: /\bwget\b[^|]*\|\s*(sudo\s+)?(sh|bash|zsh)\b/i, reason: 'Piping a downloaded script straight into a shell' },
  { pattern: /\b(shutdown|reboot|halt|poweroff)\b/i, reason: 'This will shut down or restart the system' },
];

export function isBlockedCommand(cmd: string): { blocked: boolean; reason?: string } {
  const normalized = (cmd ?? '').trim();
  if (!normalized) return { blocked: false };

  for (const entry of HARD_BLOCKLIST) {
    if (entry.pattern.test(normalized)) {
      return { blocked: true, reason: entry.reason };
    }
  }

  for (const entry of DANGEROUS_PATTERNS) {
    if (entry.severity === 'danger' && entry.pattern.test(normalized)) {
      return { blocked: true, reason: entry.reason };
    }
  }

  return { blocked: false };
}


const ALLOWED_COMMANDS: ReadonlySet<string> = new Set([
  'ls', 'dir', 'pwd', 'cd', 'echo', 'cat', 'less', 'more', 'head', 'tail',
  'whoami', 'hostname', 'date', 'uptime', 'env', 'printenv', 'which', 'where',
  'whereis', 'type', 'file', 'stat', 'wc', 'tree', 'df', 'du', 'free',
  'git', 'node', 'npm', 'pnpm', 'yarn', 'bun', 'python', 'python3', 'pip',
  'code', 'history', 'help', 'man', 'clear', 'cls',
]);

const SHELL_CONTROL = /[;&|`$><]|\$\(|&&|\|\|/;

const SAFE_SUBCOMMANDS: Record<string, ReadonlySet<string>> = {
  git: new Set(['status', 'log', 'diff', 'branch', 'show', 'remote', 'config', 'rev-parse', 'describe', 'blame']),
  npm: new Set(['list', 'ls', 'outdated', 'view', 'info', 'help', 'config', 'root', 'prefix']),
  pnpm: new Set(['list', 'ls', 'outdated', 'view', 'why', 'root']),
  yarn: new Set(['list', 'info', 'why', 'config']),
  pip: new Set(['list', 'show', 'freeze']),
};

export function isAllowedCommand(cmd: string): boolean {
  const normalized = (cmd ?? '').trim();
  if (!normalized) return false;

  if (SHELL_CONTROL.test(normalized)) return false;

  const tokens = normalized.split(/\s+/);
  const head = tokens[0].toLowerCase();
  if (!ALLOWED_COMMANDS.has(head)) return false;

  const safeSubs = SAFE_SUBCOMMANDS[head];
  if (safeSubs) {
    const sub = (tokens[1] ?? '').toLowerCase();
    return safeSubs.has(sub);
  }

  return true;
}
