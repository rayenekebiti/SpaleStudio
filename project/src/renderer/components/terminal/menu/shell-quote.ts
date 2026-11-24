export type ShellKind = 'powershell' | 'pwsh' | 'cmd' | 'posix' | 'wsl';

const PWSH = /(^|[\\/])pwsh(\.exe)?$/i;
const POWERSHELL = /(^|[\\/])powershell(\.exe)?$/i;
const CMD = /(^|[\\/])cmd(\.exe)?$/i;
const WSL = /(^|[\\/])wsl(\.exe)?$/i;
const POSIX = /(^|[\\/])(bash|sh|zsh|fish|dash|ash)(\.exe)?$/i;

export function shellKindOf(shell: string | undefined | null): ShellKind {
  const s = (shell || '').trim();
  if (!s) return 'cmd';
  if (PWSH.test(s)) return 'pwsh';
  if (POWERSHELL.test(s)) return 'powershell';
  if (CMD.test(s)) return 'cmd';
  if (WSL.test(s)) return 'wsl';
  if (POSIX.test(s)) return 'posix';
  return /\.exe$/i.test(s) ? 'cmd' : 'posix';
}

export function isWslKind(kind: ShellKind): boolean {
  return kind === 'wsl';
}

export function quotePosix(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

export function quotePwsh(s: string): string {
  return `'${s.replace(/'/g, `''`)}'`;
}

export function quoteCmd(s: string): string {
  return `"${s.replace(/"/g, `""`)}"`;
}

export function quoteFor(kind: ShellKind, s: string): string {
  switch (kind) {
    case 'pwsh':
    case 'powershell':
      return quotePwsh(s);
    case 'cmd':
      return quoteCmd(s);
    default:
      return quotePosix(s);
  }
}

export function doubleQuoteFor(kind: ShellKind, s: string): string {
  switch (kind) {
    case 'pwsh':
    case 'powershell':
      return `"${s.replace(/[`"$]/g, (m) => `\`${m}`)}"`;
    case 'cmd':
      return `"${s.replace(/"/g, '""').replace(/%/g, '%%')}"`;
    default:
      return `"${s.replace(/[\\"$`]/g, (m) => `\\${m}`)}"`;
  }
}

export function shellPathFor(kind: ShellKind, path: string): string {
  const win = /^[A-Za-z]:[\\/]/.test(path);
  if (!win) return path;
  const drive = path[0].toLowerCase();
  const rest = path.slice(2).replace(/\\/g, '/');
  if (kind === 'wsl') return `/mnt/${drive}${rest}`;
  if (kind === 'posix') return `/${drive}${rest}`;
  return path;
}

export function cdLineFor(kind: ShellKind, dir: string): string {
  const quoted = quoteFor(kind, shellPathFor(kind, dir));
  return kind === 'cmd' ? `cd /d ${quoted}` : `cd ${quoted}`;
}


export function pipeFileInto(kind: ShellKind, file: string, command: string): string {
  const f = shellPathFor(kind, file);
  switch (kind) {
    case 'pwsh':
    case 'powershell':
      return `Get-Content -Raw -LiteralPath ${quotePwsh(f)} | ${command}`;
    case 'cmd':
      return `type ${quoteCmd(f)} | ${command}`;
    default:
      return `${command} < ${quotePosix(f)}`;
  }
}

export function chainFor(kind: ShellKind, parts: string[]): string {
  if (kind === 'cmd') return parts.join(' & ');
  return parts.join('; ');
}

export function echoFor(kind: ShellKind, text: string): string {
  if (kind === 'cmd') return `echo ${text}`;
  if (kind === 'pwsh' || kind === 'powershell') return `Write-Output ${quotePwsh(text)}`;
  return `echo ${quotePosix(text)}`;
}
