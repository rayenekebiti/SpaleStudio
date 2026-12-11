import type { TerminalSession } from '../../shared/types';
import { useTerminalStore } from '../stores/terminal-store';
import { useSwarmStore } from '../stores/swarm-store';
import { useAgentScreenStore, type ScreenMode } from './agent-screen';

// A tile comes back in the permission mode its agent was in when the app closed. That mode can be changed where
// the app does not see it: Shift+Tab in Claude Code's own terminal, or `/permissions`. So the mode the CLI shows on
// its screen (`lib/agent-screen.ts`) is the one the tile keeps: `autoAccept` for bypass, `permission` for auto and
// accept edits, neither for manual. The project saves those (`buildTerminalConfigs`) and a restore launches the
// agent with them (`App.tsx`). Plan mode is a step on the way, not a mode a tile is kept in: the tile keeps the one
// it had before. A Swarm agent keeps its own mode in the Swarm (its permission chip), so its terminal is left alone.

/** The fields a tile keeps for a mode its agent shows, or null when they already say it (or for plan mode). */
export function tileModePatch(mode: ScreenMode | undefined, session: Pick<TerminalSession, 'autoAccept' | 'permission'>):
  Pick<TerminalSession, 'autoAccept' | 'permission'> | null {
  if (!mode || mode === 'plan') return null;
  const autoAccept = mode === 'skip';
  const permission = mode === 'auto' || mode === 'edits' ? mode : undefined;
  return !!session.autoAccept === autoAccept && session.permission === permission ? null : { autoAccept, permission };
}

function heldBySwarm(id: string): boolean {
  return Object.values(useSwarmStore.getState().swarms).some((swarm) => swarm.agents.some((agent) => agent.sessionId === id));
}

/** Keeps a tile's saved mode the one its agent's screen shows. */
export function keepTileMode(id: string, mode: ScreenMode | undefined): void {
  const session = useTerminalStore.getState().sessions.find((row) => row.id === id);
  if (!session || session.type !== 'agent' || (session.cliId ?? 'claude') !== 'claude' || heldBySwarm(id)) return;
  const patch = tileModePatch(mode, session);
  if (!patch) return;
  useTerminalStore.setState((state) => ({ sessions: state.sessions.map((row) => (row.id === id ? { ...row, ...patch } : row)) }));
}

let started = false;
/** Starts keeping modes; once is enough, later calls do nothing. */
export function startTileModeMemory(): void {
  if (started) return;
  started = true;
  useAgentScreenStore.subscribe((state, before) => {
    if (state.byId === before.byId) return;
    for (const [id, seen] of Object.entries(state.byId)) {
      if (seen.cli === 'claude' && seen.mode && seen.mode !== before.byId[id]?.mode) keepTileMode(id, seen.mode);
    }
  });
}
