import type { SwarmAgent, SwarmAgentStatus, SwarmGoal, SwarmMessage, SwarmRecord, SwarmRole, SwarmTask } from './types';
import { OPERATOR_LABEL, SYSTEM_LABEL } from './types';


export type ActivityKind =
  | 'started'
  | 'working'
  | 'finished'
  | 'closed'
  | 'error'
  | 'mail'
  | 'goal'
  | 'task'
  | 'note'
  | 'subagent';

export type ActivityTone = 'role' | 'good' | 'bad' | 'warn' | 'info' | 'quiet';

export type ActivityChannel = 'agent' | 'task' | 'mail' | 'error';

export type ActivityLink =
  | { kind: 'agent'; agentId: string }
  | { kind: 'tab'; tab: 'plan' | 'messages' };

export type ActivityActor = 'agent' | 'operator' | 'system';

export interface ActivityEntry {
  id: string;
  at: number;
  kind: ActivityKind;
  tone: ActivityTone;
  agentId?: string;
  actorLabel: string;
  role: SwarmRole;
  actor: ActivityActor;
  predicate: string;
  object?: string;
  detail?: string;
  link?: ActivityLink;
  collapse?: { key: string; label: string };
}

export interface ActivitySnapshot {
  agents: Map<string, AgentSeen>;
  messages: Set<string>;
  goals: Map<string, string>;
  tasks: Map<string, string>;
  notes: Set<string>;
}

export interface AgentSeen {
  status: SwarmAgentStatus;
  activityText?: string;
  workingAt: number;
}

export interface ActivityRead {
  entries: ActivityEntry[];
  snapshot: ActivitySnapshot;
}

export interface SubagentSeen {
  started: Set<string>;
  ended: Set<string>;
}


export const MAX_ACTIVITY_ENTRIES = 400;

export const WORKING_QUIET_MS = 60_000;

export const GROUP_WINDOW_MS = 60_000;

export const ENDING_SETTLE_MS = 4_000;

const ENDING_RANK: Partial<Record<ActivityKind, number>> = { closed: 1, finished: 2, error: 3 };

const DETAIL_CHARS = 160;


export function oneLine(text: string, max: number = DETAIL_CHARS): string {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
}

