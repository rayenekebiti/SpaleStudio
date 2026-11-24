import { create } from 'zustand';
import { recentAgentTarget, forgetTerminalLines } from '../lib/swarm/agent-focus';
import { presenceWatchDirs } from '../lib/presence/watch-dirs';
import { nextFollow, recordWrites, WRITER_TICK_MS, type WriteActivity } from '../lib/presence/follow-mode';
import type { IpcApi, TerminalSession } from '../../shared/types';
import type { DrawnPresence, PresenceSignal } from '../lib/presence/types';
import { isOverflow } from '../lib/presence/types';
import { presenceRole } from '../lib/presence/accent';
import { agentsUnder, buildPresenceIndex, type PresenceIndex } from '../lib/presence/rows';
import { roleColor } from '../components/swarm/SwarmMarks';
import type { PresenceTask, PresenceTile, RecentHook } from '../lib/presence/ingest';
import type { FsTreeFileEvent } from '../lib/presence/bridge';
import {
  HOOK_MATCH_MS, bareAgentId, hookSignal, isInside, isTurnEndHook, normPath, samePath, treeFileSignal,
} from '../lib/presence/ingest';
import { PRESENCE_GONE_MS, isLive, tierAt } from '../lib/presence/decay';
import type { PresenceTier } from '../lib/presence/decay';
import { useTerminalStore } from './terminal-store';
import { useSwarmStore } from './swarm-store';
import { useFileExplorerStore } from './file-explorer-store';
import { useRightPanelStore } from '../components/right-panel/right-panel-store';
import { useOpenWorkspacesStore } from './open-workspaces-store';
import { useEnhancedWorkspaceStore } from './enhanced-workspace-store';
import { createFocusScope, focusScopeSessions, focusSessionGeneration, type FocusScope } from '../lib/presence/focus-scope';
import { ownsSwarmTerminal } from '../lib/swarm/session-continuity';


export type PresenceMark = DrawnPresence;

interface PresenceState {
  scopeKey: string;
  setScope: (scope: FocusScope) => void;
  isAgentActive: (agentId: string) => boolean;
  byAgent: Record<string, PresenceMark>;
  anon: Record<string, PresenceMark>;
  coarse: Record<string, number>;
  rev: number;

  following: string | null;
  followWas: string | null;
  followPaused: boolean;

  follow: (agentId: string | null) => void;
  breakFollow: () => void;
  resumeFollow: () => void;
  followMode: 'pinned' | 'writer';
  setFollowMode: (mode: 'pinned' | 'writer') => void;
  lastSwitchAt: number;
}

const ANON_CAP = 64;
let writeActivity: WriteActivity[] = [];
const latestWrites = new Map<string, PresenceMark>();
export function latestAgentWrite(agentId: string): PresenceMark | undefined { return latestWrites.get(agentId); }
const writerTurns = new Map<string, { stopped: boolean; stoppedAt: number }>();

type FollowState = Pick<PresenceState, 'following' | 'followWas' | 'followPaused' | 'followMode' | 'lastSwitchAt'>;
const emptyFollow = (): FollowState => ({ following: null, followWas: null, followPaused: false, followMode: 'pinned', lastSwitchAt: 0 });
const followScopes = new Map<string, FollowState>();
let focusScope: FocusScope = { key: '', rootPath: null, workspaceId: null, swarmWorkspaceId: null, terminalIds: [] };
const generations = new Map<string, string>();

function currentRowScope(rootPath: string | null): FocusScope {
  const rows = useOpenWorkspacesStore.getState();
  const row = rows.entries.find(entry => entry.key === rows.activeKey);
  return createFocusScope({ workspaceKey: row ? `row:${row.key}` : '', rootPath, row,
    currentWorkspaceId: useEnhancedWorkspaceStore.getState().currentWorkspaceId,
    sessions: useTerminalStore.getState().sessions, openedSwarmWorkspaceId: useSwarmStore.getState().openedWorkspaceId });
}
let scopeInventory: { scope: FocusScope; sessions: readonly TerminalSession[]; swarms: object;
  members: TerminalSession[]; active: Set<string> } | null = null;
