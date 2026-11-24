import type { AgentCli } from '../../shared/agent-clis';
import type { SetupItem, SetupProgress } from '../../shared/setup-plan';
import { runSetupToolSequence, waitForVerifiedSetupInstall } from '../../shared/setup-runner';
import { useCliInstallStore, PHASE_LABEL, type CliInstall } from '../stores/cli-install-store';
import { installAgentCli } from './install-agent-cli';
import { resolveAgentCli } from './resource-provider';

function installAndWait(cli: AgentCli, progress: (percent: number, message: string) => void): Promise<void> {
  return waitForVerifiedSetupInstall<CliInstall>({
    current: () => useCliInstallStore.getState().getInstall(cli.id),
    subscribe: listener => useCliInstallStore.subscribe(state => listener(state.getInstall(cli.id))),
    start: () => installAgentCli(cli),
    progress: install => progress(Math.round(install.progress * 100), install.error || PHASE_LABEL[install.phase]),
  });
}

let running = false;

export async function runSetupTools(items: readonly SetupItem[], options: {
  cancelled: () => boolean;
  progress: (progress: SetupProgress) => void;
}) {
  if (running) throw new Error('Setup is already running.');
  running = true;
  try {
    return await runSetupToolSequence(items, {
      ...options,
      installCli: async (cli, progress) => {
        await installAndWait(cli, progress);
        const resolved = await resolveAgentCli(cli.id);
        if (!resolved || 'error' in resolved) throw new Error('The installer finished, but the agent launcher could not be found. Check its output, then retry.');
      },
      installNative: async (id, progress) => {
        const off = window.spalestudio.onSetupProgress?.(event => {
          if (event.id === id) progress(event.percent, event.message);
        });
        try {
          const result = await window.spalestudio.setupRun([id]);
          const outcome = result.outcomes.find(row => row.id === id);
          return { success: outcome?.ok === true, error: outcome?.error || (result.cancelled ? 'Installation stopped before this tool finished.' : undefined) };
        } finally { off?.(); }
      },
    });
  } finally { running = false; }
}
