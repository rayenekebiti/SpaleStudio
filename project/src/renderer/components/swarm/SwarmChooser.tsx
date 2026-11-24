import { SWARM_SETUP_STEPS } from '../../lib/workspace-wizard-steps';
import { SetupOpeningHeader } from '../common/SetupOpeningHeader';
import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useSavedListStyles } from '../common/saved-list-styles';
import { ChevronDown, ChevronRight } from 'lucide-react';
import type { SwarmRecord, SwarmRole } from '../../lib/swarm/types';
import { ROLE_LABEL, SWARM_ROLES } from '../../lib/swarm/types';
import { swarmController } from '../../lib/swarm/controller';
import { lastRunAt, savedSwarms, useSwarmStore } from '../../stores/swarm-store';
import { useOpenWorkspacesStore } from '../../stores/open-workspaces-store';
import { SavedList, SavedListRow } from '../common/SavedList';
import { RoleMark, SwarmMark, roleColor } from './SwarmMarks';
import { KindMark } from '../layout/home-marks';
import { ago } from './swarm-ui';
import { useSwarmStyles } from './swarm-styles';
import { goalHistory, goalPage, latestGoalRevision } from '../../lib/swarm/plan-fold';


interface SwarmChooserProps {
  onNew: () => void;
  onOpen: (workspaceId: string) => void;
  onBack?: () => void;
}

const AHEAD = SWARM_SETUP_STEPS.slice(1);

const HUE_NEW = 158;
const HUE_SAVED = 268;

const NewMark: React.FC<{ size?: number }> = ({ size = 16 }) => (
  <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 5.5 L12 18.5" />
    <path d="M5.5 12 L18.5 12" />
  </svg>
);

type State = 'running' | 'completed' | 'error' | 'idle';

function stateOf(s: SwarmRecord): State {
  if (s.status === 'completed' && (!s.completedAt || (latestGoalRevision(s.goals)?.timestamp ?? 0) <= s.completedAt)) return 'completed';
  if (s.status === 'error') return 'error';
  if (s.status === 'active' && swarmController.isAttached(s.workspaceId) && s.agents.some((a) => !!a.sessionId)) return 'running';
  return 'idle';
}

const STATE_LABEL: Record<State, string> = {
  running: 'running',
  completed: 'done',
  error: 'stopped on an error',
  idle: 'idle',
};

function rosterOf(s: SwarmRecord): Array<{ role: SwarmRole; count: number }> {
  const counts = new Map<SwarmRole, number>();
  for (const a of s.agents) counts.set(a.role, (counts.get(a.role) ?? 0) + 1);
  return SWARM_ROLES.filter((r) => counts.has(r)).map((r) => ({ role: r, count: counts.get(r) ?? 0 }));
}

