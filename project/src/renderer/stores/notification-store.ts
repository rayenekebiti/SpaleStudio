import { create } from 'zustand';
import type { NotificationSettings } from '../../shared/types';
import type { AgentPrompt } from '../../shared/agent-prompt';
import type { NotifySource, NotifyTarget, NotifyTone } from '../lib/notify/types';
import { useSettingsStore } from './settings-store';
import { playChime } from '../lib/notify/chime';

const MUTED_KEY = 'spale.notifications.muted';
function readMuted(): boolean {
  try { return localStorage.getItem(MUTED_KEY) === '1'; } catch { return false; }
}
function writeMuted(muted: boolean): void {
  try { if (muted) localStorage.setItem(MUTED_KEY, '1'); else localStorage.removeItem(MUTED_KEY); } catch { }
}
export function notificationsMuted(): boolean {
  return useNotificationStore.getState().muted;
}
export function nativeNotifyUnlessMuted(...args: Parameters<typeof window.spalestudio.nativeNotify>): void {
  if (notificationsMuted()) return;
  window.spalestudio.nativeNotify(...args);
}
import { kindOf } from '../lib/notify/present';
import { notificationRoute } from '../lib/notify/route';
import { isAway, readWindowState } from '../lib/notify/attention';

export type NotificationType =
  | 'agent-complete'
  | 'permission-request'
  | 'build-complete'
  | 'build-failed'
  | 'transfer-request'
  | 'transfer-complete'
  | 'transfer-declined'
  | 'anthropic-update'
  | 'claude-model-update'
  | 'terminal-error'
  | 'build-success'
  | 'security-warning'
  | (string & {});

export type NotificationPriority = 'low' | 'normal' | 'high' | 'critical';

export interface SpaleNotification {
  id: string;
  title: string;
  body?: string;
  type: NotificationType;
  agentId?: number;
  conversationId?: number;
  sessionId?: string;
  timestamp: number;
  apkPath?: string;
  actionLabel?: string;
  read?: boolean;
  priority?: NotificationPriority;
  source?: string;
  snoozedUntil?: number | null;
  silent?: boolean;
  prompt?: AgentPrompt;
  promptId?: string;
  promptError?: string;
  persistent?: boolean;
  diagnosticId?: string;
  diagnosticCode?: import('../../shared/types').DiagnosticCode;
  actor?: string;
  predicate?: string;
  tone?: NotifyTone;
  notifySource?: NotifySource;
  target?: NotifyTarget;
  count?: number;
  ttlMs?: number;
}

interface NotificationStore {
  notifications: SpaleNotification[];
  toastQueue: SpaleNotification[];
  pausedToastIds: string[];
  exitingToastIds: string[];
  settings: NotificationSettings;
  lastNotificationTime: number;
  unreadCount: number;
  history: SpaleNotification[];

  notify: (notification: Omit<SpaleNotification, 'id' | 'timestamp'>) => boolean;
  dismiss: (id: string) => void;
  closeToast: (id: string) => void;
  pauseToast: (id: string, reason: 'pointer' | 'focus') => void;
  resumeToast: (id: string, reason: 'pointer' | 'focus') => void;
  clearPrompts: (sessionId: string, promptId?: string) => void;
  clearAll: () => void;
  markAllRead: () => void;
  markRead: (id: string) => void;
  dismissFromHistory: (id: string) => void;
  snooze: (id: string, until: number) => void;
  updateSettings: (settings: Partial<NotificationSettings>) => void;
  playSound: () => void;
  muted: boolean;
  setMuted: (muted: boolean) => void;
}

export const MAX_VISIBLE_TOASTS = 2;
export const TOAST_EXIT_MS = 180;
export const TOAST_RESUME_DELAY_MS = 400;

export function notificationNeedsAction(n: Pick<SpaleNotification, 'type' | 'prompt'>): boolean {
  return !!n.prompt || kindOf(n.type) === 'needs-input' || n.type === 'storage-error';
}

export function toastDurationMs(n: SpaleNotification): number {
  if (notificationNeedsAction(n) || n.persistent) return 0;
  return n.ttlMs ?? ((n.type === 'build-complete' || n.type === 'build-failed') ? 15000 : 5000);
}

