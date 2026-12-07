import { useSyncExternalStore } from 'react';

/** One entry the user added to a tile's Agent menu: an agent CLI started on one of its models. */
export interface AgentShortcut { id: string; cli: string; model: string; label: string }
/** The Agent menu's own list: the user's shortcuts, and the installed CLIs they took off it. */
export interface AgentShortcutList { shortcuts: AgentShortcut[]; hidden: string[] }

const KEY = 'spale.agent-shortcuts';
export const MOST_SHORTCUTS = 50;
const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:/@[\]+-]{0,127}$/;
const EMPTY: AgentShortcutList = { shortcuts: [], hidden: [] };

const listeners = new Set<() => void>();
let cached: { raw: string | null; value: AgentShortcutList } | null = null;

function parse(raw: string | null): AgentShortcutList {
  try {
    const saved = JSON.parse(raw ?? 'null') as Partial<AgentShortcutList> | null;
    if (!saved || typeof saved !== 'object') return EMPTY;
    const shortcuts = (Array.isArray(saved.shortcuts) ? saved.shortcuts : [])
      .filter((s): s is AgentShortcut => !!s && typeof s.id === 'string' && typeof s.cli === 'string' && typeof s.model === 'string' && MODEL.test(s.model))
      .map(s => ({ id: s.id, cli: s.cli, model: s.model, label: typeof s.label === 'string' && s.label.trim() ? s.label.trim().slice(0, 60) : s.model }))
      .slice(0, MOST_SHORTCUTS);
    const hidden = (Array.isArray(saved.hidden) ? saved.hidden : []).filter((id): id is string => typeof id === 'string');
    return { shortcuts, hidden: [...new Set(hidden)] };
  } catch { return EMPTY; }
}

export function agentShortcuts(): AgentShortcutList {
  let raw: string | null = null;
  try { raw = localStorage.getItem(KEY); } catch { }
  if (!cached || cached.raw !== raw) cached = { raw, value: parse(raw) };
  return cached.value;
}

function save(next: AgentShortcutList): void {
  try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { }
  listeners.forEach(listener => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => { if (event.key === KEY) listener(); };
  window.addEventListener('storage', onStorage);
  return () => { listeners.delete(listener); window.removeEventListener('storage', onStorage); };
}

export const useAgentShortcuts = (): AgentShortcutList => useSyncExternalStore(subscribe, agentShortcuts, agentShortcuts);

/** Adds `cli` on `model`. Returns the error to show, or null. */
export function addAgentShortcut(cli: string, model: string, label: string): string | null {
  const list = agentShortcuts();
  if (!MODEL.test(model)) return 'That model name cannot be passed to the CLI.';
  if (list.shortcuts.some(s => s.cli === cli && s.model === model)) return null;
  if (list.shortcuts.length >= MOST_SHORTCUTS) return `The list holds ${MOST_SHORTCUTS} shortcuts. Remove one first.`;
  const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  save({ ...list, shortcuts: [...list.shortcuts, { id, cli, model, label: label.trim().slice(0, 60) || model }] });
  return null;
}

export function removeAgentShortcut(id: string): void {
  const list = agentShortcuts();
  save({ ...list, shortcuts: list.shortcuts.filter(s => s.id !== id) });
}

/** Takes an installed CLI off the list, or puts it back. */
export function setAgentCliShown(cli: string, shown: boolean): void {
  const list = agentShortcuts();
  if (shown === !list.hidden.includes(cli)) return;
  save({ ...list, hidden: shown ? list.hidden.filter(id => id !== cli) : [...list.hidden, cli] });
}

// Which shortcut a tile was last started from, so its menu can mark it.
const startedFrom = new Map<string, string>();
export const noteShortcutStart = (sessionId: string, shortcutId: string | undefined): void => {
  if (shortcutId) startedFrom.set(sessionId, shortcutId); else startedFrom.delete(sessionId);
};
export const shortcutStartedIn = (sessionId: string): string | undefined => startedFrom.get(sessionId);