function inventory() {
  const sessions = useTerminalStore.getState().sessions, swarms = useSwarmStore.getState().swarms;
  if (scopeInventory?.scope === focusScope && scopeInventory.sessions === sessions && scopeInventory.swarms === swarms) return scopeInventory;
  const members = focusScopeSessions(focusScope, sessions, swarms);
  const active = new Set(members.map(session => session.id));
  const ownSwarm = focusScope.swarmWorkspaceId ? swarms[focusScope.swarmWorkspaceId] : undefined;
  for (const agent of ownSwarm?.agents ?? []) if (agent.sessionId && agent.status !== 'running' && agent.status !== 'spawning') active.delete(agent.sessionId);
  return scopeInventory = { scope: focusScope, sessions, swarms, members, active };
}
function agentSessions() { return inventory().members; }
let hookInventory: { scope: FocusScope; sessions: readonly TerminalSession[]; swarms: object; rows: object;
  currentWorkspaceId: string | null; members: Map<string, TerminalSession> } | null = null;
function ownedHookSession(id: string) {
  const sessions = useTerminalStore.getState().sessions, swarms = useSwarmStore.getState().swarms;
  const rows = useOpenWorkspacesStore.getState().entries;
  const currentWorkspaceId = useEnhancedWorkspaceStore.getState().currentWorkspaceId;
  if (hookInventory?.scope !== focusScope || hookInventory.sessions !== sessions || hookInventory.swarms !== swarms
    || hookInventory.rows !== rows || hookInventory.currentWorkspaceId !== currentWorkspaceId) {
    const members = new Map(focusScopeSessions(focusScope, sessions, swarms).map(session => [session.id, session]));
    for (const row of rows) {
      const scope = createFocusScope({ workspaceKey: `row:${row.key}`, rootPath: null, row, currentWorkspaceId, sessions });
      for (const session of focusScopeSessions(scope, sessions, swarms)) members.set(session.id, session);
    }
    hookInventory = { scope: focusScope, sessions, swarms, rows, currentWorkspaceId, members };
  }
  return hookInventory.members.get(id);
}
function syncGenerations(): void {
  const sessions = useTerminalStore.getState().sessions;
  const invalid = new Set<string>();
  for (const session of sessions) {
    const next = focusSessionGeneration(session), previous = generations.get(session.id);
    if (previous !== undefined && previous !== next) invalid.add(session.id);
    generations.set(session.id, next);
  }
  const present = new Set(sessions.map(session => session.id));
  for (const id of generations.keys()) if (!present.has(id)) { invalid.add(id); generations.delete(id); }
  if (!invalid.size) return;
  const state = usePresenceStore.getState(), byAgent = { ...state.byAgent };
  for (const id of invalid) { forgetTerminalLines(id); delete byAgent[id]; latestWrites.delete(id); writerTurns.set(id, { stopped: false, stoppedAt: Date.now() }); }
  queued = queued.filter(signal => !invalid.has(signal.agentId ?? ''));
  recentHooks = recentHooks.filter(signal => !invalid.has(signal.agentId));
  writeActivity = writeActivity.filter(signal => !invalid.has(signal.agentId));
  for (const [key, follow] of followScopes) if (invalid.has(follow.following ?? '') || invalid.has(follow.followWas ?? ''))
    followScopes.set(key, { ...follow, following: null, followWas: null });
  usePresenceStore.setState({ byAgent, rev: state.rev + 1,
    ...(invalid.has(state.following ?? '') ? { following: null } : {}),
    ...(invalid.has(state.followWas ?? '') ? { followWas: null } : {}) });
}
function activeAgent(id: string): boolean {
  return inventory().active.has(id) && !writerTurns.get(id)?.stopped;
}
function liveWriterIds(): Set<string> {
  return new Set(agentSessions().filter(session => activeAgent(session.id)).map(session => session.id));
}