type ToastClock = {
  remaining: number;
  startedAt: number;
  reasons: Set<'pointer' | 'focus'>;
  timer?: ReturnType<typeof setTimeout>;
  resumeTimer?: ReturnType<typeof setTimeout>;
};
const toastClocks = new Map<string, ToastClock>();
const toastExits = new Map<string, ReturnType<typeof setTimeout>>();

function clearToastClock(id: string): void {
  const clock = toastClocks.get(id);
  if (clock) { clearTimeout(clock.timer); clearTimeout(clock.resumeTimer); }
  toastClocks.delete(id);
  clearTimeout(toastExits.get(id));
  toastExits.delete(id);
}

function runToastClock(id: string, clock: ToastClock): void {
  clock.startedAt = performance.now();
  clock.resumeTimer = undefined;
  clock.timer = setTimeout(() => useNotificationStore.getState().closeToast(id), clock.remaining);
}

function startToastClock(n: SpaleNotification): void {
  const remaining = toastDurationMs(n);
  if (remaining <= 0 || toastClocks.has(n.id)) return;
  const clock: ToastClock = { remaining, startedAt: 0, reasons: new Set() };
  toastClocks.set(n.id, clock);
  runToastClock(n.id, clock);
}

function countUnread(history: SpaleNotification[]): number {
  return history.reduce((n, h) => (h.read ? n : n + 1), 0);
}

function detailedNotificationsEnabled(): boolean {
  return useSettingsStore.getState().settings?.tray?.detailedNotifications === true;
}

