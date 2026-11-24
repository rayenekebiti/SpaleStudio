import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { SwarmRecord } from '../../lib/swarm/types';
import {
  channelOf, collapsedLabel, filterActivity, groupActivity, mergeActivity, readActivity, readSubagents, terminalExit,
} from '../../lib/swarm/activity-log';
import type {
  ActivityChannel, ActivityEntry, ActivityFilter, ActivityGroup, ActivityItem, ActivityKind, ActivitySnapshot, ActivityTone, SubagentSeen,
} from '../../lib/swarm/activity-log';
import { loadSavedActivity, saveActivity } from '../../lib/swarm/activity-store';
import { onTerminalExit } from '../../lib/swarm/terminal-feed';
import { useSwarmStore } from '../../stores/swarm-store';
import { useSubagentStore } from '../../stores/subagent-store';
import { AlertMark, ArrowMark, BranchMark, CheckMark, GoalMark, MailMark, PersonMark, RoleMark, RuleMark, SwarmMark, TaskMark, roleColor } from './SwarmMarks';
import type { DockTab } from './SwarmHeader';
import { ago, clock, dayOf } from './swarm-ui';


const LOGS = new Map<string, ActivityEntry[]>();

const RESTORED = new Set<string>();

const TICK_MS = 30_000;

const BOTTOM_SLACK = 28;

const TONE_COLOR: Record<ActivityTone, string> = {
  role: 'var(--pane-accent, var(--accent))',
  good: 'var(--success)',
  bad: 'var(--danger)',
  warn: 'var(--warning)',
  info: 'var(--info)',
  quiet: 'var(--text-quaternary)',
};

const KIND_MARK: Record<ActivityKind, React.ReactNode> = {
  started: <ArrowMark size={12} />,
  working: <RuleMark size={12} />,
  finished: <CheckMark size={12} />,
  closed: <RuleMark size={12} />,
  error: <AlertMark size={12} />,
  mail: <MailMark size={12} />,
  goal: <GoalMark size={12} />,
  task: <TaskMark size={12} />,
  note: <TaskMark size={12} />,
  subagent: <BranchMark size={12} />,
};

const CHANNELS: Array<{ channel: ActivityChannel; label: string }> = [
  { channel: 'task', label: 'Tasks' },
  { channel: 'mail', label: 'Mail' },
  { channel: 'error', label: 'Errors' },
];

function sameFilter(a: ActivityFilter, b: ActivityFilter): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'agent' && b.kind === 'agent') return a.agentId === b.agentId;
  if (a.kind === 'channel' && b.kind === 'channel') return a.channel === b.channel;
  return true;
}

function filterKeyOf(f: ActivityFilter): string {
  return f.kind === 'agent' ? `agent:${f.agentId}` : f.kind === 'channel' ? `ch:${f.channel}` : 'all';
}


const Line: React.FC<{
  item: ActivityItem;
  isNew: boolean;
  onOpen?: () => void;
}> = ({ item, isNew, onOpen }) => {
  const collapsed = collapsedLabel(item);
  const body = (
    <>
      <span className="ssa-node" style={{ color: TONE_COLOR[item.tone] }} aria-hidden="true">
        {KIND_MARK[item.kind]}
      </span>
      <span className="ssa-say">
        {collapsed ?? (
          <>
            {item.predicate}
            {item.object && <em className="ssa-object">{item.object}</em>}
          </>
        )}
      </span>
      <time dateTime={new Date(item.at).toISOString()} title={`${dayOf(item.at)} ${clock(item.at)}`}>{clock(item.at)}</time>
    </>
  );
  return (
    <li className={`ssa-line${isNew ? ' is-new' : ''}`} data-tone={item.tone}>
      {onOpen
        ? <button type="button" className="ssa-line-row" onClick={onOpen}>{body}</button>
        : <span className="ssa-line-row is-flat">{body}</span>}
      {item.detail && <p className="ssa-detail">{item.detail}</p>}
    </li>
  );
};