function selectedWriter(state: Pick<PresenceState, 'following' | 'followMode' | 'followPaused' | 'lastSwitchAt'>, now: number): string | null {
  const toolActivity: WriteActivity[] = [];
  for (const session of agentSessions()) {
    if (!session.cwd) continue;
    const target = recentAgentTarget(session.id, session.cwd);
    const turn = writerTurns.get(session.id);
    if (target && target.at > (turn?.stoppedAt ?? 0)) {
      if (turn) turn.stopped = false;
      toolActivity.push({ agentId: session.id, path: target.path,
        at: target.at, weight: target.writing ? target.excerpt?.length || 80 : 0, source: 'tool', kind: target.writing ? 'write' : 'read' });
    }
  }
  const currentTarget = state.following ? latestWrites.get(state.following)?.path ?? recentAgentTarget(state.following, focusScope.rootPath ?? '')?.path
    ?? usePresenceStore.getState().byAgent[state.following]?.path : undefined;
  return nextFollow({ current: state.following, currentPath: currentTarget, mode: state.followMode, paused: state.followPaused, lastSwitchAt: state.lastSwitchAt },
    [...writeActivity, ...toolActivity], now, liveWriterIds(), ownRoot ?? useFileExplorerStore.getState().rootPath);
}

export const usePresenceStore = create<PresenceState>((set, get) => ({
  scopeKey: '',
  setScope: (scope) => {
    const before = get();
    const switched = focusScope.key !== scope.key;
    const rootChanged = focusScope.rootPath !== scope.rootPath;
    const priorRowExists = !focusScope.key.startsWith('row:') || useOpenWorkspacesStore.getState().entries.some(entry => `row:${entry.key}` === focusScope.key);
    if (switched && focusScope.key && priorRowExists) followScopes.set(focusScope.key, {
      following: before.following, followWas: before.followWas, followPaused: before.followPaused,
      followMode: before.followMode, lastSwitchAt: before.lastSwitchAt,
    });
    focusScope = { ...scope, terminalIds: [...scope.terminalIds] };
    ownRoot = scope.rootPath;
    syncGenerations();
    if (switched) set({ ...(followScopes.get(scope.key) ?? emptyFollow()), scopeKey: scope.key, rev: get().rev + 1 });
    else set({ rev: get().rev + 1, ...(rootChanged && before.followMode === 'writer' ? { following: null } : {}) });
    if (consumers > 0) reconcileOwnWatch();
  },
  isAgentActive: activeAgent,
  byAgent: {},
  anon: {},
  coarse: {},
  rev: 0,
  following: null,
  followWas: null,
  followPaused: false,
  followMode: 'pinned',
  lastSwitchAt: 0,

  follow: (agentId) => { if (!agentId || agentSessions().some(session => session.id === agentId)) set({ following: agentId, followMode: 'pinned', followWas: null, followPaused: false }); },
  setFollowMode: (mode) => {
    const st = get();
    if (mode === 'writer') {
      const now = Date.now();
      const following = selectedWriter({ following: null, followMode: mode, followPaused: false, lastSwitchAt: 0 }, now);
      set({ followMode: mode, following, followWas: null, followPaused: false, lastSwitchAt: now });
      return;
    }
    set({ followMode: mode });
  },
  breakFollow: () => {
    const { following, followWas, followMode, followPaused } = get();
    if (followPaused || (!following && followMode !== 'writer')) return;
    set({ following: null, followWas: following ?? followWas, followPaused: true });
  },
  resumeFollow: () => {
    const { followWas, followPaused, followMode } = get();
    if (!followWas && !followPaused) return;
    const now = Date.now();
    const following = followMode === 'writer'
      ? selectedWriter({ following: null, followMode, followPaused: false, lastSwitchAt: 0 }, now)
      : followWas;
    set({ following, followWas: null, followPaused: false, lastSwitchAt: now });
  },
}));

export function watchAgent(agentId: string): void {
  if (!agentId) return;
  usePresenceStore.getState().setScope(currentRowScope(useFileExplorerStore.getState().rootPath));
  if (!agentSessions().some(session => session.id === agentId)) return;
  const presence = usePresenceStore.getState();
  if (presence.following === agentId && presence.followMode === 'pinned') { presence.breakFollow(); return; }
  const panel = useRightPanelStore.getState();
  const swarm = Object.values(useSwarmStore.getState().swarms).find((item) => item.agents.some((agent) => agent.sessionId === agentId));
  const root = swarm?.rootPath ?? useTerminalStore.getState().sessions.find((session) => session.id === agentId)?.cwd;
  if (root) { ownRoot = root; panel.setEditorRootPath(root); }
  presence.follow(agentId);
  panel.setCollapsed(false);
  panel.setView('editor');
}


function liveTiles(): PresenceTile[] {
  const out: PresenceTile[] = [];
  for (const s of agentSessions()) {
    if (!s.cwd) continue;
    out.push({ agentId: s.id, cwd: s.cwd });
  }
  return out;
}

