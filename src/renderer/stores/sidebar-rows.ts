import { toolWindowKind } from '../lib/tool-windows';
import type { OpenEntry, OpenKind, ToolKind } from './open-workspaces-store';
import type { TerminalSession } from '../../shared/types';

export function workspaceTerminals(
  sessions: readonly TerminalSession[], workspaceId: string | null | undefined,
  currentWorkspaceId: string | null,
): TerminalSession[] {
  return sessions.filter(s => !s.chatOwned && (!s.background || s.workspaceParked)
    && (s.workspaceId ? s.workspaceId === workspaceId
      : !s.background && (workspaceId ?? null) === currentWorkspaceId));
}


export interface SidebarRow {
  key: string;
  kind: OpenKind;
  name: string;
  workspaceId?: string;
  entryKey: string | null;
  renamed: boolean;
}

export interface SavedWorkspaceRef {
  id: string;
  name: string;
}

export function workspaceRowKey(workspaceId: string): string {
  return `ws:${workspaceId}`;
}

export function sidebarRows(
  entries: readonly OpenEntry[],
  saved: readonly SavedWorkspaceRef[],
): SidebarRow[] {
  const rows: SidebarRow[] = [];
  const placed = new Set<string>();
  const listed = new Set<string>();

  for (const w of saved) {
    if (listed.has(w.id)) continue;
    listed.add(w.id);
    const e = entries.find((x) => !placed.has(x.key) && x.contents.includes('terminals') && x.workspaceId === w.id);
    if (!e) {
      rows.push({ key: workspaceRowKey(w.id), kind: 'terminals', name: w.name, workspaceId: w.id, entryKey: null, renamed: false });
      continue;
    }
    placed.add(e.key);
    const moved = e.renamed && e.workspaceName !== undefined && e.workspaceName !== w.name;
    const name = moved ? w.name
      : e.renamed && e.name.trim() ? e.name
        : e.kind === 'terminals' ? w.name : e.name;
    rows.push({ key: workspaceRowKey(w.id), kind: e.kind, name, workspaceId: w.id, entryKey: e.key, renamed: e.renamed });
  }

  for (const e of entries) {
    if (placed.has(e.key)) continue;
    rows.push({ key: e.key, kind: e.kind, name: e.name, workspaceId: e.workspaceId, entryKey: e.key, renamed: e.renamed });
  }
  return rows;
}

export function rowHoldsCurrentGrid(entry: OpenEntry, currentWorkspaceId: string | null): boolean {
  if (entry.spaceDraftId || !entry.contents.includes('terminals')) return false;
  return entry.workspaceId ? entry.workspaceId === currentWorkspaceId : !currentWorkspaceId;
}


export type FocusTarget =
  | { what: 'tool'; kind: ToolKind; tabId?: string }
  | { what: 'terminal'; sessionId: string }
  | { what: 'none' };

export type FrontTab = { tool: ToolKind; tabId?: string } | { sessionId: string };

export interface FocusInput {
  front: FrontTab | null;
  visibleTools: readonly ToolKind[];
  gridOnScreen: boolean;
  activeTerminalId: string | null;
}

export function focusTarget(input: FocusInput): FocusTarget {
  if (input.front) {
    if ('tool' in input.front) {
      if (input.visibleTools.includes(input.front.tool)) return { what: 'tool', kind: input.front.tool, ...(input.front.tabId ? {tabId:input.front.tabId} : {}) };
    } else if (input.gridOnScreen) {
      return { what: 'terminal', sessionId: input.front.sessionId };
    }
  }
  if (!input.gridOnScreen && input.visibleTools.length > 0) return { what: 'tool', kind: input.visibleTools[0] };
  if (input.activeTerminalId) return { what: 'terminal', sessionId: input.activeTerminalId };
  if (input.visibleTools.length > 0) return { what: 'tool', kind: input.visibleTools[0] };
  return { what: 'none' };
}

export function focusedRowKey(
  rows: readonly SidebarRow[],
  entries: readonly OpenEntry[],
  target: FocusTarget,
  currentWorkspaceId: string | null,
  activeEntryKey?: string | null,
): string | null {
  const keyOf = (entry: OpenEntry | undefined): string | null =>
    (entry ? rows.find((r) => r.entryKey === entry.key)?.key ?? null : null);

  switch (target.what) {
    case 'tool':
      if (target.tabId && toolWindowKind(target.tabId)) return keyOf(entries.find(entry=>entry.toolWindows?.some(window=>window.id===target.tabId && window.kind===target.kind)));
      return keyOf(entries.find(e => e.key === activeEntryKey && e.contents.includes(target.kind) && !rowIsElsewhere(e, currentWorkspaceId)) ?? rowForTool(entries, currentWorkspaceId, target.kind));
    case 'terminal': return keyOf(entries.find((e) => rowHoldsCurrentGrid(e, currentWorkspaceId)));
    default: return null;
  }
}


export type ToolGo =
  | { go: 'here' }
  | { go: 'row'; entryKey: string; workspaceId?: string }
  | { go: 'open' };

export interface ToolDestinationInput {
  entries: readonly OpenEntry[];
  currentWorkspaceId: string | null;
  kind: ToolKind;
  presentHere: boolean;
  recency?: readonly string[];
}

export function rowIsElsewhere(entry: OpenEntry, currentWorkspaceId: string | null): boolean {
  return !!entry.workspaceId && entry.workspaceId !== currentWorkspaceId;
}

export function toolListedHere(
  entries: readonly OpenEntry[],
  currentWorkspaceId: string | null,
  kind: ToolKind,
): boolean {
  return entries.some((e) => e.contents.includes(kind) && !rowIsElsewhere(e, currentWorkspaceId));
}

export function rowForTool(
  entries: readonly OpenEntry[],
  currentWorkspaceId: string | null,
  kind: ToolKind,
): OpenEntry | undefined {
  const holding = entries.filter((e) => e.contents.includes(kind));
  return holding.find((e) => !rowIsElsewhere(e, currentWorkspaceId)) ?? holding[0];
}

export function toolDestination(input: ToolDestinationInput): ToolGo {
  const { entries, currentWorkspaceId, kind } = input;
  if (input.presentHere) return { go: 'here' };

  const holding = entries.filter((e) => e.contents.includes(kind));
  if (holding.length === 0) return { go: 'open' };

  const recency = input.recency ?? [];
  const rank = (e: OpenEntry): number => {
    if (!rowIsElsewhere(e, currentWorkspaceId)) return -1;
    const at = recency.indexOf(e.workspaceId as string);
    return at < 0 ? recency.length : at;
  };
  let best = holding[0];
  for (const e of holding) if (rank(e) < rank(best)) best = e;
  return { go: 'row', entryKey: best.key, workspaceId: best.workspaceId };
}


export type RowGoneLanding =
  | { go: 'stay' }
  | { go: 'row'; key: string }
  | { go: 'dashboard' };

export function landingAfterRowGone(
  remaining: readonly OpenEntry[],
  closed: { wasActive: boolean },
): RowGoneLanding {
  if (!closed.wasActive) return { go: 'stay' };
  const next = remaining[remaining.length - 1];
  if (next) return { go: 'row', key: next.key };
  return { go: 'dashboard' };
}
