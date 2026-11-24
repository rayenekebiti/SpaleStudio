import { goToTarget, isWatching, raise, startNotifyCentre, wireWorkspaceReads } from './centre';
import { wireBoardNotifications } from './sources/board';
import { wireEmulatorNotifications } from './sources/emulator';
import { wirePairNotifications } from './sources/pair';
import { wireHookNotifications } from './sources/hooks';
import { wireSpaceNotifications } from './sources/space';
import { wireSwarmNotifications } from './sources/swarm';
import { playChime } from './chime';
import type { NotifyKind, NotifySignal } from './types';

export { raise, goToTarget, isWatching, markReadOn, noteUserAction, sourcePrefKey, isSourceEnabled } from './centre';
export {
  chatGlows, inOpenWorkspace, isAway, onWindowStateChange, readWindowState, readsOnOpening, unreadFromAgents,
} from './attention';
export type { Opened, WindowState } from './attention';
export { watchBoardProject, noteBoardUserAction } from './sources/board';
export { playChime } from './chime';
export { CHIME_RECIPE, CHIME_MIN_GAP_MS, chimeDurationMs } from './chime-recipe';
export * from './types';

let stop: (() => void) | null = null;

export function startNotifications(): () => void {
  if (stop) return stop;

  const parts: Array<() => void> = [
    startNotifyCentre(),
    wireSwarmNotifications(),
    wireSpaceNotifications(),
    wireHookNotifications(),
    wirePairNotifications(),
    wireEmulatorNotifications(),
    wireWorkspaceReads(),
    wireBoardNotifications(() => isWatching({ surface: 'board' })),
  ];

  if (import.meta.env.DEV) installDevHook();

  stop = () => {
    for (const p of parts) p();
    stop = null;
  };
  return stop;
}

function installDevHook(): void {
  const w = window as unknown as {
    __spaleNotify?: (s: Partial<NotifySignal>) => unknown;
    __spaleChime?: (kind?: NotifyKind) => boolean;
  };

  w.__spaleNotify = (s: Partial<NotifySignal>) => raise({
    source: 'swarm',
    kind: 'info',
    subject: `dev-${Math.random().toString(36).slice(2, 7)}`,
    actor: 'Coordinator 1',
    predicate: 'asks for the API spec',
    ...s,
  } as NotifySignal);

  w.__spaleChime = (kind: NotifyKind = 'completed') => playChime(kind, { force: true });
}