function sessionExists(agentId: string): boolean {
  return agentSessions().some((s) => s.id === agentId);
}

function filesInTitle(title: string): string[] {
  const out: string[] = [];
  for (const m of title.matchAll(/(?<![\w])((?:[\w.-]+[\\/])*[\w.-]+\.[a-z0-9]{1,8})(?![\w])/gi)) if (!out.includes(m[1])) out.push(m[1]);
  return out;
}

function ownedTasks(): PresenceTask[] {
  const out: PresenceTask[] = [];
  const ownedIds = new Set(agentSessions().map(session => session.id));
  for (const swarm of Object.values(useSwarmStore.getState().swarms)) {
    const sessionOf = new Map<string, string>();
    for (const a of swarm.agents) if (a.sessionId && ownedIds.has(a.sessionId)) sessionOf.set(a.label.toLowerCase(), a.sessionId);
    for (const t of swarm.tasks ?? []) {
      if (t.status === 'cancelled' || !t.ownerAgentLabel) continue;
      const files = [...(t.ownedFiles ?? []), ...filesInTitle(t.title ?? '')];
      if (files.length === 0) continue;
      const sessionId = sessionOf.get(t.ownerAgentLabel.toLowerCase());
      if (sessionId) out.push({ agentId: sessionId, ownedFiles: files });
    }
    for (const a of swarm.agents) {
      if (!a.sessionId || !ownedIds.has(a.sessionId)) continue;
      const working = a.status === 'running' || a.status === 'spawning';
      if (working) out.push({ agentId: a.sessionId, ownedFiles: [], working });
    }
  }
  const now = Date.now();
  for (const session of agentSessions()) {
    if (!session.cwd) continue;
    const target = recentAgentTarget(session.id, session.cwd);
    if (target && now - target.at < 30_000) out.push({ agentId: session.id, ownedFiles: [], mentions: [target.path] });
  }
  return out;
}

export function presenceLabel(agentId: string): string {
  for (const swarm of Object.values(useSwarmStore.getState().swarms)) {
    const a = swarm.agents?.find((x) => x.sessionId === agentId);
    if (a?.label) return a.label;
  }
  return useTerminalStore.getState().sessions.find((s) => s.id === agentId)?.name ?? '';
}

export function presenceAccent(agentId: string): string {
  for (const swarm of Object.values(useSwarmStore.getState().swarms)) {
    const a = swarm.agents?.find((x) => x.sessionId === agentId);
    if (a) return roleColor(presenceRole(agentId, a.role));
  }
  return roleColor(presenceRole(agentId));
}

export const ANON_ACCENT = 'var(--accent)';


let recentHooks: RecentHook[] = [];
let queued: PresenceSignal[] = [];
let coarseQueued: Array<{ dir: string; at: number }> = [];
let frame: number | null = null;

function scheduleCommit(): void {
  if (frame !== null) return;
  if (typeof requestAnimationFrame !== 'function') { commit(); return; }
  frame = requestAnimationFrame(() => { frame = null; commit(); });
}