export function spanText(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${sec.toString().padStart(2, '0')}s`;
  return `${sec}s`;
}

export function isSameDay(a: number, b: number): boolean {
  const x = new Date(a);
  const y = new Date(b);
  return x.getFullYear() === y.getFullYear() && x.getMonth() === y.getMonth() && x.getDate() === y.getDate();
}

export function dayLabel(at: number, now: number = Date.now()): string {
  if (isSameDay(at, now)) return 'Today';
  if (isSameDay(at, now - 86_400_000)) return 'Yesterday';
  const d = new Date(at);
  const opts: Intl.DateTimeFormatOptions = d.getFullYear() === new Date(now).getFullYear()
    ? { weekday: 'short', month: 'short', day: 'numeric' }
    : { year: 'numeric', month: 'short', day: 'numeric' };
  return d.toLocaleDateString([], opts);
}

export function channelOf(entry: ActivityEntry): ActivityChannel {
  if (entry.tone === 'bad') return 'error';
  if (entry.kind === 'mail') return 'mail';
  if (entry.kind === 'task' || entry.kind === 'goal' || entry.kind === 'note') return 'task';
  return 'agent';
}

export type ActivityFilter =
  | { kind: 'all' }
  | { kind: 'agent'; agentId: string }
  | { kind: 'channel'; channel: ActivityChannel };

export function filterActivity(entries: readonly ActivityEntry[], filter: ActivityFilter): ActivityEntry[] {
  if (filter.kind === 'all') return [...entries];
  if (filter.kind === 'agent') return entries.filter((e) => e.agentId === filter.agentId);
  return entries.filter((e) => channelOf(e) === filter.channel);
}

export function emptyActivitySnapshot(): ActivitySnapshot {
  return { agents: new Map(), messages: new Set(), goals: new Map(), tasks: new Map(), notes: new Set() };
}

export function emptySubagentSeen(): SubagentSeen {
  return { started: new Set(), ended: new Set() };
}


interface Actor {
  agentId?: string;
  actorLabel: string;
  role: SwarmRole;
  actor: ActivityActor;
}

export const UNSIGNED_LABEL = 'unknown';

function actorFor(label: string | undefined, byLabel: Map<string, SwarmAgent>): Actor {
  const name = (label ?? '').trim();
  const swarmItself: Actor = { actorLabel: SYSTEM_LABEL, role: 'custom', actor: 'system' };
  if (!name || name === SYSTEM_LABEL) return swarmItself;
  if (name === OPERATOR_LABEL) return { actorLabel: 'You', role: 'custom', actor: 'operator' };
  const agent = byLabel.get(name.toLowerCase());
  if (agent) return { agentId: agent.id, actorLabel: agent.label, role: agent.role, actor: 'agent' };
  if (name.toLowerCase() === UNSIGNED_LABEL) return swarmItself;
  return { actorLabel: name, role: 'custom', actor: 'agent' };
}

function agentActor(agent: SwarmAgent): Actor {
  return { agentId: agent.id, actorLabel: agent.label, role: agent.role, actor: 'agent' };
}

function entry(who: Actor, base: Omit<ActivityEntry, 'agentId' | 'actorLabel' | 'role' | 'actor'>): ActivityEntry {
  return { ...who, ...base };
}

function agentLink(who: Actor): ActivityLink | undefined {
  return who.agentId ? { kind: 'agent', agentId: who.agentId } : undefined;
}


function isRunning(a: SwarmAgent): boolean {
  return !!a.sessionId && (a.status === 'running' || a.status === 'spawning');
}

function endingEntry(agent: SwarmAgent, at: number): ActivityEntry {
  const who = agentActor(agent);
  if (agent.status === 'error') {
    return entry(who, {
      id: `ae:${agent.id}:${at}`,
      at,
      kind: 'error',
      tone: 'bad',
      predicate: 'hit an error',
      detail: agent.errorMessage ? oneLine(agent.errorMessage) : undefined,
      link: agentLink(who),
    });
  }
  return entry(who, {
    id: `ae:${agent.id}:${at}`,
    at,
    kind: 'finished',
    tone: 'info',
    predicate: 'finished and released its terminal',
    link: agentLink(who),
  });
}

function statusEntry(agent: SwarmAgent, was: SwarmAgentStatus, at: number): ActivityEntry | null {
  const who = agentActor(agent);
  const link = agentLink(who);
  switch (agent.status) {
    case 'spawning':
      return entry(who, { id: `as:${agent.id}:${at}`, at, kind: 'started', tone: 'warn', predicate: 'started', link });
    case 'running':
      if (was === 'spawning') return null;
      return entry(who, { id: `as:${agent.id}:${at}`, at, kind: 'started', tone: 'role', predicate: 'came back', link });
    case 'idle':
      return entry(who, { id: `ai:${agent.id}:${at}`, at, kind: 'working', tone: 'quiet', predicate: 'went idle', link });
    case 'standby':
      return entry(who, { id: `ai:${agent.id}:${at}`, at, kind: 'working', tone: 'quiet', predicate: 'is on standby until its first task', link });
    case 'done':
    case 'error':
      return endingEntry(agent, at);
    default:
      return null;
  }
}


function mailEntry(m: SwarmMessage, byLabel: Map<string, SwarmAgent>): ActivityEntry {
  const who = actorFor(m.fromAgentLabel, byLabel);
  const to = (m.toAgentLabel ?? '').trim();
  const target = to === OPERATOR_LABEL ? 'you' : (!to || to === '@all') ? 'everyone' : to;
  const detail = m.content ? oneLine(m.content) : undefined;
  const base = { id: `m:${m.id}`, at: m.timestamp, kind: 'mail' as const, detail, link: { kind: 'tab', tab: 'messages' } as ActivityLink };
  switch (m.type) {
    case 'escalation':
      return entry(who, { ...base, tone: 'bad', predicate: `escalated to ${target}`, collapse: { key: `esc:${target}`, label: `{n} escalations to ${target}` } });
    case 'worker_done':
      return entry(who, { ...base, tone: 'good', predicate: 'reported its work done' });
    case 'swarm_complete':
      return entry(who, { ...base, tone: 'good', predicate: 'called the swarm done' });
    case 'status':
      return entry(who, { ...base, tone: 'quiet', predicate: 'posted a status', collapse: { key: 'status', label: '{n} status notes' } });
    default:
      return entry(who, { ...base, tone: 'role', predicate: `sent mail to ${target}`, collapse: { key: `mail:${target}`, label: `{n} messages to ${target}` } });
  }
}


function goalCreated(g: SwarmGoal, byLabel: Map<string, SwarmAgent>): ActivityEntry {
  const who = actorFor(g.createdBy, byLabel);
  return entry(who, {
    id: `gc:${g.id}`,
    at: g.createdAt,
    kind: 'goal',
    tone: 'role',
    predicate: 'set the goal',
    object: g.title,
    link: { kind: 'tab', tab: 'plan' },
  });
}

function goalStatusEntry(g: SwarmGoal, byLabel: Map<string, SwarmAgent>): ActivityEntry | null {
  const who = actorFor(g.updatedBy ?? g.createdBy, byLabel);
  const base = { id: `gs:${g.id}:${g.status}:${g.updatedAt}`, at: g.updatedAt, kind: 'goal' as const, object: g.title, link: { kind: 'tab', tab: 'plan' } as ActivityLink };
  switch (g.status) {
    case 'completed': return entry(who, { ...base, tone: 'good', predicate: 'completed the goal' });
    case 'blocked': return entry(who, { ...base, tone: 'bad', predicate: 'blocked the goal' });
    case 'cancelled': return entry(who, { ...base, tone: 'quiet', predicate: 'cancelled the goal' });
    default: return entry(who, { ...base, tone: 'quiet', predicate: 'reopened the goal' });
  }
}

function taskCreated(t: SwarmTask, byLabel: Map<string, SwarmAgent>): ActivityEntry {
  const who = actorFor(t.createdBy, byLabel);
  return entry(who, {
    id: `tc:${t.id}`,
    at: t.createdAt,
    kind: 'task',
    tone: 'role',
    predicate: 'created task',
    object: t.title,
    detail: t.ownerAgentLabel ? `for ${t.ownerAgentLabel}` : undefined,
    link: { kind: 'tab', tab: 'plan' },
    collapse: { key: 'task-created', label: '{n} tasks created' },
  });
}

function taskStatusEntry(t: SwarmTask, byLabel: Map<string, SwarmAgent>): ActivityEntry | null {
  const who = actorFor(t.updatedBy ?? t.ownerAgentLabel, byLabel);
  const at = t.status === 'done' ? (t.completedAt ?? t.updatedAt) : t.updatedAt;
  const base = { at, kind: 'task' as const, object: t.title, link: { kind: 'tab', tab: 'plan' } as ActivityLink };
  const id = `ts:${t.id}:${t.status}:${at}`;
  switch (t.status) {
    case 'done':
      return entry(who, { ...base, id, tone: 'good', predicate: 'finished', collapse: { key: 'task-done', label: '{n} tasks finished' } });
    case 'blocked':
      return entry(who, { ...base, id, tone: 'bad', predicate: 'blocked', detail: t.blockedReason ? oneLine(t.blockedReason) : undefined });
    case 'cancelled':
      return entry(who, { ...base, id, tone: 'quiet', predicate: 'cancelled' });
    case 'review':
      return entry(who, { ...base, id, tone: 'warn', predicate: 'sent for review' });
    case 'building':
      return entry(who, { ...base, id, tone: 'role', predicate: 'started building' });
    case 'planning':
      return entry(who, { ...base, id, tone: 'role', predicate: 'started planning' });
    case 'assigned':
      return entry(who, { ...base, id, tone: 'role', predicate: 'took', collapse: { key: 'task-assigned', label: '{n} tasks assigned' } });
    default:
      return entry(who, { ...base, id, tone: 'quiet', predicate: 'reopened' });
  }
}


export function readActivity(prev: ActivitySnapshot | null, record: SwarmRecord, now: number = Date.now()): ActivityRead {
  const seed = prev === null;
  const snapshot: ActivitySnapshot = prev
    ? { agents: new Map(prev.agents), messages: new Set(prev.messages), goals: new Map(prev.goals), tasks: new Map(prev.tasks), notes: new Set(prev.notes) }
    : emptyActivitySnapshot();
  const out: ActivityEntry[] = [];
  const byLabel = new Map(record.agents.map((a) => [a.label.toLowerCase(), a] as const));

  for (const a of record.agents) {
    const was = snapshot.agents.get(a.id);
    let workingAt = was?.workingAt ?? 0;

    if (seed) {
      if (a.startedAt) {
        const who = agentActor(a);
        out.push(entry(who, { id: `as:${a.id}:${a.startedAt}`, at: a.startedAt, kind: 'started', tone: 'warn', predicate: 'started', link: agentLink(who) }));
      }
      if (a.finishedAt) out.push(endingEntry(a, a.finishedAt));
      if (isRunning(a) && a.activityText) {
        const who = agentActor(a);
        const at = a.lastActivityAt || now;
        workingAt = now;
        out.push(entry(who, { id: `aw:${a.id}:${at}`, at, kind: 'working', tone: 'role', predicate: 'is working', detail: oneLine(a.activityText), link: agentLink(who), collapse: { key: 'working', label: '{n} progress lines' } }));
      }
    } else if (!was) {
      const who = agentActor(a);
      out.push(entry(who, { id: `aj:${a.id}`, at: a.createdAt || now, kind: 'started', tone: 'quiet', predicate: 'joined the roster', link: agentLink(who) }));
    } else if (was.status !== a.status) {
      const e = statusEntry(a, was.status, a.finishedAt ?? a.lastActivityAt ?? now);
      if (e) out.push(e);
    } else if (isRunning(a) && a.activityText && a.activityText !== was.activityText && now - workingAt >= WORKING_QUIET_MS) {
      const who = agentActor(a);
      const at = a.lastActivityAt || now;
      workingAt = now;
      out.push(entry(who, {
        id: `aw:${a.id}:${at}`,
        at,
        kind: 'working',
        tone: 'role',
        predicate: 'is working',
        detail: oneLine(a.activityText),
        link: agentLink(who),
        collapse: { key: 'working', label: '{n} progress lines' },
      }));
    }

    snapshot.agents.set(a.id, { status: a.status, activityText: a.activityText, workingAt });
  }
  for (const id of [...snapshot.agents.keys()]) {
    if (!record.agents.some((a) => a.id === id)) snapshot.agents.delete(id);
  }

  for (const m of record.messages) {
    if (snapshot.messages.has(m.id)) continue;
    snapshot.messages.add(m.id);
    out.push(mailEntry(m, byLabel));
  }

  for (const g of record.goals) {
    const was = snapshot.goals.get(g.id);
    snapshot.goals.set(g.id, g.status);
    if (was === undefined) {
      out.push(goalCreated(g, byLabel));
      if (g.status !== 'active' && g.updatedAt > g.createdAt) {
        const e = goalStatusEntry(g, byLabel);
        if (e) out.push(e);
      }
      continue;
    }
    if (was !== g.status) {
      const e = goalStatusEntry(g, byLabel);
      if (e) out.push(e);
    }
  }

  for (const t of record.tasks) {
    const was = snapshot.tasks.get(t.id);
    snapshot.tasks.set(t.id, t.status);
    if (was === undefined) {
      out.push(taskCreated(t, byLabel));
      if (t.status !== 'open' && t.updatedAt > t.createdAt) {
        const e = taskStatusEntry(t, byLabel);
        if (e) out.push(e);
      }
    } else if (was !== t.status) {
      const e = taskStatusEntry(t, byLabel);
      if (e) out.push(e);
    }
    for (const note of t.notes) {
      if (snapshot.notes.has(note.id)) continue;
      snapshot.notes.add(note.id);
      const who = actorFor(note.agentLabel, byLabel);
      out.push(entry(who, {
        id: `tn:${note.id}`,
        at: note.timestamp,
        kind: 'note',
        tone: 'quiet',
        predicate: 'noted on',
        object: t.title,
        detail: oneLine(note.text),
        link: { kind: 'tab', tab: 'plan' },
        collapse: { key: 'task-note', label: '{n} notes added' },
      }));
    }
  }

  return { entries: out, snapshot };
}


export interface SubagentLike {
  id: string;
  parentAgentId: string;
  label: string;
  startedAt: number;
  endedAt?: number;
}

export interface ActivityAgentRef {
  id: string;
  label: string;
  role: SwarmRole;
}

export function readSubagents(
  prev: SubagentSeen | null,
  byParent: Record<string, SubagentLike[]>,
  agents: readonly ActivityAgentRef[],
): { entries: ActivityEntry[]; seen: SubagentSeen } {
  const seen: SubagentSeen = prev ? { started: new Set(prev.started), ended: new Set(prev.ended) } : emptySubagentSeen();
  const out: ActivityEntry[] = [];
  const byId = new Map(agents.map((a) => [a.id, a] as const));

  for (const [parentId, list] of Object.entries(byParent)) {
    const parent = byId.get(parentId);
    if (!parent) continue;
    const who: Actor = { agentId: parent.id, actorLabel: parent.label, role: parent.role, actor: 'agent' };
    for (const sub of list) {
      if (!seen.started.has(sub.id)) {
        seen.started.add(sub.id);
        out.push(entry(who, {
          id: `ss:${sub.id}:${sub.startedAt}`,
          at: sub.startedAt,
          kind: 'subagent',
          tone: 'role',
          predicate: 'spawned sub-agent',
          object: sub.label,
          link: { kind: 'agent', agentId: parent.id },
          collapse: { key: 'sub-start', label: '{n} sub-agents spawned' },
        }));
      }
      if (sub.endedAt !== undefined && !seen.ended.has(sub.id)) {
        seen.ended.add(sub.id);
        out.push(entry(who, {
          id: `se:${sub.id}:${sub.endedAt}`,
          at: sub.endedAt,
          kind: 'subagent',
          tone: 'info',
          predicate: 'sub-agent finished',
          object: sub.label,
          detail: `ran for ${spanText(Math.max(0, sub.endedAt - sub.startedAt))}`,
          link: { kind: 'agent', agentId: parent.id },
          collapse: { key: 'sub-end', label: '{n} sub-agents finished' },
        }));
      }
    }
  }
  return { entries: out, seen };
}


export function terminalExit(agent: ActivityAgentRef, code: number, at: number = Date.now()): ActivityEntry {
  const who: Actor = { agentId: agent.id, actorLabel: agent.label, role: agent.role, actor: 'agent' };
  const link: ActivityLink = { kind: 'agent', agentId: agent.id };
  if (code === 0) {
    return entry(who, { id: `ax:${agent.id}:${at}`, at, kind: 'closed', tone: 'quiet', predicate: 'closed its terminal', link });
  }
  return entry(who, { id: `ax:${agent.id}:${at}`, at, kind: 'error', tone: 'bad', predicate: `exited with code ${code}`, link });
}


function isEnding(kind: ActivityKind): boolean {
  return ENDING_RANK[kind] !== undefined;
}

export function mergeActivity(
  log: readonly ActivityEntry[],
  incoming: readonly ActivityEntry[],
  cap: number = MAX_ACTIVITY_ENTRIES,
): ActivityEntry[] {
  if (incoming.length === 0) return log as ActivityEntry[];
  const out = [...log];
  const ids = new Set(out.map((e) => e.id));

  for (const next of incoming) {
    if (ids.has(next.id)) continue;

    if (isEnding(next.kind) && next.agentId) {
      const at = out.findIndex((e) => e.agentId === next.agentId && isEnding(e.kind) && Math.abs(e.at - next.at) <= ENDING_SETTLE_MS);
      if (at >= 0) {
        const kept = out[at];
        const keptRank = ENDING_RANK[kept.kind] ?? 0;
        const nextRank = ENDING_RANK[next.kind] ?? 0;
        if (nextRank > keptRank) {
          ids.delete(kept.id);
          ids.add(next.id);
          out[at] = { ...next, detail: next.detail ?? kept.detail };
        } else if (!kept.detail && next.detail) {
          out[at] = { ...kept, detail: next.detail };
        }
        continue;
      }
    }

    ids.add(next.id);
    out.push(next);
  }

  out.sort((a, b) => (a.at - b.at) || a.id.localeCompare(b.id));
  return out.length > cap ? out.slice(out.length - cap) : out;
}


export interface ActivityItem {
  key: string;
  kind: ActivityKind;
  tone: ActivityTone;
  at: number;
  predicate: string;
  object?: string;
  detail?: string;
  link?: ActivityLink;
  count: number;
  collapse?: { key: string; label: string };
}

export interface ActivityGroup {
  key: string;
  at: number;
  latest: number;
  agentId?: string;
  actorLabel: string;
  role: SwarmRole;
  actor: ActivityActor;
  count: number;
  items: ActivityItem[];
}

export interface ActivityDay {
  key: string;
  label: string;
  groups: ActivityGroup[];
}

export function collapsedLabel(item: ActivityItem): string | null {
  if (item.count < 2 || !item.collapse) return null;
  return item.collapse.label.replace('{n}', String(item.count));
}

function actorKey(e: ActivityEntry): string {
  return e.agentId ?? `${e.actor}:${e.actorLabel}`;
}

export function groupActivity(entries: readonly ActivityEntry[], now: number = Date.now()): ActivityDay[] {
  const days: ActivityDay[] = [];
  let day: ActivityDay | null = null;
  let group: ActivityGroup | null = null;

  for (const e of entries) {
    const key = new Date(e.at).toDateString();
    if (!day || day.key !== key) {
      day = { key, label: dayLabel(e.at, now), groups: [] };
      days.push(day);
      group = null;
    }
    if (!group || actorKey(e) !== (group.agentId ?? `${group.actor}:${group.actorLabel}`) || e.at - group.latest > GROUP_WINDOW_MS) {
      group = { key: `g:${e.id}`, at: e.at, latest: e.at, agentId: e.agentId, actorLabel: e.actorLabel, role: e.role, actor: e.actor, count: 0, items: [] };
      day.groups.push(group);
    }
    group.latest = e.at;
    group.count += 1;

    const last = group.items[group.items.length - 1];
    if (last && last.collapse && e.collapse && last.collapse.key === e.collapse.key) {
      last.count += 1;
      last.at = e.at;
      last.object = undefined;
      last.detail = undefined;
      last.tone = e.tone === 'bad' ? 'bad' : last.tone;
      continue;
    }
    group.items.push({
      key: e.id,
      kind: e.kind,
      tone: e.tone,
      at: e.at,
      predicate: e.predicate,
      object: e.object,
      detail: e.detail,
      link: e.link,
      count: 1,
      collapse: e.collapse,
    });
  }

  return days;
}
