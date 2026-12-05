import type { CliResolution } from '../../shared/types';
import { launchLog } from './swarm/launch-log';
import { reportSwarmLaunchFailure } from './swarm/launch-failure';
import { onTerminalExit } from './swarm/terminal-feed';
import { useTerminalStore } from '../stores/terminal-store';

const EARLY_EXIT_MS = 10 * 60_000;

export type TerminalLaunchKind = 'terminal' | 'agent' | 'command' | 'split';

export interface TerminalLaunchTrace {
  step: (message: string) => void;
  cli: (resolution: CliResolution) => void;
  ready: (session: { id: string; shell?: string }) => void;
  failed: (error: unknown) => void;
}

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

function isCancel(error: unknown): boolean {
  const name = (error as { name?: string } | null)?.name;
  return name === 'AbortError' || name === 'CliInstallingError';
}

export function traceTerminalLaunch(kind: TerminalLaunchKind, cli?: string, report = true): TerminalLaunchTrace {
  const started = now();
  const label = cli ? `${kind} ${cli}` : kind;
  const at = () => now() - started;
  launchLog(label, 0, 'start');
  return {
    step: (message) => launchLog(label, at(), message),
    cli: (r) => launchLog(label, at(), `cli ${r.resolvedFrom || r.file}${r.source ? ' via ' + r.source : ''}${r.version ? ' v' + r.version : ''}`),
    ready: (session) => {
      launchLog(label, at(), `terminal ${session.id} ready${session.shell ? ` (${session.shell})` : ''}`);
      if (!cli || !report) return;
      const readyAt = now();
      const off = onTerminalExit((id, code) => {
        if (id !== session.id) return;
        stop();
        const ran = now() - readyAt;
        if (typeof code !== 'number' || code === 0 || ran > EARLY_EXIT_MS) return;
        setTimeout(() => {
          if (!useTerminalStore.getState().sessions.some((s) => s.id === id)) return;
          const message = `CLI stopped: exited with code ${code}`;
          launchLog(label, at(), `${message} after ${Math.round(ran)} ms`);
          reportSwarmLaunchFailure(message, `${cli} terminal`, { uptimeMs: Math.round(ran) });
        }, 300);
      });
      const timer = setTimeout(() => stop(), EARLY_EXIT_MS);
      function stop() { off(); clearTimeout(timer); }
    },
    failed: (error) => {
      if (isCancel(error)) { launchLog(label, at(), 'cancelled'); return; }
      const message = (error as Error)?.message ?? String(error);
      launchLog(label, at(), `failed: ${message}`);
      if (cli && report) reportSwarmLaunchFailure(message, `${cli} terminal`, { launchTotalMs: Math.round(at()) });
    },
  };
}