function redactPaths(text: string | undefined): string {
  if (!text) return '';
  return text
    .replace(/[A-Za-z]:\\[^\s"']*\\([^\s\\"']+)/g, '…\\$1')
    .replace(/(?:\/[^\s/"']+){2,}\/([^\s/"']+)/g, '…/$1');
}



export const useNotificationStore = create<NotificationStore>((set, get) => ({
  notifications: [],
  toastQueue: [],
  pausedToastIds: [],
  exitingToastIds: [],
  settings: {
    enabled: true,
    soundEnabled: true,
    soundVolume: 0.5,
    position: 'top-right',
  },
  lastNotificationTime: 0,
  unreadCount: 0,
  history: [],
  muted: readMuted(),

  notify: (notification) => {
    const { settings, notifications, toastQueue } = get();
    const productLabel = (source: string): string => (
      source === 'swarm' ? 'SpaleSwarm' : source === 'space' ? 'SpaleSpace' : source === 'board' ? 'SpaleBoard' : source === 'emulator' ? 'Emulator' : 'SpaleStudio'
    );

    const isBlocking = notificationNeedsAction(notification);

    if (!isBlocking && settings.enabled === false) return false;

    const now = Date.now();

    const id = `notif_${now}_${Math.random().toString(36).slice(2, 6)}`;
    const entry: SpaleNotification = {
      ...notification,
      id,
      timestamp: now,
    };

    const history = [...get().history, entry].slice(-50);
    const visible = !entry.silent && notifications.length < MAX_VISIBLE_TOASTS;
    const queued = !entry.silent && !visible;
    const nextQueue = !queued ? toastQueue : isBlocking
      ? [...toastQueue.filter(notificationNeedsAction), entry, ...toastQueue.filter(n => !notificationNeedsAction(n))]
      : [...toastQueue, entry];

    set({
      notifications: visible ? [...notifications, entry] : notifications,
      toastQueue: nextQueue,
      lastNotificationTime: now,
      unreadCount: countUnread(history),
      history,
    });

    const quiet = entry.silent === true || get().muted;
    if (!quiet) playChime(kindOf(entry.type));

    if (isAway(readWindowState()) && !quiet) {
      try {
        const detailed = detailedNotificationsEnabled();
        const rawTitle = notification.title || 'Response ready';
        const rawBody = notification.body || 'The agent finished';
        window.spalestudio.nativeNotify(
          detailed ? rawTitle : redactPaths(rawTitle),
          detailed ? rawBody : redactPaths(rawBody),
          notificationRoute(entry),
          entry.notifySource ? { source: entry.notifySource, label: productLabel(entry.notifySource) } : undefined,
        );
      } catch { }
    }

    if (visible) startToastClock(entry);
    return true;
  },

  dismiss: (id) => {
    clearToastClock(id);
    const state = get();
    const notifications = state.notifications.filter(n => n.id !== id);
    const toastQueue = state.toastQueue.filter(n => n.id !== id);
    const promoted: SpaleNotification[] = [];
    while (notifications.length < MAX_VISIBLE_TOASTS && toastQueue.length > 0) {
      const next = toastQueue.shift()!;
      notifications.push(next); promoted.push(next);
    }
    set({ notifications, toastQueue,
      pausedToastIds: state.pausedToastIds.filter(x => x !== id),
      exitingToastIds: state.exitingToastIds.filter(x => x !== id) });
    promoted.forEach(startToastClock);
  },

  closeToast: (id) => {
    if (get().exitingToastIds.includes(id)) return;
    if (!get().notifications.some(n => n.id === id)) { get().dismiss(id); return; }
    clearToastClock(id);
    set({ exitingToastIds: [...get().exitingToastIds, id] });
    toastExits.set(id, setTimeout(() => get().dismiss(id), TOAST_EXIT_MS));
  },

  pauseToast: (id, reason) => {
    const clock = toastClocks.get(id);
    if (!clock || clock.reasons.has(reason)) return;
    if (clock.timer !== undefined) {
      clock.remaining = Math.max(0, clock.remaining - (performance.now() - clock.startedAt));
      clearTimeout(clock.timer); clock.timer = undefined;
    }
    clearTimeout(clock.resumeTimer); clock.resumeTimer = undefined;
    clock.reasons.add(reason);
    if (!get().pausedToastIds.includes(id)) set({ pausedToastIds: [...get().pausedToastIds, id] });
  },

  resumeToast: (id, reason) => {
    const clock = toastClocks.get(id);
    if (!clock || !clock.reasons.delete(reason) || clock.reasons.size > 0) return;
    clock.resumeTimer = setTimeout(() => {
      if (toastClocks.get(id) !== clock || clock.reasons.size > 0) return;
      set({ pausedToastIds: get().pausedToastIds.filter(x => x !== id) });
      runToastClock(id, clock);
    }, TOAST_RESUME_DELAY_MS);
  },

  clearPrompts: (sessionId, promptId) => {
    const matches = (n: SpaleNotification) => n.sessionId === sessionId && n.prompt && (promptId === undefined || n.promptId === promptId);
    const ids = [...get().notifications, ...get().toastQueue].filter(matches).map(n => n.id);
    ids.forEach(id => get().dismiss(id));
    const history = get().history.map(n => {
      if (!matches(n)) return n;
      const { prompt: _prompt, promptId: _witness, promptError: _error, ...rest } = n;
      return { ...rest, read: true };
    });
    set({ history, unreadCount: countUnread(history) });
  },

  clearAll: () => {
    new Set([...toastClocks.keys(), ...toastExits.keys()]).forEach(clearToastClock);
    set({ notifications: [], toastQueue: [], pausedToastIds: [], exitingToastIds: [], history: [], unreadCount: 0 });
  },

  markAllRead: () => {
    const history = get().history.map((n) => (n.read ? n : { ...n, read: true }));
    set({ history, unreadCount: countUnread(history) });
  },

  markRead: (id) => {
    const history = get().history.map((n) =>
      n.id === id && !n.read ? { ...n, read: true } : n,
    );
    set({ history, unreadCount: countUnread(history) });
  },

  dismissFromHistory: (id) => {
    const history = get().history.filter((h) => h.id !== id);
    get().dismiss(id);
    set({
      history,
      unreadCount: countUnread(history),
    });
  },

  snooze: (id, until) => {
    const history = get().history.map((n) =>
      n.id === id ? { ...n, snoozedUntil: until, read: true } : n,
    );
    set({ history, unreadCount: countUnread(history) });
  },

  setMuted: (muted) => {
    writeMuted(muted);
    set({ muted });
  },

  updateSettings: (partial) => {
    set({ settings: { ...get().settings, ...partial } });
  },

  playSound: () => {
    playChime('completed', { force: true });
  },
}));