const Group: React.FC<{
  group: ActivityGroup;
  now: number;
  newAfter: number;
  onSelectAgent: (id: string) => void;
  onOpenTab: (tab: DockTab) => void;
}> = ({ group, now, newAfter, onSelectAgent, onOpenTab }) => {
  const accent = group.actor === 'agent' ? roleColor(group.role) : 'var(--text-tertiary)';
  const open = (item: ActivityItem): (() => void) | undefined => {
    const link = item.link;
    if (!link) return undefined;
    if (link.kind === 'agent') return () => onSelectAgent(link.agentId);
    return () => onOpenTab(link.tab);
  };
  return (
    <div className="ssa-group" style={{ ['--pane-accent' as string]: accent }}>
      <span className="ssa-mark" aria-hidden="true">
        {group.actor === 'agent' ? <RoleMark role={group.role} size={13} /> : group.actor === 'operator' ? <PersonMark size={13} /> : <SwarmMark size={13} />}
      </span>
      <div className="ssa-group-body">
        <div className="ssa-who">
          {group.agentId
            ? <button type="button" className="ssa-name" onClick={() => onSelectAgent(group.agentId!)} title={`Show ${group.actorLabel} on the board`}>{group.actorLabel}</button>
            : <span className="ssa-name is-flat">{group.actorLabel}</span>}
          {group.count > 1 && <em className="ssa-count" title={`${group.count} entries in this minute`}>{group.count}</em>}
          <time dateTime={new Date(group.at).toISOString()} title={`${dayOf(group.at)} ${clock(group.at)}`}>{ago(group.at, now)}</time>
        </div>
        <ul className="ssa-lines">
          {group.items.map((item) => <Line key={item.key} item={item} isNew={item.at > newAfter} onOpen={open(item)} />)}
        </ul>
      </div>
    </div>
  );
};


