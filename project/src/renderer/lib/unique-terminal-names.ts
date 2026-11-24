import { useTerminalStore } from '../stores/terminal-store';
import { renameSession } from './session-actions';
import { uniqueTerminalNames } from './terminal-names';
import type { TerminalSession } from '../../shared/types';

export function wireUniqueTerminalNames(): () => void {
  if (window.spalestudio?.isFloatingWindow?.()) return () => {};
  let repairing = false;
  const repair = (sessions: readonly TerminalSession[], previous: readonly TerminalSession[]) => {
    if (repairing) return;
    const renames = uniqueTerminalNames(sessions, previous);
    if (renames.size === 0) return;
    repairing = true;
    try {
      for (const [id, name] of renames) renameSession(id, name);
    } finally {
      repairing = false;
    }
  };
  repair(useTerminalStore.getState().sessions, []);
  return useTerminalStore.subscribe((state, previous) => {
    if (state.sessions !== previous.sessions) repair(state.sessions, previous.sessions);
  });
}
