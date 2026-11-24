import { create } from 'zustand';
import type { ChatThreadStatus } from '../../shared/chat-types';
import { leavesThreadUnseen, type ThreadGrouping } from '../components/chat/chat-threads-model';
import { useChatStore } from '../stores/chat-store';
import { useDestinationStore } from '../stores/destination-store';


const STORAGE_KEY = 'spale.chat-threads.v1';
const MAX_PINNED = 200;
const MAX_UNSEEN = 400;
const MAX_COLLAPSED = 200;

interface SavedMarks {
  pinned: Record<string, number>;
  unseen: Record<string, number>;
  collapsed: Record<string, true>;
  grouping: ThreadGrouping;
  open: boolean;
}
interface ThreadMarksState extends SavedMarks {
  togglePin: (key: string) => void;
  markUnseen: (key: string) => void;
  markSeen: (key: string) => void;
  forget: (key: string) => void;
  toggleCollapsed: (groupKey: string) => void;
  setGrouping: (grouping: ThreadGrouping) => void;
  setOpen: (open: boolean) => void;
}

const stamps = (value: unknown): Record<string, number> => {
  const out: Record<string, number> = {};
  if (value && typeof value === 'object') for (const [key, at] of Object.entries(value as Record<string, unknown>)) if (typeof at === 'number' && Number.isFinite(at)) out[key] = at;
  return out;
};
function load(): SavedMarks {
  const marks: SavedMarks = { pinned: {}, unseen: {}, collapsed: {}, grouping: 'project', open: true };
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const saved = raw ? JSON.parse(raw) as Partial<Record<keyof SavedMarks, unknown>> : null;
    if (!saved || typeof saved !== 'object') return marks;
    marks.pinned = stamps(saved.pinned);
    marks.unseen = stamps(saved.unseen);
    if (saved.collapsed && typeof saved.collapsed === 'object') for (const key of Object.keys(saved.collapsed)) marks.collapsed[key] = true;
    if (saved.grouping === 'recent' || saved.grouping === 'project') marks.grouping = saved.grouping;
    if (typeof saved.open === 'boolean') marks.open = saved.open;
  } catch { }
  return marks;
}
function save(state: SavedMarks): void {
  try {
    const { pinned, unseen, collapsed, grouping, open } = state;
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ pinned, unseen, collapsed, grouping, open }));
  } catch { }
}
function bounded(map: Record<string, number>, limit: number): Record<string, number> {
  const keys = Object.keys(map);
  if (keys.length <= limit) return map;
  return Object.fromEntries(keys.sort((a, b) => map[b] - map[a]).slice(0, limit).map(key => [key, map[key]]));
}
const without = <T,>(map: Record<string, T>, key: string): Record<string, T> => {
  if (!(key in map)) return map;
  const next = { ...map }; delete next[key];
  return next;
};

export const useThreadMarks = create<ThreadMarksState>()((set, get) => {
  const change = (patch: Partial<SavedMarks>) => { set(patch); save(get()); };
  return {
    ...load(),
    togglePin: key => change({ pinned: key in get().pinned ? without(get().pinned, key) : bounded({ ...get().pinned, [key]: Date.now() }, MAX_PINNED) }),
    markUnseen: key => change({ unseen: bounded({ ...get().unseen, [key]: Date.now() }, MAX_UNSEEN) }),
    markSeen: key => { if (key in get().unseen) change({ unseen: without(get().unseen, key) }); },
    forget: key => { if (key in get().pinned || key in get().unseen) change({ pinned: without(get().pinned, key), unseen: without(get().unseen, key) }); },
    toggleCollapsed: groupKey => {
      const collapsed = get().collapsed;
      if (groupKey in collapsed) { change({ collapsed: without(collapsed, groupKey) }); return; }
      const keys = Object.keys(collapsed);
      const kept = keys.length >= MAX_COLLAPSED ? Object.fromEntries(keys.slice(-MAX_COLLAPSED + 1).map(key => [key, true as const])) : collapsed;
      change({ collapsed: { ...kept, [groupKey]: true } });
    },
    setGrouping: grouping => { if (grouping !== get().grouping) change({ grouping }); },
    setOpen: open => { if (open !== get().open) change({ open }); },
  };
});

function threadOnScreen(): string | null {
  if (useDestinationStore.getState().open !== 'chat' || document.visibilityState !== 'visible') return null;
  return useChatStore.getState().selectedId;
}

let watching = false;
export function watchChatThreadMarks(): void {
  if (watching) return;
  watching = true;
  const statuses = new Map<string, ChatThreadStatus>();
  let threads = useChatStore.getState().threads;
  for (const thread of Object.values(threads)) statuses.set(thread.id, thread.status);
  const look = () => { const id = threadOnScreen(); if (id) useThreadMarks.getState().markSeen(id); };
  useChatStore.subscribe(state => {
    if (state.threads !== threads) {
      threads = state.threads;
      const onScreen = threadOnScreen();
      for (const thread of Object.values(threads)) {
        if (leavesThreadUnseen(statuses.get(thread.id), thread.status, onScreen === thread.id)) useThreadMarks.getState().markUnseen(thread.id);
        statuses.set(thread.id, thread.status);
      }
      for (const id of [...statuses.keys()]) if (!threads[id]) statuses.delete(id);
    }
    look();
  });
  useDestinationStore.subscribe(look);
  document.addEventListener('visibilitychange', look);
  look();
}