function commit(): void {
  const signals = queued;
  const dirs = coarseQueued;
  queued = [];
  coarseQueued = [];
  if (!signals.length && !dirs.length) return;

  const state = usePresenceStore.getState();
  const byAgent = { ...state.byAgent };
  const anon = { ...state.anon };
  const coarse = { ...state.coarse };

  for (const sig of signals) {
    if (sig.agentId && !ownedHookSession(sig.agentId)) continue;
    const key = normPath(sig.path);
    if (sig.kind === 'gone') {
      for (const [id, m] of Object.entries(byAgent)) if (samePath(m.path, sig.path) && m.at <= sig.at) delete byAgent[id];
      for (const [id, m] of latestWrites) if (samePath(m.path, sig.path) && m.at <= sig.at) latestWrites.delete(id);
      if (!anon[key] || anon[key].at <= sig.at) delete anon[key];
      continue;
    }
    if (!sig.agentId) {
      if (!anon[key] || anon[key].at <= sig.at) anon[key] = { ...sig, label: '', accent: ANON_ACCENT };
      continue;
    }
    const previous = byAgent[sig.agentId];
    if (!previous || sig.at > previous.at || (sig.at === previous.at && (previous.fidelity !== 'exact' || sig.fidelity === 'exact'))) {
      byAgent[sig.agentId] = { ...sig, label: presenceLabel(sig.agentId), accent: presenceAccent(sig.agentId) };
    }
    if ((sig.kind === 'edit' || sig.kind === 'write') && !writerTurns.get(sig.agentId)?.stopped) {
      const priorWrite = latestWrites.get(sig.agentId);
      if (!priorWrite || sig.at > priorWrite.at || (sig.at === priorWrite.at && sig.fidelity === 'exact')) {
        latestWrites.delete(sig.agentId);
        latestWrites.set(sig.agentId, { ...sig, label: presenceLabel(sig.agentId), accent: presenceAccent(sig.agentId) });
        if (latestWrites.size > 256) latestWrites.delete(latestWrites.keys().next().value!);
      }
    }
    const stray = anon[key];
    if (stray && Math.abs(stray.at - sig.at) <= HOOK_MATCH_MS) delete anon[key];
  }

  for (const d of dirs) coarse[normPath(d.dir)] = d.at;

  const anonKeys = Object.keys(anon);
  if (anonKeys.length > ANON_CAP) {
    anonKeys.sort((a, b) => anon[a].at - anon[b].at);
    for (const k of anonKeys.slice(0, anonKeys.length - ANON_CAP)) delete anon[k];
  }

  const now = Date.now();
  writeActivity = recordWrites(writeActivity, signals.filter((signal) => !writerTurns.get(signal.agentId ?? '')?.stopped), now);
  const following = selectedWriter(state, now);
  usePresenceStore.setState({ byAgent, anon, coarse, rev: state.rev + 1,
    ...(following !== state.following ? { following, followWas: null, lastSwitchAt: now } : {}) });
}

function push(sig: PresenceSignal): void {
  queued.push(sig);
  scheduleCommit();
}


function onHook(stampedId: string, event: Record<string, unknown>): void {
  syncGenerations();
  const agentId = bareAgentId(String(stampedId ?? ''));
  const session = ownedHookSession(agentId);
  if (!session) return;
  if ('spale_archive_id' in event && (typeof event.spale_archive_id !== 'string'
    || !event.spale_archive_id || event.spale_archive_id !== session.archiveId)) return;
  const provider = event.cli ?? event.agent;
  if (typeof provider === 'string' && session.cliId && provider !== session.cliId) return;
  if (isTurnEndHook(event) && event.parent_session_id) return;
  for (const swarm of Object.values(useSwarmStore.getState().swarms)) {
    const agent = swarm.agents.find(item => ownsSwarmTerminal(swarm.workspaceId, item, session));
    if (agent?.nativeSessionId && typeof event.session_id === 'string' && event.session_id !== agent.nativeSessionId) return;
  }
  const now = Date.now();
  if (isTurnEndHook(event)) {
    writerTurns.set(agentId, { stopped: true, stoppedAt: now });
    latestWrites.delete(agentId);
    queued = queued.filter((signal) => signal.agentId !== agentId);
    writeActivity = writeActivity.filter((sample) => sample.agentId !== agentId);
    recentHooks = recentHooks.filter((hook) => hook.agentId !== agentId);
    const state = usePresenceStore.getState();
    const following = selectedWriter(state, now);
    {
      const next = { ...state.byAgent };
      delete next[agentId];
      usePresenceStore.setState({ byAgent: next, rev: state.rev + 1,
        ...(following !== state.following ? { following, followWas: null, lastSwitchAt: now } : {}) });
    }
    return;
  }
  const turn = writerTurns.get(agentId);
  if (event.hook_event_name === 'UserPromptSubmit' || event.hook_event_name === 'SessionStart') {
    if (turn) turn.stopped = false;
    usePresenceStore.setState(state => ({ rev: state.rev + 1 }));
  }
  const sig = hookSignal(stampedId, event, now);
  if (!sig || !sig.agentId) return;
  if (!insideAKnownRoot(sig.path)) return;
  if (turn) turn.stopped = false;
  if (sig.kind !== 'read') recentHooks.push({ agentId: sig.agentId, path: sig.path, at: sig.at });
  push(sig);
}

const INTERNAL_PATH_RE = /[\\/](?:\.spalecontestmemory|\.spalecontest|\.opencode|\.claude|\.agents|\.git|node_modules)(?:[\\/]|$)/i;

