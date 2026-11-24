import type { NotifySource, NotifyTarget } from './types';



export interface WindowState {
  focused: boolean;
  visible: boolean;
}

export function isAway(w: WindowState): boolean {
  return !w.focused || !w.visible;
}


export function inOpenWorkspace(
  target: NotifyTarget | undefined,
  openWorkspaceId: string | null,
): boolean {
  if (!target?.workspaceId) return true;
  return target.workspaceId === openWorkspaceId;
}


export interface ChatMessageLike {
  id: string;
  fromAgentLabel: string;
  read: boolean;
}

export function unreadFromAgents(
  messages: readonly ChatMessageLike[],
  mine: readonly string[],
): string[] {
  const own = new Set(mine);
  const out: string[] = [];
  for (const m of messages) {
    if (m.read) continue;
    if (own.has(m.fromAgentLabel)) continue;
    out.push(m.id);
  }
  return out;
}

export function chatGlows(unreadCount: number, chatOpen: boolean): boolean {
  return unreadCount > 0 && !chatOpen;
}


export type Opened =
  | { what: 'notifications' }
  | { what: 'swarm-chat'; workspaceId?: string }
  | { what: 'workspace'; workspaceId: string };

export interface ReadableEntry {
  read?: boolean;
  notifySource?: NotifySource;
  target?: NotifyTarget;
}

export function readsOnOpening(opened: Opened, entry: ReadableEntry): boolean {
  if (entry.read === true) return false;
  const isMail = entry.notifySource === 'swarm' && entry.target?.messageId !== undefined;
  switch (opened.what) {
    case 'notifications':
      return isMail;
    case 'swarm-chat':
      if (!isMail) return false;
      return inOpenWorkspace(entry.target, opened.workspaceId ?? null);
    case 'workspace':
    default:
      return entry.target?.workspaceId === opened.workspaceId;
  }
}


export function readWindowState(): WindowState {
  if (typeof document === 'undefined') return { focused: true, visible: true };
  return {
    focused: document.hasFocus(),
    visible: document.visibilityState !== 'hidden',
  };
}

export function onWindowStateChange(cb: (state: WindowState) => void): () => void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return () => undefined;
  const fire = (): void => cb(readWindowState());
  window.addEventListener('focus', fire);
  window.addEventListener('blur', fire);
  document.addEventListener('visibilitychange', fire);
  return () => {
    window.removeEventListener('focus', fire);
    window.removeEventListener('blur', fire);
    document.removeEventListener('visibilitychange', fire);
  };
}
