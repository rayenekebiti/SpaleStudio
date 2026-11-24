import { openEmulatorPanel, useRightPanelStore } from '../../components/right-panel/right-panel-store';
import { plainNotifyText } from './phrasing';
import { storeType } from './present';
import { useNotificationStore } from '../../stores/notification-store';
import { useSettingsStore } from '../../stores/settings-store';
import { useDestinationStore } from '../../stores/destination-store';
import { useDockStore } from '../../stores/dock-store';
import { useFloatingStore } from '../../stores/floating-store';
import { useTerminalStore } from '../../stores/terminal-store';
import { currentSwarmWorkspaceId, useSwarmStore } from '../../stores/swarm-store';
import { useEnhancedWorkspaceStore } from '../../stores/enhanced-workspace-store';
import { ensureWorkspace, useOpenWorkspacesStore } from '../../stores/open-workspaces-store';
import { useProjectStore } from '../../stores/project-store';
import { resolveOpenTarget } from './route';
import { OPERATOR_LABEL, SYSTEM_LABEL } from '../swarm/types';
import { inOpenWorkspace, isAway, readWindowState, readsOnOpening, unreadFromAgents } from './attention';
import type { Opened } from './attention';
import {
  admit,
  dueRollups,
  newGateState,
  noteOwnAction,
  nextEmitAt,
  prune,
  ttlFor,
  BURST_WINDOW_MS,
  SPACING_MS,
} from './gate';
import type { GateState } from './gate';
import type {
  NotifyEntry,
  NotifyKind,
  NotifySignal,
  NotifySource,
  NotifyTarget,
} from './types';


const state: GateState = newGateState();

const SOURCE_LABEL: Record<NotifySource, string> = {
  swarm: 'Swarm',
  space: 'Space',
  board: 'Board',
  emulator: 'Emulator',
};

export function sourcePrefKey(source: NotifySource): string {
  return `source:${source}`;
}

export function isSourceEnabled(source: NotifySource): boolean {
  const prefs = useSettingsStore.getState().settings?.notifPrefs?.perTypeEnabled;
  return prefs?.[sourcePrefKey(source)] !== false;
}

export function isWatching(
  target: NotifyTarget | undefined,
  opts?: { allowFloating?: boolean },
): boolean {
  if (!target) return false;
  if (!target.surface) return false;
  if (isAway(readWindowState())) return false;
  if (target.surface === 'emulator') {
    const panel = useRightPanelStore.getState();
    return !panel.collapsed && panel.current().view === 'emulator';
  }

  if (!inOpenWorkspace(target, openWorkspaceFor(target.surface))) return false;

  const dock = useDockStore.getState();

  if (useDestinationStore.getState().open !== null) return false;

  if (target.surface === 'space') {
    if (!target.sessionId) return false;
    return useTerminalStore.getState().activeId === target.sessionId;
  }

  const tabId = TAB_FOR_SURFACE[target.surface];
  if (!tabId) return false;

  if (!opts?.allowFloating && useFloatingStore.getState().floatingPanels[tabId]) return false;

  const node = dock.model.getNodeById(tabId) as
    | { isVisible?: () => boolean; getParent?: () => { getSelectedNode?: () => unknown } | undefined }
    | undefined;
  if (!node) return false;
  if (node.isVisible?.() === false) return false;
  return node.getParent?.()?.getSelectedNode?.() === node;
}

function openWorkspaceFor(surface: NotifySource): string | null {
  if (surface === 'swarm') return useSwarmStore.getState().openedWorkspaceId ?? null;
  return currentSwarmWorkspaceId();
}

const TAB_FOR_SURFACE: Partial<Record<NotifySource, string>> = {
  swarm: 'dock_spale_swarm',
  board: 'dock_spale_board',
  emulator: 'dock_android_preview',
};

const pending: NotifyEntry[] = [];
let drainTimer: ReturnType<typeof setTimeout> | null = null;
let rollupTimer: ReturnType<typeof setInterval> | null = null;

export const PRODUCT_LABEL: Record<NotifySource, string> = {
  swarm: 'SpaleSwarm',
  space: 'SpaleSpace',
  board: 'SpaleBoard',
  emulator: 'Emulator',
};

function deliver(entry: NotifyEntry): void {
  const ttl = ttlFor(entry.kind);
  useNotificationStore.getState().notify({
    type: storeType(entry.kind, entry.extra?.prompt?.kind),
    title: plainNotifyText(entry.title),
    body: entry.body ? plainNotifyText(entry.body) : entry.body,
    source: SOURCE_LABEL[entry.source],
    sessionId: entry.target?.sessionId,
    priority: entry.kind === 'needs-input' ? 'high' : entry.kind === 'error' ? 'high' : 'normal',
    actor: entry.actor,
    predicate: entry.predicate,
    tone: entry.tone,
    notifySource: entry.source,
    target: entry.target,
    count: entry.count,
    ttlMs: ttl ?? undefined,
    prompt: entry.extra?.prompt,
    promptId: entry.extra?.promptId,
    actionLabel: entry.extra?.actionLabel,
  });
  state.lastEmitAt = Date.now();
}

function drain(): void {
  drainTimer = null;
  if (pending.length === 0) return;
  const now = Date.now();
  const head = pending[0];
  const due = nextEmitAt(state, head.kind, now);
  if (due > now) {
    drainTimer = setTimeout(drain, due - now);
    return;
  }
  pending.shift();
  deliver(head);
  if (pending.length > 0) drainTimer = setTimeout(drain, SPACING_MS);
}

