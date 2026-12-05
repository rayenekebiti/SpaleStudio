// The statuses and their order of precedence follow T3 Code
// (apps/web/src/components/Sidebar.logic.ts: resolveThreadStatusPill,
// hasUnseenCompletion, groupSidebarThreadsByProject, resolveAdjacentThreadId),
// MIT, Copyright (c) 2026 T3 Tools Inc. See THIRD-PARTY-NOTICES.md.
import type { ChatThreadStatus } from '../../../shared/chat-types';

export type ThreadPillKind = 'approval' | 'working' | 'failed' | 'done' | 'live' | 'draft';
export interface ThreadPill { kind: ThreadPillKind; label: string }

export interface ThreadRow {
  id: string;
  title: string;
  provider: string;
  cwd: string;
  updatedAt: number;
  pill: ThreadPill | null;
  pinned: boolean;
  unread: boolean;
}

export type ThreadGrouping = 'project' | 'recent';
export interface ThreadGroup {
  key: string;
  kind: 'pinned' | 'project' | 'time';
  label: string;
  detail?: string;
  cwd?: string;
  rows: ThreadRow[];
}

const PILL_LABEL: Record<ThreadPillKind, string> = {
  approval: 'Approval', working: 'Working', failed: 'Failed', done: 'Done', live: 'Live', draft: 'Draft',
};
export const threadPillOf = (kind: ThreadPillKind): ThreadPill => ({ kind, label: PILL_LABEL[kind] });

export function threadPill(thread: { status: ChatThreadStatus; hasContent: boolean; pendingApprovals?: number }, unseen: boolean): ThreadPill | null {
  if (thread.status === 'waiting' || (thread.pendingApprovals ?? 0) > 0) return threadPillOf('approval');
  if (thread.status === 'running') return threadPillOf('working');
  if (thread.status === 'error' && thread.hasContent) return threadPillOf('failed');
  if (unseen && thread.hasContent) return threadPillOf('done');
  if (!thread.hasContent) return threadPillOf('draft');
  return null;
}

export function leavesThreadUnseen(before: ChatThreadStatus | undefined, after: ChatThreadStatus, onScreen: boolean): boolean {
  const wasActive = before === 'running' || before === 'waiting';
  return wasActive && (after === 'idle' || after === 'error') && !onScreen;
}

export function threadAge(updatedAt: number, now: number): string {
  const age = Math.max(0, now - updatedAt);
  if (age < 60_000) return 'now';
  if (age < 3_600_000) return `${Math.floor(age / 60_000)}m`;
  if (age < 86_400_000) return `${Math.floor(age / 3_600_000)}h`;
  if (age < 7 * 86_400_000) return `${Math.floor(age / 86_400_000)}d`;
  if (age < 365 * 86_400_000) return `${Math.floor(age / (7 * 86_400_000))}w`;
  return `${Math.floor(age / (365 * 86_400_000))}y`;
}

const trimPath = (path: string): string => path.replace(/[\\/]+$/, '');
export const folderKey = (path: string): string => trimPath(path).replace(/\\/g, '/').toLowerCase();
export const folderName = (path: string): string => trimPath(path).split(/[\\/]/).pop() || path;
const parentName = (path: string): string => trimPath(path).split(/[\\/]/).slice(-2, -1)[0] ?? '';

const newestFirst = (a: ThreadRow, b: ThreadRow): number => b.updatedAt - a.updatedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

const DAY = 86_400_000;
function timeBucket(updatedAt: number, now: number): { key: string; label: string } {
  const midnight = new Date(now); midnight.setHours(0, 0, 0, 0);
  const today = midnight.getTime();
  if (updatedAt >= today) return { key: 'today', label: 'Today' };
  if (updatedAt >= today - DAY) return { key: 'yesterday', label: 'Yesterday' };
  if (updatedAt >= today - 7 * DAY) return { key: 'week', label: 'Previous 7 days' };
  if (updatedAt >= today - 30 * DAY) return { key: 'month', label: 'Previous 30 days' };
  return { key: 'older', label: 'Older' };
}

export function groupThreadRows(rows: readonly ThreadRow[], grouping: ThreadGrouping, now: number): ThreadGroup[] {
  const groups: ThreadGroup[] = [];
  const pinned = rows.filter(row => row.pinned).sort(newestFirst);
  if (pinned.length) groups.push({ key: 'pinned', kind: 'pinned', label: 'Pinned', rows: pinned });
  const rest = rows.filter(row => !row.pinned).sort(newestFirst);
  if (grouping === 'recent') {
    const byBucket = new Map<string, ThreadGroup>();
    for (const row of rest) {
      const bucket = timeBucket(row.updatedAt, now);
      let group = byBucket.get(bucket.key);
      if (!group) { group = { key: `time:${bucket.key}`, kind: 'time', label: bucket.label, rows: [] }; byBucket.set(bucket.key, group); groups.push(group); }
      group.rows.push(row);
    }
    return groups;
  }
  const byFolder = new Map<string, ThreadGroup>();
  const projects: ThreadGroup[] = [];
  for (const row of rest) {
    const key = folderKey(row.cwd);
    let group = byFolder.get(key);
    if (!group) {
      group = row.cwd
        ? { key: `project:${key}`, kind: 'project', label: folderName(row.cwd), detail: trimPath(row.cwd), cwd: row.cwd, rows: [] }
        : { key: 'project:', kind: 'project', label: 'No folder yet', rows: [] };
      byFolder.set(key, group); projects.push(group);
    }
    group.rows.push(row);
  }
  const names = new Map<string, number>();
  for (const group of projects) names.set(group.label.toLowerCase(), (names.get(group.label.toLowerCase()) ?? 0) + 1);
  for (const group of projects) {
    const parent = group.detail ? parentName(group.detail) : '';
    if (parent && (names.get(group.label.toLowerCase()) ?? 0) > 1) group.label = `${group.label} · ${parent}`;
  }
  return [...groups, ...projects];
}

export function filterThreadRows(rows: readonly ThreadRow[], query: string, providerLabel: (provider: string) => string): ThreadRow[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return rows.slice();
  return rows.filter(row => {
    const hay = `${row.title}\n${folderName(row.cwd)}\n${providerLabel(row.provider)}`.toLowerCase();
    return words.every(word => hay.includes(word));
  });
}

export function visibleThreadIds(groups: readonly ThreadGroup[], collapsed: Readonly<Record<string, true>>): string[] {
  const ids: string[] = [];
  for (const group of groups) if (!collapsed[group.key]) for (const row of group.rows) ids.push(row.id);
  return ids;
}

export function adjacentThreadId(ids: readonly string[], current: string | null, direction: 'previous' | 'next'): string | null {
  if (!ids.length) return null;
  const index = current ? ids.indexOf(current) : -1;
  if (index < 0) return direction === 'next' ? ids[0] : ids[ids.length - 1];
  const next = index + (direction === 'next' ? 1 : -1);
  return next < 0 || next >= ids.length ? null : ids[next];
}

export function threadAttention(rows: readonly ThreadRow[]): { working: number; waiting: number; unread: number } {
  let working = 0, waiting = 0, unread = 0;
  for (const row of rows) {
    if (row.pill?.kind === 'working') working++;
    else if (row.pill?.kind === 'approval') waiting++;
    if (row.unread) unread++;
  }
  return { working, waiting, unread };
}
