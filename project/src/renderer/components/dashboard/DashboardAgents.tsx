import React, { useId, useState } from 'react';
import { ArrowUpRight, ChevronDown, Clock3, Folder } from 'lucide-react';
import { KindMark } from '../layout/home-marks';
import { OpenMark, openMarkKind } from '../layout/open-marks';
import { RoleMark, TaskMark, roleColor } from '../swarm/SwarmMarks';
import { SURFACES } from '../../lib/surfaces';
import { DASHBOARD_GROUP_WORD } from './dashboard-model';
import { groupWords, type RosterGroup, type RosterRow } from './dashboard-roster';
import './dashboard-agents.css';


const MAX_SPAN = 4;

function useExpanded(storageKey: string): [boolean, () => void] {
  const [expanded, setExpanded] = useState(() => {
    try { return localStorage.getItem(storageKey) !== 'collapsed'; } catch { return true; }
  });
  return [expanded, () => setExpanded((value) => {
    try { localStorage.setItem(storageKey, value ? 'collapsed' : 'expanded'); } catch { }
    return !value;
  })];
}

function balancedColumns(n: number, fit: number): number {
  if (n <= 0) return 1;
  return Math.ceil(n / Math.ceil(n / fit));
}

function blankLine(row: RosterRow): string {
  switch (row.tone) {
    case 'starting': return 'Starting the agent';
    case 'failed': return row.stateWord === 'Could not open' ? 'Its terminal did not open' : 'Hit an error';
    case 'stopped': return 'Session closed';
    case 'done': return 'Finished';
    default: return 'Nothing printed yet';
  }
}

const OpenWord: React.FC<{ row: RosterRow }> = ({ row }) => (
  <span className="dsh-agent-open">
    {row.lineKind === 'ask' ? 'Open the terminal to answer' : row.kind === 'space' ? 'Open terminal' : 'Open in Swarm'}
    <ArrowUpRight size={14} aria-hidden="true" />
  </span>
);

const Screen: React.FC<{ row: RosterRow }> = ({ row }) => {
  const feed = row.feed ?? [];
  const kind = row.line ? row.lineKind : 'none';
  const blank = feed.length === 0 && (kind === 'none' || kind === 'quiet');
  return (
    <span className={`dsh-agent-screen${blank ? ' is-blank' : ''}`}>
      {row.selectable && kind !== 'ask' ? <OpenWord row={row} /> : null}
      {feed.length > 0 ? (
        <span className="dsh-agent-feed">
          {feed.map((text, i) => <span key={i} className="dsh-agent-feed-line" title={text}>{text}</span>)}
        </span>
      ) : null}
      {kind === 'task' ? (
        <span className="dsh-agent-line dsh-agent-line-task" title={row.line}>
          <TaskMark size={15} className="dsh-agent-task-mark" />
          <span className="dsh-agent-task-text">{row.line}</span>
        </span>
      ) : (
        <span className={`dsh-agent-line dsh-agent-line-${kind}`} title={kind === 'none' ? undefined : row.line}>
          {kind === 'none' ? blankLine(row) : row.line}
        </span>
      )}
    </span>
  );
};

const CardBody: React.FC<{ row: RosterRow }> = ({ row }) => {
  const asking = row.lineKind === 'ask';
  const where = row.kind === 'space' ? row.where : undefined;
  return (
    <>
      <span className="dsh-agent-edge" aria-hidden="true" />
      <span className="dsh-agent-head">
        <span className="dsh-agent-mark" aria-hidden="true">
          {row.role
            ? <RoleMark role={row.role} size={18} />
            : <OpenMark kind={openMarkKind(row.cliId ?? '')} size={19} />}
        </span>
        <span className="dsh-agent-id">
          <span className="dsh-agent-name" title={`${row.label}, ${row.cli}`}>{row.label}</span>
          <span className="dsh-agent-sub">
            <span className="dsh-agent-cli">{row.cli}</span>
            {where ? (
              <span className="dsh-agent-where" title={where}>
                <Folder size={12} aria-hidden="true" />
                <span className="dsh-agent-where-text">{where}</span>
              </span>
            ) : null}
            {row.when ? (
              <span className="dsh-agent-when dsh-num">
                <Clock3 size={12} aria-hidden="true" />
                {row.when}
              </span>
            ) : null}
          </span>
        </span>
        <span className="dsh-agent-state" data-tone={row.tone}>
          <span className="dsh-lamp" data-tone={row.tone} aria-hidden="true" />
          {row.stateWord}
        </span>
      </span>
      <Screen row={row} />
      {asking && row.selectable ? <span className="dsh-agent-foot"><OpenWord row={row} /></span> : null}
    </>
  );
};