function onTreeFile(ev: FsTreeFileEvent, checkedCreate = false): void {
  if (!ev) return;
  if (ownWatch?.ready ? ev.watchId !== ownWatch.id
    : ev.watchId !== useFileExplorerStore.getState().treeWatchId && ev.watchId !== ownWatch?.id) return;
  if (INTERNAL_PATH_RE.test(ev.path ?? '')) return;
  if (ev.kind === 'create' && !checkedCreate && typeof api()?.fsStat === 'function') {
    void api()!.fsStat(ev.path).then((stat) => {
      if (stat?.isDirectory) { scheduleOwnDirsRefresh(); return; }
      onTreeFile(ev, true);
    }).catch(() => { });
    return;
  }
  const now = Date.now();
  pruneHooks(now);
  const res = treeFileSignal(
    { watchId: ev.watchId, path: ev.path, at: ev.at, kind: ev.kind, dropped: ev.dropped },
    { hooks: recentHooks, tiles: liveTiles(), tasks: ownedTasks() },
  );
  if (!res) return;
  if (isOverflow(res)) {
    const root = useFileExplorerStore.getState().rootPath;
    if (root) { coarseQueued.push({ dir: root, at: res.at }); scheduleCommit(); }
    return;
  }
  if (!insideAKnownRoot(res.path)) return;
  push(res);
}

function insideAKnownRoot(path: string): boolean {
  if (!path) return false;
  let judged = false;
  const root = useFileExplorerStore.getState().rootPath;
  if (root) {
    judged = true;
    if (isInside(root, path) || samePath(root, path)) return true;
  }
  for (const t of liveTiles()) {
    judged = true;
    if (isInside(t.cwd, path) || samePath(t.cwd, path)) return true;
  }
  return !judged;
}

function pruneHooks(now: number): void {
  if (!recentHooks.length) return;
  recentHooks = recentHooks.filter((h) => now - h.at <= HOOK_MATCH_MS);
}


let lastTick = 0;

function decayTick(): void {
  syncGenerations();
  const now = Date.now();
  const before = lastTick || now;
  lastTick = now;
  for (const id of writerTurns.keys()) if (!useTerminalStore.getState().sessions.some(session => session.id === id)) writerTurns.delete(id);
  for (const id of latestWrites.keys()) if (!useTerminalStore.getState().sessions.some(session => session.id === id)) latestWrites.delete(id);
  pruneHooks(now);
  const s = usePresenceStore.getState();
  let changed = false;
  const aged = (m: PresenceMark): boolean => tierAt(m.at, now) !== tierAt(m.at, before);
  const byAgent: Record<string, PresenceMark> = {};
  for (const [id, m] of Object.entries(s.byAgent)) {
    if (isLive(m.at, now)) { byAgent[id] = m; if (aged(m)) changed = true; } else changed = true;
  }
  const anon: Record<string, PresenceMark> = {};
  for (const [k, m] of Object.entries(s.anon)) {
    if (isLive(m.at, now)) { anon[k] = m; if (aged(m)) changed = true; } else changed = true;
  }
  const coarse: Record<string, number> = {};
  for (const [k, at] of Object.entries(s.coarse)) {
    if (now - at < PRESENCE_GONE_MS) {
      coarse[k] = at;
      if (tierAt(at, now) !== tierAt(at, before)) changed = true;
    } else changed = true;
  }
  writeActivity = recordWrites(writeActivity, [], now);
  const writerFollowing = selectedWriter(s, now);
  const writerChanged = writerFollowing !== s.following;
  const lost = s.followMode === 'pinned' && !!s.following && !sessionExists(s.following);
  if (!changed && !writerChanged && !lost) return;
  usePresenceStore.setState({
    byAgent, anon, coarse, rev: s.rev + 1,
    ...(writerChanged ? { following: writerFollowing, followWas: null, lastSwitchAt: now } : {}),
    ...(lost ? { following: null, followWas: s.following } : {}),
  });
}


let consumers = 0;
let offHook: (() => void) | null = null;
let offTree: (() => void) | null = null;
let offWatchId: (() => void) | null = null;
let tick: ReturnType<typeof setInterval> | null = null;
let filesOnFor: string | null = null;

