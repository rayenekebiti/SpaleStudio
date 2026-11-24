import { terminalRemote } from '../stores/terminal-remote-store';
import { useTerminalStore } from '../stores/terminal-store';
import { useSettingsStore } from '../stores/settings-store';
import { sshComputers } from '../stores/ssh-computers-store';
import { useToastStore } from '../stores/toast-store';
import { formatPathsForTerminal } from './dropped-paths';

function savedComputerId(id: string): string {
  const entry = terminalRemote(id);
  const recorded = useTerminalStore.getState().sessions.find((s) => s.id === id)?.ssh?.computer;
  if (recorded) return recorded;
  const host = (entry?.remote.host ?? '').toLowerCase();
  return host ? sshComputers().find((c) => c.host.toLowerCase() === host)?.id ?? '' : '';
}

function computerName(id: string): string {
  const entry = terminalRemote(id);
  const saved = sshComputers().find((c) => c.id === savedComputerId(id));
  return saved?.name ?? entry?.seen.host ?? entry?.remote.host ?? 'the other computer';
}

export async function sendToRemote(id: string, paths: string[]): Promise<string[]> {
  if (!terminalRemote(id)) throw new Error('This terminal is not connected to another computer.');
  if (!window.spalestudio.terminalSshUpload) throw new Error('This build cannot send files over ssh yet.');
  const keyFile = useSettingsStore.getState().settings.sshKeyFile ?? '';
  const result = await window.spalestudio.terminalSshUpload(id, savedComputerId(id), keyFile, paths);
  return result.paths;
}

export function pasteOverSsh(id: string, local: string[], paste: (text: string) => void,
  status?: (text: string, sticky?: boolean) => void): boolean {
  if (!local.length || !terminalRemote(id)) return false;
  const where = computerName(id);
  const say = status ?? ((text: string, sticky?: boolean) => { if (!sticky) useToastStore.getState().addToast('info', text, 3500); });
  say(local.length === 1 ? `Sending it to ${where}…` : `Sending ${local.length} files to ${where}…`, true);
  void sendToRemote(id, local).then((paths) => {
    paste(formatPathsForTerminal(paths));
    say(paths.length === 1 ? `Sent to ${where}. Press Enter to send it to the agent.` : `${paths.length} files sent to ${where}. Press Enter to send them.`);
  }).catch((error) => {
    const text = error instanceof Error ? error.message : String(error);
    if (status) status(text); else useToastStore.getState().addToast('error', text.replace(/^Error:\s*/, ''), 8000);
  });
  return true;
}