const SavedRow: React.FC<{
  swarm: SwarmRecord;
  isOpen: boolean;
  busy: boolean;
  onOpen: () => void;
  onDelete: () => void;
}> = ({ swarm, isOpen, busy, onOpen, onDelete }) => {
  const state = stateOf(swarm);
  const history = useMemo(() => goalHistory(swarm.goals), [swarm.goals]);
  const [selectedRevision, setSelectedRevision] = useState<string>();
  const page = goalPage(history, selectedRevision);
  const latestId = history[history.length - 1]?.eventId;
  useEffect(() => setSelectedRevision(undefined), [latestId]);
  const goal = page.entry?.title ?? swarm.goal.trim();
  const roster = rosterOf(swarm);
  const agents = swarm.agents.length;
  const live = swarm.agents.filter((a) => !!a.sessionId).length;
  return (
    <div>
    <SavedListRow
      mark={<SwarmMark size={17} />}
      name={swarm.name}
      state={state}
      stateLabel={STATE_LABEL[state]}
      tag={isOpen ? 'open' : undefined}
      when={ago(lastRunAt(swarm))}
      line={goal || 'No goal set'}
      lineEmpty={!goal}
      meta={
        <>
          <span>{agents} {agents === 1 ? 'agent' : 'agents'}</span>
          {swarm.historyError && <span role="alert">History could not be loaded or saved: {swarm.historyError}</span>}
          {roster.length > 0 && <em>&mdash;</em>}
          {roster.map(({ role, count }, i) => (
            <span key={role} className="svl-role">
              <i style={{ color: roleColor(role) } as React.CSSProperties}><RoleMark role={role} size={11} /></i>
              {count} {ROLE_LABEL[role].toLowerCase()}{count === 1 ? '' : 's'}{i < roster.length - 1 ? ',' : ''}
            </span>
          ))}
        </>
      }
      busy={busy}
      openLabel={isOpen ? 'Go to it' : 'Open'}
      openTitle={isOpen ? `Go to ${swarm.name}` : `Open ${swarm.name}`}
      onOpen={onOpen}
      onDelete={onDelete}
      deleteTitle={live > 0
        ? `Stop ${live} ${live === 1 ? 'agent' : 'agents'} and delete ${swarm.name}`
        : `Delete ${swarm.name}`}
    />
    {history.length > 1 && <nav aria-label={`${swarm.name} goal history`} style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '2px 12px 8px 42px', fontSize: 12, color: 'var(--text-secondary)' }}>
      <button type="button" className="ssv-icon-btn" aria-label="Previous goal" disabled={page.index === 0} onClick={() => setSelectedRevision(history[page.index - 1].eventId)}>‹</button>
      <span>{page.index + 1}/{history.length}</span>
      {swarm.historyGoalsTruncated && <span>Recent goals · open swarm for full history</span>}
      <button type="button" className="ssv-icon-btn" aria-label="Next goal" disabled={page.index === history.length - 1} onClick={() => setSelectedRevision(history[page.index + 1].eventId)}>›</button>
    </nav>}
    </div>
  );
};