function api(): IpcApi | undefined {
  return typeof window === 'undefined' ? undefined : window.spalestudio;
}

function setFileEvents(watchId: string | null): void {
  const bridge = api();
  if (typeof bridge?.fsWatchTreeFiles !== 'function') return;
  if (filesOnFor === watchId) return;
  if (filesOnFor) void bridge.fsWatchTreeFiles(filesOnFor, false).catch(() => { });
  filesOnFor = watchId;
  if (watchId) void bridge.fsWatchTreeFiles(watchId, true).catch(() => { });
}

let ownWatch: { id: string; root: string; ready: boolean } | null = null;
let ownRoot: string | null = null;
let ownDirsTimer: ReturnType<typeof setInterval> | null = null;
let ownRefreshTimer: ReturnType<typeof setTimeout> | null = null;
let ownRefreshing: Promise<void> | null = null;
let ownStarting: Promise<void> | null = null;
let ownReconcileAfterSetup = false;
const presenceOwners = new Map<object, FocusScope | null>();
let offSessions: (() => void) | null = null;
let offRows: (() => void) | null = null;
async function ownWatchDirs(root: string): Promise<string[]> {
  const bridge = api();
  return presenceWatchDirs(root, async (path) => await bridge?.fsReadDirectory?.(path) ?? []);
}

function refreshOwnDirs(): Promise<void> {
  if (ownRefreshing) return ownRefreshing;
  const w = ownWatch;
  if (!w) return Promise.resolve();
  ownRefreshing = ownWatchDirs(w.root).then(async (dirs) => {
    if (ownWatch?.id === w.id) await api()?.fsWatchTreeDirs?.(w.id, dirs);
  }).catch(() => { }).finally(() => { ownRefreshing = null; });
  return ownRefreshing;
}

function scheduleOwnDirsRefresh(): void {
  if (ownRefreshTimer || !ownWatch) return;
  ownRefreshTimer = setTimeout(() => { ownRefreshTimer = null; void refreshOwnDirs(); }, 350);
}

async function startOwnWatch(root: string): Promise<void> {
  const bridge = api();
  if (typeof bridge?.fsWatchTree !== 'function') return;
  try {
    const res = await bridge.fsWatchTree(root);
    if (!res?.watchId) return;
    if (ownRoot !== root || consumers === 0) {
      try { await bridge.fsUnwatchTree?.(res.watchId); } catch { }
      return;
    }
    ownWatch = { id: res.watchId, root, ready: false };
    await bridge.fsWatchTreeFiles?.(res.watchId, true);
    const dirs = await ownWatchDirs(root);
    if (ownWatch?.id !== res.watchId) return;
    await bridge.fsWatchTreeDirs?.(res.watchId, dirs);
    ownWatch.ready = true;
    if (ownDirsTimer) clearInterval(ownDirsTimer);
    ownDirsTimer = setInterval(() => { void refreshOwnDirs(); }, 30_000);
  } catch (err) {
    console.warn('[presence] own tree watch unavailable:', err);
  }
}

async function stopOwnWatch(): Promise<void> {
  const w = ownWatch;
  ownWatch = null;
  if (ownDirsTimer) { clearInterval(ownDirsTimer); ownDirsTimer = null; }
  if (ownRefreshTimer) { clearTimeout(ownRefreshTimer); ownRefreshTimer = null; }
  if (!w) return;
  try { await api()?.fsUnwatchTree?.(w.id); } catch { }
}

function reconcileOwnWatch(): void {
  const run = async () => {
    const want = consumers > 0 ? ownRoot : null;
    if (ownWatch && (!want || ownWatch.root !== want)) await stopOwnWatch();
    if (want && !ownWatch) await startOwnWatch(want);
  };
  ownStarting = (ownStarting ?? Promise.resolve()).then(run, run);
}

