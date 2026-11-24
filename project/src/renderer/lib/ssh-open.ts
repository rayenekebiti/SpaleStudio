import type { TerminalSession } from '../../shared/types';
import { AGENT_CMD, getAgentCli } from '../../shared/agent-clis';
import { createCommandSession } from './create-terminal-session';
import { expectSshLaunch } from './ssh-launch';
import { SSH_PLAIN, type SshComputer } from './ssh-computers';
import { sshLine } from '../stores/ssh-computers-store';
import { useTerminalStore } from '../stores/terminal-store';
import { useSettingsStore } from '../stores/settings-store';
import { useCliCapsStore } from '../stores/cli-caps-store';
import { spacePermissionFor, spacePermissionLaunch, type SpacePermission } from './agent-launch-options';

type CommandOptions = Parameters<typeof createCommandSession>[0];

async function adminAllowed(computer: SshComputer, cliId?: string): Promise<boolean> {
  const key = `${computer.id}:${cliId ?? 'shell'}`;
  const remembered = useSettingsStore.getState().settings.sshAdminChoices?.[key];
  if (remembered) return remembered === 'allow';
  const agent = cliId ? (getAgentCli(cliId)?.name ?? cliId) : 'A shell';
  const answer = (await window.spalestudio.showAdminConsent?.(agent, computer.name).catch(() => 'deny' as const)) ?? 'deny';
  const [choice, remember] = answer.split(':') as ['allow' | 'deny', string | undefined];
  if (remember === 'remember') {
    await useSettingsStore.getState().updateSettings({ sshAdminChoices: { ...(useSettingsStore.getState().settings.sshAdminChoices ?? {}), [key]: choice } });
  }
  return choice === 'allow';
}

export async function openSshSession(
  computer: SshComputer,
  cliId: string | null | undefined,
  options: Pick<CommandOptions, 'cwd' | 'signal' | 'onPreparationProgress' | 'name' | 'historyKey' | 'historyArchiveId'> = {},
  background = false,
  permission?: SpacePermission,
  resume = false,
): Promise<TerminalSession> {
  const cli = cliId && cliId !== SSH_PLAIN ? getAgentCli(cliId) : undefined;
  const admin = computer.admin ? await adminAllowed(computer, cli?.id) : false;
  const session = await createCommandSession({
    ...options, name: options.name || computer.name, command: sshLine({ ...computer, admin }), resourceProvider: 'unknown',
  }, background);
  const level = cli && permission ? spacePermissionFor(cli.id, permission, useCliCapsStore.getState().caps[cli.id]?.permissionModes) : 'ask';
  const flags = cli ? spacePermissionLaunch(cli.id, level) : null;
  const args = (flags?.args ?? []).filter((arg) => /^[A-Za-z0-9_.:=/-]+$/.test(arg));
  const bin = cli ? AGENT_CMD[cli.id] : undefined;
  const fresh = bin ? [bin, ...args].join(' ') : null;
  const continued = resume && fresh && cli?.continueTemplate && /^\{command\}( --?[A-Za-z][A-Za-z-]*)+$/.test(cli.continueTemplate)
    ? cli.continueTemplate.replace('{command}', fresh) : null;
  expectSshLaunch(session.id, {
    computerId: computer.id, password: !!computer.password,
    command: continued ?? fresh,
    ...(continued && fresh ? { fallback: fresh } : {}),
    ...(flags && Object.keys(flags.env).length ? { env: flags.env } : {}),
    ...(cli ? { cliId: cli.id } : {}),
  });
  if (cli && level !== 'ask') {
    const patch = level === 'skip' ? { autoAccept: true } : { permission: level };
    useTerminalStore.setState((s) => ({ sessions: s.sessions.map((x) => (x.id === session.id ? { ...x, ...patch } : x)) }));
  }
  return session;
}
