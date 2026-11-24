import { quotePath } from './dropped-paths';

const POSIX_SHELL = /(^|[\\/])(bash|sh|zsh|fish|dash)(\.exe)?$/i;
const CMD_SHELL = /(^|[\\/])cmd(\.exe)?$/i;
const WINDOWS_PATH = /^[A-Za-z]:[\\/]/;

export function shellPath(shell: string, dir: string): string {
  if (POSIX_SHELL.test((shell || '').trim()) && WINDOWS_PATH.test(dir)) {
    return `/${dir[0].toLowerCase()}${dir.slice(2).replace(/\\/g, '/')}`;
  }
  return dir;
}

export function cdCommandFor(shell: string, dir: string): string {
  const quoted = quotePath(shellPath(shell, dir));
  return CMD_SHELL.test((shell || '').trim()) ? `cd /d ${quoted}` : `cd ${quoted}`;
}