const AgentCard: React.FC<{
  row: RosterRow;
  index: number;
  onOpenTerminal: (sessionId: string) => void;
  onOpenSwarmAgent: (workspaceId: string, agentId: string) => void;
}> = ({ row, index, onOpenTerminal, onOpenSwarmAgent }) => {
  const className = `dsh-card dsh-rise dsh-agent dsh-agent-${row.kind}`
    + `${row.lineKind === 'ask' ? ' is-ask' : ''}${row.active ? ' is-active' : ''}`;
  const style = {
    '--i': Math.min(index + 2, 10),
    ...(row.role ? { '--dsh-role': roleColor(row.role) } : {}),
  } as React.CSSProperties;
  if (!row.selectable) {
    return <div className={className} style={style} data-agent={row.key} data-tone={row.tone}><CardBody row={row} /></div>;
  }
  return (
    <button
      type="button"
      className={className}
      style={style}
      data-agent={row.key}
      data-tone={row.tone}
      aria-current={row.active ? 'true' : undefined}
      onClick={() => (row.kind === 'space' ? onOpenTerminal(row.id) : onOpenSwarmAgent(row.workspaceId ?? '', row.id))}
    >
      <CardBody row={row} />
    </button>
  );
};

const GroupView: React.FC<{
  group: RosterGroup;
  storageKey: string;
  forceOpen: boolean;
  first: number;
  onOpenTerminal: (sessionId: string) => void;
  onOpenSwarmAgent: (workspaceId: string, agentId: string) => void;
}> = ({ group, storageKey, forceOpen, first, onOpenTerminal, onOpenSwarmAgent }) => {
  const [expanded, toggle] = useExpanded(storageKey);
  const id = useId();
  const open = expanded || forceOpen;
  const n = group.rows.length;
  const hue = SURFACES.find((s) => s.id === group.kind)?.hue;
  const style = {
    '--dsh-span': Math.min(Math.max(n, 1), MAX_SPAN),
    '--dsh-c1': 1,
    '--dsh-c2': balancedColumns(n, 2),
    '--dsh-c3': balancedColumns(n, 3),
    '--dsh-c4': balancedColumns(n, 4),
    '--dsh-c5': balancedColumns(n, 5),
    ...(hue !== undefined ? { '--card-hue': hue } : {}),
    ...(group.accent ? { '--dsh-accent': group.accent } : {}),
  } as React.CSSProperties;
  const words = groupWords(group.rows).split(' · ');
  return (
    <section
      className={`dsh-group${n >= MAX_SPAN ? ' is-wide' : ''}`}
      data-group={group.key}
      data-state={group.state}
      style={style}
    >
      <h3 className="dsh-group-heading">
        <button type="button" className="dsh-group-toggle" aria-expanded={open} aria-controls={id} onClick={toggle}>
          <ChevronDown className={`dsh-chevron${open ? ' is-open' : ''}`} size={15} aria-hidden="true" />
          <span className="dsh-group-swatch" aria-hidden="true" />
          <span className="dsh-group-mark" aria-hidden="true"><KindMark kind={group.kind} size={17} /></span>
          <span className="dsh-group-name" title={group.name}>{group.name}</span>
          {group.detail ? <span className="dsh-group-detail" title={group.detail}>{group.detail}</span> : null}
          <span className="dsh-group-rule" aria-hidden="true" />
          <span className="dsh-group-status">{DASHBOARD_GROUP_WORD[group.state]}</span>
          <span className="dsh-group-words dsh-num">
            {words.map((part, i) => (
              <React.Fragment key={i}>
                {i > 0 ? ' · ' : null}
                {/ needs? you$/.test(part) ? <span className="dsh-group-needs">{part}</span> : part}
              </React.Fragment>
            ))}
          </span>
        </button>
      </h3>
      <div id={id} className="dsh-group-cards" hidden={!open}>
        {group.rows.map((row, i) => (
          <AgentCard
            key={row.key}
            row={row}
            index={first + i}
            onOpenTerminal={onOpenTerminal}
            onOpenSwarmAgent={onOpenSwarmAgent}
          />
        ))}
      </div>
    </section>
  );
};

export const DashboardAgents: React.FC<{
  groups: readonly RosterGroup[];
  projectId: string | null;
  narrowed: boolean;
  onOpenTerminal: (sessionId: string) => void;
  onOpenSwarmAgent: (workspaceId: string, agentId: string) => void;
}> = ({ groups, projectId, narrowed, onOpenTerminal, onOpenSwarmAgent }) => {
  let first = 0;
  return (
    <div className="dsh-agents">
      {groups.map((group) => {
        const at = first;
        first += group.rows.length;
        const storageKey = `spale.dashboard.group:${projectId}:${group.key}`;
        return (
          <GroupView
            key={storageKey}
            group={group}
            storageKey={storageKey}
            forceOpen={narrowed}
            first={at}
            onOpenTerminal={onOpenTerminal}
            onOpenSwarmAgent={onOpenSwarmAgent}
          />
        );
      })}
    </div>
  );
};
