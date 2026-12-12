import { create } from 'zustand';
import type { TerminalRemote, TerminalRuntimeSnapshot } from '../../shared/types';
import type { RemoteSeen } from '../lib/terminal-remote';

/** What a prompt shows of where it is: its host and user, either of which may be missing. */
export interface PromptPlace { host?: string; user?: string }

/** A computer the person went on to with an `ssh` typed at the prompt of the place their terminal's ssh went. */
export interface InnerSsh { host: string; user?: string; port?: number }

export interface TerminalRemoteEntry {
  remote: TerminalRemote;
  /**
   * The `ssh` typed last at the first place's prompt, until a prompt of that place shows again: where the person
   * went on to, when it was by ssh. A file for an agent there is sent to that computer, through the first.
   */
  inner?: InnerSsh;
  /** What the far side has shown so far, each part the latest one shown. */
  seen: RemoteSeen;
  /** What the first prompt read under this ssh showed of where it is: the place the ssh itself went. */
  first?: PromptPlace;
  /**
   * The prompt read last shows another place than the first one did: the person went on from there (`ssh` again,
   * `su`, `sudo -u`, a container), and what is started at it is not where the ssh went.
   */
  elsewhere?: boolean;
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

const lower = (text: string | undefined): string => (text ?? '').toLowerCase();

/**
 * A prompt was read under the ssh `processId`, showing `shown` of where it is. The first one is where that ssh
 * went. A later one is that same place only when it shows what the first one showed: the same host and user, or,
 * when the first showed neither (PowerShell and cmd show only a folder), again neither. Anything else is
 * elsewhere: another host or user, a prompt that names a host where the ssh opened on one that named none (a
 * shell or computer reached from there), or one that names neither where the first named both. Such a prompt
 * proves nothing of where it is, so it cannot prove the agent is where the ssh went; and a saved default read
 * from the wrong computer or user would be shown as the truth, where reading none only leaves a chip unnamed.
 */
export function notePromptPlace(id: string, processId: string, shown: PromptPlace): void {
  const entry = terminalRemote(id);
  if (!entry || entry.remote.processId !== processId) return;
  const place: PromptPlace = { ...(shown.host ? { host: shown.host } : {}), ...(shown.user ? { user: shown.user } : {}) };
  const first = entry.first ?? place;
  const elsewhere = lower(place.host) !== lower(first.host) || lower(place.user) !== lower(first.user);
  // Back at the first place: whatever ssh was typed there before has ended.
  const inner = elsewhere ? entry.inner : undefined;
  if (entry.first && !!entry.elsewhere === elsewhere && entry.inner === inner) return;
  useTerminalRemoteStore.setState((state) => ({ byId: { ...state.byId, [id]: { ...entry, first, elsewhere, inner } } }));
  if (entry.inner && !inner) tellInner(id, processId, '');
}

/** The native side hears of it at once: it then knows that ssh's password question before the interface sees it. */
function tellInner(id: string, processId: string, host: string): void {
  try { void window.spalestudio.terminalSshInner?.(id, processId, host)?.catch(() => { }); } catch { }
}

/** An `ssh` to `inner` was typed at the prompt of the place the terminal's own ssh (`processId`) went. */
export function noteInnerSsh(id: string, processId: string, inner: InnerSsh): void {
  const entry = terminalRemote(id);
  if (!entry || entry.remote.processId !== processId || entry.elsewhere) return;
  useTerminalRemoteStore.setState((state) => ({ byId: { ...state.byId, [id]: { ...entry, inner } } }));
  tellInner(id, processId, inner.host);
}

export function noteRemoteSeen(id: string, processId: string, seen: RemoteSeen): void {
  const entry = terminalRemote(id);
  if (!entry || entry.remote.processId !== processId) return;
  const merged: RemoteSeen = { ...entry.seen, ...seen };
  if (merged.folder === entry.seen.folder && merged.host === entry.seen.host && merged.user === entry.seen.user) return;
  useTerminalRemoteStore.setState((state) => ({ byId: { ...state.byId, [id]: { ...entry, seen: merged } } }));
}
