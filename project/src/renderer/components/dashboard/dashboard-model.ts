import type { OpenEntry } from '../../stores/open-workspaces-store';
import { cliDisplayName, type CliNameMap } from '../../../shared/cli-names';
import { extractActivityText, stripTerminalCodes } from '../../lib/swarm/activity-text';
import type { SwarmAgentStatus, SwarmRole, SwarmStatus } from '../../lib/swarm/types';


export const DASHBOARD_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

export const SPACE_ACTIVE_MS = 8_000;


export type AgentState = 'running' | 'waiting' | 'done' | 'failed' | 'stopped' | 'queued' | 'starting' | 'paused';

export const AGENT_STATE_WORD: Record<AgentState, string> = {
  running: 'Running',
  waiting: 'Waiting',
  done: 'Done',
  failed: 'Failed',
  stopped: 'Stopped',
  queued: 'Queued',
  starting: 'Starting',
  paused: 'Paused',
};

export type DashboardGroupState = 'running' | 'starting' | 'failed' | 'paused' | 'waiting' | 'completed' | 'stopped';
export const DASHBOARD_GROUP_WORD: Record<DashboardGroupState, string> = {
  running: 'Running', starting: 'Starting', failed: 'Hit an error',
  paused: 'Paused', waiting: 'Waiting', completed: 'Completed', stopped: 'Stopped',
};

export function dashboardGroupState(states: readonly AgentState[], missionStatus?: SwarmStatus): DashboardGroupState {
  if (states.includes('running')) return 'running';
  if (states.includes('starting')) return 'starting';
  if (states.includes('failed') || missionStatus === 'error') return 'failed';
  if (states.includes('paused')) return 'paused';
  if (states.includes('waiting') || states.includes('queued')) return 'waiting';
  return missionStatus === 'completed' ? 'completed' : 'stopped';
}

export function swarmAgentState(
  a: Pick<DashSwarmAgent, 'status' | 'sessionId' | 'scheduling' | 'sessionSuspended' | 'providerState'>,
  live?: ReadonlySet<string> | null,
): AgentState {
  if (a.status === 'error') return 'failed';
  if (a.scheduling === 'queued') return 'queued';
  if (a.status === 'spawning') return 'starting';
  const open = !!a.sessionId && (live == null || live.has(a.sessionId));
  if (a.sessionSuspended && !open) return 'paused';
  if (a.status === 'done') return 'done';
  if (a.scheduling === 'parked') return 'paused';
  if (!open) return 'stopped';
  if (a.providerState === 'rate-limited' || a.providerState === 'awaiting-input') return 'waiting';
  return a.status === 'running' ? 'running' : 'waiting';
}

export function terminalAgentState(
  status: string | undefined,
  opts?: { lastOutputAt?: number; asking?: boolean; now?: number; launchState?: DashSession['launchState'] },
): AgentState {
  if (opts?.launchState) return opts.launchState;
  if (status === 'error') return 'failed';
  if (opts?.asking) return 'waiting';
  if (status === 'thinking' || status === 'streaming') return 'running';
  if (status === 'done') return 'done';
  if (status === 'stopped') return 'stopped';
  const at = opts?.lastOutputAt;
  const now = opts?.now;
  if (typeof at === 'number' && typeof now === 'number' && Math.abs(now - at) < SPACE_ACTIVE_MS) {
    return 'running';
  }
  return 'waiting';
}


export interface DashSession {
  id: string;
  type: string;
  name?: string;
  cwd?: string;
  cliId?: string;
  background?: boolean;
  workspaceParked?: boolean;
  workspaceId?: string;
  chatOwned?: boolean;
  launchState?: 'starting' | 'queued' | 'failed';
}

export interface DashSwarmAgent {
  id: string;
  label: string;
  role: SwarmRole;
  agentType: string;
  status: SwarmAgentStatus;
  scheduling?: 'queued' | 'admitted' | 'parked';
  sessionSuspended?: { status: SwarmAgentStatus; at: number };
  providerState?: 'rate-limited' | 'awaiting-input' | null;
  sessionId?: string;
  activityText?: string;
  currentTaskId?: string;
  startedAt?: number;
  finishedAt?: number;
}

