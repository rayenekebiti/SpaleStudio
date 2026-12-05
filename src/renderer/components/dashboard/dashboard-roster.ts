import type { SwarmRole } from '../../lib/swarm/types';
import type {
  AgentState, DashboardGroupState, DashboardPanels, SpaceAgentModel, SwarmAgentBoxModel,
} from './dashboard-model';

export type RosterTone =
  | 'ask' | 'failed' | 'running' | 'starting' | 'waiting' | 'paused' | 'done' | 'stopped';

export type RosterLineKind = 'ask' | 'task' | 'output' | 'quiet' | 'none';

export interface RosterRow {
  key: string;
  kind: 'space' | 'swarm';
  id: string;
  workspaceId?: string;
  label: string;
  cliId?: string;
  role?: SwarmRole;
  cli: string;
  state: AgentState;
  stateWord: string;
  tone: RosterTone;
  needsYou: boolean;
  line?: string;
  lineKind: RosterLineKind;
  activity?: string;
  feed?: string[];
  where?: string;
  when?: string;
  active: boolean;
  selectable: boolean;
}

export interface RosterGroup {
  key: string;
  kind: 'space' | 'swarm';
  name: string;
  detail?: string;
  accent?: string;
  state: DashboardGroupState;
  rows: RosterRow[];
}

export type RosterFilter = 'all' | 'needs' | 'working' | 'waiting' | 'finished';

export interface RosterSummary {
  total: number;
  needs: number;
  working: number;
  waiting: number;
  finished: number;
}

const RANK: Record<RosterTone, number> = {
  ask: 0, failed: 1, running: 2, starting: 3, waiting: 4, paused: 5, done: 6, stopped: 7,
};

function toneOf(state: AgentState, asking: boolean): RosterTone {
  if (asking) return 'ask';
  switch (state) {
    case 'failed': return 'failed';
    case 'running': return 'running';
    case 'starting': return 'starting';
    case 'paused': return 'paused';
    case 'done': return 'done';
    case 'stopped': return 'stopped';
    default: return 'waiting';
  }
}

export function quietLine(state: AgentState): string {
  switch (state) {
    case 'done': return 'Completed';
    case 'stopped': return 'Session closed';
    case 'failed': return 'Hit an error';
    case 'queued': return 'Waiting for capacity';
    case 'starting': return 'Starting agent';
    default: return 'Waiting for the next task';
  }
}

function spaceRow(a: SpaceAgentModel): RosterRow {
  const asking = a.lineKind === 'ask';
  const tone = toneOf(a.state, asking);
  return {
    key: `space:${a.sessionId}`,
    kind: 'space',
    id: a.sessionId,
    label: a.label,
    cliId: a.cliId,
    cli: a.cli,
    state: a.state,
    stateWord: asking ? 'Needs you' : a.stateWord,
    tone,
    needsYou: tone === 'ask' || tone === 'failed',
    line: a.line,
    lineKind: a.line ? (asking ? 'ask' : 'output') : 'none',
    feed: a.feed,
    where: a.detail,
    when: a.since,
    active: a.active,
    selectable: true,
  };
}

function swarmRow(b: SwarmAgentBoxModel): RosterRow {
  const tone = toneOf(b.state, false);
  return {
    key: `swarm:${b.workspaceId}:${b.id}`,
    kind: 'swarm',
    id: b.id,
    workspaceId: b.workspaceId,
    label: b.label,
    role: b.role,
    cli: b.cli,
    state: b.state,
    stateWord: b.stateWord,
    tone,
    needsYou: tone === 'failed',
    line: b.task ?? quietLine(b.state),
    lineKind: b.task ? 'task' : 'quiet',
    activity: b.activity,
    feed: b.activity ? [b.activity] : undefined,
    where: b.cli,
    when: b.elapsed,
    active: false,
    selectable: b.selectable,
  };
}

function byUrgency(rows: RosterRow[]): RosterRow[] {
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => RANK[a.row.tone] - RANK[b.row.tone] || a.index - b.index)
    .map((x) => x.row);
}

export function dashboardRoster(panels: DashboardPanels): RosterGroup[] {
  const order: string[] = [];
  const seen = (key: string) => { if (!order.includes(key)) order.push(key); };
  for (const g of panels.swarm.groups) seen(g.key);
  for (const g of panels.space.groups) seen(g.key);

  const groups: RosterGroup[] = [];
  for (const key of order) {
    const swarm = panels.swarm.groups.find((g) => g.key === key);
    if (swarm && swarm.boxes.length > 0) {
      groups.push({
        key: `swarm:${swarm.key}`,
        kind: 'swarm',
        name: swarm.name,
        detail: swarm.workspace,
        accent: swarm.accent,
        state: swarm.state,
        rows: byUrgency(swarm.boxes.map(swarmRow)),
      });
    }
    const space = panels.space.groups.find((g) => g.key === key);
    if (space && space.rows.length > 0) {
      groups.push({
        key: `space:${space.key}`,
        kind: 'space',
        name: space.name,
        accent: space.accent,
        state: space.state,
        rows: byUrgency(space.rows.map(spaceRow)),
      });
    }
  }
  return groups;
}

function bucketOf(row: RosterRow): Exclude<RosterFilter, 'all'> {
  if (row.needsYou) return 'needs';
  if (row.tone === 'running' || row.tone === 'starting') return 'working';
  if (row.tone === 'waiting' || row.tone === 'paused') return 'waiting';
  return 'finished';
}

export function rosterSummary(groups: readonly RosterGroup[]): RosterSummary {
  const out: RosterSummary = { total: 0, needs: 0, working: 0, waiting: 0, finished: 0 };
  for (const g of groups) {
    for (const row of g.rows) {
      out.total++;
      out[bucketOf(row)]++;
    }
  }
  return out;
}

export function rosterHeadline(s: RosterSummary): string {
  if (s.total === 0) return 'Nothing is running';
  const agents = (n: number) => (n === 1 ? '1 agent' : `${n} agents`);
  if (s.needs > 0) return `${agents(s.needs)} ${s.needs === 1 ? 'needs' : 'need'} you`;
  if (s.working > 0) return `${agents(s.working)} working`;
  if (s.waiting > 0) return `${agents(s.waiting)} waiting`;
  return `${agents(s.finished)} finished`;
}

function matches(row: RosterRow, group: RosterGroup, words: readonly string[]): boolean {
  if (words.length === 0) return true;
  const hay = [row.label, row.line, row.activity, row.where, row.cli, row.stateWord, group.name, group.detail]
    .filter(Boolean).join(' ').toLowerCase();
  return words.every((w) => hay.includes(w));
}

export function filterRoster(
  groups: readonly RosterGroup[],
  filter: RosterFilter,
  query: string,
): RosterGroup[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (filter === 'all' && words.length === 0) return groups.slice();
  const out: RosterGroup[] = [];
  for (const g of groups) {
    const rows = g.rows.filter((row) => (filter === 'all' || bucketOf(row) === filter) && matches(row, g, words));
    if (rows.length > 0) out.push({ ...g, rows });
  }
  return out;
}

export function groupWords(rows: readonly RosterRow[]): string {
  const n = rows.length;
  const parts = [n === 1 ? '1 agent' : `${n} agents`];
  const needs = rows.filter((r) => r.needsYou).length;
  const working = rows.filter((r) => r.tone === 'running' || r.tone === 'starting').length;
  if (working > 0) parts.push(`${working} working`);
  if (needs > 0) parts.push(`${needs} ${needs === 1 ? 'needs' : 'need'} you`);
  return parts.join(' · ');
}