export const SwarmChooser: React.FC<SwarmChooserProps> = ({ onNew, onOpen, onBack }) => {
  useSwarmStyles();
  useSavedListStyles();
  const swarms = useSwarmStore((s) => s.swarms);
  const openedWorkspaceId = useSwarmStore((s) => s.openedWorkspaceId);
  const swarmView = useSwarmStore((s) => s.view);
  const entries = useOpenWorkspacesStore((s) => s.entries);
  const activeKey = useOpenWorkspacesStore((s) => s.activeKey);
  const openSwarmIds = useMemo(() => new Set(entries.flatMap(entry => {
    if (!entry.contents.includes('swarm')) return [];
    const id = entry.swarmWorkspaceId || (swarmView === 'swarm' && entry.key === activeKey ? openedWorkspaceId : null);
    return id ? [id] : [];
  })), [entries, activeKey, swarmView, openedWorkspaceId]);
  const [busy, setBusy] = useState<string | null>(null);
  const [listOpen, setListOpen] = useState(true);
  const listId = useId();
  const listRef = useRef<HTMLElement>(null);
  const disclosureRef = useRef<HTMLButtonElement>(null);
  const records = useMemo(() => savedSwarms(swarms), [swarms]);
  const revealSaved = () => {
    setListOpen(true);
    requestAnimationFrame(() => {
      disclosureRef.current?.focus({ preventScroll: true });
      listRef.current?.scrollIntoView({ block: 'nearest' });
    });
  };

  const remove = useCallback(async (s: SwarmRecord) => {
    if (busy) return;
    const live = s.agents.filter((a) => !!a.sessionId).length;
    const ok = await window.spalestudio.showConfirmDialog(
      'Delete swarm',
      live > 0
        ? `Stop ${live} ${live === 1 ? 'agent' : 'agents'} and delete "${s.name}"? Their terminals end and the saved swarm is removed. This cannot be undone.`
        : `Delete "${s.name}"? The saved swarm and everything it remembers are removed. This cannot be undone.`,
      live > 0 ? 'Stop and delete' : 'Delete',
    );
    if (!ok) return;
    setBusy(s.workspaceId);
    try {
      await swarmController.destroySwarm(s.workspaceId);
    } catch (error) {
      console.warn('[swarm] saved swarm kept after failed delete', error);
      return;
    } finally {
      setBusy(null);
    }
    const store = useSwarmStore.getState();
    if (Object.keys(store.swarms).length === 0) store.showWizard();
  }, [busy]);

  return (
    <div className="ssw-root">
      <div className="ssw-scroll">
        <div className="ssw-col ssp-col">
          <SetupOpeningHeader onBack={onBack}>
          <div className="ssw-steps ssp-steps" role="group" aria-label="Swarm setup steps">
            <span className="ssw-step is-on" aria-current="step">
              <span className="ssw-step-n">1</span>Start
            </span>
            {AHEAD.map((label, i) => (
              <React.Fragment key={label}>
                <span className="ssw-step-line" />
                <span className="ssw-step">
                  <span className="ssw-step-n">{i + 2}</span>{label}
                </span>
              </React.Fragment>
            ))}
          </div>
          </SetupOpeningHeader>

          <div className="ssw-page">
            <header className="ssw-hero">
              <span className="ssw-hero-mark"><KindMark kind="swarm" size={26} /></span>
              <h2>Open <em>SpaleSwarm</em></h2>
              <p>Pick how you want to start. Nothing opens or runs until you choose.</p>
            </header>

                <div className="ssp-cards">
                  <button
                    type="button"
                    className="ssp-card"
                    style={{ '--card-hue': HUE_NEW } as React.CSSProperties}
                    onClick={onNew}
                    aria-label="New swarm"
                  >
                    <span className="ssp-card-edge" aria-hidden />
                    <span className="ssp-card-top">
                      <span className="ssp-card-mark"><NewMark size={19} /></span>
                    </span>
                    <span className="ssp-card-id">
                      <b>New swarm</b>
                      <span className="ssp-card-desc">Set the mission, pick the roster, then launch. Nothing starts until the last step.</span>
                    </span>
                    <span className="ssp-card-go">Continue<ChevronRight size={13} /></span>
                  </button>

                  {records.length > 0 ? (
                    <button
                      type="button"
                      className="ssp-card"
                      style={{ '--card-hue': HUE_SAVED } as React.CSSProperties}
                      onClick={revealSaved}
                      aria-label={`Saved swarms, ${records.length} saved`}
                    >
                      <span className="ssp-card-edge" aria-hidden />
                      <span className="ssp-card-top">
                        <span className="ssp-card-mark"><SwarmMark size={19} /></span>
                        <span className="ssp-badge">{records.length} saved</span>
                      </span>
                      <span className="ssp-card-id">
                        <b>Saved swarms</b>
                        <span className="ssp-card-desc">Everything you have launched, with its goal and its roster. Opening one brings its board back.</span>
                      </span>
                      <span className="ssp-card-go">Open a saved swarm<ChevronRight size={13} /></span>
                    </button>
                  ) : (
                    <div className="ssp-card is-quiet" style={{ '--card-hue': HUE_SAVED } as React.CSSProperties}>
                      <span className="ssp-card-edge" aria-hidden />
                      <span className="ssp-card-top">
                        <span className="ssp-card-mark"><SwarmMark size={19} /></span>
                      </span>
                      <span className="ssp-card-id">
                        <b>Saved swarms</b>
                        <span className="ssp-card-desc">A swarm is saved the moment it launches and lives here until you close it.</span>
                      </span>
                      <span className="ssp-card-go is-off">Nothing saved yet</span>
                    </div>
                  )}
                </div>

                {records.length > 0 && (
                  <section className="ssp-saved-swarms" ref={listRef} aria-label="Saved swarms">
                    <button
                      type="button"
                      className="ssp-saved-toggle"
                      ref={disclosureRef}
                      aria-expanded={listOpen}
                      aria-controls={listId}
                      onClick={() => setListOpen(open => !open)}
                    >
                      <span>Saved swarms <small>{records.length}</small></span>
                      <span className="ssp-saved-disclosure">{listOpen ? 'Close' : 'Open'}<ChevronDown size={14} aria-hidden /></span>
                    </button>
                    <div id={listId} hidden={!listOpen} className="ssp-saved-body">
                      <SavedList label="Saved swarms" empty="No swarms saved yet.">
                        {records.map((swarm) => (
                          <SavedRow
                            key={swarm.workspaceId}
                            swarm={swarm}
                            isOpen={openSwarmIds.has(swarm.workspaceId)}
                            busy={busy === swarm.workspaceId}
                            onOpen={() => onOpen(swarm.workspaceId)}
                            onDelete={() => { void remove(swarm); }}
                          />
                        ))}
                      </SavedList>
                    </div>
                  </section>
                )}
          </div>
        </div>
      </div>
    </div>
  );
};