export function acquirePresence(root?: string | null, scope?: FocusScope): () => void {
  const owner = {};
  presenceOwners.set(owner, scope ?? null);
  consumers++;
  const chosen = [...presenceOwners.values()].filter((item): item is FocusScope => !!item).at(-1);
  usePresenceStore.getState().setScope(chosen ?? currentRowScope(root ?? useFileExplorerStore.getState().rootPath));
  if (consumers === 1) {
    ownReconcileAfterSetup = true;
    const bridge = api();
    offHook = bridge?.onClaudeHookEvent?.(({ agentId, event }) => onHook(agentId, event)) ?? null;
    offTree = bridge?.onFsTreeFile?.((e) => onTreeFile(e)) ?? null;
    setFileEvents(useFileExplorerStore.getState().treeWatchId);
    offWatchId = useFileExplorerStore.subscribe((state, prev) => {
      if (state.rootPath !== prev.rootPath && ![...presenceOwners.values()].some(Boolean)) usePresenceStore.getState().setScope(currentRowScope(state.rootPath));
      if (state.treeWatchId !== prev.treeWatchId) { setFileEvents(state.treeWatchId); reconcileOwnWatch(); }
    });
    tick = setInterval(decayTick, WRITER_TICK_MS);
    offSessions = useTerminalStore.subscribe((state, previous) => {
      if (state.sessions === previous.sessions) return;
      syncGenerations();
      const explicit = [...presenceOwners.values()].filter((item): item is FocusScope => !!item).at(-1);
      if (!explicit) usePresenceStore.getState().setScope(currentRowScope(useFileExplorerStore.getState().rootPath));
    });
    offRows = useOpenWorkspacesStore.subscribe((state, previous) => {
      if (state.entries === previous.entries && state.activeKey === previous.activeKey) return;
      const alive = new Set(state.entries.map(entry => `row:${entry.key}`));
      for (const key of followScopes.keys()) if (key.startsWith('row:') && !alive.has(key)) followScopes.delete(key);
      if (focusScope.key.startsWith('row:') && !alive.has(focusScope.key))
        usePresenceStore.setState(state => ({ ...emptyFollow(), rev: state.rev + 1 }));
      if (![...presenceOwners.values()].some(Boolean)) usePresenceStore.getState().setScope(currentRowScope(useFileExplorerStore.getState().rootPath));
    });
  }
  if (root || ownReconcileAfterSetup) { ownReconcileAfterSetup = false; reconcileOwnWatch(); }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    presenceOwners.delete(owner);
    consumers--;
    const remaining = [...presenceOwners.values()].filter((item): item is FocusScope => !!item).at(-1);
    usePresenceStore.getState().setScope(remaining ?? currentRowScope(useFileExplorerStore.getState().rootPath));
    if (consumers === 0) ownRoot = null;
    if (consumers === 0) void stopOwnWatch();
    if (consumers > 0) return;
    offHook?.(); offHook = null;
    offTree?.(); offTree = null;
    offWatchId?.(); offWatchId = null;
    offSessions?.(); offSessions = null;
    offRows?.(); offRows = null;
    if (tick) { clearInterval(tick); tick = null; }
    setFileEvents(null);
    recentHooks = [];
    queued = [];
    coarseQueued = [];
    writeActivity = [];
    latestWrites.clear();
    lastTick = 0;
  };
}


export function marksForPath(state: PresenceState, path: string): PresenceMark[] {
  const key = normPath(path);
  const out: PresenceMark[] = [];
  for (const m of Object.values(state.byAgent)) if (normPath(m.path) === key) out.push(m);
  out.sort((a, b) => b.at - a.at);
  const stray = state.anon[key];
  if (stray) out.push(stray);
  return out;
}

export function allMarks(state: PresenceState, writerAgentId?: string | null): PresenceMark[] {
  const writer = writerAgentId ? latestWrites.get(writerAgentId) : undefined;
  const out = [...Object.values(state.byAgent).filter(mark => !writer || mark.agentId !== writer.agentId), ...Object.values(state.anon)];
  if (writer) out.push(writer);
  out.sort((a, b) => b.at - a.at);
  return out;
}

export function presenceIndex(state: PresenceState): PresenceIndex {
  const coarse = Object.entries(state.coarse).map(([dir, at]) => ({ dir, at }));
  return buildPresenceIndex(allMarks(state), coarse, state.following);
}

export function agentsInRoot(state: PresenceState, root: string | null): PresenceMark[] {
  return agentsUnder(Object.values(state.byAgent), root);
}

export function markTier(mark: PresenceMark, now: number): PresenceTier {
  return tierAt(mark.at, now);
}

if (import.meta.env?.DEV && typeof window !== 'undefined') {
  (window as unknown as { __spalePresence?: unknown }).__spalePresence = usePresenceStore;
}
