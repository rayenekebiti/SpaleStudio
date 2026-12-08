import { useEffect } from 'react';
import { useTerminalStore } from '../stores/terminal-store';
import { applyTerminalRuntimeSnapshots } from '../lib/terminal-runtime';
import { observeTerminalRemotes } from '../stores/terminal-remote-store';
import { observeAgentLaunches } from '../lib/agent-launch';
import { reportDiagnostic } from '../stores/diagnostic-report-store';
import { technicalDetails } from '../lib/diagnostic-details';

export function useTerminalRuntime(): void {
  useEffect(() => {
    const api = window.spalestudio;
    if (!api.terminalRuntimeStates) return;
    let disposed = false;
    let running = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let failed = false;
    const tick = async () => {
      if (disposed || running) return;
      running = true;
      try {
        if (useTerminalStore.getState().sessions.length) {
          const snapshots = await api.terminalRuntimeStates!();
          if (!disposed && Array.isArray(snapshots)) {
            const live = useTerminalStore.getState().sessions.map((session) => session.id);
            observeTerminalRemotes(snapshots, live);
            observeAgentLaunches(snapshots, live);
            try { await applyTerminalRuntimeSnapshots(snapshots); failed = false; }
            catch (error) {
              if (!failed) reportDiagnostic('app-error', 'Could not reopen the terminal shell',
                'The saved terminal history remains available.', undefined,
                technicalDetails(error, 'terminal', 'restore-terminal'));
              failed = true;
            }
          }
        }
      } catch { }
      finally {
        running = false;
        if (!disposed) timer = setTimeout(() => { void tick(); }, 1000);
      }
    };
    const wake = () => { if (timer) clearTimeout(timer); void tick(); };
    const offExit = api.onTerminalExit(wake);
    void tick();
    return () => { disposed = true; if (timer) clearTimeout(timer); offExit(); };
  }, []);
}
