import { antigravityInstallCommand } from './antigravity-install';
import { opencodeInstallCommand } from './opencode-install';
import { npmAgentInstallCommand, npmCliPackage, npmPosixInstallCommand } from './npm-agent-install';
import { resolveAgentCli } from './resource-provider';
import { AGENT_CLIS, type AgentCli } from '../../shared/agent-clis';
import { createTerminalSession } from './create-terminal-session';
import { useToastStore } from '../stores/toast-store';
import { useCliInstallStore } from '../stores/cli-install-store';
import { writeTerminal } from './terminal-input';

export async function probeAgentClis(): Promise<Record<string, boolean>> {
  const entries = await Promise.all(
    AGENT_CLIS.map(async (cli) => {
      try {
        const res = await resolveAgentCli(cli.id);
        return [cli.id, !!res && !('error' in res)] as const;
      } catch {
        return [cli.id, false] as const;
      }
    }),
  );
  return Object.fromEntries(entries);
}

const pendingInstalls = new Set<string>();
export const cliInstallPreparationPending = (cliId: string): boolean => pendingInstalls.has(cliId);

export async function installAgentCli(cli: AgentCli): Promise<void> {
  const command = cli.installCmd?.trim();

  if (!command) {
    if (cli.installDocs) {
      try {
        await window.spalestudio.fsOpenExternal(cli.installDocs);
        useToastStore.getState().addToast(
          'info',
          `${cli.name} has no one-command install — opening its docs.`,
        );
        return;
      } catch { }
    }
    useToastStore.getState().addToast(
      'info',
      `${cli.name}: ${cli.installHint || 'see its documentation to install'}.`,
    );
    return;
  }

  if (pendingInstalls.has(cli.id) || useCliInstallStore.getState().isInstalling(cli.id)) return;
  pendingInstalls.add(cli.id);

  try {
    const windows = typeof navigator !== 'undefined' && /Windows|Win32|Win64/i.test(navigator.userAgent + ' ' + navigator.platform);
    const verifiedCommand = cli.id === 'antigravity' ? antigravityInstallCommand
      : npmCliPackage(cli) && !windows ? (token: string) => npmPosixInstallCommand(cli, token, cli.id === 'opencode')
      : cli.id === 'opencode' ? opencodeInstallCommand
      : npmCliPackage(cli) ? (token: string) => npmAgentInstallCommand(cli, token) : undefined;
    const completionToken = verifiedCommand ? crypto.randomUUID() : undefined;
    const session = await createTerminalSession({
      name: `Install ${cli.name}`,
      keepName: true,
      workspaceScope: 'project',
      ...(completionToken && (windows || cli.id === 'antigravity') ? { shell: 'powershell.exe', shellArgs: ['-NoLogo', '-NoProfile'] } : {}),
    }, true);
    useCliInstallStore.getState().beginInstall(cli.id, cli.name, session.id, completionToken);
    await window.spalestudio.terminalStart(session.id, 120, 30);
    await writeTerminal(session.id, `${verifiedCommand && completionToken ? verifiedCommand(completionToken) : command}\r`);
  } catch (err) {
    useCliInstallStore.getState().failInstall(cli.id, (err as Error).message);
    useToastStore.getState().addToast(
      'error',
      `Could not install ${cli.name}: ${(err as Error).message}`,
    );
  } finally {
    pendingInstalls.delete(cli.id);
  }
}