export interface DashSwarmTask {
  id: string;
  title: string;
  status: string;
  completedAt?: number;
}

export interface DashSwarm {
  status?: SwarmStatus;
  workspaceId: string;
  name: string;
  agents: readonly DashSwarmAgent[];
  tasks: readonly DashSwarmTask[];
}

export interface DashSpaceLive {
  text?: string;
  at?: number;
  lines?: string[];
}

export interface DashWorkspace {
  id: string;
  name: string;
  lastActiveMs: number;
  agentTiles: number | null;
  accent?: string;
}

export interface DashboardInput {
  now: number;
  currentWorkspaceId: string | null;
  currentWorkspaceName?: string;
  workspaces: readonly DashWorkspace[];
  sessions: readonly DashSession[];
  sessionStatus: Readonly<Record<string, string>>;
  spaceLive?: Readonly<Record<string, DashSpaceLive>>;
  asks?: Readonly<Record<string, string>>;
  activeSessionId?: string | null;
  liveSessionIds?: ReadonlySet<string> | null;
  swarms: readonly DashSwarm[];
  openedSwarmWorkspaceId?: string | null;
  openSwarmWorkspaceIds?: ReadonlySet<string>;
  cliNames?: CliNameMap | null;
}


export interface SwarmAgentBoxModel {
  id: string;
  workspaceId: string;
  label: string;
  role: SwarmRole;
  cli: string;
  state: AgentState;
  stateWord: string;
  task?: string;
  activity?: string;
  elapsed?: string;
  selectable: boolean;
}

export type SpaceLineKind = 'ask' | 'output' | 'none';

export interface SpaceAgentModel {
  sessionId: string;
  label: string;
  cliId: string;
  cli: string;
  state: AgentState;
  stateWord: string;
  line?: string;
  lineKind: SpaceLineKind;
  feed?: string[];
  detail?: string;
  since?: string;
  active: boolean;
}

export interface DashboardSection {
  key: string;
  name: string;
  accent?: string;
  onScreen: boolean;
  space: SpaceAgentModel[];
  swarm?: { name: string; state: DashboardGroupState; boxes: SwarmAgentBoxModel[] };
  saved?: { agentTiles: number; line: string };
}

export interface DashboardModel {
  sections: DashboardSection[];
  empty: boolean;
}


const SECOND = 1_000;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export function durationWords(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '';
  if (ms < MINUTE) return 'less than a minute';
  if (ms < HOUR) return `${Math.floor(ms / MINUTE)}m`;
  if (ms < DAY) {
    const h = Math.floor(ms / HOUR);
    const m = Math.floor((ms % HOUR) / MINUTE);
    return m > 0 ? `${h}h ${m}m` : `${h}h`;
  }
  const d = Math.floor(ms / DAY);
  const h = Math.floor((ms % DAY) / HOUR);
  return h > 0 ? `${d}d ${h}h` : `${d}d`;
}

export function agoWords(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '';
  if (ms < 2 * SECOND) return 'just now';
  if (ms < MINUTE) return `${Math.floor(ms / SECOND)}s ago`;
  return `${durationWords(ms)} ago`;
}

function elapsedWords(a: DashSwarmAgent, state: AgentState, now: number): string | undefined {
  const live = state === 'running' || state === 'waiting';
  if (live) {
    if (!a.startedAt || a.startedAt > now) return undefined;
    return durationWords(now - a.startedAt);
  }
  if (!a.finishedAt || a.finishedAt > now) return undefined;
  const ago = durationWords(now - a.finishedAt);
  return ago ? `${ago} ago` : undefined;
}


