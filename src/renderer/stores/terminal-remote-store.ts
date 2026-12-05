import { create } from 'zustand';
import type { TerminalRemote, TerminalRuntimeSnapshot } from '../../shared/types';
import type { RemoteSeen } from '../lib/terminal-remote';

export interface TerminalRemoteEntry {
  remote: TerminalRemote;
  seen: RemoteSeen;
}

interface TerminalRemoteState {
  byId: Record<string, TerminalRemoteEntry>;
}

export const useTerminalRemoteStore = create<TerminalRemoteState>(() => ({ byId: {} }));

export function terminalRemote(id: string): TerminalRemoteEntry | undefined {
  return useTerminalRemoteStore.getState().byId[id];
}

const sameRemote = (a: TerminalRemote, b: TerminalRemote) =>
  a.processId === b.processId && (a.host ?? '') === (b.host ?? '') && (a.user ?? '') === (b.user ?? '')
  && (a.port ?? 0) === (b.port ?? 0) && (a.address ?? '') === (b.address ?? '');

export function observeTerminalRemotes(snapshots: TerminalRuntimeSnapshot[], live: Iterable<string>): void {
  const before = useTerminalRemoteStore.getState().byId;
  let next: Record<string, TerminalRemoteEntry> | null = null;
  const edit = () => (next ??= { ...before });
  for (const snapshot of snapshots) {
    if (snapshot.remote === undefined) continue;
    const had = (next ?? before)[snapshot.id];
    if (!snapshot.remote) {
      if (had) delete edit()[snapshot.id];
    } else if (!had || had.remote.processId !== snapshot.remote.processId) {
      edit()[snapshot.id] = { remote: snapshot.remote, seen: {} };
    } else if (!sameRemote(had.remote, snapshot.remote)) {
      edit()[snapshot.id] = { ...had, remote: snapshot.remote };
    }
  }
  const alive = new Set(live);
  for (const id of Object.keys(next ?? before)) if (!alive.has(id)) delete edit()[id];
  if (next) useTerminalRemoteStore.setState({ byId: next });
}

export function noteRemoteSeen(id: string, processId: string, seen: RemoteSeen): void {
  const entry = terminalRemote(id);
  if (!entry || entry.remote.processId !== processId) return;
  const merged: RemoteSeen = { ...entry.seen, ...seen };
  if (merged.folder === entry.seen.folder && merged.host === entry.seen.host && merged.user === entry.seen.user) return;
  useTerminalRemoteStore.setState((state) => ({ byId: { ...state.byId, [id]: { ...entry, seen: merged } } }));
}