function enqueue(entry: NotifyEntry): void {
  if (entry.kind === 'needs-input') {
    deliver(entry);
    return;
  }
  pending.push(entry);
  if (!drainTimer) drain();
}

export function raise(signal: NotifySignal): { delivered: boolean; reason?: string } {
  const now = Date.now();
  const decision = admit(
    signal,
    {
      now,
      enabled: useSettingsStore.getState().settings?.notifications?.enabled !== false,
      sourceEnabled: isSourceEnabled,
      isWatching,
    },
    state,
  );
  if (decision.deliver) {
    enqueue(decision.entry);
    return { delivered: true };
  }
  return { delivered: false, reason: decision.reason };
}

export function noteUserAction(source: NotifySource, subject: string): void {
  noteOwnAction(state, source, subject, Date.now());
}

export function markReadOn(opened: Opened): void {
  const store = useNotificationStore.getState();
  const named = new Set<string>();
  for (const n of store.history) {
    if (n.read === true) continue;
    if (!readsOnOpening(opened, n)) continue;
    if (n.target?.workspaceId) named.add(n.target.workspaceId);
    store.markRead(n.id);
  }

  if (opened.what === 'workspace') return;

  const swarms = useSwarmStore.getState();
  const reach = new Set<string>();
  if (opened.what === 'swarm-chat') {
    if (opened.workspaceId) reach.add(opened.workspaceId);
    else for (const record of Object.values(swarms.swarms)) reach.add(record.workspaceId);
  } else {
    for (const id of named) reach.add(id);
    const open = swarms.openedWorkspaceId;
    if (open) reach.add(open);
  }

  for (const record of Object.values(swarms.swarms)) {
    if (!reach.has(record.workspaceId)) continue;
    const ids = unreadFromAgents(record.messages, [OPERATOR_LABEL, SYSTEM_LABEL]);
    if (ids.length > 0) swarms.markMessagesRead(record.workspaceId, ids);
  }
}

export function wireWorkspaceReads(): () => void {
  let lastSwarm = useSwarmStore.getState().openedWorkspaceId ?? null;
  const offSwarm = useSwarmStore.subscribe((s) => {
    const now = s.openedWorkspaceId ?? null;
    if (now === lastSwarm) return;
    lastSwarm = now;
    if (now) markReadOn({ what: 'workspace', workspaceId: now });
  });

  let lastWorkspace = useEnhancedWorkspaceStore.getState().currentWorkspaceId ?? null;
  const offWorkspace = useEnhancedWorkspaceStore.subscribe((s) => {
    const now = s.currentWorkspaceId ?? null;
    if (now === lastWorkspace) return;
    lastWorkspace = now;
    if (now) markReadOn({ what: 'workspace', workspaceId: now });
  });

  return () => { offSwarm(); offWorkspace(); };
}

export function goToTarget(target: NotifyTarget | undefined): void {
  void revealTarget(target).catch(() => undefined);
}

async function revealTarget(target: NotifyTarget | undefined): Promise<void> {
  if (!target) return;
  if (target.surface === 'emulator') {
    useDestinationStore.getState().close();
    openEmulatorPanel();
    return;
  }
  const resolve = () => resolveOpenTarget(target, {
    sessions: useTerminalStore.getState().sessions,
    rows: useOpenWorkspacesStore.getState().entries,
    currentWorkspaceId: useEnhancedWorkspaceStore.getState().currentWorkspaceId,
    openedSwarmWorkspaceId: useSwarmStore.getState().openedWorkspaceId,
    swarms: useSwarmStore.getState().swarms,
  });
  const initial = resolve();
  if (!initial) return;
  const projectId = useProjectStore.getState().currentProject?.metadata.id;
  if (!(await ensureWorkspace(initial.row.workspaceId))) return;
  let current = resolve();
  if (!current || current.row.key !== initial.row.key
    || projectId !== useProjectStore.getState().currentProject?.metadata.id) return;
  const { focusTerminal, focusThread, focusTool } = await import('../../components/layout/open-items');
  current = resolve();
  if (!current || current.row.key !== initial.row.key
    || projectId !== useProjectStore.getState().currentProject?.metadata.id) return;
  if (current.surface === 'swarm') {
    const swarms = useSwarmStore.getState();
    if (!(await swarms.ensureHistoryLoaded(current.workspaceId))) return;
    const loaded = resolve();
    if (!loaded || loaded.row.key !== initial.row.key
      || projectId !== useProjectStore.getState().currentProject?.metadata.id) return;
    swarms.openSaved(current.workspaceId);
    useDestinationStore.getState().close();
    if (current.agentId) await focusThread(current.row, current.workspaceId, current.agentId);
    else await focusTool(current.row, 'swarm');
  } else {
    useDestinationStore.getState().close();
    if (current.surface === 'space') await focusTerminal(current.row, current.sessionId);
    else await focusTool(current.row, 'board', current.tabId);
  }
}

let started = false;

export function startNotifyCentre(): () => void {
  if (started) return () => undefined;
  started = true;

  rollupTimer = setInterval(() => {
    const now = Date.now();
    for (const entry of dueRollups(state, now)) enqueue(entry);
    prune(state, now);
  }, Math.round(BURST_WINDOW_MS / 4));

  return () => {
    started = false;
    if (rollupTimer) { clearInterval(rollupTimer); rollupTimer = null; }
    if (drainTimer) { clearTimeout(drainTimer); drainTimer = null; }
    pending.length = 0;
  };
}

export const __gateState = state;