function oneLine(text: string | undefined, max = 120): string | undefined {
  if (typeof text !== 'string') return undefined;
  const flat = text.replace(/\s+/g, ' ').trim();
  if (!flat) return undefined;
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

function basename(p: string | undefined): string | undefined {
  if (!p) return undefined;
  const name = p.replace(/[\\/]+$/, '').split(/[\\/]/).pop();
  return name || undefined;
}

export function savedTilesLine(n: number): string {
  const tiles = n === 1 ? '1 agent tile' : `${n} agent tiles`;
  return `${tiles} saved — open this workspace to see them.`;
}

export function isStatusChatter(line: string): boolean {
  const flat = line.toLowerCase().replace(/\s+/g, '');
  if (!flat) return true;
  if (/esctocancel|esctointerrupt|tabtoamend|forshortcuts|ctrl\+[a-z]|shift\+tab|bypasspermission|acceptedits|planmode|toundo|tocycle/.test(flat)) return true;
  if (/^[─-╿❘>·⏸←→.…]+$/u.test(flat)) return true;
  if (/[a-z]{3,24}ing…/.test(flat)) return true;
  if ((flat.match(/[✱✳✶✷✸✹✺✻✼✽✦✧✢]/gu) ?? []).length >= 2) return true;
  if (/[✱✳✶✷✸✹✺✻✼✽✦✧✢*]/u.test(flat) && flat.replace(/[^a-z0-9]/g, '').length <= 8) return true;
  if (/·done\d{1,2}:\d{2}/.test(flat)) return true;
  return false;
}

export function lastInformativeLine(raw: string): string | undefined {
  if (!raw) return undefined;
  const lines = stripTerminalCodes(raw).split('\n');
  let looked = 0;
  for (let i = lines.length - 1; i >= 0 && looked < 40; i--) {
    const line = lines[i].trim();
    if (!line) continue;
    looked++;
    if (isStatusChatter(line)) continue;
    const candidate = extractActivityText(line);
    if (candidate && !isStatusChatter(candidate)) return candidate;
  }
  return undefined;
}

export function informativeLines(raw: string, limit = 4): string[] {
  if (!raw || limit <= 0) return [];
  const lines = stripTerminalCodes(raw).split('\n');
  const out: string[] = [];
  let looked = 0;
  for (let i = lines.length - 1; i >= 0 && looked < 40 && out.length < limit; i--) {
    const line = lines[i].trim();
    if (!line) continue;
    looked++;
    if (isStatusChatter(line)) continue;
    const candidate = extractActivityText(line);
    if (candidate && !isStatusChatter(candidate) && !out.includes(candidate)) out.push(candidate);
  }
  return out.reverse();
}

export function spaceLine(
  ask: string | undefined,
  output: string | undefined,
): { line?: string; kind: SpaceLineKind } {
  const asked = oneLine(ask);
  if (asked) return { line: asked, kind: 'ask' };
  const printed = oneLine(output);
  if (printed) return { line: printed, kind: 'output' };
  return { kind: 'none' };
}


function keyOf(workspaceId: string | null): string {
  return workspaceId ?? 'default';
}

function swarmGroup(
  swarm: DashSwarm,
  input: DashboardInput,
): { name: string; state: DashboardGroupState; boxes: SwarmAgentBoxModel[] } | undefined {
  if (swarm.agents.length === 0) return undefined;
  const titles = new Map(swarm.tasks.map((t) => [t.id, t.title] as const));
  const selectable = (input.openedSwarmWorkspaceId ?? null) === swarm.workspaceId;
  const owned = input.openSwarmWorkspaceIds?.has(swarm.workspaceId) ?? selectable;
  const visibleAgents = swarm.agents.filter((a) => {
    const open = !!a.sessionId && (input.liveSessionIds == null || input.liveSessionIds.has(a.sessionId));
    return owned || open;
  });
  const boxes = visibleAgents.map((a): SwarmAgentBoxModel => {
    const state = swarmAgentState(a, input.liveSessionIds);
    return {
      id: a.id,
      workspaceId: swarm.workspaceId,
      label: a.label,
      role: a.role,
      cli: cliDisplayName(a.agentType, input.cliNames, a.agentType),
      state,
      stateWord: AGENT_STATE_WORD[state],
      task: a.currentTaskId ? oneLine(titles.get(a.currentTaskId), 90) : undefined,
      activity: oneLine(a.activityText),
      elapsed: elapsedWords(a, state, input.now),
      selectable,
    };
  });
  const live = boxes.some((b) => b.state === 'running' || b.state === 'waiting' || b.state === 'starting' || b.state === 'queued' || b.state === 'paused');
  if (boxes.length === 0 || (!live && !owned)) return undefined;
  return { name: swarm.name?.trim() || 'Swarm', state: dashboardGroupState(boxes.map(b => b.state), swarm.status), boxes };
}

export function isDashboardSpaceSession(s: DashSession): boolean {
  return s.type === 'agent' && !s.chatOwned && (!s.background || !!s.workspaceParked);
}

function spaceAgents(input: DashboardInput): SpaceAgentModel[] {
  const out: SpaceAgentModel[] = [];
  for (const s of input.sessions) {
    if (!isDashboardSpaceSession(s)) continue;
    const live = input.spaceLive?.[s.id];
    const ask = input.asks?.[s.id];
    const state = terminalAgentState(input.sessionStatus[s.id], {
      launchState: s.launchState,
      lastOutputAt: live?.at,
      asking: !!ask,
      now: input.now,
    });
    const cli = cliDisplayName(s.cliId ?? '', input.cliNames, s.cliId || 'Agent');
    const { line, kind } = s.launchState ? { line: undefined, kind: 'none' as const } : spaceLine(ask, live?.text);
    const printed = kind === 'none' ? [] : (live?.lines ?? [])
      .map((t) => oneLine(t))
      .filter((t): t is string => !!t);
    if (kind === 'output') while (printed.length > 0 && printed[printed.length - 1] === line) printed.pop();
    const feed = printed.slice(-3);
    const since = !s.launchState && typeof live?.at === 'number'
      ? agoWords(Math.max(0, input.now - live.at))
      : undefined;
    out.push({
      sessionId: s.id,
      label: s.name?.trim() || cli,
      cliId: s.cliId ?? '',
      cli,
      state,
      stateWord: s.launchState === 'failed' ? 'Could not open' : AGENT_STATE_WORD[state],
      line,
      lineKind: kind,
      feed: feed.length > 0 ? feed : undefined,
      detail: basename(s.cwd),
      since: since || undefined,
      active: s.id === (input.activeSessionId ?? null),
    });
  }
  return out;
}

export function dashboardModel(input: DashboardInput): DashboardModel {
  const onScreenKey = keyOf(input.currentWorkspaceId);
  const swarmByKey = new Map(input.swarms.map((s) => [s.workspaceId, s] as const));
  const agents = spaceAgents(input);
  const sessionOwners = new Map(input.sessions.map(s => [s.id, keyOf(s.workspaceId ?? input.currentWorkspaceId)]));
  const agentsByWorkspace = new Map<string, SpaceAgentModel[]>();
  for (const agent of agents) {
    const owner = sessionOwners.get(agent.sessionId)!;
    const group = agentsByWorkspace.get(owner) ?? [];
    group.push(agent);
    agentsByWorkspace.set(owner, group);
  }

  const listed = new Map<string, DashWorkspace>();
  for (const w of input.workspaces) listed.set(w.id, w);
  if (!listed.has(onScreenKey)) {
    listed.set(onScreenKey, {
      id: onScreenKey,
      name: input.currentWorkspaceName?.trim() || 'This workspace',
      lastActiveMs: input.now,
      agentTiles: null,
    });
  }
  for (const s of input.swarms) {
    if (listed.has(s.workspaceId)) continue;
    listed.set(s.workspaceId, {
      id: s.workspaceId,
      name: s.name?.trim() || 'Swarm',
      lastActiveMs: 0,
      agentTiles: null,
    });
  }

  for (const workspaceId of agentsByWorkspace.keys()) {
    if (listed.has(workspaceId)) continue;
    listed.set(workspaceId, { id: workspaceId, name: 'SpaleSpace', lastActiveMs: 0, agentTiles: null });
  }

  const sections: DashboardSection[] = [];
  for (const w of listed.values()) {
    const onScreen = w.id === onScreenKey;
    const swarm = swarmByKey.get(w.id);
    const group = swarm ? swarmGroup(swarm, input) : undefined;
    const space = agentsByWorkspace.get(w.id) ?? [];
    const tiles = w.agentTiles;
    const recent = w.lastActiveMs > 0 && w.lastActiveMs >= input.now - DASHBOARD_WINDOW_MS;
    const saved = !onScreen && space.length === 0 && recent && typeof tiles === 'number' && tiles > 0
      ? { agentTiles: tiles, line: savedTilesLine(tiles) }
      : undefined;
    if (!group && space.length === 0 && !saved) continue;
    sections.push({
      key: w.id,
      name: w.name?.trim() || 'Workspace',
      accent: w.accent,
      onScreen,
      space,
      swarm: group,
      saved,
    });
  }

  sections.sort((a, b) => {
    if (a.onScreen !== b.onScreen) return a.onScreen ? -1 : 1;
    const la = listed.get(a.key)?.lastActiveMs ?? 0;
    const lb = listed.get(b.key)?.lastActiveMs ?? 0;
    if (la !== lb) return lb - la;
    return a.name.localeCompare(b.name);
  });

  const anythingLive = sections.some((s) => !!s.swarm || s.space.length > 0);
  return { sections, empty: !anythingLive };
}


export function openDashboardModel(input: DashboardInput, openRows: readonly OpenEntry[]): DashboardModel {
  const spaces = new Map<string, {row: OpenEntry; order: number}>();
  const swarms = new Map<string, {row: OpenEntry; order: number}>();
  openRows.forEach((row, order) => {
    if (row.contents.includes('terminals') && !row.spaceDraftId)
      spaces.set(row.workspaceId ?? 'default', {row, order});
    if (row.contents.includes('swarm')) {
      const opened = input.openedSwarmWorkspaceId;
      const id = row.swarmWorkspaceId || (opened && !openRows.some(other =>
        other.key !== row.key && other.swarmWorkspaceId === opened) ? opened : null);
      if (id && !swarms.has(id)) swarms.set(id, {row, order});
    }
  });
  const swarmSessions = new Set(input.swarms.flatMap(s => s.agents.flatMap(a => a.sessionId ? [a.sessionId] : [])));
  const filtered: DashboardInput = {
    ...input,
    openSwarmWorkspaceIds: new Set(swarms.keys()),
    sessions: input.sessions.filter(s => !swarmSessions.has(s.id) && spaces.has(keyOf(s.workspaceId ?? input.currentWorkspaceId))),
    swarms: input.swarms.filter(s => swarms.has(s.workspaceId)),
    workspaces: input.workspaces.filter(w => spaces.has(w.id) || swarms.has(w.id)).map(w => ({...w, agentTiles:null})),
  };
  const model = dashboardModel(filtered);
  const rank: Record<AgentState, number> = {failed:0,running:1,starting:2,paused:3,waiting:4,queued:5,done:6,stopped:7};
  const roleRank = ['coordinator','builder','scout','reviewer','verifier','memory-keeper'];
  const sections: DashboardSection[] = [];
  for (const section of model.sections) {
    const spaceOwner = spaces.get(section.key), swarmOwner = swarms.get(section.key);
    if (spaceOwner && section.space.length) sections.push({
      ...section, name:spaceOwner.row.name.trim() || section.name,
      space:section.space.slice().sort((a,b)=>rank[a.state]-rank[b.state]), swarm:undefined, saved:undefined,
    });
    if (swarmOwner && section.swarm) sections.push({
      ...section, name:swarmOwner.row.renamed ? swarmOwner.row.name : section.swarm.name,
      space:[], saved:undefined,
      swarm:{...section.swarm, boxes:section.swarm.boxes.slice().sort((a,b)=>
        rank[a.state]-rank[b.state] || (roleRank.indexOf(a.role)+1 || 99)-(roleRank.indexOf(b.role)+1 || 99))},
    });
  }
  const orderOf = (section: DashboardSection) => (section.swarm ? swarms : spaces).get(section.key)?.order ?? 0;
  sections.sort((a,b)=>orderOf(a)-orderOf(b));
  return {sections, empty:sections.length===0};
}

export interface SpaceGroup {
  state: DashboardGroupState;
  key: string;
  name: string;
  accent?: string;
  rows: SpaceAgentModel[];
}

export interface SwarmGroup {
  state: DashboardGroupState;
  key: string;
  name: string;
  workspace?: string;
  accent?: string;
  boxes: SwarmAgentBoxModel[];
}

export interface SavedRow {
  key: string;
  name: string;
  accent?: string;
  line: string;
}

export interface DashboardPanels {
  swarm: { groups: SwarmGroup[]; agents: number };
  space: { groups: SpaceGroup[]; agents: number; saved: SavedRow[] };
}

export function dashboardPanels(model: DashboardModel): DashboardPanels {
  const swarmGroups: SwarmGroup[] = [];
  const spaceGroups: SpaceGroup[] = [];
  const saved: SavedRow[] = [];
  let swarmAgents = 0;
  let spaceAgents = 0;

  for (const sec of model.sections) {
    if (sec.swarm) {
      swarmGroups.push({
        key: sec.key,
        name: sec.swarm.name,
        state: sec.swarm.state,
        workspace: sec.swarm.name === sec.name ? undefined : sec.name,
        accent: sec.accent,
        boxes: sec.swarm.boxes,
      });
      swarmAgents += sec.swarm.boxes.length;
    }
    if (sec.space.length > 0) {
      spaceGroups.push({ key: sec.key, name: sec.name, accent: sec.accent, state: dashboardGroupState(sec.space.map(row => row.state)), rows: sec.space });
      spaceAgents += sec.space.length;
    }
    if (sec.saved) {
      saved.push({ key: sec.key, name: sec.name, accent: sec.accent, line: sec.saved.line });
    }
  }

  return {
    swarm: { groups: swarmGroups, agents: swarmAgents },
    space: { groups: spaceGroups, agents: spaceAgents, saved },
  };
}

export function agentsWord(n: number): string {
  if (n <= 0) return '';
  return n === 1 ? '1 agent' : `${n} agents`;
}


export interface DashBoardProject {
  id: string;
  name: string;
  taskCount?: number;
}

export interface DashBoardTask {
  id: string;
  projectId: string;
  title: string;
  status: string;
  updatedAt?: string;
}

export type OpenBoardStatus = 'doing' | 'review' | 'todo';

export const BOARD_STATUS_WORD: Record<OpenBoardStatus, string> = {
  doing: 'In progress',
  review: 'In review',
  todo: 'To do',
};

const BOARD_STATUS_RANK: Record<OpenBoardStatus, number> = { doing: 0, review: 1, todo: 2 };

export interface BoardRow {
  id: string;
  projectId: string;
  project: string;
  title: string;
  status: OpenBoardStatus;
  statusWord: string;
  moving: boolean;
}

export const BOARD_ROWS = 12;

export function boardRows(
  projects: readonly DashBoardProject[] | null | undefined,
  tasks: readonly DashBoardTask[] | null | undefined,
  limit: number = BOARD_ROWS,
): BoardRow[] {
  if (!Array.isArray(projects) || !Array.isArray(tasks)) return [];
  const names = new Map<string, string>();
  for (const p of projects) {
    if (!p || typeof p.id !== 'string') continue;
    names.set(p.id, (p.name ?? '').trim() || 'Board');
  }

  const open = tasks.filter((t): t is DashBoardTask => {
    if (!t || typeof t.title !== 'string' || !t.title.trim()) return false;
    if (!names.has(t.projectId)) return false;
    return t.status === 'doing' || t.status === 'review' || t.status === 'todo';
  });

  open.sort((a, b) => {
    const sa = BOARD_STATUS_RANK[a.status as OpenBoardStatus];
    const sb = BOARD_STATUS_RANK[b.status as OpenBoardStatus];
    if (sa !== sb) return sa - sb;
    const ta = Date.parse(a.updatedAt ?? '') || 0;
    const tb = Date.parse(b.updatedAt ?? '') || 0;
    if (ta !== tb) return tb - ta;
    return a.title.localeCompare(b.title);
  });

  return open.slice(0, Math.max(0, limit)).map((t) => {
    const status = t.status as OpenBoardStatus;
    return {
      id: t.id,
      projectId: t.projectId,
      project: names.get(t.projectId) ?? 'Board',
      title: oneLine(t.title, 120) ?? t.title.trim(),
      status,
      statusWord: BOARD_STATUS_WORD[status],
      moving: status !== 'todo',
    };
  });
}

export function openTasksWord(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '';
  return n === 1 ? '1 open' : `${n} open`;
}


export interface DashMemoryNote {
  id: string;
  hub: string;
  title: string;
  preview?: string;
  updatedAtMs: number;
}

export interface MemoryRow {
  id: string;
  hub: string;
  title: string;
  hubName?: string;
  preview?: string;
  when?: string;
}

export const MEMORY_ROWS = 12;

export function recentMemories(
  notes: readonly DashMemoryNote[] | null | undefined,
  hubNames: Readonly<Record<string, string>> | null | undefined,
  now: number,
  limit: number = MEMORY_ROWS,
): MemoryRow[] {
  if (!Array.isArray(notes)) return [];
  const rows = notes
    .filter((n) => n && typeof n.title === 'string' && n.title.trim().length > 0)
    .slice()
    .sort((a, b) => {
      const ta = Number(a.updatedAtMs) || 0;
      const tb = Number(b.updatedAtMs) || 0;
      if (ta !== tb) return tb - ta;
      return a.title.localeCompare(b.title);
    })
    .slice(0, Math.max(0, limit));

  return rows.map((n) => {
    const at = Number(n.updatedAtMs) || 0;
    const when = at > 0 && at <= now ? agoWords(now - at) : undefined;
    return {
      id: n.id,
      hub: n.hub,
      hubName: hubNames?.[n.hub] || basename(n.hub),
      title: n.title.trim(),
      preview: oneLine(n.preview, 90),
      when: when || undefined,
    };
  });
}


export interface UsageFigure {
  id: string;
  label: string;
  value: string;
}

export interface UsageStripModel {
  figures: UsageFigure[];
  footnote: string;
}

export interface UsageInput {
  now: number;
  sinceMs: number;
  bySource: Readonly<Record<string, number>> | null;
  swarms: readonly DashSwarm[];
  liveSessionIds?: ReadonlySet<string> | null;
}

const FORBIDDEN = /token/i;

function plain(n: number): string {
  return String(Math.max(0, Math.round(n)));
}

export function usageStrip(input: UsageInput): UsageStripModel {
  const figures: UsageFigure[] = [];
  const { now, sinceMs } = input;

  if (input.bySource) {
    figures.push({ id: 'prompts', label: 'Prompts you typed', value: plain(input.bySource.agent ?? 0) });
    figures.push({ id: 'commands', label: 'Commands run', value: plain(input.bySource.terminal ?? 0) });
  }

  if (input.swarms.length > 0) {
    let done = 0;
    let agentMs = 0;
    for (const s of input.swarms) {
      for (const t of s.tasks) {
        if (t.status !== 'done') continue;
        if (typeof t.completedAt !== 'number') continue;
        if (t.completedAt >= sinceMs && t.completedAt <= now) done++;
      }
      for (const a of s.agents) {
        if (typeof a.startedAt !== 'number') continue;
        const state = swarmAgentState(a, input.liveSessionIds);
        const running = state === 'running' || state === 'waiting';
        const end = running ? now : a.finishedAt;
        if (typeof end !== 'number') continue;
        const from = Math.max(a.startedAt, sinceMs);
        const to = Math.min(end, now);
        if (to > from) agentMs += to - from;
      }
    }
    figures.push({ id: 'swarm-tasks', label: 'Swarm tasks finished', value: plain(done) });
    if (agentMs > 0) figures.push({ id: 'agent-time', label: 'Time agents were up', value: durationWords(agentMs) });
  }

  const footnote = 'Counted on this computer over the last seven days.';

  return { figures: figures.filter((f) => !FORBIDDEN.test(f.label) && !FORBIDDEN.test(f.id)), footnote };
}
