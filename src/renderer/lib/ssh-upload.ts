import { terminalRemote } from '../stores/terminal-remote-store';
import { useTerminalStore } from '../stores/terminal-store';
import { useSettingsStore } from '../stores/settings-store';
import { sshComputers } from '../stores/ssh-computers-store';
import { useToastStore } from '../stores/toast-store';
import { formatPathsForTerminal } from './dropped-paths';
import { useAgentLaunchStore } from './agent-launch';

function savedComputerId(id: string): string {
  const entry = terminalRemote(id);
  const recorded = useTerminalStore.getState().sessions.find((s) => s.id === id)?.ssh?.computer;
  if (recorded) return recorded;
  const host = (entry?.remote.host ?? '').toLowerCase();
  return host ? sshComputers().find((c) => c.host.toLowerCase() === host)?.id ?? '' : '';
}

/**
 * Where a file for this terminal's agent has to go when the agent is not where the terminal's ssh went: the
 * computer the person went on to with an ssh typed there (`inner`), or nowhere the app can reach (`su`, a
 * container, an ssh whose line could not be read).
 */
function further(id: string): { inner?: { host: string; user?: string; port?: number }; unreachable: boolean } {
  const entry = terminalRemote(id);
  const apart = !!entry?.elsewhere || !!useAgentLaunchStore.getState().there[id]?.elsewhere;
  return { inner: entry?.inner, unreachable: apart && !entry?.inner };
}

function computerName(id: string): string {
  const entry = terminalRemote(id);
  const inner = further(id).inner;
  if (inner) return inner.host;
  const saved = sshComputers().find((c) => c.id === savedComputerId(id));
  return saved?.name ?? entry?.seen.host ?? entry?.remote.host ?? 'the other computer';
}

export async function sendToRemote(id: string, paths: string[]): Promise<string[]> {
  if (!terminalRemote(id)) throw new Error('This terminal is not connected to another computer.');
  if (!window.spalestudio.terminalSshUpload) throw new Error('This build cannot send files over ssh yet.');
  const keyFile = useSettingsStore.getState().settings.sshKeyFile ?? '';
  const { inner, unreachable } = further(id);
  // Sent to the computer the ssh went to, the file would be on the wrong one, and its path would name nothing
  // where the agent is.
  if (unreachable) throw new Error('This agent is a step further than this terminal’s ssh went (su, a container, or an ssh typed in a way SpaleStudio could not read), so a file cannot be sent to it from here.');
  const result = inner
    ? await window.spalestudio.terminalSshUpload(id, '', keyFile, paths, inner)
    : await window.spalestudio.terminalSshUpload(id, savedComputerId(id), keyFile, paths);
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
