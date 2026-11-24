import { useTerminalStore } from '../stores/terminal-store';
import { useDockStore } from '../stores/dock-store';
import { createAgentSession, createTerminalSession } from './create-terminal-session';
import { cdCommandFor } from './shell-paths';
import { writeTerminal } from './terminal-input';

export function renameSession(id: string, rawName: string): boolean {
  const name = rawName.trim();
  if (!name) return false;
  if (!useTerminalStore.getState().renameSession(id, name)) return false;
  const dock = useDockStore.getState();
  dock.updateTabName(`dock_agent_${id}`, name);
  dock.updateTabName(`dock_terminal_${id}`, name);
  return true;
}

export function cdSession(id: string, dir: string): boolean {
  const session = useTerminalStore.getState().sessions.find((s) => s.id === id);
  if (!session) return false;
  writeTerminal(id, `${cdCommandFor(session.shell, dir)}\r`);
  useTerminalStore.getState().setSessionCwd(id, dir);
  return true;
}

export async function restartSessionIn(id: string, dir: string): Promise<string> {
  const store = useTerminalStore.getState();
  const old = store.sessions.find((s) => s.id === id);
  if (!old) throw new Error('That terminal is gone');

  const visibleIndex = store.sessions.findIndex((s) => s.id === id);

  const created = old.type === 'agent'
    ? await createAgentSession({
      cwd: dir,
      name: old.name,
      cli: old.cliId,
      agentAvatar: old.agentAvatar,
      agentId: old.agentId,
    })
    : await createTerminalSession({ cwd: dir, name: old.name, shell: old.shell });

  useTerminalStore.getState().removeSession(id);

  const after = useTerminalStore.getState().sessions;
  const nowAt = after.findIndex((s) => s.id === created.id);
  if (nowAt !== -1 && visibleIndex !== -1 && nowAt !== visibleIndex) {
    useTerminalStore.getState().reorderSession(nowAt, Math.min(visibleIndex, after.length - 1));
  }

  if (old.autoAccept) useTerminalStore.getState().toggleAutoAccept(created.id);
  useTerminalStore.getState().setActive(created.id);
  return created.id;
}