export const SwarmActivityPane: React.FC<{
  swarm: SwarmRecord;
  onSelectAgent: (id: string) => void;
  onOpenTab: (tab: DockTab) => void;
}> = ({ swarm, onSelectAgent, onOpenTab }) => {
  const ws = swarm.workspaceId;
  const [log, setLog] = useState<ActivityEntry[]>(() => LOGS.get(ws) ?? []);
  const [filter, setFilter] = useState<ActivityFilter>({ kind: 'all' });
  const [live, setLive] = useState(true);
  const [unseen, setUnseen] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const bodyRef = useRef<HTMLDivElement>(null);
  const shownCount = useRef(0);
  const mountedAt = useRef(Date.now());
  const liveRef = useRef(true);
  const follow = useCallback((on: boolean): void => { liveRef.current = on; setLive(on); }, []);

  useEffect(() => {
    let snapshot: ActivitySnapshot | null = null;
    let subSeen: SubagentSeen | null = null;
    let stopped = false;

    const push = (incoming: ActivityEntry[]): void => {
      if (stopped || incoming.length === 0) return;
      const next = mergeActivity(LOGS.get(ws) ?? [], incoming);
      LOGS.set(ws, next);
      setLog(next);
      const r = record();
      if (r) saveActivity(r, next);
    };
    const record = (): SwarmRecord | undefined => useSwarmStore.getState().swarms[ws];

    const scanRecord = (): void => {
      const r = record();
      if (!r) return;
      const read = readActivity(snapshot, r, Date.now());
      snapshot = read.snapshot;
      push(read.entries);
    };
    const scanSubagents = (): void => {
      const r = record();
      if (!r) return;
      const read = readSubagents(subSeen, useSubagentStore.getState().byParent, r.agents);
      subSeen = read.seen;
      push(read.entries);
    };

    scanRecord();
    scanSubagents();
    setLog(LOGS.get(ws) ?? []);
    if (!RESTORED.has(ws)) {
      const r = record();
      if (r) {
        RESTORED.add(ws);
        void loadSavedActivity(r).then((saved) => { if (!stopped) push(saved); }).catch(() => {});
      }
    }

    let lastRev = useSwarmStore.getState().rev;
    const offStore = useSwarmStore.subscribe((s) => {
      if (s.rev === lastRev) return;
      lastRev = s.rev;
      scanRecord();
    });
    const offSubs = useSubagentStore.subscribe(scanSubagents);
    const offExit = onTerminalExit((sessionId, code) => {
      const r = record();
      const agent = r?.agents.find((a) => a.sessionId === sessionId || a.lastSessionId === sessionId);
      if (agent) push([terminalExit(agent, code)]);
    });

    return () => { stopped = true; offStore(); offSubs(); offExit(); };
  }, [ws]);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(t);
  }, []);

  const shown = useMemo(() => filterActivity(log, filter), [log, filter]);
  const days = useMemo(() => groupActivity(shown, now), [shown, now]);

  const counts = useMemo(() => {
    const byChannel: Record<ActivityChannel, number> = { agent: 0, task: 0, mail: 0, error: 0 };
    const byAgent = new Map<string, number>();
    for (const e of log) {
      byChannel[channelOf(e)] += 1;
      if (e.agentId) byAgent.set(e.agentId, (byAgent.get(e.agentId) ?? 0) + 1);
    }
    return { byChannel, byAgent };
  }, [log]);

  const agentChips = useMemo(
    () => swarm.agents.filter((a) => (counts.byAgent.get(a.id) ?? 0) > 0),
    [swarm.agents, counts.byAgent],
  );

  const toBottom = useCallback((): void => {
    const el = bodyRef.current;
    if (el) el.scrollTop = el.scrollHeight;
    setUnseen(0);
  }, []);

  const filterKey = filterKeyOf(filter);
  useEffect(() => {
    shownCount.current = 0;
    setUnseen(0);
    follow(true);
  }, [filterKey, ws, follow]);

  useEffect(() => {
    const grown = shown.length - shownCount.current;
    shownCount.current = shown.length;
    if (grown <= 0) return;
    if (liveRef.current) requestAnimationFrame(toBottom);
    else setUnseen((n) => n + grown);
  }, [shown.length, toBottom]);

  useEffect(() => { if (live) setUnseen(0); }, [live]);

  const onScroll = useCallback((): void => {
    const el = bodyRef.current;
    if (!el) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= BOTTOM_SLACK;
    if (atBottom) { follow(true); setUnseen(0); }
    else if (liveRef.current) follow(false);
  }, [follow]);

  const chip = (key: string, label: string, next: ActivityFilter, count: number, mark?: React.ReactNode, tone?: string): React.ReactNode => (
    <button
      key={key}
      type="button"
      className="ssa-filter"
      aria-pressed={sameFilter(filter, next)}
      data-zero={count === 0 ? '' : undefined}
      style={tone ? { ['--pane-accent' as string]: tone } : undefined}
      onClick={() => setFilter(next)}
    >
      {mark}
      {label}
      {count > 0 && <em>{count}</em>}
    </button>
  );

  return (
    <div className="ssd-pane ssa">
      <div className="ssa-bar">
        <div className="ssa-filters" role="group" aria-label="Filter the timeline">
          {chip('all', 'All', { kind: 'all' }, log.length)}
          {CHANNELS.map((c) => chip(c.channel, c.label, { kind: 'channel', channel: c.channel }, counts.byChannel[c.channel]))}
          {agentChips.length > 0 && <span className="ssa-filter-rule" aria-hidden="true" />}
          {agentChips.map((a) => chip(
            a.id,
            a.label,
            { kind: 'agent', agentId: a.id },
            counts.byAgent.get(a.id) ?? 0,
            <RoleMark role={a.role} size={10} />,
            roleColor(a.role),
          ))}
        </div>
        <button
          type="button"
          className="ssa-live"
          aria-pressed={live}
          title={live ? 'Following new entries' : 'Jump to the newest entry and follow again'}
          onClick={() => { follow(true); toBottom(); }}
        >
          Live
        </button>
      </div>

      <div className="ssd-pane-body ssa-body" ref={bodyRef} onScroll={onScroll}>
        {days.length === 0 ? (
          <div className="ssd-empty">
            <b>{log.length === 0 ? 'Nothing has happened yet' : 'Nothing under this filter'}</b>
            <span>
              {log.length === 0
                ? 'Launches, messages, tasks and errors are written here as they happen, newest at the bottom.'
                : 'Pick another chip, or All, to see the rest of the timeline.'}
            </span>
          </div>
        ) : days.map((day) => (
          <section key={day.key} className="ssa-day-block">
            <div className="ssa-day"><span>{day.label}</span></div>
            <div className="ssa-groups">
              {day.groups.map((g) => (
                <Group key={g.key} group={g} now={now} newAfter={mountedAt.current} onSelectAgent={onSelectAgent} onOpenTab={onOpenTab} />
              ))}
            </div>
          </section>
        ))}
      </div>

      {unseen > 0 && (
        <button type="button" className="ssa-new" onClick={() => { follow(true); toBottom(); }}>
          {unseen} new
        </button>
      )}
    </div>
  );
};

export default SwarmActivityPane;
